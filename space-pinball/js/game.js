// space-pinball/js/game.js - the rules of the NEBULA table: scoring, lights, the skill shot, locks and
// multiball, jackpots, kickback, ball save, extra ball, end-of-ball bonus, and the robot that plays
// the attract demo (and the headless probes). PURE: no DOM. The screen (ui.js) feeds it input and a
// clock; render.js reads its state; dmd.js shows its messages.
//
// Scores (every point goes through add(), which also files it under its source: the private log's
// `pts`, so the score always equals the sum of its sources, the trip wire's check):
//   pop bumper 100 x level (level +1 every 25 hits, up to 5)   slingshot 10
//   top lane 500; all three lit = bonus multiplier +1 (2x..6x); the flippers move the lit lanes
//   SKILL SHOT: plunge into the blinking top lane, 10,000 (+5,000 each one after)
//   spinner 100 a turn         left orbit (all the way round) 2,500 x combo (loops within 4 s)
//   standup 750; all three = KICKBACK lit (lit already = 10,000)
//   drop target 500; all three = 5,000 and LOCK lit at the scoop
//   scoop 2,000; lit lock = BALL LOCKED, the 2nd lock starts 3-BALL MULTIBALL
//   multiball: every orbit = JACKPOT (50,000, +25,000 each); the drop bank lights SUPER JACKPOT
//   at the scoop (2x jackpot)
//   inlane 1,000   outlane 5,000   6 orbits in a game = EXTRA BALL lit at the scoop
//   end of ball bonus: (bumpers x 10 + targets x 500 + orbits x 1,000 + lanes x 250 + ramps x 1,500) x multiplier
// Added 2026-12-16 (Matt: "add more things to the pinball machine to make it more interesting"):
//   RAMP (left flipper's middle shot): the ball rides the wire round the top into the left inlane;
//     5,000 x ramp combo (ramps within 6 s, up to 5x); in multiball 15,000 more
//   COMET: a moving target under the bumpers, 5,000 a hit
//   MISSIONS, one per planet, started at the scoop when MISSION is lit (lit at the start, then after
//     every 2 ramps): Orbit Rush, Bumper Storm, Target Blast, Ramp Run, Comet Hunt (MISSIONS below).
//     Each pays per hit while it runs and an award when its goal is made in time.
//   SUPERNOVA: all five missions done lights it at the scoop: a 3-ball multiball where every switch
//     pays 5,000 more. When it ends the planets start again.
// Review fixes (2026-12-21, RULES v2; the private log carries `v: 2`, so the trip wires read the right prices):
//   the scoop takes a lit LOCK before it starts a mission; a missed mission is relit by a ramp or the standups,
//   never at once; missions start with Target Blast and have smaller goals; SUPERNOVA after 3 missions.
//   pop bumper 200 x level; ORBIT 5,000 +1,000 each this ball (up to 15,000) +2,500 a combo step; RAMP 10,000
//   +2,500 each this ball (up to 25,000) +5,000 a combo step (+15,000 in multiball); comet 2,500; outlane 1,000;
//   the bonus counts in thousands (one screen). `goals()` is the scoreboard's "what to shoot" line.
// The feel pass (2026-12-23, RULES v3; Matt: "it's just not that fun", then "B feel pass"). No points changed:
//   PACE: the ball's world runs slower than the clock (TUNING pace: Easy 0.9, Medium 0.94, Hard 1), so every
//     shot is the same shot, with more time to see it and flip. The rules' clocks stay real seconds, except a
//     mission's, which runs with the ball (the same number of shots fit in it).
//   CATCH: a held flipper takes the bounce (physics.js CATCH_E), so holding = a cradle.
//   NUDGE: a quick upward swipe (or Up / N) bumps the table: every ball gets a small push. The tilt bob: each nudge
//     +1, draining 0.5 a second; at 2 WARNING, at 3.9 TILT (four quick nudges warn twice, a fifth tilts): flippers,
//     bumpers, and slings dead, no points, and that ball's bonus lost.
//   LAST CHANCE: once a ball, when the last ball in play heads into the gap between the flippers, the world
//     slows to 0.12 for under a second and the scoreboard says NUDGE: a nudge then hops the ball up onto a flipper.
//     Not during a ball save, multiball, or a tilt.
//   HIT-STOP: the world freezes for a moment on a jackpot, multiball, Supernova, a mission made, and a ramp combo
//     (never while a ball is near the flippers). ui.js / render.js add shake, light shows, and bursts (onFx).

import { TABLE, BALL_R } from './table.js';
import { createWorld } from './physics.js';

export const DIFFS = ['easy', 'medium', 'hard'];
// flip: flipper length (table.js has the Medium length; Hard's shorter flippers leave a wider centre gap, 2026-12-21);
// mission: the missions' clocks x this
// pace: the ball's world speed (2026-12-23); lc: last-chance moments a ball, lcSecs: how long one lasts (real seconds)
export const TUNING = {
  easy: { balls: 5, save: 12, gravity: 1400, kickEveryBall: true, kickStart: true, flip: 96, mission: 1.2, pace: 0.9, lc: 1, lcSecs: 1.0 },
  medium: { balls: 3, save: 10, gravity: 1550, kickEveryBall: false, kickStart: true, flip: 96, mission: 1, pace: 0.94, lc: 1, lcSecs: 0.85 },
  hard: { balls: 3, save: 5, gravity: 1700, kickEveryBall: false, kickStart: false, flip: 95, mission: 0.8, pace: 1, lc: 1, lcSecs: 0.6 },
};
export const RULES_V = 3;
/** The nudge and the tilt bob (2026-12-23). Speeds in table units a second. */
export const NUDGE = { up: 190, side: 170, every: 0.25, decay: 0.5, warn: 2, tilt: 3.9, hopUp: 560, hopSide: 180, driftT: 0.06, ghost: 0.06, slow: 0.12 };
/** Hit-stop seconds by moment (2026-12-23): the world holds still, the lights and the screen do not. */
export const HIT_STOP = { jackpot: 0.09, super: 0.14, multiball: 0.12, supernova: 0.14, missionDone: 0.08, combo: 0.05 };
export const JACKPOT_START = 50000;
export const JACKPOT_STEP = 25000;
/** The five missions (planets). The index is the mission's id in the private log (never reorder); ORDER is the order
 *  they are played (2026-12-21: the easiest first). `each` = points per hit while it runs, `award` = made in time. */
