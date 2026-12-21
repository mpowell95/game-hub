// golf/js/swing.js - THE SWING: one needle, three taps. PURE and DOM-free (it is driven by a
// clock the caller owns), so golf/js/test.js can step it.
//
// ============================================================================================
// THIS IS A REWRITE (2026-09-04). The old build had TWO meters - a power ring, then a separate
// accuracy bar with its own independent ping-pong - and that is not what the reference does.
// Matt filmed the reference's meter and ours side by side; both clips were measured frame by
// frame at 60 fps (201 and 203 frames), tracking the needle's angle and the bar's marker in
// every single frame. What came back:
//
//   frames   0-33    the needle is parked DEAD CENTRE IN THE ACCURACY BAR, at 89-90 deg
//   frames  33-127   it climbs the arc at 2.22 deg/frame - the backswing
//   frame  127       A MARKER IS PLANTED AT 297 deg AND STAYS THERE for the rest of the clip,
//                    and the needle REVERSES
//   frames 130-188   it runs back down at 3.24 deg/frame - 1.46x faster - the downswing
//   frames 188-201   it STOPS at 96 deg and holds: a small miss, right of centre
//
// And the clincher: the accuracy bar's marker position is a LINEAR FUNCTION of the needle's
// angle, with the same slope (-0.0175 per degree) on the way up and on the way down. It is not
// a second meter. IT IS THE SAME NEEDLE, and the bar is a MAGNIFIED VIEW of the last ~12 % of
// arc either side of zero, so the final tap can be judged finely. That is why the bar has to sit
// in the ring's mouth: it is the same scale, unrolled.
//
// So the mechanic is the classic three-click swing:
//   tap 1  start the backswing
//   tap 2  set POWER - a marker is planted where you stopped it, and the needle reverses
//   tap 3  set ACCURACY - stop the needle as close to zero as you can on the way back down
//
// Everything below is on ONE scale, `pos`, in power units:
//   pos =  0      the accuracy point: the bar's centre, zero power, a perfect strike
//   pos =  1      100 % power
//   pos =  SWING_MAX   the top of the over-swing block
//   pos in +/- BAR_HALF   the magnified window the accuracy bar shows
// ============================================================================================

// ============================================================================================
// THE ARC'S SCALE WAS WRONG UNTIL 2026-09-05, AND EVERY NUMBER ON THIS PAGE MOVED WITH IT.
//
// The one-needle rewrite ASSUMED 100 % sat where the over-swing block starts (311 deg), because
// that felt obvious. It is not what the meter says. Matt pointed out the reference has tick marks
// at 25/50/75 and that "the 100 has the green line", and finding those ticks is what caught it -
// they are a LIGHT TINT rather than white, so an earlier scan thresholded at >225 missed them
// entirely.
//
// MEASURED by luminance across the band on the putt frame (the only one with clean green behind
// the meter rather than a sand bunker): three sharp peaks against flat noise, at
//
//      25 %  139.0 deg      50 %  191.6 deg      75 %  243.0 deg
//
// spaced 52.6 and 51.4 deg per 25 %. So the scale is 208 deg per 100 % with zero at 87 deg, and:
//
//      what                     was assumed          MEASURED
//      100 % power              311 deg              295 deg
//      the green stripe         91-93 % power        98.5-100.4 % - it IS the 100 % line
//      the over-swing block     100-112 %            107.6-120.6 %, with a plain buffer before it
//      SWING_MAX                1.12                 1.206
//      the accuracy window      +/- 0.12             +/- 0.137 (see BAR_HALF)
//
// The arc is about 7 % shorter in ANGLE than we drew it and every power in the four-clip shot
// ledger shifts UP about 7 %, which reads far more sensibly: the player aims AT the green line and
// lands 98 % and 102 % either side of it.
// ============================================================================================

/** The top of the arc. MEASURED: the block's far end is at 338 deg, which on the 87 deg + 2.08
 *  deg/% scale above is 120.6 % of full power. */
export const SWING_MAX = 1.206;

/** THE ARC'S GEOMETRY, in degrees, MEASURED (see the block above). It lives here rather than in the
 *  painter because it is not a drawing choice: it is the scale that converts the needle's measured
 *  speed in degrees per frame into this file's milliseconds per power unit, and having two copies
 *  is how the meter and the model drift apart.
 *
 *  ZERO IS 90 DEGREES - STRAIGHT DOWN - AND THAT IS NOT NEGOTIABLE. It was briefly 87, taken from
 *  the tick scan, and Matt spotted the result immediately: *"You moved it up and to the left and
 *  rotated it in an odd way."* He was right. The accuracy bar's corners are `ang(+/- BAR_HALF)`, so
 *  anything but 90 tilts the whole bar - measured at 3 degrees off level, which on a horizontal
 *  pixel-art bar reads as broken.
 *
 *  THE REFERENCE'S BAR PROVES IT: cropped at 1:1, the white line along the top of its red/orange/
 *  green stripes runs DEAD HORIZONTAL. That is a far more robust observable than a luminance scan
 *  around an annulus, because it needs no estimate of where the ring's centre is - and an estimated
 *  centre is exactly what was wrong. All three ticks came out about 3 degrees low against a 90-deg
 *  zero (139 / 191.6 / 243 where 142 / 194 / 246 was expected), which is a CONSTANT offset across
 *  all three: a rotated centre estimate, not a different scale.
 *
 *  So the correction is A0 alone. Every percentage below is a DIFFERENCE of two angles that shared
 *  that same 3-degree bias, so the bias cancels and none of them move: SWING_MAX is still 120.6 %
 *  ((341-90)/2.08), the block still starts at 107.6 %, and the green stripe is still 98.6-100.5 % -
 *  the 100 % line, which is what Matt said it was. */
