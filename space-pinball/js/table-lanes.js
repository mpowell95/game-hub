// space-pinball/js/table-lanes.js - the STRIKE LANES table (2026-12-25, Matt: "Strike Lanes bowling", then "Fucking build
// it."): a bowling table on the same cabinet as Nebula. PURE data, the same shape as table.js (physics.js, render.js,
// and game-lanes.js read it). The lower playfield (slings, inlanes, outlanes, flippers, the plunger lane), the arch, the
// left LOOP lane with its spinner and its one-way gates, and the three top lanes are Nebula's own, part for part: every
// shot the probes tuned there (flipper windows, the catch, the last chance) is the same shot here.
//
// New, top to bottom: two pop bumpers under the top lanes, TEN PINS in a triangle in the middle (the head pin, pin 1,
// nearest the flippers, the back row 7 8 9 10 left to right, as a bowler sees them), and the SPARE hole just below the
// head pin. Removed: Nebula's third bumper, drop targets, ramp, comet, standups, and scoop.

import { TABLE as NEBULA, W, H, BALL_R, DRAIN_Y } from './table.js';

const P = (x, y) => ({ x, y });
const KEEP_CHAINS = ['arch', 'rightWall', 'laneWall', 'leftWall', 'rightLower', 'rightSlant', 'orbitInner', 'inGuideL', 'inGuideR'];
const KEEP_POSTS = ['slantEnd', 'orbitTop', 'orbitEnd', 'laneTopL', 'laneTopR'];
const KEEP_SENSORS = ['orbitUp', 'orbitDone', 'outL', 'inL', 'inR', 'outR'];

/** The pins: centre x, the head pin's y, the row and column spacing. Pin n (1-10) by bowling's numbering. */
export const PIN_LAYOUT = { cx: 296, y1: 486, dy: 48, dx: 58, r: 12 };

function buildLanes() {
  const N = NEBULA;
  const T = {
    id: 'lanes', W, H, BALL_R, DRAIN_Y,
    chains: N.chains.filter((c) => KEEP_CHAINS.includes(c.id) || c.id.startsWith('laneGuide')).map((c) => ({ ...c, pts: c.pts.slice() })),
    posts: N.posts.filter((p) => KEEP_POSTS.includes(p.id)).map((p) => ({ ...p })),
    slings: N.slings.map((s) => ({ ...s })),
    gates: N.gates.map((g) => ({ ...g })),
    bumpers: [],
    flippers: N.flippers.map((f) => ({ ...f })),
    drops: [],
    standups: [],
    rollovers: N.rollovers.map((r) => ({ ...r })),
    sensors: N.sensors.filter((s) => KEEP_SENSORS.includes(s.id)).map((s) => ({ ...s })),
    inserts: [],
    pins: [],
    arch: N.arch, plunger: N.plunger, spinner: N.spinner, kickback: N.kickback,
  };
  // two pop bumpers under the top lanes: a ball out of the lanes is knocked about and down onto the back row
  T.bumpers.push({ id: 'b0', x: 214, y: 236, r: 27 });
  T.bumpers.push({ id: 'b1', x: 382, y: 236, r: 27 });

  // the pins: row k (0 = the head pin) has k + 1 pins, numbered as a bowler sees them
  const L = PIN_LAYOUT;
  let n = 1;
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i <= row; i++) {
      T.pins.push({ id: 'pin' + n, n, x: L.cx + (i - row / 2) * L.dx, y: L.y1 - row * L.dy, r: L.r, row });
      n++;
    }
  }
  // the SPARE hole, just below the head pin. It takes a ball only while it is lit (game-lanes.js: the second roll of a
  // frame), and kicks it out flat onto the left flipper.
  T.scoop = { id: 'scoop', x: L.cx, y: L.y1 + 70, r: 21, capture: 3600, eject: P(-240, 360) };

  // ---- inserts (lights) ----------------------------------------------------------------------------
  const I = (o) => T.inserts.push(o);
  // the ten frames, a row above the flippers: lit = played, blinking = this frame
  for (let f = 1; f <= 10; f++) I({ id: 'fr' + f, kind: 'circle', x: 189 + (f - 1) * 20, y: 826, r: 8.5, color: 'amber', label: String(f) });
  I({ id: 'save', kind: 'shield', x: 279, y: 1010, r: 12, color: 'cyan' });
  I({ id: 'kick', kind: 'arrowUp', x: 39, y: 950, r: 11, color: 'green' });
  // the loop: an arrow up the left lane (the right flipper's shot)
  I({ id: 'loopArrow', kind: 'arrow', x: 156, y: 640, r: 20, ang: -122, color: 'cyan' });
  // the spare hole's arrow and its word
  I({ id: 'spareArrow', kind: 'arrow', x: L.cx, y: L.y1 + 128, r: 20, ang: -90, color: 'gold' });
  I({ id: 'spare', kind: 'oval', x: L.cx, y: L.y1 + 166, w: 66, h: 20, color: 'gold', label: 'SPARE' });
  // a diamond under each pin's spot: lit while that pin stands (a pin and its light read the same in any colour vision)
  for (const p of T.pins) I({ id: 'spot' + p.n, kind: 'diamond', x: p.x, y: p.y, r: 17, color: 'white' });
  // top lane lights
  [240, 300, 360].forEach((x, i) => I({ id: 'topL' + i, kind: 'circle', x, y: 170, r: 8, color: 'cyan' }));
  // the roll: two lights under the frames row (1, 2; a third for the tenth frame's bonus roll)
  [1, 2, 3].forEach((r, i) => I({ id: 'roll' + r, kind: 'tri', x: 259 + i * 20, y: 860, r: 7.5, color: 'yellow' }));
  I({ id: 'inLL', kind: 'circle', x: 85, y: 900, r: 7, color: 'amber' });
  I({ id: 'inRL', kind: 'circle', x: 558 - 85, y: 900, r: 7, color: 'amber' });
  return T;
}

export const LANES = buildLanes();
