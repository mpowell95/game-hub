// space-pinball/js/game-lanes.js - the rules of the STRIKE LANES table (2026-12-25; Matt: "Strike Lanes bowling", then
// "Fucking build it."). PURE: no DOM. A pinball game scored as a game of bowling: the score is the bowling score, 0 to
// 300. The engine is Nebula's (physics.js: the flippers, the catch, the plunger; and from game.js the nudge and the tilt,
// the last chance, the ball save, the hit-stop, the private log and its timeline), the table is table-lanes.js.
//
// THE RULES (rules version LANES_V = 1):
//   10 frames. Each frame the ten pins stand. A frame has 2 ROLLS (the tenth up to 3), each roll ROLL_SECS seconds of
//   ball in play (Easy 25, Medium 20, Hard 15; the clock stops while the ball waits on the plunger or sits in the
//   hole). A roll ends when its clock runs out, when the ball drains (no ball save left: the next roll gets a new ball
//   on the plunger), or when the last pin falls. Pins down in a roll stay down for the frame's next roll.
//   All 10 down in roll 1 = STRIKE (the frame is over). All 10 down by the end of roll 2 = SPARE. Real bowling
//   scoring: a strike scores 10 + the next two rolls, a spare 10 + the next roll; the tenth frame's strike gives two
//   more rolls, its spare one (fresh pins each time). A ball still in play when a roll ends plays on into the next
//   roll: the pins stand up again (when no ball is on their spots) and the next roll's clock starts.
//   Knocking pins: the ball knocks down a pin it hits firmly (physics.js PIN.min) from any side and rolls on; a fast
//   ball also topples the pin behind the one it hit (PIN_ACTION: real pin action, a chain).
//   The LOOP (up the left lane, round the top, the right flipper's shot) knocks down the next pin still standing (the
//   lowest number), in any roll: a guide shot.
//   The SPARE hole (just below the head pin) is lit only in a roll that has pins left over from the roll before it
//   (roll 2, or the tenth frame's roll 3 after a strike and an open roll): a ball in it knocks down the next pin still
//   standing. Unlit, a ball rolls over it.
//   The top lanes: all three lit = 5 more seconds on this roll's clock. The bumpers, slings, and spinner score nothing.
//   Ball save: a few seconds after each launch (Easy 5, Medium 3, Hard 2). Kickback (left outlane): lit each frame on
//   Easy. Last chance: once a frame. Tilt: the ball's roll is dead (pins do not fall) until it drains.

import { BALL_R } from './table.js';
import { LANES } from './table-lanes.js';
import { createWorld } from './physics.js';
import { plungeSpeed, NUDGE } from './game.js';

export const LANES_V = 1;
// roll: seconds a roll; save: ball save seconds after each launch; gravity (2026-12-25, Matt: "definitely too floaty"):
// heavier than Nebula's, at full pace (pace 1: no slow world); lcSecs: a last chance's slow motion, real seconds.
export const LANES_TUNING = {
  easy: { roll: 25, save: 5, gravity: 1950, flip: 96, kickEveryFrame: true, lcSecs: 1.0 },
  medium: { roll: 20, save: 3, gravity: 2150, flip: 96, kickEveryFrame: false, lcSecs: 0.85 },
  hard: { roll: 15, save: 2, gravity: 2350, flip: 95, kickEveryFrame: false, lcSecs: 0.6 },
};
export const LANE_SECS = 5;          // all three top lanes: this many more seconds on the roll's clock
/** Pin action: a pin hit at `speed` (units a second into it) or more topples the standing pin behind it (within `reach`
 *  units, at most `cone` off the ball's line), which can topple the next at `keep` of the speed. */
export const PIN_ACTION = { speed: 640, reach: 66, cone: 0.62, keep: 0.72, delay: 0.05 };
const SET_SECS = 1.1;                 // the pinsetter's pause between rolls (the call-out shows; pins do not fall)
const OVER_SECS = 1.8;                // after the last roll, before the game-over card
const PINS = LANES.pins.map((p) => p.id);
const PIN_OF = Object.fromEntries(LANES.pins.map((p) => [p.id, p]));

/** Bowling's score from the pins knocked down in each roll, in order. Returns every frame's rolls, its marks (X, /, -,
 *  or a number), and its running total (null until its bonus rolls are known), and the total so far. Also used by the
 *  game-over scorecard and (a copy) by the trip wires. */