export const ARC_A0_DEG = 90;
export const ARC_DEG_PER_UNIT = 208;

/** Where the over-swing BLOCK begins - 311 deg, which is 107.6 % on the measured scale. Between
 *  100 % and here the reference draws PLAIN BAND: a buffer between the target and the danger. */
export const BLOCK_FROM = 1.076;

/** Half the accuracy window, in power units.
 *
 *  DERIVED FROM THE SAME REGRESSION as the arc, and it moved with it. The 60 fps trace gives the
 *  accuracy bar's marker position as a linear function of the needle's angle at -0.0175 per degree,
 *  so the full bar is 1/0.0175 = 57.1 deg of arc, or +/- 28.6 deg either side of zero. At the
 *  measured 2.08 deg per 1 % that is +/- 0.137 power units; against the wrong 2.21 it came out as
 *  +/- 0.129, which is where the old 0.12 came from. Symmetric, because a miss either way should
 *  cost the same. */
export const BAR_HALF = 0.137;

/** THE DEFAULT TEMPO: milliseconds for the needle to travel one full power unit.
 *
 *  THIS IS NOW ONLY A DEFAULT. Measured 2026-09-04 across four shots at 60 fps, the reference's
 *  meter runs at a DIFFERENT SPEED FOR DIFFERENT CLUBS - driver and 3 wood at 1685/1140, a 7 iron
 *  at 2070/1530, the putter at 2410/1923. The per-club figures and the fit that produces them live
 *  in `clubs.js`'s `swingTempo()`, because they are a property of the club; these two constants are
 *  what a `Swing` uses when nobody has told it otherwise, and they are the top of the bag.
 *
 *  The downswing is FASTER than the backswing in every sample, which is a real part of the feel:
 *  you get time to pick your power and much less time to save the strike. */
export const UP_MS = 1585;
export const DOWN_MS = 1080;

/** Input is dead for this long after the ball is struck. [MEASURED: 1.33-1.54 s across three shots] */
/** THE NEEDLE HAS TO HAVE VISIBLY MOVED BEFORE A TAP CAN STOP IT, and this is how far that is.
 *
 *  MEASURED off the meter's own geometry rather than picked: the needle's key is drawn 5 CSS px
 *  wide (`needleAt(read.pos, 5, 2, ...)` in ui.js), and the accuracy bar is a trapezoid running
 *  33.4 px along its inner edge and 51.5 px along its outer for the whole 2 * BAR_HALF window. So
 *  5 px is 0.041 power units at the narrow end and 0.027 at the wide one, and the floor is the
 *  WIDE end - the tap is refused only while the needle has CERTAINLY not moved by its own width
 *  anywhere on the bar.
 *
 *  WHY IT EXISTS. `tap()` used to refuse a second tap only when the needle was at EXACTLY zero,
 *  which closed the case it was written for (the putter's dead zone locking power 0.0000) and
 *  left the millisecond either side of it open. Found 2026-09-09 by playing the tutorial hole
 *  with a thumb that has a real timing error: a putt tapped 251-293 ms in locks a power under
 *  3 %, which at PUTT_GAMMA 1.6 is a ball that moves less than three inches - and `_settleShot`
 *  charges a stroke for it. Measured across ~780 holes, it hit about 3 % of them, almost all of
 *  them on the two slower player models. It is the same "I swung and nothing happened" this file
 *  has now closed three times; this is the version of the rule that closes it by width instead of
 *  by an exact zero.
 *
 *  REFUSING IS STRICTLY BETTER THAN FIRING. The backswing carries on, so the player's next tap
 *  sets a bigger power than they meant - a bad shot, but a shot. The alternative is a stroke gone
 *  and the ball where it was, which no amount of playing better can avoid. */
export const MIN_TAP_POS = 0.027;

// 1400 until 2026-12-03 (the review: about 10 s from striking a drive to the next shot; Matt: "yes" to
// cutting it to about 600). The pause after a ball settles before the next tap counts.
export const LOCK_MS = 600;

export const PHASE = {
  IDLE: 'idle',        // needle parked at zero, waiting for tap 1
  BACK: 'back',        // the backswing: needle climbing
  DOWN: 'down',        // the downswing: power locked, needle falling
  LIVE: 'live',        // struck; the ball is away
};

/** How long the backswing takes to reach the very top. Past this the swing has auto-topped out. */
export const TOP_MS = SWING_MAX * UP_MS;

/** How long the backswing takes to reach the top at a given tempo. */
export function topMsOf(upMs = UP_MS) { return SWING_MAX * upMs; }

/** Where the needle sits during the BACKSWING, `ms` after tap 1.
 *
 *  Past the top it does NOT ping-pong forever: the power is spent at SWING_MAX and the needle is
 *  already on its way back down. Holding too long is therefore a real decision with a real cost
 *  (a full over-swing, and its 1.5x mishit multiplier) rather than a free second lap. */
