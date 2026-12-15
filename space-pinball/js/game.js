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
//   end of ball bonus: (bumpers x 10 + targets x 500 + orbits x 1,000 + lanes x 250) x multiplier

import { TABLE, BALL_R } from './table.js';
import { createWorld } from './physics.js';

export const DIFFS = ['easy', 'medium', 'hard'];
export const TUNING = {
  easy: { balls: 5, save: 12, gravity: 1400, kickEveryBall: true, kickStart: true },
  medium: { balls: 3, save: 8, gravity: 1550, kickEveryBall: false, kickStart: true },
  hard: { balls: 3, save: 5, gravity: 1700, kickEveryBall: false, kickStart: false },
};
export const JACKPOT_START = 50000;
export const JACKPOT_STEP = 25000;

/** Plunge strength (0..1 pull) to launch speed. Shaped so the middle of the pull (0.35-0.8) is the
 *  top-lane window (the skill shot), a short pull dribbles out, a full one goes round the arch. */
export function plungeSpeed(p, gravity = 1800) {
  // tuned at gravity 1800; a launch reaches the same places at any gravity when scaled by sqrt(g)
  const k = Math.sqrt(gravity / 1800);
  return k * plungeSpeed1800(p);
}
function plungeSpeed1800(p) {
  p = Math.max(0, Math.min(1, p));
  if (p < 0.35) return 1150 + (1885 - 1150) * (p / 0.35);
  if (p < 0.8) return 1885 + (2005 - 1885) * ((p - 0.35) / 0.45);
  return 2005 + (2330 - 2005) * ((p - 0.8) / 0.2);
}

