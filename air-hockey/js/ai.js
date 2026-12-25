// air-hockey/js/ai.js - the computer's mallet. It plays by the same physics as yours: this file only
// chooses where its mallet should go, and physics.js moves it there.
//
// LIKE A PERSON (rewritten 2026-12-24, Matt: "can you just make it realistic? like i'm playing a person"). Until then it
// slid at one fixed speed, looked at the puck on a timer, and hit everything softly. Now it has:
//   EYES    it sees the puck `react` seconds late, always; now and then (`lapse`) it is caught napping and starts later
//   A HEAD  one guess per shot: a straight shot is read a little wrong (`read`); each wall bounce adds `fool` to the chance
//           it is fooled and goes `lost` units wrong, mostly toward the other wall, until it SEES the last bounce
//   SENSE   it waits near its net (`home`, `shade`), and leaves a puck rattling behind it alone
//   A HAND  it speeds up and slows down (`accel`, `jump` its top speed), and strolls when nothing is happening
//   A PLAN  it lines a slow puck up for a moment, looks for the side you left open (`gap`) or a bank, picks how hard to
//           hit (`power`), misses its aim by some (`aim`), then needs a moment to get back (`recover`)
//
// Everything is worked out in the mallet's OWN frame - its own goal at y = 0, the opponent's at
// y = H - so the same code can drive either side.

import { TABLE, clampTarget } from './physics.js';

const { W, H, PUCK_R: PR, MALLET_R: MR } = TABLE;
const SUM = PR + MR, SPAN = W - 2 * PR;
const G0 = (W - TABLE.GOAL_W) / 2, G1 = (W + TABLE.GOAL_W) / 2;

// Tuned against scripted players matched to Matt's own scores (2026-12-24, notes/air-hockey/CLAUDE.md).
export const LEVELS = {
  easy:   { react: 0.32,  lapse: 0.30, jump: 480,  accel: 3500,  read: 0.18,  fool: 0.33, lost: 200, power: [400, 800],   aim: 110, gap: 0.2,  bank: 0.08, recover: 0.42, home: 100, shade: 0.35 },
  medium: { react: 0.18,  lapse: 0.08, jump: 1150, accel: 8500,  read: 0.04,  fool: 0.20, lost: 100, power: [750, 1900],  aim: 42,  gap: 0.55, bank: 0.15, recover: 0.24, home: 52,  shade: 0.1 },
  hard:   { react: 0.155, lapse: 0.05, jump: 1450, accel: 12000, read: 0.025, fool: 0.20, lost: 110, power: [1000, 2400], aim: 32,  gap: 0.75, bank: 0.22, recover: 0.18, home: 52,  shade: 0.1 },
  expert: { react: 0.15,  lapse: 0.03, jump: 1700, accel: 14000, read: 0.03,  fool: 0.06, lost: 60,  power: [900, 2300],  aim: 30,  gap: 0.8,  bank: 0.28, recover: 0.15, home: 50,  shade: 0.1 },
};
export const DIFFS = ['easy', 'medium', 'hard', 'expert'];

/** Small seeded PRNG, so a headless sim is repeatable. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** x with the side walls folded in (a puck that "went through" a wall came back off it). */
function fold(x) {
  let q = (x - PR) % (2 * SPAN);
  if (q < 0) q += 2 * SPAN;
  return PR + (q > SPAN ? 2 * SPAN - q : q);
}
const wallsPassed = (x) => Math.abs(Math.floor((x - PR) / SPAN));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const MEM = 64;   // about a second of what it has seen, at 60 frames a second
export function createCpu(level = 'medium', side = 1, seed = 1) {
  return {
    lv: typeof level === 'object' ? { ...LEVELS.medium, ...level } : (LEVELS[level] || LEVELS.medium), side, rand: rng(seed),
    t: 0, n: 0, mt: new Float64Array(MEM), mx: new Float64Array(MEM), my: new Float64Array(MEM), mvx: new Float64Array(MEM), mvy: new Float64Array(MEM),
    vx: 0, vy: 0,                                   // its hand's speed
    coming: false, wrong: 0, luck: 1, most: 0, off: 0, nap: 0,        // this shot: the guess, the misread, how late it starts
    mode: 'wait', hold: 0, hit: 0, back: 0, aimX: W / 2, wall: 0, power: 0, sg: 1,
  };
}
/** A bell-shaped random number, about -1 to 1. */
const bell = (c) => (c.rand() + c.rand() + c.rand()) / 1.5 - 1;

