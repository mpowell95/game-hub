// space-pinball/js/table.js - the NEBULA table's geometry, in logical units (600 x 1100, y down).
// PURE data: no DOM, no state. physics.js builds its collision world from this, render.js draws it,
// game.js (the rules) refers to the named parts by id. Scale: the ball is 26 units across, so the
// playfield is about 20 balls wide and 40 long, close to a real table's proportions.
//
// Layout, top to bottom:
//   the top arch (a half circle across the whole cabinet), three rollover lanes under its crown,
//   three pop bumpers, the centre bank of three drop targets, the LEFT ORBIT (a lane up the left
//   wall with a spinner, round the arch and back down the right side), three standup targets on the
//   orbit's inner wall, the SCOOP on the right, then slingshots, inlanes, outlanes (kickback on the
//   left) and two flippers. The plunger lane runs up the right edge.
// One-way gates: the top of the orbit lane and the top of the plunger lane let a ball OUT going up,
// and turn a ball coming DOWN off the arch back into the playfield.

export const W = 600;
export const H = 1100;
export const BALL_R = 13;
export const DRAIN_Y = 1092;

const P = (x, y) => ({ x, y });
const rad = (d) => d * Math.PI / 180;

/** Points round an arc, degrees (0 = +x, 90 = down), `step` degrees apart. */
export function arc(cx, cy, r, a0, a1, step = 5) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = rad(a0 + (a1 - a0) * i / n);
    out.push(P(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  }
  return out;
}

/** A smooth curve through points (Catmull-Rom), `per` samples per span: for guide walls. */
function smooth(pts, per = 5) {
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 1; s <= per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      out.push(P(
        0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      ));
    }
  }
  return out;
}

// The lower playfield is symmetric about x = 279 (between the left wall at 20 and the plunger lane
// wall at 538); the arch and the upper playfield are centred on 300 (the cabinet's middle).
const MIRROR = 558;
// The right inlane/outlane divider starts higher than the left (704 vs 726): with no orbit on the right, more
// balls come down that side. Chosen by the probe (a player missing 1 ball in 10): both outlanes then take a
// similar share, and the outlane mouth (beside the slanted rubber) stays open, about 30 units.
const RIGHT_TOP = 704;
const mx = (p) => P(MIRROR - p.x, p.y);