export function backswingAt(ms, tempo) {
  const up = tempo && tempo.upMs ? tempo.upMs : UP_MS;
  const down = tempo && tempo.downMs ? tempo.downMs : DOWN_MS;
  // THE DEAD ZONE. `tempo.deadMs` holds the needle at zero for that long after the first tap, and
  // only then does the backswing start climbing. It is not a tempo change: the needle still sweeps
  // at UP_MS per power unit, every tick on the dial stays exactly where it is, and the power curve
  // is untouched. All it does is move every window LATER IN TIME by a fixed amount.
  //
  // It exists for one measured problem (`clubs.js`, PUTTER_DEAD_MS): a 2 ft putt holes for a second
  // tap 132-411 ms after the first, which is inside iOS's double-tap gesture, so the OS takes the
  // tap and shows the copy bar instead. The two obvious fixes - a steeper power curve and a slower
  // putter - were both tried and both reverted, because each one visibly changed the dial or the
  // rhythm. This changes neither.
  const dead = (tempo && tempo.deadMs) || 0;
  if (ms <= dead) return { pos: 0, power: null, topped: false };
  const t = ms - dead;
  const top = SWING_MAX * up;
  if (t <= top) return { pos: t / up, power: null, topped: false };
  return { pos: SWING_MAX - (t - top) / down, power: SWING_MAX, topped: true };
}

/** Where the needle sits during the DOWNSWING, `ms` after the power was locked at `power`. */
export function downswingAt(ms, power, tempo) {
  return power - ms / (tempo && tempo.downMs ? tempo.downMs : DOWN_MS);
}

/** The needle's position mapped onto the accuracy bar, 0 (left) .. 1 (right), 0.5 dead centre.
 *
 *  The needle enters the bar from the LEFT on the way down and travels right, so stopping it EARLY
 *  leaves it left of centre and stopping it LATE leaves it right. */
export function barPosOf(pos) {
  return Math.min(1, Math.max(0, 0.5 - pos / (2 * BAR_HALF)));
}

/** THE ACCURACY BANDS, as distance from the centre normalised to 0..1 (`off`).
 *
 *  MEASURED 2026-09-04 by counting pixels across the reference's own accuracy bar at address, on
 *  four different lies. The bar runs 66 px from the centre line to either end:
 *
 *      good lie (tee, green)     red 18   orange 12   green 36   ->  green 54.5 %, orange 18.2 %
 *      bad lie (rough, bunker)   red 42   orange 18   green  6   ->  green  9.1 %, orange 27.3 %
 *
 *  So the green band is scaled by the lie's `zone` (see clubs.js, where the two measured values
 *  live), and the ORANGE band widens as green shrinks rather than staying a fixed share of what is
 *  left: it takes 40 % of the remainder at a clean lie and 30 % at the worst one. That is the
 *  difference between a bad lie being merely harder and a bad lie being a coin flip - orange is
 *  where a player from the rough is actually aiming, and it has to stay hittable.
 *
 *  The bar is always full and the needle always sweeps at the same speed for a given club, so a
 *  smaller target is simply a smaller target, and the player can SEE it before committing. */
/** THE OVER-SWING SHRINKS THE TARGET, LIVE (2026-09-10).
 *
 *  Matt: *"right now, it's incredibly easy to hit a max over swing driver perfectly aimed off the
 *  tee. the green section is huge."* It was: a driver from the tee is `0.545 x 1.00 x 0.62` =
 *  **0.338**, so with both sides of the bar counted, **68 % of it was a perfect strike** - and it
 *  stayed exactly that wide whether the needle stopped at 100 % or at the top of the arc. The only
 *  thing over-swinging cost was `blockSpray`, which is random and lands after the fact. The
 *  player's own input got no harder at all, so the top of the arc was free in skill terms.
 *
 *  His fix, and it is the right one: *"by over-swinging, the green aim section at the bottom of the
 *  power meter instantly got smaller and more difficult to hit accurately."* It also matches this
 *  file's own rule for how difficulty is expressed - "a smaller target is simply a smaller target,
 *  and the player can SEE it before committing" - and it leaves the TEMPO alone, which was the
 *  other candidate (*"maybe the white line thing speeds up"*) and which this repo has twice been
 *  told not to touch.
 *
 *  `overDepth` already measures how deep into the over-swing a power is (0 at 100 %, 1 at
 *  `SWING_MAX`), so the band rides the same curve as the spray. At the top of the arc a driver's
 *  green band falls 0.338 -> 0.122: from two thirds of the bar to a quarter of it. `OVER_ZONE_LOSS`
 *  is the number Matt picked by swinging it on his phone against a slider, on a bench copy of this
 *  meter, before any of it shipped.
 *
 *  `OVER_MIN` keeps a target visible when a bad lie has ALREADY collapsed the band: a driver from
 *  the trees at the top of the arc would otherwise compute 0.058, about 6 device px under a 6 px
 *  needle, which is the invisible-target bug `GREEN_FLOOR` exists to prevent, arrived at from the
 *  other direction. */
/** HOW DEEP INTO THE OVER-SWING A POWER IS: 0 at 100 %, 1 at the top of the arc. It was named
 *  `sprayDepth` while the random spray existed and rode this same curve; the spray is gone
 *  (see `mishit`) and this is now only what `overZone` and the mishit ramp read. */
export function overDepth(power) {
  if (power <= 1) return 0;
  return Math.min(1, (power - 1) / Math.max(1e-6, SWING_MAX - 1));
}

export const OVER_ZONE_LOSS = 0.64;
export const OVER_MIN = 0.10;
export function overZone(power) { return 1 - OVER_ZONE_LOSS * overDepth(power); }