/** What it wants to do with the puck on its side: where to aim, how hard, how long to line it up. */
function plan(c, oppX, slow) {
  const lv = c.lv;
  const open = c.rand() < lv.gap ? (oppX > W / 2 ? -1 : 1) * (0.25 + 0.25 * c.rand()) : (c.rand() - 0.5) * 0.7;
  c.aimX = W / 2 + open * TABLE.GOAL_W + bell(c) * lv.aim * 1.5;
  c.wall = c.rand() < lv.bank ? (c.rand() < 0.5 ? -1 : 1) : 0;
  const k = c.rand();
  c.power = lv.power[0] + (lv.power[1] - lv.power[0]) * (c.rand() < 0.25 ? k * 0.4 : 0.35 + 0.65 * k);   // some soft ones
  c.hold = slow ? 0.05 + 0.45 * c.rand() * c.rand() : 0;
  c.sg = 0;
}

/** Decide where the mallet goes this frame. Allocation-free. */
export function cpuThink(s, c, dt) {
  if (!(dt > 0)) return;
  const lv = c.lv, m = s.mallets[c.side], p = s.puck, opp = s.mallets[1 - c.side];
  const flip = c.side === 1 ? 1 : -1;               // own frame: y' = side1 ? y : H - y
  const mx = m.x, my = c.side === 1 ? m.y : H - m.y;

  // EYES: remember now, act on what it looked like `react` seconds ago.
  c.t += dt;
  const w = c.n % MEM; c.n++;
  c.mt[w] = c.t; c.mx[w] = p.x; c.my[w] = c.side === 1 ? p.y : H - p.y; c.mvx[w] = p.vx; c.mvy[w] = p.vy * flip;
  let i = w;
  for (let k = 1; k < Math.min(c.n, MEM) && c.t - c.mt[i] < lv.react; k++) i = (w - k + MEM) % MEM;
  const age = c.t - c.mt[i];
  const vx0 = c.mvx[i]; let vy = c.mvy[i];
  const rawX = c.mx[i] + vx0 * age; let py = c.my[i] + vy * age;
  if (py < PR && vy < 0) { py = 2 * PR - py; vy *= -0.88; }   // it knows a miss comes back off its end wall
  py = clamp(py, PR, H - PR);
  const px = fold(rawX), vx = wallsPassed(rawX) % 2 ? -vx0 : vx0;
  const speed = Math.hypot(vx, vy);

  // A new shot at its goal: one guess for the whole shot.
  const coming = vy < -260;
  if (coming && !c.coming) {
    c.wrong = (c.rand() < 0.8 ? 1 : -1) * (0.5 + 0.5 * c.rand());
    c.luck = c.rand(); c.most = 0;                  // fooled when under `fool` x this shot's bounces
    c.off = bell(c) * 1.6 * lv.read;
    c.nap = c.rand() < lv.lapse ? 0.06 + 0.16 * c.rand() : 0;
  }
  c.coming = coming;
  if (c.nap > 0) c.nap -= dt;
  if (c.back > 0) c.back -= dt;

  // Where to stand to block: right on a straight shot (give or take its misread), wrong while bounces are left.
  const line = Math.min(lv.home, Math.max(MR + 8, py - SUM));
  const stopX = () => {
    if (vy >= -1 || py <= line) return clamp(px, G0, G1);
    const dist = py - line, far = px + vx * dist / -vy;
    // Bounces it has not SEEN yet (its eyes are late), so the truth of the last one always comes late.
    const n = c.mvy[i] < -1 ? Math.min(3, wallsPassed(c.mx[i] + vx0 * Math.max(0, c.my[i] - line) / -c.mvy[i])) : 0;
    let x = clamp(fold(far), G0 + 10, G1 - 10);
    if (n > c.most) c.most = n;
    if (n) { if (c.luck < lv.fool * c.most) x += (vx0 > 0 ? 1 : -1) * (n % 2 ? -1 : 1) * c.wrong * lv.lost * n; } else x += c.off * dist;
    return clamp(x, G0 - 40, G1 + 40);
  };

  let tx = W / 2 + Math.sin(c.t * 0.9) * 7, ty = lv.home + Math.sin(c.t * 0.63) * 6;   // standing: never quite still
  let top = lv.jump * 0.45, brake = true;
  const mine = p.live && py < H / 2 + 6 && !(vy > 220 && c.mode !== 'hit');   // one already leaving is let go
  const threat = coming && speed > 420 && py > my - 6;

  if (!p.live) c.mode = 'wait';
  else if (threat) {
    if (c.mode !== 'block') c.mode = 'block';
    if (c.nap > 0) { tx = mx; ty = my; } else { tx = stopX(); ty = line; top = lv.jump; }
  } else if (py < H / 2 && py < my + 12 && speed > 320 && c.mode !== 'hit') {
    // It got past and is loose behind the hand: dropping back onto it knocks it into its own goal (a third of all goals
    // until 2026-12-24). Hold still, or step off its path, and let it come out.
    c.mode = 'wait'; c.sg = 0;
    const cross = ((mx - px) * vy - (my - py) * vx) / speed, near = Math.abs(cross) < SUM + 16;
    const away = cross >= 0 ? 1 : -1;
    if (my < 100) { tx = clamp(mx, W / 2 - 20, W / 2 + 20); ty = MR; top = lv.jump; }   // at home: flat on the line, covering the net
    else { tx = mx + (near ? away * vy / speed * 90 : 0); ty = my + (near ? -away * vx / speed * 90 : 0); top = lv.jump; }
  } else if (mine && c.back <= 0) {
    if (c.mode !== 'line' && c.mode !== 'hit') { c.mode = 'line'; plan(c, opp.x, speed < 420); }
    if (py < MR + PR + 10) {
      // Against its own back wall: nothing fits behind it. From the goal side, knock it out to the corner.
      const sg = px < W / 2 ? 1 : -1;
      const beside = Math.abs(my - py) < 26 && (mx - px) * sg > 0;
      tx = beside ? px - sg * 90 : px + sg * (SUM + 14); ty = Math.max(MR, py); top = beside ? lv.power[0] : lv.jump * 0.8;
      if (!beside && (mx - px) * sg < SUM) ty = py + SUM + 12;
    } else {
      // Lead the puck a little, and stand behind it on the line to the target (a bank = the target seen in the wall).
      const lead = clamp(Math.hypot(px - mx, py - my) / Math.max(400, c.power), 0, 0.3) * 0.8;
      const qx = clamp(px + vx * lead, PR, W - PR), qy = clamp(py + vy * lead, PR, H - PR);
      const ax = c.wall < 0 ? 2 * PR - c.aimX : c.wall > 0 ? 2 * (W - PR) - c.aimX : c.aimX;
      let dx = ax - qx, dy = H - qy; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d;
      const rx = mx - qx, ry = my - qy, along = rx * dx + ry * dy, off = rx * -dy + ry * dx;
      const behind = along < -SUM * 0.7 && Math.abs(off) < SUM * 0.4;
      if (behind && c.hold > 0 && speed < 420) c.hold -= dt;
      if (c.mode === 'hit' || (behind && (c.hold <= 0 || speed >= 420 || py > H / 2 - 60))) {
        if (c.mode !== 'hit') { c.mode = 'hit'; c.hit = 0.5; }
        c.hit -= dt;
        tx = qx + dx * 120; ty = qy + dy * 120; top = c.power; brake = false;
        // Hit it, or swung and missed: a moment before the hand is back.
        if (p.vy * flip > 250 || c.hit <= 0 || along > SUM * 0.4) { c.mode = 'wait'; c.back = lv.recover * (0.7 + 0.6 * c.rand()); }
      } else if (along > -SUM * 0.35) {
        if (!c.sg) c.sg = off >= 0 ? 1 : -1;        // beside or in front of it: go round, one side, no dithering
        tx = qx - dy * c.sg * (SUM + 16) - dx * SUM; ty = qy + dx * c.sg * (SUM + 16) - dy * SUM; top = lv.jump * 0.9;
      } else {
        c.sg = 0;
        tx = qx - dx * (SUM + 30); ty = qy - dy * (SUM + 30); top = lv.jump * 0.8;
      }
    }
  } else {
    if (c.mode !== 'wait') c.mode = 'wait';
    if (c.back > 0) { tx = mx + c.vx * 0.05; ty = my + c.vy * 0.05; top = lv.jump * 0.3; }   // following through
    else if (coming) { tx = stopX(); ty = lv.home; top = lv.jump * 0.7; }
    else {
      tx += (px - W / 2) * lv.shade;                 // drift across with the puck
      if (my > lv.home + 60) top = lv.jump * 0.8;    // caught upfield: hurry home
    }
  }

  // A HAND: it speeds up, and slows down to stop where it means to.
  const ddx = tx - mx, ddy = clamp(ty, MR, H / 2 - MR) - my, dd = Math.hypot(ddx, ddy) || 1;
  const want = brake ? Math.min(top, Math.sqrt(2 * lv.accel * dd) * 0.8, dd / dt) : top;
  let ex = ddx / dd * want - c.vx, ey = ddy / dd * want - c.vy;
  const e = Math.hypot(ex, ey), most = lv.accel * (brake ? 1 : 1.6) * dt;
  if (e > most) { ex *= most / e; ey *= most / e; }
  c.vx += ex; c.vy += ey;
  const nx = clamp(mx + c.vx * dt, MR, W - MR), ny = clamp(my + c.vy * dt, MR, H / 2 - MR);
  c.vx = (nx - mx) / dt; c.vy = (ny - my) / dt;
  clampTarget(m, nx, c.side === 1 ? ny : H - ny);
}
