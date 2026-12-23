// golf/js/shot.js - what a struck ball does. PURE and DOM-free, so golf/js/test.js can measure it.
//
// Two quite different motions live here and they are deliberately not one function:
//
//   resolveShot()   a ball through the AIR - a parabola with a curve, then roll, then rest.
//   simulatePutt()  a ball on the DECK - decelerating, bending to the green's slope, holed or not.
//
// The reference measured the game for FEEL, not for coefficients, so almost everything below is
// ours (golf-reference-spec.md §20). The two numbers that are not are marked.

import { CLUBS, lieOf, rollFactor, isPutter, pathRollYd } from './clubs.js';
import { payingPower } from './swing.js';
import { surfaceAt, pathAt, slopeAt, treesOf, distYd, mulberry32, greenBox, polyOf, bboxOf, pointInPoly, terrainHeight, terrainGrade, GRADE_TO_SLOPE } from './holes.js';

const DEG = Math.PI / 180;

/** Deceleration of a struck ball ROLLING OUT after it lands, yd/s^2.
 *
 *  MEASURED FROM THE REFERENCE (2026-09-04). The drive on `Pixel golf - hole 1.mp4` was sampled at
 *  30 fps across its whole life: the camera tracks the flight from 22.3 s to 25.0 s, and then keeps
 *  tracking a ball that is STILL MOVING until 28.4 s - the frame-to-frame motion decays in stages
 *  (4.5 -> 1.9 -> 0.66 -> 0) rather than stopping. So the ball spends 3.4 s on the ground against
 *  2.7 s in the air: HALF the shot is the bounce and roll.
 *
 *  Ours stopped dead the instant it landed, which is what Matt reported: "The ball doesn't bounce
 *  or roll out at all. The instant it first lands, it stops." 4.3 yd/s^2 puts a driver's 17 yd
 *  rollout at 2.8 s, which lands in the reference's range. */
export const ROLL_DECEL = 4.3;

/** How long a rollout of `rollYd` takes, in ms. Constant deceleration: t = sqrt(2d/a).
 *
 *  `kind` is the surface it comes down ON, and it changes the deceleration. Matt, 2026-09-04:
 *  "the roll speed and distance should also depend on the surface type it's on." The DISTANCE
 *  already did (clubs.js's `rollFactor`); the SPEED did not, so a ball running out on a green and
 *  one dying in heavy rough took the same time to cover their different distances - which reads as
 *  the ball sliding to a scripted stop rather than being slowed by anything.
 *
 *  It reuses `PUTT_DRAG`, normalised so the FAIRWAY is 1.00 (the putting table is normalised on
 *  the green, because that is where putts happen). One table for both, so a surface cannot be
 *  fast for a putt and slow for a run-out. A green is about half the fairway's drag, so a ball
 *  running onto one keeps going; heavy rough is about 2.6x, so it stops dead. */
export function rollMs(rollYd, kind) {
  const a = ROLL_DECEL * (kind ? puttDrag(kind) / puttDrag('fairway') : 1);
  return rollYd > 0 ? Math.sqrt((2 * rollYd) / a) * 1000 : 0;
}

/** THE HOPS, AND HOW MUCH OF THE RUN-OUT THEY CARRY.
 *
 *  Three hops with geometrically decaying length, together covering `HOP_SHARE` of the run-out in
 *  `HOP_TIME` of its duration - so the ball is plainly FASTER while it is bouncing and then settles
 *  into a long, slowing roll. */
// RE-SHAPED 2026-09-06. Matt, on the same run-out for the third time: "the drive doesn't bounce
// high enough, it comes in and bounces very low and a short distance then the roll stops short...
// Nothing truly rolls out." The DISTANCES are measured off the reference and are not the problem
// (a driver runs 38.7 yds on a fairway); the shape of the animation was. Two changes, both about
// what the player sees rather than where the ball ends up:
//   - the hops carry a bit more of the distance and decay more gently (0.55 -> 0.62 each), so the
//     first bounce is a real bounce and the second is still one;
//   - they take LESS of the time (0.35 -> 0.28), which leaves 72% of the run-out's duration for
//     the roll itself. That is the half Matt cannot see: a roll that owns two thirds of the
//     distance in a third of the time reads as a skid, not as a ball running out.
const HOP_DECAY = 0.62;
const HOP_SHARE = 0.62;
const HOP_TIME = 0.28;
const HOP_LENS = [1, HOP_DECAY, HOP_DECAY * HOP_DECAY];

/** Where the ball is, `p` (0..1) through its ROLLOUT: how far along, and how high it is hopping.
 *
 *  REWRITTEN 2026-09-05. Matt: "the roll looks unnatural... it lands then slides. it doesn't look
 *  like it's rolling, and it almost never bounces."
 *
 *  Both halves of that were one mistake. The old model was a SINGLE smooth deceleration curve for
 *  the whole run-out with a small sine wave laid on top for height - so the ball's forward speed
 *  never changed abruptly at any point, which is precisely what "sliding" looks like, and the
 *  wave's peaks did not line up with anything the distance was doing. A real ball does two
 *  different things one after the other, and they have to be two different curves:
 *
 *    - WHILE IT IS IN THE AIR IT DOES NOT SLOW DOWN. Each hop is LINEAR in distance and a parabola
 *      in height. The step change in speed at each landing is the whole reason a bounce reads as a
 *      bounce from directly overhead, where the only height cue is the shadow gap.
 *    - ONCE IT IS ROLLING IT DECELERATES SMOOTHLY to a stop.
 *
 *  The hop was also too small to SEE. It was `apex * 0.10` decayed, which for a driver is about
 *  4 px on a 393 px phone against a 6 px ball - under the renderer's own `lift > 1` shadow gate for
 *  most of its arc. It is now `apex * 0.14 + 0.8` yd, about 10 px for a driver, and it is capped at
 *  a third of the run-out so a lob wedge that runs 3 yds does not leap 4 yds into the air.
 *
 *  `landedOn` kills the hops where a ball does not bounce: sand swallows it, and deep rough traps
 *  it. Those surfaces roll from a standing start instead. */
export const PATH_KICK_DEG = 12;
/** A ball ROLLING across a cart path barely slows on it (pavement: under a green's drag of 1.00). */
export const PATH_DRAG = 0.9;
export function groundPoint(p, rollYd, apex, landedOn, hard = false) {
  const noHop = landedOn === 'greensideBunker' || landedOn === 'fairwayBunker'
    || landedOn === 'heavyRough' || landedOn === 'longRough' || landedOn === 'fescue' || landedOn === 'water' || landedOn === 'swamp' || landedOn === 'tallGrass';
  // 2026-09-06: `apex * 0.14 + 0.8` capped at a THIRD of the run-out, which is about 10 px for a
  // driver and 3 px for an iron pitching on a green - Matt: "it bounces very low". Raised to
  // `apex * 0.22 + 1.2`, and the cap given a floor of 1.2 yd, because the cap is what was killing
  // the bounce on exactly the shots a player watches most closely: an approach that lands on a
  // green runs only a few yards, and a ball landing on a green plainly bounces.
  // THE 1.2 yd FLOOR IS GONE (2026-09-10). It was added so an approach pitching on a green - which
  // runs only a few yards - still visibly bounced. With the fairway back on the approved 8 % run-out
  // (clubs.js's LIES), the shortest run-outs in the bag are now around a yard, and a fixed 1.2 yd
  // floor made a lob wedge HOP HIGHER THAN IT ROLLED: a leap, which is the exact thing the cap
  // exists to prevent. A green's own roll was not touched by that change, so approach bounces on
  // the putting surface are unaffected - the floor only ever bound on run-outs under 2.7 yd.
  // OFF A CART PATH (`hard`, 2026-12-10) the first hop is about twice as high and the hops carry 80 % of the way.
  const hopH = hard ? Math.min(apex * 0.45 + 2.5, rollYd * 0.45) : noHop ? 0 : Math.min(apex * 0.22 + 1.2, rollYd * 0.45);
  const share = hard ? 0.8 : noHop ? 0 : HOP_SHARE;
  const tHop = hard ? 0.45 : noHop ? 0 : HOP_TIME;

  if (p >= tHop) {
    // The roll: from `share` of the way along to all of it, decelerating to a stop.
    const q = tHop >= 1 ? 1 : (p - tHop) / (1 - tHop);
    const eased = 1 - (1 - q) * (1 - q);
    return { along: rollYd * (share + (1 - share) * eased), height: 0 };
  }

  // The hops. Each is linear in distance and a parabola in height; the lengths decay geometrically
  // and so does the time each one takes, so later hops are shorter AND quicker.
  const total = HOP_LENS[0] + HOP_LENS[1] + HOP_LENS[2];
  let t0 = 0;
  let d0 = 0;
  for (let i = 0; i < HOP_LENS.length; i++) {
    const frac = HOP_LENS[i] / total;
    const t1 = t0 + tHop * frac;
    const d1 = d0 + share * frac;
    if (p < t1 || i === HOP_LENS.length - 1) {
      const q = (p - t0) / Math.max(1e-6, t1 - t0);
      return {
        along: rollYd * (d0 + (d1 - d0) * Math.min(1, q)),
        height: hopH * Math.pow(HOP_DECAY, i) * 4 * q * (1 - q),
      };
    }
    t0 = t1; d0 = d1;
  }
  return { along: rollYd * share, height: 0 };
}

/** Flight time, DECIDED: 0.9 s + distance/60. A 215 yd drive is ~4.5 s, a 50 yd wedge ~1.7 s. The
 *  reference's own 7.5 s drive is too slow for a phone game, and its lack of a skip was the single
 *  worst thing about watching it (§13 flaw 7). A tap skips to the landing. */
// --- wind ----------------------------------------------------------------------------------------
//
// MEASURED off all four reference clips: the panel reads `wind`, a chunky white arrow, and `0.9` -
// IDENTICAL in every frame of every clip, so the wind is a CONSTANT FOR THE HOLE, one decimal
// place, with no unit named. That is the whole of what the footage can tell us. Its EFFECT could
// not be isolated (one clean shot, and 0.9 is a small number), which was already recorded in the
// batch 2 measuring pass.
//
// SO THE STRENGTH BELOW IS DECIDED, NOT MEASURED, and it is calibrated against what the PLAYER can
// do about it rather than against the footage: full wind (2.0) straight across moves a driver about
// 12 yds, which is 3.2 degrees at 215 yds - three taps of the aim arrow, now that a tap is 1.0
// degree. Small enough to be a correction, big enough to be worth making.
//
// STRONGER, BY THE GOLF RULES OF THUMB (2026-12-09, Matt: "There isn't a noticeable difference between 11mph
// wind and 0mph wind"; "do what makes the most sense"). 11 mph moved a 130 yd 7 iron 4.5 yds. Now a share of
// the CARRY per mph: into the wind 1 % lost, behind you 0.5 % gained, across 0.6 % pushed sideways (11 mph:
// that 7 iron -14 / +7 / 9 yds; a driver at 20 mph -43 / +22 / 26). Rules of thumb, not a flight model.
// WIND_YD_PER_UNIT_SEC (the old push per unit per second of flight) is kept for the record, used by nothing.
export const WIND_MAX = 2.0;
export const WIND_YD_PER_UNIT_SEC = 1.34;
/** The HUD's mph per game wind unit (the number shown, and the number these rules use). */
export const WIND_MPH_PER_UNIT = 10;
export const WIND_HEAD_PER_MPH = 0.010;
export const WIND_TAIL_PER_MPH = 0.005;
export const WIND_CROSS_PER_MPH = 0.006;

/** The wind on a hole: `{ speed, bearing }`, speed 0.0-2.0 in tenths, bearing in radians measured
 *  the way `aimRad` is (0 = up the hole, clockwise positive), snapped to the eight compass points.
 *
 *  DETERMINISTIC PER HOLE, and deliberately not per round: the reference's wind does not change
 *  during a hole, a hole that plays differently every visit cannot be learned, and a test that has
 *  to stub the weather is a test that stops covering the weather. The seed is the hole number and
 *  its card yardage, which differ between the two courses, so no hole data had to change. */
export function windFor(hole) {
  if (!hole) return { speed: 0, bearing: 0 };
  // A hole may state its own wind. Nothing in the shipped course data does - the derivation below
  // is what every hole actually uses - but it is the honest default rather than the only rule, and
  // it is what lets a test assert a club's distance without the weather in the way.
  if (hole.wind) return hole.wind;
  // TODAY'S WIND (2026-12-05, Matt: "I like how it's pretty strong on several holes. But it must vary - just like
  // the hole locations vary"): `ui.js` gives each hole a `windSeed` every time it is entered (saved, and fixed per
  // hole in a challenge, so both players get the same wind). Same strengths and odds as before; seed 0 or none =
  // the hole's old fixed wind (older saves and challenges keep it).
  const ws = Number.isInteger(hole.windSeed) && hole.windSeed > 0 ? hole.windSeed : 0;
  const rnd = mulberry32((hole.n | 0) * 7919 + Math.round(hole.cardYards || 0) + ws * 104729);
  rnd();                                            // discard the first draw; mulberry32's is weak
  const r = rnd();
  // One hole in six is dead calm, which is what makes a windy one register as windy.
  const speed = r < 0.167 ? 0 : Math.round((0.3 + rnd() * (WIND_MAX - 0.3)) * 10) / 10;
  const bearing = Math.floor(rnd() * 8) * (Math.PI / 4);
  return { speed, bearing };
}

// ONE WEATHER FOR THE WHOLE ROUND (2026-12-10, Matt: "try to make the wind make more sense. I just test played a
// couple WCC holes and hole 1 had 0mph wind but hole 2 had like 16mph+ wind directly at you. That's not possible in
// real life"). Each hole's wind used to be drawn on its own, so calm could be followed by a gale from anywhere. Now
// a round has a wind (a speed, and a COMPASS direction it blows toward) that drifts a little hole to hole, and each
// hole feels it from its own direction: a real course's holes know which way they face (`hole.frame.phi`), a
// designed course's holes are given a fixed made-up facing. NOTHING ABOUT A SEED'S MEANING CHANGED: the game picks,
// for each hole, a seed whose old-style wind IS the wanted one (`windSeedNear`), so saves, challenges, and phones on
// an older build all read the same wind from the same number.

/** The compass bearing (radians, clockwise from north) of a hole's own "up" (+y). */
export function holeHeading(hole) {
  if (hole && hole.frame && Number.isFinite(hole.frame.phi)) return hole.frame.phi;
  const r = mulberry32(((hole && hole.n) | 0) * 2749 + 17); r();
  return Math.floor(r() * 8) * (Math.PI / 4);
}
/** A hole's wind as the round's weather: `{ mph, rad }`, `rad` the compass bearing it blows toward. */
export function windWorld(hole) {
  const w = windFor(hole);
  return { mph: Math.round(w.speed * WIND_MPH_PER_UNIT), rad: w.bearing + holeHeading(hole) };
}
/** The next hole's weather from the last one's (`prev` null = a new round's): a calm day one round in six, else
 *  4 to 17 mph from anywhere; then at most 2.5 mph and 20 degrees of change a hole. */
export const WIND_DRIFT_MPH = 2.5;
export const WIND_DRIFT_RAD = 20 * DEG;
export function nextWind(prev, rnd = Math.random) {
  if (!prev || !Number.isFinite(prev.mph) || !Number.isFinite(prev.rad)) {
    return { mph: rnd() < 0.167 ? rnd() * 2 : 4 + rnd() * 13, rad: rnd() * Math.PI * 2 };
  }
  return { mph: Math.max(0, Math.min(WIND_MAX * WIND_MPH_PER_UNIT, prev.mph + (rnd() * 2 - 1) * WIND_DRIFT_MPH)),
    rad: prev.rad + (rnd() * 2 - 1) * WIND_DRIFT_RAD };
}
/** A wind seed (1..max) under which this hole's wind is `mph` (within 1) blowing toward compass `worldRad` (the
 *  nearest of the hole's eight directions). Under 1.5 mph asks for dead calm; the lightest wind there is, is 3. */