function buildTable() {
  const T = {
    W, H, BALL_R, DRAIN_Y,
    chains: [],      // { id, kind: 'rail'|'guide'|'plastic', pts: [..], r, e, f } : polylines of capsules
    posts: [],       // { id, x, y, r, e, kind: 'rubber'|'metal' }
    slings: [],      // { id, a, b, c } : triangles; a-c is the kicking face
    gates: [],       // { id, a, b, front: {x,y} } one-way
    bumpers: [],
    flippers: [],
    drops: [],
    standups: [],
    rollovers: [],
    sensors: [],     // { id, a, b } lines the rules watch
    inserts: [],     // lights drawn on the playfield (render.js); { id, kind, x, y, ... }
  };

  // ---- outer walls ---------------------------------------------------------------------------
  // The arch: centre (300, 300), radius 280, from the left wall over the top to the right wall.
  const archPts = arc(300, 300, 280, 180, 360, 4);
  T.chains.push({ id: 'arch', kind: 'rail', pts: archPts, r: 4, e: 0.35, f: 0.004 });
  T.arch = { cx: 300, cy: 300, r: 280 };
  // Right cabinet wall (outside of the plunger lane) down to the lane floor.
  T.chains.push({ id: 'rightWall', kind: 'rail', pts: [P(580, 300), P(580, 1090)], r: 4, e: 0.3, f: 0.004 });
  // Plunger lane's inner wall, from the floor up to its gate.
  T.chains.push({ id: 'laneWall', kind: 'rail', pts: [P(538, 1090), P(538, 332)], r: 4, e: 0.3, f: 0.004 });
  T.plunger = { x0: 541, x1: 577, y: 1062, ballX: 559, travel: 46 };

  // Left wall: straight down from the arch to the outlane, with one small rubber bulge under the
  // orbit lane that turns a wall-hugging ball toward the inlane post (a split, not a sure drain).
  const leftWall = [P(20, 300), P(20, 600), ...smooth([P(20, 600), P(30, 628), P(36, 650), P(30, 672), P(20, 700)], 3).slice(1), P(20, 932), P(150, 1098)];
  T.chains.push({ id: 'leftWall', kind: 'rail', pts: leftWall, r: 4, e: 0.35, f: 0.004 });
  // Right side: the plunger lane wall IS the playfield's right wall; the outlane floor slants in to
  // the drain (the left one mirrored).
  T.chains.push({ id: 'rightLower', kind: 'rail', pts: [P(538, 932), P(408, 1098)], r: 4, e: 0.3, f: 0.004 });
  // A slanted rubber on the right wall: with no orbit on the right, a ball sliding down the wall (off
  // the scoop, the bumpers, a missed shot) is peeled back toward the inlane instead of the outlane.
  T.chains.push({ id: 'rightSlant', kind: 'guide', pts: [P(537, 584), P(510, 662)], r: 5, e: 0.5, f: 0.004 });
  T.posts.push({ id: 'slantEnd', x: 510, y: 662, r: 7, e: 0.6, kind: 'rubber' });

  // ---- left orbit ----------------------------------------------------------------------------
  const orbitInner = smooth([P(84, 334), P(84, 520), P(90, 556), P(106, 582), P(128, 598)], 4);
  T.chains.push({ id: 'orbitInner', kind: 'guide', pts: orbitInner, r: 5, e: 0.4, f: 0.004 });
  T.posts.push({ id: 'orbitTop', x: 84, y: 334, r: 6, e: 0.4, kind: 'metal' });
  T.posts.push({ id: 'orbitEnd', x: 130, y: 599, r: 7, e: 0.6, kind: 'rubber' });
  T.gates.push({ id: 'orbitGate', a: P(22, 301), b: P(84, 328), front: norm(P(27, -62)) });
  T.gates.push({ id: 'laneGate', a: P(540, 333), b: P(578, 302), front: norm(P(-31, -38)) });
  T.spinner = { id: 'spinner', a: P(24, 440), b: P(80, 440), y: 440, x0: 24, x1: 80 };
  T.sensors.push({ id: 'orbitUp', a: P(24, 440), b: P(80, 440) });
  // A ball coming down the right side of the arch toward the lane gate = the orbit went all the way.
  T.sensors.push({ id: 'orbitDone', a: P(540, 250), b: P(580, 250) });

  // ---- top lanes -----------------------------------------------------------------------------
  for (const x of [210, 270, 330, 390]) {
    T.chains.push({ id: 'laneGuide' + x, kind: 'guide', pts: [P(x, 86), P(x, 150)], r: 5, e: 0.45, f: 0.004 });
  }
  [240, 300, 360].forEach((x, i) => T.rollovers.push({ id: 'top' + i, x, y: 128, r: 13 }));

  // ---- pop bumpers ---------------------------------------------------------------------------
  T.bumpers.push({ id: 'b0', x: 244, y: 232, r: 29 });
  T.bumpers.push({ id: 'b1', x: 356, y: 232, r: 29 });
  T.bumpers.push({ id: 'b2', x: 300, y: 312, r: 29 });

  // ---- centre drop targets (faces down) ------------------------------------------------------
  [224, 262, 300].forEach((x, i) => T.drops.push({ id: 'drop' + i, a: P(x - 18, 478), b: P(x + 18, 478), r: 5 }));
  // a backing wall behind (above) the bank: a ball from the bumpers lands on it, never on a target's back.
  // It climbs to the ramp mouth's left rail (2026-12-16), so nothing can rest in a corner against the rail.
  T.chains.push({ id: 'dropBack', kind: 'plastic', pts: [P(202, 467), P(262, 452), P(344, 432)], r: 4, e: 0.35, f: 0.004 });

  // ---- the RAMP (2026-12-16, "add more things"): its mouth sits right of the drop targets, on the left
  // flipper's ~15 degree shot (the drop bank sits left of centre to make room; 2026-12-16). A ball going up the mouth fast enough rides the wire ramp
  // (scripted: game.js moves it along T.ramp.path, held off the playfield) round the top of the table
  // and is dropped into the LEFT inlane, back to the left flipper: shoot it again for a ramp combo. Too
  // slow, and it bounces off the mouth's back wall and rolls out.
  // 2026-12-21 (the review: a 9 ms window): the left rail flares into a funnel and the drop bank moved 8 left, so a ball
  // coming in at the flipper's slant is guided in instead of clipping the rail's end (ramp window ~54 ms)
  T.chains.push({ id: 'rampL', kind: 'ramp', pts: [P(320, 504), P(344, 446), P(344, 432)], r: 4, e: 0.35, f: 0.004 });
  T.chains.push({ id: 'rampR', kind: 'ramp', pts: [P(404, 500), P(404, 432)], r: 4, e: 0.35, f: 0.004 });
  T.chains.push({ id: 'rampBack', kind: 'ramp', pts: [P(344, 432), P(374, 414), P(404, 432)], r: 4, e: 0.2, f: 0.004 });
  T.sensors.push({ id: 'rampIn', a: P(348, 462), b: P(400, 462) });
  T.ramp = {
    min: 480,      // the least upward speed at the mouth that makes the climb
    speed: 900,    // units a second along the wire
    path: smooth([P(374, 456), P(380, 380), P(410, 300), P(448, 220), P(452, 150), P(420, 96), P(330, 64), P(220, 66),
      P(142, 108), P(92, 170), P(58, 260), P(52, 420), P(54, 560), P(68, 660), P(85, 738)], 6),
    exit: P(0, 260),
  };
  // ---- the COMET: a moving target drifting across under the bumpers (game.js scores it; physics.js moves
  // it and bounces balls off it). On the right flipper's middle shot as it passes the left half.
  T.comet = { y: 398, x0: 160, x1: 288, r: 13, speed: 70 };

  // ---- standups on the orbit's inner wall (face right) ---------------------------------------
  [392, 438, 484].forEach((y, i) => T.standups.push({ id: 'stand' + i, a: P(92, y - 15), b: P(92, y + 15), r: 4 }));

  // ---- the scoop (upper right) ----------------------------------------------------------------
  T.scoop = { id: 'scoop', x: 508, y: 548, r: 21, capture: 3600, eject: P(-480, 240) };   // flat, onto the left flipper (2026-12-21: the old line drained 1 ball in 2)
  // the scoop sits on the left flipper's late-flip line (its long cross shot, ~32 degrees)

  // ---- lower playfield (left built, right mirrored) -------------------------------------------
  const lower = [];
  lower.push({ id: 'inGuideL', kind: 'guide', pts: [P(60, 726), P(60, 905), P(158, 960)], r: 4, e: 0.3, f: 0.004 });
  for (const c of lower) {
    T.chains.push(c);
    const pts = c.pts.map(mx); pts[0] = P(pts[0].x, RIGHT_TOP);
    T.chains.push({ ...c, id: c.id.replace(/L$/, 'R'), pts });
  }
  T.posts.push({ id: 'laneTopL', x: 60, y: 726, r: 7, e: 0.6, kind: 'rubber' });
  T.posts.push({ id: 'laneTopR', x: MIRROR - 60, y: RIGHT_TOP, r: 7, e: 0.6, kind: 'rubber' });
  const slingL = { id: 'slingL', a: P(110, 788), b: P(110, 878), c: P(160, 912) };
  T.slings.push(slingL);
  T.slings.push({ id: 'slingR', a: mx(slingL.a), b: mx(slingL.b), c: mx(slingL.c) });

  // Flippers: pivot, length (pivot to tip centre), pivot and tip radii, rest and up angles (degrees). 96 long resting at
  // 26 degrees since 2026-12-21 (were 88 / 30): longer balls, fewer centre drains, wider shot windows; game.js TUNING
  // gives Hard 95.
  T.flippers.push({ id: 'L', x: 172, y: 978, len: 96, r0: 13, r1: 6.5, rest: 26, up: -28 });
  T.flippers.push({ id: 'R', x: MIRROR - 172, y: 978, len: 96, r0: 13, r1: 6.5, rest: 154, up: 208 });

  // Lane sensors (a ball crossing them going DOWN)
  T.sensors.push({ id: 'outL', a: P(22, 860), b: P(56, 860) });
  T.sensors.push({ id: 'inL', a: P(64, 860), b: P(106, 860) });
  T.sensors.push({ id: 'inR', a: P(MIRROR - 106, 860), b: P(MIRROR - 64, 860) });
  T.sensors.push({ id: 'outR', a: P(MIRROR - 56, 860), b: P(536, 860) });
  T.kickback = { x: 39, y: 905 };

  // ---- inserts (lights) ------------------------------------------------------------------------
  const I = (o) => T.inserts.push(o);
  // bonus multiplier row above the flippers, 2x..6x
  [2, 3, 4, 5, 6].forEach((m, i) => I({ id: 'mult' + m, kind: 'circle', x: 245 + i * 17, y: 830, r: 9, color: 'amber', label: m + 'x' }));
  I({ id: 'shootAgain', kind: 'oval', x: 279, y: 1056, w: 64, h: 22, color: 'red', label: 'SHOOT AGAIN' });
  I({ id: 'save', kind: 'shield', x: 279, y: 1010, r: 12, color: 'cyan' });
  I({ id: 'kick', kind: 'arrowUp', x: 39, y: 950, r: 11, color: 'green' });
  // orbit arrow (points up the orbit), loop progress
  I({ id: 'orbitArrow', kind: 'arrow', x: 156, y: 640, r: 20, ang: -122, color: 'cyan' });
  I({ id: 'jackpot', kind: 'star', x: 126, y: 694, r: 12, color: 'gold' });
  // scoop arrow and its lights
  I({ id: 'scoopArrow', kind: 'arrow', x: 446, y: 612, r: 20, ang: -44, color: 'magenta' });
  I({ id: 'lock1', kind: 'circle', x: 412, y: 640, r: 9, color: 'magenta', label: '1' });
  I({ id: 'lock2', kind: 'circle', x: 434, y: 660, r: 9, color: 'magenta', label: '2' });
  I({ id: 'extraBall', kind: 'oval', x: 470, y: 684, w: 58, h: 20, color: 'red', label: 'EXTRA' });
  I({ id: 'rampArrow', kind: 'arrow', x: 372, y: 532, r: 20, ang: -90, color: 'cyan' });
  I({ id: 'mission', kind: 'oval', x: 452, y: 496, w: 66, h: 20, color: 'gold', label: 'MISSION' });
  // the five planets (missions, by their id): lit = done, blinking = running; left to right in the order they are
  // played (game.js ORDER = Target Blast, Orbit Rush, Ramp Run, Comet Hunt, Bumper Storm; 2026-12-21)
  const PLACE = [1, 4, 0, 2, 3];
  [['p0', 'cyan'], ['p1', 'amber'], ['p2', 'red'], ['p3', 'violet'], ['p4', 'gold']].forEach(([id, c], i) =>
    I({ id, kind: 'planet', x: 215 + PLACE[i] * 32, y: 572, r: 9, color: c }));
  // drop target arrows
  [224, 262, 300].forEach((x, i) => I({ id: 'dropL' + i, kind: 'tri', x, y: 512, r: 9, color: 'yellow' }));
  // standup lights
  [392, 438, 484].forEach((y, i) => I({ id: 'standL' + i, kind: 'circle', x: 118, y, r: 8, color: 'green' }));
  // top lane lights
  [240, 300, 360].forEach((x, i) => I({ id: 'topL' + i, kind: 'circle', x, y: 170, r: 8, color: 'cyan' }));
  // inlane / outlane lights
  I({ id: 'inLL', kind: 'circle', x: 85, y: 900, r: 7, color: 'amber' });
  I({ id: 'inRL', kind: 'circle', x: MIRROR - 85, y: 900, r: 7, color: 'amber' });
  I({ id: 'outRL', kind: 'circle', x: MIRROR - 39, y: 900, r: 7, color: 'red' });
  return T;
}

function norm(p) { const l = Math.hypot(p.x, p.y) || 1; return P(p.x / l, p.y / l); }

export const TABLE = buildTable();