export function bowl(rolls) {
  const frames = [];
  let i = 0, run = 0;
  for (let f = 1; f <= 10 && i < rolls.length; f++) {
    const r = rolls;
    const fr = { rolls: [], marks: [], total: null };
    if (f < 10) {
      if (r[i] === 10) {
        fr.rolls = [10]; fr.marks = ['X'];
        if (i + 2 < r.length) { run += 10 + r[i + 1] + r[i + 2]; fr.total = run; }
        i += 1;
      } else {
        fr.rolls = [r[i]]; fr.marks = [mk(r[i])];
        if (i + 1 < r.length) {
          fr.rolls.push(r[i + 1]);
          const spare = r[i] + r[i + 1] === 10;
          fr.marks.push(spare ? '/' : mk(r[i + 1]));
          if (spare) { if (i + 2 < r.length) { run += 10 + r[i + 2]; fr.total = run; } } else { run += r[i] + r[i + 1]; fr.total = run; }
        }
        i += 2;
      }
    } else {
      const a = r[i], b = r[i + 1], c = r[i + 2];
      fr.rolls = [a, b, c].filter((v) => v != null);
      fr.marks.push(a === 10 ? 'X' : mk(a));
      if (b != null) fr.marks.push(a === 10 ? (b === 10 ? 'X' : mk(b)) : (a + b === 10 ? '/' : mk(b)));
      const third = b != null && (a === 10 || a + b === 10);
      if (c != null) fr.marks.push((a === 10 && b !== 10) ? (b + c === 10 ? '/' : mk(c)) : (c === 10 ? 'X' : mk(c)));
      const done = b != null && (!third || c != null);
      if (done) { run += fr.rolls.reduce((s, v) => s + v, 0); fr.total = run; }
      i += fr.rolls.length;
    }
    frames.push(fr);
  }
  return { frames, total: run };
}
function mk(n) { return n === 0 ? '-' : String(n); }