export function windSeedNear(hole, mph, worldRad, rnd = Math.random, max = 99998) {
  const calm = !(mph >= 1.5);
  const want = Math.max(3, Math.min(WIND_MAX * WIND_MPH_PER_UNIT, mph));
  const idx = (((Math.round((worldRad - holeHeading(hole)) / (Math.PI / 4)) % 8) + 8) % 8);
  const probe = { n: hole.n, cardYards: hole.cardYards, windSeed: 0 };
  let best = 1; let bestScore = Infinity;
  for (let i = 0; i < 8000; i++) {
    const seed = 1 + Math.floor(rnd() * max);
    probe.windSeed = seed;
    const w = windFor(probe);
    let score;
    if (calm) score = w.speed === 0 ? 0 : 100 + w.speed;
    else if (w.speed === 0) score = 1000;
    else {
      const di = Math.abs(Math.round(w.bearing / (Math.PI / 4)) % 8 - idx); const dTurn = Math.min(di, 8 - di);
      const dm = Math.abs(w.speed * WIND_MPH_PER_UNIT - want);
      score = dTurn * 50 + (dm <= 1 ? 0 : dm);
    }
    if (score < bestScore) { best = seed; bestScore = score; if (score === 0) break; }
  }
  return best;
}

/** What the wind does to one shot, as an ALONG and a SIDE displacement in yards.
 *
 *  It is folded into the carry and the lateral offset BEFORE the tree test, not added to the
 *  landing point afterwards - a ball blown into a tree has to hit the tree. */
export function windEffect(hole, aimRad, carryYd) {
  const w = windFor(hole);
  if (!(w.speed > 0) || !(carryYd > 0)) return { alongYd: 0, sideYd: 0 };
  const rel = w.bearing - aimRad;                   // wind direction relative to the shot
  const mph = w.speed * WIND_MPH_PER_UNIT;
  const along = Math.cos(rel);                      // + = behind the ball, - = into its face
  const alongYd = carryYd * mph * along * (along >= 0 ? WIND_TAIL_PER_MPH : WIND_HEAD_PER_MPH);
  return { alongYd, sideYd: carryYd * mph * WIND_CROSS_PER_MPH * Math.sin(rel) };
}

export function flightMs(distanceYd) { return (0.9 + distanceYd / 60) * 1000; }

/** Peak height in yards, for the shadow gap.
 *
 *  The whole height model is the distance between the ball pixel and its shadow pixel - no arc
 *  line, no trail, no height bar - so this only has to be plausible and to make LOFT LEGIBLE.
 *
 *  Height-to-distance is deliberately NOT linear in loft. A first draft used
 *  `distance * (0.06 + loft * 0.20)`, which reads fine until you try to hit a wedge over a tree:
 *  because a wedge's distance is short, its apex came out short too, and the one club that should
 *  climb steeply could not clear a canopy a driver could not get under either - which collapses
 *  the punch-low-or-loft-over choice into no choice at all. The square makes the ratio itself rise
 *  with loft, so a lob wedge goes up almost as far as it goes out.
 *
 *  Sighting shots, against real golf: driver 215 yds peaks ~27 (real ~30), 6 iron 139 peaks ~32
 *  (real ~28), lob wedge 50 peaks ~20 (real ~20). */
export function apexYd(club, distanceYd) {
  return Math.max(2, distanceYd * (0.10 + 0.30 * club.loft * club.loft));
}

/** Where the ball is `p` (0..1) through its flight, in the shot's own frame: `along` yards down
 *  the launch line, `side` yards across it, `height` yards up.
 *
 *  The ball CURVES toward its miss over the flight rather than launching on a straight offset
 *  line - it reads far better and is how the genre does it (§17.9), so the lateral term is
 *  quadratic in p while the along term is linear. */
export function flightPoint(p, distanceYd, sideYd, apex) {
  return {
    along: distanceYd * p,
    side: sideYd * p * p,
    height: apex * 4 * p * (1 - p),
  };
}

/** Does a tree stop this shot? Returns the tree that blocks it, or null.
 *
 *  A TRUNK blocks at any height; a CANOPY blocks only a ball travelling below the canopy's own
 *  height. That pair is the entire punch-low-or-loft-over decision and needs no extra UI: take a
 *  long iron for the distance and risk the trunk, or loft a wedge over the top and give up most of
 *  the yardage.
 *
 *  Sampled along the flight rather than solved analytically: the path curves, and a sampled walk
 *  is both simpler to read and impossible to get subtly wrong for one particular geometry. The
 *  step is well under the narrowest trunk, which is how a fast ball is stopped from tunnelling
 *  straight through one (docs/BUILDING-A-GAME.md, Part 3). */
/** How far around a ball lying IN the trees the stand stops blocking it overhead. Roughly two
 *  crowns of a parkland pine: far enough that the ring of trunks you are standing among cannot
 *  wall a ball in, close enough that the wood twenty yards ahead is still a wood.
 *
 *  IT SCALES WITH THE CANOPY DOING THE WALLING. A fixed 11 yds is two crowns of a pine and barely
 *  one and a half of a sentinel (canopy 9), so a ball standing in a stand of the big ones was
 *  still walled in - measured as a run of dead ends on Pine Valley 10 and 17 after the sentinels
 *  went in. The escape has to be a property of the stand, not a constant. */
export const ESCAPE_YD = 13;

/** How far past a crown's edge a ball can still be played out from UNDER the branches. */
export const SKIRT_YD = 3;

/** How far a ball that hits a trunk finishes from where it was struck, at the least, and how far
 *  clear of that trunk it is dropped. A blocked shot is meant to cost a stroke and go nowhere -
 *  not to go NOWHERE AT ALL, which is a hole that cannot be finished. See resolveShot. */
export const MIN_BLOCKED_YD = 2.0;
export const BLOCK_CLEAR_YD = 1.0;

/** How far inside the hole's drawn bounds a ball is allowed to finish. The camera clamps to those
 *  bounds, so a ball outside them cannot be framed at all. */
export const EDGE_MARGIN_YD = 2.0;

/** How far a penalty drop must move the ball. A drop that lands on the divot the shot was played
 *  from costs a stroke and changes nothing, which is a hole that cannot be finished. */
export const MIN_DROP_YD = 2.5;

/** The hole's WATER polygons and their boxes, cached on the hole.
 *
 *  `surfaceAt` walks every surface of the hole and ray-casts each one, which is exactly right when
 *  the question is "what is the ball lying on" and far too expensive to ask a few hundred times
 *  inside one run-out. The run-out only needs one bit - is this water - so it asks that directly,
 *  and a bounding-box test rejects almost every sample before any ray is cast. */
/** How far a ball that rolls into water carries on in before it stops, so it is drawn IN the water. */
export const WATER_IN_YD = 2;

function waterOf(hole) {
  if (!hole._water) {
    const w = (hole.surfaces || [])
      .filter((s) => s.kind === 'water')
      .map((s) => { const poly = polyOf(s, hole); return { poly, bb: bboxOf(poly) }; });
    Object.defineProperty(hole, '_water', { value: w, enumerable: false });
  }
  return hole._water;
}
function isWater(hole, x, y) {
  for (const w of waterOf(hole)) {
    if (x < w.bb.minX || x > w.bb.maxX || y < w.bb.minY || y > w.bb.maxY) continue;
    if (pointInPoly([x, y], w.poly)) return true;
  }
  return false;
}

/** Is this ball standing IN a stand of trees - the escape rule's own test (see treeHit): three
 *  or more canopies within reach, or a lie painted as trees. Exported so the drop prompt and the
 *  drop itself use the SAME answer the shot resolver does. */
export function inWoodAt(hole, from, trees = treesOf(hole)) {
  const near = trees.reduce((n, t) => {
    const ty = hole.treeTypes[t.type];
    const reach = Math.max(ESCAPE_YD, ty.canopy * (t.s || 1) * 1.6);
    return n + (Math.hypot(from[0] - t.x, from[1] - t.y) <= reach ? 1 : 0);
  }, 0);
  return near >= 3 || surfaceAt(hole, from[0], from[1]) === 'trees';
}

/** IS THIS BALL "IN THE TREES" AS A PLAYER WOULD SAY IT (2026-09-16)? Matt, on Red Mesa 4, after
 *  hitting the fairway saguaros: *"it's not saying that i'm in a tree and asking if i want to take
 *  a drop, so i'm just stuck here and i'll have to hit into the tree until it gives me the max
 *  score."* The drop prompt was gated on the LIE being the `trees` surface - the painted wood of
 *  Pine Valley's belts - so a ball against a hand-placed tree on cut grass was "on the fairway" and
 *  got no offer. A tree is a tree: under any crown (its skirt included), against any trunk, or
 *  inside a stand, the player is asked. */
export function amongTrees(hole, at) {
  const trees = treesOf(hole);
  if (!trees.length) return false;
  if (inWoodAt(hole, at, trees)) return true;
  return trees.some((t) => {
    const ty = hole.treeTypes[t.type];
    const sc = t.s || 1;
    return Math.hypot(at[0] - t.x, at[1] - t.y) <= ty.canopy * sc + SKIRT_YD;
  });
}

export function treeHit(hole, from, dirRad, distanceYd, sideYd, apex) {
  let trees = treesOf(hole);
  if (!trees.length) return null;
  const cos = Math.cos(dirRad);
  const sin = Math.sin(dirRad);
  // A WHOLE COURSE'S WOODS (Bay Club's real map, 2026-12-03: thousands of trees): only the ones
  // near this flight can stop it, so the rest are dropped before the walk. A box round the start,
  // the straight line's end and the curved landing, padded past the widest crown (and the escape
  // reach `inWoodAt` uses, which reads the full list itself below). Same answer, far less work.
  if (trees.length > 1500) {
    const ex = from[0] + sin * distanceYd; const ey = from[1] + cos * distanceYd;
    const lx = ex + cos * sideYd; const ly = ey - sin * sideYd;
    const pad = 30;
    const x0 = Math.min(from[0], ex, lx) - pad; const x1 = Math.max(from[0], ex, lx) + pad;
    const y0 = Math.min(from[1], ey, ly) - pad; const y1 = Math.max(from[1], ey, ly) + pad;
    const all = trees;
    trees = all.filter((t) => t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1);
    if (!trees.length) return null;
    trees.inWood = inWoodAt(hole, from, all);
  }
  const STEP = 0.4;                                  // yards; the narrowest trunk is 0.6 across
  const steps = Math.max(2, Math.ceil(distanceYd / STEP));

  // WHERE THE BALL ALREADY IS CANNOT BE AN OBSTACLE TO LEAVING IT. Without this the game
  // SOFTLOCKS, and it did: a ball that finished under a canopy was blocked on the very first
  // sample of its next shot, dropped where it stood, and was blocked again - for ever, with the
  // meter working perfectly and the ball travelling 0 yards every time. Measured on Pine Valley
  // 3 and 10, where a hand-placed oak sits in the fairway: fourteen shots, zero yards.
  //
  //  - A tree the ball is basically TOUCHING (inside trunk + 1.2 yds) is ignored outright. You are
  //    against it; in this game you get to play it, rather than be permanently stuck.
  //  - A tree the ball is merely UNDER (inside the canopy) still blocks with its TRUNK, but its
  //    canopy no longer stops a low ball: the ball is already beneath it and exits in the first
  //    yard. Punching out from under a tree is real golf; being unable to move is not.
  //
  // Everything else - the tree you are 10 yards short of, which is the whole point of the hole -
  // is unchanged.
  //  - AND A BALL STANDING IN THE WOOD PLAYS OUT OF IT. Once tree belts were closed up to the
  //    density the reference's woodland actually has (holes.js's BELT_PITCH, 2026-09-05), the two
  //    rules above stopped being enough: a ball inside a belt is under one crown and surrounded by
  //    the next ring of them, so every low escape was blocked by a neighbour it was standing among.
  //    Pine Valley 15 softlocked on the 36-hole test the day the belts closed. Which hole broke
  //    depended on the seed, so a pitch that happened to pass was luck rather than a fix.
  //
  //    So: when the ball's own lie is the trees, the CANOPIES of the stand immediately around it
  //    (inside ESCAPE_YD) do not stop the shot. Trunks still do, every tree beyond the stand still
  //    does, and a ball on the fairway is completely unaffected - this reads only on a ball that is
  //    already in the wood. It is the punch-out that the rule above already grants from under one
  //    tree, granted from under the stand, which is what playing out of trees is.
  //    ...AND THE LIE IS THE WRONG TEST FOR "IS THIS BALL WALLED IN". Measured 2026-09-06 by
  //    section 15c, which plays 432 Pine Valley rounds: 13 of them ended with the ball unable to
  //    move AT ALL, and three of those were standing on the FAIRWAY - cut grass, ringed by belt
  //    trees on both sides, every one of 45 club/aim/power options blocked, for ever. The `trees`
  //    lie is painted from the belt POLYGON, so a ball that runs a yard or two past its edge is
  //    surrounded by exactly the same stand and gets none of the relief.
  //
  //    So the escape is granted by WHAT IS AROUND THE BALL rather than by what it is sitting on:
  //    three or more canopies within reach means the ball is inside a stand, whatever the lie says.
  //    ONE tree ahead of you is not a stand and still blocks - which is deliberate, because that is
  //    Pine Valley 3's lone fairway oak, and being ten yards short of it is the whole hole.
  const inWood = trees.inWood != null ? trees.inWood : inWoodAt(hole, from, trees);

  // AND A BALL AT THE DRIPLINE IS AN UNDER-THE-BRANCHES QUESTION, NOT A FLY-OVER ONE. `treeHit`
  // models a canopy as a solid cylinder from the ground up to `height`, which is not what a tree
  // is: there is clear air under the crown, which is why the rules above already let a ball punch
  // out from UNDERNEATH one. The same is true a couple of yards outside it, and it has to be, or
  // the model softlocks - measured on Pine Valley 3, whose lone fairway oak (canopy 8) blocked
  // every shot from a ball resting 9.5 yds away on the fairway, in all 45 directions, for ever.
  // `SKIRT_YD` past the crown is where "step under the branches and punch it out" stops being
  // available and "carry it or go round" starts.
  //
  // THE HOLE'S OWN FEATURE SURVIVES THIS: the designed shot on 3 is played from ten yards further
  // back than that, where the oak still blocks exactly as it always has.
  // A TREE'S OWN SIZE (`t.s`, from holes.js's `treeScale`) SCALES ITS CANOPY AND TRUNK HERE TOO.
  // The renderer draws every crown at that same multiple, and this file's contract with it is that
  // what is painted is what stops the ball - applying the size in one place and not the other would
  // give the game trees you can see and fly through, and trees you cannot see and cannot pass.
  const state = trees.map((t) => {
    const ty = hole.treeTypes[t.type];
    const sc = t.s || 1;
    // ...AND ITS OWN HEIGHT (`t.h`, a hand-placed tree's override, 2026-09-16) REPLACES THE TYPE'S.
    // Same contract: render.js reads the same field for the shadow, holegen.js carries it through.
    const hh = t.h != null ? t.h : ty.height;
    const type = (sc === 1 && hh === ty.height) ? ty : { ...ty, trunk: ty.trunk * sc, canopy: ty.canopy * sc, height: hh };
    const d0 = Math.hypot(from[0] - t.x, from[1] - t.y);
    return { t, type, ignore: d0 <= type.trunk + 1.2, canopyOff: d0 <= type.canopy + SKIRT_YD || (inWood && d0 <= Math.max(ESCAPE_YD, type.canopy * 1.6)) };
  });

  // ...and the walk starts clear of the ball for the same reason.
  const startAt = Math.min(0.35, 1.2 / Math.max(1, distanceYd));
  for (let i = 1; i <= steps; i++) {
    const p = i / steps;
    if (p < startAt) continue;
    const f = flightPoint(p, distanceYd, sideYd, apex);
    const x = from[0] + sin * f.along + cos * f.side;
    const y = from[1] + cos * f.along - sin * f.side;
    for (const st of state) {
      if (st.ignore) continue;
      const { t, type } = st;
      const d = Math.hypot(x - t.x, y - t.y);
      if (d > type.canopy) continue;
      if (d <= type.trunk) return { tree: t, type, at: [x, y], p };
      if (!st.canopyOff && f.height < type.height && (!type.crown || d <= type.canopy * crownAt(type, f.height))) return { tree: t, type, at: [x, y], p };
    }
  }
  return null;
}

