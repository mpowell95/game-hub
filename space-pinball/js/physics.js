// space-pinball/js/physics.js - the ball's world: walls, posts, bumpers, slingshots, targets, gates,
// flippers, the plunger, and the sensors the rules watch. PURE: no DOM, no clock, no randomness of its
// own (the caller passes `rand`), so a headless robot can play thousands of balls (tools probe).
//
// Integration: fixed substeps of 1/720 s. At the fastest a ball moves ~5 units a substep, under half
// its radius, and every wall is a capsule at least 4 units thick, so nothing tunnels (the probe checks).
// Collision is circle vs capsule (segments with a radius) and circle vs circle, resolved by pushing the
// ball out along the contact normal and reflecting the normal velocity with that part's restitution.
// Flippers are tapered capsules that rotate: the contact point's own velocity (w x r) goes into the
// impulse, which is what makes a flip, a cradle, a post pass and a dead-flipper bounce all work.
//
// The world never scores. It reports what happened through `onEvent(type, data)`.

import { BALL_R, DRAIN_Y } from './table.js';

export const SUBSTEP = 1 / 720;
const MAX_SPEED = 3800;
const CELL = 40;
const D2R = Math.PI / 180;

/** Flipper timing: up fast (a solenoid), down slower (the return spring), radians per second. */
const FLIP_UP = 30;
const FLIP_DOWN = 20;
const FLIP_E = 0.28;           // flipper rubber restitution (the stroke adds the energy)
// The catch (2026-12-23, the feel pass): a flipper that is not moving takes most of the ball's bounce, the way a real
// rubber does when a player holds a flipper up to trap the ball (a cradle) or lets it hang down (a dead-flipper catch).
// Before, every flipper gave back 28% of the bounce, so a held flipper bounced a falling ball off its tip.
// (an object so the probes can try other values: tools/pinball-probes/)
export const RUBBER = {
  catchE: 0.04,                // held up and still: the ball sticks and rolls into the crook (the cradle)
  deadE: 0.28,                 // down and still
  catchF: 0.006,               // sliding friction on a held, still flipper (moving flippers keep 0.015), so it rolls in
};
/** Bowling pins (Strike Lanes, 2026-12-25): the least speed into a pin that knocks it down, and the share of that
 *  speed the ball loses doing it (an object so the probes can try other values). */
export const PIN = { min: 260, drag: 0.45 };
const BUMPER_KICK = 760;       // units/s added outward by a pop bumper
const SLING_KICK = 820;        // and by a slingshot's kicking face