export function createLanesGame(hooks = {}) {
  const rand = hooks.rand || Math.random;
  const say = hooks.onDmd || (() => {});
  const onEnd = hooks.onGameOver || (() => {});
  const onFx = hooks.onFx || (() => {});
  const T = LANES;
  const PL = T.plunger;
  let world = null, shadow = null, shadowDrain = false;

  const G = {
    T, table: 'lanes', phase: 'attract', demo: true, diff: 'medium', time: 0,
    score: 0, frame: 1, roll: 1, rolls: [], rollT: 0, rollDown: 0, rollActive: false, fresh: true, spareLit: false,
    setT: 0, setNext: null, overT: 0, strikeRun: 0, rollEnds: '',
    lanes: [false, false, false], kickLit: false, saveT: 0, pendingLaunch: [], serveQueue: 0, held: [], flash: {},
    pull: 0, pulling: false, pullT: 0, spin: 0, spinV: 0, orbitT: {}, pinDir: {}, pinQ: [], combo: 0, comboT: 0,
    pace: 1, stopT: 0, fxK: 1, worldK: 1, tilted: false, tiltLevel: 0, nudgeT: 0,
    lastChance: { on: false, n: 0, left: 0, t: 0, ball: null, watch: null, hop: 0 },
    log: null,
    get world() { return world; },
  };

  function msg(text, sub, opts) {
    if (!G.demo) say({ text, sub, ...(opts || {}) });
    if (text != null) tl('e', `${cs()}!${String(text).replace(/\s+/g, '_')}${sub ? '/' + String(sub).replace(/\s+/g, '_') : ''}`);
  }
  function flash(id, s = 0.18) { G.flash[id] = s; }
  // ---- the timeline (as Nebula's, game.js): f flips, e events, s the ball's place each second, cut = tokens dropped.
  // e tokens of this table: F<n> a frame starts, R<frame>.<roll>=<pins><t|d|a> a roll ends (time, drain, all down),
  // k<n> pin n knocked by the ball, c<n> by pin action, o<n> by the loop, h<n> by the spare hole, U the pins stand up.
  const TL_MAX = { f: 6000, e: 7500, s: 2500 };
  function cs() { return Math.round(G.time * 100); }
  function tl(k, tok) {
    if (G.demo || !G.tl) return;
    const L = G.tl;
    if (L[k].length + tok.length + 1 > TL_MAX[k]) { L.cut[k] = (L.cut[k] || 0) + 1; return; }
    L[k] += (L[k] ? ' ' : '') + tok;
  }
  function lowBall() {
    let best = null;
    for (const b of world.balls) if (!b.held && !world.onPlunger(b) && (!best || b.y > best.y)) best = b;
    return best;
  }
  function flipDone(side) {
    const p = G.tl && G.tl.pend[side];
    if (!p) return;
    G.tl.pend[side] = null;
    tl('f', `${p.tok}/${cs() - p.t}`);
  }

  function newWorld(tn) {
    world = createWorld(T, { rand, gravity: tn.gravity, onEvent, flipLen: tn.flip });
    shadow = createWorld(T, { rand: () => 0.5, gravity: tn.gravity, flipLen: tn.flip, onEvent: (type) => { if (type === 'drain') shadowDrain = true; } });
    shadow.pinsLive = false;
  }
  // the nudge's push grows with gravity, so a nudge moves the ball as far as it did on Nebula (NUDGE was tuned at 1550)
  function gk() { return Math.sqrt(world.G.gravity / 1550); }
  /** As game.js sureDrain: 0.35 s ahead in an empty world, no flip and both flippers up now or 50 ms from now. */
  function sureDrain(b) {
    for (const wait of [-1, 0, 0.05]) {
      shadow.balls.length = 0;
      shadow.flippers.forEach((f, i) => { const g = world.flippers[i]; f.ang = g.ang; f.w = g.w; f.pressed = g.pressed; });
      shadow.addBall(b.x, b.y, b.vx, b.vy);
      shadowDrain = false;
      let t = 0;
      while (t < 0.35 && !shadowDrain && shadow.balls.length) {
        if (wait >= 0 && t >= wait) for (const f of shadow.flippers) f.pressed = true;
        shadow.step(1 / 120); t += 1 / 120;
        const s = shadow.balls[0];
        if (s && s.vy < -200 && s.y < 1000) return false;
      }
      if (!shadowDrain) return false;
    }
    return true;
  }

  // ---- serving -------------------------------------------------------------------------------------
  function laneBusy() { return world.balls.some((b) => !b.held && b.x > PL.x0 && b.y > PL.y - 200); }
  function serve(auto) {
    if (auto && laneBusy()) { G.serveQueue++; return null; }
    const b = world.addBall(PL.ballX, PL.y - BALL_R);
    if (auto) G.pendingLaunch.push({ ball: b, t: 0.6, p: 0.84 + rand() * 0.12 });
    return b;
  }
  function launchFrom(p, who) {
    const v = world.fire(plungeSpeed(p, world.G.gravity));
    if (v > 0) {
      if (who === 'p') { G.log.go.push([+G.time.toFixed(2), +p.toFixed(2)]); tl('e', `${cs()}P${p.toFixed(2)}`); }
      if (!G.demo && G.rollActive) G.saveT = Math.max(G.saveT, LANES_TUNING[G.diff].save);
    }
    return v;
  }
  /** A ball on the playfield: not resting on the plunger, not still in the plunger lane, not in the hole. */
  function ballInPlay() { return world.balls.some((b) => !b.held && !world.onPlunger(b) && !(b.x > PL.x0 - 2 && b.y > 330)); }

  // ---- pins ----------------------------------------------------------------------------------------
  function standing() { return PINS.filter((id) => world.pinState[id]); }
  /** A pin is down: count it for this roll (its source: k the ball, c pin action, o the loop, h the hole). */
  function pinDown(id, src, dir) {
    G.pinDir[id] = dir || { x: 0, y: -1 };
    flash(id, 0.5);
    if (!G.rollActive || G.demo) { if (G.demo && standing().length === 0) G.setT = Math.max(G.setT, 0.8); return; }
    G.rollDown++;
    G.log.src[src]++;
    tl('e', `${cs()}${src}${PIN_OF[id].n}`);
    onFx('pin', { id, src, dir: G.pinDir[id] });
    if (standing().length === 0) endRoll('a');
  }
  /** Pin action: the pin behind the one hit, along the ball's line, topples (after a moment), and maybe the next. */
  function pinAction(id, vx, vy, speed) {
    if (speed < PIN_ACTION.speed) return;
    const p = PIN_OF[id], l = Math.hypot(vx, vy) || 1, ux = vx / l, uy = vy / l;
    let best = null, bd = 1e9;
    for (const q of LANES.pins) {
      if (!world.pinState[q.id] || q.id === id) continue;
      const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
      if (d > PIN_ACTION.reach) continue;
      const cos = (dx * ux + dy * uy) / d;
      if (cos < PIN_ACTION.cone) continue;
      if (d / cos < bd) { bd = d / cos; best = q; }
    }
    if (best) G.pinQ.push({ id: best.id, t: PIN_ACTION.delay, vx, vy, speed: speed * PIN_ACTION.keep, from: id });
  }
  /** The loop and the hole: the next pin still standing (the lowest number) goes down. */
  function guidePin(src) {
    const id = standing()[0];
    if (!id || !G.rollActive) return null;
    world.knockPin(id);
    pinDown(id, src, { x: 0, y: -1 });
    return id;
  }

  // ---- the rules, by event ---------------------------------------------------------------------------
  function onEvent(type, d) {
    if (type !== 'bumper' && type !== 'sling' && type !== 'spinner' && type !== 'hit' && type !== 'drain' && type !== 'pin') {
      const id = d && (d.id != null ? d.id : d.tag);
      const has = id != null && typeof id !== 'object';
      tl('e', `${cs()}${type === 'sensor' && has ? id : type + (has ? ':' + id : '')}`);
    }
    if (G.tilted && type !== 'drain' && type !== 'scoop' && type !== 'search' && type !== 'escape') return;
    switch (type) {
      case 'pin': {
        pinDown(d.id, 'k', { x: d.vx, y: d.vy });
        pinAction(d.id, d.vx, d.vy, d.speed);
        break;
      }
      case 'bumper': G.log.bumpers++; flash(d.id, 0.16); onFx('bumper', d); break;
      case 'sling': flash(d.id, 0.14); onFx('sling', d); break;
      case 'rollover': {
        const i = +d.id.slice(3);
        G.lanes[i] = true; flash('topL' + i, 0.3);
        if (G.lanes.every(Boolean)) {
          G.lanes = [false, false, false];
          if (G.rollActive && !G.demo) { G.rollT += LANE_SECS; G.log.laneSecs++; msg('+' + LANE_SECS + ' SEC', ''); }
          onFx('lanes', d);
        }
        break;
      }
      case 'spinner': G.spinV = Math.min(70, d.speed / 25) * -d.dir; break;
      case 'sensor': onSensor(d); break;
      case 'scoop': onScoop(d.ball); break;
      case 'drain': onDrain(d.ball); break;
      case 'hit': if (d.tag === 'flipper') onFx('flipHit', d); else if (d.tag === 'pin') { flash(d.id, 0.12); } break;
      case 'search': G.log.search++; break;
      case 'escape': G.log.esc++; break;
      default: break;
    }
  }
  function onSensor(d) {
    const b = d.ball;
    if (d.id === 'orbitUp' && d.dir < 0) { G.orbitT[b.id] = G.time; return; }
    if (d.id === 'orbitDone' && d.dir > 0) {
      const t0 = G.orbitT[b.id];
      if (t0 != null && G.time - t0 < 3) {
        delete G.orbitT[b.id];
        G.log.loopShots++;
        flash('loopArrow', 0.6);
        const id = guidePin('o');
        if (id) { msg('LOOP', 'PIN ' + PIN_OF[id].n); onFx('loop', { ball: b, id }); }
      }
      return;
    }
    if (d.dir <= 0) return;
    if (d.id === 'outL' || d.id === 'outR') G.log.out[d.id] = (G.log.out[d.id] || 0) + 1;
    if (d.id === 'inL' || d.id === 'inR') flash(d.id + 'L', 0.4);
    else if (d.id === 'outL' && G.kickLit) {
      G.kickLit = false; G.log.kicks++;
      world.kick(b, 0, -2150 * Math.sqrt(world.G.gravity / 1550));
      b.x = T.kickback.x;
      flash('kick', 0.6);
      msg('KICKBACK', '');
      onFx('kick', d);
    }
  }
  function onScoop(b) {
    // the hole takes a ball only while lit (world.scoopOn): it knocks the next pin down and kicks the ball out
    G.log.holeShots++;
    flash('spareArrow', 0.6);
    const id = guidePin('h');
    if (id) { msg('SPARE HOLE', 'PIN ' + PIN_OF[id].n); onFx('hole', { ball: b, id }); }
    G.held.push({ ball: b, t: 0.9 });
  }
  function onDrain(b) {
    delete G.orbitT[b.id];
    if (G.demo) { if (world.balls.length + G.serveQueue === 0) serve(true); return; }
    const LC = G.lastChance;
    if (LC.watch === b) { LC.watch = null; LC.on = false; tl('e', `${cs()}LCx`); }
    tl('e', `${cs()}D${Math.round(b.x)},${Math.round(b.y)}${G.saveT > 0 && G.rollActive ? 's' : ''}`);
    if (world.balls.length + G.serveQueue > 0) return;
    if (G.saveT > 0 && G.rollActive && !G.tilted) { G.log.saves++; msg('BALL SAVED', ''); serve(true); return; }
    G.log.drains.push([+G.time.toFixed(1), G.frame, G.roll]);
    if (G.tilted) untilt();
    if (G.rollActive) endRoll('d');
    // between rolls (the pinsetter's pause) the next roll serves a ball when it starts
  }

  // ---- rolls and frames --------------------------------------------------------------------------------
  function startFrame() {
    world.setPins(Object.fromEntries(PINS.map((id) => [id, true])));
    G.fresh = true;
    G.roll = 1;
    G.lastChance.left = 1;
    if (LANES_TUNING[G.diff].kickEveryFrame) G.kickLit = true;
    tl('e', `${cs()}F${G.frame}`);
  }
  function startRoll() {
    G.rollT = LANES_TUNING[G.diff].roll;
    G.rollDown = 0; G.rollActive = true;
    G.spareLit = !G.fresh;
    world.scoopOn = G.spareLit;
    world.pinsLive = true;
    if (!ballInPlay() && !world.balls.length && !G.serveQueue) serve(false);
    if (!G.demo) say({ roll: { frame: G.frame, roll: G.roll } });
  }
  /** The roll is over: why = t (its clock ran out), d (the ball drained), a (all pins down). */
  function endRoll(why) {
    if (!G.rollActive) return;
    G.rollActive = false; G.spareLit = false; world.scoopOn = false; world.pinsLive = false;
    G.pinQ.length = 0;
    const n = G.rollDown;
    G.rolls.push(n);
    G.rollEnds += why;
    tl('e', `${cs()}R${G.frame}.${G.roll}=${n}${why}`);
    const sc = bowl(G.rolls);
    G.score = sc.total;
    const fr = sc.frames[G.frame - 1];
    const allDown = standing().length === 0;
    let next = null;   // 'roll' (same rack), 'rack' (fresh pins, same frame: the tenth), 'frame', 'over'
    let call = null;
    if (G.frame < 10) {
      if (G.roll === 1 && allDown) { next = 'frame'; call = 'strike'; }
      else if (G.roll === 1) next = 'roll';
      else { next = 'frame'; call = allDown ? 'spare' : null; }
    } else {
      const [a, b] = fr.rolls;
      if (G.roll === 1) { next = allDown ? 'rack' : 'roll'; call = allDown ? 'strike' : null; }
      else if (G.roll === 2) {
        if (a === 10) { next = 'rack-or-roll'; call = b === 10 ? 'strike' : null; }
        else if (a + b === 10) { next = 'rack'; call = 'spare'; }
        else next = 'over';
      } else { next = 'over'; call = allDown ? (G.fresh ? 'strike' : 'spare') : null; }
      if (next === 'rack-or-roll') next = allDown ? 'rack' : 'roll';
    }
    if (call === 'strike') {
      G.strikeRun++; G.log.strikes++;
      const word = G.strikeRun >= 3 ? 'TURKEY' : G.strikeRun === 2 ? 'DOUBLE' : 'STRIKE';
      msg(word + '!', '', { big: true, flash: true, long: true });
      hitStop(0.12);
      onFx('strike', { run: G.strikeRun });
    } else {
      G.strikeRun = 0;
      if (call === 'spare') { G.log.spares++; msg('SPARE!', '', { big: true, flash: true, long: true }); hitStop(0.1); onFx('spare', {}); }
      else if (n === 0) msg('GUTTER', '', {});
      else msg(n === 1 ? '1 PIN' : n + ' PINS', '', {});
    }
    if (why === 'd' && !call) onFx('rollLost', {});
    G.setNext = next;
    G.setT = next === 'over' ? OVER_SECS : SET_SECS;
  }
  /** The pinsetter's pause is over: the next roll (or frame, or the end). */
  function afterSet() {
    const next = G.setNext;
    G.setNext = null;
    if (next === 'over') { G.frame = 10; gameOver(); return; }
    if (next === 'frame') { G.frame++; startFrame(); }
    else if (next === 'rack') { G.roll++; world.setPins(Object.fromEntries(PINS.map((id) => [id, true]))); G.fresh = true; tl('e', `${cs()}U`); }
    else { G.roll++; G.fresh = false; }
    if (next === 'frame' || next === 'rack') G.lanes = [false, false, false];
    startRoll();
  }
  /** Fresh pins wait until no ball is on their spots (a ball there would be trapped inside a pin). */
  function rackClear() {
    return !world.balls.some((b) => !b.held && LANES.pins.some((p) => Math.hypot(b.x - p.x, b.y - p.y) < BALL_R + p.r + 6));
  }

  function gameOver() {
    G.phase = 'over';
    G.rollActive = false;
    onEnd(summary());
  }
  function summary() {
    const sc = bowl(G.rolls);
    return {
      table: 'lanes', score: sc.total, diff: G.diff, secs: Math.round(G.time), rolls: G.rolls.slice(), frames: sc.frames,
      strikes: G.log.strikes, spares: G.log.spares, loops: G.log.src.o, holes: G.log.src.h, saves: G.log.saves,
      done: sc.frames.length === 10 && sc.frames[9].total != null,
    };
  }

  // ---- the feel pass's moments (as game.js) -------------------------------------------------------------
  function nearFlippers() { return world.balls.some((b) => !b.held && b.y > 840 && b.x < PL.x0 - 2); }
  function hitStop(s) { if (G.demo || nearFlippers()) return; G.stopT = Math.max(G.stopT, s); }
  function nudge(dx = 0, dy = -1) {
    if (!world || G.demo || G.phase !== 'play' || G.tilted || G.nudgeT > 0) return false;
    if (!world.balls.some((b) => !b.held && !world.onPlunger(b) && b.x < PL.x0 - 2)) return false;
    G.nudgeT = NUDGE.every;
    const l = Math.hypot(dx, dy) || 1;
    let ux = dx / l, uy = dy / l;
    if (uy > -0.5) { uy = -0.5; ux = Math.sign(ux || 1) * 0.866; }
    const LC = G.lastChance, k = gk();
    let save = false;
    if (LC.on && LC.ball && world.balls.includes(LC.ball) && !LC.ball.held && LC.ball.y < 1068) {
      const b = LC.ball;
      const side = Math.abs(ux) > 0.3 ? Math.sign(ux) : (b.x < 279 ? -1 : 1);
      b.y -= 2; b.vy = -NUDGE.hopUp * k; b.vx = (279 - b.x) * 6;
      b.ghost = Math.max(NUDGE.ghost, (b.y - 990) / (NUDGE.hopUp * k) + 0.02);
      LC.drift = { ball: b, side, t: NUDGE.driftT / k };
      LC.on = false; LC.hop = 0.45; save = true;
      tl('e', `${cs()}LCn`);
    } else world.nudge(ux * NUDGE.side * k, uy * NUDGE.up * k);
    G.log.nudges++;
    G.tiltLevel += 1;
    let mark = '';
    if (G.tiltLevel >= NUDGE.tilt) { tilt(); mark = 't'; }
    else if (G.tiltLevel >= NUDGE.warn) { msg('WARNING', '', { flash: true }); mark = 'w'; onFx('warning', {}); }
    tl('e', `${cs()}N${ux < -0.3 ? 'l' : ux > 0.3 ? 'r' : ''}${mark}`);
    onFx('nudge', { dx: ux, dy: uy, save });
    return true;
  }
  function tilt() {
    G.tilted = true; G.log.tilts++;
    world.dead = true; world.pinsLive = false; world.scoopOn = false;
    for (const f of world.flippers) { if (f.pressed) flipDone(f.id); f.pressed = false; }
    G.saveT = 0; G.kickLit = false; G.lastChance.on = false;
    msg('TILT', '', { big: true, long: true });
    onFx('tilt', {});
  }
  function untilt() { G.tilted = false; G.tiltLevel = 0; if (world) { world.dead = false; if (G.rollActive) { world.pinsLive = true; world.scoopOn = G.spareLit; } } }
  function lastChanceCheck() {
    const LC = G.lastChance;
    if (LC.on || LC.left <= 0 || G.saveT > 0 || G.tilted || G.phase !== 'play' || world.balls.length !== 1 || G.serveQueue || G.held.length) return;
    const b = world.balls[0];
    if (!b || b.held || b.x > PL.x0 - 2 || b.vy < 120 || b.y < 900 || b.y > 1050) return;
    const px = b.x + b.vx * (1022 - b.y) / b.vy;
    if (Math.abs(px - 279) > 40) return;
    if (!sureDrain(b)) return;
    LC.on = true; LC.left--; LC.n++; LC.t = LANES_TUNING[G.diff].lcSecs; LC.ball = b; LC.watch = b;
    G.log.lc[0]++;
    tl('e', `${cs()}LC`);
    msg('NUDGE', '', { big: true, flash: true });
    onFx('lastChance', { ball: b });
  }

  // ---- the clock -----------------------------------------------------------------------------------------
  function update(dt) {
    G.time += dt;
    if (G.tl && !G.demo && G.time >= G.tl.nextS) {
      G.tl.nextS = Math.max(G.tl.nextS + 1, G.time - 0.5);
      const b = G.phase === 'play' && world.balls.find((x) => !world.onPlunger(x));
      tl('s', b ? `${Math.round(b.x)},${Math.round(b.y)}` : '-');
    }
    for (const k in G.flash) { G.flash[k] -= dt; if (G.flash[k] <= 0) delete G.flash[k]; }
    if (G.nudgeT > 0) G.nudgeT -= dt;
    if (G.tiltLevel > 0) G.tiltLevel = Math.max(0, G.tiltLevel - NUDGE.decay * dt);
    const LC = G.lastChance;
    if (!G.demo && world && G.phase === 'play') lastChanceCheck();
    if (LC.on) { LC.t -= dt; if (LC.t <= 0 || !LC.ball || !world.balls.includes(LC.ball) || LC.ball.y > 1068) LC.on = false; }
    if (LC.hop > 0) LC.hop -= dt;
    if (LC.drift) { LC.drift.t -= dt * G.fxK; if (LC.drift.t <= 0) { LC.drift.ball.vx = LC.drift.side * NUDGE.hopSide * gk(); LC.drift = null; } }
    if (LC.watch && world.balls.includes(LC.watch) && LC.watch.y < 820) { LC.watch = null; G.log.lc[1]++; tl('e', `${cs()}LCs`); onFx('lcSave', {}); }
    const slowTo = LC.on ? NUDGE.slow : LC.hop > 0 ? 0.45 : 1;
    G.fxK += (slowTo - G.fxK) * Math.min(1, dt * (slowTo < G.fxK ? 45 : 7));
    let wk = G.pace * G.fxK;
    if (G.stopT > 0) { G.stopT -= dt; wk = 0; }
    G.worldK = wk;
    const wdt = dt * wk;

    // the roll's clock: real seconds, while the ball is in play (not on the plunger, not in the hole)
    if (G.rollActive && G.phase === 'play' && !G.held.length && ballInPlay()) {
      G.rollT -= dt;
      if (G.rollT <= 0) { G.rollT = 0; endRoll('t'); }
    }
    if (G.saveT > 0 && G.phase === 'play' && ballInPlay()) G.saveT -= dt;
    // pin action: the pins toppled by other pins fall a moment after
    for (let i = G.pinQ.length - 1; i >= 0; i--) {
      const q = G.pinQ[i];
      if (!q) continue;   // the pin that fell a moment ago ended the roll, and endRoll emptied this list
      q.t -= wdt;
      if (q.t > 0) continue;
      G.pinQ.splice(i, 1);
      if (!G.rollActive && !G.demo) continue;
      if (world.knockPin(q.id)) { pinDown(q.id, 'c', { x: q.vx, y: q.vy }); pinAction(q.id, q.vx, q.vy, q.speed); }
    }
    // the pinsetter
    if (G.setT > 0 && G.phase === 'play') {
      G.setT -= dt;
      if (G.setT <= 0) {
        if (G.demo) { world.setPins(Object.fromEntries(PINS.map((id) => [id, true]))); G.setT = 0; }
        else {
          const fresh = G.setNext === 'frame' || G.setNext === 'rack';
          if (fresh && !rackClear()) G.setT = 0.2; else { G.setT = 0; afterSet(); }
        }
      }
    }
    G.spin += G.spinV * dt; G.spinV *= Math.pow(0.25, dt);
    if (G.pulling) { G.pullT += dt; G.pull = Math.min(1, G.pullT / 0.9); world.setPull(G.pull); }
    for (let i = G.pendingLaunch.length - 1; i >= 0; i--) {
      const q = G.pendingLaunch[i];
      q.t -= dt;
      if (q.t <= 0) {
        G.pendingLaunch.splice(i, 1);
        if (world.balls.includes(q.ball) && world.onPlunger(q.ball)) { world.setPull(q.p); launchFrom(q.p, 'auto'); }
        else if (world.balls.includes(q.ball)) G.pendingLaunch.push({ ...q, t: 0.3 });
      }
    }
    if (G.serveQueue > 0 && !laneBusy() && G.phase === 'play') { G.serveQueue--; serve(true); }
    for (let i = G.held.length - 1; i >= 0; i--) {
      const h = G.held[i];
      h.t -= dt;
      if (h.t <= 0) {
        G.held.splice(i, 1);
        const e = T.scoop.eject;
        world.release(h.ball, e.x + (rand() - 0.5) * 50, e.y + (rand() - 0.5) * 40);
        // out of the hole's mouth along the kick, so a lit hole cannot take the same ball straight back
        const el = Math.hypot(e.x, e.y);
        h.ball.x += e.x / el * (T.scoop.r + 6); h.ball.y += e.y / el * (T.scoop.r + 6);
        onFx('eject', { ball: h.ball });
      }
    }
    if (G.demo) robot(dt);
    if (G.phase !== 'over' && wdt > 0) world.step(wdt);
  }

  // ---- the robot (attract demo; as game.js) -------------------------------------------------------------
  const bot = { L: 0, R: 0, plunge: -1 };
  function robot(dt, skill = 0.75) {
    for (const f of world.flippers) {
      const side = f.id;
      let want = false;
      for (const b of world.balls) {
        if (b.held) continue;
        const dx = b.x - f.x, dy = b.y - f.y;
        const onSide = side === 'L' ? b.x < 289 : b.x > 269;
        if (onSide && Math.hypot(dx, dy) < f.len + 22 && dy < 40 && b.vy > -150) {
          const along = side === 'L' ? dx : -dx;
          if (along > 18 + rand() * 40 * skill) want = true;
        }
      }
      if (want) bot[side] = 0.16 + rand() * 0.1;
      if (bot[side] > 0) bot[side] -= dt;
      f.pressed = bot[side] > 0;
    }
    const onP = world.balls.find((b) => world.onPlunger(b));
    if (onP && !G.pendingLaunch.length) {
      if (bot.plunge < 0) bot.plunge = 0.6 + rand() * 0.9;
      bot.plunge -= dt;
      if (bot.plunge <= 0) { bot.plunge = -1; const p = 0.4 + rand() * 0.6; world.setPull(p); launchFrom(p, 'bot'); }
    }
  }

  // ---- public --------------------------------------------------------------------------------------------
  function reset(diff, demo) {
    const tn = LANES_TUNING[diff] || LANES_TUNING.medium;
    G.diff = LANES_TUNING[diff] ? diff : 'medium';
    G.demo = !!demo; G.time = 0; G.phase = 'play';
    G.tl = { f: '', e: '', s: '', cut: {}, pend: { L: null, R: null }, nextS: 0 };
    G.score = 0; G.frame = 1; G.roll = 1; G.rolls = []; G.rollT = tn.roll; G.rollDown = 0; G.rollActive = false;
    G.fresh = true; G.spareLit = false; G.setT = 0; G.setNext = null; G.strikeRun = 0; G.rollEnds = '';
    G.lanes = [false, false, false]; G.kickLit = false; G.saveT = 0; G.pendingLaunch = []; G.serveQueue = 0; G.held = [];
    G.flash = {}; G.pull = 0; G.pulling = false; G.pullT = 0; G.orbitT = {}; G.pinDir = {}; G.pinQ = [];
    G.pace = 1; G.stopT = 0; G.fxK = 1; G.worldK = 1; G.nudgeT = 0;
    G.lastChance = { on: false, n: 0, left: 0, t: 0, ball: null, watch: null, hop: 0 };
    G.log = { go: [], drains: [], saves: 0, kicks: 0, flips: 0, strikes: 0, spares: 0, bumpers: 0, out: {}, search: 0, esc: 0,
      nudges: 0, tilts: 0, lc: [0, 0], src: { k: 0, c: 0, o: 0, h: 0 }, loopShots: 0, holeShots: 0, laneSecs: 0 };
    newWorld(tn);
    G.tilted = false; G.tiltLevel = 0;
    startFrame();
    if (demo) { G.lastChance.left = 0; G.rollActive = false; world.pinsLive = true; world.scoopOn = false; serve(true); }
    else startRoll();
  }

  Object.assign(G, {
    update, reset, summary, nudge, bowl: () => bowl(G.rolls),
    start(diff) { reset(diff, false); },
    attract() { reset('medium', true); },
    flip(side, on) {
      if (!world || G.phase === 'over' || G.demo) return;
      const f = world.flipper(side);
      if (!f) return;
      if (G.tilted) { if (f.pressed) { flipDone(side); f.pressed = false; } return; }
      if (!on && f.pressed) flipDone(side);
      if (on && !f.pressed) {
        G.log.flips++;
        if (G.tl) { flipDone(side); const b = lowBall(); G.tl.pend[side] = { t: cs(), tok: `${cs()}${side}${b ? `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.vy / 10)}` : ''}` }; }
        if (G.lanes.some(Boolean) && !G.lanes.every(Boolean)) {
          G.lanes = side === 'L' ? [G.lanes[1], G.lanes[2], G.lanes[0]] : [G.lanes[2], G.lanes[0], G.lanes[1]];
        }
      }
      f.pressed = !!on;
    },
    plunge(on) {
      if (!world || G.demo || G.phase !== 'play') return;
      if (on) {
        if (!world.balls.some((b) => world.onPlunger(b)) || G.pendingLaunch.length) return;
        G.pulling = true; G.pullT = 0;
      } else if (G.pulling) {
        G.pulling = false;
        launchFrom(G.pull, 'p');
        G.pull = 0;
      }
    },
    ballOnPlunger() { return !!world && world.balls.some((b) => world.onPlunger(b)) && !G.pendingLaunch.length; },
    robot,
    /** Nebula's display reads these; this table has none. */
    goals() { return []; },
  });
  Object.defineProperty(G, 'privateLog', {
    get() {
      const L = G.log, sc = bowl(G.rolls);
      const out = {
        t: 'lanes', v: LANES_V, diff: G.diff, score: sc.total, secs: Math.round(G.time),
        frame: G.frame, roll: G.roll, rolls: G.rolls.slice(0, 21), ends: G.rollEnds.slice(0, 21),
        marks: sc.frames.map((f) => f.marks.join('')).join(' '),
        strikes: L.strikes, spares: L.spares, pins: { ...L.src }, loopShots: L.loopShots, holeShots: L.holeShots, laneSecs: L.laneSecs,
        go: L.go.slice(0, 200), drains: L.drains.slice(0, 60), saves: L.saves, kicks: L.kicks, flips: L.flips, bumpers: L.bumpers,
        out: L.out, search: L.search, esc: L.esc, nudges: L.nudges, tilts: L.tilts, lc: L.lc,
        tl: G.tl ? { f: G.tl.f, e: G.tl.e, s: G.tl.s, cut: { ...G.tl.cut } } : null,
      };
      for (const k of ['s', 'f', 'e']) {
        const over = JSON.stringify(out).length - 19000;
        if (over <= 0 || !out.tl) break;
        const keep = out.tl[k].slice(0, Math.max(0, out.tl[k].length - over - 20));
        const cutAt = keep.lastIndexOf(' ');
        const kept = cutAt > 0 ? keep.slice(0, cutAt) : '';
        out.tl.cut[k] = (out.tl.cut[k] || 0) + (out.tl[k].split(' ').length - (kept ? kept.split(' ').length : 0));
        out.tl[k] = kept;
      }
      return out;
    },
  });
  return G;
}