/** HOW WIDE A REAL TREE IS AT A HEIGHT, 0..1 of its crown (2026-12-23, Heritage CC, whose trees have their real heights,
 *  27 yd in the middle: a solid cylinder that tall stopped balls that pass over a real tree's shoulder). Only a type
 *  that states a `crown`: 'dome' (a leaf tree) is full width to half its height and rounds off to its top; 'cone'
 *  (an evergreen) is full width to a fifth of it and narrows evenly. Every other tree stays a cylinder. */
export function crownAt(type, h) {
  const k = h / type.height;
  if (k >= 1) return 0;
  if (type.crown === 'cone') return k <= 0.2 ? 1 : (1 - k) / 0.8;
  return k <= 0.5 ? 1 : Math.sqrt(1 - ((k - 0.5) / 0.5) ** 2);
}

/** DOES A POWER LINE STOP THIS SHOT (2026-09-22, docs/HANDOFF-GOLF-POWER-LINES.md)? Returns
 *  `{ wire, at, p }` - the index into `hole.lines`, where the ball met it, and how far through the
 *  flight - or null.
 *
 *  A WIRE IS A BAND, NOT A CYLINDER. A canopy blocks from the ground up to its height; a wire only
 *  stops a ball travelling between `lo` and `hi`, so a high shot sails over it and a low runner, a
 *  putt or a chip still climbing passes under it. That is the whole point of a band, and it is why
 *  this is its own rule rather than a row in the tree catalogue. The poles ARE trees (holegen.js
 *  puts one at every point), so a pole trunk is `treeHit`'s business, not this one's.
 *
 *  Same sampling as `treeHit` (flightPoint, the same STEP, the same `startAt` so the ball's own
 *  position can never block leaving it). Between each pair of samples the 2-D step is intersected
 *  with every span, and the ball's height is interpolated at the crossing. */
export function wireHit(hole, from, dirRad, distanceYd, sideYd, apex) {
  const lines = hole.lines;
  if (!Array.isArray(lines) || !lines.length) return null;
  const cos = Math.cos(dirRad);
  const sin = Math.sin(dirRad);
  const STEP = 0.4;
  const steps = Math.max(2, Math.ceil(distanceYd / STEP));
  const startAt = Math.min(0.35, 1.2 / Math.max(1, distanceYd));
  const pos = (p) => {
    const f = flightPoint(p, distanceYd, sideYd, apex);
    return { x: from[0] + sin * f.along + cos * f.side, y: from[1] + cos * f.along - sin * f.side, h: f.height };
  };
  let prev = null;
  let prevP = 0;
  for (let i = 1; i <= steps; i++) {
    const p = i / steps;
    if (p < startAt) continue;
    const cur = pos(p);
    if (!prev) { prev = pos(Math.max(startAt, (i - 1) / steps)); prevP = Math.max(startAt, (i - 1) / steps); }
    let best = null;
    for (let li = 0; li < lines.length; li++) {
      const ln = lines[li];
      const pts = ln.pts || [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const t = segCross(prev.x, prev.y, cur.x, cur.y, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
        if (t == null) continue;
        const h = prev.h + (cur.h - prev.h) * t;
        if (h < ln.lo || h > ln.hi) continue;
        if (!best || t < best.t) best = { t, li, x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t };
      }
    }
    if (best) return { wire: best.li, at: [best.x, best.y], p: prevP + (p - prevP) * best.t };
    prev = cur;
    prevP = p;
  }
  return null;
}

/** DOES A HEDGE STOP THIS SHOT (2026-09-24)? A hedge is a WALL from the ground up to its height:
 *  a ball crossing its line below `h` is stopped there, like a wire block (it falls where it met it,
 *  no penalty stroke); a ball over it is clear. Returns `{ hedge, at, p }` or null. Same sampling
 *  and the same `startAt` as `wireHit`, so the ball's own spot can never block leaving it. */
export function hedgeHit(hole, from, dirRad, distanceYd, sideYd, apex) {
  const hedges = hole.hedges;
  if (!Array.isArray(hedges) || !hedges.length) return null;
  const cos = Math.cos(dirRad);
  const sin = Math.sin(dirRad);
  const steps = Math.max(2, Math.ceil(distanceYd / 0.4));
  const startAt = Math.min(0.35, 1.2 / Math.max(1, distanceYd));
  const pos = (p) => {
    const f = flightPoint(p, distanceYd, sideYd, apex);
    return { x: from[0] + sin * f.along + cos * f.side, y: from[1] + cos * f.along - sin * f.side, h: f.height };
  };
  let prev = pos(startAt); let prevP = startAt;
  for (let i = 1; i <= steps; i++) {
    const p = i / steps;
    if (p <= startAt) continue;
    const cur = pos(p);
    let best = null;
    for (let hi = 0; hi < hedges.length; hi++) {
      const pts = hedges[hi].pts || [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const t = segCross(prev.x, prev.y, cur.x, cur.y, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
        if (t == null) continue;
        const h = prev.h + (cur.h - prev.h) * t;
        if (h > hedges[hi].h) continue;
        if (!best || t < best.t) best = { t, hi, x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t };
      }
    }
    if (best) return { hedge: best.hi, at: [best.x, best.y], p: prevP + (p - prevP) * best.t };
    prev = cur; prevP = p;
  }
  return null;
}

/** Does the ground step a->b cross any hedge? (the run-out and the putt both ask) */
function crossesHedge(hole, ax, ay, bx, by) {
  const hedges = hole.hedges;
  if (!Array.isArray(hedges)) return false;
  for (const hg of hedges) {
    const pts = hg.pts || [];
    for (let k = 0; k + 1 < pts.length; k++) if (segCross(ax, ay, bx, by, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]) != null) return true;
  }
  return false;
}

/** Where segment A (a->b) crosses segment C (c->d), as the fraction along A, or null. */
function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;             // parallel: a ball running along a wire never crosses it
  const qx = cx - ax, qy = cy - ay;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return t;
}

/**
 * Resolve one full-swing shot.
 *
 * `aimRad` is the launch bearing, 0 = straight up the hole (+y), positive turning right.
 * `power` is the ring reading, 0..1.10 - it is NOT clamped to 1: over-100 % is a real band worth
 * up to +10 % distance, and the mishit angle handed in has already been multiplied by 1.5 for it.
 *
 * `lieFactor` SCALES the distance; it does not clamp the meter. The aim dots scale by the same
 * factor, so they keep telling the truth about where a perfect strike lands.
 */
/** WHERE A DROPPED BALL GOES, for every kind of drop this game takes.
 *
 *  Real golf drops within a club-length of where the ball crossed the margin, no nearer the hole.
 *  This is that, made deterministic: rings outward from the ball at MIN_DROP_YD and up, sixteen
 *  directions each, and takes the first spot that is on the map, not on a surface the caller has
 *  ruled out, and - preferred over anything else at the same radius - not closer to the pin.
 *
 *  The distance floor is the point of it. A drop that lands on the divot the shot was played from
 *  costs a stroke and changes nothing, which is a hole that cannot be finished; that was a real
 *  softlock (see MIN_DROP_YD).
 *
 *  `isBad(kind)` is what the caller cannot accept: water for the automatic hazard drop, water AND
 *  trees for a player who has chosen to drop out of a wood. Returns null when nothing within
 *  fourteen yards works, and the caller keeps the lie it had. */
/** A drop "before the water" stands at least this far from it, walking back no more than SHORE_BACK_YD. */
export const SHORE_CLEAR_YD = 2;
export const SHORE_BACK_YD = 12;
/** Water within `r` yd of `p` (8 directions plus the point). */
export function nearWater(hole, p, r) {
  if (surfaceAt(hole, p[0], p[1]) === 'water') return true;
  for (let a = 0; a < 8; a++) {
    const th = a * Math.PI / 4;
    if (surfaceAt(hole, p[0] + Math.sin(th) * r, p[1] + Math.cos(th) * r) === 'water') return true;
  }
  return false;
}

/** A ball in the water is shown at least this far inside the shoreline: the bank and mud lines are drawn
 *  about 0.7 yd into the water, so a ball nearer the edge than this is drawn ON the shore and looks dry. */
export const WATER_SHOWN_IN_YD = 2.5;
const isWet = (hole, q) => surfaceAt(hole, q[0], q[1]) === 'water';
function dryWithin(hole, p, r) {
  for (let a = 0; a < 16; a++) {
    const th = a * Math.PI / 8;
    if (!isWet(hole, [p[0] + Math.sin(th) * r, p[1] + Math.cos(th) * r])) return true;
  }
  return false;
}
/** Where a ball that finished in water at `p` (travelling along unit `hd`) is SHOWN: on along its way in
 *  until it is WATER_SHOWN_IN_YD clear of the shore, else the nearest such spot within 6 yd; null = `p`
 *  is fine (or the water is too narrow to do better). The penalty and the drops are unchanged. */
export function intoWater(hole, p, hd) {
  if (!dryWithin(hole, p, WATER_SHOWN_IN_YD)) return null;
  for (let d = 0.25; d <= 6; d += 0.25) {
    const q = [p[0] + hd[0] * d, p[1] + hd[1] * d];
    if (!isWet(hole, q)) break;
    if (!dryWithin(hole, q, WATER_SHOWN_IN_YD)) return q;
  }
  for (let r = 0.5; r <= 6; r += 0.5) {
    for (let a = 0; a < 16; a++) {
      const th = a * Math.PI / 8;
      const q = [p[0] + Math.sin(th) * r, p[1] + Math.cos(th) * r];
      if (isWet(hole, q) && !dryWithin(hole, q, WATER_SHOWN_IN_YD)) return q;
    }
  }
  return null;
}

export function dropNear(hole, from, isBad, maxRad = 14) {
  const b = hole.bounds;
  const wasTo = distYd(from, hole.pin);
  let best = null;
  for (let rad = MIN_DROP_YD; rad <= maxRad && !best; rad += 1.5) {
    for (let a2 = 0; a2 < 16; a2++) {
      const th = (a2 / 16) * Math.PI * 2;
      const cand = [from[0] + Math.sin(th) * rad, from[1] + Math.cos(th) * rad];
      if (cand[0] < b.minX + EDGE_MARGIN_YD || cand[0] > b.maxX - EDGE_MARGIN_YD) continue;
      if (cand[1] < b.minY + EDGE_MARGIN_YD || cand[1] > b.maxY - EDGE_MARGIN_YD) continue;
      const on = surfaceAt(hole, cand[0], cand[1]);
      if (isBad(on, cand)) continue;   // the point too: "among trees" is not a surface
      const nearer = distYd(cand, hole.pin) < wasTo - 0.5;
      if (!best || (best.nearer && !nearer)) best = { rest: cand, restOn: on, nearer };
      if (!nearer) break;
    }
  }
  return best;
}

/** WHERE "DROP +1" PUTS A BALL IN THE TREES, for every course (one rule, ui.js and test.js both call it).
 *  First a spot within 20 yd with a clear shot at the pin (2026-12-03, Fresh Pond's playtest); then the
 *  nearest spot out of the trees, off water and out of bounds, within 14 yd. DEEP IN A WOOD neither may
 *  exist (2026-12-03, Bay Club's playtest: a drive 15-45 deg off line on any hole came to rest on the woods
 *  floor, and "Drop +1" closed and did nothing, no move and no stroke), so the search widens to
 *  `TREE_DROP_FAR_YD`, then walks back along the line to `back` (where the shot was struck) for the first
 *  good spot, then takes `back` itself (stroke and distance, a spot the player stood on). Null only when
 *  nothing at all is known (no `back`). */
export const TREE_DROP_FAR_YD = 40;
export function treeDropSpot(hole, at, back, pickClub) {
  // NEVER INTO A SWAMP (2026-12-18, Matt: "Fix both", the Worcester test-play: a red-stakes Drop +1 on hole 7 put the
  // ball in a swamp in the woods, 55 % power, a pitch wedge left with 278 yd to go). Marsh is a hazard, like water.
  const bad = (k, p) => k === 'trees' || k === 'water' || k === 'oob' || k === 'swamp' || amongTrees(hole, p);
  const near = dropNear(hole, at, (k, p) => bad(k, p) || !clearLineToPin(hole, p, pickClub), 20)
    || dropNear(hole, at, bad)
    || dropNear(hole, at, bad, TREE_DROP_FAR_YD);
  if (near) return near;
  if (!back) return null;
  const d = distYd(at, back);
  for (let s = MIN_DROP_YD; s < d; s += 2) {
    const q = [at[0] + (back[0] - at[0]) * s / d, at[1] + (back[1] - at[1]) * s / d];
    const on = surfaceAt(hole, q[0], q[1]);
    if (!bad(on, q)) return { rest: q, restOn: on, nearer: false };
  }
  return { rest: [back[0], back[1]], restOn: surfaceAt(hole, back[0], back[1]), nearer: false, back: true };
}

/** WHERE "DROP +1" PUTS A BALL THAT WENT PAST THE RED STAKES (2026-12-04): near where it went in
 *  (`oob.entry`), by the same rule as a drop from the trees (`treeDropSpot`): off water, out of the
 *  trees, in bounds, a clear shot at the pin when one is near, never nothing while `back` is known. */
export function oobDropSpot(hole, oob, back, pickClub) {
  return treeDropSpot(hole, (oob && oob.entry) || (oob && oob.at), back, pickClub);
}

/** WHERE THE AIM STARTS (2026-12-03, Fresh Pond's playtest: on a dog-leg the straight line to the pin
 *  landed the ball in the pond on hole 5 and the creek on hole 9). Real-ground courses only (`terrain`:
 *  Bay Club, Fresh Pond); every designed hole keeps the line to the pin. When a full shot along the pin
 *  line would LAND (the last 25 yd of its reach) in water or out of bounds, the aim starts at the
 *  route point nearest the pin that this club reaches with a dry landing; else at the pin. A carry
 *  OVER water (Fresh Pond 8) lands dry, so it still aims at the pin. The player can always re-aim. */
export function startAim(hole, from, club) {
  const pinA = Math.atan2(hole.pin[0] - from[0], hole.pin[1] - from[1]);
  if (!club || isPutter(club)) return pinA;
  // A TEE SHOT ON A PAR 4 OR 5 AIMS AT THE MIDDLE OF THE FAIRWAY (2026-12-16, Matt: "tee shots should
  // auto aim you to the middle of the fairway, not directly at the hole"; Worcester 5's pin line went
  // into the rough). Every course. A par 3 keeps the pin. No fairway in reach: the rules below.
  const fw = teeFairwayAim(hole, from, club);
  if (fw != null) return fw;
  const d = distYd(from, hole.pin);
  // NEVER START AIMED INTO A TREE (2026-12-04, Matt: "yes"; a screen test-play agent found the aim
  // pointing through trees). On EVERY course: when a clean full shot at the pin would hit a tree short
  // of where it is going, the aim starts on the clear line (5 deg steps, up to 70 deg either side)
  // whose ball finishes nearest the pin, dry and in bounds. No clear line = the pin.
  const treeShort = (r) => r.blocked && r.blocked.tree && r.blocked.p * r.carry < Math.min(d, r.carry) - 2;
  const shotAt = (a) => resolveShot({ hole, from, aimRad: a, club, power: 1, mishitDeg: 0 });
  if (treeShort(shotAt(pinA))) {
    let best = null;
    for (let k = 1; k <= 14; k++) {
      for (const sgn of [1, -1]) {
        const a = pinA + sgn * k * 5 * DEG;
        const r = shotAt(a);
        if (treeShort(r) || r.water || r.oob) continue;
        const left = distYd(r.rest, hole.pin);
        if (!best || left < best.left - 0.5) best = { a, left };
      }
    }
    if (best) return best.a;
    const back = backToFairway(hole, from, club);
    if (back != null) return back;
    // ...and with no fairway to go back to, the open line further round (75 to 180 deg) that finishes nearest the pin
    // (2026-12-22, the Heritage test-play: after a Drop +1 beside the woods on 12 and 17 it gave up and aimed into them
    // with an open line behind).
    for (let k = 15; k <= 36; k++) {
      for (const sgn of [1, -1]) {
        const r = shotAt(pinA + sgn * k * 5 * DEG);
        if (treeShort(r) || r.water || r.oob) continue;
        const left = distYd(r.rest, hole.pin);
        if (!best || left < best.left - 0.5) best = { a: pinA + sgn * k * 5 * DEG, left };
      }
    }
    return best ? best.a : pinA;
  }
  if (!hole.terrain || !Array.isArray(hole.route)) return pinA;
  const lands = (a, len) => {
    for (let s2 = Math.max(20, len - 25); s2 <= len; s2 += 5) {
      const k = surfaceAt(hole, from[0] + Math.sin(a) * s2, from[1] + Math.cos(a) * s2);
      if (k === 'water' || k === 'oob') return false;
    }
    return true;
  };
  if (lands(pinA, Math.min(d, club.carry))) return pinA;
  let best = null;
  for (const q of hole.route) {
    const dq = distYd(from, q); const left = distYd(q, hole.pin);
    if (dq < 40 || dq > club.carry || left >= d) continue;
    const a = Math.atan2(q[0] - from[0], q[1] - from[1]);
    if (lands(a, dq) && (!best || left < best.left)) best = { a, left };
  }
  return best ? best.a : pinA;
}