export const MISSIONS = [
  { id: 'orbit', name: 'ORBIT RUSH', secs: 35, goal: 2, each: 10000, award: 40000 },
  { id: 'bumper', name: 'BUMPER STORM', secs: 35, goal: 10, each: 2000, award: 40000 },
  { id: 'target', name: 'TARGET BLAST', secs: 30, goal: 5, each: 3000, award: 30000 },
  { id: 'ramp', name: 'RAMP RUN', secs: 30, goal: 2, each: 15000, award: 50000 },
  { id: 'comet', name: 'COMET HUNT', secs: 35, goal: 2, each: 10000, award: 50000 },
];
export const ORDER = [2, 0, 3, 4, 1];   // Target Blast, Orbit Rush, Ramp Run, Comet Hunt, Bumper Storm
export const NOVA_NEED = 3;             // missions made that light Supernova (was all five)
export const NOVA_EACH = 5000;
/** Points (rules v2, 2026-12-21). The trip wires (checks/trip-wires/spacepinball.js) hold the same numbers. */
export const PTS = {
  bumper: 200, comet: 2500, outlane: 1000,
  orbit: 5000, orbitStep: 1000, orbitMax: 15000, orbitCombo: 2500,
  ramp: 10000, rampStep: 2500, rampMax: 25000, rampCombo: 5000, rampMb: 15000, comboMax: 5,
};
export function orbitValue(n, combo) { return Math.min(PTS.orbitMax, PTS.orbit + PTS.orbitStep * n) + PTS.orbitCombo * (Math.min(PTS.comboMax, combo) - 1); }
export function rampValue(n, combo) { return Math.min(PTS.rampMax, PTS.ramp + PTS.rampStep * n) + PTS.rampCombo * (Math.min(PTS.comboMax, combo) - 1); }
/** The end-of-ball bonus count (dmd.js draws it on the same clock): each line that scored BONUS_LINE s (lines worth
 *  0 are not shown, 2026-12-21), then base x multiplier, the total from `skip`, the next ball at `end`. A flip jumps
 *  to `skip`. */
export const BONUS_LINE = 0.45;   // kept for older readers; the count is one screen now (2026-12-21)
/** The bonus (2026-12-21: it counted 10s and 500s; now thousands, one screen that counts up). */
export const BONUS = { bumpers: 50, targets: 500, loops: 1500, ramps: 2500, lanes: 250 };
export const BONUS_COUNT = 1.0;   // seconds the total counts up
export const BONUS_LOST = 0.9;    // seconds "<MISSION> OVER" shows first when a drain ended a mission

/** Plunge strength (0..1 pull) to launch speed. A short pull dribbles out, a full one goes round the arch, and the
 *  middle is the skill shot: three bands, soft = the RIGHT lane, then the middle, hard = the LEFT (2026-12-21: the
 *  lane jumped about with the pull). Each band launches at one speed found by the probe to land in its lane at every
 *  difficulty's gravity; physics.js fire() launches from the same height whatever the pull, so it always does. */
export const SKILL_BANDS = [[0.3, 0.5, 2, 1919], [0.5, 0.7, 1, 1955], [0.7, 0.85, 0, 1982]];   // [from, to, lane, speed]
export function laneOfPull(p) { const b = SKILL_BANDS.find((x) => p >= x[0] && p < x[1]); return b ? b[2] : -1; }
export function plungeSpeed(p, gravity = 1800) {
  // tuned at gravity 1800; a launch reaches the same places at any gravity when scaled by sqrt(g)
  const k = Math.sqrt(gravity / 1800);
  return k * plungeSpeed1800(p);
}
function plungeSpeed1800(p) {
  p = Math.max(0, Math.min(1, p));
  if (p < 0.3) return 1150 + (1880 - 1150) * (p / 0.3);
  const b = SKILL_BANDS.find((x) => p >= x[0] && p < x[1]);
  if (b) return b[3];
  return 2005 + (2330 - 2005) * ((p - 0.85) / 0.15);
}