export function createWorld(T, opts = {}) {
  const rand = opts.rand || Math.random;
  const onEvent = opts.onEvent || (() => {});
  const G = { gravity: opts.gravity || 1800 };
  const catchE = opts.catchE != null ? opts.catchE : RUBBER.catchE, deadE = opts.deadE != null ? opts.deadE : RUBBER.deadE;
  const catchF = opts.catchF != null ? opts.catchF : RUBBER.catchF;
  // TILT (game.js): the table goes dead, as a real one does: bumpers and slingshots stop kicking
  const state = { dead: false, scoopOn: true, pinsLive: true };

  // ---- colliders -----------------------------------------------------------------------------
  const cols = [];
  const seg = (ax, ay, bx, by, r, e, f, extra) => cols.push({ t: 's', ax, ay, bx, by, r, e, f, ...extra });
  const circ = (x, y, r, e, extra) => cols.push({ t: 'c', x, y, r, e, ...extra });

  for (const ch of T.chains) {
    for (let i = 0; i < ch.pts.length - 1; i++) {
      const a = ch.pts[i], b = ch.pts[i + 1];
      seg(a.x, a.y, b.x, b.y, ch.r, ch.e, ch.f || 0.004, { tag: ch.kind, id: ch.id });
    }
  }
  for (const p of T.posts) circ(p.x, p.y, p.r, p.e, { tag: 'post', id: p.id, kind: p.kind });
  for (const g of T.gates) seg(g.a.x, g.a.y, g.b.x, g.b.y, 3, 0.25, 0.004, { tag: 'gate', id: g.id, oneWay: g.front });
  for (const s of T.slings) {
    // passive sides, then the kicking face a-c (its outward normal points into the playfield)
    seg(s.a.x, s.a.y, s.b.x, s.b.y, 5, 0.4, 0.004, { tag: 'slingSide', id: s.id });
    seg(s.b.x, s.b.y, s.c.x, s.c.y, 5, 0.4, 0.004, { tag: 'slingSide', id: s.id });
    const dx = s.c.x - s.a.x, dy = s.c.y - s.a.y, l = Math.hypot(dx, dy);
    // the normal on the side away from b (into the playfield)
    let nx = -dy / l, ny = dx / l;
    if ((s.b.x - s.a.x) * nx + (s.b.y - s.a.y) * ny > 0) { nx = -nx; ny = -ny; }
    seg(s.a.x, s.a.y, s.c.x, s.c.y, 6, 0.6, 0.004, { tag: 'sling', id: s.id, kn: { x: nx, y: ny } });
    circ(s.a.x, s.a.y, 7, 0.6, { tag: 'post', id: s.id + 'a', kind: 'rubber' });
    circ(s.b.x, s.b.y, 6, 0.5, { tag: 'post', id: s.id + 'b', kind: 'rubber' });
    circ(s.c.x, s.c.y, 7, 0.6, { tag: 'post', id: s.id + 'c', kind: 'rubber' });
  }
  for (const b of T.bumpers) circ(b.x, b.y, b.r, 0.6, { tag: 'bumper', id: b.id });
  const dropState = {};
  for (const d of T.drops) { dropState[d.id] = true; seg(d.a.x, d.a.y, d.b.x, d.b.y, d.r, 0.35, 0.004, { tag: 'drop', id: d.id }); }
  for (const s of T.standups) seg(s.a.x, s.a.y, s.b.x, s.b.y, s.r, 0.45, 0.004, { tag: 'standup', id: s.id });
  // bowling pins (Strike Lanes, 2026-12-25): circles that fall to a firm hit from any side; the ball carries on through
  // a pin it knocks down (a little slower), and bounces off one it only touches. `pinState[id]` = standing.
  const pinState = {};
  for (const p of T.pins || []) { pinState[p.id] = true; circ(p.x, p.y, p.r, 0.35, { tag: 'pin', id: p.id }); }

  // ---- broadphase grid -------------------------------------------------------------------------
  const GW = Math.ceil(T.W / CELL) + 1, GH = Math.ceil(T.H / CELL) + 1;
  const grid = Array.from({ length: GW * GH }, () => []);
  cols.forEach((c, idx) => {
    const pad = (c.r || 0) + BALL_R + 4;
    const x0 = (c.t === 's' ? Math.min(c.ax, c.bx) : c.x) - pad, x1 = (c.t === 's' ? Math.max(c.ax, c.bx) : c.x) + pad;
    const y0 = (c.t === 's' ? Math.min(c.ay, c.by) : c.y) - pad, y1 = (c.t === 's' ? Math.max(c.ay, c.by) : c.y) + pad;
    for (let gy = Math.max(0, Math.floor(y0 / CELL)); gy <= Math.min(GH - 1, Math.floor(y1 / CELL)); gy++) {
      for (let gx = Math.max(0, Math.floor(x0 / CELL)); gx <= Math.min(GW - 1, Math.floor(x1 / CELL)); gx++) grid[gy * GW + gx].push(idx);
    }
  });

  // ---- flippers ----------------------------------------------------------------------------------
  // opts.flipLen: a difficulty's own flipper length (game.js TUNING; 2026-12-21, Hard's are shorter)
  const flippers = T.flippers.map((f) => ({
    id: f.id, x: f.x, y: f.y, len: opts.flipLen || f.len, r0: f.r0, r1: f.r1,
    rest: f.rest * D2R, up: f.up * D2R, ang: f.rest * D2R, w: 0, pressed: false,
  }));
  const flipper = (id) => flippers.find((f) => f.id === id);

  // ---- plunger -------------------------------------------------------------------------------------
  const PL = T.plunger;
  const plunger = { pull: 0, pulling: false, fireT: 0, fireFrom: 0 };

  // the comet: a moving target (table.js T.comet). It drifts between x0 and x1; a ball bounces off it
  // with the comet's own speed counted in the impulse, like a flipper's.
  const comet = T.comet ? { ...T.comet, x: (T.comet.x0 + T.comet.x1) / 2, vx: T.comet.speed, cd: 0, speedK: 1 } : null;

  const balls = [];
  let nextBallId = 1;
  const cooldown = {};   // collider id -> seconds left before it may fire again

  function addBall(x, y, vx = 0, vy = 0) {
    const b = { id: nextBallId++, x, y, vx, vy, px: x, py: y, held: false, still: 0, sx: x, sy: y, inRoll: {}, spin: 0, age: 0 };
    balls.push(b);
    return b;
  }
  function removeBall(b) { const i = balls.indexOf(b); if (i >= 0) balls.splice(i, 1); }

  /** Is this ball resting on the plunger (in the lane, on its tip)? */
  function onPlunger(b) {
    const top = PL.y + plunger.pull * PL.travel;
    return !b.held && b.x > PL.x0 && b.y + BALL_R >= top - 4 && b.y < top + 2 && Math.abs(b.vy) < 120;
  }

  // ---- collision helpers --------------------------------------------------------------------------
  function hitSeg(b, c, dtLeft) {
    const abx = c.bx - c.ax, aby = c.by - c.ay;
    const L2 = abx * abx + aby * aby || 1;
    let u = ((b.x - c.ax) * abx + (b.y - c.ay) * aby) / L2;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const qx = c.ax + abx * u, qy = c.ay + aby * u;
    let dx = b.x - qx, dy = b.y - qy;
    const R = BALL_R + c.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    if (c.tag === 'drop' && !dropState[c.id]) return;
    if (c.oneWay) {
      // a one-way gate blocks only a ball whose centre is on its front side
      const side = (b.x - c.ax) * c.oneWay.x + (b.y - c.ay) * c.oneWay.y;
      if (side < 0) return;
    }
    const d = Math.sqrt(d2) || 0.0001;
    const nx = dx / d, ny = dy / d;
    b.x = qx + nx * (R + 0.01); b.y = qy + ny * (R + 0.01);
    const vn = b.vx * nx + b.vy * ny;
    if (vn < 0) {
      b.vx -= (1 + c.e) * vn * nx; b.vy -= (1 + c.e) * vn * ny;
      // a little sliding friction
      const tx = -ny, ty = nx, vt = b.vx * tx + b.vy * ty;
      b.vx -= vt * c.f; b.vy -= vt * c.f;
      const speed = -vn;
      if (c.tag === 'sling') {
        // the kicking face fires on any real contact
        if (speed > 70 && !(cooldown[c.id] > 0) && !state.dead) {
          cooldown[c.id] = 0.12;
          b.vx += c.kn.x * SLING_KICK; b.vy += c.kn.y * SLING_KICK;
          onEvent('sling', { id: c.id, ball: b });
        }
      } else if (c.tag === 'drop') {
        // a drop target falls only to a hit from its face (from below)
        if (ny > 0.3 && speed > 120) { dropState[c.id] = false; onEvent('drop', { id: c.id, ball: b, speed }); }
        else if (speed > 60) onEvent('hit', { tag: c.tag, id: c.id, speed });
      } else if (c.tag === 'standup') {
        if (speed > 90 && !(cooldown[c.id] > 0)) { cooldown[c.id] = 0.15; onEvent('standup', { id: c.id, ball: b, speed }); }
      } else if (speed > 60) {
        onEvent('hit', { tag: c.tag, id: c.id, speed });
      }
    }
  }
  function hitCirc(b, c) {
    const dx = b.x - c.x, dy = b.y - c.y;
    const R = BALL_R + c.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    if (c.tag === 'pin' && !pinState[c.id]) return;
    const d = Math.sqrt(d2) || 0.0001;
    const nx = dx / d, ny = dy / d;
    if (c.tag === 'pin') {
      const vn0 = b.vx * nx + b.vy * ny;
      if (vn0 < 0 && -vn0 > PIN.min && state.pinsLive && !state.dead) {
        // knocked down: it falls away and the ball rolls on through, losing part of the speed it hit with
        pinState[c.id] = false;
        b.vx -= PIN.drag * vn0 * nx; b.vy -= PIN.drag * vn0 * ny;
        onEvent('pin', { id: c.id, ball: b, speed: -vn0, vx: b.vx, vy: b.vy });
        return;
      }
    }
    b.x = c.x + nx * (R + 0.01); b.y = c.y + ny * (R + 0.01);
    const vn = b.vx * nx + b.vy * ny;
    if (c.tag === 'bumper') {
      if (!(cooldown[c.id] > 0)) {
        cooldown[c.id] = 0.05;
        if (vn < 0) { b.vx -= (1 + c.e) * vn * nx; b.vy -= (1 + c.e) * vn * ny; }
        if (!state.dead) { b.vx += nx * BUMPER_KICK; b.vy += ny * BUMPER_KICK; }
        onEvent('bumper', { id: c.id, ball: b });
      } else if (vn < 0) { b.vx -= (1 + c.e) * vn * nx; b.vy -= (1 + c.e) * vn * ny; }
      return;
    }
    if (vn < 0) {
      b.vx -= (1 + c.e) * vn * nx; b.vy -= (1 + c.e) * vn * ny;
      if (-vn > 60) onEvent('hit', { tag: c.tag, id: c.id, kind: c.kind, speed: -vn });
    }
  }
  function hitFlipper(b, f) {
    const c = Math.cos(f.ang), s = Math.sin(f.ang);
    const tx = f.x + c * f.len, ty = f.y + s * f.len;
    const abx = tx - f.x, aby = ty - f.y;
    let u = ((b.x - f.x) * abx + (b.y - f.y) * aby) / (f.len * f.len);
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const qx = f.x + abx * u, qy = f.y + aby * u;
    const rf = f.r0 + (f.r1 - f.r0) * u;
    const dx = b.x - qx, dy = b.y - qy;
    const R = BALL_R + rf;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return false;
    const d = Math.sqrt(d2) || 0.0001;
    const nx = dx / d, ny = dy / d;
    b.x = qx + nx * (R + 0.01); b.y = qy + ny * (R + 0.01);
    // the flipper's own velocity at the contact point
    const cx = qx + nx * rf - f.x, cy = qy + ny * rf - f.y;
    const fvx = -f.w * cy, fvy = f.w * cx;
    const rvx = b.vx - fvx, rvy = b.vy - fvy;
    const vn = rvx * nx + rvy * ny;
    if (vn < 0) {
      const still = f.w === 0;
      const e = still ? (f.pressed ? catchE : deadE) : FLIP_E, fr = still && f.pressed ? catchF : 0.015;
      let nvx = rvx - (1 + e) * vn * nx, nvy = rvy - (1 + e) * vn * ny;
      const ttx = -ny, tty = nx, vt = nvx * ttx + nvy * tty;
      nvx -= vt * fr; nvy -= vt * fr;
      b.vx = nvx + fvx; b.vy = nvy + fvy;
      if (-vn > 80) onEvent('hit', { tag: 'flipper', id: f.id, speed: -vn, active: f.w !== 0, x: qx + nx * rf, y: qy + ny * rf, u, ball: b });
    }
    return true;
  }
  function hitComet(b) {
    const c = comet;
    const dx = b.x - c.x, dy = b.y - c.y, R = BALL_R + c.r, d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    const d = Math.sqrt(d2) || 0.0001, nx = dx / d, ny = dy / d;
    b.x = c.x + nx * (R + 0.01); b.y = c.y + ny * (R + 0.01);
    const rvx = b.vx - c.vx, rvy = b.vy, vn = rvx * nx + rvy * ny;
    if (vn < 0) {
      b.vx -= 1.7 * vn * nx; b.vy -= 1.7 * vn * ny;
      if (-vn > 120 && c.cd <= 0) { c.cd = 0.4; onEvent('comet', { ball: b, speed: -vn }); }
    }
  }
  function crossH(b, sens) {
    // a horizontal sensor line: report the crossing direction
    const y0 = sens.a.y, xl = Math.min(sens.a.x, sens.b.x), xr = Math.max(sens.a.x, sens.b.x);
    if (b.x < xl || b.x > xr) return 0;
    if (b.py < y0 && b.y >= y0) return 1;     // going down
    if (b.py >= y0 && b.y < y0) return -1;    // going up
    return 0;
  }

  // ---- one substep --------------------------------------------------------------------------------
  function substep(h) {
    for (const k in cooldown) if (cooldown[k] > 0) cooldown[k] -= h;
    for (const f of flippers) {
      const target = f.pressed ? f.up : f.rest;
      const dir = Math.sign(target - f.ang);
      const speed = (f.pressed ? FLIP_UP : FLIP_DOWN) * h;
      const prev = f.ang;
      if (Math.abs(target - f.ang) <= speed) f.ang = target; else f.ang += dir * speed;
      f.w = (f.ang - prev) / h;
    }
    if (comet) {
      comet.x += comet.vx * comet.speedK * h;
      if (comet.x > comet.x1) { comet.x = comet.x1; comet.vx = -Math.abs(comet.vx); }
      if (comet.x < comet.x0) { comet.x = comet.x0; comet.vx = Math.abs(comet.vx); }
      if (comet.cd > 0) comet.cd -= h;
    }
    if (plunger.fireT > 0) {
      plunger.fireT -= h;
      plunger.pull = Math.max(0, plunger.fireFrom * (plunger.fireT / 0.05));
    }
    for (const b of balls) {
      if (b.held) continue;
      b.px = b.x; b.py = b.y;
      b.vy += G.gravity * h;
      b.age += h;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vy *= MAX_SPEED / sp; }
      b.x += b.vx * h; b.y += b.vy * h;

      // plunger tip is the lane's floor
      const top = PL.y + plunger.pull * PL.travel;
      if (b.x > PL.x0 - 2 && b.y + BALL_R > top) {
        b.y = top - BALL_R;
        if (b.vy > 0) b.vy = b.vy > 200 ? -b.vy * 0.15 : 0;
        b.vx *= 0.9;
      }
      const gx = Math.max(0, Math.min(GW - 1, Math.floor(b.x / CELL))), gy = Math.max(0, Math.min(GH - 1, Math.floor(b.y / CELL)));
      const cell = grid[gy * GW + gx];
      for (let i = 0; i < cell.length; i++) {
        const c = cols[cell[i]];
        if (c.t === 's') hitSeg(b, c); else hitCirc(b, c);
      }
      // a last-chance hop (game.js) lifts the ball clear of the flipper tips for a moment
      if (b.ghost > 0) b.ghost -= h; else for (const f of flippers) hitFlipper(b, f);
      if (comet && Math.abs(b.y - comet.y) < 40) hitComet(b);
      // walls again: a flipper can push a ball into a wall
      for (let i = 0; i < cell.length; i++) {
        const c = cols[cell[i]];
        if (c.t === 's' && c.tag !== 'sling' && c.tag !== 'drop' && c.tag !== 'standup') hitSeg(b, c);
      }
      // sensors
      for (const s of T.sensors) {
        const dir = crossH(b, s);
        if (dir) onEvent('sensor', { id: s.id, dir, ball: b });
      }
      const sp2 = T.spinner;
      if (b.x > sp2.x0 && b.x < sp2.x1 && ((b.py < sp2.y) !== (b.y < sp2.y))) {
        b.spinV = Math.abs(b.vy);
        onEvent('spinner', { ball: b, speed: Math.abs(b.vy), dir: b.vy < 0 ? -1 : 1 });
      }
      for (const r of T.rollovers) {
        const inside = (b.x - r.x) ** 2 + (b.y - r.y) ** 2 < r.r * r.r;
        if (inside && !b.inRoll[r.id]) { b.inRoll[r.id] = true; onEvent('rollover', { id: r.id, ball: b }); }
        else if (!inside && b.inRoll[r.id] && (b.x - r.x) ** 2 + (b.y - r.y) ** 2 > (r.r + 10) ** 2) b.inRoll[r.id] = false;
      }
      const sc = T.scoop;
      if (state.scoopOn && (b.x - sc.x) ** 2 + (b.y - sc.y) ** 2 < sc.r * sc.r) {
        // a scoop takes a ball from its front (the eject side), or any ball slow enough to drop in
        const spd = Math.hypot(b.vx, b.vy), en = Math.hypot(sc.eject.x, sc.eject.y);
        const facing = (b.vx * sc.eject.x + b.vy * sc.eject.y) / en;
        if ((facing < 0 && spd < sc.capture) || spd < 420) { b.held = true; b.vx = 0; b.vy = 0; b.x = sc.x; b.y = sc.y; onEvent('scoop', { ball: b }); continue; }
      }
    }
    // ball vs ball
    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) {
        const a = balls[i], c = balls[j];
        if (a.held || c.held) continue;
        const dx = c.x - a.x, dy = c.y - a.y, d2 = dx * dx + dy * dy, R = BALL_R * 2;
        if (d2 >= R * R || d2 === 0) continue;
        const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, pen = (R - d) / 2;
        a.x -= nx * pen; a.y -= ny * pen; c.x += nx * pen; c.y += ny * pen;
        const rel = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
        if (rel < 0) {
          const jj = -(1 + 0.9) * rel / 2;
          a.vx -= jj * nx; a.vy -= jj * ny; c.vx += jj * nx; c.vy += jj * ny;
        }
      }
    }
    // drains, escapes, a ball that has stopped dead
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (b.held) continue;
      // the drain is the playfield's only: a ball in the plunger lane sits on the tip, and a full pull takes
      // the tip below this line (2026-12-15: a full pull used to drain the ball before it was launched)
      if (b.y > DRAIN_Y && b.x < PL.x0 - 2) { balls.splice(i, 1); onEvent('drain', { ball: b }); continue; }
      if (!(b.x > 0 && b.x < T.W && b.y > -20) || !Number.isFinite(b.x + b.y)) {
        // never expected (the probe checks it never happens): return the ball to the plunger
        b.x = PL.ballX; b.y = PL.y - BALL_R; b.vx = 0; b.vy = 0;
        onEvent('escape', { ball: b });
      }
    }
  }

  function step(dt) {
    let left = dt;
    // ball search bookkeeping (once a frame is enough)
    for (const b of balls) {
      if (b.held || onPlunger(b)) { b.still = 0; b.sx = b.x; b.sy = b.y; continue; }
      if (Math.hypot(b.x - b.sx, b.y - b.sy) > 18) { b.still = 0; b.sx = b.x; b.sy = b.y; }
      else b.still += dt;
      if (b.still > 4) {
        // a ball sitting dead somewhere (balanced on a post, wedged): the machine's "ball search" bumps it
        b.still = 0;
        // a cradled ball on a raised flipper is the player's choice: leave it
        const cradled = flippers.some((f) => f.pressed && Math.hypot(b.x - f.x, b.y - f.y) < f.len + 20);
        if (!cradled) { b.vx += (rand() - 0.5) * 500; b.vy -= 300 + rand() * 300; onEvent('search', { ball: b }); }
      }
    }
    while (left > 1e-9) {
      const h = Math.min(SUBSTEP, left);
      substep(h);
      left -= h;
    }
  }

  return {
    T, G, balls, flippers, plunger, dropState, comet, pinState,
    addBall, removeBall, step, flipper, onPlunger,
    setFlipper(id, on) { const f = flipper(id); if (f) f.pressed = !!on; },
    resetDrops() { for (const k in dropState) dropState[k] = true; },
    /** Bowling pins: knock one down (the rules' pin action, the loop, the spare hole), or stand them all up. */
    knockPin(id) { if (pinState[id]) { pinState[id] = false; return true; } return false; },
    setPins(up) { for (const k in pinState) pinState[k] = !!up[k]; },
    get scoopOn() { return state.scoopOn; },
    set scoopOn(v) { state.scoopOn = !!v; },
    get pinsLive() { return state.pinsLive; },
    set pinsLive(v) { state.pinsLive = !!v; },
    /** Plunger: pull it back (0..1) while held; fire on release. Returns the launch speed (0 = no ball on it). */
    setPull(p) { if (plunger.fireT <= 0) plunger.pull = Math.max(0, Math.min(1, p)); },
    fire(speed) {
      let launched = 0;
      for (const b of balls) {
        // any ball sitting on the plunger tip, wherever the tip is pulled to
        if (b.x > PL.x0 && !b.held && b.y + BALL_R >= PL.y - 8 && Math.abs(b.vy) < 200) {
          // from the plunger's rest height whatever the pull (2026-12-21): the same speed then always lands in the same
          // top lane, so the skill shot can be learned (game.js SKILL_BANDS)
          b.vy = -speed; b.vx = 0; b.x = PL.ballX; b.y = PL.y - BALL_R - 1; launched = speed;
        }
      }
      plunger.fireFrom = plunger.pull; plunger.fireT = 0.05;
      return launched;
    },
    hold(b, x, y) { b.held = true; b.x = x; b.y = y; b.vx = 0; b.vy = 0; },
    release(b, vx, vy) { b.held = false; b.vx = vx; b.vy = vy; b.px = b.x; b.py = b.y; b.inRoll = {}; },
    kick(b, vx, vy) { b.vx = vx; b.vy = vy; },
    /** A nudge (2026-12-23): every ball in play gets the same small push. Returns how many balls it moved. */
    nudge(dvx, dvy) {
      let n = 0;
      for (const b of balls) { if (b.held || b.onRamp || b.x > PL.x0 - 2) continue; b.vx += dvx; b.vy += dvy; n++; }
      return n;
    },
    /** Is the ball touching (or within `pad` of) a flipper? */
    onFlipper(b, pad = 2) {
      for (const f of flippers) {
        const c = Math.cos(f.ang), s = Math.sin(f.ang);
        let u = ((b.x - f.x) * c + (b.y - f.y) * s) / f.len; u = u < 0 ? 0 : u > 1 ? 1 : u;
        const d = Math.hypot(b.x - f.x - c * f.len * u, b.y - f.y - s * f.len * u);
        if (d < BALL_R + f.r0 + (f.r1 - f.r0) * u + pad) return f;
      }
      return null;
    },
    get dead() { return state.dead; },
    set dead(v) { state.dead = !!v; },
  };
}