/** The tee shot's aim at the fairway's middle where this club lands, or null (not a tee shot on a
 *  par 4 or 5, no fairway, or no clean line to it). Along the playing line (`route`) at the club's carry
 *  (stepping back 10 yd at a time to 60 % of it where the fairway has not started or has a gap), across
 *  that line: the run of fairway nearest the line, and its middle. A tree short of it: the nearest clean
 *  line within 30 deg that still lands on that fairway. Never into water or out of bounds. */
export const TEE_AIM_SCAN_YD = 70;
export function teeFairwayAim(hole, from, club) {
  if (!hole || !(hole.par >= 4) || !hole.tee || !Array.isArray(hole.route) || hole.route.length < 2) return null;
  if (distYd(from, hole.tee) > 8 || surfaceAt(hole, from[0], from[1]) !== 'tee') return null;
  const carry = club.carry * lieOf('tee').power;
  const route = hole.route;
  // The point on the route at a straight distance `s` from the tee, and the route's heading there.
  const onRoute = (s) => {
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i]; const b = route[i + 1];
      const da = distYd(from, a); const db = distYd(from, b);
      if (da <= s && db >= s) {
        const t = db === da ? 0 : (s - da) / (db - da);
        const dir = Math.atan2(b[0] - a[0], b[1] - a[1]);
        return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir };
      }
    }
    return null;
  };
  // A full, clean strike along `a`: lands on fairway, hits no tree, stays dry and in bounds.
  const clean = (a) => {
    const r = resolveShot({ hole, from, aimRad: a, club, power: 1, mishitDeg: 0 });
    if (r.water || r.oob || (r.blocked && r.blocked.tree)) return false;
    return surfaceAt(hole, from[0] + Math.sin(a) * r.carry, from[1] + Math.cos(a) * r.carry) === 'fairway';
  };
  for (let s = Math.min(carry, distYd(from, hole.pin) - 30); s >= carry * 0.6; s -= 10) {
    const at = onRoute(s);
    if (!at) continue;
    const rt = [Math.cos(at.dir), -Math.sin(at.dir)];   // across the line, to its right
    const fwAt = (o) => surfaceAt(hole, at.p[0] + rt[0] * o, at.p[1] + rt[1] * o) === 'fairway';
    // The run of fairway nearest the line: grow out from the nearest fairway yard.
    // Every run of fairway across the line; the one nearest it (at least 8 yd wide; a bunker in the
    // fairway splits it into two runs).
    const runs = []; let start = null;
    for (let o = -TEE_AIM_SCAN_YD; o <= TEE_AIM_SCAN_YD + 1; o++) {
      const f = o <= TEE_AIM_SCAN_YD && fwAt(o);
      if (f && start == null) start = o;
      if (!f && start != null) { runs.push([start, o - 1]); start = null; }
    }
    const wide = runs.filter(([lo, hi]) => hi - lo >= 8)
      .sort((x, y) => Math.min(Math.abs(x[0]), Math.abs(x[1]), x[0] <= 0 && x[1] >= 0 ? 0 : 1e9) - Math.min(Math.abs(y[0]), Math.abs(y[1]), y[0] <= 0 && y[1] >= 0 ? 0 : 1e9));
    if (!wide.length) continue;
    const mid = (wide[0][0] + wide[0][1]) / 2;
    const q = [at.p[0] + rt[0] * mid, at.p[1] + rt[1] * mid];
    const a0 = Math.atan2(q[0] - from[0], q[1] - from[1]);
    if (clean(a0)) return a0;
    for (let k = 1; k <= 12; k++) for (const sgn of [1, -1]) { const a = a0 + sgn * k * 2.5 * DEG; if (clean(a)) return a; }
  }
  return null;
}

/** NO CLEAR LINE WITHIN 70 DEG: AIM BACK TO THE FAIRWAY (2026-12-04, Matt: "for those 3, the default
 *  aim should be back to the fairway"). Every direction (5 deg steps, all the way round) is walked out
 *  to where a full shot would meet a tree; the fairway points on those clear stretches, 10 yd or more
 *  away, are tried nearest the pin first, each checked with a real shot at the power that reaches it
 *  (no tree short of it, not wet, not out of bounds). The aim only: the player still sets the power.
 *  Null when there is none (the caller keeps the pin). */
function backToFairway(hole, from, club) {
  const reach = club.carry * lieOf(surfaceAt(hole, from[0], from[1])).power;
  const cands = [];
  for (let k = 0; k < 72; k++) {
    const a = k * 5 * DEG;
    const r = resolveShot({ hole, from, aimRad: a, club, power: 1, mishitDeg: 0 });
    const clear = r.blocked && r.blocked.tree ? r.blocked.p * r.carry - 2 : reach;
    for (let s = 10; s <= Math.min(clear, reach); s += 5) {
      const q = [from[0] + Math.sin(a) * s, from[1] + Math.cos(a) * s];
      if (surfaceAt(hole, q[0], q[1]) === 'fairway') cands.push({ a, s, left: distYd(q, hole.pin) });
    }
  }
  cands.sort((x, y) => x.left - y.left);
  for (const c of cands.slice(0, 24)) {
    const r = resolveShot({ hole, from, aimRad: c.a, club, power: Math.min(1, c.s / reach), mishitDeg: 0 });
    if (r.water || r.oob || (r.blocked && r.blocked.tree && r.blocked.p * r.carry < c.s - 2)) continue;
    return c.a;
  }
  return null;
}

/** A CLEAR SHOT AT THE PIN from `at` (2026-12-03, Fresh Pond's playtest: "Take a drop" put the ball 2.5 yd
 *  from the oak it was under, and every wedge at the pin hit the same oak again, four drops in a row).
 *  A straight full shot at the pin with the club the game would hand over, true when no TREE stops it
 *  short of the pin. Putters, and spots the club cannot reach from, count as clear. */
export function clearLineToPin(hole, at, pickClub) {
  const d = distYd(at, hole.pin);
  const club = pickClub(d, surfaceAt(hole, at[0], at[1]));
  if (!club || isPutter(club)) return true;
  const aimRad = Math.atan2(hole.pin[0] - at[0], hole.pin[1] - at[1]);
  const r = resolveShot({ hole, from: at, aimRad, club, power: 1, mishitDeg: 0 });
  return !(r.blocked && r.blocked.tree && r.blocked.p * r.carry < d - 2);
}