export function bandsFor(zone = 1, clubZone = 1, floor = 0, over = 1) {
  // `clubZone` is the CLUB's own difficulty (clubs.js's `swingZone`): a driver's green band is
  // narrower than a lob wedge's from the very same lie. Matt: "Driver off the fairway shouldn't be
  // super easy to hit."
  //
  // IT MULTIPLIES THE GREEN BAND AND NOTHING ELSE. `orangeShare` stays keyed on the LIE alone,
  // because orange's whole job is that a bad lie stays hittable - that is a property of where the
  // ball is sitting, not of what is being swung at it, and letting the club shrink it too would
  // make a driver out of a bunker a coin flip.
  // `floor` is the tier's own minimum (clubs.js's `GREEN_FLOOR`). On a clean lie the product is
  // already well above it and nothing changes; on rough, sand or trees the product collapses to
  // 8-12 % and the floor is what keeps a visible, hittable target under each tier.
  const base = Math.max(floor, 0.545 * zone * clubZone);
  // The floor is applied FIRST and the over-swing then eats into it: the floor answers "this LIE
  // has collapsed the band", the shrink answers "you chose to swing past the top", and a choice is
  // allowed to cost more than a lie hands you. `OVER_MIN` is the backstop under both.
  const green = over < 1 ? Math.max(OVER_MIN, base * over) : base;
  const rest = 1 - green;
  const orangeShare = 0.30 + 0.10 * Math.min(1, Math.max(0, zone));
  return { green, orange: green + rest * orangeShare, red: 1 };
}

/** THE COURSE-MAP SWING, every full shot (2026-12-04, Matt: "build it" on
 *  docs/mockups/golf/swing-options.html, option New). Matt: *"Center green = center fairway. Edge of
 *  green (but still in green) = edge of fairway ... where green and dark green meet = where the
 *  fairway and the edge of the first cut, and so on"*, and for a full over-swing: *"anything that
 *  touches the red is past the rough ... The inside edge of orange should be as close to that as
 *  possible. basically, if you fully max something out, you're either going to need to take a drop
 *  or you'll be somewhere in the rough"*. Distance: *"Start reducing distance when it hits the red ...
 *  orange should still go really far, just wildly out of control."*
 *
 *  THE BAR HAS FOUR BANDS: light green (the middle `LIGHT_SHARE` of green, drawn since 2026-09),
 *  green, orange, red. Their edges are set in YARDS OFF LINE for a driver from the tee, where the
 *  ball STOPS (`FULL_EDGE_YD` at 100 %, `FULL_EDGE_YD_MAX` fully maxed: the course's own grass
 *  rule, fairway 16, first cut to 23, rough to 34, long rough to 48, then trouble), and turned
 *  into ANGLES once (`FULL_DEG`, `FULL_DEG_MAX`; `test.js` re-derives them from the yards with the
 *  real flight and roll), so a shorter club misses by the same angle and fewer yards. Linear inside
 *  each band; over 100 % every edge slides from its 100 % angle to its maxed one by `overDepth`.
 *  Below 100 % the angles are the 100 % ones.
 *
 *  The GREEN WINDOW is today's at 100 % (`bandsFor`'s base, floors and all) and slides to Option
 *  B's maxed window at the top of the arc (`ZONE_MAXED`, x (1 - OVER_ZONE_LOSS), `OVER_MIN` under
 *  it). Orange's share is unchanged (keyed on the lie).
 *
 *  Putts keep the classic model (`classicMishit`, `bandsFor`): nothing here touches them. */
export const LIGHT_SHARE = 0.45;
export const FULL_EDGE_YD = [16, 23, 48, 75];
export const FULL_EDGE_YD_MAX = [16, 40, 50, 95];
export const FULL_DEG = [3.675, 5.281, 10.995, 17.066];
export const FULL_DEG_MAX = [3.414, 8.522, 10.640, 19.971];
/** Distance kept at a full red miss; light green, green and orange keep all of it. */
export const RED_KEEPS_DIST = 0.75;

export function fullBandsFor(zone = 1, clubZone = 1, floor = 0, power = 1, maxZone = clubZone) {
  const base = Math.max(floor, 0.545 * zone * clubZone);
  const top = Math.max(OVER_MIN, Math.max(floor, 0.545 * zone * maxZone) * (1 - OVER_ZONE_LOSS));
  const green = base + (Math.min(base, top) - base) * overDepth(power);
  const orangeShare = 0.30 + 0.10 * Math.min(1, Math.max(0, zone));
  return { light: green * LIGHT_SHARE, green, orange: green + (1 - green) * orangeShare, red: 1 };
}

/** A full shot's miss. Returns { deg (signed: left of centre pulls left), distanceMul, band }. */
export function mishit(barPos, power, zone = 1, clubZone = 1, floor = 0, maxZone = clubZone) {
  const signed = (barPos - 0.5) * 2;                 // -1 left .. +1 right
  const off = Math.min(1, Math.abs(signed));
  const b = fullBandsFor(zone, clubZone, floor, power, maxZone);
  const t = overDepth(power);
  const [d1, d2, d3, d4] = FULL_DEG.map((d, i) => d + (FULL_DEG_MAX[i] - d) * t);
  const q = (lo, hi) => (off - lo) / Math.max(1e-6, hi - lo);
  let deg; let distanceMul = 1; let band;
  if (off <= b.light) { deg = q(0, b.light) * d1; band = 'light'; }
  else if (off <= b.green) { deg = d1 + q(b.light, b.green) * (d2 - d1); band = 'green'; }
  else if (off <= b.orange) { deg = d2 + q(b.green, b.orange) * (d3 - d2); band = 'orange'; }
  else { const r = q(b.orange, b.red); deg = d3 + r * (d4 - d3); distanceMul = 1 - (1 - RED_KEEPS_DIST) * r; band = 'red'; }
  return { deg: deg * Math.sign(signed || 1), distanceMul, band };
}