export function createGame(hooks = {}) {
  const rand = hooks.rand || Math.random;
  const say = hooks.onDmd || (() => {});
  const onEnd = hooks.onGameOver || (() => {});
  const onFx = hooks.onFx || (() => {});
  // Coaching lines (2026-12-21, Matt: "The objectives aren't clear ... Idk what's going on, I was just hitting it"):
  // at each moment that matters the game names it (`id`, plus numbers for the mission goals); the UI shows it in a
  // player's first games and answers true when it did, and the timeline logs that as "c:<id>" (who saw what).
  const onCoach = hooks.onCoach || (() => false);
  function coach(id, v) {
    if (G.demo) return;
    try { if (onCoach(id, v || {})) tl('e', `${cs()}c:${id}`); } catch (err) { console.error('[pinball] coach line failed', err); }
  }

  const T = TABLE;
  const PL = T.plunger;
  let world = null;

  const G = {
    T, phase: 'attract', demo: true, diff: 'medium', time: 0,
    score: 0, ball: 1, balls: 3, shootAgain: 0, extraCollected: 0,
    mult: 1, lanes: [false, false, false], skillLane: 0, skillOn: false, skillT: 0, skills: 0,
    standups: [false, false, false], kickLit: false,
    lockLit: false, locks: 0, multiball: false, jackpot: JACKPOT_START, superLit: false,
    loops: 0, combo: 0, comboT: 0, extraLit: false, extraGiven: false, ballOrbits: 0, ballRamps: 0, mbJackpots: 0,
    bumperHits: 0, bumperLevel: 1,
    saveT: 0, saveArmed: false, serveQueue: 0, pendingLaunch: [],
    bonusB: { bumpers: 0, targets: 0, loops: 0, lanes: 0, ramps: 0 },
    bonus: null,                 // { total, t, lines } while the bonus counts
    held: [],                    // [{ ball, t, why }] balls in the scoop
    flash: {},                   // id -> seconds of flash left (bumpers, slings, targets, scoop)
    pull: 0, pulling: false, pullT: 0,
    spin: 0, spinV: 0,           // spinner angle and speed (drawn)
    orbitT: {},                  // ball id -> time it went up the orbit
    dropDownT: 0,                // the bank resets this long after it is completed
    pts: {},                     // points by source (private log)
    rides: [],                   // [{ ball, s }] balls on the wire ramp, s = distance along it
    ramps: 0, rampCombo: 0, rampComboT: 0, comets: 0,
    missions: { done: [false, false, false, false, false], lit: true, next: 0, cur: null, rampsSince: 0, need: 2 },
    novaLit: false, nova: false,
    pace: 1, stopT: 0, fxK: 1, tilted: false, tiltLevel: 0, nudgeT: 0,
    lastChance: { on: false, n: 0, left: 0, t: 0, ball: null, watch: null, hop: 0 },
    log: { go: [], drains: [], saves: 0, kicks: 0, locks: 0, mb: 0, jp: [], skill: 0, sj: 0, eb: 0, flips: 0, ballScore: [], out: {}, search: 0, esc: 0 },
    get world() { return world; },
  };

  function add(src, n) {
    if (G.demo || G.tilted) return;
    G.score += n;
    G.pts[src] = (G.pts[src] || 0) + n;
  }
  function flash(id, s = 0.18) { G.flash[id] = s; }
  function msg(text, sub, opts) {
    if (!G.demo || (opts && opts.demoToo)) say({ text, sub, ...(opts || {}) });
    if (text) tl('e', `${cs()}!${String(text).replace(/\s+/g, '_')}${sub ? '/' + String(sub).replace(/\s+/g, '_') : ''}`);
  }
  // ---- the timeline (2026-12-21, Matt: "make sure you'll be able to get all the data from my tests"): the private
  // log's `tl` = { f: flips, e: events, s: ball place every 1 s, cut: tokens dropped at a cap }. Times in 1/100 s
  // of game time. f: "<t>L<x>,<y>,<vy/10>/<held>" (the lowest ball when the flipper went up, held in 1/100 s; R the
  // other side). e: "<t><code>" (P<pull> launch, B<n> ball starts, D<x>,<y>[s] drain [saved], !TEXT/SUB a call-out,
  // a switch: a sensor by its id alone, e.g. "rampIn", else "type:id", e.g. "drop:drop0"). s: "x,y" of the first ball in play, "-" none.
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

  let shadow = null, shadowDrain = false;
  function newWorld(gravity, flipLen) {
    world = createWorld(T, { rand, gravity, onEvent, flipLen });
    // the last chance's look-ahead (2026-12-23): a second, empty world that plays the next moment out
    shadow = createWorld(T, { rand: () => 0.5, gravity, flipLen, onEvent: (type) => { if (type === 'drain') shadowDrain = true; } });
  }
  /** Is this ball going down the middle? Plays 0.35 s of ball time ahead in the shadow world: no flip, and both
   *  flippers up now or 50 ms from now. A ball neither saves gets a last chance (a later flip may still save it, and the
   *  slow motion gives the player the time to make it). */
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
        if (s && s.vy < -200 && s.y < 1000) return false;   // sent back up the table
      }
      if (!shadowDrain) return false;
    }
    return true;
  }

  // ---- serving -----------------------------------------------------------------------------------
  /** A ball onto the plunger. While another ball still sits in the lane, an auto serve waits its turn
   *  (two balls placed on the same spot would fly as one). */
  function laneBusy() { return world.balls.some((b) => !b.held && b.x > PL.x0 && b.y > PL.y - 200); }
  function serve(auto) {
    if (auto && laneBusy()) { G.serveQueue++; G.phase = 'play'; return null; }
    const b = world.addBall(PL.ballX, PL.y - BALL_R);
    G.phase = 'play';
    G.skillOn = !auto && !G.multiball;
    G.skillT = 0;
    if (G.skillOn) coach('skill');
    if (auto) G.pendingLaunch.push({ ball: b, t: 0.6, p: 0.84 + rand() * 0.12 });
    return b;
  }
  function launchFrom(p, who) {
    const speed = plungeSpeed(p, world.G.gravity);
    const v = world.fire(speed);
    if (v > 0) {
      if (who === 'p') { G.log.go.push([+G.time.toFixed(2), +p.toFixed(2)]); tl('e', `${cs()}P${p.toFixed(2)}`); }
      if (!G.saveArmed && !G.demo) { G.saveT = TUNING[G.diff].save; G.saveArmed = true; }
      if (G.skillOn) G.skillT = 3.2;
    }
    return v;
  }

  // ---- the rules, by event -----------------------------------------------------------------------
  function onEvent(type, d) {
    if (type !== 'bumper' && type !== 'sling' && type !== 'spinner' && type !== 'hit' && type !== 'drain') {
      const id = d && (d.id != null ? d.id : d.tag);
      const has = id != null && typeof id !== 'object';
      tl('e', `${cs()}${type === 'sensor' && has ? id : type + (has ? ':' + id : '')}`);
    }
    // TILT: the table is dead; nothing scores or counts, a scoop still holds and lets go of the ball
    if (G.tilted && type !== 'drain' && type !== 'scoop' && type !== 'search' && type !== 'escape' && !(type === 'sensor' && d.id === 'rampIn')) return;
    switch (type) {
      case 'bumper': {
        G.bumperHits++; G.bonusB.bumpers++;
        add('bumper', PTS.bumper * G.bumperLevel);
        mission('bumper'); nova();
        flash(d.id, 0.16);
        onFx('bumper', d);
        if (G.bumperHits % 25 === 0 && G.bumperLevel < 5) { G.bumperLevel++; msg('BUMPERS', 'LEVEL ' + G.bumperLevel); }
        break;
      }
      case 'sling': add('sling', 10); nova(); flash(d.id, 0.14); onFx('sling', d); break;
      case 'comet': {
        G.comets++; G.log.comets = G.comets;
        add('comet', PTS.comet); mission('comet'); nova();
        flash('comet', 0.5);
        onFx('comet', { ...d, v: PTS.comet });
        break;
      }
      case 'rollover': {
        const i = +d.id.slice(3);
        if (G.skillOn && G.skillT > 0 && i === G.skillLane) {
          const v = 10000 + 5000 * G.skills;
          G.skills++; G.log.skill++;
          add('skill', v);
          msg('SKILL SHOT', fmt(v), { big: true, flash: true });
          onFx('skill', d);
        }
        G.skillOn = false;
        add('lane', 500); G.bonusB.lanes++; nova();
        G.lanes[i] = true; flash('topL' + i, 0.3);
        if (!G.lanes.every(Boolean)) coach('lanes');
        if (G.lanes.every(Boolean)) {
          G.lanes = [false, false, false];
          if (G.mult < 6) { G.mult++; msg('BONUS', G.mult + 'X'); } else { add('lane', 5000); msg('LANES', '5,000'); }
          onFx('lanes', d);
        }
        break;
      }
      case 'spinner': {
        const turns = Math.max(1, Math.min(12, Math.round(d.speed / 240)));
        G.spinV = Math.min(70, d.speed / 25) * -d.dir;
        add('spinner', 100 * turns); nova();
        break;
      }
      case 'sensor': onSensor(d); break;
      case 'standup': {
        const i = +d.id.slice(5);
        add('standup', 750); G.bonusB.targets++; flash(d.id, 0.2); mission('target'); nova();
        if (!G.standups[i]) { G.standups[i] = true; }
        if (G.standups.every(Boolean)) {
          G.standups = [false, false, false];
          if (G.kickLit) { add('standup', 10000); msg('TARGETS', '10,000'); } else { G.kickLit = true; msg('KICKBACK', 'LIT'); coach('kick'); }
          lightMission();
        }
        break;
      }
      case 'drop': {
        add('drop', 500); G.bonusB.targets++; onFx('drop', d); mission('target'); nova();
        if (Object.values(world.dropState).every((u) => !u)) {
          add('drop', 5000);
          G.dropDownT = 1.4;
          if (G.multiball && G.mbJackpots > 0 && !G.superLit) { G.superLit = true; msg('SUPER JACKPOT', 'IS LIT', { flash: true }); coach('super'); }
          else if (G.multiball) msg('TARGETS', '5,000');
          else if (!G.lockLit && G.locks < 2) { G.lockLit = true; msg('LOCK', 'IS LIT'); coach('lockLit'); }
          else msg('TARGETS', '5,000');
        }
        break;
      }
      case 'scoop': onScoop(d.ball); break;
      case 'drain': onDrain(d.ball); break;
      case 'hit': if (d.tag === 'flipper') onFx('flipHit', d); break;
      case 'search': G.log.search = (G.log.search || 0) + 1; break;
      case 'escape': G.log.esc = (G.log.esc || 0) + 1; break;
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
        G.loops++; G.bonusB.loops++;
        G.combo = G.comboT > 0 ? Math.min(PTS.comboMax, G.combo + 1) : 1;
        G.comboT = 4;
        const ov = orbitValue(G.ballOrbits, G.combo);
        G.ballOrbits++;
        add('orbit', ov);
        mission('orbit'); nova();
        flash('orbitArrow', 0.6);
        onFx('orbit', { ...d, v: ov });
        if (G.multiball) {
          add('jackpot', G.jackpot);
          G.log.jp.push(G.jackpot);
          msg('JACKPOT', fmt(G.jackpot), { big: true, flash: true });
          G.jackpot += JACKPOT_STEP; G.mbJackpots++;
          hitStop(HIT_STOP.jackpot);
          onFx('jackpot', d);
        } else if (!G.missions.cur) msg(G.combo >= 2 ? 'COMBO' : 'ORBIT', (G.combo >= 2 ? G.combo + 'X  ' : '') + fmt(ov));
        if (G.loops >= 8 && !G.extraGiven && !G.extraLit) { G.extraLit = true; msg('EXTRA BALL', 'IS LIT'); coach('extra'); }
      }
      return;
    }
    if (d.id === 'rampIn' && d.dir < 0) {
      // fast enough up the mouth = the ramp; the climb needs the same speed at any gravity
      if (-b.vy >= T.ramp.min * Math.sqrt(world.G.gravity / 1550) && !b.held) startRide(b);
      return;
    }
    if (d.dir <= 0) return;
    if (d.id === 'outL' || d.id === 'outR') G.log.out[d.id] = (G.log.out[d.id] || 0) + 1;
    if (d.id === 'inL' || d.id === 'inR') { add('inlane', 1000); flash(d.id + 'L', 0.4); }
    else if (d.id === 'outR') { add('outlane', PTS.outlane); flash('outRL', 0.6); }
    else if (d.id === 'outL') {
      if (G.kickLit) {
        G.kickLit = false; G.log.kicks++;
        world.kick(b, 0, -2150);
        b.x = T.kickback.x;
        flash('kick', 0.6);
        msg('KICKBACK', '', {});
        onFx('kick', d);
      } else add('outlane', PTS.outlane);
    }
  }

  function onScoop(b) {
    if (G.tilted) { G.held.push({ ball: b, t: 0.8, why: 'kick' }); return; }
    add('scoop', 2000); G.bonusB.targets++;
    flash('scoopArrow', 0.6);
    onFx('scoop', { ball: b });
    let hold = 1.1, why = 'kick';
    if (G.multiball && G.superLit) {
      const v = G.jackpot * 2;
      add('jackpot', v); G.log.sj++;
      G.superLit = false;
      msg('SUPER JACKPOT', fmt(v), { big: true, flash: true });
      hitStop(HIT_STOP.super);
      onFx('super', { ball: b });
    } else if (G.novaLit && !G.multiball) {
      G.novaLit = false; why = 'mb'; hold = 2.6;
      startMultiball(true);
    } else if (G.extraLit && !G.multiball) {
      G.extraLit = false; G.extraGiven = true; G.shootAgain++; G.log.eb++;
      msg('EXTRA BALL', '', { big: true, flash: true });
      onFx('extraBall', { ball: b });
    } else if (G.lockLit && !G.multiball) {
      // a lit lock comes before a mission (2026-12-21: missions always won the scoop, so multiball almost never came)
      G.lockLit = false; G.locks++; G.log.locks++;
      G.dropDownT = Math.max(G.dropDownT, 0.01);
      if (G.locks >= 2) { startMultiball(); why = 'mb'; hold = 2.2; }
      else { msg('BALL LOCKED', 'LOCK ' + G.locks, {}); coach('lock1'); onFx('lock', { ball: b }); }
    } else if (G.missions.lit && !G.missions.cur && !G.multiball) {
      startMission(); hold = 1.8;
    } else if (!G.multiball && !G.missions.cur) coach('scoopNone');
    G.held.push({ ball: b, t: hold, why });
  }
  /** What the scoop gives next (render.js colours its arrow by it; goals() names it). */
  function scoopAward() {
    if (G.multiball) return G.superLit ? 'super' : null;
    if (G.novaLit) return 'nova';
    if (G.extraLit) return 'extra';
    if (G.lockLit) return 'lock';
    if (G.missions.lit && !G.missions.cur) return 'mission';
    return null;
  }
  /** The scoreboard's "what to shoot next", a few short lines it cycles between call-outs (2026-12-21). */
  function goals() {
    const out = [];
    const a = scoopAward();
    if (G.multiball) {
      if (a === 'super') out.push('SUPER JACKPOT', 'SHOOT SCOOP');
      else { out.push('JACKPOT ' + fmt(G.jackpot), 'SHOOT ORBIT'); if (G.mbJackpots > 0) out.push('TARGETS = SUPER'); }
      return out;
    }
    if (a) out.push({ nova: 'SUPERNOVA', extra: 'EXTRA BALL', lock: 'LOCK IS LIT', mission: 'MISSION IS LIT' }[a], 'SHOOT SCOOP');
    if (!G.lockLit && G.locks < 2 && a !== 'lock') out.push('HIT TARGETS');
    if (!G.missions.lit && !G.missions.cur && !G.novaLit) out.push('SHOOT RAMP');
    return out;
  }
  /** MISSION lit again (a ramp or the standups; never at once after a miss, 2026-12-21). */
  function lightMission() {
    const M = G.missions;
    if (M.lit || M.cur || G.novaLit || G.nova) return;
    M.lit = true; M.rampsSince = 0;
    msg('MISSION', 'IS LIT');
    coach('missionLit');
  }

  function startMultiball(supernova) {
    G.multiball = true; G.mbJackpots = 0;
    if (supernova) { G.nova = true; G.log.nova = (G.log.nova || 0) + 1; }
    else { G.locks = 0; G.log.mb++; }
    G.superLit = false;
    G.saveT = supernova ? 15 : 10; G.saveArmed = true;
    msg(supernova ? 'SUPERNOVA' : 'MULTIBALL', '', { big: true, flash: true, long: true });
    hitStop(supernova ? HIT_STOP.supernova : HIT_STOP.multiball);
    onFx(supernova ? 'supernova' : 'multiball', {});
    coach(supernova ? 'nova' : 'mb');
    serve(true); serve(true);
  }
  function endMultiball() {
    G.multiball = false; G.superLit = false;
    if (G.nova) {
      // the planets start again
      G.nova = false;
      G.missions.done = [false, false, false, false, false]; G.missions.next = 0; G.missions.lit = true; G.missions.made = 0;
      msg('SUPERNOVA', 'OVER');
    } else msg('MULTIBALL', 'OVER');
  }

  // ---- the ramp ------------------------------------------------------------------------------------
  const RP = T.ramp.path;
  const RL = [0];
  for (let i = 1; i < RP.length; i++) RL.push(RL[i - 1] + Math.hypot(RP[i].x - RP[i - 1].x, RP[i].y - RP[i - 1].y));
  const RAMP_LEN = RL[RL.length - 1];
  function rampAt(s) {
    let i = 1;
    while (i < RL.length - 1 && RL[i] < s) i++;
    const k = Math.max(0, Math.min(1, (s - RL[i - 1]) / ((RL[i] - RL[i - 1]) || 1)));
    return { x: RP[i - 1].x + (RP[i].x - RP[i - 1].x) * k, y: RP[i - 1].y + (RP[i].y - RP[i - 1].y) * k };
  }
  function startRide(b) {
    world.hold(b, b.x, b.y);
    b.onRamp = true;
    G.rides.push({ ball: b, s: 0 });
    flash('rampArrow', 0.5);
  }
  function rampDone(b) {
    if (G.tilted) return;
    G.ramps++; G.bonusB.ramps++; G.log.ramps = G.ramps;
    G.rampCombo = G.rampComboT > 0 ? Math.min(PTS.comboMax, G.rampCombo + 1) : 1;
    G.rampComboT = 6;
    const rv = rampValue(G.ballRamps, G.rampCombo);
    G.ballRamps++;
    add('ramp', rv);
    if (G.multiball) add('ramp', PTS.rampMb);
    mission('ramp'); nova();
    if (G.rampCombo >= 2) hitStop(HIT_STOP.combo);
    onFx('ramp', { ball: b, v: rv + (G.multiball ? PTS.rampMb : 0), combo: G.rampCombo });
    if (!G.missions.cur) {
      if (G.rampCombo >= 2) msg('RAMP COMBO', G.rampCombo + 'X  ' + fmt(rv));
      else { msg('RAMP', fmt(rv)); coach('ramp'); }
      if (!G.missions.lit && !G.novaLit && !G.nova) {
        G.missions.rampsSince++;
        if (G.missions.rampsSince >= G.missions.need) lightMission();
      }
    }
  }

  // ---- missions --------------------------------------------------------------------------------------
  function startMission() {
    const M = G.missions;
    // M.next is a place in ORDER; the first one not done yet
    let k = M.next;
    for (let j = 0; j < 5 && M.done[ORDER[k]]; j++) k = (k + 1) % 5;
    const i = ORDER[k];
    M.lit = false;
    M.cur = { i, t: MISSIONS[i].secs * (TUNING[G.diff].mission || 1), n: 0, at: G.time };
    M.next = (k + 1) % 5;
    G.log.missions = G.log.missions || [];
    msg('MISSION ' + (k + 1), MISSIONS[i].name, { big: true, long: true });   // its place in the order
    coach('m_' + MISSIONS[i].id, { n: MISSIONS[i].goal, s: Math.round(M.cur.t) });
    onFx('mission', {});
  }
  /** A switch counted toward the running mission. */
  function mission(kind) {
    const M = G.missions, c = M.cur;
    if (!c || G.demo) return;
    const def = MISSIONS[c.i];
    if (def.id !== kind) return;
    add('mission', def.each);
    c.n++;
    if (c.n >= def.goal) endMission(true);
    else if (kind !== 'bumper' || c.n % 5 === 0) msg(def.name, (def.goal - c.n) + ' MORE');
  }
  function endMission(made) {
    const M = G.missions, c = M.cur;
    if (!c) return;
    const def = MISSIONS[c.i];
    if (G.log.missions && G.log.missions.length < 60) G.log.missions.push([c.i, made ? 1 : 0, +G.time.toFixed(1)]);
    M.cur = null; M.rampsSince = 0;
    if (made) {
      M.done[c.i] = true; M.made = (M.made || 0) + 1; M.need = 2;
      add('mission', def.award);
      msg(def.name, fmt(def.award), { big: true, flash: true });
      hitStop(HIT_STOP.missionDone);
      onFx('missionDone', {});
      if (M.made >= NOVA_NEED) { G.novaLit = true; M.lit = false; msg('SUPERNOVA', 'IS LIT', { flash: true }); coach('novaLit'); }
    } else {
      // a missed mission is relit by a ramp or the standups, never at once (2026-12-21: it hid a lit lock)
      msg(def.name, 'OVER');
      M.need = 1;
    }
  }
  function nova() { if (G.nova && G.multiball) add('supernova', NOVA_EACH); }

  function liveBalls() { return world.balls.length + G.serveQueue; }

  function onDrain(b) {
    delete G.orbitT[b.id];
    if (G.demo) { if (liveBalls() === 0) serve(true); return; }
    const LC = G.lastChance;
    if (LC.watch === b) { LC.watch = null; LC.on = false; tl('e', `${cs()}LCx`); }
    tl('e', `${cs()}D${Math.round(b.x)},${Math.round(b.y)}${G.saveT > 0 ? 's' : ''}`);
    const left = liveBalls();
    if (G.saveT > 0) {
      G.log.saves++;
      msg('BALL SAVED', '', {});
      serve(true);
      return;
    }
    if (G.multiball) {
      if (left <= 1) endMultiball();
      if (left >= 1) return;
    }
    if (left > 0) return;
    // the ball is over
    G.log.drains.push([+G.time.toFixed(1), G.ball, G.score]);
    endOfBall();
  }

  function endOfBall() {
    const B = G.bonusB;
    const base = B.bumpers * BONUS.bumpers + B.targets * BONUS.targets + B.loops * BONUS.loops + B.ramps * BONUS.ramps + B.lanes * BONUS.lanes;
    // a mission the drain ended says so first (2026-12-21: it just vanished)
    let lost = null;
    const mc = G.missions.cur;
    if (mc) {
      lost = G.tilted ? null : MISSIONS[mc.i].name;
      if (G.log.missions && G.log.missions.length < 60) G.log.missions.push([mc.i, 0, +G.time.toFixed(1)]);
      G.missions.cur = null; G.missions.need = 1; G.missions.rampsSince = 0;
    }
    const t0 = lost ? BONUS_LOST : 0;
    const skip = t0 + BONUS_COUNT;
    // a tilted ball loses its bonus (the scoreboard says TILT instead)
    G.bonus = G.tilted ? { base: 0, mult: 1, total: 0, t: 0, lost: null, t0: 0, skip: 1.2, end: 1.6, tilt: true }
      : { base, mult: G.mult, total: base * G.mult, t: 0, lost, t0, skip, end: skip + 0.7 };
    G.phase = 'bonus';
    say({ bonus: G.bonus });
  }

  function nextBall() {
    add('bonus', G.bonus ? G.bonus.total : 0);
    G.log.ballScore.push(G.score);
    G.bonus = null;
    G.bonusB = { bumpers: 0, targets: 0, loops: 0, lanes: 0, ramps: 0 };
    G.mult = 1; G.lanes = [false, false, false]; G.combo = 0; G.rampCombo = 0; G.rampComboT = 0; G.ballOrbits = 0; G.ballRamps = 0;
    if (G.nova) { G.nova = false; G.missions.done = [false, false, false, false, false]; G.missions.next = 0; G.missions.lit = true; G.missions.made = 0; }
    G.multiball = false; G.superLit = false;
    untilt();
    G.lastChance.left = TUNING[G.diff].lc || 0; G.lastChance.on = false; G.lastChance.watch = null;
    if (G.shootAgain > 0) { G.shootAgain--; msg('SHOOT AGAIN', '', {}); }
    else G.ball++;
    if (G.ball > G.balls) { gameOver(); return; }
    if (TUNING[G.diff].kickEveryBall) G.kickLit = true;
    if (!G.missions.lit && !G.missions.cur && !G.novaLit) lightMission();   // each new ball starts with MISSION lit
    G.saveArmed = false; G.saveT = 0;
    G.skillLane = Math.floor(rand() * 3);
    serve(false);
    if (G.shootAgain === 0) say({ ball: G.ball });
    tl('e', `${cs()}B${G.ball}`);
  }

  function gameOver() {
    G.phase = 'over';
    onEnd(summary());
  }

  function summary() {
    return {
      score: G.score, diff: G.diff, balls: G.balls, secs: Math.round(G.time),
      loops: G.loops, jackpots: G.log.jp.length + G.log.sj, multiballs: G.log.mb, skills: G.log.skill,
      ramps: G.ramps, missions: (G.log.missions || []).filter((m) => m[1] === 1).length, comets: G.comets,
      extraBalls: G.log.eb, saves: G.log.saves, bumpers: G.bumperHits,
    };
  }

  // ---- the clock -----------------------------------------------------------------------------------
  // ---- the feel pass (2026-12-23): hit-stop, the nudge and the tilt, the last chance ---------------------------------
  /** Is a ball near the flippers (a freeze there would cost the player a flip)? */
  function nearFlippers() { return world.balls.some((b) => !b.held && !b.onRamp && b.y > 840 && b.x < PL.x0 - 2); }
  function hitStop(s) {
    if (G.demo || nearFlippers()) return;
    G.stopT = Math.max(G.stopT, s);
  }
  /** A nudge: (dx, dy) is the swipe's direction on the screen (dy < 0 = up). True when it bumped the table. */
  function nudge(dx = 0, dy = -1) {
    if (!world || G.demo || G.phase !== 'play' || G.tilted || G.nudgeT > 0) return false;
    if (!world.balls.some((b) => !b.held && !b.onRamp && !world.onPlunger(b) && b.x < PL.x0 - 2)) return false;
    G.nudgeT = NUDGE.every;
    const l = Math.hypot(dx, dy) || 1;
    let ux = dx / l, uy = dy / l;
    if (uy > -0.5) { uy = -0.5; ux = Math.sign(ux || 1) * 0.866; }   // a nudge always has some lift
    const LC = G.lastChance;
    let save = false;
    if (LC.on && LC.ball && world.balls.includes(LC.ball) && !LC.ball.held && LC.ball.y < 1068) {
      // the last chance: the bump hops the ball up and onto a flipper (the side the swipe leans to, else the nearer)
      const b = LC.ball;
      const side = Math.abs(ux) > 0.3 ? Math.sign(ux) : (b.x < 279 ? -1 : 1);
      // straight up first, clear of the flipper tips for a moment (it sits among them: 1.5 units to spare), then it
      // drifts to the side and comes down on a flipper (tools/pinball-probes/lastchance.mjs: 98% land on one)
      b.y -= 2; b.vy = -NUDGE.hopUp; b.vx = (279 - b.x) * 6;
      b.ghost = Math.max(NUDGE.ghost, (b.y - 990) / NUDGE.hopUp + 0.02);   // until it is up above the tips
      LC.drift = { ball: b, side, t: NUDGE.driftT };
      LC.on = false; LC.hop = 0.45; save = true;
      tl('e', `${cs()}LCn`);
    } else world.nudge(ux * NUDGE.side, uy * NUDGE.up);   // uy is -0.5 or less: always a lift
    G.log.nudges = (G.log.nudges || 0) + 1;
    G.tiltLevel += 1;
    let mark = '';
    if (G.tiltLevel >= NUDGE.tilt) { tilt(); mark = 't'; }
    else if (G.tiltLevel >= NUDGE.warn) { msg('WARNING', '', { flash: true }); mark = 'w'; onFx('warning', {}); }
    tl('e', `${cs()}N${ux < -0.3 ? 'l' : ux > 0.3 ? 'r' : ''}${mark}`);
    onFx('nudge', { dx: ux, dy: uy, save });
    return true;
  }
  function tilt() {
    G.tilted = true; G.log.tilts = (G.log.tilts || 0) + 1;
    world.dead = true;
    for (const f of world.flippers) { if (f.pressed) flipDone(f.id); f.pressed = false; }
    G.saveT = 0; G.kickLit = false; G.serveQueue = 0;
    G.lastChance.on = false;
    msg('TILT', '', { big: true, long: true });
    onFx('tilt', {});
  }
  function untilt() { G.tilted = false; G.tiltLevel = 0; if (world) world.dead = false; }
  /** The last chance: the last ball in play heads into the gap between the flippers, no flipper touching it. */
  function lastChanceCheck() {
    const LC = G.lastChance;
    if (LC.on || LC.left <= 0 || G.saveT > 0 || G.multiball || G.tilted || G.phase !== 'play' || liveBalls() !== 1 || G.held.length) return;
    const b = world.balls[0];
    // below y 1050 the ball is under the flipper tips: past saving
    if (!b || b.held || b.onRamp || b.x > PL.x0 - 2 || b.vy < 120 || b.y < 900 || b.y > 1050) return;
    const px = b.x + b.vx * (1022 - b.y) / b.vy;
    if (Math.abs(px - 279) > 40) return;
    if (!sureDrain(b)) return;
    LC.on = true; LC.left--; LC.n++; LC.t = TUNING[G.diff].lcSecs; LC.ball = b; LC.watch = b;
    G.log.lc = G.log.lc || [0, 0]; G.log.lc[0]++;
    tl('e', `${cs()}LC`);
    msg('NUDGE', '', { big: true, flash: true });
    onFx('lastChance', { ball: b });
  }

  function update(dt) {
    G.time += dt;
    if (G.tl && !G.demo && G.time >= G.tl.nextS) {
      G.tl.nextS = Math.max(G.tl.nextS + 1, G.time - 0.5);
      const b = G.phase === 'play' && world.balls.find((x) => !world.onPlunger(x));
      tl('s', b ? `${Math.round(b.x)},${Math.round(b.y)}` : '-');
    }
    // timers
    for (const k in G.flash) { G.flash[k] -= dt; if (G.flash[k] <= 0) delete G.flash[k]; }
    if (G.comboT > 0) G.comboT -= dt;
    if (G.rampComboT > 0) G.rampComboT -= dt;
    // the running mission's clock runs while a ball is in play
    // the world's time this frame: the difficulty's pace, a hit-stop's freeze, a last chance's slow motion (2026-12-23)
    if (G.nudgeT > 0) G.nudgeT -= dt;
    if (G.tiltLevel > 0) G.tiltLevel = Math.max(0, G.tiltLevel - NUDGE.decay * dt);
    const LC = G.lastChance;
    if (!G.demo && world) lastChanceCheck();
    // the moment ends when its time is up or the ball has sunk under the flipper tips
    if (LC.on) { LC.t -= dt; if (LC.t <= 0 || !LC.ball || !world.balls.includes(LC.ball) || LC.ball.y > 1068) LC.on = false; }
    if (LC.hop > 0) LC.hop -= dt;
    if (LC.drift) { LC.drift.t -= dt * G.pace * G.fxK; if (LC.drift.t <= 0) { LC.drift.ball.vx = LC.drift.side * NUDGE.hopSide; LC.drift = null; } }
    if (LC.watch && world.balls.includes(LC.watch) && LC.watch.y < 820) {
      // back in play: the last chance saved it
      LC.watch = null; G.log.lc[1]++; tl('e', `${cs()}LCs`); onFx('lcSave', {});
    }
    const slowTo = LC.on ? NUDGE.slow : LC.hop > 0 ? 0.45 : 1;
    G.fxK += (slowTo - G.fxK) * Math.min(1, dt * (slowTo < G.fxK ? 45 : 7));
    let wk = G.pace * G.fxK;
    if (G.stopT > 0) { G.stopT -= dt; wk = 0; }
    G.worldK = wk;
    const wdt = dt * wk;
    const mc = G.missions.cur;
    if (mc && G.phase === 'play' && world.balls.some((b) => !b.held && !world.onPlunger(b))) { mc.t -= wdt; if (mc.t <= 0) endMission(false); }
    if (world.comet) world.comet.speedK = (G.missions.cur && MISSIONS[G.missions.cur.i].id === 'comet') ? 1.9 : G.nova ? 1.5 : 1;
    // balls on the wire ramp
    for (let i = G.rides.length - 1; i >= 0; i--) {
      const r = G.rides[i];
      if (!world.balls.includes(r.ball)) { G.rides.splice(i, 1); continue; }
      r.s += T.ramp.speed * wdt;
      const p = rampAt(Math.min(r.s, RAMP_LEN));
      r.ball.x = p.x; r.ball.y = p.y;
      if (r.s >= RAMP_LEN) {
        G.rides.splice(i, 1);
        r.ball.onRamp = false;
        world.release(r.ball, T.ramp.exit.x, T.ramp.exit.y);
        rampDone(r.ball);
      }
    }
    if (G.saveT > 0 && G.phase === 'play') {
      // the save clock runs only while a ball is in play off the plunger
      if (world.balls.some((b) => !world.onPlunger(b) && !b.held)) G.saveT -= dt;
    }
    if (G.skillT > 0) { G.skillT -= dt; if (G.skillT <= 0) G.skillOn = false; }
    if (G.skillOn && G.skillT <= 0 && !G.pulling && world.balls.some((b) => world.onPlunger(b))) {
      // the lit lane steps along while the ball waits on the plunger, and holds still while it is pulled (2026-12-21:
      // it moved on mid-pull, so the pull you chose no longer matched it)
      G.skillLane = Math.floor(G.time / 0.55) % 3;
    }
    if (G.dropDownT > 0) {
      G.dropDownT -= dt;
      // the bank rises only once no ball sits in its slot (a ball there would be trapped on top of it)
      if (G.dropDownT <= 0) {
        if (world.balls.some((b) => !b.held && b.x > 196 && b.x < 344 && b.y > 440 && b.y < 500)) G.dropDownT = 0.25;
        else world.resetDrops();
      }
    }
    G.spin += G.spinV * dt; G.spinV *= Math.pow(0.25, dt);

    // the plunger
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
    // scoop holds
    for (let i = G.held.length - 1; i >= 0; i--) {
      const h = G.held[i];
      h.t -= dt;
      if (h.t <= 0) {
        G.held.splice(i, 1);
        const e = T.scoop.eject;
        world.release(h.ball, e.x + (rand() - 0.5) * 80, e.y + (rand() - 0.5) * 60);
        h.ball.x -= 6; h.ball.y += 10;
        onFx('eject', { ball: h.ball });
      }
    }
    if (G.phase === 'bonus') {
      G.bonus.t += dt;
      if (G.bonus.t > G.bonus.end) nextBall();
    }
    G.award = scoopAward();   // what the scoop gives next (render.js)
    if (G.demo) robot(dt);
    // the flippers keep working while the bonus counts (2026-12-17, Matt: "the flippers freeze for a second or two")
    if (G.phase !== 'over' && wdt > 0) world.step(wdt);
  }

  // ---- the robot (attract demo; the probes) ------------------------------------------------------
  const bot = { L: 0, R: 0, plunge: -1 };
  function robot(dt, skill = 0.75) {
    for (const f of world.flippers) {
      const side = f.id;
      let want = false;
      for (const b of world.balls) {
        if (b.held) continue;
        const dx = b.x - f.x, dy = b.y - f.y;
        const onSide = side === 'L' ? b.x < 279 + 10 : b.x > 279 - 10;
        if (onSide && Math.hypot(dx, dy) < f.len + 22 && dy < 40 && b.vy > -150) {
          // flip when the ball is a little out along the flipper (that is where the shots come from)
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

  // ---- public ------------------------------------------------------------------------------------
  function reset(diff, demo) {
    const tn = TUNING[diff] || TUNING.medium;
    G.diff = TUNING[diff] ? diff : 'medium';
    G.demo = !!demo; G.time = 0;
    G.tl = { f: '', e: '', s: '', cut: {}, pend: { L: null, R: null }, nextS: 0 };
    G.score = 0; G.ball = 1; G.balls = tn.balls; G.shootAgain = 0;
    G.mult = 1; G.lanes = [false, false, false]; G.skillLane = Math.floor(rand() * 3); G.skillOn = false; G.skillT = 0; G.skills = 0;
    G.standups = [false, false, false]; G.kickLit = tn.kickStart;
    G.lockLit = false; G.locks = 0; G.multiball = false; G.jackpot = JACKPOT_START; G.superLit = false;
    G.loops = 0; G.combo = 0; G.comboT = 0; G.extraLit = false; G.extraGiven = false; G.ballOrbits = 0; G.ballRamps = 0; G.mbJackpots = 0;
    G.bumperHits = 0; G.bumperLevel = 1; G.saveT = 0; G.saveArmed = false; G.pendingLaunch = []; G.serveQueue = 0;
    G.bonusB = { bumpers: 0, targets: 0, loops: 0, lanes: 0, ramps: 0 }; G.bonus = null; G.held = []; G.flash = {};
    G.pull = 0; G.pulling = false; G.pullT = 0; G.orbitT = {}; G.dropDownT = 0; G.pts = {};
    G.rides = []; G.ramps = 0; G.rampCombo = 0; G.rampComboT = 0; G.comets = 0;
    G.missions = { done: [false, false, false, false, false], lit: true, next: 0, cur: null, rampsSince: 0, need: 2, made: 0 };
    G.novaLit = false; G.nova = false;
    G.pace = demo ? 1 : (tn.pace || 1); G.stopT = 0; G.fxK = 1; G.worldK = G.pace; G.nudgeT = 0;
    G.lastChance = { on: false, n: 0, left: demo ? 0 : (tn.lc || 0), t: 0, ball: null, watch: null, hop: 0 };
    G.log = { go: [], drains: [], saves: 0, kicks: 0, locks: 0, mb: 0, jp: [], skill: 0, sj: 0, eb: 0, flips: 0, ballScore: [], out: {}, search: 0, esc: 0, nudges: 0, tilts: 0, lc: [0, 0] };
    newWorld(tn.gravity, tn.flip);
    untilt();
    serve(!!demo);
  }

  Object.assign(G, {
    update, reset, summary, goals, scoopAward, nudge,
    start(diff) { reset(diff, false); },
    attract() { reset('medium', true); },
    /** A flipper button. Lane change: each press moves the lit top lanes one step that way. */
    flip(side, on) {
      if (!world || G.phase === 'over' || G.demo) return;
      // a flip during the bonus count skips to its total, as on a real machine
      if (on && G.phase === 'bonus' && G.bonus && G.bonus.t < G.bonus.skip) G.bonus.t = G.bonus.skip;
      const f = world.flipper(side);
      if (!f) return;
      if (G.tilted) { if (f.pressed) { flipDone(side); f.pressed = false; } return; }   // TILT: the flippers are dead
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
    /** The plunger: hold to pull back, release to launch. */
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
  });
  Object.defineProperty(G, 'privateLog', {
    get() {
      const L = G.log;
      const out = {
        v: RULES_V, diff: G.diff, score: G.score, secs: Math.round(G.time), balls: G.balls, ball: G.ball,
        pts: { ...G.pts }, go: L.go.slice(0, 200), drains: L.drains, saves: L.saves, kicks: L.kicks, locks: L.locks,
        mb: L.mb, jp: L.jp.slice(0, 100), sj: L.sj, skill: L.skill, eb: L.eb, flips: L.flips, loops: G.loops,
        bumpers: G.bumperHits, ballScore: L.ballScore, out: L.out, search: L.search, esc: L.esc,
        ramps: G.ramps, comets: G.comets, nova: L.nova || 0,
        // rules v3 (2026-12-23): nudges, tilts, last chances [given, saved]
        nudges: L.nudges || 0, tilts: L.tilts || 0, lc: L.lc || [0, 0],
        // every mission tried: [mission, 1 made / 0 missed / -1 still running, time]
        missions: (L.missions || []).slice(0, 60).concat(G.missions.cur ? [[G.missions.cur.i, -1, +G.time.toFixed(1)]] : []),
        tl: G.tl ? { f: G.tl.f, e: G.tl.e, s: G.tl.s, cut: { ...G.tl.cut } } : null,
      };
      // the play log keeps 20,000 characters (js/game-stats.js X_MAX): shorten the ball places, then the flips, so
      // the whole log always arrives as readable JSON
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

export function fmt(n) { return (Math.max(0, Math.floor(n)) | 0).toLocaleString('en-US'); }