export function createGame(hooks = {}) {
  const rand = hooks.rand || Math.random;
  const say = hooks.onDmd || (() => {});
  const onEnd = hooks.onGameOver || (() => {});
  const onFx = hooks.onFx || (() => {});

  const T = TABLE;
  const PL = T.plunger;
  let world = null;

  const G = {
    T, phase: 'attract', demo: true, diff: 'medium', time: 0,
    score: 0, ball: 1, balls: 3, shootAgain: 0, extraCollected: 0,
    mult: 1, lanes: [false, false, false], skillLane: 0, skillOn: false, skillT: 0, skills: 0,
    standups: [false, false, false], kickLit: false,
    lockLit: false, locks: 0, multiball: false, jackpot: JACKPOT_START, superLit: false,
    loops: 0, combo: 0, comboT: 0, extraLit: false, extraGiven: false,
    bumperHits: 0, bumperLevel: 1,
    saveT: 0, saveArmed: false, serveQueue: 0, pendingLaunch: [],
    bonusB: { bumpers: 0, targets: 0, loops: 0, lanes: 0 },
    bonus: null,                 // { total, t, lines } while the bonus counts
    held: [],                    // [{ ball, t, why }] balls in the scoop
    flash: {},                   // id -> seconds of flash left (bumpers, slings, targets, scoop)
    pull: 0, pulling: false, pullT: 0,
    spin: 0, spinV: 0,           // spinner angle and speed (drawn)
    orbitT: {},                  // ball id -> time it went up the orbit
    dropDownT: 0,                // the bank resets this long after it is completed
    pts: {},                     // points by source (private log)
    log: { go: [], drains: [], saves: 0, kicks: 0, locks: 0, mb: 0, jp: [], skill: 0, sj: 0, eb: 0, flips: 0, ballScore: [], out: {}, search: 0, esc: 0 },
    get world() { return world; },
  };

  function add(src, n) {
    if (G.demo) return;
    G.score += n;
    G.pts[src] = (G.pts[src] || 0) + n;
  }
  function flash(id, s = 0.18) { G.flash[id] = s; }
  function msg(text, sub, opts) { if (!G.demo || (opts && opts.demoToo)) say({ text, sub, ...(opts || {}) }); }

  function newWorld(gravity) {
    world = createWorld(T, { rand, gravity, onEvent });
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
    if (auto) G.pendingLaunch.push({ ball: b, t: 0.6, p: 0.84 + rand() * 0.12 });
    return b;
  }
  function launchFrom(p, who) {
    const speed = plungeSpeed(p, world.G.gravity);
    const v = world.fire(speed);
    if (v > 0) {
      if (who === 'p') G.log.go.push([+G.time.toFixed(2), +p.toFixed(2)]);
      if (!G.saveArmed && !G.demo) { G.saveT = TUNING[G.diff].save; G.saveArmed = true; }
      if (G.skillOn) G.skillT = 3.2;
    }
    return v;
  }

  // ---- the rules, by event -----------------------------------------------------------------------
  function onEvent(type, d) {
    switch (type) {
      case 'bumper': {
        G.bumperHits++; G.bonusB.bumpers++;
        add('bumper', 100 * G.bumperLevel);
        flash(d.id, 0.16);
        onFx('bumper', d);
        if (G.bumperHits % 25 === 0 && G.bumperLevel < 5) { G.bumperLevel++; msg('BUMPERS', 'LEVEL ' + G.bumperLevel); }
        break;
      }
      case 'sling': add('sling', 10); flash(d.id, 0.14); onFx('sling', d); break;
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
        add('lane', 500); G.bonusB.lanes++;
        G.lanes[i] = true; flash('topL' + i, 0.3);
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
        add('spinner', 100 * turns);
        break;
      }
      case 'sensor': onSensor(d); break;
      case 'standup': {
        const i = +d.id.slice(5);
        add('standup', 750); G.bonusB.targets++; flash(d.id, 0.2);
        if (!G.standups[i]) { G.standups[i] = true; }
        if (G.standups.every(Boolean)) {
          G.standups = [false, false, false];
          if (G.kickLit) { add('standup', 10000); msg('TARGETS', '10,000'); } else { G.kickLit = true; msg('KICKBACK', 'LIT'); }
        }
        break;
      }
      case 'drop': {
        add('drop', 500); G.bonusB.targets++; onFx('drop', d);
        if (Object.values(world.dropState).every((u) => !u)) {
          add('drop', 5000);
          G.dropDownT = 1.4;
          if (G.multiball && G.mbJackpots > 0 && !G.superLit) { G.superLit = true; msg('SUPER JACKPOT', 'IS LIT', { flash: true }); }
          else if (G.multiball) msg('TARGETS', '5,000');
          else if (!G.lockLit && G.locks < 2) { G.lockLit = true; msg('LOCK', 'IS LIT'); }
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
        G.combo = G.comboT > 0 ? G.combo + 1 : 1;
        G.comboT = 4;
        add('orbit', 2500 * G.combo);
        flash('orbitArrow', 0.6);
        onFx('orbit', d);
        if (G.multiball) {
          add('jackpot', G.jackpot);
          G.log.jp.push(G.jackpot);
          msg('JACKPOT', fmt(G.jackpot), { big: true, flash: true });
          G.jackpot += JACKPOT_STEP; G.mbJackpots++;
          onFx('jackpot', d);
        } else if (G.combo >= 2) msg('COMBO', G.combo + 'X  ' + fmt(2500 * G.combo));
        else msg('ORBIT', fmt(2500));
        if (G.loops >= 6 && !G.extraGiven && !G.extraLit) { G.extraLit = true; msg('EXTRA BALL', 'IS LIT'); }
      }
      return;
    }
    if (d.dir <= 0) return;
    if (d.id === 'outL' || d.id === 'outR') G.log.out[d.id] = (G.log.out[d.id] || 0) + 1;
    if (d.id === 'inL' || d.id === 'inR') { add('inlane', 1000); flash(d.id + 'L', 0.4); }
    else if (d.id === 'outR') { add('outlane', 5000); flash('outRL', 0.6); }
    else if (d.id === 'outL') {
      if (G.kickLit) {
        G.kickLit = false; G.log.kicks++;
        world.kick(b, 0, -2150);
        b.x = T.kickback.x;
        flash('kick', 0.6);
        msg('KICKBACK', '', {});
        onFx('kick', d);
      } else add('outlane', 5000);
    }
  }

  function onScoop(b) {
    add('scoop', 2000); G.bonusB.targets++;
    flash('scoopArrow', 0.6);
    onFx('scoop', { ball: b });
    let hold = 1.1, why = 'kick';
    if (G.multiball && G.superLit) {
      const v = G.jackpot * 2;
      add('jackpot', v); G.log.sj++;
      G.superLit = false;
      msg('SUPER JACKPOT', fmt(v), { big: true, flash: true });
      onFx('jackpot', { ball: b });
    } else if (G.extraLit && !G.multiball) {
      G.extraLit = false; G.extraGiven = true; G.shootAgain++; G.log.eb++;
      msg('EXTRA BALL', '', { big: true, flash: true });
    } else if (G.lockLit && !G.multiball) {
      G.lockLit = false; G.locks++; G.log.locks++;
      G.dropDownT = Math.max(G.dropDownT, 0.01);
      if (G.locks >= 2) { startMultiball(); why = 'mb'; hold = 2.2; }
      else msg('BALL LOCKED', 'LOCK ' + G.locks, {});
    }
    G.held.push({ ball: b, t: hold, why });
  }

  function startMultiball() {
    G.multiball = true; G.locks = 0; G.log.mb++; G.mbJackpots = 0;
    G.superLit = false;
    G.saveT = 10; G.saveArmed = true;
    msg('MULTIBALL', '', { big: true, flash: true, long: true });
    onFx('multiball', {});
    serve(true); serve(true);
  }

  function liveBalls() { return world.balls.length + G.serveQueue; }

  function onDrain(b) {
    delete G.orbitT[b.id];
    if (G.demo) { if (liveBalls() === 0) serve(true); return; }
    const left = liveBalls();
    if (G.saveT > 0) {
      G.log.saves++;
      msg('BALL SAVED', '', {});
      serve(true);
      return;
    }
    if (G.multiball) {
      if (left <= 1) { G.multiball = false; G.superLit = false; msg('MULTIBALL', 'OVER'); }
      if (left >= 1) return;
    }
    if (left > 0) return;
    // the ball is over
    G.log.drains.push([+G.time.toFixed(1), G.ball, G.score]);
    endOfBall();
  }

  function endOfBall() {
    const B = G.bonusB;
    const lines = [
      ['BUMPERS', B.bumpers * 10], ['TARGETS', B.targets * 500], ['ORBITS', B.loops * 1000], ['LANES', B.lanes * 250],
    ];
    const base = lines.reduce((s, l) => s + l[1], 0);
    G.bonus = { lines, base, mult: G.mult, total: base * G.mult, t: 0 };
    G.phase = 'bonus';
    for (const f of world.flippers) f.pressed = false;
    say({ bonus: G.bonus });
  }

  function nextBall() {
    add('bonus', G.bonus ? G.bonus.total : 0);
    G.log.ballScore.push(G.score);
    G.bonus = null;
    G.bonusB = { bumpers: 0, targets: 0, loops: 0, lanes: 0 };
    G.mult = 1; G.lanes = [false, false, false]; G.combo = 0;
    G.multiball = false; G.superLit = false;
    if (G.shootAgain > 0) { G.shootAgain--; msg('SHOOT AGAIN', '', {}); }
    else G.ball++;
    if (G.ball > G.balls) { gameOver(); return; }
    if (TUNING[G.diff].kickEveryBall) G.kickLit = true;
    G.saveArmed = false; G.saveT = 0;
    G.skillLane = Math.floor(rand() * 3);
    serve(false);
    if (G.shootAgain === 0) say({ ball: G.ball });
  }

  function gameOver() {
    G.phase = 'over';
    onEnd(summary());
  }

  function summary() {
    return {
      score: G.score, diff: G.diff, balls: G.balls, secs: Math.round(G.time),
      loops: G.loops, jackpots: G.log.jp.length + G.log.sj, multiballs: G.log.mb, skills: G.log.skill,
      extraBalls: G.log.eb, saves: G.log.saves, bumpers: G.bumperHits,
    };
  }

  // ---- the clock -----------------------------------------------------------------------------------
  function update(dt) {
    G.time += dt;
    // timers
    for (const k in G.flash) { G.flash[k] -= dt; if (G.flash[k] <= 0) delete G.flash[k]; }
    if (G.comboT > 0) G.comboT -= dt;
    if (G.saveT > 0 && G.phase === 'play') {
      // the save clock runs only while a ball is in play off the plunger
      if (world.balls.some((b) => !world.onPlunger(b) && !b.held)) G.saveT -= dt;
    }
    if (G.skillT > 0) { G.skillT -= dt; if (G.skillT <= 0) G.skillOn = false; }
    if (G.skillOn && G.skillT <= 0 && world.balls.some((b) => world.onPlunger(b))) {
      // the lit lane steps along while the ball waits on the plunger
      G.skillLane = Math.floor(G.time / 0.55) % 3;
    }
    if (G.dropDownT > 0) {
      G.dropDownT -= dt;
      // the bank rises only once no ball sits in its slot (a ball there would be trapped on top of it)
      if (G.dropDownT <= 0) {
        if (world.balls.some((b) => !b.held && b.x > 220 && b.x < 380 && b.y > 440 && b.y < 500)) G.dropDownT = 0.25;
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
      if (G.bonus.t > 2.6) nextBall();
    }
    if (G.demo) robot(dt);
    if (G.phase !== 'over' && G.phase !== 'bonus') world.step(dt);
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
    G.score = 0; G.ball = 1; G.balls = tn.balls; G.shootAgain = 0;
    G.mult = 1; G.lanes = [false, false, false]; G.skillLane = Math.floor(rand() * 3); G.skillOn = false; G.skillT = 0; G.skills = 0;
    G.standups = [false, false, false]; G.kickLit = tn.kickStart;
    G.lockLit = false; G.locks = 0; G.multiball = false; G.jackpot = JACKPOT_START; G.superLit = false;
    G.loops = 0; G.combo = 0; G.comboT = 0; G.extraLit = false; G.extraGiven = false;
    G.bumperHits = 0; G.bumperLevel = 1; G.saveT = 0; G.saveArmed = false; G.pendingLaunch = []; G.serveQueue = 0;
    G.bonusB = { bumpers: 0, targets: 0, loops: 0, lanes: 0 }; G.bonus = null; G.held = []; G.flash = {};
    G.pull = 0; G.pulling = false; G.pullT = 0; G.orbitT = {}; G.dropDownT = 0; G.pts = {};
    G.log = { go: [], drains: [], saves: 0, kicks: 0, locks: 0, mb: 0, jp: [], skill: 0, sj: 0, eb: 0, flips: 0, ballScore: [], out: {}, search: 0, esc: 0 };
    newWorld(tn.gravity);
    serve(!!demo);
  }

  Object.assign(G, {
    update, reset, summary,
    start(diff) { reset(diff, false); },
    attract() { reset('medium', true); },
    /** A flipper button. Lane change: each press moves the lit top lanes one step that way. */
    flip(side, on) {
      if (!world || G.phase === 'over' || G.phase === 'bonus' || G.demo) return;
      const f = world.flipper(side);
      if (!f) return;
      if (on && !f.pressed) {
        G.log.flips++;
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
      return {
        diff: G.diff, score: G.score, secs: Math.round(G.time), balls: G.balls, ball: G.ball,
        pts: { ...G.pts }, go: L.go.slice(0, 200), drains: L.drains, saves: L.saves, kicks: L.kicks, locks: L.locks,
        mb: L.mb, jp: L.jp.slice(0, 100), sj: L.sj, skill: L.skill, eb: L.eb, flips: L.flips, loops: G.loops,
        bumpers: G.bumperHits, ballScore: L.ballScore, out: L.out, search: L.search, esc: L.esc,
      };
    },
  });
  return G;
}

export function fmt(n) { return (Math.max(0, Math.floor(n)) | 0).toLocaleString('en-US'); }