/** THE CLASSIC MISHIT (until 2026-12-04 every shot's; now the PUTTS' only, via `puttMishit`).
 *
 *  Marker LEFT of centre pulls the ball left; right pushes it right. Over-100 % power multiplies
 *  the resulting angle, which is what makes over-swinging risky and matches the tutorial's own
 *  warning.
 *
 *  THE OVER-SWING MULTIPLIER IS A RAMP, NOT A STEP (2026-09-05). It used to be a flat 1.5x for
 *  anything past 100 %, which was fine while the top of the arc was 112 %. The measured scale puts
 *  it at 120.6 %, so a flat multiplier would make "hold it to the top" worth 21 % more distance
 *  for a fixed price. It now runs 1.0x at exactly 100 % to `OVER_SWING_MAX_MUL` at the top.
 *
 *  THE RAMP'S ENDPOINTS ARE DECIDED, NOT MEASURED, and this is the honest place to say so: the
 *  footage shows WHERE the danger band is drawn (107.6-120.6 %, with a plain buffer from 100) but
 *  never shows a shot struck inside it, so there is nothing to measure the cost against. A ramp
 *  from 100 rather than from the block's edge is the deliberately conservative reading - marking
 *  the buffer as free would make 107 % the obvious swing on every shot in the game, with no
 *  downside at all, which is a worse mistake than being slightly too harsh.
 *
 *  NOTE FOR A FUTURE PASS: even with this ramp, over-swinging is probably still the dominant
 *  strategy, because the mishit angle inside the green band is at most 1.5 deg and distance is
 *  linear in power. Making the block cost DISTANCE as well as accuracy is the obvious lever and it
 *  is Matt's call, not a thing to slip in under a rendering change.
 *
 *  THE DISTANCE PENALTY WAS A FLAT 10 % IN THE RED BAND AND IS NOW A RAMP (2026-09-04). The
 *  reference's third shot is the evidence: a 7 iron from a greenside bunker, power locked at
 *  46.6 %, needle stopped 45 % out of the half-window - which on that lie's 9 % green band is
 *  RED - travelled 21.1 yds. Our numbers for the same swing gave about 41. A flat 0.9 cannot
 *  close a gap that size, and the direction is unambiguous: in the reference a red strike costs
 *  a LOT of distance, not a token amount.
 *
 *  IT IS A RAMP RATHER THAN THE MEASURED NUMBER, DELIBERATELY. Closing the gap entirely would
 *  need a multiplier near 0.45, but that single sample confounds three unknowns - the mishit
 *  penalty, the greenside bunker's own distance factor, and the club's rating in a bag that
 *  (see clubs.js) is plainly upgraded. Attributing all of it to the mishit would be fabricating
 *  a number from an equation with three unknowns and one measurement. So: green costs nothing,
 *  orange shades to 0.92, and red ramps 0.92 -> 0.60 across its own width, which is punishing,
 *  recoverable, and defensible on its own terms. If Matt wants the reference's full severity, the
 *  honest way to get there is to measure the bunker's distance factor separately. */
export const OVER_SWING_MAX_MUL = 2.0;

// ============================================================================================
// THE OVER-SWING IS A GAMBLE NOW, NOT FREE MONEY (2026-09-05, Matt's numbers).
//
// It used to be worth +44 yds for NOTHING on a clean strike. The multiplier above cannot fix that
// on its own and never could: the power is locked at tap 2 and the accuracy attempt happens at tap
// 3, so the multiplier is set in advance and applied to whatever miss follows - and if the player
// stops the needle dead centre there is no miss to multiply. Two times zero is zero. So the best
// play on every full shot was: tap, wait, tap, and never use tap 2 at all.
//
// Matt, having played with the numbers: *"The max carry at the farthest past 100% and spot on
// should only be 240-245. I want it to go 20-30 yards offline. high risk."* Two new rules, both
// active only past BLOCK_FROM and both scaling with how far into the block the swing went:
//
//   BLOCK_KEEPS_DIST  how much of the over-swing's extra power becomes yards.
//
// IT NOW BITES FROM 100 %, NOT FROM THE BLOCK EDGE (2026-09-10). Matt, on the numbers coming out of
// the shot tool: *"those distances are still way too far. the farthest a max power drive should
// ever go is 250 (with this club, right now)."* It was 262. Everything between 100 % and
// `BLOCK_FROM` used to pay IN FULL, which is both where those yards came from and a free lunch a
// previous session had already measured at "+16.3 yards for NOTHING" - it closed that with the
// random spray, and the spray is gone, so this closes it with the distance instead. At 0.372 a
// driver reads 232 at 100 %, 239 at the block edge and **exactly 250.0 at the top of the arc**,
// which is his ceiling. It is a per-club multiplier, not a cap: every club keeps its own ladder.
//
// THE SECOND RULE WAS A RANDOM SPRAY, AND IT IS GONE (2026-09-10). `BLOCK_SPRAY_DEG` pushed the
// ball 5.9 deg offline at the top of the arc WITHOUT CARING how well it was struck, so a perfect
// max swing finished 21-32 yds off line - measured, 0 of 4000 came back within 5 yds of the aim
// line. It came from reading the note above as one thought. Matt, correcting it: *"That is NOT what
// that statement by me means... I want [a poorly aimed shot at max power] to go 20-30 yards
// offline."* The 20-30 yards belongs to a BAD AIM, and it is delivered now by the over-swing's own
// mishit ramp and by the green band shrinking (see `overZone`) - both of which the player controls.
// Dead centre is dead straight at every power. See `mishit`.
export const BLOCK_KEEPS_DIST = 0.372;
/** The power that actually becomes DISTANCE. Below the block it is the power itself; inside it,
 *  only `BLOCK_KEEPS_DIST` of every extra unit pays. */