export function resolveShot({ hole, from, aimRad, club, power, mishitDeg, distanceMul = 1, trace = null }) {
  const lieKind = surfaceAt(hole, from[0], from[1]);
  const lie = lieOf(lieKind);
  // THE GROUND UNDER THE BALL (2026-12-02, real-ground holes only): an uphill lie comes up short,
  // a downhill one runs long, a ball above the feet goes left and below them right.
  const tilt = lieTilt(hole, from, aimRad, club, lieKind);
  // `payingPower` is the power that becomes DISTANCE. Past the over-swing block's edge only a
  // fraction of each extra unit pays, so holding to the top of the arc is worth far less than the
  // raw number suggests - see swing.js's BLOCK_KEEPS_DIST.
  const struck = club.carry * payingPower(power) * lie.power * distanceMul * tilt.mul;
  // THE WIND, folded in before anything else looks at where the ball goes: a share of the still-air carry.
  const wind = windEffect(hole, aimRad, struck);
  // ...then UPHILL AND DOWNHILL: a ball coming down onto lower ground flies on until it meets it.
  const carry = elevatedCarry(hole, from, aimRad, Math.max(1, struck + wind.alongYd), club);
  const apex = apexYd(club, carry);
  // The miss is expressed as a lateral offset at the landing point, so the curve above and the
  // straight-line geometry agree on where the ball ends up. The wind's cross component joins it,
  // for the same reason: one number for "how far off the aim line did it finish". The lie's own
  // curve joins the miss: a ball above the feet is pulled exactly as a pulled swing is.
  const sideYd = Math.tan((mishitDeg + tilt.deg) * DEG) * carry + wind.sideYd;

  // A tree or a power line, whichever the ball meets FIRST (2026-09-22). A wire block resolves
  // exactly like a canopy block - the ball falls where it met the wire, no penalty stroke - and
  // carries `wire` (an index into hole.lines) where a tree block carries `tree`/`type`.
  const byTree = treeHit(hole, from, aimRad, carry, sideYd, apex);
  const byWire = wireHit(hole, from, aimRad, carry, sideYd, apex);
  const byHedge = hedgeHit(hole, from, aimRad, carry, sideYd, apex);
  // ...or a hedge (2026-09-24), resolved the same way as a wire: whichever of the three comes first.
  const blocked = [byTree, byWire, byHedge].filter(Boolean).sort((a, b) => a.p - b.p)[0] || null;
  const cos = Math.cos(aimRad);
  const sin = Math.sin(aimRad);

  // A blocked ball drops where it met the tree, killed - the trunk IS the penalty (§21.2). It
  // drops a couple of yards SHORT of the contact point rather than on it, because a ball resting
  // exactly on a trunk is a ball whose next shot starts inside that trunk. It never comes back
  // behind where it was struck from.
  const p = blocked ? blocked.p : 1;
  const f = flightPoint(p, carry, sideYd, apex);
  // A BLOCKED SHOT ALWAYS MOVES THE BALL. It used to be `Math.max(0, f.along - 2)`, and when the
  // trunk is within two yards that is a stroke that moves the ball 0.00 yd and leaves the identical
  // lie - so the same swing does the same nothing, for ever. Measured over 40 rounds of Pine Valley
  // with a human-shaped player: 66 zero-yard strokes, four holes that never finished at all, and
  // four spots the ball returned to three times running. That is a softlock, not a penalty.
  //
  // A ball that cannons off a trunk from two yards does not land on its own divot: it kicks out
  // and drops a couple of yards away. MIN_BLOCKED_YD is that couple of yards, and the clear-of-the
  // -trunk step below is what stops the new spot being inside the tree it just hit.
  const along = blocked ? Math.max(MIN_BLOCKED_YD, f.along - 2) : f.along;
  const landing = [from[0] + sin * along + cos * f.side, from[1] + cos * along - sin * f.side];
  if (blocked) {
    // WHERE A BLOCKED BALL ACTUALLY ENDS UP. Two rules, and both are needed:
    //
    //   1. never inside the trunk it just hit - the next shot would start inside a tree;
    //   2. never within MIN_BLOCKED_YD of where it was struck - that is the softlock this whole
    //      block exists for, and rule 1 on its own can CAUSE it (kicking the ball to the near
    //      side of a trunk it was already sitting beside moved it half a yard, which test 10c
    //      caught).
    //
    // The kick is PERPENDICULAR to the shot line, on the side the ball was already curving to,
    // because that is what a ball glancing off a trunk does.
    // A WIRE has no trunk to step clear of, so only rule 2 applies to it: `bt` is a point nothing
    // can be inside, and `need` 0 makes both trunk checks below no-ops.
    const bt = blocked.tree || { x: Infinity, y: Infinity };
    const need = blocked.tree ? blocked.type.trunk + BLOCK_CLEAR_YD : 0;
    if (Math.hypot(landing[0] - bt.x, landing[1] - bt.y) < need) {
      const side = f.side >= 0 ? 1 : -1;
      landing[0] = bt.x + cos * side * need;
      landing[1] = bt.y - sin * side * need;
    }
    let dx = landing[0] - from[0], dy = landing[1] - from[1];
    let d = Math.hypot(dx, dy);
    if (d < MIN_BLOCKED_YD) {
      if (d < 1e-6) { dx = cos; dy = -sin; d = 1; }
      landing[0] = from[0] + (dx / d) * MIN_BLOCKED_YD;
      landing[1] = from[1] + (dy / d) * MIN_BLOCKED_YD;
      // ...and if THAT walked it back into the trunk, step around the trunk instead.
      if (Math.hypot(landing[0] - bt.x, landing[1] - bt.y) < need) {
        const side = f.side >= 0 ? 1 : -1;
        landing[0] = bt.x + cos * side * need;
        landing[1] = bt.y - sin * side * need;
      }
    }
  }

  const landedOn = surfaceAt(hole, landing[0], landing[1]);
  let rollYd = blocked ? 0 : carry * rollFactor(landedOn, club);
  // IT CAME DOWN ON A CART PATH (2026-12-10): pavement, not turf. A much bigger bounce (clubs.js `pathRollYd`), and
  // the path's uneven surface throws it up to 12 degrees off line (fixed by where it landed, so a replay agrees).
  const onPath = !blocked && !isPutter(club) && landedOn !== 'water' && landedOn !== 'oob' && pathAt(hole, landing[0], landing[1]);
  if (onPath) rollYd = Math.max(rollYd, pathRollYd(carry, club));
  // THE RUN-OUT'S REAL PATH (2026-12-04): ui.js used to draw a straight line from landing to rest while
  // the ball curved on slopes (up to 2.6 yd apart), so what was drawn crossing the hole was not what the
  // game decided. Kept every 4th step (0.2 yd) as `runPath`; ui.js animates along it.
  const runPath = trace || [];

  // A ball pitching straight into the cup is in, whatever club sent it.
  const holedOnTheFly = !blocked && cupCheck(hole, landing[0], landing[1], 0, CUP_MAX_SPEED, CUP_CAPTURE_YD, false);
  // THE RUN-OUT FOLLOWS THE BALL, NOT THE AIM LINE (2026-09-08). `flightPoint` puts the lateral
  // miss on `p * p`, so a ball that has curved is not travelling along `aimRad` when it lands - its
  // heading is the slope of that curve at p = 1, `atan(2 * sideYd / carry)`. This did not matter
  // while `ui.js` folded the miss into `aimRad` and left `sideYd` at zero (the two were the same
  // line); it does now that a mishit is a genuine slice. A sliced drive keeps drifting as it runs,
  // which is what a sliced drive does.
  let rollRad = aimRad + Math.atan2(2 * sideYd, Math.max(1e-6, carry));
  if (onPath) rollRad += (mulberry32(Math.round(landing[0] * 31 + landing[1] * 17 + 977) >>> 0)() * 2 - 1) * PATH_KICK_DEG * DEG;
  // THE BOUNCE READS THE GROUND IT LANDS ON (real ground only; `landingBounce` below).
  if (hole.terrain && rollYd > 0 && !isPutter(club)) {
    const b = landingBounce(hole, landing, rollRad, apex, carry, landedOn);
    rollYd *= b.mul; rollRad += b.kick;
  }
  const rolled = holedOnTheFly
    ? { rest: [...landing], holed: true }
    : rollWatchingCup(hole, landing, rollRad, rollYd, runPath);
  let rest = rolled.rest;
  let restOn = surfaceAt(hole, rest[0], rest[1]);

  // THE PENALTY DROP. Until now a ball that finished in water simply STAYED there and was played
  // from a water lie, because the drop prompt was left for Stage C. Once the courses gained real
  // water that became a shipping loop: measured on Pine Valley 3, 10 and 17, a ball in a pocket
  // beside a lake had no dry shot at all, so every attempt went back in and the hole ran to 16, 17
  // and 24 strokes. A player cannot get out of that by playing better, which is the definition of
  // a stuck ball.
  //
  // The rule is real golf's and it needs no UI: the ball is dropped WHERE IT LAST CROSSED DRY
  // GROUND on its own flight line, one stroke on. Walking the path backwards is what makes it the
  // crossing point rather than an arbitrary spot, and the tee is the floor, so a drop can never
  // finish behind where the shot was struck from. `penalty` is returned rather than applied here,
  // because strokes are the caller's business - `resolveShot` stays a pure function of its inputs.
  //
  // WHAT THE SHOT NOW TELLS THE CALLER, ADDED 2026-09-12. Matt, on watching a ball into a lake:
  // *"When you land in the water, the ball doesn't go IN the water. It stops and slowly moves to
  // the drop zone."* That was not a bug in this rule - it is that `rest` is OVERWRITTEN below, so
  // the only resting place `ui.js` was ever told about was the DROP, and it duly animated the ball
  // sliding there across dry land. The splash point was computed and thrown away.
  //
  // So `water` carries the three places that matter, and `rest` is LEFT at the before-the-water
  // drop exactly as it was - every existing caller and every existing test keeps its meaning:
  //
  //   splash  where the ball actually finished, in the lake. The beat the player never saw.
  //   before  the last dry point on the flight line: today's rule, and still the default.
  //   prev    `from`, where the shot was played from - stroke and distance, the other real option.
  //
  // Matt: *"You should have the option to drop right before the water or from your previous
  // location. Same penalty for either."* So BOTH are returned and neither is chosen here:
  // `resolveShot` is pure and every test depends on that, so the question is `ui.js`'s to ask.
  let penalty = 0;
  let water = null;
  if (restOn === 'water' && !rolled.holed) {
    penalty = 1;
    // IN THE WATER, AS DRAWN (2026-12-05, Matt, Fresh Pond 1: "it immediately said it was in the water... even
    // though it wasn't"): a ball that finished on the very edge was drawn on the shoreline. It is carried on
    // in, and the run-out's path goes there too, so the ball is seen going into the water.
    {
      const n = runPath.length;
      const hd = n >= 2 ? [runPath[n - 1][0] - runPath[n - 2][0], runPath[n - 1][1] - runPath[n - 2][1]] : [Math.sin(rollRad), Math.cos(rollRad)];
      const hl = Math.hypot(hd[0], hd[1]) || 1;
      const q = intoWater(hole, rest, [hd[0] / hl, hd[1] / hl]);
      if (q) { rest = q; runPath.push([...q]); }
    }
    const splash = [...rest];
    // NOT ON THE MARSH EITHER, where the line also crosses playable ground (2026-12-03, Bay Club's
    // playtest: "Before the water" on hole 10 put the ball on a sliver of pond-edge swamp, a second
    // penalty on top of the stroke). The marsh only when the whole line back is water or marsh.
    let found = null; let marsh = null;
    for (let k = 40; k >= 0; k--) {
      const q = k / 40;
      const fp = flightPoint(q * p, carry, sideYd, apex);
      const cand = [from[0] + sin * fp.along + cos * fp.side, from[1] + cos * fp.along - sin * fp.side];
      const on = surfaceAt(hole, cand[0], cand[1]);
      if (marsh && distYd(cand, marsh.cand) > 25) break;   // a wide marsh: its edge, not far behind it
      if (on === 'water' || on === 'oob') continue;
      if (on === 'swamp') { if (!marsh) marsh = { cand, on }; continue; }
      // OFF THE SHORELINE (2026-12-04, the screen test-play agent: Pine Valley 1's "before the water" put
      // the ball on the lake's very edge). The walk keeps going back, up to SHORE_BACK_YD, to the first
      // spot with no water within SHORE_CLEAR_YD; with none, the first dry point stays.
      found = { cand, on };
      for (let j = k - 1; j >= 0 && nearWater(hole, found.cand, SHORE_CLEAR_YD); j--) {
        const fq = flightPoint((j / 40) * p, carry, sideYd, apex);
        const c2 = [from[0] + sin * fq.along + cos * fq.side, from[1] + cos * fq.along - sin * fq.side];
        if (distYd(c2, cand) > SHORE_BACK_YD) break;
        const on2 = surfaceAt(hole, c2[0], c2[1]);
        if (on2 === 'water' || on2 === 'oob' || on2 === 'swamp') continue;
        if (!nearWater(hole, c2, SHORE_CLEAR_YD)) { found = { cand: c2, on: on2 }; break; }
      }
      break;
    }
    if (!found) found = marsh;
    if (found) { rest = found.cand; restOn = found.on; }
    else { rest = [...from]; restOn = lieKind; }

    // AND THE DROP HAS TO MOVE THE BALL. Walking the flight line back finds the last dry point on
    // it - which, when the water starts a yard in front of the ball, is the ball itself. The
    // player then pays a stroke, the ball does not move, the same swing does the same thing, and
    // the hole cannot be finished: measured on Pine Valley 3, a wedge from the rough beside the
    // lake looping at "38,295" for stroke after stroke.
    //
    // Real golf drops within a club-length of the crossing point and no nearer the hole; this
    // searches outward from the ball for the nearest dry, in-bounds spot at least MIN_DROP_YD
    // away, preferring one that is not closer to the pin, and takes any dry spot rather than
    // none. The stroke is still charged - it is the ball being stuck that is the bug, not the
    // penalty.
    if (distYd(from, rest) < MIN_DROP_YD) {
      const moved = dropNear(hole, from, (k) => k === 'water' || k === 'oob' || k === 'swamp')
        || dropNear(hole, from, (k) => k === 'water' || k === 'oob');
      if (moved) { rest = moved.rest; restOn = moved.restOn; }
    }

    // `prev` is `from` ITSELF, not a drop near it: playing again from where you played is stroke
    // and distance, the ball goes back on the same spot, and that spot is known good - the player
    // was standing on it. It is also the floor the handoff names, so this option can never finish
    // behind where the shot was struck.
    water = {
      splash,
      before: [...rest], beforeOn: restOn,
      prev: [...from], prevOn: lieKind,
    };
  }

  // THE BALL NEVER FINISHES OFF THE MAP. `hole.bounds` is the drawn extent of the hole, and the
  // camera clamps to it - so a ball outside it is a ball the player CANNOT SEE and cannot frame,
  // with an aim line running off into blank colour. Measured over 40 rounds of Pine Valley: 14
  // shots finished outside, one of them 75 yds beyond the edge of hole 10.
  //
  // It is pulled back to the edge rather than penalised. There are no out-of-bounds stakes drawn
  // anywhere in this game, and a stroke for crossing a line nobody can see is a punishment the
  // player cannot learn from; the lie out there is trees or heavy rough already, which is the
  // real cost of the miss. EDGE_MARGIN_YD keeps it a little inside so the camera has something to
  // frame and the ball is not drawn half off the tilemap.
  if (!rolled.holed) {
    const b = hole.bounds;
    const cx = Math.min(b.maxX - EDGE_MARGIN_YD, Math.max(b.minX + EDGE_MARGIN_YD, rest[0]));
    const cy = Math.min(b.maxY - EDGE_MARGIN_YD, Math.max(b.minY + EDGE_MARGIN_YD, rest[1]));
    if (cx !== rest[0] || cy !== rest[1]) {
      rest = [cx, cy];
      restOn = surfaceAt(hole, cx, cy);
      // Pulling it in can land it in a pond at the edge; the water rule has already run, so this
      // walks out of it the same way rather than leaving a ball sitting in a lake.
      if (restOn === 'water') {
        penalty = 1;
        // AND THIS PATH REPORTS A SPLASH TOO. Rare - 10 shots in the 4,087 the test sweep finds -
        // but a penalty with no `water` on it is a penalty `ui.js` cannot play the splash for, so
        // the ball would blink to the drop on exactly those ten. The splash is the clamped point,
        // which is where the ball is when it is found to be wet.
        water = { splash: [cx, cy], before: null, beforeOn: null, prev: [...from], prevOn: lieKind };
        let out = null;
        for (let k = 1; k <= 30 && !out; k++) {
          for (const ang of [0, 90, 180, 270, 45, 135, 225, 315]) {
            const rad = ang * DEG;
            const cand = [cx + Math.sin(rad) * k, cy + Math.cos(rad) * k];
            if (cand[0] < b.minX + EDGE_MARGIN_YD || cand[0] > b.maxX - EDGE_MARGIN_YD) continue;
            if (cand[1] < b.minY + EDGE_MARGIN_YD || cand[1] > b.maxY - EDGE_MARGIN_YD) continue;
            const on = surfaceAt(hole, cand[0], cand[1]);
            if (on !== 'water' && on !== 'oob') { out = { cand, on }; break; }
          }
        }
        if (out) { rest = out.cand; restOn = out.on; } else { rest = [...from]; restOn = lieKind; }
      }
    }
  }

  // NO BALL RESTS INSIDE A TREE. The blocked path already steps clear of the trunk it HIT; this
  // is the other way in - a ball that flew past the canopy and rolled to a stop inside a
  // different trunk, which the renderer then draws underneath a tree. One in a hundred rounds of
  // Pine Valley (hole 17, at 23.5/261.6), so rare enough to have been invisible and cheap enough
  // to make universal. Pushed radially out to the same clearance a blocked ball gets, and only if
  // that spot is dry and on the map - a trunk is a better place to be than a pond.
  if (!rolled.holed) {
    for (const t of treesOf(hole)) {
      const ty = hole.treeTypes[t.type];
      if (!ty) continue;
      const need = ty.trunk * (t.s || 1) + BLOCK_CLEAR_YD;
      const dx = rest[0] - t.x, dy = rest[1] - t.y;
      const d = Math.hypot(dx, dy);
      if (d >= need) continue;
      const ux = d < 1e-6 ? 1 : dx / d, uy = d < 1e-6 ? 0 : dy / d;
      const cand = [t.x + ux * need, t.y + uy * need];
      const b2 = hole.bounds;
      if (cand[0] < b2.minX + EDGE_MARGIN_YD || cand[0] > b2.maxX - EDGE_MARGIN_YD) continue;
      if (cand[1] < b2.minY + EDGE_MARGIN_YD || cand[1] > b2.maxY - EDGE_MARGIN_YD) continue;
      const on = surfaceAt(hole, cand[0], cand[1]);
      if (on === 'water' || on === 'oob') continue;
      // ...and never at the cost of the drop rule: a penalty drop that got pushed back onto the
      // divot would be the softlock this file just fixed, wearing a tree.
      if (penalty && distYd(from, cand) < MIN_DROP_YD) continue;
      rest = cand;
      restOn = on;
      break;
    }
  }

  // RED STAKES (2026-12-04, Matt: "if a ball is OB, it's a penalty yes, but only if you have to take a
  // drop somewhere. If you play it where it lies, that's no penalty. We'll play everything as red
  // stakes"). Was stroke and distance (2026-09-24). A ball that stops on an `oob` surface (the deep
  // woods, a house, a road, a Course Creator out-of-bounds area) now STAYS THERE, no stroke; ui.js asks:
  // Play it (free), Drop +1 (near `entry`, where it went in: `oobDropSpot`), or Re-hit +1 (stroke and
  // distance). `entry` is the last point on the ball's own path (run-out, then flight) not out of bounds.
  let oob = null;
  if (!rolled.holed && !water && restOn === 'oob') {
    let entry = null;
    for (let i = runPath.length - 1; i >= 0 && !entry; i--) {
      const q = runPath[i];
      if (surfaceAt(hole, q[0], q[1]) !== 'oob') entry = [q[0], q[1]];
    }
    for (let k = 40; k >= 0 && !entry; k--) {
      const fp = flightPoint((k / 40) * p, carry, sideYd, apex);
      const cand = [from[0] + sin * fp.along + cos * fp.side, from[1] + cos * fp.along - sin * fp.side];
      if (surfaceAt(hole, cand[0], cand[1]) !== 'oob') entry = cand;
    }
    oob = { at: [...rest], entry: entry || [...from] };
  }

  // AND `water.before` IS RE-READ FROM THE FINAL `rest`, not from where the drop rule left it. The
  // two blocks above (the off-the-map clamp and the no-ball-rests-inside-a-tree push) both still
  // move `rest` after the drop has been chosen, and a prompt offering a spot the ball is not
  // actually going to be put on would be a prompt that lies. One line, and it cannot drift.
  if (water) { water.before = [...rest]; water.beforeOn = restOn; }

  return {
    carry, apex, sideYd, aimRad, blocked, wind, penalty, water, oob,
    landing, landedOn, rollYd, rest, restOn, ...(onPath ? { onPath: true } : {}),
    holed: rolled.holed,
    runPath: [landing, ...runPath.filter((q, i) => (i & 3) === 3), ...(runPath.length ? [runPath[runPath.length - 1]] : [])],
    travelledYd: distYd(from, rest),
    flightMs: flightMs(carry) * (blocked ? p : 1),
    // The ground phase is a real, watchable part of the shot, not a jump to the rest position.
    // Timed off the distance the ball ACTUALLY covered, not the nominal `rollYd`: on a sloped
    // green the run-out is integrated and a downhill one genuinely runs further, and `ui.js`
    // animates from `landing` to `rest`, so timing the nominal would race the ball across the
    // extra yards. On flat ground the two are the same number.
    rollMs: rollMs(distYd(landing, rest), landedOn),
    lieKind,
  };
}

// --- putting -------------------------------------------------------------------------------------

export const FT_PER_YD = 3;

/** THE PUTTER'S RANGE. A full-power putt goes this far, from anywhere, always.
 *
 *  It is the club's own stat, exactly like every other club's `carry` in clubs.js. That is the
 *  whole point, and it was briefly not true.
 *
 *  WHAT WENT WRONG, AND WHY THE FIX WAS WORSE THAN THE BUG. The first playtest found putting
 *  unplayable: against the old 825 ms power ring, the tap window for +/- 1.5 ft was a constant
 *  +/- 19 ms - about ONE FRAME at 60fps - at every length, because required power was linear in
 *  distance over a fixed 60 ft. A 2.2 ft putt needed 3.7 % power, reached 28 ms after tap 1. On
 *  Matt's phone: 2.2 ft -> 12.6 ft, and a 7.9 ft putt struck clean off the green.
 *
 *  The fix then was to SCALE the range to the putt in hand (distance x 1.4, floored at 6 ft), so
 *  every putt used the whole meter. It worked, and it was the wrong thing. Matt, playing it:
 *  "regardless of how far the putt is, it changes the max distance i can hit the putter so that
 *  100% is equal to the hole. If i'm 30 feet away, a 100% power putt will go exactly 30 feet. If
 *  i'm 2 feet away, a 100% power putt will go 2 feet." A meter whose scale moves under you means
 *  nothing: no feel transfers from one putt to the next, because 60 % power is a different putt
 *  every time. That is a rubber band, not a skill.
 *
 *  IT IS FIXED AGAIN NOW, AND THE ORIGINAL PROBLEM IS GONE ON ITS OWN. The two-meter ring that
 *  made short putts a one-frame stop is gone; power is set on the three-click BACKSWING, which is
 *  1650 ms per power unit against the old ring's 750 ms. Measured, by sweeping real putts through
 *  `simulatePutt` and counting the powers that drop:
 *
 *      fixed 60 ft   1 ft: 9.5 frames   4 ft: 9.3   10 ft: 9.3   25 ft: 9.5   40 ft: 9.3
 *      scaled (old)  1 ft: 95.8         4 ft: 46.5  10 ft: 33.3  25 ft: 16.2  40 ft: 10.1
 *
 *  The window is now CONSTANT at every distance - which is exactly what a fixed scale should give
 *  you, and it is what makes the meter learnable. It is also BETTER than the scaled version at the
 *  long end, where putts are actually hard; the scaled version only looked generous because it was
 *  spending the entire meter on a tap-in.
 *
 *  A putt longer than this cannot be holed in one, and the aim ladder shows that honestly by
 *  putting its 100 % dot short of the cup. Lagging it close is the right play, as in real golf.
 *  (The usable maximum is a yard or so under the nominal: the ball has to still be moving when it
 *  reaches the cup to be captured.)
 */
export const MAX_PUTT_FT = 60;