export function payingPower(power) {
  if (power <= 1) return power;
  return 1 + (power - 1) * BLOCK_KEEPS_DIST;
}


/** THE PUTTER'S OWN ACCURACY, and why it needs its own two numbers.
 *
 *  MEASURED 2026-09-05, after Matt played both courses: *"There's not a single hole I can imagine
 *  myself ever getting worse than a par on... I don't even know if there's a single hole here I
 *  wouldn't birdie."* He was right, and the courses were not the main reason. Sweeping real putts
 *  through `simulatePutt` with a decent player's third tap:
 *
 *      3 ft 100 %   6 ft 100 %   10 ft 100 %   15 ft 98 %   20 ft 90 %   30 ft 77 %   40 ft 63 %
 *
 *  Every green was a make. Two structural reasons, both in how the bar reached the putt:
 *
 *   1. `ui.js` damped the miss angle to a QUARTER (`m.deg * 0.25`). The green band tops out at
 *      1.5 deg, so a well-struck putt was off line by at most 0.4 deg - and the cup captures at a
 *      FIXED 0.30 yds, which is 1.7 deg wide from 30 ft. The bar could not miss the hole.
 *   2. `distanceMul` is 1.000 across the whole green band, so pace was PERFECT on every decent
 *      strike. In real golf most missed putts are missed on speed, and ours had no speed error at
 *      all until the strike was bad enough to be orange.
 *
 *  So the putter gets its own line multiplier and its own pace term, swept against real one-putt
 *  rates rather than picked. Measured after, same player:
 *
 *      3 ft ~95 %   6 ft ~80 %   10 ft ~65 %   15 ft ~44 %   20 ft ~31 %   30 ft ~20 %   40 ft ~15 %
 *
 *  DELIBERATELY KINDER THAN REAL GOLF (a tour pro is ~40 % from 10 ft and ~9 % from 40). This is a
 *  family game, and the first playtest's lesson was that a putt has to stay makeable. These two
 *  constants are the whole dial: raise them to make putting harder, and nothing else moves.
 *
 *  The BAND SHAPE is `mishit`'s, not a new one - that is why this takes its `deg` and scales it
 *  rather than computing an angle from scratch. A linear angle in bar position was tried first and
 *  produced 100 % from 10 ft at any multiplier, because the green band is the flat part of that
 *  ramp and a putt lives almost entirely inside it. */
/** How much distance a strike at the very EDGE of the green band gives up. See `mishit`. */
export const GREEN_DIST_LOSS = 0.09;

export const PUTT_LINE_K = 3.6;
export const PUTT_PACE = 0.06;

/** One putt's line error (radians' worth of degrees) and its pace multiplier, from the same bar
 *  position every other shot uses. `paceMul` is signed by which SIDE of the bar was hit, so a
 *  stroke missed one way runs long and the other way leaves it short - which is what makes a lag
 *  putt a real stroke rather than a formality. */
/** How much worse the POWER putter's line and pace are than the putter's, on the same strike.
 *  2.5x the line error and 2x the pace error, on top of its narrower green band (clubs.js,
 *  ZONE_POWER_PUTTER): from 75 ft a well-struck one still gets close; a sloppy one does not. */
// NO PENALTY FOR LENGTH (2026-12-21, Matt: "I don't like the rigging of putts"; then, choosing between "the tap still
// matters" and "right aim and speed drops": the tap still matters, the same way at every distance). The power putter's
// own penalties (2.5x line, 2x pace, a narrower band) are gone: it is a putter that reaches further, nothing else.
export const POWER_PUTT_LINE_MUL = 1;
export const POWER_PUTT_PACE_MUL = 1;
/** Past PUTT_EVEN_FT a tap misses by the SAME distance at the hole, and the same feet of pace, as it does from
 *  PUTT_EVEN_FT (the line error was an angle, so the same tap missed 2.25x further at 45 ft than at 20). Shorter putts
 *  are unchanged. At 20 ft a tap near the middle of the green band drops and one near its edge misses, so that is how
 *  every longer putt plays too: reading the break and setting the pace are the only things length adds. */
export const PUTT_EVEN_FT = 20;
export function puttEvenK(ft) { return ft > PUTT_EVEN_FT ? PUTT_EVEN_FT / ft : 1; }

export function puttMishit(barPos, zone = 1, club = null, ft = 0) {
  const k = puttEvenK(ft);
  const lineMul = POWER_PUTT_LINE_MUL * k;
  const paceMul = POWER_PUTT_PACE_MUL * k;
  const m = classicMishit(barPos, 1, zone, 1, 0);
  const signed = (barPos - 0.5) * 2;
  const off = Math.min(1, Math.abs(signed));
  // `m.deg` IS ALREADY SIGNED. `mishit` returns `deg * Math.sign(signed)`, so multiplying by the
  // sign a SECOND time squares it away and every putt broke RIGHT whichever side of centre the
  // needle was stopped on. Matt, 2026-09-08: *"if I land left of the green section, the ball should
  // be off target to the left. If I land right of the green section, the ball should be off target
  // to the right. Right now it appears to be inverted."* He was reading the putter, which is the
  // one club where the ball's line is visible against a target, and it was inverted for exactly
  // half the misses. Full shots were never affected - they take `m.deg` unchanged.
  return { deg: m.deg * PUTT_LINE_K * lineMul, paceMul: 1 - PUTT_PACE * paceMul * off * Math.sign(signed || 1) };
}

export function classicMishit(barPos, power, zone = 1, clubZone = 1, floor = 0) {
  const signed = (barPos - 0.5) * 2;                 // -1 left .. +1 right
  const off = Math.min(1, Math.abs(signed));
  // THE SAME `floor` THE METER IS PAINTED WITH. `_drawMeter` and this function must be handed
  // identical arguments or the band a player aims at is not the band that scores the strike, which
  // is the drift this whole file is built to avoid.
  // The SAME over-swing shrink the meter is painted with - `_drawMeter` passes `overZone(power)`
  // from the marker it is drawing, this reads it from the power that struck the ball, and the two
  // must be the same number or the band a player aimed at is not the band that scored the strike.
  const b = bandsFor(zone, clubZone, floor, overZone(power));
  let deg;
  let distanceMul = 1;
  if (off <= b.green) {
    deg = (off / b.green) * 1.5;
    // DISTANCE VARIES INSIDE THE GREEN BAND TOO. It used to be exactly 1.000 anywhere in green,
    // which meant a decent strike had PERFECT distance control - and that, not the courses, is
    // most of why Matt could birdie every hole on both of them. Measured before that: a 130 yd
    // approach finished within 13 yds of its target 94 % of the time and a 100 yd approach 95 %,
    // against a scratch golfer's real 78 % and 88 %.
    //
    // THE LOSS IS SYMMETRIC (2026-09-10). It used to be SIGNED - stopping LEFT of centre multiplied
    // the distance UP to 1.09 and right multiplied it DOWN to 0.91, the idea being heavy against
    // thin. Swept a hundredth at a time at the top of the arc, that produced three results nobody
    // would defend, and Matt swept it: **a miss to the left went 285 yds against a perfect
    // strike's 262** - the longest drive in the game was a mis-hit - and the green/orange boundary
    // was a cliff in both directions, 24 yds lost crossing it on the left and 23 yds GAINED on the
    // right, so aiming worse made the ball go further.
    //
    // The old note argued a one-sided shortfall is a bias a player "clubs up once" to erase. It is
    // not, once the loss depends on HOW FAR off you are: the size of the next miss is unknown when
    // the club is chosen, so there is nothing fixed to club out. What a signed loss actually did
    // was make the middle of the bar the wrong place to aim.
    distanceMul = 1 - GREEN_DIST_LOSS * (off / Math.max(1e-6, b.green));
  } else if (off <= b.orange) {
    const q = (off - b.green) / Math.max(1e-6, b.orange - b.green);
    deg = 1.5 + q * 2.5;
    // CONTINUOUS AT THE BOUNDARY: it starts where green ended (0.91), not back at 1.00.
    distanceMul = (1 - GREEN_DIST_LOSS) - 0.08 * q;  // 0.91 at the green edge -> 0.83 at red
  } else {
    const q = (off - b.orange) / Math.max(1e-6, b.red - b.orange);
    deg = 4 + q * 4;
    distanceMul = (1 - GREEN_DIST_LOSS - 0.08) - (1 - GREEN_DIST_LOSS - 0.08 - 0.60) * q;
    // 0.83 just into red -> 0.60 at a full miss, which is the calibrated end point and unmoved.
  }
  if (power > 1) {
    const q = Math.min(1, (power - 1) / Math.max(1e-6, SWING_MAX - 1));
    deg *= 1 + (OVER_SWING_MAX_MUL - 1) * q;
  }
  // THE RANDOM SPRAY IS GONE (2026-09-10). `blockSpray` used to be ADDED here, so a max over-swing
  // finished 21-32 yds offline even on a dead-centre strike - 0 of 4000 measured shots came back
  // within 5 yds of the aim line. It was built from a misreading of Matt's 2026-09-05 note:
  // *"The max carry at the farthest past 100% and spot on should only be 240-245. I want it to go
  // 20-30 yards offline. high risk."* Read as one thought it says a PERFECT max swing sprays;
  // read as he meant it, "spot on" belongs to the carry and the 20-30 yds offline is what a POORLY
  // AIMED max swing costs. His words on finding it: *"That is NOT what that statement by me means...
  // I want [a poorly aimed shot at max power] to go 20-30 yards offline."*
  //
  // So the rule is now the simple one: **dead centre is dead straight at every power**, and every
  // fraction away from it bends the ball further. The 20-30 yds still exists - it is what missing
  // the (now much smaller) band at the top of the arc costs, which is the `OVER_SWING_MAX_MUL` ramp
  // above doing it through the player's own aim rather than a dice roll.
  const signedDeg = deg * Math.sign(signed || 1);
  return { deg: signedDeg, distanceMul };
}