/** How far a FULL-POWER putt goes. A constant - see MAX_PUTT_FT above for why it must be.
 *
 *  Kept as a function because the aim ladder, the shot resolver and the tests all ask the same
 *  question, and a single place to answer it is what stops the ladder and the physics disagreeing
 *  about where full power lands. */
export function puttRangeFt(club) { return (club && club.maxFeet) || MAX_PUTT_FT; }

/** THE PUTTER'S POWER CURVE IS NOT LINEAR, and that is the whole reason short putts are makeable.
 *
 *  Matt, 2026-09-05: *"Short putts are impossible to make. It goes over the hole."* Measured, and
 *  he is exactly right - it was never about the line:
 *
 *      a 2 ft putt drops for any power between 2.0 % and 11.4 %
 *      at 1585 ms per power unit that window is 32 ms to 181 ms after the first tap
 *
 *  So the entire makeable window for a tap-in sat in the first fifth of a second of the backswing,
 *  before the needle has visibly moved. Late by a fraction and the ball runs past the hole - which
 *  is precisely what he described. The window was a perfectly respectable 8.9 frames wide; it was
 *  in the wrong PLACE.
 *
 *  A LINEAR scale cannot fix that. Distance is proportional to power, so a 2 ft putt on a 60 ft
 *  range needs 3.3 % of the meter no matter how the meter is timed, and the first 3 % of anything
 *  is unhittable. Making the range follow the putt in hand does fix it and is what an earlier build
 *  did - and it was reverted on purpose, because a scale that moves under the player is a rubber
 *  band: 60 % power meant a different putt every time and nothing learned on one transferred to the
 *  next.
 *
 *  So the scale stays FIXED and gets a curve. `distance = range * power^PUTT_GAMMA` spends more of
 *  the meter on the short end while 100 % is still 60 ft on every green in the game:
 *
 *      putt     linear power / when      curved power / when
 *       2 ft      3.3 %  /  53 ms         11.9 %  /  189 ms
 *       3 ft      5.0 %  /  79 ms         15.4 %  /  244 ms
 *      10 ft     16.7 %  / 264 ms         32.7 %  /  518 ms
 *      30 ft     50.0 %  / 793 ms         64.8 %  / 1027 ms
 *      60 ft    100.0 %  /1585 ms        100.0 %  / 1585 ms
 *
 *  The tap for a tap-in moves from 53 ms to 189 ms after the first tap, and its make window widens
 *  from 149 ms to about 400. Long putts barely move, because that end of the curve is nearly
 *  straight - which is what makes this a fix rather than a trade.
 *
 *  THE AIM LADDER USES THE SAME CURVE (`render.js` draws its dots at `f ** PUTT_GAMMA`), because
 *  the dots are what a player gauges power against. Dots at even distances over a curved meter
 *  would lie about where 50 % goes, and a putting read that lies is worse than none.
 *
 *  **1.6 -> 2.0 on 2026-09-06, AND REVERTED THE SAME DAY.** The number is not free: the arc's
 *  25/50/75/100 ticks sit at `f ** (1/gamma)` of the sweep, so raising it pushes every tick further
 *  round and crowds all four into the top half of the dial. Matt, with a photo of it: *"You also
 *  fucked up the power/aim meter while putting BIG TIME. REVERT."* At 1.6 the ticks sit at
 *  43/65/85/100 % of the sweep; at 2.0 they sit at 50/71/87/100 and the 25 is past halfway round a
 *  dial that starts at zero.
 *
 *  The problem that prompted it is real and is STILL OPEN. Measured through the real resolver
 *  (holing, not the distance estimate in the table above):
 *
 *      2 ft putt   holes for 8.4-25.9 % of power   =  132-411 ms after the first tap
 *
 *  A second tap inside ~300 ms is a DOUBLE TAP - iOS reads it as select-a-word, which is the copy
 *  bar Matt reported - so a tap-in's window is not merely narrow, it is somewhere the OS steals the
 *  gesture. Two levers have now been tried and rejected: this curve (it moves the arc's labels) and
 *  a slower putter backswing (`clubs.js`, tempo is one speed for the whole bag, twice now). Whatever
 *  fixes it must leave BOTH the dial and the tempo alone. */
export const PUTT_GAMMA = 1.6;
export function puttDistanceFt(power, rangeFt) {
  return (rangeFt || MAX_PUTT_FT) * Math.pow(Math.max(0, Math.min(1, power)), PUTT_GAMMA);
}

/** The inverse: what power the meter needs for a putt of `ft`. Nothing in the GAME calls this - the
 *  player sets the power by stopping the needle - but every test and probe that has to play a putt
 *  does, and each one that computed `ft / rangeFt` by hand was silently a different putt from the
 *  one the meter would give. */
export function puttPowerFor(ft, rangeFt) {
  const full = rangeFt || MAX_PUTT_FT;
  return Math.min(1, Math.pow(Math.max(0, ft) / full, 1 / PUTT_GAMMA));
}

/** Constant rolling deceleration, in yards per second squared.
 *
 *  DERIVED FROM THE ONE MEASURED PUTT, not guessed: the reference's 17 ft putt decelerated to rest
 *  in about 2.5 s [MEASURED]. For constant deceleration, d = v0 t / 2 and a = 2d / t^2, so
 *  2 * (17/3) / 2.5^2 = 1.81 yd/s^2. Everything else about putting falls out of that: a 60 ft putt
 *  runs about 4.7 s, which is long, because 60 ft is a long way. */
export const PUTT_DECEL = 1.81;

/** Lateral acceleration per unit of green gradient, yd/s^2.
 *
 *  **0.12 -> 0.45 on 2026-09-07, and the reason is the size of the hole.** At 0.12 a 20 ft putt
 *  across a half-strength slope broke 3.3 in - and THE CUP CAPTURES WITHIN 10.8 in of its centre.
 *  A break smaller than the capture radius cannot change an outcome, so the slope was decoration:
 *  measured over all eighteen Pine Valley greens, a putt aimed dead straight at the cup from 20 ft
 *  dropped **93 %** of the time, on greens whose arrows are drawn for the player to read. Matt,
 *  told that number: *"make the break NOT decoration."*
 *
 *      K       half slope @ 20 ft   full slope @ 20 ft   straight-aim makes
 *      0.12          3.3 in               6.8 in               93 %
 *      0.30          8.9 in              20.4 in               61 %
 *      0.45         15.1 in              31.6 in               43 %
 *      0.60         20.4 in              44.4 in               30 %
 *
 *  0.45 is the first value where a half-slope putt breaks further than the cup can reach for it
 *  (15.1 in against 10.8), which is the whole property being bought: on a sloped green you now
 *  have to aim outside the hole. It is not a difficulty knob picked by feel - one notch lower and
 *  the arrows still mean nothing on the flatter greens.
 *
 *  Because the break is integrated the whole way down rather than applied as a formula at the end,
 *  a putt that dies at the hole bends MORE than one struck firm. That is correct golf and it costs
 *  nothing to get right. */
/** 0.45 -> 0.90 ON 2026-09-08. Matt, after playing Pine Valley: *"I don't think any of the slopes
 *  on the green are real. The ball seems to always go straight."*
 *
 *  He is right, and the number that proves it is not the bend, it is the MAKE RATE. Struck
 *  perfectly and aimed DEAD STRAIGHT at the cup from 15-30 ft - no break read at all - on Pine
 *  Valley's own greens:
 *
 *      hole            1     2     3     4     6     7     8    12    16    17
 *      BREAK_K 0.45   70 %  67 %  67 %  88 %  100 % 17 %  28 %  94 %   5 %   0 %
 *      BREAK_K 0.90   31 %  28 %  30 %  47 %  100 %  2 %  16 %  44 %   0 %   0 %
 *
 *  On the opening holes - the ones a player meets first, and the ones Matt played through - aiming
 *  straight at the hole was the right play two times in three. That is a green whose arrows are
 *  decoration, which is exactly the complaint, and it is the same complaint that took this constant
 *  from 0.12 to 0.45 on 2026-09-07: that pass fixed the HARD greens and left the easy ones.
 *
 *  Hole 6 stays at 100 % at every value, and that is correct - it is the one deliberately FLAT
 *  green on the property (golf/CLAUDE.md, "The front nine"). A course needs one hole that asks
 *  nothing of the read.
 *
 *  WHAT IT IS WORTH TO READ THE BREAK, measured over 40 rounds with a player who reads it perfectly
 *  against the same player aiming straight: **0.6 strokes at 0.45, 2.4 strokes at 0.90.** Before
 *  this the slope grids were worth about half a stroke a round.
 *
 *  A SHORT PUTT IS UNCHANGED, because break grows with the square of the distance: at 3 ft it is
 *  under an inch either way, and every number in section 17 holds. */
export const BREAK_K = 0.90;

/** HOW MUCH A ROLLING BALL IS SLOWED BY WHAT IT IS ROLLING ON, as a multiple of `PUTT_DECEL`
 *  (which is the green, and so is 1.00 by definition).
 *
 *  This exists because the putter can be taken from the fairway and the collar (Matt, 2026-09-04:
 *  "long putts from off the green (from the fairway or fringe) should be possible"), and a ball
 *  putted across a fairway that ran exactly as far as one putted across the green would make the
 *  green mean nothing.
 *
 *  DECIDED, NOT MEASURED, and said so plainly: the reference is never once seen putting from off
 *  the green, so there is no footage to measure. The ordering is the part that matters and it is
 *  the ordering of real golf - collar a little slower than the putting surface, mown fairway
 *  slower again. Anything the putter cannot legally be taken from gets a large number rather than
 *  no entry, so a ball that RUNS onto rough at the end of a putt still stops in it.
 *
 *  The full-power distance is normalised against the lie the ball STARTS on (see `simulatePutt`),
 *  so the power meter still means "60 ft at 100 %" wherever it is swung - what changes is what
 *  happens to the ball once it is rolling, including speeding up as it runs onto the green. */
export const PUTT_DRAG = {
  green: 1.00,
  fringe: 1.55,
  tee: 1.90,
  fairway: 1.90,
  lightRough: 3.40,
  heavyRough: 5.00,
  longRough: 5.80,   // the grass types (2026-12-03): long grass grabs a rolling ball...
  fescue: 6.50,
  pineStraw: 2.60,   // ...firm needles let it run
  wasteArea: 4.20,
  fairwayBunker: 6.00,
  greensideBunker: 6.00,
  trees: 3.40,
  water: 8.00,
  // Swamp (2026-09-22): the highest drag of anything a ball can legally come to rest on. A ball
  // that RUNS onto a swamp at the end of a putt stops in it almost at once, which is the whole
  // read - the edge of a swamp is a wall, not a slow patch.
  swamp: 7.00,
  // Tall grass (2026-09-23): between heavy rough (5.00) and a swamp - a putt that runs into it dies.
  tallGrass: 6.50,
  oob: 3.40,   // never rested on (stroke and distance); the light rough's drag for a putt crossing it
};
export function puttDrag(kind) { return PUTT_DRAG[kind] || PUTT_DRAG.fairway; }

/** The average drag over the ground a putt is ABOUT to cross, sampled along the aim line.
 *
 *  This is what makes "full power covers `rangeFt`" hold on a MIXED path. Normalising against the
 *  lie the ball sits on alone is wrong in both directions and measurably so: a putt struck from the
 *  collar was given enough pace for 60 ft of collar, then reached the green after 6 yds and ran
 *  85 ft; a putt from the fairway to a green mostly on the fairway came up short. Weighting the
 *  whole path fixes both, and it is what a player is doing by eye anyway - looking at what the ball
 *  has to travel over, not at what it is sitting on. */
export function avgPuttDrag(hole, from, aimRad, distanceYd) {
  if (!(distanceYd > 0)) return puttDrag(surfaceAt(hole, from[0], from[1]));
  const N = 24;
  const sin = Math.sin(aimRad);
  const cos = Math.cos(aimRad);
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const d = ((i + 0.5) / N) * distanceYd;
    sum += puttDrag(surfaceAt(hole, from[0] + sin * d, from[1] + cos * d));
  }
  return sum / N;
}


/** The cup. A real hole is 4.25 in across; the capture radius here is a little wider and speed
 *  limited, so a ball that rattles the rim at pace lips out instead of vanishing.
 *
 *  ANYTHING CAN BE HOLED (Matt, 2026-09-04): "a 1 ft putt, a 30 ft putt, a 200 yard 3 wood shot.
 *  Anything. as long as it goes over the hole at a reasonable speed (you can go over it if the
 *  ball is moving too fast)." That is the rule, and until this landed the game did not implement
 *  it: only simulatePutt ever looked at the cup, so a wedge or a wood could pass straight over the
 *  hole and roll on regardless. `cupCheck` below is now the ONE rule, used by both paths. */
export const CUP_RADIUS_YD = 0.12;
export const CUP_CAPTURE_YD = 0.30;

/** The cup as DRAWN, yards across its radius (render.js paints it at this, never under 4 px).
 *  0.6 (v1698) read as "massive" on the green (Matt, 2026-12-03: "now when i'm putting, it looks
 *  massive": 7 px against the 3 px ball); 0.36 is 4.2 px there, a little over the 3.5 px it catches. */
export const CUP_DRAW_YD = 0.36;
/** Half the ball as drawn at the putting view: render.js paints it 6 px square, and the green view
 *  is `VIEW_W_GREEN_YDS` 34 yd across a ~400 px phone, 11.8 px a yard: 3 px = 0.25 yd. */
export const BALL_DRAW_HALF_YD = 0.25;
/** INSIDE THE FIRST RED DOT, A BALL THAT TOUCHES THE HOLE AS DRAWN DROPS (2026-12-04, Matt: "Putting
 *  is messed up. We had made it so very short putts couldn't be missed. But that seems to have been
 *  disabled"). His rule (2026-09-07) is "ANY putt within that distance that goes over the hole
 *  counts", and the catch was still the 0.30 yd ring while the hole is DRAWN at 0.36 and the ball 3 px
 *  either side of its centre: his 3.2 ft putt on Fresh Pond 7 (Dec 3) passed 0.38 yd from the cup,
 *  the ball across the hole's edge on screen, and stayed out. Only inside `puttGimmeFt()`; every
 *  longer putt and every full shot keeps CUP_CAPTURE_YD. */
// ...BUT THE BALL'S CENTRE MUST CROSS THE DRAWN HOLE (2026-12-04, later, Matt: "the ball is dropping in the
// hole too easily. I'll have an ok putt where the circle of the ball and the circle of the hole *barely*
// touch, and it goes in"). Was the drawn cup + half the drawn ball (0.61): a ball whose edge grazed the
// hole dropped. Now at least half the ball is over the hole, as a real ball falls; a graze lips out.
export const GIMME_CATCH_YD = CUP_DRAW_YD;
/** A BALL THAT DIES ON THE DRAWN HOLE DROPS, FROM ANY LENGTH (2026-12-04, the screen test-play agent:
 *  22 ft putts on Bay Club 4, Pine Valley 3, and Fresh Pond 7 STOPPED on the drawn hole, "1.0 ft", and
 *  needed another putt; Matt's rule, 2026-09: "a ball that DIES over the cup drops"). Past the gimme a
 *  rolling ball whose drawn self touches the drawn hole drops when it is slow enough to stop within that
 *  width (`DIE_SPEED`); faster than that it still needs the 0.30 ring (CUP_MAX_SPEED). Widening the
 *  whole catch past 15 ft was measured (20 ft putts 23 -> 47 % on Pine Valley) and is Matt's call. */
export const HOLE_CATCH_YD = GIMME_CATCH_YD;

/** A LIP-OUT (2026-12-04, Matt: "sure" to a cue): the ball's centre crossed the hole AS DRAWN
 *  (`CUP_DRAW_YD`) and it did not drop - too fast, or past the gimme at the 0.30 yd catch. `path` is
 *  a putt's `path` or a run-out's `runPath`; ui.js shows "Lipped out" when this is true and the ball
 *  is not holed. */