/** The three-tap state machine. The caller supplies `now` (ms) so this is testable without a
 *  clock and cannot drift from whatever the render loop is doing.
 *
 *  There is no `tick()` and nothing mutates on a timer: every intermediate state is a pure
 *  function of (phase, t0, now), including "the player never took tap 2 and the swing topped
 *  out". Only a tap or a settle changes state. */
export class Swing {
  constructor() { this.tempo = { upMs: UP_MS, downMs: DOWN_MS, deadMs: 0 }; this.reset(); }

  /** Set the tempo for the NEXT swing. The caller passes the club's own figures (clubs.js's
   *  `swingTempo`); a swing already in progress keeps the tempo it started with, because changing
   *  the needle's speed mid-stroke would move the target under the player's thumb. */
  setTempo(tempo) {
    if (this.phase !== PHASE.IDLE) return;
    if (tempo && tempo.upMs > 0 && tempo.downMs > 0) this.tempo = { upMs: tempo.upMs, downMs: tempo.downMs, deadMs: tempo.deadMs || 0 };
  }

  reset() {
    this.phase = PHASE.IDLE;
    this.t0 = 0;
    this.power = 0;
    this.pos = 0;
    this.lockUntil = 0;
  }

  /** True while the player may not act: the ball is live, or the post-shot lock has not expired. */
  locked(now) { return this.phase === PHASE.LIVE || now < this.lockUntil; }

  /** One tap. Returns 'begin' | 'power' | 'fire' | null (null = the tap did nothing). */
  tap(now) {
    if (this.locked(now)) return null;
    if (this.phase === PHASE.IDLE) { this.phase = PHASE.BACK; this.t0 = now; return 'begin'; }
    if (this.phase === PHASE.BACK) {
      const b = backswingAt(now - this.t0, this.tempo);
      if (b.topped) {
        // The backswing already ran out of arc: power is spent at the maximum and THIS tap is the
        // accuracy tap, not a second power tap. Anything else would give a free extra tap to a
        // player who mistimed the first one.
        this.power = SWING_MAX; this.pos = b.pos; this.phase = PHASE.LIVE; return 'fire';
      }
      // A TAP WHILE THE NEEDLE IS STILL PARKED AT ZERO IS NOT A POWER TAP. `tempo.deadMs` holds
      // the putter's needle at zero for 250 ms after the first tap (clubs.js, PUTTER_DEAD_MS) -
      // and a second tap inside that window used to LOCK POWER AT EXACTLY 0.0000. The shot then
      // fired, `simulatePutt` was handed 0, the ball moved 0.000 yd and `_settleShot` charged a
      // stroke for it. The dead zone exists precisely BECAUSE a tap-in is tapped fast (a second
      // tap inside ~300 ms is what iOS reads as a double tap), so the window it opened was the
      // window a player is most likely to tap in - measured on Oasis Sands, whole holes ended
      // with the ball sitting a foot from the cup and the stroke count climbing.
      //
      // There is nothing to stop while the needle has not started, so the tap does nothing and
      // the backswing carries on. `tap()` already returns null for "this tap did nothing" and
      // ui.js's caller handles it.
      //
      // THE TEST IS `MIN_TAP_POS`, NOT `> 0`, SINCE 2026-09-09. Exactly-zero closed the dead
      // zone's own case and left the millisecond either side of it open: a putt tapped 251-293 ms
      // in locks a power under 3 %, the ball moves under three inches, and the stroke is charged
      // anyway. The floor is the needle's own drawn width - see MIN_TAP_POS above for the
      // measurement and for why refusing beats firing. A club with `deadMs: 0` is now refused for
      // its first ~43 ms too, which is the same rule and the same reason.
      if (!(b.pos >= MIN_TAP_POS)) return null;
      this.power = b.pos; this.phase = PHASE.DOWN; this.t0 = now;
      return 'power';
    }
    if (this.phase === PHASE.DOWN) {
      this.pos = downswingAt(now - this.t0, this.power, this.tempo);
      this.phase = PHASE.LIVE;
      return 'fire';
    }
    return null;
  }

  /** What the meter should DRAW right now, and whether the swing has run out of window.
   *
   *  `power` is the PLANTED MARKER - null until tap 2, then the locked value, which stays on the
   *  arc for the whole downswing exactly as the reference's does.
   *  `expired` means the needle has run off the bottom of the bar with no third tap; the caller
   *  fires the shot at that worst-case accuracy rather than leaving the swing stuck. */
  read(now) {
    if (this.phase === PHASE.BACK) {
      const b = backswingAt(now - this.t0, this.tempo);
      return { pos: b.pos, power: b.power, phase: this.phase, expired: b.pos < -BAR_HALF, topped: b.topped };
    }
    if (this.phase === PHASE.DOWN) {
      const pos = downswingAt(now - this.t0, this.power, this.tempo);
      return { pos, power: this.power, phase: this.phase, expired: pos < -BAR_HALF };
    }
    if (this.phase === PHASE.IDLE) return { pos: 0, power: null, phase: this.phase, expired: false };
    return { pos: this.pos, power: this.power, phase: this.phase, expired: false };
  }

  /** Called when the ball comes to rest: the input lock runs from here. */
  settle(now) {
    this.phase = PHASE.IDLE; this.lockUntil = now + LOCK_MS; this.power = 0; this.pos = 0;
  }
}