export function lippedOut(path, pin) {
  if (!Array.isArray(path) || path.length < 2 || !pin) return false;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]; const [bx, by] = path[i];
    const ex = bx - ax; const ey = by - ay; const L = ex * ex + ey * ey;
    const u = L ? Math.max(0, Math.min(1, ((pin[0] - ax) * ex + (pin[1] - ay) * ey) / L)) : 0;
    if (Math.hypot(ax + ex * u - pin[0], ay + ey * u - pin[1]) <= CUP_DRAW_YD) return true;
  }
  return false;
}

/** HOW FAR PAST THE HOLE A BALL MAY STILL BE RUNNING AND STILL DROP, in feet.
 *
 *  **4.0 ft -> 8.0 ft on 2026-09-08.** Matt, from a playtest, with the screen in front of him:
 *  a 45.2 ft putt on Pine Valley 3 *"went over the hole and ended up here, 6.8 ft away. It should
 *  have gone in."*
 *
 *  Reproduced exactly: that putt is 94 % of the meter, the ball crossed the cup and finished
 *  6.8 ft past, and the 4.0 ft tolerance rejected it. The make window on that putt ran 85-91 % -
 *  **seven clicks of ninety-nine** - and the click immediately above it was a miss with nothing
 *  to show for a stroke that was on line and barely firm.
 *
 *  4.0 ft is the realistic number (a real cup stops holding a ball somewhere around there), and
 *  that is exactly why it was wrong here: the player is not rolling a ball, they are stopping a
 *  meter with a thumb. Measured make rate over the whole meter, aimed straight at the pin on
 *  Pine Valley 3, before -> after:
 *
 *    20 ft   9 % -> 14 %      30 ft   8 % -> 13 %      45 ft   7 % -> 11 %
 *
 *  Matt chose 8 ft from a table of 4/7/8/12 (12 ft made pace stop mattering at all on a long putt;
 *  he did not want that). **THE SPEED IS DERIVED FROM IT, NEVER TYPED** - `v^2 = 2 a d` against
 *  the putting deceleration, so the pair can never drift apart and the comment can never go stale.
 *
 *  THE OTHER TWO WAYS TO MISS ARE UNTOUCHED: a putt left short still never reaches the cup, and
 *  the line still has to be right. This only widens the over-hit side. Inside the first red dot
 *  there is no speed limit at all (`puttGimmeFt` below), and that rule is unchanged. */
export const CUP_PAST_FT = 8;
export const CUP_MAX_SPEED = Math.sqrt(2 * PUTT_DECEL * (CUP_PAST_FT / FT_PER_YD));

/** INSIDE THE FIRST RED DOT, A PUTT OVER THE HOLE IS IN, AT ANY PACE (Matt, 2026-09-07).
 *
 *  *"make it so putts within the 25% first red dot distance cannot go over the hole. ANY putt
 *  within that distance that goes over the hole counts."*
 *
 *  THE DISTANCE IS THE LADDER'S OWN FIRST DOT, DERIVED AND NOT TYPED. `render.js` draws the putt
 *  ladder at `[0.25, 0.5, 0.75, 1.0]` of `puttRangeFt()`, so dot 1 is a quarter of the putter's
 *  range - 15 ft against the fixed 60. Writing `15` here would be a second copy of a number the
 *  painter owns, and the two would drift the first time the range moved.
 *
 *  WHAT IT ACTUALLY CHANGES, measured: the speed gate rejects a putt that would run more than
 *  `CUP_PAST_FT` PAST the cup (`CUP_MAX_SPEED^2 / 2 PUTT_DECEL`, 8.0 ft since 2026-09-08). From
 *  2 ft that was any strike over 23.7 % of the meter against a target of 11.9 % - double the
 *  intended power, which is an ordinary over-hit - and the ball ran over the top and stayed out.
 *  Inside the first dot it drops instead, at any pace.
 *
 *  IT DOES NOT MAKE A SHORT PUTT FREE, and that is worth being straight about: a putt left SHORT
 *  never reaches the cup, so it still misses, and the LINE still has to be right. What it does is
 *  make "hit it firmly" the correct and learnable play on a short putt, which is real golf's own
 *  never-up-never-in - and before this, hitting it firmly was punished. */
export function puttGimmeFt() { return puttRangeFt() * 0.25; }

/** Does a ball passing this point, at this speed, drop? Close enough AND slow enough.
 *
 *  `maxSpeed` is the pace it may be doing and still drop; `simulatePutt` passes `Infinity` for a
 *  putt struck from inside `puttGimmeFt()`. Every other caller gets `CUP_MAX_SPEED`, so a wood
 *  running over the hole at pace still stays out - that rule is Matt's too and is unchanged. */
export function cupCheck(hole, x, y, speed, maxSpeed = CUP_MAX_SPEED, catchYd = CUP_CAPTURE_YD, die = true) {
  const d = Math.hypot(x - hole.pin[0], y - hole.pin[1]);
  return (d <= catchYd && speed <= maxSpeed) || (die && d <= HOLE_CATCH_YD && speed <= DIE_SPEED);
}
/** The pace at which a ball stops within the drawn hole's width: it dies there (see HOLE_CATCH_YD). */
export const DIE_SPEED = Math.sqrt(2 * PUTT_DECEL * HOLE_CATCH_YD);

/** REAL GROUND (2026-12-02, Matt: "Check the bounce/rollout as well. It should be realistic").
 *
 *  Rolling friction as a fraction of gravity. A green at about 9 on the Stimpmeter is 0.06 (the
 *  meter releases the ball at about 6 ft/s: mu = v^2 / (2 g d) = 0.06 for a 9 ft roll); every other
 *  surface is that times its `PUTT_DRAG`, so fairway 0.11, light rough 0.20, heavy rough 0.30, sand
 *  0.36. A slope pushes a ROLLING ball by 5/7 of its grade (`ROLL_SLOPE_SHARE`: a rolling sphere
 *  spends the rest spinning up; the Stimpmeter's friction already includes it) against that: a 4 %
 *  downhill fairway takes away 0.04 x 5/7 / 0.11 = a quarter of the friction, so the ball runs
 *  about a third as far again (2026-12-03: v1695 had the full grade, 1.54x). */
export const ROLL_MU_GREEN = 0.06;
export const ROLL_SLOPE_SHARE = 5 / 7;

/** REAL GREENS (2026-12-03, Matt: "Yes, make the greens realistic too"). On a hole with its real
 *  ground (`hole.terrain`, Bay Club) a green breaks by its true grade against the same rolling
 *  friction the run-out uses (`ROLL_MU_GREEN`, Stimp ~9): the pull per unit of slope cell is
 *  ROLL_SLOPE_SHARE x PUTT_DECEL / (GRADE_TO_SLOPE x ROLL_MU_GREEN), so a 2 % green pulls with a
 *  quarter of the putt's own friction (real) instead of an eighth (the designed courses' BREAK_K).
 *  Every other hole keeps BREAK_K. */
export const BREAK_K_REAL = ROLL_SLOPE_SHARE * PUTT_DECEL / (GRADE_TO_SLOPE * ROLL_MU_GREEN);
export function breakK(hole) { return hole && hole.terrain ? BREAK_K_REAL : BREAK_K; }
/** A ball at rest stays put unless the bank is steeper than this many times its rolling friction
 *  (a ball sits down in grass): fairway 17 %, fringe 14 %, light rough 31 %, sand never. */
export const ROLL_REST_MU_MUL = 1.5;
/** How bouncy the landing is, for the sideways kick off a side slope (a ball into turf keeps
 *  roughly 0.4 of its speed into the ground). */
export const BOUNCE_E = 0.4;

/** THE BOUNCE READS THE GROUND IT LANDS ON (real ground only). A ball comes down at an angle
 *  (`atan(4 apex / carry)`: about 22 deg for a driver, 58 for a lob wedge); landing on a slope
 *  that falls away it meets the ground at a shallower angle and keeps more of its speed, into an
 *  upslope steeper and it checks up. Run-out scales with the square of the speed it keeps along the
 *  ground: (cos(angle - slope) / cos(angle))^2. A side slope kicks it toward the low side, more
 *  for a steep wedge than a skimming drive. Returns `{mul, kick}` (kick in radians, + = right). */
export function landingBounce(hole, at, dirRad, apex, carry, landedOn) {
  const none = { mul: 1, kick: 0 };
  if (!hole.terrain || landedOn === 'green') return none;   // greens keep the putt's model
  const gr = terrainGrade(hole, at[0], at[1]);
  const dx = Math.sin(dirRad); const dy = Math.cos(dirRad);
  const down = -(gr[0] * dx + gr[1] * dy);                 // grade falling away along the roll
  const right = -(gr[0] * dy - gr[1] * dx);                // grade falling to the right
  const th = Math.min(70, Math.max(12, Math.atan2(4 * apex, Math.max(1, carry)) / DEG)) * DEG;
  const eff = Math.max(5 * DEG, th - Math.atan(down));
  const mul = Math.min(2, Math.max(0.35, (Math.cos(eff) / Math.cos(th)) ** 2));
  const kick = Math.atan((1 + BOUNCE_E) * Math.tan(th) * right);
  return { mul, kick };
}

/** Roll a ball from `start` along `dirRad` for `rollYd`, watching the cup the whole way.
 *  Returns { rest, holed }. Deceleration is the same constant a putt uses, so a ball trickling
 *  the last few feet of its roll behaves exactly like a putt of that length - which is what makes
 *  "a 3 wood can go in" true without a second physics model. */
/** `trace` (tests only): an array the run-out's points are pushed into, for checking the real,
 *  curving path rather than a straight line between landing and rest. */
export function rollWatchingCup(hole, start, dirRad, rollYd, trace = null) {
  if (!(rollYd > 0)) {
    return { rest: [...start], holed: cupCheck(hole, start[0], start[1], 0) };
  }
  const v0 = Math.sqrt(2 * PUTT_DECEL * rollYd);
  const sin = Math.sin(dirRad);
  const cos = Math.cos(dirRad);
  const STEP = 0.05;                                  // yards; well under the cup's own radius
  const steps = Math.ceil(rollYd / STEP);

  // ============================================================================================
  // THE RUN-OUT IS ON THE GROUND, SO IT MEETS WHAT IS ON THE GROUND (2026-09-07, Red Mesa).
  //
  // This used to be a bare straight line that consulted nothing but the cup, and three things
  // fell out of that - all three measured on Red Mesa, a course whose whole identity is that a
  // boulder "blocks at any height, from any club":
  //
  //   1. 1.4 % of tee shots ROLLED STRAIGHT THROUGH A TRUNK. A 3 wood on hole 12 ran 31 yds and
  //      passed through a boulder after 7 of them.
  //   2. A drive on hole 13 pitching short of the gorge ran 33 yds ACROSS THE WATER and finished
  //      dry in the bunker beyond, with no penalty.
  //   3. THE GREEN'S SLOPE DID NOTHING TO IT. Red Mesa says out loud that four of its greens
  //      "crown in the middle, so a ball that lands anywhere but the plateau runs off it into
  //      one". Not one of them did anything at all: a ball pitching five yards from the pin and
  //      running four ran dead straight on all eight of that course's crown and steep greens. The
  //      slope decided how a PUTT behaved and had no effect whatever on the shot that arrived.
  //
  // The walk is stepped by DISTANCE and carries v SQUARED, which is what keeps it cheap enough to
  // run inside a tap handler: `d(v^2)/dd = -2a` is exact for constant deceleration, so on flat
  // ground the ball stops at exactly `rollYd` and every roll distance Matt calibrated off the
  // reference is reproduced to the yard (driver 38.7 nominal, 38.7 actual). The slope adds its own
  // ALONG component to that same expression - a downhill run-out really does run further, which is
  // the half of a crown that repels a ball - and turns the direction by its ACROSS one, using
  // `BREAK_K`, the putt's own constant, so a ball trickling the last few feet of a run-out bends
  // by exactly as much as a putt of that length would. That is the same argument this function was
  // written on: one physics model, so "a 3 wood can be holed" needs no second one.
  //
  // Off the green the gradient is zero (unless the hole has `terrain`) and this is the straight line
  // it always was. Measured cost:
  // 3.6 -> 5.7 ms per shot, well inside a frame.
  // ============================================================================================
  const near = [];
  // ON REAL GROUND A RUN-OUT GOES PAST ITS NOMINAL LENGTH (2026-12-03): downhill it runs up to about
  // 1.3x and a ball on a steep bank trickles on, so the trees it may meet are looked for well past
  // `rollYd` there; with only `rollYd` a Bay Club drive rolled through an oak it never checked.
  const reach = hole.terrain ? rollYd * 3 + 25 : rollYd;
  for (const t of treesOf(hole)) {
    const ty = hole.treeTypes[t.type];
    if (!ty) continue;
    const r = ty.trunk * (t.s || 1);
    if (Math.hypot(t.x - start[0], t.y - start[1]) <= reach + r + 1) near.push({ t, r });
  }
  const gb = greenBox(hole);
  let x = start[0];
  let y = start[1];
  let dx = sin;
  let dy = cos;
  let v2 = v0 * v0;
  let travelled = 0;
  // REAL GROUND RUNS LIKE REAL GROUND (2026-12-02, Matt: "Check the bounce/rollout as well. It should
  // be realistic"). On a hole with `terrain`, off the green: the ball slows by the surface it is ON
  // (fairway into rough slows it), the slope pushes it by the REAL grade against that surface's
  // rolling friction (grade / mu, as physics has it), and a ball that stops on a bank steeper than
  // the grass can hold trickles on down the fall line. On the green the putt's own model stays, so
  // the last feet of a run-out still break exactly like a putt.
  const real = !!hole.terrain;
  const dragLand = real ? (PUTT_DRAG[surfaceAt(hole, start[0], start[1])] || PUTT_DRAG.fairway) : 1;
  const G = real ? ROLL_SLOPE_SHARE * PUTT_DECEL / (ROLL_MU_GREEN * dragLand) : 0;   // gravity, in this walk's units
  let here = real ? surfaceAt(hole, start[0], start[1]) : null;
  // On a green the putt's model runs, at the green's own friction: a ball that LANDED on a slower
  // surface and ran onto the green speeds up there, and its slope scales with that friction.
  const kG = real ? PUTT_DRAG.green / dragLand : 1;
  let trickles = 0;
  for (let i = 1; i <= steps + 1200 + (real ? 2400 : 0); i++) {
    if (real && (i & 3) === 1 && i > 1) { here = surfaceAt(hole, x, y); if (here !== 'green' && here !== 'water' && pathAt(hole, x, y)) here = 'path'; }
    if (v2 <= 0) {
      // ...unless the bank is too steep for it to sit on.
      if (!real || here === 'green' || trickles > 400) break;
      const gr = terrainGrade(hole, x, y);
      const gm = Math.hypot(gr[0], gr[1]);
      if (!(gm > ROLL_REST_MU_MUL * ROLL_MU_GREEN * (PUTT_DRAG[here] || PUTT_DRAG.fairway))) break;
      dx = -gr[0] / gm; dy = -gr[1] / gm; v2 = 0.004; trickles++;
    }
    const speed = Math.sqrt(v2);
    if (cupCheck(hole, x, y, speed)) { if (trace) trace.push([...hole.pin]); return { rest: [...hole.pin], holed: true }; }   // into the cup, as drawn
    if (real && here !== 'green') {
      const gr = terrainGrade(hole, x, y);
      const along = -(gr[0] * dx + gr[1] * dy);             // downhill grade in the direction of travel
      v2 += 2 * G * along * STEP;
      const across = -(gr[0] * dy - gr[1] * dx);            // downhill grade to the right of travel
      const dTheta = (G * across * STEP) / Math.max(0.25, v2);
      const nx = dx + dy * dTheta; const ny = dy - dx * dTheta;
      const n = Math.hypot(nx, ny) || 1;
      dx = nx / n; dy = ny / n;
      v2 -= 2 * PUTT_DECEL * ((here === 'path' ? PATH_DRAG : PUTT_DRAG[here] || PUTT_DRAG.fairway) / dragLand) * STEP;
      if (v2 <= 0) continue;                                // the top of the loop decides: rest or trickle
    } else if (hole.terrain || (x >= gb.minX && x <= gb.maxX && y >= gb.minY && y <= gb.maxY)) {
    // Only inside the green's own bounding box can the ground be anything but flat - unless the
    // hole carries its REAL ground (`hole.terrain`, Bay Club 2026-12-02): then the fairway breaks too.
      const g = slopeAt(hole, x, y);
      if (g[0] || g[1]) {
        const along = g[0] * dx + g[1] * dy;
        v2 += 2 * breakK(hole) * kG * along * STEP;
        if (v2 <= 0) break;
        const perpX = dy;                              // right of the direction of travel
        const perpY = -dx;
        const across = g[0] * perpX + g[1] * perpY;
        const dTheta = (breakK(hole) * kG * across * STEP) / Math.max(0.25, v2);
        const nx = dx + perpX * dTheta;
        const ny = dy + perpY * dTheta;
        const n = Math.hypot(nx, ny) || 1;
        dx = nx / n; dy = ny / n;
      }
    }
    if (!(real && here !== 'green')) v2 -= 2 * PUTT_DECEL * kG * STEP;
    // A HEDGE STOPS A ROLLING BALL (2026-09-24): it rests just short of it.
    if (hole.hedges && crossesHedge(hole, x, y, x + dx * STEP * 6, y + dy * STEP * 6)) return { rest: [x, y], holed: false };
    x += dx * STEP;
    y += dy * STEP;
    travelled += STEP;
    if (trace) trace.push([x, y]);
    // A trunk stops it dead, short of the wood so the next shot does not start inside it. Checked
    // every fourth step: the narrowest trunk in either course is 0.6 yds across and STEP is 0.05.
    if ((i & 3) === 0) {
      for (const n of near) {
        if (Math.hypot(x - n.t.x, y - n.t.y) <= n.r) {
          const back = Math.max(0, travelled - (n.r + 0.6));
          // On real ground the run-out curves, so it backs off along its own last heading.
          if (real) return { rest: [x - dx * (n.r + 0.6), y - dy * (n.r + 0.6)], holed: false };
          return { rest: [start[0] + dx * back, start[1] + dy * back], holed: false };
        }
      }
      // And water stops it where it went in; `resolveShot`'s own drop rule takes it from there.
      // `surfaceAt` walks every surface of the hole, which is the expensive call in this loop, so
      // the water polygons are asked directly and a bounding box rejects almost every sample.
      // ...and it goes IN, not onto the shoreline (2026-12-05, Matt, Fresh Pond 1: "it immediately said it was
      // in the water... even though it wasn't"). It used to stop the instant it crossed the edge, so it was
      // drawn on the bank's line and looked dry. It rolls on WATER_IN_YD into the water first.
      if (isWater(hole, x, y)) {
        for (let k = 0; k * STEP < WATER_IN_YD; k++) {
          const nx = x + dx * STEP; const ny = y + dy * STEP;
          if (surfaceAt(hole, nx, ny) !== 'water') break;   // never on across it onto marsh or dry ground
          x = nx; y = ny;
          if (trace) trace.push([x, y]);
        }
        return { rest: [x, y], holed: false };
      }
    }
  }
  // WHERE IT STOPPED IS ASKED TOO (2026-12-04): the loop asks the cup before each step, so a ball whose
  // LAST step (or a stop on the green) ended on the drawn hole was never asked and lay on it, out.
  if (cupCheck(hole, x, y, 0)) { if (trace) trace.push([...hole.pin]); return { rest: [...hole.pin], holed: true }; }
  return { rest: [x, y], holed: false };
}

// ================================================================================================
// UNEVEN LIES AND UPHILL / DOWNHILL HOLES (2026-12-02, Matt: "Uneven lies and uphill downhill
// holes. We'll need some sort of on screen indicator as well"; numbers agreed with him on the
// mockup docs/mockups/golf/slopes.html, "Build it"). Only a hole with REAL ground (`hole.terrain`)
// has either; every designed course is untouched. Never on the tee box (tees are level) and never
// with a putter in hand (a putt already reads the slope through `slopeAt`).
//
//   sideways   ball ABOVE the feet curves LEFT, below them RIGHT: LIE_CURVE_DEG_PER_PCT per 1 % of
//              cross-slope, at most LIE_CURVE_MAX_DEG. The golfer is right-handed and stands on the
//              LEFT of the aim line, so ground rising to the RIGHT of the line puts the ball above
//              the feet.
//   along      an UPHILL lie loses LIE_UP_PER_PCT of distance per 1 % (at most LIE_UP_MAX), a
//              DOWNHILL lie gains LIE_DOWN_PER_PCT (at most LIE_DOWN_MAX).
//   elevation  every yard the landing spot sits below the ball adds ELEV_YD_PER_YD of carry, every
//              yard above takes it off (the common golf rule of thumb, not a flight model).
// ================================================================================================
export const LIE_CURVE_DEG_PER_PCT = 0.75;
export const LIE_CURVE_MAX_DEG = 6;
export const LIE_UP_PER_PCT = 0.015;
export const LIE_UP_MAX = 0.10;
export const LIE_DOWN_PER_PCT = 0.01;
export const LIE_DOWN_MAX = 0.06;
export const ELEV_YD_PER_YD = 1;
const LIE_PROBE_YD = 2;

/** The lie's effect on a full shot: { mul (distance), deg (curve, + = right), alongPct, acrossPct }.
 *  alongPct > 0 = uphill toward the aim; acrossPct > 0 = ground rising to the RIGHT of the aim
 *  (ball above the feet). Flat (mul 1, deg 0) wherever there is no real ground to read. */
export function lieTilt(hole, from, aimRad, club, lieKind) {
  const none = { mul: 1, deg: 0, alongPct: 0, acrossPct: 0 };
  if (!hole.terrain || isPutter(club)) return none;
  const kind = lieKind || surfaceAt(hole, from[0], from[1]);
  if (kind === 'tee') return none;
  const ux = Math.sin(aimRad); const uy = Math.cos(aimRad);   // along the aim
  const rx = uy; const ry = -ux;                               // to its right
  const r = LIE_PROBE_YD;
  const H = (dx, dy) => terrainHeight(hole, from[0] + dx, from[1] + dy);
  const fa = H(ux * r, uy * r); const ba = H(-ux * r, -uy * r);
  const rr = H(rx * r, ry * r); const ll = H(-rx * r, -ry * r);
  if (fa == null || ba == null || rr == null || ll == null) return none;
  const alongPct = ((fa - ba) / (2 * r)) * 100;
  const acrossPct = ((rr - ll) / (2 * r)) * 100;
  const mul = alongPct > 0
    ? 1 - Math.min(LIE_UP_MAX, alongPct * LIE_UP_PER_PCT)
    : 1 + Math.min(LIE_DOWN_MAX, -alongPct * LIE_DOWN_PER_PCT);
  const deg = -Math.max(-LIE_CURVE_MAX_DEG, Math.min(LIE_CURVE_MAX_DEG, acrossPct * LIE_CURVE_DEG_PER_PCT));
  return { mul, deg, alongPct, acrossPct };
}

/** A carry over flat ground, landed on the REAL ground instead: lower ground further away, higher
 *  ground sooner. Three fixed-point passes (the landing height depends on where it lands). */
export function elevatedCarry(hole, from, aimRad, carry, club) {
  if (!hole.terrain || isPutter(club)) return carry;
  const h0 = terrainHeight(hole, from[0], from[1]);
  if (h0 == null) return carry;
  const ux = Math.sin(aimRad); const uy = Math.cos(aimRad);
  let c = carry;
  for (let i = 0; i < 3; i++) {
    const h1 = terrainHeight(hole, from[0] + ux * c, from[1] + uy * c);
    if (h1 == null) break;
    c = Math.max(1, carry + (h0 - h1) * ELEV_YD_PER_YD);
  }
  return c;
}

/** What the HUD shows (2026-12-02): feet up (+) or down (-) to the pin, and what the lie does to
 *  a shot of `shotYd` with this club along this aim: `sideYd` (+ = right), `lenYd` (+ = long).
 *  Null on a hole without real ground. */
export function slopeRead(hole, from, aimRad, club, shotYd) {
  if (!hole.terrain) return null;
  const h0 = terrainHeight(hole, from[0], from[1]);
  // WHERE THE AIM LANDS, NOT THE PIN (2026-12-03, Matt: "those figures should change depending on where
  // I'm aiming. If ... the right side of the fairway is way higher than the left side, as I move my aim
  // from the left to the right, the elevation figure should increase accordingly"). The height of the
  // spot `shotYd` out along the aim (the caller passes the shot's length: the pin's distance or the
  // club's carry, whichever is shorter), against the ball's. It is that spot's height that changes
  // the carry (`elevatedCarry`), so the number and the shot now agree.
  const L = [from[0] + Math.sin(aimRad) * shotYd, from[1] + Math.cos(aimRad) * shotYd];
  const hp = terrainHeight(hole, L[0], L[1]);
  const feet = h0 == null || hp == null ? 0 : (hp - h0) * 3;
  const tilt = lieTilt(hole, from, aimRad, club);
  return { feet, sideYd: Math.tan(tilt.deg * DEG) * shotYd, lenYd: (tilt.mul - 1) * shotYd, tilt };
}

/**
 * Roll a putt. Returns { path, rest, holed, ms }.
 *
 * The path is sampled at a fixed timestep so the caller can just play it back - the break is not a
 * formula applied at the end, it is integrated the whole way down, which is why a putt that dies
 * near the hole bends more than one struck firm. That is the correct behaviour and it is free.
 */
export function simulatePutt({ hole, from, aimRad, power, rangeFt }) {
  // `rangeFt` is what a full-power putt covers. The caller passes puttRangeFt(distance to the pin);
  // it falls back to the old fixed ceiling only so a bare call still runs.
  const full = rangeFt || MAX_PUTT_FT;
  const distYdWanted = puttDistanceFt(power, full) / FT_PER_YD;
  let x = from[0];
  let y = from[1];
  // Full power covers `rangeFt` OVER THE GROUND THE BALL IS ABOUT TO CROSS - so the meter reads the
  // same whether the ball is on the green or 15 yds short of it, and the surface shows up in the
  // pace the stroke needs rather than in a power scale that silently changes under the player.
  const dec0 = PUTT_DECEL * avgPuttDrag(hole, [x, y], aimRad, distYdWanted);
  let v = Math.sqrt(Math.max(0, 2 * dec0 * distYdWanted));
  let vx = Math.sin(aimRad) * v;
  let vy = Math.cos(aimRad) * v;

  const DT = 1 / 120;
  const kB = breakK(hole);
  const path = [[x, y]];
  let holed = false;
  let t = 0;
  const MAX_T = 12;

  // INSIDE THE FIRST RED DOT THERE IS NO SPEED LIMIT ON THE CUP (Matt, 2026-09-07): "ANY putt
  // within that distance that goes over the hole counts." See `puttGimmeFt` above. It is measured
  // from where the putt is STRUCK, not from where the ball happens to be as it arrives - every
  // putt is inside the cup's own radius by then, so the arrival distance would exempt all of them.
  const gimme = distYd(from, hole.pin) * FT_PER_YD <= puttGimmeFt();
  const maxSpeed = gimme ? Infinity : CUP_MAX_SPEED;
  // ...and inside it the ball only has to TOUCH the hole as drawn (`GIMME_CATCH_YD`, 2026-12-04); past it
  // a ball dying on the drawn hole drops too (cupCheck's `die`).
  // THE HOLE IS ITS DRAWN SIZE AT EVERY LENGTH (2026-12-21, Matt: "I don't like the rigging of putts"): past the gimme it
  // caught only 0.30 yd of the 0.36 drawn. The pace limit past the gimme (CUP_PAST_FT) still applies.
  const catchYd = GIMME_CATCH_YD;

  // A ball already sitting over the cup is in. Checked BEFORE the speed break below, because a
  // putt with exactly enough pace to reach the hole and die there would otherwise stop on the lip
  // and be recorded as a miss - "as long as it goes over the hole at a reasonable speed" includes
  // stopping on it.
  if (cupCheck(hole, x, y, 0)) return { path, rest: [x, y], holed: true, ms: 0, restOn: 'green' };

  while (t < MAX_T) {
    v = Math.hypot(vx, vy);
    if (cupCheck(hole, x, y, v, maxSpeed, catchYd)) { holed = true; break; }
    if (v <= 0.02) break;
    const g = slopeAt(hole, x, y);
    // The gradient points DOWNHILL, so the ball is pulled along it. Both components apply: a putt
    // up a back-to-front green is slowed as well as bent, which is what makes an uphill putt need
    // more power without any separate rule for it.
    vx += g[0] * kB * DT;
    vy += g[1] * kB * DT;
    // Rolling friction, opposing the direction of travel - sampled at the ball's CURRENT position,
    // so a putt from the fairway drags until it reaches the green and then runs out on it.
    const dec = PUTT_DECEL * puttDrag(surfaceAt(hole, x, y)) * DT;
    if (v > dec) { vx -= (vx / v) * dec; vy -= (vy / v) * dec; } else { vx = 0; vy = 0; }

    // A hedge stops a putt dead, just short of it (2026-09-24).
    if (hole.hedges && crossesHedge(hole, x, y, x + vx * DT * 4, y + vy * DT * 4)) break;
    x += vx * DT;
    y += vy * DT;
    t += DT;
    path.push([x, y]);

    // The same test again at the END of the step, so a cup entered between two samples is not
    // missed. It goes through `cupCheck` rather than repeating its arithmetic: the two used to be
    // separate copies, and a rule added to one of them (the gimme above) would have applied on
    // half the frames.
    if (cupCheck(hole, x, y, Math.hypot(vx, vy), maxSpeed, catchYd)) { holed = true; break; }
  }
  // A ball caught at the hole's drawn edge runs on into the cup, so the picture ends in the hole.
  if (holed && Math.hypot(x - hole.pin[0], y - hole.pin[1]) > CUP_CAPTURE_YD) {
    x = hole.pin[0]; y = hole.pin[1]; path.push([x, y]);
  }
  const restOn = surfaceAt(hole, x, y);
  // A putt that runs out of bounds is red stakes too (2026-12-04): it stays there, no stroke, and
  // ui.js asks. `entry` = the last point on its path still in bounds.
  if (!holed && restOn === 'oob') {
    let entry = [...from];
    for (let i = path.length - 1; i >= 0; i--) { if (surfaceAt(hole, path[i][0], path[i][1]) !== 'oob') { entry = [path[i][0], path[i][1]]; break; } }
    return { path, rest: [x, y], holed, ms: t * 1000, restOn, oob: { at: [x, y], entry } };
  }
  return { path, rest: [x, y], holed, ms: t * 1000, restOn };
}

/** The five aim dots (§21.1). NOT decoration and NOT evenly spaced filler: dot N is where the ball
 *  LANDS at 25/50/75/100 % of this club's distance FROM THIS LIE, and dot 5 marks the over-swing
 *  risk band. Their spacing is the label - nothing on screen names them - and they re-scale the
 *  moment the club changes, which is what makes club choice legible on the ground.
 *
 *  They are a starting point, not a promise: a mishit moves the ball off them. That is exactly the
 *  right contract - an honest plan the player then has to execute. */
/** THE LADDER IS THE CLUB'S, AND IT NEVER MOVES (2026-09-06).
 *
 *  It used to be `club.carry * lieOf(lieKind).power`, so the whole ruler shrank to 82 % out of
 *  heavy rough. Matt: *"The power/aim line should never change. It should always be the same
 *  distance with the same spacing for the same club always... The game can't adjust and tell
 *  someone exactly how hard to swing. It's a game. you have to learn and get better at it."*
 *
 *  He is overruling the rationale this line shipped with - "the ladder re-scales for a bad lie, so
 *  it never lies about where a perfect strike lands" - and he is right that it was doing the
 *  player's thinking for them. A 7 iron's dots are a 7 iron's dots from anywhere; the lie's cost is
 *  shown honestly by the `Power: 82%` readout above the tile, and learning what that means from a
 *  given lie is the skill. Written down so the next session does not "fix" it back. */
export function aimDots(club, lieKind) {          // eslint-disable-line no-unused-vars
  if (!club || club.id === 'putter') return [];
  const reach = club.carry;
  return [0.25, 0.5, 0.75, 1.0, RISK_FRACTION].map((f) => ({ at: reach * f, risk: f > 1 }));
}
export const RISK_FRACTION = 1.10;

export { CLUBS };
