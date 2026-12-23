// golf/js/ui.js - the DOM shell: the setup screens, the HUD, tap capture, the render loop, and the
// module contract. The ONLY file here that touches the DOM.
//
// Everything it paints comes from modules that are pure and headless-testable: holes.js (geometry
// and the lie lookup), clubs.js (the bag and the lie table), swing.js (the three-tap meters and
// the mishit model), shot.js (flight, roll and the putt), render.js (the tilemap and the camera).
// This file owns no rule; it reads them and paints.
//
// STAGE B: one hole, tee to holed putt. Hazards, the drop prompt, the result banner and the
// scorecard are Stage C, and the stats write is Stage D - so a holed putt here reports and stops
// rather than scoring a round. See golf/CLAUDE.md.

import { exposeSeam } from '../../js/seams.js';
import { onViewportResize } from '../../js/viewport.js';
import { makeT, myName } from '../../js/i18n.js';
import { clubArtSVG, CLUB_ART_DEFS } from './club-art.js';
import { loadProfile } from '../../js/profile-store.js';
import { COURSES, ROUNDS, MODES, courseById, courseReady, ensureCourse, roundById, roundKey, roundHoles, roundPar, roundsOfMode, roundsFor, roundsForCourse, modesForCourse, roundRange, holeKey, stablefordPoints, maxStrokes } from './rounds.js';
import { validateHole, surfaceAt, distYd, greenBox, holeToWorld, pointInPoly } from './holes.js';
import { SAVE_V, validateSave, resumePos, isComplete, WIND_SEED_MAX } from './save.js';
import { CLUBS, PUTTER, isPutter, clubById, autoSelectClub, stepClub, lieOf, mustPutt, canPutt, lockedToPutter, swingTempo, swingZone, clubTier, GREEN_FLOOR, maxedZone } from './clubs.js';
import { Swing, PHASE, bandsFor, fullBandsFor, overZone, mishit, puttMishit, barPosOf, SWING_MAX, BLOCK_FROM, BAR_HALF, ARC_A0_DEG, ARC_DEG_PER_UNIT, LOCK_MS } from './swing.js';
import { resolveShot, simulatePutt, aimDots, flightPoint, groundPoint, puttRangeFt, windFor, amongTrees, startAim, treeDropSpot, oobDropSpot, clearLineToPin, FT_PER_YD, PUTT_GAMMA, slopeRead, lippedOut, nextWind, windSeedNear, windWorld, WIND_MPH_PER_UNIT } from './shot.js';
import { makeWindFx } from './wind-fx.js';
import { picPrefix, loadPics, loadPic, savePic } from './pic-store.js';
import { buildMap, buildTiledMap, buildOverview, drawMapView, makeCamera, drawFrame, PALETTE, paletteFor, VIEW_W_YDS, VIEW_W_GREEN_YDS, clampOnMap } from './render.js';

// A COURSE ON ONE MAP (world.js, 2026-12-03) is painted ONCE per theme and shared by its holes:
// moving to the next hole scrolls over the same picture rather than painting a new one. It is
// painted IN TILES (render.js `buildTiledMap`; Matt: "it should load the first hole alone, then it
// can load the rest in the background when hole 1 is already being shown"): this hole's own stretch
// now, everything else one tile at a time once it is on screen.
const COURSE_MAPS = new WeakMap();
const OVERVIEWS = new WeakMap();   // the course map view's whole-course picture, per map and theme
/** The course's tile set, with NOTHING painted yet (the course map view: zoomed out it draws the
 *  overview, zoomed in it paints the tiles it shows; painting hole 1's first cost about 1.3 s). */
function courseTiles(hole, theme) {
  let byTheme = COURSE_MAPS.get(hole.map);
  if (!byTheme) COURSE_MAPS.set(hole.map, byTheme = new Map());
  const key = theme || '';
  if (!byTheme.has(key)) byTheme.set(key, buildTiledMap(hole.map, theme));
  return byTheme.get(key);
}
function mapFor(hole, theme) {
  if (!hole.map) return buildMap(hole, theme);
  let byTheme = COURSE_MAPS.get(hole.map);
  if (!byTheme) COURSE_MAPS.set(hole.map, byTheme = new Map());
  const key = theme || '';
  if (!byTheme.has(key)) byTheme.set(key, buildTiledMap(hole.map, theme));
  const m = byTheme.get(key);
  // The opening flyover starts on the GOLFER and holds there a moment (INTRO_HOLD_MS; 2026-12-04, Matt:
  // "Show the golfer, then move the camera to the landing zone"): only the tiles around the tee are
  // painted before the hole shows; the rest follow one at a time, nearest the middle of the hole first,
  // so the way to the green is ready as the camera travels (2026-12-03: painting the whole hole first
  // froze the screen ~0.8 s on Play).
  const [te, tn] = holeToWorld(hole.frame, hole.tee[0], hole.tee[1] + 40);
  m.ensureBox({ minX: te - 110, maxX: te + 110, minY: tn - 110, maxY: tn + 110 });
  const [me, mn] = holeToWorld(hole.frame, (hole.tee[0] + hole.pin[0]) / 2, (hole.tee[1] + hole.pin[1]) / 2);
  if (!m.ready([me, mn])) m.fillIn([me, mn]);
  return m;
}
/** The hole's own stretch (`view`, else its tee-to-pin line), on the course map, `pad` yards out. */
function holeBoxOnMap(hole, pad) {
  const v = hole.view || { minX: -40, maxX: 40, minY: 0, maxY: hole.pin[1] + 40 };
  const pts = [[v.minX, v.minY], [v.maxX, v.minY], [v.maxX, v.maxY], [v.minX, v.maxY]].map((p) => holeToWorld(hole.frame, p[0], p[1]));
  return {
    minX: Math.min(...pts.map((p) => p[0])) - pad, maxX: Math.max(...pts.map((p) => p[0])) + pad,
    minY: Math.min(...pts.map((p) => p[1])) - pad, maxY: Math.max(...pts.map((p) => p[1])) + pad,
  };
}
/** A hole's own picture for its thumbnail: on a course map, just its own stretch of it. */
function ownPicture(hole) {
  if (!hole.frame) return hole;
  // Every field but `trees` (reading that turns ALL of the course's trees into this hole's frame):
  // the picture gets only the trees around its own stretch.
  const pic = {};
  for (const k of Object.keys(hole)) if (k !== 'trees') pic[k] = hole[k];
  const box = hole.view || hole.bounds;
  return { ...pic, bounds: box, terrain: null, bigMap: true, lite: true, trees: hole.treesIn ? hole.treesIn(box, 40) : hole.trees };
}
import { recordGolf, withMode, logPlayData } from '../../js/game-stats.js';
import { loadStats } from '../../js/game-stats.js';
import { STRINGS } from './strings.js';
import TUTORIAL_COURSE from '../courses/tutorial.js';
import { Coach } from './tutorial.js';
import { gfOf, roundState, modeUnlocked, tutorialDone, practisableHoles, ladderProgress, ALL_UNLOCKED,
  courseOpenByDefault, courseAdminOnlyByDefault } from './progress.js';
import { isCourseReleased, courseTestingOverride, readCachedConfig, isAdminDevice, resolveCourseAllowed } from '../../js/admin-config.js';
import { isDevProfile } from '../../js/challenge/hooks.js';
import { backStack } from '../../js/back-stack.js';

/** The slope chips' pictures (2026-12-02): a white triangle for up/down to the pin, a yellow arrow
 *  for the way the lie pushes the ball. Shapes, never colour alone (Matt is red/green colorblind). */
const SLOPE_ICON = {
  up: '<svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true"><path d="M1 14 H17 L9 1 Z" fill="#fff"/></svg>',
  down: '<svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true"><path d="M1 2 H17 L9 15 Z" fill="#fff"/></svg>',
  left: '<svg width="26" height="20" viewBox="0 0 26 20" aria-hidden="true"><path d="M24 10 H8" stroke="#ffce3a" stroke-width="4"/><path d="M2 10 L11 2 V18 Z" fill="#ffce3a"/></svg>',
  right: '<svg width="26" height="20" viewBox="0 0 26 20" aria-hidden="true"><path d="M2 10 H18" stroke="#ffce3a" stroke-width="4"/><path d="M24 10 L15 2 V18 Z" fill="#ffce3a"/></svg>',
  short: '<svg width="20" height="26" viewBox="0 0 20 26" aria-hidden="true"><path d="M10 2 V18" stroke="#ffce3a" stroke-width="4"/><path d="M10 24 L2 15 H18 Z" fill="#ffce3a"/></svg>',
  long: '<svg width="20" height="26" viewBox="0 0 20 26" aria-hidden="true"><path d="M10 24 V8" stroke="#ffce3a" stroke-width="4"/><path d="M10 2 L2 11 H18 Z" fill="#ffce3a"/></svg>',
  // ONE arrow pointing UP, turned to the way the lie pushes the ball ON SCREEN (2026-12-03, the review:
  // on a hole that plays down the screen, a fixed "→" meant the golfer's right = screen left).
  push: '<svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true"><path d="M10 21 V8" stroke="#ffce3a" stroke-width="4"/><path d="M10 1 L1.5 10.5 H18.5 Z" fill="#ffce3a"/></svg>',
};

const SETTINGS_KEY = 'gamehub.golf.v1';
/** Whether this player had a challenge going at the last look (this page's life only): the setup
 *  screen's first paint opens on the tab it will settle on (Darts' ACTIVE_HINT). */
let ACTIVE_HINT = false;
/** Where the quick-chat button sits in a challenge (js/match-chat-ui.js `place`). In the hub: top
 *  right, level with the hub's "‹ Hub" pill (`--gf-top-pad` = the pill's bottom + 6), above the
 *  yardage box, so it covers nothing (2026-12-08, Matt: "Move the chat button above everything
 *  else"; it sat over the box's push and wind rows). Standalone (no pill): under the top boxes. */
const CHAT_PLACE = { top: 'calc(var(--gf-top-pad, 0px) + 84px)', right: '10px', popsTop: 'calc(var(--gf-top-pad, 0px) + 140px)' };
const CHAT_PLACE_HUB = { top: 'max(4px, calc(var(--gf-top-pad, 0px) - 47px))', right: '10px', popsTop: 'calc(var(--gf-top-pad, 0px) + 140px)' };

function esc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** The wind indicator. MEASURED off all four reference clips at full resolution: the panel reads
 *  `wind`, then a CHUNKY white arrow, then the speed as a bare number to one decimal - `0.9`, with
 *  no unit named, identical in every frame of every clip.
 *
 *  The arrow is FAT: a broad head about two-thirds the glyph's width over a short stubby tail, not
 *  the thin stemmed arrow this used to draw. The stepped edges in the original are the diagonal's
 *  own pixel stair-stepping, not a serration to reproduce.
 *
 *  It shows the arrow AT ZERO too - the reference does, and Matt's note was that ours said "Wind
 *  Calm", which is a phrase the original never uses. Calm is greyed and points up; wind rotates it
 *  to its bearing and brightens it. */
// THE LIE PICTURE (`lieArt`) IS GONE (2026-12-03, Matt's hud-v4 mockup): the surface is a row in the
// right-hand box, "Rough 82%", shown only below 100 %. Its story: notes/golf/CLAUDE-HISTORY.md.

/** A hole's picture is exactly as wide as the hole is, which is what leaves NO letterbox: the tile
 *  is not a box the hole is fitted into, it IS the hole's own shape. Straight off `bounds`, which
 *  is what `buildMap` rasterises, so the number here and the picture can never disagree. */
function holeAspect(h) {
  const b = h.view || h.bounds;
  const w = b.maxX - b.minX;
  const y = b.maxY - b.minY;
  return (w > 0 && y > 0) ? w / y : 0.33;
}

/** THE ROWS ARE NINES, NOT WHATEVER `flex-wrap` HAPPENS TO FIT. Left to wrap on its own the strip
 *  came out 9 / 8 / 1 on Pine Valley - hole 18 stranded on a row of its own, which reads as a
 *  mistake rather than as a layout. A nine is also the right unit for golf: an eighteen-hole course
 *  shows its front nine over its back nine, and a nine-hole course is one row. */
function holeRows(course) {
  const rows = [];
  course.holes.forEach((h, i) => {
    if (i % 9 === 0) rows.push([]);
    rows[rows.length - 1].push({ h, i });
  });
  return rows;
}

function windArrow(deg, calm = true) {
  return `<svg width="26" height="26" viewBox="0 0 16 16" aria-hidden="true" style="transform:rotate(${deg}deg)">
    <path d="M8 1 L14.5 8.5 L10.5 8.5 L10.5 15 L5.5 15 L5.5 8.5 L1.5 8.5 Z" fill="${calm ? '#7d8a6d' : '#f2f7ea'}" stroke="#0d1208" stroke-width="1.2" stroke-linejoin="round"/>
  </svg>`;
}
const t = makeT(STRINGS);
// ADMIN-ONLY DISPLAY FIXES (2026-12-15 overnight test-play, not cleared for players): every fix below is
// guarded by this, so a player's phone runs exactly what it ran before.
// RELEASED to everyone 2026-12-16 (Matt: "Make all live for everyone"): the 2026-12-15 fixes were admin devices only until then.
const admFix = () => true;
const STAR_SVG = '<svg class="gf-result__star" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>';

// AIM, PER TAP. Was 1.5 deg, which at 215 yds moves the landing 5.6 yds - too coarse to place a
// drive between two trees, and the only fix available to the player was to stop leaning on the
// button at exactly the right moment. 1.0 deg is 3.8 yds at driver range and about 9 INCHES at
// wedge range, which is the resolution the short game actually needs. Holding still crosses the
// full +/- 60 deg quickly, because the repeat below now accelerates.
// A SINGLE TAP IS FINE; HOLDING GETS COARSE. Matt, 2026-09-09: *"the aim arrows move the aim by a
// lot more than usual. I just hit the 2 iron and the 8 iron and a single click moved the aim spot
// by a lot."* MEASURED: the step is exactly 1.000 deg on every club and has never been anything
// else, and the camera frame is the same 95 yds wide whatever is in hand - so nothing moved. What
// moved is what you can SEE: reclaiming the HUD's dead chrome (2026-09-09) made the canvas taller,
// and since the frame's scale is set by its WIDTH, a taller canvas shows further up the hole. The
// aim ladder's far dot - the one that swings the most - used to be off the top of the screen on an
// iron and now is not. At a 2 iron's 175 yds, 1 deg is 3.1 yds of landing spot.
//
// So the tap gets finer and the HOLD does not: one tap is 0.35 deg (about a yard at that range,
// which is the resolution an approach actually needs), and the repeat ramps its own step up to
// 1.4 deg as it accelerates, so a full sweep of the +/- 60 deg arc still takes about 5 s. Tapping
// is for placing the aim, holding is for crossing the arc, and they no longer have to be the same
// number.
const AIM_STEP_DEG = 0.35;
const AIM_STEP_HOLD_DEG = 3.0;        // 1.4 until 2026-09-16; the arc tripled, so the hold sweeps faster
// +/- 180 since 2026-09-16, i.e. any direction at all. It was 60: Matt, stopped against Red Mesa
// 4's saguaros, *"the game doesn't let me aim past 45 degrees to either side... so I'm just stuck
// here."* A golfer walled in can turn round and chip out backwards; the clamp only ever existed so
// a held arrow could not spin past the hole, and at 180 it still cannot - it stops at straight back.
const AIM_LIMIT_DEG = 180;
// PRESS-AND-HOLD, ACCELERATING. It used to be a flat 8 taps a second after a 400 ms delay, which
// is the worst of both: too fast to place the aim by holding, too slow to cross the arc. It now
// starts at 4 a second - slow enough that letting go on the step you want is easy - and ramps to
// 16 a second over a second of holding, so a full sweep of the aim arc still takes about 5 s and
// a walk from the driver to the lob wedge about 1.5 s.
const HOLD_DELAY_MS = 400;       // press-and-hold before auto-repeat
const HOLD_SLOW_MS = 250;        // the first repeats: 4 a second
const HOLD_FAST_MS = 62;         // the fastest it gets: 16 a second
const HOLD_RAMP_MS = 1000;       // how long it takes to get there
const DEG = Math.PI / 180;

/** THE GAP BETWEEN THE THIRD TAP AND THE BALL LEAVING THE CLUB, ms. MEASURED off the reference at
 *  60 fps: tap, ~0.25 s of stillness, a ~0.6 s golfer swing animation, then the ball moves. Clip 3
 *  is the clean sample (no camera move in the way): tap at frame 799, ball away at 850 = 0.85 s. */
// THE GOLFER'S SWING, MEASURED (see _frame for the frame-by-frame trace). Relative to the third
// tap: nothing moves at all for 265 ms, then four sprites over ~85 ms, then the finish pose held
// for the remaining ~500 ms until the ball leaves.
const POSE_STILL_MS = 265;
const POSE_BACK_MS = 40;
const POSE_THRU_MS = 45;
/** How long a ball that met a tree takes to fall from the point of contact to the ground. */
const BLOCKED_FALL_MS = 420;
/** A putt longer than this (in feet) is followed by the camera, like a full shot is. Matt,
 *  2026-09-16: *"The camera needs to follow the ball on a long putt just like it does on regular
 *  shots."* Shorter ones keep the static frame the reference uses, which is what lets a player
 *  read the break they just played. */
const PUTT_FOLLOW_FT = 40;
const WINDUP_MS = 850;

/** THE OPENING FLYOVER (2026-09-06; REVERSED 2026-12-04, Matt: "Show the golfer, then move the camera
 *  to the landing zone"). The camera opens ON THE GOLFER, sits there a second, then travels up the
 *  hole to the green and STAYS there as a free look: a tap on the course, the aim or club buttons, or
 *  a swing bring it home, exactly like a look the player dragged. A tap DURING the move goes straight
 *  home. The lesson hole still ends at the golfer (its cards point at the ball). Held first and eased at BOTH ends: a
 *  move that starts at full speed is over before a player registers what they were shown, which
 *  is how the old 3D build's flyover managed to be invisible while playing correctly every time.
 *  A tap skips it, same as the flight. */
// 250 ms (2026-12-10, Matt: "The pause for when it goes to a new hole and before it moves to the landing zone of my
// shot is about a full second too long. Reduce that time by 75%"): was 1000.
const INTRO_HOLD_MS = 250;
const INTRO_MOVE_MS = 2600;
// The course map's first view: the course's own extent plus this much (`_renderCourseMap`).
const MAP_FIT_PAD_YD = 30;
// The course sign keeps this far from the golfer's ball (`_showCourseSign`).
const SIGN_CLEAR_PX = 60;
// The 100 % dot counts as on screen this far inside the clear band (`_keepDotInView`).
const DOT_VIEW_MARGIN_PX = 30;
const FOLLOW_MIN_MS = 450;
const FOLLOW_MS_PER_YD = 16;   // a follow glide's length per yard to go: its fastest frame stays near 3 yd   // the shortest glide when aim re-aims the camera near the end of its move (`_followAim`)
// AFTER EVERY SHOT TOO (2026-12-04, Matt: "It shows the ball stop rolling, then shows your guys there. But
// the camera should again move to the new landing zone automatically"): once the ball is at rest the
// camera eases to the golfer as before (POST_LOOK_WAIT_MS), holds on him (POST_LOOK_HOLD_MS), then makes
// the same move as the opening flyover to the next shot's 100 % dot. Not on a putt or near the pin.
// MUCH SHORTER (2026-12-10, Matt: "I hit my tee shot, the ball landed then stopped moving. The pause from that moment
// to when the screen starts moving again, to when it finally stops, is still WAY too long"): it was 0.5 s + 0.7 s +
// the 2.6 s move = 3.8 s from the ball stopping to the camera stopping. Now 0.15 + 0.15 + 1.3 = 1.6 s.
const POST_LOOK_WAIT_MS = 150;
const POST_LOOK_HOLD_MS = 150;
const POST_LOOK_MOVE_MS = 1300;
// The meter's logical drawing box, in CSS pixels. The canvas itself is backed at devicePixelRatio
// so the 3px band outline and the 13px tick numbers stay crisp on a phone.
/** THE LESSON'S CARETS, in CSS px. `CARET_GAP` is how far the apex stands off the thing it names
 *  (the band's outer rim, or the accuracy bar's lower edge), `CARET_LEN` how long the arrow is and
 *  `CARET_HALF` half its base. They are named here rather than buried in the draw call because the
 *  tick labels have to be pushed out by exactly `CARET_GAP + CARET_LEN` plus a little air whenever
 *  a caret is on the dial, or the 100 % caret lands on the "100". */
/** How long the LESSON waits after a shot comes to rest before it says anything. The ball reaches
 *  its rest position on the same frame `_settleShot` runs, and the camera eases in for ~245 ms
 *  after that, so a card fired immediately lands on a scene that is still moving. 700 ms is the
 *  beat the holed path already waits before showing its result card - one pause in the game, not
 *  two different ones. It gates only the coach; play is not slowed by it. */
const SETTLE_CARD_MS = 700;

// THE WATER BEAT, in milliseconds. Matt, 2026-09-11: *"When you land in the water, the ball doesn't
// go IN the water. It stops and slowly moves to the drop zone. The ball needs to go underwater.
// This can mean just disappearing. It should not be visible until after the camera moves to the
// drop zone. Then it can reappear as if it was dropped."*
//
// Four beats, and the ORDER is the whole point - the ball must be out of sight before anything
// moves, or the player watches it slide across dry land again:
//
//   WATER_HOLD_MS     it sits on the surface where it went in, still visible.
//   WATER_RIPPLE_MS   it is gone; three rings spread from the splash point (render.js).
//   (the prompt)      which drop? - and the ball stays hidden for as long as that takes.
//   WATER_REVEAL_MS   the camera has arrived; the ball drops back in from a yard and a half up.
//
// The camera move itself is not timed here: `_aimCamera(false)` already eases toward wherever
// `this.ball` is at 0.18 a frame, which covers the gap in about 300 ms, so the reveal simply waits
// for the ball to be near the middle of the frame rather than racing a second clock against it.
// IT SINKS, AND YOU SEE IT GO (2026-12-05, Matt: "It should sink in the water. But it's gotta show me that it
// actually went in"). The camera comes in on the ball (WATER_VIEW_W_YDS across, centred on it); the ball sits in
// the water WATER_HOLD_MS, sinks over WATER_SINK_MS (smaller and fading into the water, the rings spreading),
// and the rings run on WATER_AFTER_MS before the question. Was 250 ms visible then gone, about a second in all.
const WATER_HOLD_MS = 700;
const WATER_SINK_MS = 900;
const WATER_AFTER_MS = 450;
const WATER_RIPPLE_MS = WATER_SINK_MS + WATER_AFTER_MS;
const WATER_VIEW_W_YDS = 40;
const WATER_REVEAL_MS = 220;
const WATER_MOVE_MS = 450;
/** THE WATER PROMPT WAITS FOR THE PLAYER (2026-12-04, Matt: "yes"). It used to take "before the
 *  water" on its own after 8 s with nothing on screen counting down (a screen test-play agent). The
 *  choice is the player's and nothing in a round needs a deadline, so it now waits for a tap. A
 *  round left on the prompt is saved as it was before the splash (nothing is saved during the beat). */
const CARET_GAP = 3;
/** Within this many yards of the pin the camera comes down to the green's zoom, on any ground (2026-12-04). */
const NEAR_PIN_ZOOM_YD = 12;
// The putting view (`_puttFrame`): yards kept round the ball for the golfer, and the widest view.
const PUTT_GOLFER_PAD_YD = 3.5;
const PUTT_VIEW_MAX_YDS = 95;
const PUTT_COLLAR_PAD_YD = 2.5;
// SHORT CHIPS ARE FRAMED LIKE PUTTS (2026-12-21, Matt: "if i'm barely off the green and need to chip it to like 50% ...
// the camera should be more zoomed in than a regular shot from the tee box ... it feels far away for these shots"):
// off the green within CHIP_ZOOM_YD of the pin, the view is `_puttFrame` (golfer, ball, whole green, and hole, clear of
// the HUD) with the hole padded CHIP_PIN_PAD_YD for the run-out instead of the whole green, whenever that is closer than
// the full-shot view; the look after the shot is skipped (it is all on screen).
const CHIP_ZOOM_YD = 45;
const CHIP_PIN_PAD_YD = 8;   // the collar drawn round the green shows too
// The ball marker (`_ballOverHud`) keeps its circle this far clear of a HUD box.
const MARK_CLEAR_PX = 12;
const CARET_LEN = 11;
const CARET_HALF = 5.5;
/** How close (in radians of the dial) a caret has to be to a tick before that tick's LABEL steps
 *  out of its way. `CARET_HALF` is 5.5 px at the caret's base radius of ~68, which is 0.081 rad
 *  of half-width; 0.16 rad is that plus the label's own half-width, so a caret and a number are
 *  never asked to share the same spot and nothing else on the dial moves. */
const CARET_NEAR = 0.16;
const METER_W = 164;
const METER_H = 160;

/** Put this game's stylesheet in the page, and CALL BACK WHEN IT HAS ACTUALLY APPLIED.
 *
 *  THE CALLBACK IS THE POINT (2026-09-10). A `<link>` in the head loads ASYNCHRONOUSLY, so the
 *  first `_fit()` runs against a root that has none of its own rules yet. Measured, at the moment
 *  of that first fit: `overflow-y` reads `visible` instead of `hidden`, so the setup screen's full
 *  content spills out of the collapsed root and the PAGE measures 3,053 px tall against a 950 px
 *  viewport. `_fit` reads that as "the page overflows by 2,103" and hands it all back, which
 *  floors the game at its 320 px minimum: 320 px of game under a 98 px top bar is 44 % of the
 *  screen - the shape of the strip two people reported.
 *
 *  Nothing about a stylesheet arriving changes the CONTAINER's size, so the ResizeObserver in the
 *  constructor cannot see it. This callback is the path back to the truth. */
function ensureCSS(onReady) {
  const href = new URL('../css/golf.css', import.meta.url).href;
  const done = () => { try { onReady && onReady(); } catch { /* a re-fit is best effort */ } };
  const existing = document.querySelector(`link[href="${href}"]`);
  if (existing) {
    // A second mount: usually applied already, but a mount DURING the first load is possible.
    if (existing.sheet) done();
    else existing.addEventListener('load', done, { once: true });
    return;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  // An error gets the callback too: a game that cannot load its CSS should still be measured
  // against the truth rather than left on a floor reading taken mid-flight.
  link.addEventListener('load', done, { once: true });
  link.addEventListener('error', done, { once: true });
  document.head.appendChild(link);
}

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null') || {};
    return { lastCourse: COURSES[0].id, lastRound: 'quick3', ...s };
  } catch { return { lastCourse: COURSES[0].id, lastRound: 'quick3' }; }
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* best effort */ }
}

// =================================================================================================
// THE MID-ROUND SAVE (2026-09-09). THE LAW: a round in progress is real, unrecreatable work, and
// until this landed there was NO snapshot at all - `gamehub.golf.v1` held the last course, round
// and length and nothing else, so closing the app on the fifteenth hole of an eighteen destroyed
// the whole round. The two exits asked first; being killed by iOS, which on a phone is routine,
// did not ask anything.
//
// ONE KEY, NOT TWO. Root CLAUDE.md names this: *"Do not mint `gamehub.golf.save.v1`."* The save is
// a `save` FIELD on the settings object. (That instruction's stated reason - that the key "already
// holds the round" - was wrong when it was written; it held settings. The instruction was right
// anyway, so it stands with a corrected reason: one key per game is this repo's convention and a
// second one is a second thing to migrate, back up and reason about for ever. Rule 9.)
//
// WHAT IS DELIBERATELY NOT IN IT, both departures from the handoff's list, both narrowing:
//   * `recorded` / `newBest`. A save exists ONLY while a round is unrecorded - `_recordRound`
//     clears it on success - so a stored `recorded: true` would be a state this code can never be
//     in. Storing a flag whose only legal value is false is an invitation to restore into a round
//     the player has already been paid for.
//   * `tutorialRun`, and practice holes generally. A practice hole is ONE UNSCORED HOLE: it writes
//     no round best, its hole record is written the moment it is holed, and `_roundAtStake()`
//     already refuses to stop the player for one. There is nothing to lose, so there is nothing to
//     save, and every line not written here is a line that cannot restore a round wrong.
//
// A HALF-WRITTEN SAVE MUST BE UNUSABLE RATHER THAN WRONG (rule 4 of the handoff, and the reason
// `readSave` validates every field rather than trusting the shape). A save that restores a round
// into a subtly wrong state is worse than no save at all, because nobody notices until the score
// is stored - and a stored best only ever improves (THE LAW rule 2), so a wrong one is permanent.
// =================================================================================================

/** The round in progress, or null. `validateSave` (golf/js/save.js) is the gate and is its own
 *  pure module so it can be hammered headlessly - see its header for why a half-written save has
 *  to be UNUSABLE rather than repaired. */
function readSave() {
  try { return validateSave(loadSettings().save, COURSES, ROUNDS); } catch { return null; }
}

/** Write (or clear, with `null`) the save. Verified by fresh re-read - rule 6 - and it returns
 *  whether the bytes are actually on disk, because `_quit` uses that to decide whether leaving
 *  still needs a warning. A save that silently failed to write is the exact case the warning is
 *  for. */
function writeSave(sv) {
  try {
    const s = loadSettings();
    if (sv) s.save = sv; else delete s.save;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    const back = loadSettings().save;
    const ok = sv ? !!(back && back.v === SAVE_V && back.pos === sv.pos
      && back.shotN === sv.shotN && back.roundId === sv.roundId) : !back;
    if (!ok) console.error('[golf] the mid-round save did not land', { wrote: sv, read: back });
    return ok;
  } catch (e) {
    console.error('[golf] writing the mid-round save FAILED', e);
    return false;
  }
}

/** Club-head art, drawn BIG enough to fill its tile.
 *
 *  The reference's club tile is mostly picture: a large club head across most of the tile's width
 *  with the name in big type beneath it. Ours was a 34x22 thumbnail floating in a box more than
 *  twice its size - Matt: "the club image and the club name 'driver' take up less than half of the
 *  space the box takes up. fix it by filling the box." */

class GolfGame {
  constructor(container) {
    this.container = container;
    this.settings = loadSettings();
    this.course = courseById(this.settings.lastCourse);
    this.destroyed = false;
    this.listeners = [];
    this.raf = 0;

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'gf-root';
    this.inHub = !!container.closest('.hub-game');
    // FULL BLEED IN THE HUB (2026-11-16, Matt: "why isn't it full screen? ... No other game does"): fixed to
    // the viewport like Darts, under the hub's floating back pill; `_fitInsets` keeps the HUD and setup
    // clear of the pill and the home indicator by MEASUREMENT.
    if (this.inHub) this.rootEl.classList.add('gf-full');
    // Admin devices only (2026-12-15 test-play): CSS fixes in golf.css are scoped under this class.
    if (admFix()) this.rootEl.classList.add('gf-adm');
    // THE TOP PAD AND THE BOTTOM SAFE AREA ARE BOTH MEASURED IN `_fit()`, not assumed here.
    // This used to be a flat `--gf-top-pad: 46px` in the hub, on the grounds that "the hub's
    // floating back button lives in the top-left, so the HUD's own top row moves down out from
    // under it". Measured 2026-09-09 in the real hub at 393x852: the back pill runs 54..89 and the
    // game area starts at 98 - it sits ABOVE the game with 9 px to spare and has never overlapped
    // it. So 46 px of a 714 px game area was reserved for nothing. See `_fitInsets`.
    container.appendChild(this.rootEl);

    this.offViewport = onViewportResize(() => this._fit());
    // A ResizeObserver, not just the viewport hook: the hub mounts this element and THEN applies
    // its own chrome, so the first measurement in this constructor is taken before the game has
    // been pushed down the page and is wrong by exactly the height of that chrome. Nothing
    // resizes the window afterwards, so without a real correction path the game stays 136px too
    // tall with its whole control cluster below the fold - measured, in the hub, at both phone
    // heights, before this was here. The observer is that path (docs/BUILDING-A-GAME.md: "if you
    // paint before the data has arrived, name the path back to the truth").
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this._fit());
      this.ro.observe(container);
      if (container.parentElement) this.ro.observe(container.parentElement);
    }
    // THE APP COMING BACK IS A RE-MEASURE (2026-09-09). A phone that changes the viewport while
    // this page is not on screen - leaving Android split-screen, unfolding a foldable, dismissing
    // the keyboard, an app-switcher animation - does not always deliver a resize this game can act
    // on, and nothing else here re-measures. See `_fit`'s underfill guard for the report.
    // A SWING NEVER RUNS ON WHILE NOBODY CAN SEE IT (2026-12-04, the screen test-play agent): hiding the
    // app, or the sideways cover, mid-backswing let the needle run out and fire at the worst accuracy,
    // and the stroke counted. Hidden = the live swing goes back to address, no stroke (as Pause does).
    this._onVis = () => { if (document.visibilityState === 'visible') this._fit(); else this.cancelLiveSwing(); };
    document.addEventListener('visibilitychange', this._onVis);
    this._renderSetup();
    this._fit();
    requestAnimationFrame(() => this._fit());
    // ONLINE CHALLENGES (2026-11-10): a tapped launcher bubble, notification or Multiplayer-screen
    // row names a match ('open'), or a person to challenge ('pick'), golf/js/alert.js.
    import('./alert.js').then((A) => {
      const o = A.takeOpen();
      if (!o || this.destroyed || instance !== this) return;
      if (o.kind === 'pick') this._mpOpenPick(o.them); else this._mpOpen(o.id);
    }).catch(() => {});
  }

  // ---------------------------------------------------------------- listeners ----
  _on(el, type, fn, opts) {
    el.addEventListener(type, fn, opts);
    this.listeners.push([el, type, fn, opts]);
  }
  _offAll() {
    for (const [el, type, fn, opts] of this.listeners) el.removeEventListener(type, fn, opts);
    this.listeners.length = 0;
  }

  // ---------------------------------------------------------------- fit ----
  /** Size the root to the space it actually has, BY MEASUREMENT, never a bare 100dvh.
   *
   *  The hub wraps an immersive game in ~98px of top chrome for its floating back button plus a
   *  gap below, so a game that asks for the whole viewport is that much too tall the moment it is
   *  mounted - the exact way an immersive game once shipped 138px over with its controls below the fold
   *  (docs/BUILDING-A-GAME.md, Part 3). Measuring the host covers standalone and the hub with one
   *  rule and no host-specific constant.
   *
   *  THE PROBE IS THE POINT. The root is collapsed to 1px first, so what is read back is the
   *  space everything ELSE occupies rather than a number this game's own height is already
   *  polluting - and the gap BELOW is measured the same way rather than by guessing which
   *  ancestor owns the padding (it is not `parentElement`; in the hub it belongs to `.hub-main`).
   *  With the page collapsed it also cannot be scrolled, which is what makes the viewport-relative
   *  `rect.top` trustworthy - it moves when the page is scrolled, and the page is scrolled BECAUSE
   *  of the overflow being removed. */
  _fit() {
    if (this.destroyed || !this.rootEl) return;
    this._tcRect = null;
    const el = this.rootEl;
    const prev = el.style.height;
    // TWO YARDSTICKS FOR ONE VIEWPORT (2026-09-09). TP: *"it's messed up for me"* - a screenshot
    // with golf drawn into the top 40 % of the screen and the hub's background below it. Measured
    // off that screenshot, and the answer is the same at every plausible device pixel ratio, which
    // is what makes it a finding rather than a guess: golf's bottom edge sat exactly where `_fit`
    // puts it if `window.innerHeight` had reported about HALF the real viewport. 51 % at DPR 2,
    // 51 % at 2.5, 51 % at 3. Half a viewport is what Android split-screen gives you, and a
    // foldable's cover screen is near enough.
    //
    // `innerHeight` and the documentElement's `clientHeight` are two readings of the same layout
    // viewport, taken through different paths, so one can be stale while the other is not. Taking
    // the LARGER is the safe direction: too small is what the report looks like (a game in a strip
    // with dead space under it), and too large is corrected on the very next line, where the page's
    // own overflow is measured and given straight back.
    const vh = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0) || 720;

    if (el.classList.contains('gf-full')) {
      // Fixed to the viewport: the whole screen is ours, no probe needed.
      const hf = Math.max(320, Math.round(vh));
      el.style.height = `${hf}px`;
      this._fitInsets();
      if (`${hf}px` === prev) return;
      if (this.canvas) this._sizeCanvas();
      // Re-sized rows are repainted at their new size, as below (a thumbnail painted at the old size stretched).
      if (this.stripEl && this.stripEl.isConnected) {
        this._sizeStripRows();
        for (const cv of this.stripEl.querySelectorAll('[data-hole-art]')) delete cv.dataset.painted;
        this._paintHoleStrip(this.stripEl);
      }
      return;
    }

    // Pass 1: collapse ourselves and read where our top actually sits. With the game at zero the
    // page cannot be scrolled by our own overflow, which is what makes this viewport-relative
    // reading trustworthy.
    el.style.height = '0px';
    const top = el.getBoundingClientRect().top;

    // Pass 2: take everything from there to the bottom of the viewport, then measure how far the
    // PAGE overflows and give exactly that much back. This is the only formulation that does not
    // have to know who owns the gap underneath - in the hub it belongs to `.hub-main`, two levels
    // up, and a standalone page's own `min-height: 100vh` wrapper makes "how tall is the document
    // with the game collapsed" answer the wrong question entirely (it reads as a full viewport of
    // chrome and collapses the game to its floor).
    let h = Math.max(320, Math.round(vh - top));
    el.style.height = `${h}px`;
    const over = Math.round(document.documentElement.scrollHeight - vh);
    if (over > 0) { h = Math.max(320, h - over); el.style.height = `${h}px`; }

    // BEFORE the no-op early return below: the insets depend on where we ended up on the page, not
    // on whether our own height changed, and a rotation can move the chrome without resizing us.
    this._fitInsets();

    // THE UNDERFILL GUARD, the backstop to the two yardsticks above. If BOTH readings are short -
    // a layout that has not settled, an app-switcher animation still running - nothing here can
    // tell, so instead of trying to detect the lie we simply ask again shortly. One burst per
    // episode, spread over a second and a half rather than chained frame to frame (four frames are
    // over in 64 ms, shorter than the animation this is trying to survive), re-armed only once the
    // fill comes good. Measured fill at six viewport sizes is 95-96 %, so 88 % sits comfortably
    // below anything legitimate - the gap is the bottom safe area.
    const fill = (top + h) / Math.max(1, vh);
    if (fill < 0.88) {
      if (!this._underfill) {
        this._underfill = 1;
        const again = () => { if (!this.destroyed) this._fit(); };
        requestAnimationFrame(again);
        setTimeout(again, 250);
        setTimeout(again, 750);
        setTimeout(again, 1500);
      }
    } else {
      this._underfill = 0;
    }

    // Setting our own height resizes us, and the ResizeObserver watches for exactly that - so a
    // no-op must stay a no-op or the two chase each other for ever.
    if (`${h}px` === prev) return;
    if (this.canvas) this._sizeCanvas();
    // The setup screen's hole rows are sized by MEASUREMENT, so a rotation has to re-measure them
    // or every row keeps the height it was given in the old orientation. The canvases are then
    // repainted at their new size - `_stripCache` is keyed by size, so the old thumbnails are kept
    // rather than thrown away, and rotating back is free.
    if (this.stripEl && this.stripEl.isConnected) {
      this._sizeStripRows();
      for (const cv of this.stripEl.querySelectorAll('[data-hole-art]')) delete cv.dataset.painted;
      this._paintHoleStrip(this.stripEl);
    }
  }

  /** HOW MUCH ROOM THE HOST'S OWN CHROME ACTUALLY TAKES, measured every fit.
   *
   *  Matt, with a screenshot of the live game beside an edit of his own: *"I moved the HUD higher
   *  up and lower on the screen, creating more room for the golfer."* He was pointing at two
   *  paddings that were each guarding against something that is not there:
   *
   *  **The top.** `--gf-top-pad` was a flat 46 px whenever the game was mounted in the hub, to
   *  keep the HUD out from under the floating back pill. Measured in the real hub at 393x852: the
   *  pill runs 54..89 and the game area starts at 98. It is ABOVE the game with 9 px clear, and a
   *  scan of every positioned element outside the game found NOTHING overlapping it at either
   *  phone height. The pad is measured now, so it is 0 when the pill is clear and exactly enough
   *  when it is not - and it cannot go stale the next time the hub's chrome moves.
   *
   *  **The bottom.** Every bottom inset added `env(safe-area-inset-bottom)`. That is a VIEWPORT
   *  inset, not an element one, so it is the same number wherever the element sits - and in the
   *  hub the game already stops 40 px above the viewport bottom, so the home indicator was being
   *  paid for twice. `--gf-gap-b` is how far our own bottom edge already sits above the viewport,
   *  and the CSS subtracts it from the inset, floored at zero. Standalone the game is full bleed,
   *  the gap is 0, and the safe area is honoured in full exactly as before. */
  _fitInsets() {
    const el = this.rootEl;
    const r = el.getBoundingClientRect();
    // The hub's back pill is the only thing that has ever sat over this game. Asking for it by
    // name is a reach into the host, which is why it is a MEASUREMENT and not a constant: if it
    // is absent, hidden or clear of us, the pad is simply 0.
    let pad = 0;
    if (this.inHub) {
      const back = document.querySelector('.hub-back');
      if (back && !back.hidden && back.offsetParent !== null) {
        const b = back.getBoundingClientRect();
        // Only when it genuinely reaches into us, and only by as much as it does, plus a little air.
        if (b.bottom > r.top && b.right > r.left && b.left < r.right) pad = Math.ceil(b.bottom - r.top) + 6;
      }
    }
    el.style.setProperty('--gf-top-pad', `${Math.max(0, pad)}px`);
    const vh = window.innerHeight || 720;
    el.style.setProperty('--gf-gap-b', `${Math.max(0, Math.round(vh - r.bottom))}px`);
  }

  _sizeCanvas() {
    const r = this.rootEl.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // A zero-size canvas means the flex/layout has not settled: retry next frame rather than
    // building a camera against a 0x0 view (docs/BUILDING-A-GAME.md, "the .hub-game height trap").
    if (r.width < 8 || r.height < 8) { requestAnimationFrame(() => this._sizeCanvas()); return; }
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.dpr = dpr;
    this.meter.width = Math.round(METER_W * dpr);
    this.meter.height = Math.round(METER_H * dpr);
    this.meter.style.width = `${METER_W}px`;
    this.meter.style.height = `${METER_H}px`;
    this.mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.hole) {
      this.cam = makeCamera(this.hole, r.width, r.height);
      this._aimCamera(true);
    }
  }

  // ---------------------------------------------------------------- setup ----
  /** ONE setup screen, and it now asks in Matt's own order (2026-09-05): *"I want 3 modes: 3 hole,
   *  9 hole, and 18 hole. That's the first selection. Then the second selection should be the
   *  course. If I chose 3 holes, each course should be broken into 6 options of 3 holes."*
   *
   *  It is still ONE screen rather than three, which is the constraint that has held since there
   *  were two courses of eighteen: length chips, then course chips, then the sets - each row swaps
   *  what is under it in place, so the whole choice is visible at once and nothing is a tap deeper
   *  than it needs to be. On a phone, three screens before a ball is struck is where a game gets
   *  closed.
   *
   *  With 18 selected there is exactly one set, so its row is a single wide button rather than a
   *  grid of one - a chooser with one option is not a choice and should not look like one. */
  _renderSetup(tab) {
    this._xlLeave();
    if (tab) this._tab = tab;
    this._setMpBack(null);
    this._mpLeave();
    this._stopLoop();
    this.hole = null;
    this.rootEl.innerHTML = '';
    const c = this.course;
    // Only the lengths THIS course can actually be played at. A nine-hole course has no back nine
    // and no eighteen, and a remembered mode from an eighteen-hole course must not survive the
    // switch to one - it would leave the screen offering an empty round.
    const modes = modesForCourse(c);
    const mode = modes.includes(this.settings.lastMode || 3) ? (this.settings.lastMode || 3) : modes[0];
    const rounds = roundsForCourse(c, mode);
    // THE LADDER. Everything below is derived from the player's own record - see progress.js for
    // why none of it is stored separately.
    const gf = this._gf();
    // With the ladder off (progress.js ALL_UNLOCKED) the lesson is offered, never required.
    const tutDone = tutorialDone(gf);
    const needTutorial = !ALL_UNLOCKED && !tutDone;
    const ladder = ladderProgress(c, gf);
    // A course still in TESTING is hidden outright; one that is merely not open yet is SHOWN and
    // locked, because a ladder you cannot see is not a ladder. Matt's own rule for Skeeball's
    // machines, and the same reading here.
    const courses = COURSES.filter((k) => this._isDev() || !this._courseTesting(k.id));
    // THE ROUND YOU LEFT, offered before anything else on the screen. `resume` has been sitting in
    // strings.js unused since the setup screen was written - it was named for this and never had
    // anything to call it.
    const sv = readSave();
    // The hole it will actually RESUME ON, which is not always `pos`: a save taken with the hole's
    // result card up has that hole already scored, and `_resumeSaved` steps past it. A button that
    // said "hole 1 of 3" and then opened hole 2 would be a small lie on the one screen a returning
    // player uses to decide whether this is even their round.
    const svNext = resumePos(sv);
    // The hole's own NUMBER (2026-12-03 review: "Bay Club 7-9, hole 1 of 3" was hole 7).
    const svHole = sv ? sv.course.holes[sv.holeIdxs[Math.min(svNext, sv.holeIdxs.length - 1)]] : null;
    const svLine = sv ? t('resume_where', {
      course: t(`course_${sv.course.id}`),
      range: roundRange(sv.round),
      n: svHole ? svHole.n : svNext + 1,
      all: sv.holeIdxs.length,
    }) : '';
    // THE SETUP SCREEN, REBUILT (2026-12-03, Matt: "YIKES this screen is terrible ... ugly and confusing";
    // "I do not like the orange and green theme ... It's not like other games we have"): the house
    // shape (Darts, Pool, Flick Soccer): Online | Solo, then ONE card: the course, the length, the
    // set (when there is more than one), the chosen holes as pictures with their par and yards, and
    // one Play button. A set is CHOSEN, then played (it used to start on the tap).
    const okRound = (r) => roundState(c, r.id, gf).unlocked;
    const sel = rounds.find((r) => r.id === this.settings.lastRound && okRound(r)) || rounds.find(okRound) || rounds[0];
    const selIdxs = sel ? roundHoles(c, sel.id) : [];
    const selPar = sel ? roundPar(c, sel.id) : 0;
    const selYds = selIdxs.reduce((a, i) => a + (c.holes[i] ? c.holes[i].cardYards : 0), 0);
    const selBest = sel ? this._bestText(roundKey(c, sel.id), selPar) : '';
    const el = document.createElement('div');
    el.className = 'gf-setup gf-setup2';
    el.innerHTML = `
      <div class="gf-sheet">
        <div class="gf-sheet__head">
          ${needTutorial ? '<span></span>' : `<button type="button" class="gf-btn gf-help" data-role="tutorial" aria-label="${esc(t('tutorial'))}"><span>?</span></button>`}
          <h1 class="gf-sheet__title">${esc(t('title'))}</h1><span></span>
        </div>
        ${sv ? `<button type="button" class="gf-btn gf-resume" data-role="resume">
          <span>${esc(t('resume'))}</span><small>${esc(svLine)}</small></button>` : ''}
        <div class="gf-seg gf-courseseg${courses.length > 3 ? ' is-many' : ''}" role="group">
          ${courses.map((k) => {
    const open = this._courseOpen(k.id);
    return `<button type="button" class="gf-btn gf-chip${k.id === c.id ? ' is-on' : ''}${open ? '' : ' is-locked'}"
            data-course="${esc(k.id)}"${open ? '' : ' disabled'} aria-pressed="${k.id === c.id}"
            aria-label="${esc(open ? t(`course_${k.id}`) : `${t(`course_${k.id}`)}, ${t('lock_course')}`)}"><span>${esc(t(`course_${k.id}`))}</span></button>`;
  }).join('')}
        </div>
        <div class="gf-seg gf-modepick" role="group">
          ${modes.map((m) => {
    const open = modeUnlocked(c, m, gf);
    return `<button type="button" class="gf-btn gf-chip${m === mode ? ' is-on' : ''}${open ? '' : ' is-locked'}"
            data-mode="${m}" aria-pressed="${m === mode}"
            aria-label="${esc(open ? t('mode_holes', { n: m }) : `${t('mode_holes', { n: m })}, ${t('locked')}`)}"><span>${esc(t('mode_holes', { n: m }))}</span></button>`;
  }).join('')}
        </div>
        ${rounds.length > 1 ? `<div class="gf-rounds gf-rounds--${rounds.length}" role="group">
          ${rounds.map((r) => {
    const st = roundState(c, r.id, gf);
    const on = sel && r.id === sel.id;
    return `<button type="button" class="gf-btn gf-roundbtn${on ? ' is-on' : ''}${st.unlocked ? '' : ' is-locked'}"
            data-round="${esc(r.id)}"${st.unlocked ? '' : ' disabled'} aria-pressed="${!!on}"
            aria-label="${esc(st.unlocked ? t('holes_range', { range: roundRange(r) }) : `${t('holes_range', { range: roundRange(r) })}, ${this._lockText(st.need)}`)}">
            <span>${esc(roundRange(r))}</span><small>${esc(t('round_meta', { par: roundPar(c, r.id) }))}</small></button>`;
  }).join('')}
        </div>` : ''}
        <div class="gf-preview">
          ${this._holeStripHTML(c, selIdxs, 'gf-strip--setup').replace('<div class="gf-strip ', '<div data-role="strip" class="gf-strip ')}
          <div class="gf-preview__sum">${esc(t('setup_sum', { par: selPar, yds: Math.round(selYds).toLocaleString() }))}${/\d/.test(selBest) ? ` <b>${esc(selBest)}</b>` : ''}</div>
        </div>
        <button type="button" class="gf-btn gf-playbtn" data-role="play"${sel && okRound(sel) ? '' : ' disabled'}><span>${esc(t('play'))}</span></button>
        <div class="gf-setup__foot">
          ${c.load ? `<button type="button" class="gf-btn gf-quiet" data-role="map"><span>${esc(t('map_btn'))}</span></button>` : ''}
          ${needTutorial ? '' : `<button type="button" class="gf-btn gf-quiet" data-role="practice"><span>${esc(t('practice'))}</span></button>`}
          ${needTutorial ? '' : `<button type="button" class="gf-btn gf-quiet" data-role="board"><span>${esc(t('board'))}</span></button>`}
          ${needTutorial ? `<button type="button" class="gf-btn gf-quiet gf-tutbtn is-cta" data-role="tutorial"><span>${esc(t('tutorial_cta'))}</span></button>` : ''}
        </div>
        ${ALL_UNLOCKED ? '' : `<div class="gf-ladder">${esc(t('ladder_progress', ladder))}</div>`}
      </div>`;
    // THE TABS (2026-11-10, Darts' and Cup Pong's shape): Online first, then Solo = the card above.
    // Online holds the matches and Challenge (golf/js/mp-ui.js fillOnline).
    const tabs = document.createElement('div');
    tabs.className = 'gf-tabs gf-seg';
    tabs.setAttribute('role', 'group');
    tabs.innerHTML = `<button type="button" class="gf-btn gf-tab" data-gtab="online" aria-pressed="false"><span>${esc(t('tab_online'))}</span><b class="gf-tab-n" hidden></b></button>
      <button type="button" class="gf-btn gf-tab" data-gtab="solo" aria-pressed="true"><span>${esc(t('tab_solo'))}</span></button>`;
    el.prepend(tabs);
    const onlineBox = document.createElement('div');
    onlineBox.className = 'gf-online gf-offtab';
    onlineBox.dataset.role = 'online';
    onlineBox.innerHTML = `<p class="gf-mp-note">${esc(t('mp_loading'))}</p>`;
    el.appendChild(onlineBox);
    for (const b of tabs.querySelectorAll('[data-gtab]')) {
      this._on(b, 'click', () => { this._tab = b.dataset.gtab; this._showTab(b.dataset.gtab); });
    }
    this.rootEl.appendChild(el);
    this._showTab(this._tab || (ACTIVE_HINT ? 'online' : 'solo'), true);
    this._countOnline(onlineBox);
    const strip = el.querySelector('[data-role="strip"]');
    strip._gfMaxH = 190;
    strip._gfFit = true;
    this.stripEl = strip;
    this._paintHoleStrip(strip, { maxH: strip._gfMaxH, keep: true });
    for (const b of el.querySelectorAll('[data-mode]')) {
      this._on(b, 'click', () => {
        this.settings.lastMode = +b.dataset.mode;
        saveSettings(this.settings);
        this._renderSetup();
      });
    }
    for (const b of el.querySelectorAll('[data-course]')) {
      this._on(b, 'click', () => {
        this.course = courseById(b.dataset.course);
        this.settings.lastCourse = this.course.id;
        saveSettings(this.settings);
        ensureCourse(this.course).catch(() => {});   // picked: fetch it now (Bay Club), so Play is quick
        this._renderSetup();
      });
    }
    const resume = el.querySelector('[data-role="resume"]');
    if (resume) this._on(resume, 'click', () => { if (!this._resumeSaved()) this._renderSetup(); });
    for (const b of el.querySelectorAll('[data-round]')) {
      this._on(b, 'click', () => {
        this.settings.lastRound = b.dataset.round;
        saveSettings(this.settings);
        this._renderSetup();
      });
    }
    const play = el.querySelector('[data-role="play"]');
    if (play && sel) this._on(play, 'click', () => this._askDiscard(() => this._startRound(sel.id)));
    // PRACTICE IS HIDDEN UNTIL THE TUTORIAL IS DONE (ladder on only), because before it there is
    // nothing to practise.
    const prac = el.querySelector('[data-role="practice"]');
    if (prac) this._on(prac, 'click', () => this._askDiscard(() => this._renderHoleSelect()));
    // THE BOARD DOES NOT DISCARD A SAVED ROUND: it is a screen you look at and close.
    const board = el.querySelector('[data-role="board"]');
    if (board) this._on(board, 'click', () => this._openBoard());
    const mapBtn = el.querySelector('[data-role="map"]');
    if (mapBtn) this._on(mapBtn, 'click', () => this._renderCourseMap());
    // A hole's picture opens the Map on that hole (a course on one map).
    if (c.load) {
      for (const cvh of el.querySelectorAll('[data-hole-art]')) {
        cvh.setAttribute('role', 'button');
        this._on(cvh, 'click', () => this._renderCourseMap({ hole: +cvh.dataset.holeArt }));
      }
    }
    this._on(el.querySelector('[data-role="tutorial"]'), 'click',
      () => this._askDiscard(() => this._startTutorial()));
  }

  /** THE PLAYER'S OWN GOLF RECORD, read fresh every time the setup screen is drawn.
   *
   *  It is not cached on the instance on purpose: stats sync in the background (`stats-net.js`
   *  mirrors and merges on every hub load), so a player who shot par on their other phone should
   *  find the next set open the next time they look at this screen, not the next time they restart
   *  the game. Reading it costs one localStorage parse. */
  _gf() { try { return gfOf(loadStats()); } catch { return {}; } }

  /** IS THIS COURSE PLAYABLE AT ALL? The code default, with the admin's overrides ON TOP - never
   *  replacing it, which is the rule `js/admin-config.js`'s own header states for every switch it
   *  owns and the reason a missing, stale or unreachable config leaves the game behaving exactly as
   *  the code says.
   *
   *  `courseTestingOverride`, NOT `isCourseTesting`, AND THE DIFFERENCE IS THE WHOLE BUG.
   *  `resolveCourseTesting` returns TRUE when nothing has been written ("Missing key -> testing"),
   *  which was right in 2026-09-03: golf was a placeholder with no code-side course default at all,
   *  so testing was the only safe answer. It is wrong now that `progress.js` carries
   *  `COURSE_OPEN_BY_DEFAULT` - it would make the code default unreachable and hide ALL THREE
   *  courses from everyone, which is exactly what it did the first time this screen was driven in a
   *  browser (measured: the course picker rendered zero chips). Two switches for one decision is
   *  how a game ends up shipped hidden by accident, and this is that failure in miniature. The
   *  OVERRIDE reader returns null when nothing is set, so an absent config changes nothing. */
  _courseTesting(courseId) {
    // Admin only, unless THIS player is one of its testers (Admin > Golf > the course).
    return this._courseAdminOnly(courseId) && !this._courseTester(courseId, this._myCode());
  }

  /** Admin only for everyone (testers aside). An explicit override always wins; with none set, a course
   *  listed in COURSE_ADMIN_ONLY_BY_DEFAULT (progress.js) is hidden, and every other course is not. */
  _courseAdminOnly(courseId) {
    const o = courseTestingOverride(readCachedConfig(), courseId);
    return o == null ? courseAdminOnlyByDefault(courseId) : o === true;
  }

  /** Is `code` on this course's tester list (`golf/courses/<id>/allow`)? */
  _courseTester(courseId, code) {
    try { return resolveCourseAllowed(readCachedConfig(), courseId, code); } catch { return false; }
  }

  _myCode() { try { const p = loadProfile(); return (p && p.playerId) || ''; } catch { return ''; } }

  _courseOpen(courseId) {
    if (this._isDev()) return true;
    if (courseId === 'custom') return true;   // a Course Creator preview, on this page load only
    if (this._courseAdminOnly(courseId)) return this._courseTester(courseId, this._myCode());   // a tester plays it
    return courseOpenByDefault(courseId) || isCourseReleased(courseId);
  }

  _isDev() {
    // A dev NAME on an admin DEVICE (2026-10-29): the name alone opened every course to anyone who typed it.
    try { const p = loadProfile(); return isAdminDevice() && !!(p && isDevProfile(p.name)); } catch { return false; }
  }

  /** What one locked round is waiting on, in words. A lock with no reason is a dead end; this is
   *  what turns it into the next thing to go and do. */
  _lockText(need) {
    if (!need) return '';
    if (need.kind === 'tutorial') return t('lock_tutorial');
    const range = roundRange(need.roundId);
    return need.kind === 'par' ? t('lock_par', { range }) : t('lock_unlock', { range });
  }

  /** The setup screen's backdrop follows the course. It is chrome rather than course art, but a
   *  desert course behind a forest-green wash reads as the wrong game entirely. */
  /** Fetch `this.course` (rounds.js `ensureCourse`), showing "Loading", then run `then`. Offline: say
   *  so, with Back to the setup screen; the next pick tries again. */
  _waitForCourse(then) {
    const c = this.course;
    this._dropStripObs();
    this.rootEl.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'gf-setup';
    this._themeSetup(el);
    el.innerHTML = `<p class="gf-mp-note">${esc(t('mp_loading'))}</p>`;
    this.rootEl.appendChild(el);
    ensureCourse(c).then(() => { if (!this.destroyed && this.course === c) then(); }, (e) => {
      console.error('[golf] course failed to load', c.id, e);
      if (this.destroyed || this.course !== c) return;
      el.innerHTML = `<p class="gf-mp-note">${esc(t('mp_offline'))}</p>
        <button type="button" class="gf-btn" data-role="back"><span>${esc(t('back'))}</span></button>`;
      this._on(el.querySelector('[data-role="back"]'), 'click', () => this._renderSetup());
    });
  }

  _themeSetup(el) {
    const pal = paletteFor(this.course.theme);
    el.style.background = `linear-gradient(180deg, ${pal.setupA} 0%, ${pal.setupB} 100%)`;
  }

  /** EVERY HOLE, LEFT TO RIGHT (2026-09-08). Matt: *"get a photo of every hole, like the one that
   *  you have there, and line them up left to right so you can see every hole."*
   *
   *  It used to be ONE picture, of hole 1 - which on a screen whose whole job is choosing which
   *  three holes to play told you nothing about seventeen of them.
   *
   *  Each thumbnail comes from `buildMap`, the same builder the game plays on, so the strip can
   *  never show a course the game does not have. Two things make that affordable:
   *
   *  1. **THE BIG MAP IS DROPPED THE INSTANT IT IS DOWNSCALED.** `buildMap` rasterises at
   *     MAP_PPY (2.4 px/yd), so one hole is roughly 264 x 1128 px and eighteen of them would be
   *     about 21 MB of canvas held live for a menu. Only the thumbnail survives - about 10k px
   *     each - and it is what goes in the cache.
   *  2. **A HOLE IS ONLY BUILT WHEN IT SCROLLS INTO VIEW.** Five or so are visible at a time, so
   *     opening the screen pays for five rather than eighteen, and the rest arrive as the strip is
   *     dragged. `_stripCache` is keyed by course AND hole, so scrolling back, switching course
   *     and coming back, or re-rendering the screen are all free.
   *
   *  **AND IT NEVER LEAVES AN EMPTY BOX.** That is `docs/BUILDING-A-GAME.md`'s own rule - name what
   *  replaces a placeholder and when - and an unpainted canvas is exactly the "empty machine box"
   *  Skeeball shipped. The observer is the path back to the truth where there is one; where there
   *  is no `IntersectionObserver` at all, every hole is painted up front instead, because a picture
   *  that costs a moment beats a row of blank rectangles that never fill. */
  _paintHoleStrip(strip, opts = {}) {
    if (!strip) return;
    if (this.stripObs) { this.stripObs.disconnect(); this.stripObs = null; }
    if (!this._stripCache) this._stripCache = new Map();
    // `opts.course` + `opts.maxH`: the challenge card's strip (2026-11-16) - the chosen round's holes on
    // the chosen course, sized by `_sizeChStrip`, never by the setup screen's own measurement.
    const course = opts.course || this.course;
    const courseId = course.id;
    if (!opts.maxH && strip._gfMaxH) opts = { ...opts, maxH: strip._gfMaxH };
    // The pictures this phone kept from an earlier visit, read once per course version (before any is
    // painted, so a kept one is never drawn again). Usually a few milliseconds.
    const prefix = picPrefix(course);
    if (!this._picsRead) this._picsRead = new Map();
    if (prefix && !this._picsRead.has(prefix)) {
      const p = loadPics(prefix).catch(() => new Map()).then((m) => {
        for (const [k, bmp] of m) { const key = `${courseId}:${k}`; if (!this._stripCache.has(key)) this._stripCache.set(key, bmp); }
        p.done = true;
      });
      this._picsRead.set(prefix, p);
    }
    if (prefix && !this._picsRead.get(prefix).done) {
      this._picsRead.get(prefix).then(() => { if (!this.destroyed && strip.isConnected) this._paintHoleStrip(strip, opts); });
      return;
    }

    const paint = (cv) => {
      if (this.destroyed || !cv.isConnected || cv.dataset.painted) return;
      const r = cv.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return;
      const i = +cv.dataset.holeArt;
      const hole = course.holes[i];
      if (!hole) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.round(r.width * dpr); const H = Math.round(r.height * dpr);
      const key = `${courseId}:${i}:${W}x${H}`;
      // A course loaded only when picked: its pictures are drawn once it has arrived, unless this phone
      // kept them from an earlier visit (`pic-store.js`, 2026-12-10: they showed blank for about 1 s).
      if (!this._stripCache.has(key) && !courseReady(course)) {
        if (!strip._gfWait) {
          strip._gfWait = true;
          ensureCourse(course).then(() => { strip._gfWait = false; if (!this.destroyed && strip.isConnected) this._paintHoleStrip(strip, opts); }, () => { strip._gfWait = false; });
        }
        return;
      }
      cv.width = W;
      cv.height = H;
      const ctx = cv.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      const pal = paletteFor(course.theme);
      ctx.fillStyle = pal.heavyRough;
      ctx.fillRect(0, 0, cv.width, cv.height);

      let thumb = this._stripCache.get(key);
      if (!thumb) {
        const pic = ownPicture(hole);
        if (pic !== hole) {   // a course map's hole: drawn at about the size it is shown
          const b = pic.bounds;
          pic.picScale = Math.min(1, 1.5 * Math.min(cv.width / ((b.maxX - b.minX) * 2.4), cv.height / ((b.maxY - b.minY) * 2.4)));
        }
        const map = buildMap(pic, course.theme);
        // Fit the whole hole in, letterboxed on whichever axis has room to spare - the same rule
        // the single picture used, so a hole is never cropped and the shapes stay comparable.
        const sc = Math.min(cv.width / map.w, cv.height / map.h);
        thumb = document.createElement('canvas');
        thumb.width = Math.max(1, Math.round(map.w * sc));
        thumb.height = Math.max(1, Math.round(map.h * sc));
        const tctx = thumb.getContext('2d');
        tctx.imageSmoothingEnabled = false;
        tctx.drawImage(map.canvas, 0, 0, thumb.width, thumb.height);
        // `map` goes out of scope here and its ~264x1128 canvas with it. Holding it would be the
        // whole cost this cache exists to avoid.
        this._stripCache.set(key, thumb);
        savePic(prefix, `${i}:${cv.width}x${cv.height}`, thumb);
      }
      ctx.drawImage(thumb, (cv.width - thumb.width) / 2, (cv.height - thumb.height) / 2);
      // ITS NUMBER, top left (2026-12-03, the review: "The thumbnails have no numbers").
      {
        const fs = Math.round(Math.max(11, Math.min(15, cv.width / 3.2)) * dpr);
        ctx.font = `800 ${fs}px system-ui, -apple-system, sans-serif`;
        ctx.textBaseline = 'top'; ctx.textAlign = 'left';
        const txt = String(hole.n); const tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(12,18,8,.78)'; ctx.fillRect(0, 0, tw + fs * 0.6, fs * 1.25);
        ctx.fillStyle = '#ffffff'; ctx.fillText(txt, fs * 0.3, fs * 0.15);
      }
      cv.dataset.painted = '1';
    };

    const arts = [...strip.querySelectorAll('[data-hole-art]')];
    if (!opts.maxH) this.stripEl = strip;
    requestAnimationFrame(() => {
      if (this.destroyed || !strip.isConnected) return;
      if (opts.maxH) this._sizeChStrip(strip, opts.maxH); else this._sizeStripRows();
      // PAINTED A FEW PER FRAME, NEVER ALL AT ONCE. `buildMap` rasterises a whole hole (roughly
      // 264 x 1176 px on Pine Valley 1), and eighteen of those in one frame is a visible stall on
      // the frame the setup screen appears. Four a frame puts the first row up immediately and the
      // rest in under a hundred milliseconds, which reads as the screen drawing rather than as the
      // screen hanging.
      const chunk = (list) => {
        if (this.destroyed || !strip.isConnected || !list.length) return;
        // ONE a frame for a course on one big map (Bay Club): each picture is a big map's worth.
        for (const cv of list.splice(0, (opts.course || this.course).load ? 1 : 4)) paint(cv);
        if (list.length) requestAnimationFrame(() => chunk(list));
      };
      if (typeof IntersectionObserver !== 'function') { chunk([...arts]); return; }
      this.stripObs = new IntersectionObserver((entries) => {
        const due = [];
        for (const e of entries) if (e.isIntersecting) { due.push(e.target); this.stripObs.unobserve(e.target); }
        chunk(due);
      // THE ROOT IS THE VIEWPORT, NOT THE STRIP, since 2026-09-08: the strip does not scroll any
      // more (every hole is on screen at once), so a strip-rooted observer would simply fire for
      // all eighteen at load and the laziness would be worth nothing. Against the viewport it
      // still defers whatever is below the fold on a short phone, which is where it earns its
      // keep - and `_paintStripChunked` below is what stops the rest landing in one frame.
      }, { rootMargin: '120px' });
      for (const cv of arts) this.stripObs.observe(cv);
    });
  }

  /** EACH ROW'S HEIGHT IS MEASURED, NOT PICKED, AND THE SCREEN'S HEIGHT WINS.
   *
   *  Every tile's width is its own hole's aspect times the row height, so a row of nine fills the
   *  width at exactly one height: `(row width - the gaps) / the sum of that row's aspects`. That is
   *  what removes the letterboxing, and on a tall phone it is the answer.
   *
   *  **BUT THE SETUP SCREEN MUST NOT SCROLL** (Matt, 2026-09-08, with a screen recording: *"Look at
   *  the scroll. I do not want a scroll on these setup/golf landing pages"*). Measured on the
   *  shipped build: 0px of overflow at 393x852 and **82px at 390x664**, before the hub's own ~98px
   *  of chrome is taken off the top - which is the phone in the video.
   *
   *  So the width-filling height is a CEILING, not the answer. Everything else on the screen is
   *  measured first, and the strip gets what is left. When that is less than the rows want, they
   *  are scaled down together and the rows end a little short of the full width - a small margin
   *  down one side, which is a far smaller cost than a screen that scrolls, and the one Matt has
   *  now ruled on twice.
   *
   *  HOW "EVERYTHING ELSE" IS MEASURED: the rows are collapsed to zero and the screen's own
   *  `scrollHeight` is read. That counts the padding, the gaps and every sibling with no list of
   *  them to keep in step - the same reason `_fit()` collapses the root before measuring its top.
   *  It costs one forced reflow, once per render of a menu. */
  /** The challenge card's hole strip (2026-11-16, Matt: "I want to be able to see the 3 holes I'm
   *  selecting"): each row as tall as fills its width, at most `maxH`, then shrunk together by any
   *  overflow so the card never scrolls (44px floor). */
  _sizeChStrip(strip, maxH) {
    const rows = [...strip.querySelectorAll('.gf-strip__row')];
    const GAP = 4;
    const setup = strip.closest('.gf-setup');
    // THE SETUP CARD MUST FIT, AND ITS PICTURES MUST STAY PICTURES (2026-12-04, test-play: on a 360x640 phone the
    // Practice / Leaderboard row was 30 px off the screen and the holes were 10 px slivers). `_gfFit` strips: the
    // card first tightens itself (`is-tight`: smaller gaps and padding, text and 44 px targets kept), and when the
    // holes would still be under FIT_MIN_H tall it drops the picture strip (`is-nostrip`), keeping Par / yards.
    const prev = strip._gfFit && setup ? strip.closest('.gf-preview') : null;
    if (prev) strip.style.removeProperty('display');   // un-hide before `offsetParent` is read below
    // Online showing (the strip is hidden): lay the Solo card out for the measuring only, in the same frame, so the
    // fit never depends on which tab is up (the tabs stay where they are on both).
    const solo = prev && !strip.offsetParent ? [...setup.children].filter((k) => !k.classList.contains('gf-tabs')) : null;
    const offs = solo ? solo.map((k) => k.classList.contains('gf-offtab')) : null;
    if (solo) solo.forEach((k) => k.classList.toggle('gf-offtab', k.classList.contains('gf-online')));
    if (prev) { setup.classList.remove('is-tight', 'is-tighter'); prev.classList.remove('is-nostrip'); strip.style.removeProperty('display'); }
    const run = () => {
      const want = rows.map((row) => {
        const arts = [...row.querySelectorAll('[data-hole-art]')];
        let sum = 0;
        for (const cv of arts) sum += parseFloat(cv.style.getPropertyValue('--gf-ar')) || 0.33;
        return Math.min(maxH, (row.clientWidth - GAP * (arts.length - 1)) / Math.max(0.1, sum));
      });
      const apply = (k) => rows.forEach((row, j) => row.style.setProperty('--gf-strip-h', `${Math.max(44, Math.floor(want[j] * k))}px`));
      let k = 1;
      apply(k);
      if (!setup) return { over: 0, min: Infinity };
      // Re-measured after each shrink (a row's height moves the panel's own padding and the button with it):
      // three passes always settle it, measured at 360x724 where one pass left 2-6 px over (review 2026-11-16).
      const total = Math.max(1, want.reduce((a, v) => a + v, 0));
      for (let pass = 0; pass < 3; pass++) {
        const over = setup.scrollHeight - setup.clientHeight;
        if (over <= 0) break;
        k = Math.max(0, k - (over + 4) / total);
        apply(k);
      }
      return { over: setup.scrollHeight - setup.clientHeight, min: Math.min(...want.map((v) => Math.max(44, Math.floor(v * k)))) };
    };
    let r = run();
    if (prev) {
      const FIT_MIN_H = 90;
      const bad = () => r.over > 0 || r.min < FIT_MIN_H;
      if (bad()) { setup.classList.add('is-tight'); r = run(); }
      // Hidden inline, not by a class on the layout element (tools/test-game-conventions.mjs: decoration never hides layout).
      if (bad()) { prev.classList.add('is-nostrip'); strip.style.display = 'none'; r = run(); }
      if (r.over > 0) setup.classList.add('is-tighter');
    }
    if (solo) solo.forEach((k, i) => k.classList.toggle('gf-offtab', offs[i]));
  }

  /** The strip's rows for a list of hole indices on `course`, nine to a row. */
  _holeStripHTML(course, idxs, cls = '') {
    const rows = [];
    idxs.forEach((i, k) => { if (k % 9 === 0) rows.push([]); rows[rows.length - 1].push(i); });
    return `<div class="gf-strip ${cls}" role="group">${rows.map((row) => `<div class="gf-strip__row">
      ${row.map((i) => { const h = course.holes[i]; return h ? `<canvas class="gf-strip__hole" data-hole-art="${i}"
        style="--gf-ar:${holeAspect(h).toFixed(4)}" aria-label="${esc(t('hole_thumb', { n: h.n, par: h.par }))}"></canvas>` : ''; }).join('')}
    </div>`).join('')}</div>`;
  }

  _sizeStripRows() {
    const strip = this.stripEl;
    if (!strip || !strip.isConnected) return;
    if (strip._gfMaxH) { this._sizeChStrip(strip, strip._gfMaxH); return; }   // the setup card's chosen holes
    const setup = strip.closest('.gf-setup');
    const rows = [...strip.querySelectorAll('.gf-strip__row')];
    if (!rows.length) return;
    const GAP = 4;

    // What each row would need to fill the width exactly. This is the ideal, and the ceiling.
    const want = rows.map((row) => {
      const arts = [...row.querySelectorAll('[data-hole-art]')];
      const w = row.clientWidth;
      if (!arts.length || w < 8) return 0;
      let sum = 0;
      for (const cv of arts) sum += parseFloat(cv.style.getPropertyValue('--gf-ar')) || 0.33;
      return (w - GAP * (arts.length - 1)) / sum;
    });
    const wanted = want.reduce((a, v) => a + v, 0) + GAP * (rows.length - 1);

    let scale = 1;
    if (setup) {
      // WHY THIS SUMS THE SIBLINGS INSTEAD OF READING `scrollHeight` WITH THE STRIP COLLAPSED.
      // That was the first attempt and it silently did nothing: `.gf-setup` is `position: absolute;
      // inset: 0`, so its scrollHeight can never fall BELOW its own client height - collapsing the
      // rows to zero still measured 664 of 664, `avail` came out -4, and the strip kept its full
      // size while the screen kept its 82px of overflow. Measured, not reasoned about.
      //
      // The children's heights plus the flex gaps and the padding is the same number without the
      // floor under it, and it needs no reflow.
      const cs = getComputedStyle(setup);
      const gapY = parseFloat(cs.rowGap) || 0;
      // The desktop layout (html.gh-deskpg, golf.css) is two columns: only the strip's OWN column shares its height.
      const sx = strip.getBoundingClientRect().left;
      const kids = cs.display === 'grid'
        ? [...setup.children].filter((k) => Math.abs(k.getBoundingClientRect().left - sx) < 2)
        : [...setup.children];
      let other = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
        + gapY * Math.max(0, kids.length - 1);
      for (const k of kids) if (k !== strip) other += k.getBoundingClientRect().height;
      // A 4px SAFETY MARGIN. Without it this lands 1-2px over, every time: each tile carries a 1px
      // border under `box-sizing: border-box` and the row heights are fractional, so the sum of what
      // is drawn rounds up against the sum of what was computed. Four pixels is cheaper than a
      // scrollbar.
      const avail = setup.clientHeight - other - GAP * (rows.length - 1) - 4;
      // MIN_ROW is the floor: below about 54px a hole is a smudge rather than a picture, and at
      // that point letting the screen scroll would be the lesser evil. Nothing measured reaches it
      // - the tightest case (390x664 in the hub) lands well above - and if a future screen ever
      // does, `test-visual.mjs`'s no-scroll check is what will say so.
      const MIN_ROW = 54;
      if (avail > 0 && wanted > avail) scale = Math.max((MIN_ROW * rows.length) / wanted, avail / wanted);
    }
    let changed = false;
    rows.forEach((row, i) => {
      if (!want[i]) return;
      const v = `${(want[i] * scale).toFixed(2)}px`;
      if (row.style.getPropertyValue('--gf-strip-h') !== v) changed = true;
      row.style.setProperty('--gf-strip-h', v);
    });
    // A row that changed height AFTER some thumbnails were painted (the desktop layout settles a frame later) would
    // show those stretched: repaint them at the new size. The second pass changes nothing, so this ends.
    if (changed) {
      const stale = [...strip.querySelectorAll('[data-hole-art][data-painted]')];
      if (stale.length) { for (const cv of stale) delete cv.dataset.painted; this._paintHoleStrip(strip); }
    }
  }

  /** The hole strip's observer holds a reference to every thumbnail canvas in it, so it has to go
   *  when the strip does - otherwise leaving the setup screen for a hole parks eighteen detached
   *  canvases alive until the next setup render. Cheap, idempotent, and called from every exit. */
  _dropStripObs() {
    if (this.stripObs) { this.stripObs.disconnect(); this.stripObs = null; }
    this.stripEl = null;
  }

  /** The stored best for one round, as a score TO PAR - the same number the leaderboard shows, so
   *  the two screens can never disagree. The stored value itself is always STROKES (golf/CLAUDE.md,
   *  "Stored shape"); par is subtracted here, at display time, and never on the way in. */
  _bestText(key, par) {
    let strokes = null;
    try {
      const st = loadStats();
      const v = ((((st.games || {}).golf || {}).gf || {}).bestRoundByCourse || {})[key];
      if (Number.isFinite(v)) strokes = v;
    } catch { /* no stats is not an error: it means nobody has played it */ }
    if (strokes == null) return t('best_none');
    const d = strokes - par;
    return t('best_is', { n: d === 0 ? 'E' : d > 0 ? `+${d}` : `${d}` });
  }

  _renderHoleSelect() {
    this._dropStripObs();
    this.rootEl.innerHTML = '';
    const c = this.course;
    const playable = practisableHoles(c, this._gf());
    const el = document.createElement('div');
    el.className = 'gf-setup gf-setup2';
    el.innerHTML = `
      <div class="gf-sheet">
        <h1 class="gf-sheet__title">${esc(t('practice'))}</h1>
        <div class="gf-sheet__sub">${esc(t(`course_${c.id}`))}</div>
        <div class="gf-holes">${c.holes.map((h, i) => {
    // A HOLE IS PRACTISABLE ONCE THE SET THAT INTRODUCES IT IS UNLOCKED. Without this, practice
    // is a way to walk the whole course without earning any of it, which would make the ladder
    // decoration. See `practisableHoles` in progress.js.
    const open = playable.has(i);
    return `
          <button type="button" class="gf-btn gf-hole-btn${open ? '' : ' is-locked'}" data-hole="${i}"${open ? '' : ' disabled'}
            aria-label="${esc(`${t('hole_abbr')} ${h.n}, ${t('par_n', { n: h.par })}${open ? '' : `, ${t('locked')}`}`)}">
            <span>${h.n}</span><small>${open ? esc(t('par_n', { n: h.par })) : '&#128274;'}</small></button>`;
  }).join('')}</div>
        <button type="button" class="gf-btn gf-quiet" data-role="back"><span>${esc(t('back'))}</span></button>
      </div>`;
    this.rootEl.appendChild(el);
    for (const b of el.querySelectorAll('[data-hole]')) {
      this._on(b, 'click', () => this._startPractice(Number(b.dataset.hole)));
    }
    this._on(el.querySelector('[data-role="back"]'), 'click', () => this._renderSetup());
  }

  // ---------------------------------------------------------------- play ----
  /** GOLF'S OWN LEADERBOARD (golf/js/board.js, HANDOFF-GOLF-LAUNCH.md job C3).
   *
   *  The read is paid for HERE rather than inside the board, so the button can say it is working:
   *  `readPlayersOnce` is a network call and on a weak connection it is seconds of nothing. The
   *  module itself is loaded lazily for the same reason the hub lazy-loads its overlays - a player
   *  who never opens this screen never downloads it, and it pulls in the aggregation layer. */
  async _openBoard() {
    if (this._boardBusy) return;
    this._boardBusy = true;
    const btn = this.rootEl && this.rootEl.querySelector('[data-role="board"]');
    const span = btn && btn.querySelector('span');
    const was = span ? span.textContent : '';
    if (span) span.textContent = t('board_loading');
    try {
      const [{ openBoard }, net] = await Promise.all([
        import('./board.js'),
        import('../../js/stats-net.js'),
      ]);
      // The server-built board's people (2026-10-22, ~60 KB), never all of players/ (root CLAUDE.md, Performance).
      // No board = a failed read: the screen says "No connection" with a retry, not "nobody has played".
      const people = await net.readPeople().catch(() => null);
      if (this.destroyed || !this.rootEl) return;
      // ONE BACK CONTROL (2026-12-04): in the hub its pill reads "‹ Back" and closes the board (it read
      // "‹ Hub" and left golf, beside the board's own Back); standalone keeps the board's button.
      const closeBoard = openBoard(this.rootEl, {
        noClose: this.inHub,
        onClose: () => this._setMpBack(null),
        groups: people ? people.list : null,
        meKey: people ? people.meKey : '',
        failed: !people,
        retry: async () => { const p = await net.readPeople().catch(() => null); return p ? { groups: p.list, meKey: p.meKey } : null; },
        courseId: this.course.id,
        mode: this.settings.lastMode || 3,
      });
      this._setMpBack(closeBoard, 1);
    } catch (err) {
      console.error('[golf] the leaderboard could not open', err);
    } finally {
      this._boardBusy = false;
      if (span) span.textContent = was;
    }
  }

  /** Start a scored round: a course plus the slice of its holes this round plays. */
  _startRound(roundId) {
    this._xlRound = [];   // the private play log's hole summaries (2026-11-16)
    this.roundId = roundId;
    this.holeIdxs = roundHoles(this.course, roundId);
    this.pos = 0;
    this.scores = [];
    this.roundStats = { birdies: 0, eagles: 0, aces: 0, points: 0, longestDriveYd: 0 };
    this.recorded = false;
    // AND THE "NEW BEST" FLAG, WHICH USED TO SURVIVE THE ROUND THAT SET IT (2026-09-07).
    //
    // `_recordRound` runs once, on the last hole, and it was the only thing that ever WROTE
    // `newBest`. Nothing cleared it - so a player who set a best and then started another round
    // was told "best saved" on the result card of hole 1, hole 2 and every hole after it, on a
    // round that had recorded nothing at all. Nothing was mis-STORED by that; the store is written
    // by `_recordRound` alone and it was right. It was the card that was lying.
    this.newBest = false;
    this.settings.lastRound = roundId;
    saveSettings(this.settings);
    this._roundWind = null;   // a new round, new weather
    this._signNext = true;   // the course's name, going into the round's first hole (`_showCourseSign`)
    this._enterHole();
  }

  /** Start ONE hole, unscored. A practice hole never touches bestRoundByCourse - a single hole's
   *  stroke count is not a round, and writing it as one would put a 3 where an 18-hole best goes
   *  and stand there for ever (THE LAW rule 2: bests only ever improve, so a wrong low one can
   *  never be corrected). */
  _startPractice(holeIdx) {
    this._xlRound = [];   // the private play log's hole summaries (2026-11-16)
    this.roundId = 'practice';
    this.holeIdxs = [holeIdx];
    this.pos = 0;
    this.scores = [];
    this.roundStats = { birdies: 0, eagles: 0, aces: 0, points: 0, longestDriveYd: 0 };
    this.recorded = false;
    this.newBest = false;                     // see _startRound: it used to outlive its own round
    this._roundWind = null;
    this._enterHole();
  }

  /** THE LESSON. One hole, off no course, with a `Coach` watching.
   *
   *  It is started exactly like a practice hole - same `_enterHole`, same play screen, same
   *  physics - with two differences: `this.course` is the tutorial's own course object, so
   *  `holeKey` writes `tutorial:1` and `progress.js` can see it; and `this.coach` exists, which is
   *  the only thing the play screen checks. */
  _startTutorial() {
    this._xlRound = [];   // the private play log's hole summaries (2026-11-16)
    this.course = TUTORIAL_COURSE;
    this.roundId = 'practice';
    this.holeIdxs = [0];
    this.pos = 0;
    this.scores = [];
    this.roundStats = { birdies: 0, eagles: 0, aces: 0, points: 0, longestDriveYd: 0 };
    this.recorded = false;
    this.newBest = false;
    this.tutorialRun = true;
    this._enterHole();
  }

  /** Back to the setup screen from the tutorial, on the course the player was looking at before.
   *  `this.course` is left pointing at the tutorial while the lesson runs, and the setup screen
   *  reads `this.course` for everything - so without this, finishing the lesson would open a
   *  course picker with a course in it that is not in `COURSES`. */
  _leaveTutorial() {
    this.tutorialRun = false;
    this._dropCoach();
    this.course = courseById(this.settings.lastCourse || COURSES[0].id);
    this._renderSetup();
  }

  _dropCoach() { if (this.coach) { this.coach.destroy(); this.coach = null; } }

  /** Tell the lesson what just happened. Called unconditionally from the game's own paths: the
   *  coach ignores anything the current step is not waiting for, so no caller has to know which
   *  step is up, and a golfer who is not in the lesson has no coach at all. */
  _coach(kind) { if (this.coach) this.coach.event(kind); }

  /** PAINT A STILL DIAL FOR THE LESSON'S POPUPS, through the meter's own painter. Handed to the
   *  Coach as `onDial` so `golf/js/tutorial.js` never has to know how a dial is drawn - and so the
   *  popup that teaches the meter cannot drift from the meter. */
  _paintTutorialDial(canvas, opts) {
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    canvas.width = Math.round(METER_W * dpr);
    canvas.height = Math.round(METER_H * dpr);
    canvas.style.width = `${METER_W}px`;
    canvas.style.height = `${METER_H}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // A STILL dial: no needle, no planted marker, no hub readout. `pos: -BAR_HALF` parks the needle
    // off the bottom of the bar where it cannot be mistaken for a mark the lesson is pointing at.
    this._drawMeter(performance.now(), {
      ctx,
      still: true,
      putting: opts.putting,
      club: opts.putting ? PUTTER : CLUBS[0],
      lie: opts.putting ? 'green' : 'fairway',
      read: { phase: PHASE.IDLE, pos: -BAR_HALF, power: null },
      marks: opts.marks,
    });
  }

  _enterHole() {
    // A COURSE LOADED ONLY WHEN PICKED (Bay Club, 2026-12-03; rounds.js `ensureCourse`): its holes
    // are fetched before the first one is played. One word on screen while they come.
    if (!courseReady(this.course)) { this._waitForCourse(() => this._enterHole()); return; }
    // A hole's result card is shown 700 ms after the ball drops: only if that hole is still the one
    // on screen (2026-12-03 playtest: a new hole started inside the 700 ms got "Holed in 1" over it).
    this._holeSeq = (this._holeSeq || 0) + 1;
    // The course sign is for a round's first hole only: its starters set `_signNext` just before this call (kept
    // across the wait for a course still loading, above), and the first frame of the opening look shows it.
    this._signDue = !!this._signNext; this._signNext = false;
    this._setMpBack(null);
    this._dropStripObs();
    this.trace = null; this.lastFrom = null;
    this._pinMark = null;         // `_renderPlay` rebuilds the screen, and the marker with it
    this._ballMark = null;        // the same for the admin-only ball marker (`_ballOverHud`)
    const hole = this.course.holes[this.holeIdxs[this.pos]];
    // TODAY'S PIN (2026-09-16). Matt: *"3-4 possible pin locations that the course randomly
    // chooses from each time it's played. That way the pin location and the wind could help make
    // replaying the same course fun."* A hole authored with several `pins` gets one of them as the
    // cup each time it is entered; a hole with one, or none, is unchanged. The hole object is the
    // course's own, so the pick is written onto it - every reader of `hole.pin` (the cup, the
    // HUD's distance, the camera, the renderer's flag) then agrees for the rest of the hole.
    // The pick is kept (`pinIdx`, saved) so a quit and resume plays the SAME cup (2026-10-29).
    this.pinIdx = null;
    if (Array.isArray(hole.pins) && hole.pins.length > 1) {
      const want = this._resumePinIdx;
      this._resumePinIdx = null;
      this.pinIdx = Number.isInteger(want) && want >= 0 && want < hole.pins.length ? want : Math.floor(Math.random() * hole.pins.length);
      hole.pin = [...hole.pins[this.pinIdx]];
    }
    // TODAY'S WIND (2026-12-05, Matt: "it must vary - just like the hole locations vary"): a new seed each time the
    // hole is entered, kept by the save (a resume plays the same wind) and by a challenge (both players the same).
    // The lesson stays calm (seed 0 = the hole's own wind).
    {
      const want = this._resumeWindSeed;
      this._resumeWindSeed = null;
      // ONE WEATHER FOR THE ROUND (2026-12-10, Matt: "hole 1 had 0mph wind but hole 2 had like 16mph+ wind directly at
      // you. That's not possible in real life"): a new hole's wind is the last hole's, drifted a little (shot.js
      // `nextWind`), felt from this hole's own direction; the seed is picked to give exactly that (`windSeedNear`).
      const fresh = () => { const w = nextWind(this._roundWind || null); return windSeedNear(hole, w.mph, w.rad, Math.random, WIND_SEED_MAX - 1); };
      this.windSeed = this.tutorialRun ? 0
        : Number.isInteger(want) && want >= 0 && want <= WIND_SEED_MAX ? want : fresh();
      hole.windSeed = this.windSeed;
      this._roundWind = this.tutorialRun ? null : windWorld(hole);   // what the next hole drifts from (a resume: this hole's)
    }
    this.pendingShot = null;
    // A hole that fails validation must fail LOUDLY rather than half-render: a malformed green
    // silently flattens the break, and that gets diagnosed as "putting feels wrong" for a week.
    const errs = validateHole(hole);
    if (errs.length) { console.error('[golf] invalid hole data:', errs); }

    this.hole = hole;
    this.map = mapFor(hole, this.course.theme);
    this.ball = [...hole.tee];
    this.shotN = 1;
    this._xlH = []; this._xlHt0 = Date.now(); this._xlFire = null; this._xlFinished = null;   // the private shot log (2026-11-16)
    this.holed = false;
    this.pickedUp = false;
    this.lastShotYd = null;
    this.anim = null;
    this.previewDx = 0;
    this.previewDy = 0;
    this.dragging = false;
    this.returning = false;
    this.camHeld = false;
    this.swing = new Swing();
    this.club = autoSelectClub(this._distToPin(), this._lie());
    this.aimRad = startAim(this.hole, this.ball, this.club);
    this._syncTempo();
    // THE OPENING LOOK AT THE HOLE. Matt, 2026-09-06: "when you first get to (or open or start)
    // [a hole], I'd like for it to begin by showing the green, then automatically move backwards
    // from the green to the tee box." `t0` is set on the first frame that has a camera, because
    // the camera is not built until the canvas has a real size (_sizeCanvas).
    this.intro = { t0: 0 };
    // The prompt is a child of rootEl, and _renderPlay wipes rootEl - so a stale reference here
    // would leave `if (this.dropEl) return` blocking every later prompt in the round.
    this.dropEl = null;
    // A new hole never inherits the last one's splash. `waterBeat` holds `hidden: true` for most of
    // its life, so a stale one is a ball nobody can see on a hole that has not been played yet.
    this.waterBeat = null;
    // Same reason: `_renderPlay` wipes rootEl, and a stale reference would make `_pauseMenu`'s own
    // "already open" guard refuse to open it again for the rest of the round.
    this.pauseEl = null;
    this._renderPlay();
    // THE COACH IS REBUILT WITH THE SCREEN, because `_renderPlay` wipes `rootEl` and every card,
    // ring and arrow the lesson has drawn goes with it. It keeps its own step index, so a
    // re-render never restarts the lesson.
    if (this.tutorialRun) {
      // THE BOTTOM HUD RIDES UP BY THE RAIL'S OWN HEIGHT while the lesson runs. Matt, picking the
      // rail off the mockups: *"i like the bottom rail with pips, but it covers the buttons"* - so
      // the rail does not float over the controls, the controls move and it takes the strip they
      // give back. `_keepBallAndCupClear` measures those clusters, so the camera follows for free.
      this.rootEl.setAttribute('data-tut', '1');
      if (!this.coach) {
        this.coach = new Coach(this.rootEl, () => {
          this.coach = null;
          if (this.rootEl) this.rootEl.removeAttribute('data-tut');
          // THE LESSON'S END IS THE HOLE'S END. Its last card sits on top of the result panel, so
          // the panel's own close hands off to the coach rather than quitting; leaving is this.
          if (this.tutorialRun && this.holed) this._leaveTutorial();
          else this._fit();
        });
        this.coach.onDial = (cv, o) => this._paintTutorialDial(cv, o);
        this.coach.start();
      } else {
        this.coach.root = this.rootEl;
        this.coach.refresh();
      }
    }
    this._saveRound();
  }

  /** Cut the opening flyover short. Any tap on the course does this, and so does any control that
   *  starts a shot - a player who is already aiming has stopped watching. */
  _endIntro(arrived) {
    this.lookAt = 0;
    if (!this.intro) return;
    const to = arrived && !this.coach ? this.intro.to : null;
    this.intro = null;
    this._aimCamera(true);
    // Arrived on the landing zone: keep looking at it, as a free look the player left there.
    if (to && this.cam) {
      this.previewDx = to[0] - this.cam.x; this.previewDy = to[1] - this.cam.y;
      this.returning = false;
      this._clampPreview();
    }
  }

  /** Where the opening flyover ends: the 100 % dot of the aim ladder (`aimDots`, the club's carry
   *  along the aim), the same spot render.js draws it. The green only when there is no ladder. */
  _queueLook(waitMs = POST_LOOK_WAIT_MS) { this.lookAt = performance.now() + waitMs; }

  /** THE PLAYER HAS TAKEN OVER (2026-12-09, Matt: "I don't like how the screen moves around randomly when I try to
   *  aim and swing and stuff fix"; his recording: Worcester 2, he pressed aim during the look after his drive, the
   *  camera came home, then a second later flew off to the landing zone AGAIN by itself). Once the ball is at rest,
   *  any touch on aim, club, Swing, or the course ends every automatic camera move until the next shot is struck
   *  (`_fire` clears it, and a new hole): the camera then moves only when the player moves it. */
  _holdCam() {
    if (this.anim) return;
    this.camHeld = true;
    this.lookAt = 0;
  }

  /** AIMING DURING THE CAMERA'S MOVE STEERS IT, NEVER SNAPS IT HOME (2026-12-10, Matt: "On a new hole, when the camera
   *  is moving from the character to the landing zone, If I click the left or right aim button, the whole thing shorts
   *  and it glitches back to focus on the character. It makes the game look buggy and terrible"). The aim and club
   *  buttons used to end the move (`_endIntro()`, straight home). Now the move carries on, its end re-aimed at the new
   *  100 % dot with the camera kept exactly where it is this frame (`from` re-based), and it finishes there as the
   *  usual free look. The lesson keeps the old rule (its cards point at the golfer). */
  _followAim() {
    if (!this.intro) { this._keepDotInView(); return; }
    if (this.coach) { this._endIntro(); return; }
    const it = this.intro;
    if (!it.t0 || !it.to || !it.from || !this.cam) return;   // not started: its first frame reads the aim itself
    const sx = this.cam.x, sy = this.cam.y, sw = this.cam.widthYds;
    this.cam.setWidth(VIEW_W_YDS);
    const land = this._introLanding();
    this.cam.x = land[0]; this.cam.y = land[1]; this.cam.clamp();
    const to = [this.cam.x, this.cam.y];
    this.cam.setWidth(sw); this.cam.x = sx; this.cam.y = sy;
    // NEAR THE END, A NEW SHORT GLIDE (2026-12-10, review of v1751: held aim in the last ~0.2 s jumped 11-12 yd in one
    // frame, the re-base was skipped there but the end still moved). With under FOLLOW_MIN_MS of the move left (or
    // already on a follow glide), the camera starts a fresh ease-out from exactly where it is to the new spot, never
    // shorter than FOLLOW_MIN_MS. Earlier in the move the old re-base keeps the one smooth ease in and out.
    const now = performance.now();
    const left = (it.hold ?? INTRO_HOLD_MS) + (it.dur ?? INTRO_MOVE_MS) - (now - it.t0);
    if (it.out || left < FOLLOW_MIN_MS) {
      it.from = [sx, sy]; it.to = to; it.t0 = now; it.hold = 0;
      // Never faster than the opening move: a far glide takes FOLLOW_MS_PER_YD a yard (an ease-out starts at 3x its
      // average speed; 2026-12-21, a held aim after the move made a 6.5 yd step in one frame at 450 ms).
      it.dur = Math.max(left, FOLLOW_MIN_MS, Math.hypot(to[0] - sx, to[1] - sy) * FOLLOW_MS_PER_YD); it.out = true; it.e = 0;
      return;
    }
    const e = it.e || 0;
    it.from = [(sx - to[0] * e) / (1 - e), (sy - to[1] * e) / (1 - e)];
    it.to = to;
  }

  /** AIMING AFTER THE MOVE KEEPS THE 100 % DOT ON SCREEN (2026-12-21, Matt: "Fix all four", the Worcester test-play:
   *  held aim 45 deg left on hole 9 after the opening move left the line and its dots off the screen). While the
   *  camera sits on a free look (where the move or the player left it), an aim or club change that would put the
   *  100 % dot outside the band the HUD leaves clear starts the same short ease-out glide as `_followAim`, to the new
   *  dot; it ends there as the free look. A dot still on screen moves nothing. Never from the address view (there
   *  the ladder runs up from the golfer), during a shot, a drag, the lesson, or a putt. */
  _keepDotInView() {
    if (!this.cam || this.anim || this.dragging || this.coach || this.holed || this._putting()) return;
    if (!this.previewDx && !this.previewDy) return;
    const band = this._clearBand();
    if (!band) return;
    const vx = this.cam.x + this.previewDx, vy = this.cam.y + this.previewDy;
    const land = this._introLanding();
    const cx = this.cam.x, cy = this.cam.y;
    this.cam.x = vx; this.cam.y = vy;
    const [px, py] = this.cam.scr(land[0], land[1]);
    this.cam.x = cx; this.cam.y = cy;
    const M = DOT_VIEW_MARGIN_PX;
    if (px >= M && px <= band.w - M && py >= band.top + M && py <= band.bottom - M) return;
    const sw = this.cam.widthYds;
    this.cam.setWidth(VIEW_W_YDS);
    this.cam.x = land[0]; this.cam.y = land[1]; this.cam.clamp();
    const to = [this.cam.x, this.cam.y];
    this.cam.setWidth(sw); this.cam.x = vx; this.cam.y = vy;
    this.previewDx = 0; this.previewDy = 0; this.returning = false;
    const dur = Math.max(FOLLOW_MIN_MS, Math.hypot(to[0] - vx, to[1] - vy) * FOLLOW_MS_PER_YD);
    this.intro = { t0: performance.now(), hold: 0, dur, out: true, e: 0, from: [vx, vy], to };
  }

  _introLanding() {
    const dots = this._putting() ? [] : aimDots(this._activeClub(), this._lie());
    const full = dots.find((d) => !d.risk && Math.abs(d.at - this._activeClub().carry) < 1e-6) || dots.filter((d) => !d.risk).pop();
    if (!full) return [this.hole.pin[0], this.hole.pin[1]];
    // ...BUT NEVER PAST THE GREEN (2026-12-05, Matt: "on approach shots, the farthest I can hit the ball becomes the
    // center on the screen, not the green ... When I am able to hit the green, stop the camera movement there"): a
    // full shot that reaches the pin, or whose line crosses the green before its 100 % dot, ends on the pin.
    if (full.at >= this._distToPin()) return [this.hole.pin[0], this.hole.pin[1]];
    const sx = Math.sin(this.aimRad), sy = Math.cos(this.aimRad);
    for (let d = 2; d <= full.at; d += 2) {
      if (surfaceAt(this.hole, this.ball[0] + sx * d, this.ball[1] + sy * d) === 'green') return [this.hole.pin[0], this.hole.pin[1]];
    }
    return [this.ball[0] + sx * full.at, this.ball[1] + sy * full.at];
  }

  _bearingToPin() {
    const dx = this.hole.pin[0] - this.ball[0];
    const dy = this.hole.pin[1] - this.ball[1];
    return Math.atan2(dx, dy);
  }
  _distToPin() { return distYd(this.ball, this.hole.pin); }
  _lie() { return surfaceAt(this.hole, this.ball[0], this.ball[1]); }
  /** THE LIE FORCES THE PUTTER: the green and its collar. This gates the auto-pick, the club
   *  ladder (there is nothing else to take) and the camera's zoom.
   *
   *  It used to be one predicate called `_onGreen` gating five separate things, including "may
   *  the player choose a putter". Matt, 2026-09-04: "You should make the putter available when on
   *  the fairway and fringe. Not the rough." A fairway lie must OFFER the putter without FORCING
   *  it, so the question is now three questions with three answers. */
  _mustPutt() { return mustPutt(this._lie()); }

  /** THE PUTTER MAY BE CHOSEN here: the above, plus the fairway and the tee. */
  _canPutt() { return canPutt(this._lie()); }

  /** THE PUTTER IS ACTUALLY IN HAND. This - not the lie - is what decides how the shot resolves,
   *  what the aim ladder draws, and whether the distance reads in feet. The LIE still decides the
   *  camera, because a putt from 15 yds out needs to see where it is going. */
  _putting() { return isPutter(this._activeClub()); }

  /** THE club in hand, resolved in ONE place. The HUD paints this and _fire swings it, so the tile
   *  can never name one club while the shot uses another - which is exactly what happened when the
   *  HUD grew its own auto-pick fallback and _fire kept reading the raw field. */
  _activeClub() {
    const lie = this._lie();
    // ON THE GREEN: one of the two putters, and nothing else. A full club carried onto the green
    // becomes whichever putter reaches (autoSelectClub); a putter already in hand stays.
    if (lockedToPutter(lie)) {
      if (!isPutter(this.club)) this.club = autoSelectClub(this._distToPin(), lie);
      return this.club;
    }
    // A putter carried onto a lie that cannot hold one (the ball ran into rough) hands the bag
    // back rather than swinging a putter out of the cabbage - and the POWER putter is the green's
    // alone, so off the green it is handed back everywhere.
    if (!this.club) this.club = autoSelectClub(this._distToPin(), lie);
    else if (this.club.id === 'powerputter' || (isPutter(this.club) && !canPutt(lie))) this.club = autoSelectClub(this._distToPin(), lie);
    return this.club;
  }

  /** Keep the needle's speed in step with the club in hand. Called wherever the club can change
   *  (the club nudges, a settled shot, a new hole) rather than inside `_activeClub`, because that
   *  runs from the render loop too and a `Swing` mid-stroke must never be re-timed. */
  _syncTempo() { this.swing.setTempo(swingTempo(this._activeClub())); }

  _renderPlay() {
    this.rootEl.innerHTML = '';
    this.rootEl.innerHTML = `
      <canvas class="gf-canvas" data-role="canvas" aria-label="${t('a11y_view')}"></canvas>
      <!-- The club artwork's gradients and clips, injected ONCE. Every tile then references a
           symbol out of this, so changing club costs one <use> instead of re-parsing 19 KB. -->
      <svg class="gf-artdefs" aria-hidden="true" focusable="false">${CLUB_ART_DEFS}</svg>
      <div class="gf-hud">
        <!-- THE TOP OF THE SCREEN, TWO MATCHING BOXES (2026-12-03, Matt's mockups docs/mockups/golf/hud-v4.html:
             "we need a better way to display all the info on the top of the screen"). Left: Pause and the
             hole (Hole, Par, Shot, the round so far). Right: the pin, then the ground and the wind; a tap
             opens the green with its front and back. The middle of the screen is the course again. -->
        <div class="gf-tl">
          <button type="button" class="gf-btn gf-pausebtn" data-role="pause"><i class="gf-pz" aria-hidden="true"></i><span>${t('pause')}</span></button>
          <div class="gf-panel gf-box gf-holebox">
            <div class="gf-box__big" data-role="holeno"></div>
            <div class="gf-r"><span>${t('hud_par')}</span><b data-role="par"></b></div>
            <div class="gf-r"><span>${t('hud_shot')}</span><b data-role="shot"></b></div>
            <div class="gf-r" data-role="totrow"><span>${t('hud_total')}</span><b class="gf-tot" data-role="tot"></b></div>
            <div class="gf-mode" data-role="mode"></div>
          </div>
        </div>

        <div class="gf-tr gf-panel gf-box gf-ibox" data-role="tc" data-open="0">
          <svg class="gf-chev" data-role="chev" width="14" height="9" viewBox="0 0 14 9" aria-hidden="true"><path d="M2 2 L7 7 L12 2" stroke="#e6ecf2" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <div class="gf-box__big gf-ibox__dist" data-role="dist"></div>
          <div class="gf-ibox__green" data-role="fb" hidden></div>
          <div class="gf-r" data-role="elevrow" hidden><span>${t('hud_elev')}</span><b data-role="elev"></b></div>
          <div class="gf-r" data-role="lierow" hidden><span data-role="lie"></span><b data-role="power"></b></div>
          <div class="gf-r gf-slope" data-role="slope" hidden></div>
          <div class="gf-r" data-role="windpanel"><span>${t('wind')}</span><b><span class="gf-windarrow" data-role="windarrow">${windArrow(0)}</span><span data-role="wind">0</span></b></div>
        </div>

        <div class="gf-bl">
          <div class="gf-aimrow">
            <button type="button" class="gf-btn" data-role="aim-l" aria-label="${t('a11y_aim_left')}"><span>&lt;</span></button>
            <div class="gf-panel gf-aimlabel">${t('aim')}</div>
            <button type="button" class="gf-btn" data-role="aim-r" aria-label="${t('a11y_aim_right')}"><span>&gt;</span></button>
          </div>
          <div class="gf-clubrow">
            <div class="gf-panel gf-clubtile">
              <span class="gf-clubartwrap" data-role="clubart"></span>
              <span class="gf-clubname" data-role="clubname"></span>
              <span class="gf-clubyds" data-role="clubyds"></span>
            </div>
            <div class="gf-clubcol">
              <button type="button" class="gf-btn" data-role="club-up" aria-label="${t('a11y_club_up')}"><span>&and;</span></button>
              <button type="button" class="gf-btn" data-role="club-dn" aria-label="${t('a11y_club_down')}"><span>&or;</span></button>
            </div>
          </div>
        </div>

        <div class="gf-br">
          <canvas class="gf-meter" data-role="meter" width="164" height="160" aria-hidden="true"></canvas>
          <button type="button" class="gf-btn gf-swing" data-role="swing" aria-label="${t('a11y_swing')}"><span>${t('swing')}</span></button>
        </div>
      </div>`;

    this.canvas = this.rootEl.querySelector('[data-role="canvas"]');
    this.ctx = this.canvas.getContext('2d');
    this.meter = this.rootEl.querySelector('[data-role="meter"]');
    this.mctx = this.meter.getContext('2d');
    this.el = {};
    // A NEW HUD IS EMPTY, so the "unchanged, skip it" caches start empty too (2026-12-04, the screen
    // test-play agent: the Elevation row stayed blank on a new hole whose first reading matched the
    // last hole's, "0 ft", because the cache said it was already painted).
    this._fbHTML = this._elevHTML = this._slopeHTML = this._swingLabelKey = null;
    for (const k of ['par', 'shot', 'tot', 'totrow', 'mode', 'holeno', 'chev', 'lie', 'lierow', 'power', 'dist', 'fb', 'elev', 'elevrow', 'slope', 'tc', 'clubart', 'clubname', 'clubyds', 'wind', 'windarrow', 'windpanel', 'swing']) {
      this.el[k] = this.rootEl.querySelector(`[data-role="${k}"]`);
    }
    // The four floating HUD clusters, by class: they carry no data-role because nothing
    // paints into them, but _keepBallAndCupClear has to MEASURE them to know what part of the canvas is
    // covered.
    for (const k of ['tl', 'tr', 'bl', 'br']) this.el[k] = this.rootEl.querySelector('.gf-' + k);

    this._bindPlay();
    this._sizeCanvas();
    this._paintHud();
    this._startLoop();
    this._mpReattachChat();
  }

  _bindPlay() {
    const q = (r) => this.rootEl.querySelector(`[data-role="${r}"]`);
    this._on(q('pause'), 'click', () => this._pauseMenu());
    // The right-hand box opens to the green and closes again; the choice is remembered (settings
    // `hudOpen`, a preference). Nothing to open on a putt.
    this._on(q('tc'), 'click', () => {
      if (this._putting()) return;
      this.settings.hudOpen = !this.settings.hudOpen;
      saveSettings(this.settings);
      this._paintHud();
    });

    // Press-and-hold auto-repeat for the four nudge controls, after a 400 ms delay (§4).
    const hold = (el, fn) => {
      let timer = 0; let heldSince = 0;
      const stop = () => { clearTimeout(timer); timer = 0; heldSince = 0; el.removeAttribute('data-down'); };
      // A self-rescheduling timeout rather than a setInterval, because the gap CHANGES on every
      // repeat: `k` is how far into the ramp we are, so the delay eases from HOLD_SLOW_MS down to
      // HOLD_FAST_MS and then stays there for as long as the finger is down.
      const tick = () => {
        // `k` is the ramp: 0 on the first repeat, 1 once the hold is at full speed. It sets the
        // gap to the NEXT repeat and is handed to `fn`, so a control can make its STEP grow with
        // the hold too - which is what lets a single tap on the aim arrows be finer than the
        // sweep a held one has to manage (see AIM_STEP_DEG).
        const k = Math.min(1, (performance.now() - heldSince - HOLD_DELAY_MS) / HOLD_RAMP_MS);
        fn(k);
        timer = setTimeout(tick, HOLD_SLOW_MS + (HOLD_FAST_MS - HOLD_SLOW_MS) * k);
      };
      const start = (ev) => {
        ev.preventDefault();
        el.setAttribute('data-down', '1');
        heldSince = performance.now();
        fn(0);
        timer = setTimeout(tick, HOLD_DELAY_MS);
      };
      // FAST TAPS ON THE ARROWS (2026-12-05, Matt: "Sometimes when I'm aiming left or right, I have to click the arrow
      // a bunch of times in a row. And sometimes my phone acts like I've selected text"): the arrows took only pointer
      // events, so two quick taps were iOS's select-a-word gesture (a lost tap, then the Copy bar). They now take the
      // Swing button's fix: a NON-PASSIVE touchstart that preventDefaults drives them, and the pointer path skips touch.
      this._on(el, 'touchstart', (ev) => { if (!timer) start(ev); else ev.preventDefault(); }, { passive: false });
      this._on(el, 'touchend', stop);
      this._on(el, 'touchcancel', stop);
      this._on(el, 'pointerdown', (ev) => { if (ev.pointerType === 'touch') return; start(ev); });
      this._on(el, 'pointerup', stop);
      this._on(el, 'pointercancel', stop);
      this._on(el, 'pointerleave', stop);
      this.listeners.push([{ removeEventListener: stop }, '', () => {}, undefined]);
    };
    hold(q('aim-l'), (k) => this._nudgeAim(-1, k));
    hold(q('aim-r'), (k) => this._nudgeAim(+1, k));
    hold(q('club-up'), () => this._stepClub(+1));
    hold(q('club-dn'), () => this._stepClub(-1));

    // THE SWING FIRES ON PRESS, NOT ON RELEASE, AND IT IS TIMED BY THE EVENT ITSELF.
    //
    // Matt: "the power/aim meter feels delayed. I don't think it stops when i click the swing
    // button." It did not. It fired on `pointerup`, so the needle kept travelling for the whole
    // duration of the press - and MEASURED against this build's own numbers, a perfectly ordinary
    // 120 ms press is 0.104 power units on the downswing against a BAR_HALF of 0.12. That is
    // EIGHTY-SEVEN PER CENT of the accuracy half-window spent between seeing the needle and the
    // game reading it. The player was aiming at where the needle would be, not where it was.
    //
    // `ev.timeStamp` is the moment the input actually happened, on the same time origin as
    // performance.now(); reading the clock in the handler instead adds however long the event sat
    // in the queue. Guarded, because a hostile or exotic timeStamp must not send the swing
    // backwards in time.
    const sw = q('swing');
    const evNow = (ev) => {
      const now = performance.now();
      const ts = ev && ev.timeStamp;
      return (Number.isFinite(ts) && ts > 0 && now - ts >= 0 && now - ts < 2000) ? ts : now;
    };
    // RAPID TAPS MUST NOT BECOME A DOUBLE TAP. Matt, 2026-09-06, on trying to hit a short putt
    // softly: *"if you tap that fast it selects something to copy."* Two taps inside ~300 ms are
    // iOS's select-a-word gesture; Safari then hunts for the nearest selectable text and latches
    // onto the HUD, and the Copy bar covers the game. A three-tap swing REQUIRES fast taps - a 2 ft
    // putt's second tap lands about 300 ms after the first - so this is not an edge case here.
    //
    // The same four-layer fix Hill Climb needed (hill-climb/CLAUDE.md, "the copy/paste screen pops
    // up"), because no single layer holds: (1) `-webkit-user-select`/`touch-callout`/
    // `tap-highlight-color` on `.gf-root *`, already in golf.css; (2) `.gf-btn > span
    // { pointer-events: none }`, already there; (3) a NON-PASSIVE touchstart that preventDefaults,
    // which is what stops the gesture ever starting - and because that makes the synthesised
    // pointer events unreliable, touch drives the button directly and the pointer path
    // early-returns on `pointerType === 'touch'`; (4) the selectstart/selectionchange backstop
    // below, which holds whichever path Safari took.
    this._on(sw, 'touchstart', (ev) => {
      ev.preventDefault();
      sw.setAttribute('data-down', '1');
      this._tap(evNow(ev));
    }, { passive: false });
    const swEnd = () => sw.removeAttribute('data-down');
    this._on(sw, 'touchend', swEnd);
    this._on(sw, 'touchcancel', swEnd);
    this._on(sw, 'pointerdown', (ev) => {
      if (ev.pointerType === 'touch') return;   // the touchstart above already played this tap
      ev.preventDefault();
      sw.setAttribute('data-down', '1');
      this._tap(evNow(ev));
    });
    this._on(sw, 'pointerup', (ev) => { ev.preventDefault(); sw.removeAttribute('data-down'); });
    this._on(sw, 'pointercancel', swEnd);

    // ...and the rest of the two bottom corners (the Aim label, the club tile, the meter, the gaps between buttons): a
    // quick double tap there is the same select-a-word gesture (2026-12-05). None of it has a tap of its own.
    for (const k of ['bl', 'br']) {
      const box = this.rootEl.querySelector('.gf-' + k);
      if (box) this._on(box, 'touchstart', (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false });
    }

    // Layer 4: nothing inside the game is ever selectable, whichever gesture path got there.
    this._on(this.rootEl, 'selectstart', (ev) => ev.preventDefault());
    this._on(document, 'selectionchange', () => {
      const sel = document.getSelection && document.getSelection();
      if (!sel || sel.isCollapsed || !sel.anchorNode) return;
      const node = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode;
      if (node && this.rootEl.contains(node)) sel.removeAllRanges();
    });

    // FREE LOOK. Drag the course around to study the hole, let go and it eases back to the ball.
    // Bound to the game's own root, NEVER to document - a non-passive touchmove on document turns
    // off compositor scrolling for the whole page while this game is mounted.
    //
    // Matt's playtest (2026-09-04): "in the real game, i can move the map around to check it out,
    // but when i tried in our game things got messed up instantly." Three things were wrong and
    // all three are fixed here:
    //   1. The preview camera was NEVER CLAMPED. `drawFrame` was handed a camera carrying a
    //      clamp() it never called, so a short drag scrolled straight off the map into blank
    //      colour with no way to tell which way was back. That is the "messed up instantly".
    //   2. It only panned VERTICALLY, so a dogleg (hole 3 bends 60 yds right) could not be looked
    //      at along its own line at all.
    //   3. `pointerleave` ended the drag, so sliding a thumb near the screen edge dropped it
    //      mid-look. Pointer capture makes that unnecessary.
    // `this.dragging`, not a closure local: the render loop reads it to know whether to ease the
    // free look back to the ball, and a local here would leave it easing back UNDER the finger.
    let startX = 0; let startY = 0; let baseX = 0; let baseY = 0; let moved = 0; let skipOnTap = false;
    this.dragging = false;
    // NO SWIPING OUT OF A HOLE (2026-12-03, Matt: "You shouldn't be able to swipe left or right out of
    // the game when you're playing a hole in golf"; his recording: dragging the map on Bay Club 9 slid
    // the Multiplayer screen in). The phone's back / forward swipe starts at the screen's EDGE; a touch
    // that starts within EDGE_PX of either side is held by a non-passive preventDefault, which stops
    // that gesture before it begins. Pause > Quit (and the hub's ‹ Hub) still leave the hole.
    const EDGE_PX = 30;
    this._on(this.canvas, 'touchstart', (ev) => {
      const t = ev.touches && ev.touches[0];
      if (t && (t.clientX < EDGE_PX || t.clientX > window.innerWidth - EDGE_PX)) ev.preventDefault();
    }, { passive: false });
    this._on(this.canvas, 'pointerdown', (ev) => {
      // WHILE THE BALL IS MOVING, THIS IS STILL A PAN. Matt, 2026-09-06: "as the ball rolls, I
      // tried to move the screen so I could see it go in/near the hole. As soon as I did, the shot
      // ended and skipped to where the ball would have ended up." Touching the screen used to skip
      // on pointerDOWN, so a drag could never begin. The skip now happens on release, and only if
      // the press never moved - so a TAP still skips the flight (the reference's own worst flaw is
      // that it cannot be skipped) and a DRAG looks around instead.
      skipOnTap = !!this.anim;
      this._holdCam();
      this._endIntro();
      this.dragging = true; moved = 0; this.returning = false;
      startX = ev.clientX; startY = ev.clientY;
      baseX = this.previewDx; baseY = this.previewDy;
      this.canvas.setPointerCapture?.(ev.pointerId);
    });
    this._on(this.canvas, 'pointermove', (ev) => {
      if (!this.dragging || !this.cam) return;
      moved = Math.max(moved, Math.hypot(ev.clientX - startX, ev.clientY - startY));
      // The screen's right and up, as hole directions (turned on a course map, world.js).
      const R = this.cam.right(); const U = this.cam.up();
      const ddx = (ev.clientX - startX) / this.cam.ppy; const ddy = (ev.clientY - startY) / this.cam.ppy;
      this.previewDx = baseX - R[0] * ddx + U[0] * ddy;
      this.previewDy = baseY - R[1] * ddx + U[1] * ddy;
      this._clampPreview();
    });
    const release = (ev) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.canvas.releasePointerCapture?.(ev && ev.pointerId);
      const tapped = moved < 8;
      if (skipOnTap) {
        skipOnTap = false;
        // A tap while the ball is in the air or rolling skips to the end of the shot; a drag was
        // a look around, and the shot plays out in full underneath it.
        if (tapped) this._skipAnim();
        return;
      }
      // A TAP (no real drag) snaps the view back to the ball. A drag HOLDS, so the player can
      // study the green for as long as they like.
      if (tapped) this.returning = true;
    };
    this._on(this.canvas, 'pointerup', release);
    this._on(this.canvas, 'pointercancel', release);
  }

  /** `k` is how far into a press-and-hold's acceleration this step is, 0 for a single tap. */
  _nudgeAim(dir, k = 0) {
    if (this.anim || this.swing.phase !== PHASE.IDLE) return;
    this._holdCam();
    const base = this._bearingToPin();
    const step = AIM_STEP_DEG + (AIM_STEP_HOLD_DEG - AIM_STEP_DEG) * Math.max(0, Math.min(1, k));
    let next = this.aimRad + dir * step * DEG;
    const limit = AIM_LIMIT_DEG * DEG;
    // Aim is bounded at +/- 180 deg from the line to the hole: any direction, but a held arrow
    // stops at straight back instead of spinning round past the hole.
    let rel = next - base;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    rel = Math.max(-limit, Math.min(limit, rel));
    next = base + rel;
    this.aimRad = next;
    this._followAim();
    this._coach('aim');
    this._paintHud();
  }

  /** The swing button kicks when a tap is refused. 220 ms, class-driven so reduced-motion CSS can
   *  flatten it; re-armed by removing the class first so back-to-back refusals each show. */
  _refuseFlash() {
    const el = this.el && this.el.swing;
    if (!el) return;
    el.classList.remove('is-refused');
    void el.offsetWidth;
    el.classList.add('is-refused');
    clearTimeout(this._refuseT);
    this._refuseT = setTimeout(() => { if (!this.destroyed && el) el.classList.remove('is-refused'); }, 220);
  }

  _stepClub(dir) {
    if (this.anim || this.swing.phase !== PHASE.IDLE) return;
    this._holdCam();
    this.club = stepClub(this._activeClub(), dir, this._lie());   // on the green: putter <-> power putter
    this._syncTempo();
    this._followAim();
    this._coach('club');
    this._paintHud();
  }

  // ---------------------------------------------------------------- the swing ----
  _tap(atMs) {
    if (this.anim) { this._skipAnim(); return; }
    this._holdCam();
    this._endIntro();
    // THE LESSON CAN HOLD THE SWING. Matt: *"you shouldn't be able to swing without first tapping
    // the aim arrows."* The aim and club steps refused to advance on anything else, but the player
    // could still swing straight past them, which made a lesson that teaches by USING a control
    // into one you could ignore. The tap is refused and the rings flash instead - a control that
    // quietly does nothing reads as broken, which is the exact complaint the putter's dead zone got.
    if (this.coach && this.coach.blocksSwing()) { this.coach.nudge(); return; }
    // A HOLED BALL ENDS THE SWING BUTTON'S JOB (2026-12-04, the screen test-play agent): it used to
    // turn into "Back" the instant the ball dropped, under the finger still tapping Skip, and a second
    // tap in the 700 ms before the card left the round before it was scored or recorded (and a later
    // "Start over" threw the finished round away). The card's own buttons move on; this does nothing.
    if (this.holed) return;
    // `atMs` is the input event's own timestamp when the caller has one - see the swing button's
    // binding. Everything downstream is a pure function of it, so the shot is resolved against
    // the instant the player's finger landed rather than the instant this handler ran.
    const now = Number.isFinite(atMs) ? atMs : performance.now();
    // HAMMERING SKIP NEVER SWINGS (2026-12-21, Matt: "after a Skip, ignore taps until you lift your finger and press again
    // fresh"). Six fast taps on Skip used to run past the 600 ms lock: the 5th began a backswing, the 6th set ~14 % power,
    // and the shot fired itself at worst accuracy (an extra stroke nobody meant). After a skip, every tap that lands inside
    // the lock now restarts it, so the button wakes only once the player has stopped tapping for LOCK_MS.
    if (this._skipChain && this.swing.phase !== PHASE.LIVE && this.swing.locked(now)) {
      this.swing.lockUntil = Math.max(this.swing.lockUntil, now + LOCK_MS);
      this._paintHud();
      return;
    }
    const r = this.swing.tap(now);
    if (r !== null) this._skipChain = false;   // a tap the swing took: the chain is over
    // THE VIEW COMES HOME INSTANTLY WHEN THE STROKE STARTS, it does not glide.
    //
    // Matt, 2026-09-04: "when I first press Swing, the entire screen moves to show the golfer.
    // That's not what the reference clips do either. It's [too] much to focus on the power/aim
    // task when you're moving the whole screen around." The free look HOLDS where you leave it
    // (that was a fix in its own right), so a player who has scrolled 110 yds up the fairway to
    // look at the green was then given half a second of the whole course sliding sideways -
    // starting on the same frame as the backswing, which is the one moment in the game that
    // needs a still screen. Snapping costs nothing: the player is looking at the meter.
    //
    // A TAP ON THE COURSE still eases home (see the pointerup handler). That one is a deliberate
    // "bring me back" gesture with nothing else happening, and the glide is what makes it read as
    // the camera travelling rather than as the hole teleporting.
    // THE READOUTS HAVE TO COME BACK, TOO. Zeroing the preview snaps the camera home but used to
    // leave `data-faded` set, and nothing else clears it except a tap on the course - so ONE free
    // look on hole 1 left the lie tile, the power cap and the yardage at 40 % opacity for the rest
    // of the round. Matt's test-hole video is ghosted in every single frame. It is the same defect
    // the METER had (see "The meter's two real bugs"), surviving in the one cluster that kept its
    // fade on purpose.
    if (r === 'begin') {
      this.previewDx = 0; this.previewDy = 0; this.returning = false;
    }
    if (r === 'fire') this._fire();
    // The lesson's three swing steps are exactly the three taps, so they are reported from the one
    // place that knows which tap this was.
    if (r === 'begin') this._coach('tap-begin');
    else if (r === 'power') this._coach('tap-power');
    else if (r === 'fire') this._coach('fire');
    // A REFUSED TAP HAS TO SAY SO. `swing.tap()` returns null for "this tap did nothing", which is
    // the putter's dead zone almost every time (see MIN_TAP_POS in swing.js). Silence there is the
    // whole of Matt's report - *"I have to click swing twice to get it to start moving"* - because
    // a tap that vanishes leaves the player one tap out of step for the rest of the stroke: their
    // next tap sets POWER when they think it is setting accuracy.
    if (r === null) this._refuseFlash();
    this._paintHud();
  }

  _fire() {
    this.camHeld = false;   // a new shot: its look after landing may run again (`_holdCam`)
    const lie = this._lie();
    // THE BALL DOES NOT LEAVE ON THE THIRD TAP. Measured across all four reference clips: the tap
    // is followed by about a quarter-second of stillness and then a ~0.6 s golfer swing animation,
    // and only then does the ball move. Clip 3 is the clean one, because the player had not moved
    // the camera: tap at frame 799, dead still to 814, the golfer swinging 815-849, ball away at
    // 850 - 0.85 s. Ours fired the instant the finger landed, which is why the swing had no weight
    // to it. `WINDUP_MS` is that gap; `_frame` holds the ball at address and plays the pose until
    // it has passed, and a tap still skips the whole thing.
    const zone = lieOf(lie).zone;
    // The CLUB narrows the green band on top of the lie - a driver is harder to strike clean than a
    // wedge from the same spot (clubs.js's swingZone).
    const clubZone = swingZone(this._activeClub());
    // ONE needle: the power is the marker planted at tap 2, the accuracy is where the needle was
    // stopped on the way back down. `barPosOf` maps that position onto the accuracy bar's 0..1,
    // which is the only form the mishit model has ever taken.
    // The third tap has already LOCKED both values on the Swing, so these are read straight off
    // it rather than re-derived from a clock: re-reading `performance.now()` here would resolve
    // the shot a few milliseconds after the finger landed, which is the whole bug this fixes.
    const { pos, power } = { pos: this.swing.pos, power: this.swing.power };
    // NO SEED. A struck ball carries no randomness at all since 2026-09-10 (see swing.js's `mishit`):
    // where it goes is the power and the needle stop, and nothing else.
    const m = mishit(barPosOf(pos), power, zone, clubZone, GREEN_FLOOR[clubTier(this._activeClub())] || 0, maxedZone(this._activeClub()));
    let spec;

    // THE SHOT RESOLVES ON THE CLUB IN HAND, NOT ON THE LIE. They agree everywhere except the
    // fairway and the tee, which is exactly the case this split exists for.
    if (this._putting()) {
      // THE PUTTER HAS ITS OWN ACCURACY. See puttMishit's header in swing.js: the old
      // `m.deg * 0.25` could not miss a cup that captures at a fixed 0.30 yds, and the green band
      // carried no pace error at all, so every putt inside 30 ft went in.
      const pm = puttMishit(barPosOf(pos), zone, this._activeClub(), this._distToPin() * FT_PER_YD);
      spec = {
        type: 'putt', aimRad: this.aimRad + pm.deg * DEG,
        power: Math.max(0, Math.min(1, power * pm.paceMul)),
        rangeFt: puttRangeFt(this._activeClub()),
      };
    } else {
      const club = this._activeClub();
      // THE MISS IS A CURVE, NOT A ROTATED LAUNCH LINE (2026-09-08). Matt: *"Do off target balls
      // travel in a straight line? Or do they slice/hook like in real golf?"* They travelled dead
      // straight, and that was this call site contradicting the engine: `flightPoint` has always
      // put the lateral term on `p * p` while the along term is linear - a ball that starts on the
      // aim line and bends away from it - and `shot.js` says so in its own header. Handing the miss
      // in as a ROTATION of `aimRad` with `mishitDeg: 0` bypassed all of it, so every mishit left
      // the club already pointing where it would finish.
      //
      // The landing point barely moves: the lateral offset at p = 1 is `tan(deg) * carry` either
      // way, so nothing calibrated against dispersion shifts. What changes is the SHAPE of the
      // flight - and, because `treeHit` samples the same curve, which trees a sliced ball is
      // actually behind.
      spec = { type: 'flight', clubId: club.id, aimRad: this.aimRad, power, mishitDeg: m.deg, distanceMul: m.distanceMul };
    }
    // THE STROKE IS SAVED BEFORE THE BALL LEAVES (2026-10-29). Until now the save was written only at
    // rest, so force-quitting mid-flight on a bad shot reopened with the ball before the shot and no
    // stroke taken: a free mulligan. The shot's inputs go into the save; resolveShot / simulatePutt
    // are pure (no randomness), so a resume replays the SAME shot and settles it the normal way.
    try { this._xlFire = { lie, club: this._putting() ? 'P' : this._activeClub().id, pos, power, deg: m.deg, dm: m.distanceMul, aim: spec.aimRad }; } catch { this._xlFire = null; }
    this.trace = null;            // the last shot's line goes as the next one is struck
    this.pendingShot = spec;
    this._saveRound();
    this.anim = this._buildShotAnim(spec, performance.now() + WINDUP_MS);
    // The hub readout is set when the ball STOPS, never here - see _settleShot.
  }

  /** The animation (and the resolved shot) for a stored shot spec, struck from `this.ball`.
   *  Used by `_fire` and by `_resumeSaved` to replay a shot that was in the air when the app died. */
  _buildShotAnim(spec, t0) {
    if (spec.type === 'putt') {
      const res = simulatePutt({ hole: this.hole, from: this.ball, aimRad: spec.aimRad, power: spec.power, rangeFt: spec.rangeFt });
      const pathLen = res.path && res.path.length > 1 ? distYd(res.path[0], res.path[res.path.length - 1]) : 0;
      return { type: 'putt', t0, dur: res.ms, res, from: [...this.ball], follow: pathLen * FT_PER_YD > PUTT_FOLLOW_FT };
    }
    {
      const club = clubById(spec.clubId) || this._activeClub();
      const res = resolveShot({
        hole: this.hole, from: this.ball, aimRad: spec.aimRad,
        club, power: spec.power, mishitDeg: spec.mishitDeg, distanceMul: spec.distanceMul,
      });
      // A BLOCKED SHOT IS ANIMATED AS THE SHOT IT WAS (2026-09-16): the real arc up to where it
      // met the tree, then a fall. It used to be drawn as a complete, smaller arc ending at the
      // drop point - peak and all - so a ball that hit a 47 yd tree at half its carry looked like
      // a shot that "starts its descent well before the tree" (Matt, with a recording of Red
      // Mesa 7) and the tree looked innocent.
      const fly = res.flightMs;
      return { type: 'flight', t0, dur: fly + (res.blocked ? BLOCKED_FALL_MS : 0), fly, res, club, from: [...this.ball] };
    }
  }

  /** THE LAST SHOT'S LINE (2026-12-03, Matt: "Sure, i guess" to the review's tracer): where the shot
   *  just played went, in hole yards, drawn faintly until the next swing. A full shot: its curve
   *  through the air (the same `flightPoint` the flight uses) to where it landed, then the run-out to
   *  where it stopped, or went in the water / out of bounds; a putt: its rolled path. */
  _traceOf(a) {
    if (!a || !a.res) return null;
    const r = a.res;
    if (a.type === 'putt') {
      const p = r.path || [];
      const step = Math.max(1, Math.floor(p.length / 40));
      return p.filter((_, i) => i % step === 0 || i === p.length - 1);
    }
    const from = a.from; const out = [[...from]];
    const sin = Math.sin(r.aimRad); const cos = Math.cos(r.aimRad);
    const pEnd = r.blocked && r.blocked.p != null ? r.blocked.p : 1;
    for (let i = 1; i <= 16; i++) {
      const f = flightPoint(pEnd * i / 16, r.carry, r.sideYd, r.apex);
      out.push([from[0] + sin * f.along + cos * f.side, from[1] + cos * f.along - sin * f.side]);
    }
    const end = r.water ? r.water.splash : r.oob ? r.oob.at : r.rest;
    if (end) out.push([...end]);
    return out;
  }

  /** Replay the shot a resumed save says was in the air, straight to its settle. */
  _replayPending(spec) {
    try {
      this.anim = this._buildShotAnim(spec, performance.now() - 1e7);
      this.pendingShot = null;
      this._settleShot();
      this._aimCamera(true);
      this._paintHud();
      return true;
    } catch (e) {
      console.error('[golf] replaying the saved shot FAILED', e);
      this.anim = null;
      return false;
    }
  }

  /** Tap to skip: the reference's 7.5 s drive with no way past it is the main thing worth
   *  changing about it (§13 flaw 7). Ours is ~4.5 s and skippable. */
  _skipAnim() {
    if (!this.anim) return;
    this._skipChain = true;   // taps until the lock runs out restart it (`_tap`)
    const roll = (this.anim.res && this.anim.res.rollMs) ? this.anim.res.rollMs : 0;
    const el = performance.now() - this.anim.t0;
    // A SKIP DURING THE FLIGHT LANDS THE BALL; IT DOES NOT END THE SHOT. Skipping used to jump
    // straight to the rest position, which threw away the bounce and the run-out - a second half
    // that is 3.4 s long and carries a driver 38 yds. Matt, 2026-09-06: "the roll stops short.
    // Nothing truly rolls out." Anyone impatient enough to tap past a 4.5 s flight was never
    // seeing the roll at all. A tap now cuts to the landing and the ball bounces and runs from
    // there; a second tap, once it is on the ground, ends the shot.
    if (roll > 0 && el < this.anim.dur) {
      this.anim.t0 = performance.now() - this.anim.dur;
      return;
    }
    this.anim.t0 = performance.now() - this.anim.dur - roll - 1;   // also skips any windup left
  }

  /** Score name for a hole, the way a scorecard says it. */
  _scoreName(strokes, par) {
    if (strokes === 1) return t('score_ace');
    const d = strokes - par;
    if (d <= -3) return t('score_albatross');
    if (d === -2) return t('score_eagle');
    if (d === -1) return t('score_birdie');
    if (d === 0) return t('score_par');
    if (d === 1) return t('score_bogey');
    if (d === 2) return t('score_double');
    // Admin devices only (2026-12-15): golf's own name for +3, then "+N" (was "N over par").
    if (admFix()) return d === 3 ? t('score_triple') : `+${d}`;
    return t('score_over', { n: d });
  }

  /** REAL SCORECARD NOTATION. Matt, 2026-09-06: *"Look up real golf scorecards. There's already a
   *  system. square for bogey, circle for birdie, double circle for eagle, etc."*
   *
   *  He is right and it is worth spelling out, because the convention is about PAR and not about
   *  the raw number - which is the whole reason it works on a card where every hole has a
   *  different par. It is drawn around the score, never instead of it: the digit still reads
   *  normally and the shape is what a golfer's eye counts down the column.
   *
   *      <= -3   triple circle    albatross or better
   *         -2   double circle    eagle
   *         -1   circle           birdie
   *          0   nothing          par
   *         +1   square           bogey
   *         +2   double square    double bogey
   *      >= +3   triple square    triple bogey or worse
   *
   *  The middle five rows are the standard notation printed on real cards and are the ones Matt
   *  named. The two outer rows are this game EXTENDING the same pattern one ring further: real
   *  cards vary at those extremes and several simply stop at double, so there is no single
   *  convention to clone. An ace takes whatever its par says (a 1 on a par 3 is a birdie, one
   *  ring), because the notation is relative to par and marking it as an eagle would be wrong.
   *
   *  Returns the number of rings and their shape; the rings themselves are CSS (`--gf-mark`),
   *  because three nested borders are three boxes and a box is the one thing CSS is good at. */
  _scoreMark(strokes, par) {
    if (!Number.isFinite(strokes) || !Number.isFinite(par)) return '';
    const d = strokes - par;
    if (d <= -3) return 'c3';
    if (d === -2) return 'c2';
    if (d === -1) return 'c1';
    if (d === 0) return '';
    if (d === 1) return 's1';
    if (d === 2) return 's2';
    return 's3';
  }

  /** THE HOLE IS OVER, AND THE GAME SAYS SO. Matt: "I just holed out and nothing at all happened.
   *  Nothing saying my score, nothing asking if i wanted to play the next hole... It didn't even
   *  indicate that i had finished the hole."
   *
   *  The full sunburst banner and the nine-column scorecard are Stage C; this is the honest
   *  minimum in the meantime - it names the score, shows the card so far, and offers the next
   *  hole. It gets a close (X) top-right, per the repo's win/lose popup rule. */
  /** Has this hole used its whole allowance? `shotN - 1` shots have been played. */
  _capReached() {
    return !!(this.hole && !this.holed && this.shotN - 1 >= maxStrokes(this.hole.par));
  }

  /** THE PLAYER PICKS UP. Same beat as holing out (700 ms, so the ball is seen to stop before the
   *  card arrives), same result card, and the score is the cap - never the stroke count that
   *  overshot it, which a penalty can push past the cap by one.
   *
   *  It is a separate flag rather than "strokes = min(shotN, cap)" because the CARD has to be able
   *  to say what happened. A 9 that reads "Double bogey" when the player never holed out is the
   *  game quietly claiming a shot they did not play. */
  _pickUp() {
    if (this.pickedUp) return;
    this.pickedUp = true;
    this._paintHud();
    // THE LESSON'S 'holed' STEP IS "THE HOLE IS OVER", NOT "THE BALL WENT IN". The tutorial hole is
    // a par 4, so its cap is 9 - reachable by a first-time player, which is exactly who is on it.
    // Without this the lesson's `sink` step would wait for a ball that is never going to drop and
    // the tutorial would stall on the one hole it cannot afford to stall on.
    this._coach('holed');
    // SAVE BEFORE THE BEAT. `_settleShot` returns here without reaching its own `_saveRound`, so
    // without this the shot that hit the cap is not on disk and a kill inside the next 700 ms
    // rewinds the player one shot. It also puts `shotN` past the allowance in the file, which is
    // what `_resumeSaved`'s own cap check reads to finish the hole instead of re-offering it.
    this._saveRound();
    { const seq = this._holeSeq; setTimeout(() => { if (!this.destroyed && this._holeSeq === seq) this._showHoleResult(); }, 700); }
  }

  /** The hole is over. Show what it cost, the card so far, and the way onward.
   *
   *  On the LAST hole of a scored round this is also where the round is written to the player's
   *  stats - once, and only if every hole in it has a score. See `_recordRound`. */
  _showHoleResult() {
    if (this.mp) { this._mpHoleResult(); return; }
    const hole = this.hole;
    // THE STROKE COUNT IS `shotN`, NOT `shotN - 1`, AND THE OFF-BY-ONE WAS REAL.
    //
    // Matt, with a screenshot: the HUD read "shot 4" on a par 5 and the card said "Eagle! Holed
    // in 3". `_settleShot` returns EARLY when the ball drops - it has to, so the hole ends - and
    // that early return is above the `shotN += 1`, so the shot that goes in is never counted.
    // `shotN` is therefore already the number of the shot just played, and subtracting one threw
    // it away. Every score in the game was a stroke too low; an ace would have reported 0.
    //
    // This function is only ever called from the holed path (`_settleShot`'s setTimeout), so
    // "the shot just played" and "the shot that holed it" are the same shot, always.
    // THE CAP IS THE SCORE WHEN THE PLAYER PICKED UP (2026-09-09, `maxStrokes` in rounds.js). It is
    // not `min(shotN, cap)`: a water penalty can push `shotN` past the cap by one, and the hole is
    // worth its allowance, not whatever the counter happened to reach.
    const strokes = this.pickedUp ? maxStrokes(hole.par) : this.shotN;
    this.scores[this.pos] = strokes;

    const d = strokes - hole.par;
    if (strokes === 1) this.roundStats.aces += 1;
    else if (d === -2) this.roundStats.eagles += 1;
    else if (d === -1) this.roundStats.birdies += 1;
    this.roundStats.points += stablefordPoints(strokes, hole.par);

    const practice = this.roundId === 'practice';
    const last = practice || this.pos >= this.holeIdxs.length - 1;
    // THE HOLE RECORD IS WRITTEN AS THE HOLE FINISHES, not with the round. Matt, 2026-09-05:
    // *"we'll have individual hole records"*. Writing it here rather than in `_recordRound` is what
    // makes a hole record survive a round that is ABANDONED - you played the hole, you made the
    // score, and it would read as deleted if quitting on the twelfth threw away the ace you made
    // on the third (THE LAW rule 1). It is also why a PRACTICE hole sets one: a hole is a hole.
    // The round best is a separate, stricter thing and keeps its complete-round guard below.
    // WHAT THIS ROUND JUST OPENED, read off the ladder rather than announced by whoever wrote the
    // score. `progress.js` derives every unlock from the stored record, so the honest way to know
    // what changed is to ask it either side of the write - which also means the card can never
    // claim an unlock the setup screen will not then show.
    const openBefore = this._unlockedIds();
    this._recordHole(hole, strokes);
    if (last && !practice) this._recordRound();
    // The score for THIS hole is now in `this.scores`, so the save has to move before the card
    // goes up: the card is a place a player leaves the app from, and the hole they just finished
    // must not have to be played twice. `_recordRound` has already cleared the save if the round
    // ended here, and `_saveRound` returns early once `recorded` is set, so this cannot resurrect
    // a round that is already banked.
    this._saveRound();
    const gained = this._unlockedIds().filter((id) => !openBefore.includes(id));
    const unlockedNow = gained.length
      ? t('unlocked_now', { range: gained.map((id) => roundRange(id)).join(', ') })
      : '';

    const played = this.scores.filter((v) => Number.isFinite(v));
    const parSoFar = this.holeIdxs
      .filter((_, i) => Number.isFinite(this.scores[i]))
      .reduce((a, i) => a + this.course.holes[i].par, 0);
    const toPar = played.reduce((a, v) => a + v, 0) - parSoFar;
    const toParTxt = toPar === 0 ? t('to_par_even')
      : toPar < 0 ? t('to_par_under', { n: -toPar }) : t('to_par_over', { n: toPar });

    // Under par: a gold title AND a star (shape and colour; admin devices only, 2026-12-15).
    const underStar = admFix() && !this.tutorialRun && !this.pickedUp && strokes < hole.par;
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel${practice ? '' : ' gf-result__card--sc'}">
        <button type="button" class="gf-result__x" data-role="res-close" aria-label="${esc(t('back'))}">&times;</button>
        <div class="gf-result__name${underStar ? ' is-under' : ''}">${underStar ? STAR_SVG : ''}${esc(this.tutorialRun ? t('tut_complete')
    : this.pickedUp ? t('picked_up') : this._scoreName(strokes, hole.par))}</div>
        <div class="gf-result__sub">${esc(this.pickedUp
    ? t('picked_up_in', { n: strokes })
    : t('holed_in', { n: strokes }))}</div>
        ${last && !practice && !this.tutorialRun ? `<div class="gf-result__done">${esc(t('round_done'))}</div>` : ''}
        ${practice ? '' : this._cardTableHTML()}
        ${this.tutorialRun ? `<div class="gf-result__best">${esc(t('tut_unlocked'))}</div>` : ''}
        ${this.newBest ? `<div class="gf-result__best">${esc(t('saved_best'))}</div>` : ''}
        ${unlockedNow && !this.tutorialRun ? `<div class="gf-result__best">${esc(unlockedNow)}</div>` : ''}
        <div class="gf-actions">
          ${last ? `<button type="button" class="gf-btn" data-role="res-done"><span>${esc(t('finish'))}</span></button>`
    : `<button type="button" class="gf-btn" data-role="res-next"><span>${esc(t('next_hole'))}</span></button>`}
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    // LEAVING FROM HERE ABANDONS THE ROUND TOO, so it asks the same question the quit button does.
    // On the last hole `isInProgress()` is already false (every score is in), so `finish` still
    // closes in one tap; mid-round the prompt goes on TOP of this card, and cancelling leaves the
    // card where it was rather than stranding the player on a hole they have already holed out.
    const onCard = this.coach && this.coach.step && this.coach.step.advance === 'result-closed';
    const close = onCard
      ? () => { el.remove(); this._coach('result-closed'); }
      : () => this._quit(() => el.remove());
    this._on(el.querySelector('[data-role="res-close"]'), 'click', close);
    const done = el.querySelector('[data-role="res-done"]');
    if (done) this._on(done, 'click', close);
    const next = el.querySelector('[data-role="res-next"]');
    if (next) {
      const goNext = () => { el.remove(); this.pos += 1; this._enterHole(); };
      this._on(next, 'click', goNext);
      // THE X CLOSES THE CARD, AND THE ROUND GOES ON (2026-12-04, the screen test-play agent): mid-round
      // it used to leave the round without a word and land on setup. Leaving is the pause menu's job.
      if (!onCard) {
        const x = el.querySelector('[data-role="res-close"]');
        x.replaceWith(x.cloneNode(true));
        this._on(el.querySelector('[data-role="res-close"]'), 'click', goNext);
      }
    }
  }

  /**
   * Write ONE finished round to the player's stats. THE LAW governs every line of this.
   *
   *  - IT ONLY RUNS ON A COMPLETE ROUND. Every hole in the round must carry a score. Recording a
   *    round abandoned after three of eighteen holes would store 12 strokes as an EIGHTEEN-hole
   *    best, and because bests only ever improve (rule 2) that wrong number could never be
   *    corrected by playing better - it would sit at the top of the leaderboard for ever.
   *  - IT ONLY RUNS ONCE. `recorded` guards a re-entry through the close button or a re-shown card.
   *  - THE KEY IS THE ROUND, NOT THE COURSE. `pinevalley9` and `pinevalley18` are different
   *    measurements and are never merged or compared (rule 4).
   *  - IT WRITES STROKES. The leaderboard and My Stats subtract par at DISPLAY time; a to-par
   *    number in the store would be a fabricated conversion the moment par ever changed (rule 4).
   *  - THE DIFFICULTY BUCKET IS THE COURSE ID, following Skeeball's board-as-difficulty precedent
   *    (js/game-stats.js). Golf has no computer opponent and no difficulty setting, so the course
   *    is the only honest axis; `js/difficulty-tiers.js` maps it to no tier and weights it 1.0,
   *    exactly as it does a Skeeball machine.
   *  - A FAILED WRITE IS NOT SILENT (rule 6): the recorder itself queues and replays, and this
   *    verifies by fresh re-read and logs loudly if the best did not land.
   */
  /** Starting anything else throws the saved round away, so it says so first. Only asks when there
   *  is actually a save - which is never for a practice hole or the tutorial, and never once a
   *  round has been recorded. */
  _askDiscard(go) {
    if (!readSave()) { go(); return; }
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel gf-discard">
        <button type="button" class="gf-result__x" data-role="d-no" aria-label="${esc(t('quit_no'))}">&times;</button>
        <div class="gf-result__name">${esc(t('discard_title'))}</div>
        <div class="gf-result__sub">${esc(t('discard_body'))}</div>
        <div class="gf-actions">
          <button type="button" class="gf-btn" data-role="d-no"><span>${esc(t('discard_no'))}</span></button>
          <button type="button" class="gf-btn" data-role="d-yes"><span>${esc(t('discard_yes'))}</span></button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    for (const b of el.querySelectorAll('[data-role="d-no"]')) this._on(b, 'click', () => el.remove());
    this._on(el.querySelector('[data-role="d-yes"]'), 'click', () => {
      el.remove(); this._clearRound(); go();
    });
  }

  /** SNAPSHOT THE ROUND. Called on every beat that changes any of it and at no other time: the
   *  start of a round, entering a hole, a ball coming to REST, and a hole being scored.
   *
   *  AT REST is the load-bearing half of that list. `this.ball` while `this.anim` is running is a
   *  point on a flight path, so a save taken mid-shot would restore the ball into the air as if it
   *  were lying there. Every call site below is a settled state.
   *
   *  Practice and the tutorial are skipped by construction - see the header block on `readSave`. */
  _saveRound() {
    // A CHALLENGE NEVER TOUCHES THE SOLO SAVE (2026-11-10): its state is the match's own log.
    if (this.mp) return this._mpLogRest();
    if (!this.hole || this.recorded || !this.roundId || this.roundId === 'practice') return false;
    this.saveOk = writeSave({
      v: SAVE_V,
      courseId: this.course.id,
      roundId: this.roundId,
      holeIdxs: this.holeIdxs.slice(),
      pos: this.pos,
      // `scores` is sparse while a round is in play (holes not reached have no entry) and JSON
      // turns a hole in an array into `null`, which is exactly what `readSave` accepts back.
      scores: this.holeIdxs.map((_, i) => (Number.isFinite(this.scores[i]) ? this.scores[i] : null)),
      roundStats: { ...this.roundStats },
      shotN: this.shotN,
      ball: [this.ball[0], this.ball[1]],
      aimRad: this.aimRad,
      clubId: this._activeClub().id,
      ...(this.pendingShot ? { pending: this.pendingShot } : {}),
      ...(Number.isInteger(this.pinIdx) ? { pinIdx: this.pinIdx } : {}),
      ...(Number.isInteger(this.windSeed) ? { windSeed: this.windSeed } : {}),
      at: Date.now(),
    });
    return this.saveOk;
  }

  /** Drop the save. ONLY after `_recordRound` has succeeded, or when the player has explicitly
   *  chosen to start something else. Clearing it when the ROUND ends rather than when the WRITE
   *  lands is the mistake `js/game-stats.js`'s drain/clear split exists to document: the two look
   *  equivalent and differ in precisely the case the mechanism is for. */
  _clearRound() { this.saveOk = false; writeSave(null); }

  /** Put a saved round back on the screen. Returns false if there was nothing usable.
   *
   *  THE HOLE AT `pos` DECIDES WHICH OF TWO THINGS THIS IS. If it already has a score, the app was
   *  killed while the hole's result card was up - so the honest restore is the NEXT hole from its
   *  tee, not that hole replayed with the ball sitting in the cup. If every hole has a score the
   *  round was finished and only the WRITE was lost, so it is written now (that is the whole point
   *  of clearing on the write rather than on the round's end) and the player is put back on the
   *  setup screen with their result banked. */
  _resumeSaved() {
    const sv = readSave();
    if (!sv) return false;
    // Its course first, if it is one loaded only when picked (Bay Club): then the resume runs as ever.
    if (!courseReady(sv.course)) { this.course = sv.course; this._waitForCourse(() => this._resumeSaved()); return true; }
    this.course = sv.course;
    this.settings.lastCourse = sv.course.id;
    this.settings.lastRound = sv.round.id;
    this.settings.lastMode = sv.round.mode;
    saveSettings(this.settings);
    this.roundId = sv.round.id;
    this.holeIdxs = sv.holeIdxs.slice();
    this.scores = sv.scores.map((v) => (Number.isFinite(v) ? v : undefined));
    this.roundStats = { ...sv.roundStats };
    this.recorded = false;
    this.newBest = false;
    this.tutorialRun = false;
    this.pos = sv.pos;

    if (isComplete(sv)) {
      this.hole = this.course.holes[this.holeIdxs[this.pos]];
      this._recordRound();
      this.hole = null;
      if (this.recorded) this._clearRound();
      this._renderSetup();
      return true;
    }
    if (resumePos(sv) !== sv.pos) {
      this.pos = resumePos(sv);
      this._enterHole();
      return true;
    }
    // MID-HOLE. `_enterHole` builds the hole from its tee, then the four things the player had
    // actually changed are put back over the top of it. The order matters: the club is set before
    // `_syncTempo`, because the swing's tempo is per club and a putter restored at driver tempo
    // would move the needle under the player's thumb on their very first tap back.
    this._resumePinIdx = sv.pinIdx;
    this._resumeWindSeed = Number.isInteger(sv.windSeed) ? sv.windSeed : 0;   // an older save played the old fixed wind
    this._enterHole();
    this.ball = [sv.ball[0], sv.ball[1]];
    this.shotN = sv.shotN;
    this.aimRad = sv.aimRad;
    // THE 700 ms BETWEEN THE CAP AND THE CARD IS A REAL WINDOW. `_pickUp` waits that long so the
    // ball is seen to stop, and the save was written when it came to rest - with `shotN` already
    // past the allowance. Restoring that literally would hand the player a shot the cap says does
    // not exist, so the hole is finished here instead of being re-offered.
    if (this._capReached()) { this._pickUp(); return true; }
    const c = sv.clubId ? clubById(sv.clubId) : null;
    if (c) this.club = c;
    this._syncTempo();
    // No flyover on a resume: the player has seen this hole, and they are standing in the middle
    // of it rather than on the tee, so the camera should simply be where the ball is.
    this.intro = null;
    this._aimCamera(true);
    this._paintHud();
    // A SHOT WAS IN THE AIR WHEN THE APP DIED (2026-10-29): replay it to its settle. The stroke
    // counts and the ball lands where the engine put it; nothing is re-chosen. `_settleShot`
    // saves the resting state itself (or the water beat / hole result does).
    if (sv.pending && this._replayPending(sv.pending)) return true;
    // RE-SAVE, AND THIS LINE IS NOT OPTIONAL. `_enterHole` above puts the ball on the TEE and saves
    // that, so without this the file on disk says "hole 1, shot 1, at the tee" the moment a round
    // is resumed - and a second kill would hand the player back a round they had already replayed
    // part of. Found by driving it: one shot, reload, resume, and the save had silently rewound.
    this._saveRound();
    return true;
  }

  _recordRound() {
    // HANDOFF-GOLF-HOLE-EDITOR.md phase 2: an edited-hole practice session (`?editor=1`) must
    // never write a bestHole or a round best - the course object is a document still being
    // designed, not a real one a player's record should ever reflect.
    if (globalThis.__gfNoRecord) return;
    if (this.recorded || this.roundId === 'practice') return;
    if (this.holeIdxs.some((_, i) => !Number.isFinite(this.scores[i]))) return;
    this.recorded = true;
    const key = roundKey(this.course, this.roundId);
    const strokes = this.scores.reduce((a, v) => a + v, 0);
    const before = this._storedBest(key);
    try {
      withMode(() => ({ round: key, holes: this.holeIdxs.length }), this.course.id, () => recordGolf(this.course.id, {
        courseId: key,
        holes: this.holeIdxs.length,
        strokes,
        points: this.roundStats.points,
        birdies: this.roundStats.birdies,
        eagles: this.roundStats.eagles,
        aces: this.roundStats.aces,
        longestDriveYd: Math.round(this.roundStats.longestDriveYd),
      }), () => ({ lo: strokes, detail: { strokes, birdies: this.roundStats.birdies | 0, eagles: this.roundStats.eagles | 0, aces: this.roundStats.aces | 0 },
        log: () => ({ v: 1, course: this.course.id, round: this.roundId, key, scores: this.scores, stats: this.roundStats, holes: this._xlRound || [] }) }));
    } catch (e) {
      console.error('[golf] recording the round FAILED', e);
      return;
    }
    const after = this._storedBest(key);
    if (!Number.isFinite(after) || after > strokes) {
      console.error(`[golf] the round did not land: ${key} reads ${after} after writing ${strokes}`);
    }
    this.newBest = Number.isFinite(after) && (!Number.isFinite(before) || after < before);
    // THE SAVE GOES NOW, NOT WHEN THE ROUND ENDED. The round is on disk; there is nothing left to
    // resume. Clearing it any earlier - at the last putt, say - would drop the round in exactly
    // the case the save exists for, which is `js/game-stats.js`'s drain/clear lesson.
    this._clearRound();
  }

  /** Every round of the CURRENT course that is open to this player right now, as round ids. Used
   *  either side of a write to say what a score just unlocked. */
  _unlockedIds() {
    try {
      const gf = this._gf();
      const c = courseById(this.settings.lastCourse || COURSES[0].id);
      return roundsFor(c).filter((r) => roundState(c, r.id, gf).unlocked).map((r) => r.id);
    } catch { return []; }
  }

  /** One hole's own record. Additive and Math.min inside the recorder; a failed write is queued
   *  and replayed by `recordGolf` itself, exactly as a round's is. */
  _recordHole(hole, strokes) {
    if (globalThis.__gfNoRecord) return;
    if (!Number.isFinite(strokes) || strokes <= 0) return;
    this._xlHoleDone(hole, strokes);
    try {
      // a hole's own record, not a round (no total is counted); its mode says which hole
      withMode(() => ({ hole: holeKey(this.course, hole.n), ...(this.mp ? { online: 1 } : {}) }), this.course.id, () => recordGolf(this.course.id, {
        holeOnly: true, holeScores: { [holeKey(this.course, hole.n)]: strokes },
      }), () => ({ log: () => this._xlHoleData(hole, strokes, 'end') }));
    } catch (e) {
      console.error('[golf] recording the hole record FAILED', e);
    }
  }

  // --- PRIVATE play data (2026-11-16, Matt: "ALL data from ALL games played should be recorded") -------
  // Every shot of a hole (club, lie, aim, power, needle stop, miss, from, rest, how far, water / out of
  // bounds / blocked / holed, penalty strokes, tree drops) is kept in `_xlH` and sent ONLY to the admin
  // play log with the hole's own record (withMode's `log` in `_recordHole`: every hole, round, practice,
  // tutorial and online alike); the round's record carries each hole's summary (pin, wind, putts,
  // penalties, picked up). A hole left unfinished is logged as 'left' (logPlayData). Never a stat.
  _xlShotRow(a, from, wat) {
    try {
      if (!Array.isArray(this._xlH)) this._xlH = [];
      if (this._xlH.length >= 40) return;
      const f = this._xlFire || {};
      this._xlFire = null;
      const r1 = (v) => (Number.isFinite(+v) ? Math.round(+v * 10) / 10 : null);
      const r3 = (v) => (Number.isFinite(+v) ? Math.round(+v * 1000) / 1000 : null);
      const res = a.res || {};
      const at = wat ? wat.splash : (res.oob ? res.oob.at : res.rest) || [];
      const flags = (res.holed ? 'h' : '') + (wat ? 'w' : '') + (res.oob ? 'o' : '') + (res.blocked ? 'b' : '');
      this._xlH.push([this.shotN, f.club || (a.type === 'putt' ? 'P' : (a.club && a.club.id) || ''), f.lie || '', r1((f.aim == null ? 0 : f.aim) * 180 / Math.PI),
        r3(f.power), r3(f.pos), r3(f.deg), r3(f.dm), r1(from[0]), r1(from[1]), r1(at[0]), r1(at[1]), r1(this.lastShotYd), flags, (res.penalty | 0),
        Math.round((Date.now() - (this._xlHt0 || Date.now())) / 100) / 10]);
    } catch (err) { console.warn('[golf] shot not kept for the private log', err); }
  }
  _xlEv(kind, at) {
    try { if (Array.isArray(this._xlH) && this._xlH.length < 40) this._xlH.push([this.shotN, kind, Math.round(at[0] * 10) / 10, Math.round(at[1] * 10) / 10]); } catch { /* private log only */ }
  }
  _xlHoleData(hole, strokes, end) {
    const shots = Array.isArray(this._xlH) ? this._xlH : [];
    const w = windFor(hole);
    return {
      v: 1, end, course: this.course && this.course.id, round: this.roundId, tutorial: !!this.tutorialRun, online: this.mp ? 1 : 0,
      n: hole.n, par: hole.par, pinIdx: this.pinIdx == null ? null : this.pinIdx, pin: hole.pin, wind: w ? { speed: w.speed, bearing: w.bearing } : null,
      strokes, pickedUp: !!this.pickedUp, putts: shots.filter((s) => s[1] === 'P').length, penalties: shots.reduce((n, s) => n + (s[14] | 0), 0),
      cols: 'shot,club,lie,aimDeg,power,needle,missDeg,distMul,fromX,fromY,restX,restY,yd,flags(h holed,w water,o oob,b blocked),penalty,sec', shots,
    };
  }
  /** The hole is finished: its summary joins the round's log; the shots go with the hole's record. */
  _xlHoleDone(hole, strokes) {
    try {
      const d = this._xlHoleData(hole, strokes, 'end');
      (this._xlRound || (this._xlRound = [])).push([d.n, d.par, d.pinIdx, d.strokes, d.pickedUp ? 1 : 0, d.putts, d.penalties, d.wind ? d.wind.speed : null, d.wind ? d.wind.bearing : null]);
      this._xlFinished = hole;
    } catch { /* private log only */ }
  }
  /** A hole left with shots played and no score: logged as left (its record never comes). */
  _xlLeave() {
    try {
      const h = this.hole;
      if (globalThis.__gfNoRecord || !h || !Array.isArray(this._xlH) || !this._xlH.length || this._xlFinished === h || this.holed || this.pickedUp) { return; }
      const shots = this._xlH;
      this._xlH = [];
      const data = { ...this._xlHoleData(h, null, 'left'), shots };
      logPlayData('golf', 'left', data, { mode: { hole: holeKey(this.course, h.n), ...(this.mp ? { online: 1 } : {}) }, diff: this.course && this.course.id });
    } catch (err) { console.error('[golf] unfinished hole not logged privately', err); }
  }

  _storedBest(key) {
    try {
      const st = loadStats();
      const v = ((((st.games || {}).golf || {}).gf || {}).bestRoundByCourse || {})[key];
      return Number.isFinite(v) ? v : null;
    } catch { return null; }
  }

  _settleShot() {
    const a = this.anim;
    this.anim = null;
    this.pendingShot = null;
    try { this.trace = this._traceOf(a); } catch { this.trace = null; }
    // Where this shot was struck from, for "Re-hit +1" (stroke and distance) in the trees prompt.
    this.lastFrom = a && Array.isArray(a.from) ? [a.from[0], a.from[1]] : null;
    // A look-around DURING the shot ends with the shot. Holding it would leave the next address
    // framed on wherever the player was watching from, which is not where their ball is now.
    if (this.previewDx || this.previewDy) {
      this.previewDx = 0; this.previewDy = 0; this.returning = false;
    }
    // WHERE THE SHOT WAS STRUCK FROM IS `a.from`, NOT `this.ball` (2026-09-06).
    //
    // This used to read `const from = this.ball`, and both callers in `_frame` do
    // `this.ball = [...ballPos]; this._settleShot();` - so `this.ball` had ALREADY been moved to
    // the landing point before it was read as the starting point. `lastShotYd` therefore measured
    // a point against itself and the ring's hub printed **0.0 ft on every shot of every round**,
    // which is what Matt's test-hole video shows from the first frame to the last. One of the
    // reference's two numbers had never once worked.
    //
    // The address position is carried on the ANIMATION, which is the only thing that still knows
    // it once the ball has moved. `golferAt` needs exactly the same value and already had this
    // problem (see "The golfer stands still"), so there is now one field both read.
    const from = a.from || this.ball;
    // THE BALL STOPS WHERE IT STOPPED. On a water shot that is the SPLASH, not the drop: the drop
    // is where it will be PUT BACK, several beats later and only once the player has chosen which
    // drop they want. Moving `this.ball` to the drop here is what made the camera slide there.
    const wat = a.res && a.res.water;
    this.ball = wat ? [...wat.splash] : [...a.res.rest];
    // THE HUB READOUT IS THE DISTANCE THE LAST SHOT TRAVELLED, and it is set HERE, when the ball
    // comes to rest. It used to be set in _fire(), which meant the third tap printed how far the
    // ball was ABOUT to go before it had gone anywhere - the ring told you the outcome while you
    // were still watching the flight (Matt's playtest, 2026-09-04).
    this.lastShotYd = distYd(from, wat ? wat.splash : (a.res.oob ? a.res.oob.at : a.res.rest));
    this.lastShotPutt = a.type === 'putt';   // feet for a putt, yards for anything struck (a 10 yd bunker shot read "30 ft")
    this._xlShotRow(a, from, wat);
    // LONGEST DRIVE is a lifetime best in the stored shape, so it is measured where a golfer
    // measures one: the TEE SHOT, and only when it was actually a driver. A holed 4 iron from the
    // fairway is not a drive, however far it went.
    // ...and a drive into the lake is not a measured drive, however far it flew: `!wat` keeps a
    // lifetime best off a ball nobody could play from where it landed.
    if (this.roundStats && !wat && !a.res.oob && this.shotN === 1 && a.type === 'flight' && a.club && a.club.id === 'driver') {
      this.roundStats.longestDriveYd = Math.max(this.roundStats.longestDriveYd, this.lastShotYd);
    }
    // Any shot can be holed, not just a putt: a pitch that drops, a wood that rolls in.
    if (a.res.holed) {
      this.holed = true;
      this.swing.settle(performance.now());
      this._paintHud();
      this._coach('holed');
      { const seq = this._holeSeq; setTimeout(() => { if (!this.destroyed && this._holeSeq === seq) this._showHoleResult(); }, 700); }
      return;
    }
    this.shotN += 1 + ((a.res && a.res.penalty) || 0);
    this.swing.settle(performance.now());
    // DOUBLE PAR PLUS ONE, AND THE HOLE ENDS THERE. See `maxStrokes` in rounds.js for the rule and
    // why it is real golf rather than an arbitrary limit. `shotN` is the number of the shot about
    // to be played, so `shotN - 1` is how many have been used - and a water penalty can add two at
    // once, which is why this is `>=` and the score is the cap rather than whatever shotN reached.
    if (this._capReached()) { this._pickUp(); return; }
    // A LESSON CARD WAITS FOR THE BALL TO HAVE STOPPED, not for the frame it stops ON.
    //
    // Matt: "The club thing should only pop up once the ball has stopped moving." Measured at
    // frame rate before the fix: the coach stepped at 17898 ms and the animation ended at 17898 -
    // the SAME FRAME. The card was arriving on top of a ball that had, that instant, been rolling;
    // the camera is still easing in for another 245 ms after that, so the whole scene is moving
    // under a card that has just appeared. Nothing is wrong with the numbers - there is simply no
    // beat between the shot finishing and the lesson speaking.
    //
    // The DELAY IS ON THE LESSON, NOT ON THE GAME. `shotN`, the auto-pick, the HUD, the banner and
    // the drop prompt all still land on the settling frame, so nothing about playing the hole is
    // slowed down; only the coach waits. `SETTLE_CARD_MS` matches the 700 ms the holed path
    // already waits before its result card, so the two beats in the game are the same beat.
    // `on-green` goes with it, in the same order, or the putting popup would overtake the card
    // that comes before it.
    // THE PUTTING LESSON FIRES WHEREVER THE PUTTER IS FORCED ON YOU, not only on the green itself.
    // Matt: *"the putting one didn't popup now when i'm putting from the fringe. It gave me the
    // putter, but the clues didn't come up."* `mustPutt` is the predicate that HANDED him the
    // putter (green or fringe), and the lesson was testing a narrower one - so the collar gave him
    // a club he had not been taught and no card explaining it. It still is not `settled`: the
    // fairway and the rough do not force a putter, so a card there would tell a player standing in
    // the fairway to putt. See golf/js/tutorial.js.
    const onGreen = mustPutt(this._lie());
    setTimeout(() => {
      if (this.destroyed || !this.coach) return;
      this._coach('settled');
      // ON THE PUTTING SURFACE, which is a different question from "the ball stopped". The lesson
      // spans a par 4, so the approach may take one shot or three; a putting card fired on
      // `settled` would tell a player standing in the fairway to putt. See golf/js/tutorial.js.
      if (onGreen) this._coach('on-green');
    }, SETTLE_CARD_MS);
    // THE WATER BEAT OWNS THE REST OF THIS SHOT. The aim, the club and the save below all need the
    // ball's FINAL position, and on a water shot nobody knows that yet - the player has not chosen
    // a drop. `_beginWaterBeat` runs the splash, asks, places the ball and then does all three.
    //
    // AND THE HUD IS NOT REPAINTED HERE. `_paintHud` reads `this.ball`, which is the SPLASH right
    // now - so painting it would put "Water", a power penalty and a yardage measured from the
    // middle of a lake on screen for the whole beat, describing a lie the player is never going to
    // play. It is painted once, in `_takeWaterDrop`, when the ball is somewhere real.
    if (wat) { this._beginWaterBeat(wat); return; }

    this.club = autoSelectClub(this._distToPin(), this._lie());
    this.aimRad = startAim(this.hole, this.ball, this.club);
    this._syncTempo();
    this._paintHud();

    // THE PLAYER IS TOLD WHAT THE HAZARD COST, AND ASKED WHEN THERE IS SOMETHING TO ASK.
    // golf-reference-spec.md 21.2: the reference banners the trouble ("In the trees") and then
    // puts up a modal with two stacked buttons - take a drop, or play it as it lies. Ours had
    // neither: a ball in the water was moved and a stroke added with nothing on screen saying so,
    // and a ball in the trees was simply yours to deal with.
    // RED STAKES (2026-12-04, Matt: "We'll play everything as red stakes"): the ball stays out there,
    // and the player picks: play it (no stroke), drop near where it went in (+1), or re-hit (+1).
    if (a.res && a.res.oob) this._showDropPrompt(a.res.oob);
    else if (a.res && a.res.penalty) this._showBanner(t('in_water'), t('penalty_stroke'));
    // A LIP-OUT IS NAMED (2026-12-04, Matt: "sure"): the ball crossed the hole as drawn and stayed out.
    else if (a.res && !a.res.holed && lippedOut(a.res.path || a.res.runPath, this.hole.pin)) this._showBanner(t('lip_out'), '');
    // OFF A CART PATH (2026-12-10): the big bounce is named, so it does not read as a glitch.
    else if (a.res && a.res.onPath && !a.res.holed) this._showBanner(t('cart_path'), '');
    // ...and "in the trees" is any tree, not only the painted wood: a ball a tree just stopped, or
    // one resting under a crown / against a trunk / inside a stand, gets the same two buttons.
    // ...never on the green or its collar: a putt runs under the branches and nothing stops it, so
    // "in the trees" there is a question with no answer (Matt, Red Mesa 7, after a putt).
    // A POWER LINE (2026-09-22) is not a tree: the ball dropped where it met the wire and is played
    // from there, so it is named, not offered a drop. Only a TREE block asks the drop question.
    else if (a.res && a.res.blocked && a.res.blocked.wire != null && !amongTrees(this.hole, this.ball)) this._showBanner(t('blocked_wire'), t('blocked_wire_sub'));
    // A HEDGE (2026-09-24) is named like the wire: the ball stopped against it and is played from there.
    else if (a.res && a.res.blocked && a.res.blocked.hedge != null && !amongTrees(this.hole, this.ball)) this._showBanner(t('blocked_hedge'), t('blocked_hedge_sub'));
    // ONLY WHEN THE TREES ARE IN THE WAY (2026-12-04, the screen test-play agent): it asked on open
    // grass 2.4 yd outside a crown (Bay Club 8), 9 yd from the pin with a clear chip (Bay Club 12), and
    // five shots running along Bay Club 11's fairway edge. A ball with a clear full shot at the pin is
    // not asked.
    // A ball whose lie IS the trees is still always asked.
    else if (!mustPutt(this._lie()) && (this._lie() === 'trees'
      || (((a.res && a.res.blocked && a.res.blocked.tree) || amongTrees(this.hole, this.ball)) && !clearLineToPin(this.hole, this.ball, autoSelectClub)))) this._showDropPrompt();
    // THE BALL IS AT REST HERE, which is the only state worth snapshotting: `this.ball` while
    // `this.anim` runs is a point on a flight path, and a save taken then would restore the ball
    // into mid-air as if it were lying there.
    this._saveRound();
    this._queueLook();            // then look at the next shot's landing zone (the frame skips it under a drop prompt)
  }

  /** THE BALL GOES IN, AND STAYS GONE UNTIL IT IS DROPPED.
   *
   *  Runs as a small state machine driven by `_frame` rather than by a chain of timers, so that a
   *  pause, a re-render or a destroy cannot leave the ball invisible with a timer still owing it.
   *  `phase` is one of:
   *
   *    splash   the ball is on the surface, then gone, and the rings spread  (HOLD + RIPPLE)
   *    ask      the prompt is up; nothing moves. The ball is hidden throughout.
   *    move     the camera is easing to the chosen drop, ball still hidden   (WATER_MOVE_MS)
   *    reveal   the ball drops back in from a yard and a half up             (WATER_REVEAL_MS)
   *
   *  NOT SAVED WHILE IT RUNS, deliberately. `_saveRound` writes `this.ball`, and every position
   *  this beat passes through is a place the ball is not really lying - a lake, or nowhere at all.
   *  A round killed mid-beat restores to the address before this swing and the player plays the
   *  shot again: one swing repeated, nothing lost, nothing incoherent. The save happens the
   *  instant the ball is on the ground at the chosen drop. */
  _beginWaterBeat(w) {
    this.waterBeat = { phase: 'splash', t0: performance.now(), w, hidden: false, height: 0 };
  }

  /** One frame of the beat. Returns nothing; it moves `this.ball`, `waterBeat.hidden` and
   *  `waterBeat.height`, and `_frame` reads those straight into the renderer. */
  _stepWaterBeat(now) {
    const b = this.waterBeat;
    if (!b) return;
    const el = now - b.t0;
    if (b.phase === 'splash') {
      b.sink = Math.max(0, Math.min(1, (el - WATER_HOLD_MS) / WATER_SINK_MS));
      b.hidden = el >= WATER_HOLD_MS + WATER_SINK_MS;
      b.ripple = Math.max(0, Math.min(1, (el - WATER_HOLD_MS) / WATER_RIPPLE_MS));
      if (el >= WATER_HOLD_MS + WATER_RIPPLE_MS) {
        b.phase = 'ask';
        b.t0 = now;
        this._showWaterPrompt(b.w);
      }
      return;
    }
    if (b.phase === 'ask') {
      // The prompt waits for a tap: no timer (see "THE WATER PROMPT WAITS FOR THE PLAYER" above).
      return;
    }
    if (b.phase === 'move') {
      if (el >= WATER_MOVE_MS) { b.phase = 'reveal'; b.t0 = now; b.hidden = false; }
      return;
    }
    // reveal: the ball comes down the last yard and a half, so it reads as being DROPPED rather
    // than switched on. Same height model as the flight - the gap to its own shadow.
    const q = Math.min(1, el / WATER_REVEAL_MS);
    b.height = 1.6 * (1 - q) * (1 - q);
    if (q >= 1) {
      this.waterBeat = null;
      // The input lock is re-armed here, not when the ball went in: `swing.settle` runs LOCK_MS
      // from the moment it is called, and this beat is longer than that on its own.
      this.swing.settle(now);
      this._queueLook();          // the ball is down at the drop: look at the next shot's landing zone
    }
  }

  /** THE CHOICE. Matt: *"You should have the option to drop right before the water or from your
   *  previous location. Same penalty for either."*
   *
   *  It reverses a written decision in `shot.js` ("the rule is real golf's and it needs no UI"),
   *  and it uses the SAME card as the in-the-trees prompt rather than inventing a second one - one
   *  drop prompt, one look, one set of buttons. The stroke has already been charged by
   *  `_settleShot` (`shotN += 1 + penalty`), so neither button changes the score: they only decide
   *  where the ball is put back. */
  _showWaterPrompt(w) {
    if (this.dropEl) return;
    const el = document.createElement('div');
    el.className = 'gf-drop';
    el.innerHTML = `
      <div class="gf-drop__card gf-panel">
        <div class="gf-drop__name">${esc(t('in_water'))}</div>
        <div class="gf-drop__q">${esc(t('water_q'))}</div>
        <div class="gf-drop__cost">${esc(t('drop_either_costs'))}</div>
        <div class="gf-drop__actions">
          <button type="button" class="gf-btn" data-role="water-before"><span>${esc(t('drop_before_water'))}</span></button>
          <button type="button" class="gf-btn" data-role="water-prev"><span>${esc(t('drop_from_previous'))}</span></button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    this.dropEl = el;
    this._on(el.querySelector('[data-role="water-before"]'), 'click', () => this._takeWaterDrop('before'));
    this._on(el.querySelector('[data-role="water-prev"]'), 'click', () => this._takeWaterDrop('prev'));
  }

  /** Put the ball back. `which` is 'before' (the last dry point on the flight line, the default)
   *  or 'prev' (where the shot was played from - stroke and distance).
   *
   *  Playing again from the previous spot CAN put the player straight back into the same trouble,
   *  which is why it is never the automatic choice. It is not a softlock: `maxStrokes` still ends
   *  the hole at double par plus one, and the player chose it with the alternative on screen. */
  _takeWaterDrop(which) {
    const b = this.waterBeat;
    if (!b || (b.phase !== 'ask' && b.phase !== 'splash')) return;
    if (this.dropEl) { this.dropEl.remove(); this.dropEl = null; }
    const w = b.w;
    this.ball = which === 'prev' ? [...w.prev] : [...w.before];
    b.phase = 'move';
    b.t0 = performance.now();
    b.hidden = true;
    // AND THE INPUT LOCK IS RE-ARMED FROM HERE. `swing.settle` runs LOCK_MS from when it is
    // CALLED, and the last call was back when the ball went in - which, with a prompt that can sit
    // open for eight seconds, has long expired. Without this a player could start a backswing
    // while the ball was still hidden and travelling to the drop.
    this.swing.settle(b.t0);
    this.club = autoSelectClub(this._distToPin(), this._lie());
    this.aimRad = startAim(this.hole, this.ball, this.club);
    this._syncTempo();
    this._paintHud();
    // THE BALL IS ON THE GROUND AGAIN, so this is the first point in the whole beat where a
    // snapshot describes somewhere the ball really is. See `_beginWaterBeat`'s header.
    this._saveRound();
  }

  /** The no-choice case: name what happened and clear itself. There is no button because there is
   *  nothing to decide - a ball in the lake cannot be played from the lake. */
  /** THE COURSE SIGN (2026-12-10, Matt: Joe, a few holes into his first Fresh Pond challenge, texted to ask whether
   *  the course was Fresh Pond; "make a sign or screen or something that clearly shows the name of the course in big
   *  letters going into the first hole of an accepted challenge. Maybe other places too"). The course's name on a
   *  sign over the first hole's opening look, for each player's first hole of a challenge and a solo round's first
   *  hole. THE NAME ONLY (same day, Matt: "I don't like how the signs say 'the real course'. Remove that. Just have the
   *  course name"). It clears itself, takes no taps, and never shows on a resume. */
  _showCourseSign() {
    const c = this.course;
    if (!c || !this.rootEl || this.tutorialRun || !COURSES.some((k) => k.id === c.id)) return;
    const el = document.createElement('div');
    el.className = 'gf-sign';
    el.innerHTML = `<div class="gf-sign__board"><b>${esc(t(`course_${c.id}`))}</b></div><i></i>`;
    this.rootEl.appendChild(el);
    // NEVER OVER THE GOLFER (2026-12-21, Matt: "Fix all four", the Worcester test-play: on Worcester 1 the golfer stood
    // under the sign for its first 0.7 s). When the ball, as the opening look starts, is within SIGN_CLEAR_PX of where
    // the sign stands, the sign goes just above the bottom controls instead.
    if (this.cam && this.ball) {
      const r = el.getBoundingClientRect(); const v = this.rootEl.getBoundingClientRect();
      const [, by] = this.cam.scr(this.ball[0], this.ball[1]);
      const t0 = r.top - v.top; const b0 = r.bottom - v.top;
      if (by > t0 - SIGN_CLEAR_PX && by < b0 + SIGN_CLEAR_PX) {
        const band = this._clearBand();
        if (band) {
          const low = band.bottom - (b0 - t0);
          if (low > b0 && (by < low - SIGN_CLEAR_PX || by > band.bottom + SIGN_CLEAR_PX)) el.style.top = `${Math.round(low)}px`;
        }
      }
    }
    setTimeout(() => { if (el.parentNode) el.remove(); }, 3600);
  }

  _showBanner(name, sub) {
    const el = document.createElement('div');
    el.className = 'gf-banner';
    el.innerHTML = `<b>${esc(name)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}`;
    this.rootEl.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.remove(); }, 2500);
  }

  /** The choice case. A ball in the trees is playable, so the player gets the reference's two
   *  buttons rather than a rule applied over their head. A drop costs a stroke and goes through
   *  `treeDropSpot`, built on the SAME `dropNear` the water rule uses. */
  _showDropPrompt(oob = null) {
    if (this.dropEl) return;
    const el = document.createElement('div');
    el.className = 'gf-drop';
    el.innerHTML = `
      <div class="gf-drop__card gf-panel">
        <div class="gf-drop__name">${esc(t(oob ? 'lie_oob' : 'in_trees'))}</div>
        <div class="gf-drop__actions">
          <button type="button" class="gf-btn" data-role="drop-take" aria-label="${esc(`${t('take_drop')}, ${t('drop_costs')}`)}"><span>${esc(t('drop_plus1'))}</span></button>
          ${this.lastFrom ? `<button type="button" class="gf-btn" data-role="drop-rehit" aria-label="${esc(t('a11y_rehit'))}"><span>${esc(t('rehit_plus1'))}</span></button>` : ''}
          <button type="button" class="gf-btn" data-role="drop-play" aria-label="${esc(t('play_from_lie'))}"><span>${esc(t('play_it'))}</span></button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    this.dropEl = el;
    const close = () => { if (this.dropEl) { this.dropEl.remove(); this.dropEl = null; } };
    this._on(el.querySelector('[data-role="drop-play"]'), 'click', () => { close(); this._queueLook(); });
    // RE-HIT +1 (2026-12-03, Matt: "add a 'rehit +1' option to try another shot from your previous
    // location for a 1 stroke penalty"): stroke and distance, back to where the last shot was struck.
    const rehit = el.querySelector('[data-role="drop-rehit"]');
    if (rehit) this._on(rehit, 'click', () => this._moveForPenalty(this.lastFrom, 'rehit', close));
    this._on(el.querySelector('[data-role="drop-take"]'), 'click', () => {
      // Out of the trees AND never into the water; a stroke either way: `treeDropSpot` (shot.js), which
      // never comes back empty while the last shot's spot is known (deep in a wood it used to, and the
      // button did nothing).
      const moved = oob ? oobDropSpot(this.hole, oob, this.lastFrom, autoSelectClub)
        : treeDropSpot(this.hole, this.ball, this.lastFrom, autoSelectClub);
      this._moveForPenalty(moved && moved.rest, oob ? 'oobdrop' : 'treedrop', close);
    });
  }

  /** One penalty stroke, the ball moved to `to` (a drop, or back to the last shot's spot). */
  _moveForPenalty(to, kind, close) {
    if (to) {
      this.ball = [to[0], to[1]];
      this._xlEv(kind, to);
      this.shotN += 1;
      // A challenge's hole ends at its cap even when a drop is what reached it (the match log
      // refuses a score past double par plus one).
      if (this.mp && this._capReached()) { close(); this._pickUp(); return; }
      this.club = autoSelectClub(this._distToPin(), this._lie());
      this.aimRad = startAim(this.hole, this.ball, this.club);
      this._syncTempo();
      this._aimCamera(false);
      this._paintHud();
      this._saveRound();          // the drop moved the ball and cost a stroke: both are state
    }
    close();
    if (to) this._queueLook();
  }

  // ---------------------------------------------------------------- painting ----
  _paintHud() {
    if (!this.el || !this.hole) return;
    this._tcRect = null;          // the top-centre box may change size; `_fadeTcOverBall` re-measures
    this._hudRects = null;        // ...and so may the corners (`_pinOverHud`)
    const lie = this._lie();
    const L = lieOf(lie);
    this.el.holeno.textContent = t('hud_hole', { n: this.hole.n });
    this.el.par.textContent = String(this.hole.par);
    this.el.shot.textContent = String(this.shotN);
    // THE LESSON IS NOT A PRACTICE HOLE, AND THE HUD SAID IT WAS. It runs as `roundId:
    // 'practice'` (one hole, no `bestRoundByCourse` write), which is right for the recorder and
    // wrong for the label: the result card says "Tutorial complete" while the panel above it read
    // "practice" for the whole lesson.
    // A REAL ROUND SHOWS ITS TOTAL TO PAR SO FAR instead (2026-12-03, Matt's mockup: "Total +1").
    const modeTxt = this.mp
      ? (this.mp.game && this.pos >= this.mp.game.holes.length
        ? t('mp_hud_po', { name: String((this.mp.them && this.mp.them.name) || '?').split(/\s+/)[0], n: this.pos - this.mp.game.holes.length + 1 })
        : t('mp_hud', { name: String((this.mp.them && this.mp.them.name) || '?').split(/\s+/)[0], n: this.pos + 1, all: this.mp.game ? this.mp.game.holes.length : this.holeIdxs.length }))
      : this.tutorialRun
      ? t('mode_tutorial')
      : this.roundId === 'practice'
        ? t('mode_practice')
        : '';
    this.el.mode.textContent = modeTxt;
    this.el.mode.hidden = !modeTxt;
    this.el.totrow.hidden = !!modeTxt;
    if (!modeTxt) {
      const done = this.holeIdxs.filter((_, i) => Number.isFinite(this.scores[i]));
      const toPar = done.reduce((a, i) => a + this.scores[this.holeIdxs.indexOf(i)], 0)
        - done.reduce((a, i) => a + this.course.holes[i].par, 0);
      this.el.tot.textContent = toPar === 0 ? t('board_even') : toPar > 0 ? `+${toPar}` : `-${-toPar}`;
    }

    // THE BOX ON THE RIGHT (2026-12-03, docs/mockups/golf/hud-v4.html). Closed: the pin, big. Open
    // (a tap; remembered in settings, `hudOpen`): the green itself with the pin's yards on it, the
    // back above and the front below. Then one row each, all the same size: Elevation (real ground
    // only), the surface and its power (only below 100 %: Matt, "it's unnecessary to say 100% ever"),
    // the way the lie pushes the shot, and the wind (never on a putt: `simulatePutt` has no wind).
    // Putting: the feet, big, and the elevation; no green to open.
    const d = this._distToPin();
    const club = this._activeClub();
    const putting = isPutter(club);
    const open = !putting && !!this.settings.hudOpen;
    const box = this.el.tc;
    if (box.dataset.open !== (open ? '1' : '0')) { box.dataset.open = open ? '1' : '0'; this._tcRect = null; this._hudRects = null; }
    box.dataset.putt = putting ? '1' : '0';
    box.setAttribute('role', putting ? 'group' : 'button');
    if (putting) box.removeAttribute('aria-expanded'); else box.setAttribute('aria-expanded', open ? 'true' : 'false');
    this.el.chev.style.display = putting ? 'none' : '';
    this.el.chev.style.transform = open ? 'rotate(180deg)' : '';
    // WHOLE YARDS AND WHOLE FEET (2026-12-03 review: "316.4 yds"; 2026-12-04, the screen test-play agent:
    // "6.0 ft" beside "14 ft"). A decimal only under 2 ft, where a whole number would read 0 or 1.
    const ftNow = d * FT_PER_YD;
    this.el.dist.innerHTML = putting
      ? `${ftNow < 2 ? ftNow.toFixed(1) : Math.round(ftNow)}<small> ${t('ft')}</small>`
      : `${Math.round(d)}<small> ${t('yds')}</small>`;
    // Nor a distance ("0.0 ft" sat behind the result card).
    this.el.dist.hidden = open || !!this.holed;
    // A holed ball left the box EMPTY, a bare dark strip over the result card (admin devices only).
    if (admFix()) box.style.visibility = this.holed ? 'hidden' : '';
    this._paintGreenMap(d, putting, open);

    // THE SURFACE, IN WORDS, AND ITS POWER CAP, on ONE row ("Rough 82%"; Matt: "Do not have it say
    // 'Lie: Rough'"). Every bad lie caps distance and narrows the band; the band is drawn narrower.
    this.el.lie.textContent = t(`lie_${lie}`);
    this.el.power.textContent = L.power < 1 ? `${Math.round(L.power * 100)}%` : '';
    this.el.lierow.hidden = !(L.power < 1) || putting;

    this._paintSlope(d, club, putting, L);

    this.el.clubart.innerHTML = clubArtSVG(club.id);
    // ONE LINE, CENTRED; the short name only when the full one does not fit (2026-12-03, Matt:
    // "'pitch wedge' is left aligned in that box. why? if it can't fit, just put PW").
    const nm = this.el.clubname;
    nm.textContent = t(`club_${club.id}`);
    if (nm.clientWidth > 0 && nm.scrollWidth > nm.clientWidth + 1) nm.textContent = t(`clubshort_${club.id}`);
    // HOW FAR THIS CLUB GOES, ON THIS LIE, printed under its name. The reference's tile carries a
    // number and ours did not, so the only way to know what a 6 iron was worth here was to swing
    // it. It is the LIE-ADJUSTED full-power carry, so it drops as the lie worsens - which makes
    // the "Power: 82%" line above it something the player can act on rather than just read.
    this.el.clubyds.textContent = putting
      ? `${puttRangeFt(club).toFixed(0)} ${t('ft')}`
      : `${Math.round(club.carry * L.power)} ${t('yds')}`;

    // THE WIND. It is a constant for the hole (see shot.js's windFor), so this only has to be
    // painted when the hole changes - but it is painted here with everything else because a HUD
    // whose parts refresh on different schedules is how a panel ends up showing the last hole's
    // number. The arrow points where the wind BLOWS, which is the direction the ball is pushed.
    const w = windFor(this.hole);
    // IN MPH (2026-12-03 review: "wind has no unit"). The game's wind is 0-2.0 units; one unit
    // pushes a 7 iron about as far sideways as a 10 mph crosswind is usually said to, so it reads
    // as x10 mph. An approximation of the game's own scale, not a measurement.
    const mph = Math.round(w.speed * WIND_MPH_PER_UNIT);
    this.el.wind.textContent = `${mph} ${t('mph')}`;
    // On a course map the screen is north up, so the hole's own directions turn by its bearing.
    // A wind that ROUNDS to 0 mph is drawn calm (2026-12-04, the screen test-play agent: Pine Valley 2
    // showed an arrow with "0 mph").
    this.el.windarrow.innerHTML = windArrow((w.bearing + (this.cam ? this.cam.phi || 0 : 0)) * (180 / Math.PI), !(mph > 0));
    // AND IT IS HIDDEN ON A PUTT. `shot.js` applies no wind to `simulatePutt` at all - deliberately,
    // because wind does not move a rolling ball meaningfully and it would make the break unreadable
    // - so a wind panel over a putt is a number that cannot affect anything the player is about to
    // do. Reading one and adjusting for it is worse than not having it.
    this.el.windpanel.hidden = this._putting();
    // The swing button's text is `_paintSwingLabel`'s, so that it can name WHICH TAP IS NEXT. This
    // only drops the cache, because the element is rebuilt on a re-render and on a language change.
    this._swingLabelKey = null; this._swingArmed = null;
  }

  /** THE GREEN, OPENED (2026-12-03, Matt: "F? B? what? Can we get a mini map of the green with these
   *  labels?", then docs/mockups/golf/hud-v4.html). The hole's own green, turned as the screen shows
   *  it, a flag at the real pin with its yards on the green, the BACK of the green above and the
   *  FRONT below: where the line from the ball to the cup enters and leaves it, in whole yards. */
  _paintGreenMap(d, putting, open) {
    const box = this.el && this.el.fb;
    if (!box) return;
    if (!open || putting || !this.hole || !this.hole.green) {
      if (!box.hidden) { box.hidden = true; this._tcRect = null; }
      return;
    }
    // While the ball is in the air the numbers are the last shot's; they change when it lands.
    if (this.anim && this._fbHTML) { box.hidden = false; return; }
    const poly = this.hole.green.poly; const b = this.ball; const p = this.hole.pin;
    const ux = (p[0] - b[0]) / (d || 1); const uy = (p[1] - b[1]) / (d || 1);
    let f = null; let k = null;
    for (let s2 = 0; s2 <= d + 60; s2 += 0.5) {
      if (pointInPoly([b[0] + ux * s2, b[1] + uy * s2], poly)) { if (f == null) f = s2; k = s2; }
    }
    const F = f == null ? null : Math.round(f); const B = k == null ? null : Math.round(k);
    // TURNED SO THE SHOT GOES UP THE BOX: the back of the green at the top, the front at the bottom,
    // whichever way the hole lies on screen (x = the shot's right, y = back toward the ball).
    const Uv = [ux, uy]; const Rv = [uy, -ux];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const scr = (q) => [q[0] * Rv[0] + q[1] * Rv[1], -(q[0] * Uv[0] + q[1] * Uv[1])];
    const pts = poly.map((q) => { const s3 = scr(q); x0 = Math.min(x0, s3[0]); x1 = Math.max(x1, s3[0]); y0 = Math.min(y0, s3[1]); y1 = Math.max(y1, s3[1]); return s3; });
    const W = 116, H = 104, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const K = Math.min(8, (W - 10) / (1.16 * Math.max(1, x1 - x0)), (H - 10) / (1.16 * Math.max(1, y1 - y0)));
    const at = (s3, fr = 1) => [+(W / 2 + (s3[0] - mx) * K * fr).toFixed(1), +(H / 2 + (s3[1] - my) * K * fr).toFixed(1)];
    const green1 = pts.map((s3) => at(s3));
    const poly1 = (fr) => pts.map((s3) => at(s3, fr).join(',')).join(' ');
    const [px, py] = at(scr(p));
    // The pin's yards ON the green: above the flag if it fits there, else under the cup, else
    // wherever has the most green; dark on the green, white if it has to sit off it.
    const lx = Math.max(34, Math.min(W - 34, px + 9));
    const spots = [py - 30, py + 22, py - 22, py + 30].filter((y) => y >= 12 && y <= H - 10);
    const fits = (y) => [-24, 0, 24].every((dx) => pointInPoly([lx + dx, y], green1));
    const ly = spots.find(fits)
      ?? spots.find((y) => pointInPoly([lx, y], green1)) ?? (spots[0] ?? Math.max(12, py - 30));
    const onGreen = fits(ly);
    const yd = `<small> ${esc(t('yds'))}</small>`;
    const html = `<div class="gf-box__mid">${B == null ? '' : `${B}${yd}`}</div>`
      + `<svg class="gf-minigreen" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(F == null ? '' : t('a11y_fb', { f: `${F} ${t('yds')}`, b: `${B} ${t('yds')}` }))}">`
      + `<polygon points="${poly1(1.16)}" fill="#96c04a"/><polygon points="${poly1(1)}" fill="#a8d95e" stroke="#7fb046" stroke-width="1"/>`
      + `<line x1="${px}" y1="${py}" x2="${px}" y2="${py - 17}" stroke="#fff" stroke-width="2"/>`
      + `<path d="M${px} ${py - 17} L${px + 11} ${py - 13.5} L${px} ${py - 10} Z" fill="#e01b1b"/>`
      + `<circle cx="${px}" cy="${py}" r="2.8" fill="#111" stroke="#fff" stroke-width="1"/>`
      + `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle" class="gf-minigreen__pin${onGreen ? '' : ' is-off'}">${Math.round(d)}<tspan class="gf-minigreen__u"> ${esc(t('yds'))}</tspan></text>`
      + `</svg>`
      + `<div class="gf-box__mid">${F == null ? '' : `${F}${yd}`}</div><hr>`;
    if (html !== this._fbHTML) { box.innerHTML = html; this._fbHTML = html; }
    if (box.hidden) { box.hidden = false; this._tcRect = null; }
  }

  /** THE GROUND, READ OUT (2026-12-02, Matt's mockup docs/mockups/golf/slopes.html: "say how many
   *  feet up or down it is ... then just use an arrow for the way the lie will push you and the
   *  number"; moved into the right-hand box 2026-12-03). Elevation: the feet up or down to where the
   *  aim lands (to the cup on a putt). Then one arrow per way the lie pushes a shot of this length
   *  with this club, once it is worth a yard. Real-ground holes only. */
  _paintSlope(d, club, putting, L) {
    const box = this.el.slope;
    if (!box) return;
    // A HOLED BALL HAS NO ELEVATION TO READ (2026-12-04, the screen test-play agent: "Elevation 0 ft" behind the card).
    const terrain = !!this.hole.terrain && !this.holed;
    if (this.el.elevrow.hidden === terrain) { this.el.elevrow.hidden = !terrain; this._tcRect = null; }
    // While the ball is moving the rows keep describing the shot just struck; they change with the next.
    // Once a water drop is chosen the ball IS at its new spot, so the rows are the next shot's from then on (2026-12-22,
    // the Heritage test-play: "Before the water" kept the last shot's feet and arrows, 24 ft down for a shot 35 ft up).
    if (this.anim || (this.waterBeat && this.waterBeat.phase !== 'move' && this.waterBeat.phase !== 'reveal')) return;
    const r = !terrain ? null
      : putting ? slopeRead(this.hole, this.ball, this._bearingToPin(), club, d)
        : slopeRead(this.hole, this.ball, this.aimRad, club, Math.min(d, club.carry * L.power));
    if (terrain) {
      const ft = r ? Math.round(r.feet) : 0;
      const eh = Math.abs(ft) >= 1
        ? `<span role="img" aria-label="${esc(t(ft > 0 ? 'slope_up' : 'slope_down', { n: `${Math.abs(ft)} ${t('ft')}` }))}">${SLOPE_ICON[ft > 0 ? 'up' : 'down']}</span>${Math.abs(ft)} ${t('ft')}`
        : `0 ${t('ft')}`;
      if (eh !== this._elevHTML) { this.el.elev.innerHTML = eh; this._elevHTML = eh; }
    }
    const chips = [];
    if (r && !putting) {
      // Each push's arrow is turned to where it sends the ball ON SCREEN: the shot's own left or
      // right, short or long, whichever way the hole lies (a course map turns by `phi`).
      const toScreen = (rad) => Math.round(((rad + ((this.cam && this.cam.phi) || 0)) * 180 / Math.PI + 360) % 360);
      const side = Math.round(r.sideYd);
      if (Math.abs(side) >= 1) chips.push([side < 0 ? 'left' : 'right', Math.abs(side), toScreen(this.aimRad + (side < 0 ? -1 : 1) * Math.PI / 2)]);
      const len = Math.round(r.lenYd);
      if (Math.abs(len) >= 1) chips.push([len < 0 ? 'short' : 'long', Math.abs(len), toScreen(this.aimRad + (len < 0 ? Math.PI : 0))]);
    }
    // ONE ROW, the unit said once at its end.
    const html = chips.length ? `<span></span><b>${chips.map(([k, n, deg]) => {
      const said = `${n} ${t(n === 1 ? 'yd' : 'yds')}`;
      return `<span class="gf-slopechip" role="img" aria-label="${t('slope_' + k, { n: said })}"><i class="gf-pushdir" style="transform:rotate(${deg}deg)">${SLOPE_ICON.push}</i>${n}</span>`;
    }).join('')}<span>${t(chips.length === 1 && chips[0][1] === 1 ? 'yd' : 'yds')}</span></b>` : '';
    if (html !== this._slopeHTML) { box.innerHTML = html; this._slopeHTML = html; }
    if (box.hidden !== !chips.length) { box.hidden = !chips.length; this._tcRect = null; }
  }

  /** THE FLAG IS NEVER LOST UNDER THE CONTROLS. Called every frame with the ball; only the cup is
   *  needed now (the old top-centre readout, which faded over the ball, is gone: 2026-12-03, Matt:
   *  "so it doesn't have to get faded to see the hole"). */
  _fadeTcOverBall(ballPos, height, cam) {
    if (!this.el || !this.canvas || !cam || !this.hole) return;
    const [px, py] = cam.scr(this.hole.pin[0], this.hole.pin[1]);
    this._pinOverHud(px, py);
    if (admFix()) this._ballOverHud(ballPos, cam);
  }

  /** THE BALL IS NEVER LOST UNDER THE CONTROLS OR OFF THE SCREEN (admin devices only, 2026-12-15 test-play: at
   *  address the ball and golfer often sat under the meter tray, and after a free look the ball was off screen).
   *  Display only, the camera is not moved: when the ball at rest is under a HUD box or outside the view, a small
   *  ball marker sits at that box's edge (or the screen's edge) with an arrow pointing at the real ball. */
  _ballOverHud(ballPos, cam) {
    if (!this.el || !this.canvas || !ballPos) return;
    let m = this._ballMark;
    const show = !this.anim && !this.holed && !this.waterBeat && !this.dropEl;
    let at = null; let ang = 0;
    if (show) {
      const [bx, by] = cam.scr(ballPos[0], ballPos[1]);
      const W = this.canvas.clientWidth; const H = this.canvas.clientHeight;
      // The boxes: `_pinOverHud`'s list, re-measured when it is, but the meter tray as ONE box (its padding too).
      if (this._ballRectsOf !== this._hudRects) {
        this._ballRectsOf = this._hudRects;
        const v = this.canvas.getBoundingClientRect();
        this._ballRects = [];
        // THE SAFE AREA, as the HUD itself sits in it: the bottom clusters stand 10 px above the bottom inset
        // (`--gf-safe-b`) and the top ones start under the top pad, so the marker keeps inside those lines.
        { const bl = this.rootEl.querySelector('.gf-bl'); const tl = this.rootEl.querySelector('.gf-tl');
          const bb = bl && bl.getBoundingClientRect(); const tb = tl && tl.getBoundingClientRect();
          this._ballSafe = { b: bb && bb.height ? bb.bottom - v.top + 10 : v.height, t: tb && tb.height ? tb.top - v.top : 0 }; }
        for (const k of ['bl', 'br', 'tl', 'tr']) {
          const n = this.rootEl.querySelector(`.gf-${k}`);
          if (!n || n.hidden) continue;
          // EACH CORNER CLUSTER IS ONE SOLID BOX (2026-12-18, Matt: "Fix both", the Worcester test-play): measured
          // child by child, the gaps between the top-right box's rows let the marker sit inside it, over "yds".
          const r = n.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) this._ballRects.push({ l: r.left - v.left, r: r.right - v.left, t: r.top - v.top, b: r.bottom - v.top });
        }
      }
      const rects = this._ballRects || [];
      const PAD = 4;
      const inBox = (x, y, pad = PAD) => rects.find((q) => x > q.l - pad && x < q.r + pad && y > q.t - pad && y < q.b + pad);
      const off = bx < 0 || by < 0 || bx > W || by > H;
      if (off || inBox(bx, by)) {
        const M = 30;                               // the 24 px marker's half plus its arrow, so neither leaves the screen
        const sf = this._ballSafe || { t: 0, b: H };
        const T = Math.max(M, sf.t + M); const B = Math.min(H - M, sf.b - M);
        let x = Math.min(W - M, Math.max(M, bx)); let y = Math.min(B, Math.max(T, by));
        // Out of every box: to the nearest edge of the box it falls in that stays on screen.
        // The marker (its 10 px circle) stays clear of every box, not just its centre.
        // Every box's edges are tried, and only a spot clear of ALL the boxes counts (2026-12-22, the Heritage test-play):
        // on a 375 px phone the gap between the two bottom clusters is narrower than the marker, and stepping out of one
        // into the other and back left it on the Swing button.
        if (inBox(x, y, MARK_CLEAR_PX)) {
          const c = rects.flatMap((q) => [[q.l - M, y], [q.r + M, y], [x, q.t - M], [x, q.b + M]])
            .filter(([cx, cy]) => cx >= M && cx <= W - M && cy >= T && cy <= B && !inBox(cx, cy, MARK_CLEAR_PX))
            .sort((a1, b1) => Math.hypot(a1[0] - bx, a1[1] - by) - Math.hypot(b1[0] - bx, b1[1] - by));
          if (c.length) [x, y] = c[0];
        }
        at = [x, y]; ang = Math.atan2(by - y, bx - x) * 180 / Math.PI;
      }
    }
    if (at && !(m && m.isConnected)) {
      m = document.createElement('div');
      m.className = 'gf-ballmark';
      m.setAttribute('aria-hidden', 'true');
      m.innerHTML = '<b></b><i></i>';
      this.rootEl.appendChild(m);
      this._ballMark = m;
    }
    if (m) {
      m.hidden = !at;
      if (at) { m.style.transform = `translate(${Math.round(at[0])}px, ${Math.round(at[1])}px)`; m.firstChild.style.transform = `rotate(${ang.toFixed(1)}deg)`; }
    }
  }

  /** THE FLAG IS NEVER LOST UNDER THE CONTROLS (2026-12-03, the review: "the meter covers the pin on
   *  down-screen holes"; Matt: fix it another way than turning the camera). When the cup falls under
   *  a HUD panel, a small flag is drawn ON TOP of the panel at the same spot. `px, py` = the cup on
   *  screen (canvas px). */
  _pinOverHud(px, py) {
    if (!this.el || !this.canvas) return;
    if (!this._hudRects) {
      const v = this.canvas.getBoundingClientRect();
      this._hudRects = [];
      for (const k of ['bl', 'br', 'tl', 'tr']) {
        const n = this.rootEl.querySelector(`.gf-${k}`);
        if (!n || n.hidden) continue;
        for (const c of n.children) {
          const r = c.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) this._hudRects.push({ l: r.left - v.left, r: r.right - v.left, t: r.top - v.top, b: r.bottom - v.top });
        }
      }
    }
    const hidden = !this.holed && !this.waterBeat && this._hudRects.some((q) => px > q.l - 4 && px < q.r + 4 && py - 16 < q.b && py > q.t - 4);
    let m = this._pinMark;
    if (hidden && !m) {
      m = document.createElement('div');
      m.className = 'gf-pinmark';
      m.setAttribute('aria-hidden', 'true');
      m.innerHTML = '<i></i><b></b>';
      this.rootEl.appendChild(m);
      this._pinMark = m;
    }
    if (m) {
      m.hidden = !hidden;
      if (hidden) m.style.transform = `translate(${Math.round(px)}px, ${Math.round(py)}px)`;
    }
  }

  /** Hold the free-look camera inside the hole. Without this the view scrolls off the map into
   *  flat colour, which is disorienting and offers no way back. */
  _clampPreview() {
    if (!this.cam) return;
    if (this.hole.frame && this.hole.map) {
      const c = clampOnMap(this.hole.frame, this.hole.map.bounds, this.cam.x + this.previewDx, this.cam.y + this.previewDy, this.cam.halfW, this.cam.halfH);
      this.previewDx = c[0] - this.cam.x; this.previewDy = c[1] - this.cam.y;
      return;
    }
    const b = this.hole.bounds;
    const spanX = b.maxX - b.minX;
    const minX = spanX <= this.cam.halfW * 2 ? (b.minX + b.maxX) / 2 : b.minX + this.cam.halfW;
    const maxX = spanX <= this.cam.halfW * 2 ? (b.minX + b.maxX) / 2 : b.maxX - this.cam.halfW;
    const minY = b.minY + this.cam.halfH;
    const maxY = b.maxY - this.cam.halfH;
    this.previewDx = Math.min(maxX, Math.max(minX, this.cam.x + this.previewDx)) - this.cam.x;
    this.previewDy = Math.min(maxY, Math.max(minY, this.cam.y + this.previewDy)) - this.cam.y;
  }

  _aimCamera(snap) {
    if (!this.cam) return;
    // THE VIEW TIGHTENS ON THE GREEN. A full shot is framed 95 yds across so the landing area and
    // both tree lines are visible; a putt is measured in FEET, and reading a 6 ft putt across
    // 95 yds of screen puts it in 2 % of the frame with a sub-pixel break. It eases between the
    // two rather than snapping, except on the first frame of a hole, so walking onto the green
    // reads as the camera coming down to you.
    // ...and a ball within NEAR_PIN_ZOOM_YD of the pin on any ground (2026-12-04): at the 95 yd view a
    // ball 2 ft from the hole is drawn sitting in it.
    const nearPin = this.ball && this.hole && distYd(this.ball, this.hole.pin) < NEAR_PIN_ZOOM_YD;
    // In the water the camera comes in on the ball, centred, so its going in is plain to see.
    const wet = !!(this.waterBeat && (this.waterBeat.phase === 'splash' || this.waterBeat.phase === 'ask'));
    // PUTTING SHOWS THE GOLFER, THE BALL, THE WHOLE GREEN, AND THE HOLE (2026-12-16, Matt: "when putting,
    // the screen should move to make sure the player, ball, and full green and hole are all visible"):
    // `_puttFrame` sizes and centres the view on all four, clear of the HUD boxes; never tighter than
    // VIEW_W_GREEN_YDS. Null (no green, no room) = the old framing below.
    const pf = wet || this.holed ? null : (this._mustPutt() || this._putting()) ? this._puttFrame() : this._chipFrame();
    const wantW = pf ? pf.w : wet ? WATER_VIEW_W_YDS : (this._mustPutt() || nearPin) ? VIEW_W_GREEN_YDS : VIEW_W_YDS;
    this.cam.setWidth(snap ? wantW : this.cam.widthYds + (wantW - this.cam.widthYds) * 0.18);
    // The ball sits LOW in the frame so the player sees up the hole toward the green. 0.5 puts it
    // about a quarter of the way up the screen, which is what makes the aim ladder's far dots
    // reachable by eye rather than only by scrolling the preview.
    //
    // ON THE GREEN IT IS ALMOST CENTRED. That offset exists to show a fairway the ball is about to
    // fly up; a putt's target is a few feet away, so pushing the ball to the bottom of the frame
    // just spends the top half of the screen on whatever is behind the green.
    //
    // ON A COURSE MAP (world.js) "up the hole" may be across the screen - hole 3 at Bay Club plays
    // east, so its tee sits at the LEFT - and the offset is measured along the hole, as far as the
    // screen reaches that way (`reach`; on an unturned hole that is exactly halfH).
    const want = pf ? pf.c : wet ? [...this.ball] : this._ahead(this.ball, this._mustPutt() ? 0.12 : 0.5);
    const c = pf || wet ? want : this._keepBallAndCupClear(want);
    // Across the screen the camera snaps to the ball (as it always has); up the screen it eases.
    const R = this.cam.right(); const U = this.cam.up();
    const turned = !!this.cam.phi;
    const k = (v, now) => (snap ? v : now + (v - now) * 0.18);
    const cr = c[0] * R[0] + c[1] * R[1]; const cu = c[0] * U[0] + c[1] * U[1];
    const r = turned ? k(cr, this.cam.x * R[0] + this.cam.y * R[1]) : cr;
    const u = k(cu, this.cam.x * U[0] + this.cam.y * U[1]);
    this.cam.x = R[0] * r + U[0] * u;
    this.cam.y = R[1] * r + U[1] * u;
    this.cam.clamp();
  }

  /** The screen band the HUD leaves clear, in canvas px: {top, bottom, w, h}, or null. */
  _clearBand() {
    if (!this.el || !this.canvas) return null;
    const view = this.canvas.getBoundingClientRect();
    if (view.height < 8 || view.width < 8) return null;
    const M = 14;
    let top = 0; let bottom = view.height;
    for (const key of ['tl', 'tc', 'tr']) {
      const n = this.el[key];
      if (!n || n.hidden) continue;
      const r = n.getBoundingClientRect();
      if (r.height > 0) top = Math.max(top, r.bottom - view.top + M);
    }
    for (const key of ['bl', 'br']) {
      const n = this.el[key];
      if (!n || n.hidden) continue;
      const r = n.getBoundingClientRect();
      if (r.height > 0) bottom = Math.min(bottom, r.top - view.top - M);
    }
    return { top, bottom, w: view.width, h: view.height };
  }

  /** THE PUTTING VIEW: {c, w} = the camera centre and width (yards) that show the golfer, the ball,
   *  the whole green, and the cup inside the band the HUD leaves clear. Width is at least
   *  VIEW_W_GREEN_YDS and at most PUTT_VIEW_MAX_YDS (a ball far off a big green: the ball and the cup
   *  win, the green's far edge may go). Null when there is no green or no clear band. */
  /** A short chip's view (CHIP_ZOOM_YD): the putt framing when it is tighter than a full shot's, else null. */
  _chipFrame() {
    if (!this.ball || !this.hole || this._mustPutt() || this._putting()) return null;
    if (distYd(this.ball, this.hole.pin) >= CHIP_ZOOM_YD) return null;
    const f = this._puttFrame(CHIP_PIN_PAD_YD);
    return f && f.w < VIEW_W_YDS ? f : null;
  }

  _puttFrame(chipPad = 0) {
    const g = this.hole && this.hole.green && this.hole.green.poly;
    if (!this.cam || !this.ball || !Array.isArray(g) || g.length < 3) return null;
    const band = this._clearBand();
    if (!band || band.bottom - band.top < band.h * 0.25) return null;
    const R = this.cam.right(); const U = this.cam.up();
    const rOf = (p) => p[0] * R[0] + p[1] * R[1]; const uOf = (p) => p[0] * U[0] + p[1] * U[1];
    const box = (pts, padYd) => {
      let r0 = Infinity; let r1 = -Infinity; let u0 = Infinity; let u1 = -Infinity;
      for (const [p, pad] of pts) { const r = rOf(p); const u = uOf(p); r0 = Math.min(r0, r - pad); r1 = Math.max(r1, r + pad); u0 = Math.min(u0, u - pad); u1 = Math.max(u1, u + pad); }
      return { r0, r1, u0, u1 };
    };
    const SIDE = 12;   // px each side
    const fit = (b, padPx) => {
      const needW = (b.r1 - b.r0) * band.w / Math.max(8, band.w - 2 * SIDE - 2 * padPx);
      const needH = (b.u1 - b.u0) * band.w / Math.max(8, band.bottom - band.top - 2 * padPx);
      return Math.max(VIEW_W_GREEN_YDS, needW, needH);
    };
    // The golfer stands beside the ball, about his own height off it: PUTT_GOLFER_PAD_YD round the ball.
    const must = [[this.ball, PUTT_GOLFER_PAD_YD], [this.hole.pin, chipPad || 1]];
    const all = chipPad ? must : [...must, ...g.map((p) => [p, PUTT_COLLAR_PAD_YD])];
    let b = box(all); let w = fit(b, 0);
    if (w > PUTT_VIEW_MAX_YDS) { b = box(must); w = Math.min(PUTT_VIEW_MAX_YDS, fit(b, 0)); }
    if (w > PUTT_VIEW_MAX_YDS) return null;
    const ppy = band.w / w;
    const cr = (b.r0 + b.r1) / 2;
    // Screen y = h/2 - (u - camU) x ppy: the box's middle sits at the clear band's middle.
    const cu = (b.u0 + b.u1) / 2 + ((band.top + band.bottom) / 2 - band.h / 2) / ppy;
    return { c: [R[0] * cr + U[0] * cu, R[1] * cr + U[1] * cu], w };
  }

  /** A camera centre `frac` of the view ahead of `p`, up the hole (the hole's +y). */
  _ahead(p, frac) {
    const k = this.cam.reach ? this.cam.reach(0, 1) : this.cam.halfH;
    return [p[0], p[1] + k * frac];
  }

  /** THE HOLE IS NEVER UNDERNEATH THE CONTROLS. Matt, 2026-09-06: "the hole is behind the aim
   *  button or the power/aim meter... I need the hole to never be covered by the on screen
   *  controls or anything."
   *
   *  The HUD floats OVER a full-bleed canvas (that is the whole layout), so the course keeps
   *  drawing behind the aim row, the club tile and the swing button - and on the green, where the
   *  camera is nearly centred on the BALL, a cup a few feet the other side of it lands in that
   *  bottom band and is simply not visible.
   *
   *  The clear band is MEASURED from the HUD's own boxes rather than hardcoded, so it stays right
   *  when a panel changes size or a phone's safe area moves it. Returns a camera y that puts the
   *  cup inside the band; if the ball and the cup cannot both fit (they are further apart than the
   *  clear band is tall) the ball wins, because that is the one the player is about to hit. */
  _keepBallAndCupClear(want) {
    if (!this.cam || !this.el || !this.canvas) return want;
    // Along the SCREEN's up (the hole's +y, or turned on a course map): `want` is moved only that way.
    const U = this.cam.up ? this.cam.up() : [0, 1];
    const up = (p) => p[0] * U[0] + p[1] * U[1];
    const wantY = up(want);
    const back = (v) => [want[0] + U[0] * (v - wantY), want[1] + U[1] * (v - wantY)];
    const pin = this.hole.pin;
    // Only worth doing when the cup is actually in play for this shot; a pin 200 yds away is off
    // the top of a 95 yd frame whatever we do, and forcing it in would frame the wrong thing.
    const cupInPlay = distYd(this.ball, pin) <= this.cam.halfH * 1.6;
    const view = this.canvas.getBoundingClientRect();
    if (view.height < 8) return want;
    const M = 14;                                    // breathing room past the panel edge, px
    let top = 0;
    let bottom = view.height;
    for (const key of ['tl', 'tc', 'tr']) {
      const n = this.el[key];
      if (!n || n.hidden) continue;
      const r = n.getBoundingClientRect();
      if (r.height > 0) top = Math.max(top, r.bottom - view.top + M);
    }
    for (const key of ['bl', 'br']) {
      const n = this.el[key];
      if (!n || n.hidden) continue;
      const r = n.getBoundingClientRect();
      if (r.height > 0) bottom = Math.min(bottom, r.top - view.top - M);
    }
    if (bottom - top < view.height * 0.25) return want;   // nothing sane left to aim at
    // Screen y of a world y is (cam.y - Y) * ppy + height/2, so keeping a point inside
    // [top, bottom] is a range on cam.y.
    const half = view.height / 2;
    const lo = (y) => y + (top - half) / this.cam.ppy;      // lowest cam.y that keeps y above `top`
    const hi = (y) => y + (bottom - half) / this.cam.ppy;   // highest that keeps it above `bottom`
    const loBall = lo(up(this.ball)), hiBall = hi(up(this.ball));
    if (cupInPlay) {
      const loBoth = Math.max(lo(up(pin)), loBall), hiBoth = Math.min(hi(up(pin)), hiBall);
      if (loBoth <= hiBoth) return back(Math.min(hiBoth, Math.max(loBoth, wantY)));
    }
    // THE BALL ITSELF, on every shot, cup or no cup. `_aimCamera` puts it a fixed fraction of the
    // frame up from the bottom (0.5 x halfH) so the player can see up the hole - and on a phone
    // that fraction lands INSIDE the bottom HUD, so on a long hole the golfer stood behind the aim
    // button and the ball was drawn under the club tile. Matt's Pine Valley screenshots have the
    // ball off the bottom edge entirely with the aim line running out of shot. The fixed fraction
    // still decides the framing whenever it is legal; this only ever pulls it back into view.
    return back(Math.min(hiBall, Math.max(loBall, wantY)));
  }

  _frame = () => {
    if (this.destroyed || !this.ctx || !this.cam) return;
    const now = performance.now();
    let height = 0;
    let ballPos = this.ball;

    // THE LOOK AFTER A SHOT: the same move as the opening flyover, once the ball is at rest and the
    // camera has reached the golfer. Dropped if anything else is going on by then.
    if (this.lookAt && now >= this.lookAt) {
      this.lookAt = 0;
      const nearPin = this.ball && this.hole && distYd(this.ball, this.hole.pin) < NEAR_PIN_ZOOM_YD;
      if (!this.anim && !this.waterBeat && !this.dropEl && !this.coach && !this.holed && !this.dragging && !this.camHeld
        && !this.previewDx && !this.previewDy && this.swing.phase === PHASE.IDLE && !this._putting() && !this._mustPutt() && !nearPin && !this._chipFrame()) {
        this.intro = { t0: 0, hold: POST_LOOK_HOLD_MS, dur: POST_LOOK_MOVE_MS };
      }
    }

    // THE OPENING FLYOVER, before anything else can move the camera. It owns cam.x/cam.y outright
    // while it runs, so `_aimCamera` is skipped below rather than being allowed to fight it.
    if (this.intro) {
      if (!this.intro.t0) {
        this.intro.t0 = now;
        // Where it ends: THE LANDING ZONE, the aim ladder's 100 % dot (the 4th white dot) centred,
        // at the play view's width (2026-12-04, Matt: "I wanted the landing zone. The 100% power,
        // 4th white dot, should be centered when the camera movement is finished. You don't need
        // to show the green or entire hole"). v1727 flew to the green: built wrong.
        this.cam.setWidth(VIEW_W_YDS);
        const land = this._introLanding();
        this.cam.x = land[0];
        this.cam.y = land[1];
        this.cam.clamp();
        this.intro.to = [this.cam.x, this.cam.y];
        // Where it starts: the address view itself, so the first frame IS the golfer as he will play.
        this._aimCamera(true);
        this.intro.from = [this.cam.x, this.cam.y];
        // The sign goes up once the camera is on the golfer, so it can keep clear of him (`_showCourseSign`).
        if (this._signDue) { this._signDue = false; this._showCourseSign(); }
      }
      const el = now - this.intro.t0;
      const q = Math.min(1, Math.max(0, el - (this.intro.hold ?? INTRO_HOLD_MS)) / (this.intro.dur ?? INTRO_MOVE_MS));
      const e = this.intro.out ? 1 - Math.pow(1 - q, 3)                        // a follow glide (`_followAim`): ease out
        : q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2;          // ease in AND out
      this.intro.e = e;                                                         // `_followAim` re-bases on it
      this.cam.x = this.intro.from[0] + (this.intro.to[0] - this.intro.from[0]) * e;
      this.cam.y = this.intro.from[1] + (this.intro.to[1] - this.intro.from[1]) * e;
      this.cam.clamp();
      if (q >= 1) this._endIntro(true);
    }

    // THE WATER BEAT. It runs with `this.anim` already null (the shot settled when the ball went
    // in), so it sits beside the animation rather than inside it, and the ordinary
    // `_aimCamera(false)` below is what eases the camera to the drop once one has been chosen.
    if (this.waterBeat) this._stepWaterBeat(now);

    if (this.anim) {
      const el = now - this.anim.t0;
      // THE WINDUP. `t0` is when the BALL LEAVES, which is WINDUP_MS after the third tap, so `el`
      // is negative for the whole swing animation. Everything below reads `el` clamped at zero, so
      // the ball simply sits at address until the club actually reaches it.
      const winding = el < 0;
      const p = Math.min(1, Math.max(0, el) / Math.max(1, this.anim.dur));
      if (this.anim.type === 'flight') {
        const r = this.anim.res;
        const roll = r.rollMs || 0;
        if (el < this.anim.dur) {
          const cos = Math.cos(r.aimRad); const sin = Math.sin(r.aimRad);
          const fly = this.anim.fly || this.anim.dur;
          if (r.blocked && el >= fly) {
            // THE FALL: from the point of contact, at the height it was struck at, straight down
            // onto the drop point the engine chose (a couple of yards short of the trunk).
            const q = Math.min(1, (el - fly) / BLOCKED_FALL_MS);
            const c = flightPoint(r.blocked.p, r.carry, r.sideYd, r.apex);
            const cx = this.ball[0] + sin * c.along + cos * c.side; const cy = this.ball[1] + cos * c.along - sin * c.side;
            ballPos = [cx + (r.landing[0] - cx) * q, cy + (r.landing[1] - cy) * q];
            height = c.height * (1 - q) * (1 - q);
          } else {
            // The real trajectory - full carry, full apex - stopped at the contact point.
            const pp = r.blocked ? Math.min(1, Math.max(0, el) / Math.max(1, fly)) * r.blocked.p : p;
            const f = flightPoint(pp, r.carry, r.sideYd, r.apex);
            ballPos = [this.ball[0] + sin * f.along + cos * f.side, this.ball[1] + cos * f.along - sin * f.side];
            height = f.height;
          }
        } else {
          // THE GROUND PHASE. Measured off the reference at 30 fps: the ball spends 3.4 s bouncing
          // and rolling against 2.7 s in the air, decaying in stages rather than stopping. Ours
          // used to jump straight to the rest position the instant it touched down, which is
          // exactly what Matt reported.
          const q = roll > 0 ? Math.min(1, (el - this.anim.dur) / roll) : 1;
          // THE RUN-OUT ENDS WHERE THE BALL ACTUALLY ENDED, WHICH FOR A WATER SHOT IS THE LAKE.
          // `r.rest` on a water shot is the DROP, and rolling the ball to it across dry land is
          // precisely the slide Matt reported. `r.water.splash` is the real end of the roll - see
          // shot.js's penalty-drop block, which computes it and, until 2026-09-12, threw it away.
          // ...and for a ball OUT OF BOUNDS it is where it ran out (2026-09-24); it is brought back after.
          const end = r.water ? r.water.splash : (r.oob ? r.oob.at : r.rest);
          const dx = end[0] - r.landing[0];
          const dy = end[1] - r.landing[1];
          const len = Math.hypot(dx, dy);
          const g = groundPoint(q, len, r.apex, r.landedOn, !!r.onPath);
          const u = len > 0 ? g.along / len : 0;
          ballPos = [r.landing[0] + dx * u, r.landing[1] + dy * u];
          // ALONG THE REAL PATH (2026-12-04): the run-out curves on slopes; drawing it straight put the
          // ball up to 2.6 yd from where the game had it, so what was SEEN crossing the hole was not what
          // counted. `runPath` is the walk the game decided on; the same timing, measured along it.
          const rp = r.runPath;
          if (rp && rp.length > 1 && Math.hypot(rp[rp.length - 1][0] - end[0], rp[rp.length - 1][1] - end[1]) < 0.6) {
            if (!this.anim.rpLen) { let L = 0; this.anim.rpLen = [0]; for (let i = 1; i < rp.length; i++) { L += Math.hypot(rp[i][0] - rp[i - 1][0], rp[i][1] - rp[i - 1][1]); this.anim.rpLen.push(L); } }
            const cum = this.anim.rpLen; const want = Math.max(0, Math.min(1, u)) * cum[cum.length - 1];
            let i = 1; while (i < cum.length - 1 && cum[i] < want) i++;
            const seg = cum[i] - cum[i - 1]; const f = seg > 0 ? (want - cum[i - 1]) / seg : 1;
            ballPos = [rp[i - 1][0] + (rp[i][0] - rp[i - 1][0]) * f, rp[i - 1][1] + (rp[i][1] - rp[i - 1][1]) * f];
          }
          height = g.height;
        }
        // THE CAMERA LOCKS ON IN FLIGHT AND THEN TRAILS THE BALL THROUGH THE RUN-OUT.
        //
        // It used to stop DEAD at touchdown. That was the fix for "the ball rolls a tiny bit...
        // it stops unnaturally short" - with the camera glued to the ball, a run-out moves the
        // BALL zero pixels - and the diagnosis was right but the remedy overshot. Measured across
        // the four whole-hole clips (2026-09-04): the reference's camera keeps moving after the
        // ball lands and DECELERATES WITH IT, the changed-pixel count per frame decaying 75k ->
        // 36k -> 18k -> 0 over the last 1.7 s of a drive. It does not stop and it does not stay
        // glued either.
        //
        // A trailing lerp is both at once: the ball pulls ahead in the frame, so the run-out is
        // plainly visible, and the camera closes the gap as the ball slows, so it finishes
        // centred and never leaves the ball behind. The ball also runs a good deal further than
        // it used to (clubs.js's roll went 0.08 -> 0.145 from the same footage), which is the
        // other half of what Matt was reporting.
        const [camX, camY] = this._ahead(ballPos, 0.2);
        if (winding) {
          /* the camera holds on the ball through the swing animation */
        } else if (el < this.anim.dur) {
          this.cam.x = camX;
          this.cam.y = camY;
          this.cam.clamp();
        } else {
          this.cam.x += (camX - this.cam.x) * 0.055;
          this.cam.y += (camY - this.cam.y) * 0.055;
          // A BALL RUNNING UP TO THE HOLE IS SEEN AT THE GREEN'S ZOOM (2026-12-04, the screen test-play
          // agent): at the 95 yd view the hole is drawn ~1 yd wide and the ball 1.4, so a chip stopping
          // 2 ft away looked IN until the camera came down after it stopped. Within NEAR_PIN_ZOOM_YD of
          // the pin, on ANY ground (a bunker or rough shot too, 2026-12-04, Matt: "wow, MUST fix"), the
          // zoom comes down while it rolls, and stays down at rest (`_aimCamera`).
          if (Math.hypot(ballPos[0] - this.hole.pin[0], ballPos[1] - this.hole.pin[1]) < NEAR_PIN_ZOOM_YD) {
            this.cam.setWidth(this.cam.widthYds + (VIEW_W_GREEN_YDS - this.cam.widthYds) * 0.12);
          }
          this.cam.clamp();
        }
        if (el >= this.anim.dur + roll) { this.ball = [...ballPos]; this._settleShot(); this._aimCamera(false); }
      } else {
        // The camera does NOT move during a putt. Confirmed frame by frame in the reference, and
        // it is right: a static frame is what lets the player read the break they just played.
        // ...EXCEPT ON A LONG ONE (PUTT_FOLLOW_FT), where the ball would leave the frame: then the
        // camera trails it the way it trails a full shot's run-out.
        const path = this.anim.res.path;
        ballPos = winding ? this.ball : path[Math.min(path.length - 1, Math.floor(p * (path.length - 1)))];
        if (this.anim.follow && !winding) {
          const [fx, fy] = this._ahead(ballPos, 0.12);
          this.cam.x += (fx - this.cam.x) * 0.12;
          this.cam.y += (fy - this.cam.y) * 0.12;
          this.cam.clamp();
        }
      }
      if (this.anim && this.anim.type === 'putt' && p >= 1) { this.ball = [...ballPos]; this._settleShot(); this._aimCamera(false); }
    } else {
      // THE SWING CAN RUN OUT OF WINDOW. If the needle comes all the way down and off the bottom
      // of the accuracy bar with no third tap, the shot goes anyway, at the worst accuracy the
      // bar can express - the alternative is a swing that hangs there for ever waiting for a tap
      // the player has already failed to make.
      // THE LESSON HAS TO HEAR THIS ONE TOO. The swing fires itself when the needle runs off the
      // bottom of the bar with no third tap; without telling the coach, the "tap a third time" step
      // would wait for ever on a tap the player has already failed to make.
      if (this.swing.read(now).expired) {
        this.swing.tap(now); this._fire(); this._coach('fire'); this._paintHud();
      }
      if (!this.intro) this._aimCamera(false);
    }

    // THE FREE LOOK HOLDS WHERE YOU LEAVE IT. It used to ease back the instant the finger lifted,
    // which gave about half a second to look at a green 200 yds away - Matt: "it still does not
    // let me move around the map of the hole. It doesn't let me see where the driver will land."
    // The reference player scrolls up to the green and studies it for twelve seconds.
    //
    // It returns to the ball on a TAP (a press that did not drag), or when a swing begins.
    if (!this.dragging && this.returning) {
      this.previewDx *= 0.78; this.previewDy *= 0.78;
      if (Math.abs(this.previewDx) < 0.08) this.previewDx = 0;
      if (Math.abs(this.previewDy) < 0.08) this.previewDy = 0;
      if (this.previewDx === 0 && this.previewDy === 0) this.returning = false;
    }
    if (this.waterBeat) height = this.waterBeat.height || 0;
    const drawCam = { ...this.cam, x: this.cam.x + this.previewDx, y: this.cam.y + this.previewDy };

    const putting = this._putting();
    // The golfer stands at the ball whenever the ball is at rest, and plays its swing poses
    // through the stroke. It is hidden while the ball is in the air or rolling.
    // The windup (WINDUP_MS before `anim.t0`) is where the swing pose earns its keep: it is the
    // 0.85 s the reference spends between the third tap and the ball leaving, so the golfer plays
    // through it on BOTH a full shot and a putt rather than the ball simply teleporting.
    // THE GOLFER'S ANIMATION, MEASURED FRAME BY FRAME (2026-09-04, clip 3 at 60 fps, tracking
    // both the cap's centroid and the changed-pixel count over a 130x190 crop around him):
    //
    //   frames 770-814   IDENTICAL. 4-6 px of noise a frame, cap centroid to two decimals the
    //                    same in all 45. The golfer is a STATIC SPRITE through the entire swing
    //                    meter and for 265 ms after the third tap.
    //   frames 815-820   the swing: four big-change frames (924, 747, 1192, 953 px) with
    //                    near-static frames between them, so it is four sprites over ~100 ms.
    //   frames 821-846   STATIC AGAIN, at a new pose, held for ~440 ms.
    //   frame  847       the camera starts panning; the ball is away at 850.
    //
    // Two things ours got wrong and both are fixed here. It played the backswing pose during the
    // METER (the reference golfer does not move at all until 265 ms after the third tap), and it
    // then held the through-swing for the whole windup with no still period and no backswing at
    // all - so there was no swing to watch, just a pose change.
    const tRel = this.anim ? now - this.anim.t0 : null;   // negative through the windup
    let swingPose = 0;
    if (tRel !== null) {
      const intoWindup = WINDUP_MS + tRel;                // 0 at the third tap, WINDUP_MS at impact
      if (intoWindup < POSE_STILL_MS) swingPose = 0;
      else if (intoWindup < POSE_STILL_MS + POSE_BACK_MS) swingPose = 1;
      else if (intoWindup < POSE_STILL_MS + POSE_BACK_MS + POSE_THRU_MS) swingPose = 2;
      else swingPose = 3;                                 // the finish, held
    }

    this._fadeTcOverBall(ballPos, height, drawCam);

    drawFrame(this.ctx, this.map, this.hole, drawCam, {
      dpr: this.dpr,
      ball: ballPos,
      height,
      holed: this.holed,
      // The ball is out of sight from the moment it goes under until the camera has reached the
      // drop, which is the whole of what Matt asked for. The rings are drawn at the splash point
      // and stop the instant the prompt goes up.
      hideBall: !!(this.waterBeat && this.waterBeat.hidden),
      ballRim: admFix(),
      splash: (this.waterBeat && this.waterBeat.phase === 'splash')
        ? { at: this.waterBeat.w.splash, p: this.waterBeat.ripple || 0, sink: this.waterBeat.sink || 0 }
        : null,
      // THE GOLFER STANDS WHERE THE BALL WAS, NOT WHERE THE BALL IS. Matt: "when i swing, then
      // the cartoon golfer animation swing thing happens, the little guy runs forward. it's very
      // strange. He shouldn't move location on the screen." He was drawn at `st.ball`, which is
      // the LIVE ball - so for the 260 ms after impact he was re-drawn at the flying ball's
      // position every frame and slid down the fairway with it. `this.ball` is not touched until
      // _settleShot, so it IS the address position for the whole animation.
      //
      // He is not hidden any more either. The reference keeps drawing him as the camera pans away
      // (measured: at frame 847+ the cap tracks steadily off screen at ~1.9 px a frame while the
      // camera follows the ball), which is what a golfer watching his own shot looks like. Ours
      // used to blink out 260 ms after impact.
      // ...BUT NOT WHILE A PUTT IS BEING LINED UP. On the green the camera is tight (34 yds) and the
      // sprite is drawn AT the ball, so it covers the ball, the aim line and most of the way to the
      // cup - the three things a putt is entirely about. He comes back the instant the stroke
      // starts, which is when there is something to watch him do.
      // ...and NOT during the water beat: `this.ball` is the splash point for most of it, so the
      // golfer would be drawn standing in the lake, and after the drop he must not appear until
      // the ball he is standing over does.
      // HE STAYS WHILE A PUTT IS LINED UP TOO (2026-12-04, Matt: "i do not like how the golfer disappears
      // when putting"): he stands BESIDE the ball now (render.js drawGolfer, half his height and more off
      // the line), not on it, so the ball, the line and the cup stay in view.
      golfer: !this.holed && !this.waterBeat,
      golferAt: this.ball,
      ballRest: !this.anim && !this.waterBeat,
      trace: this.anim ? null : this.trace,
      swingPose,
      golferPutt: putting,                                 // a short stroke, not a full swing (2026-12-04)
      aimRad: this.aimRad,
      hideAim: !!this.anim || this.holed || !!this.waterBeat,
      aimDots: putting ? null : aimDots(this._activeClub(), this._lie()),
      // MEASURED FROM THE REFERENCE: on the green the dots run WELL PAST the cup - at 67.0 s of
      // hole 1, a 17 ft putt shows dots continuing off the green and into the trees. They are a
      // POWER LADDER, exactly like a full shot's, not a line that stops at the hole. Ours stopped
      // at the pin, which left nothing to gauge power against.
      puttLine: putting ? puttRangeFt(this._activeClub()) / FT_PER_YD : 0,
      // The wood goes translucent while the ball is on the green or its collar (render.js).
      seeThroughTrees: this._mustPutt(),
    });
    this._drawWind(now, putting);
    this._drawMeter(now);
    this._paintSwingLabel(now);
    this.raf = requestAnimationFrame(this._frame);
  };

  /** THE WIND YOU CAN SEE (2026-12-09, Matt: "build it" on docs/mockups/golf/wind-v3.html): streaks and
   *  leaves over the course, more with every mph, blowing the way the HUD arrow points. On the canvas, so
   *  under every HUD box and button; none on a putt (the putt has no wind and no wind panel) or at 0 mph. */
  _drawWind(now, putting) {
    const last = this._windT || now; this._windT = now;
    if (!this.windFx) this.windFx = makeWindFx();
    const w = this.hole ? windFor(this.hole) : null;
    const mph = w && !putting ? Math.round(w.speed * WIND_MPH_PER_UNIT) : 0;
    const dpr = this.dpr || 1; const cv = this.ctx.canvas;
    let reduced = false;
    try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { /* ignore */ }
    this.ctx.save();
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.windFx.draw(this.ctx, cv.width / dpr, cv.height / dpr, mph,
      w ? w.bearing + (this.cam ? this.cam.phi || 0 : 0) : 0, (now - last) / 1000, reduced);
    this.ctx.restore();
  }

  /**
   * THE SWING METER: one arc, one needle, and the accuracy bar nested in the arc's own mouth.
   *
   * Rebuilt 2026-09-04 from a frame-by-frame measurement of the reference (see swing.js's header
   * for the trace). The old build drew two meters that never moved together. This draws ONE
   * SCALE: `pos`, in power units, running from -BAR_HALF (off the bottom of the accuracy bar)
   * through 0 (dead centre, a perfect strike) up to SWING_MAX (the top of the over-swing block).
   * The needle is a single white radial line at `ang(pos)` - which lands inside the bar when it
   * is near zero and on the band when it is not, with no special case and no discontinuity,
   * because the bar IS the arc's first 12 %, unrolled and magnified.
   *
   * Every proportion below is measured off the reference:
   *   band thickness / outer radius   0.345   (measured 51/148; ours 19/54 = 0.35)
   *   zero at 87 deg, 100 % at 295 deg, over-swing block 311-338 deg
   *   TICK LINES ACROSS THE BAND at 139.0 / 191.6 / 243.0 deg = 25 / 50 / 75 %
   *   the green stripe at 292-296 deg IS the 100 % line
   *   accuracy bar 54 % green, 11 % orange each side, 10 % red each side
   *   outline: BLACK outside WHITE, on both edges - that black key is most of why the original
   *            stays crisp over grass, and ours had no black at all
   *
   * ONE THING THE PREVIOUS BUILD GOT BACKWARDS: the over-swing block does NOT jut outside the
   * arc. Measured radially at 324 deg, its colour runs from r90 to r142 - exactly the plain
   * band's radii - and the outer white outline sits at 143-148 in both places. Ours drew it as a
   * fan sticking a third of a radius past the edge.
   */
  /** THE SWING BUTTON SAYS WHICH TAP IS NEXT (2026-09-08).
   *
   *  Matt: *"The first click on the green while putting does not appear to work. I click swing and
   *  nothing happens. I have to click it a second time to start the swing."*
   *
   *  The tap DID work. `PUTTER_DEAD_MS` holds the putter's needle at zero for 250 ms after tap 1
   *  (clubs.js - it exists to move a tap-in's second tap out of iOS's double-tap window, and it is
   *  load-bearing), and for those 250 ms the meter is byte-identical to its idle state. So the one
   *  club with a dead zone is the one club that gives no sign it heard you, and a second tap inside
   *  the window is correctly ignored - which reads as "the first click did nothing".
   *
   *  Two cues, and neither touches the dial, the tempo or the dead zone itself: this label, which
   *  changes on the frame the tap lands, and the charge ring in `_drawMeter` below, which shows the
   *  hold running down. `data-armed` on the button is the third, for the CSS.
   *
   *  It is written from the render loop rather than from `_tap` because the phase also changes
   *  without a tap (the backswing tops out; the needle runs off the bar and fires), and it writes
   *  only when the text actually changes - a DOM write every frame is not free. */
  /** 1 at the instant of tap 1, easing to 0 as a club's dead zone runs out; 0 when there is none
   *  (every club but the putter). Pure - it reads the swing's own clock, it does not keep one. */
  _chargeK(now, read) {
    const dead = (this.swing.tempo && this.swing.tempo.deadMs) || 0;
    if (!dead || !read || read.phase !== PHASE.BACK || read.pos > 0) return 0;
    const el = now - this.swing.t0;
    return Math.max(0, Math.min(1, 1 - el / dead));
  }

  _paintSwingLabel(now) {
    const rd = this.swing.read(now); const ph = rd.phase;
    // "skip" WHILE THE BALL MOVES (2026-12-03, Matt: yes to the review's "show skip while the ball
    // moves"): a tap there already skipped the flight; now the button says so.
    // PAST THE TOP the next tap is the ACCURACY tap, so the button says so (2026-12-04, the screen
    // test-play agent: it still read "Set power" while the needle came down from the top).
    const key = this.holed ? 'swing'
      : this.anim ? 'skip'
        : ph === PHASE.BACK && !rd.topped ? 'swing_power'
          : ph === PHASE.BACK ? 'swing_aim'
          : ph === PHASE.DOWN ? 'swing_aim' : 'swing';
    if (this._swingLabelKey !== key) {
      this._swingLabelKey = key;
      this.el.swing.querySelector('span').textContent = t(key);
    }
    const off = !!this.holed;
    if (this.el.swing.disabled !== off) this.el.swing.disabled = off;
    const armed = ph === PHASE.BACK || ph === PHASE.DOWN ? '1' : '0';
    if (this._swingArmed !== armed) {
      this._swingArmed = armed;
      this.el.swing.setAttribute('data-armed', armed);
    }
  }

  /** `opts` lets the tutorial paint a STILL dial into its own canvas without a second painter:
   *  `{ ctx, putting, club, lie, read, marks, still }`. One painter is the point - the popup that
   *  teaches the meter and the meter itself cannot drift apart if they are the same function, and
   *  the putting dial's whole lesson (its 25/50/75 marks sit further round, because distance is
   *  power^PUTT_GAMMA) is a property of this code rather than a picture somebody drew. */
  _drawMeter(now, opts = {}) {
    const c = opts.ctx || this.mctx;
    c.clearRect(0, 0, METER_W, METER_H);
    c.lineCap = 'butt';

    const putting = opts.putting != null ? opts.putting : this._putting();
    // Resolved HERE rather than where the carets are drawn, because the tick labels are painted
    // long before that and have to know to stand out of the way.
    const marks = opts.marks || (this.coach && this.coach.dialMarks && this.coach.dialMarks());
    const hasMarks = !!(marks && marks.length);
    // THE METER, REDRAWN (2026-12-03, Matt's mockups docs/mockups/golf/meter-v3.html, "no flares"):
    // a thicker SOLID ring, a striped over-swing block, the accuracy bar as the ring's own first
    // stretch (same radii, so it reads as one dial), big labels, a thick needle and a gold notch
    // where the power was planted. The scale (`ang`), the bands and every number are unchanged.
    const cx = 90; const cy = 85;
    const OUT_R = 61; const BAND = 23;
    const IN_R = OUT_R - BAND;
    // THE SCALE IS swing.js's, NOT THIS FILE'S. It converts the needle's measured speed in degrees
    // per frame into power units, so a copy here that drifted would put the meter and the model on
    // two different scales while both looked perfectly reasonable. See swing.js's header for the
    // tick measurement that corrected it from 90/221 to 87/208 on 2026-09-05.
    const A0 = ARC_A0_DEG * DEG;           // pos 0: STRAIGHT DOWN, the bar's centre - see swing.js
    const DEG_PER_UNIT = ARC_DEG_PER_UNIT * DEG;   // 90 deg -> 298 deg is 100 % power
    const ang = (v) => A0 + v * DEG_PER_UNIT;
    const polar = (r, a) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    // A RING SEGMENT from power `from` to `to`, between two radii. Everything on the dial is one.
    const seg = (r0, r1, from, to) => {
      c.beginPath(); c.arc(cx, cy, r1, ang(from), ang(to)); c.arc(cx, cy, r0, ang(to), ang(from), true); c.closePath();
    };
    const arc = (from, to, fill, r0 = IN_R, r1 = OUT_R) => { seg(r0, r1, from, to); c.fillStyle = fill; c.fill(); };
    // Diagonal stripes clipped to the path just built (plain strokes: a canvas PATTERN stroked as
    // opaque white on Matt's iPhone, 2026-11-15, CLAUDE-HISTORY "THE HATCH WAS PAINTED OVER A PIE").
    const stripes = (col) => {
      c.save(); c.clip(); c.strokeStyle = col; c.lineWidth = 3; c.beginPath();
      for (let k = -METER_H; k < METER_W + METER_H; k += 7) { c.moveTo(k, METER_H); c.lineTo(k + METER_H, 0); }
      c.stroke(); c.restore();
    };

    // --- the band: a black key, a white rim, then a solid dark ring -----------------------------
    // The visible band starts where the ACCURACY BAR ends, not at zero: the bar is the arc's first 12 %.
    arc(BAR_HALF, SWING_MAX, '#0b0f07', IN_R - 4, OUT_R + 4);
    arc(BAR_HALF, SWING_MAX, '#ffffff', IN_R - 2, OUT_R + 2);
    arc(BAR_HALF, SWING_MAX, '#2e3742');
    // The faint hatch, clipped to the band itself (a ring segment, never a bare arc: its clip would
    // be a pie and lighten a wedge of course).
    c.beginPath();
    c.arc(cx, cy, OUT_R, ang(BAR_HALF), ang(SWING_MAX));
    c.arc(cx, cy, IN_R, ang(SWING_MAX), ang(BAR_HALF), true);
    c.closePath();
    stripes('rgba(255,255,255,0.06)');

    // THE OVER-SWING BLOCK STARTS AT 107.6 %, NOT AT 100 %. Measured at 311-338 deg, which on the
    // corrected 87 + 2.08 deg/% scale is 107.6 % to 120.6 %. Between the 100 % line and here is
    // PLAIN BAND: a buffer between the target and the danger. Striped, so it reads as "stop".
    arc(BLOCK_FROM, SWING_MAX, '#f07c03');
    arc(BLOCK_FROM + 0.03, SWING_MAX, '#e8140c');
    seg(IN_R, OUT_R, BLOCK_FROM, SWING_MAX); stripes('rgba(255,255,255,0.22)');

    // THE GREEN STRIPE IS THE 100 % LINE. Measured at 292-296 deg = 98.5-100.4 % on the corrected
    // scale. Matt: "The 100 has the green line."
    arc(0.985, 1.004, '#22e83a');

    // --- THE TICK LINES, ACROSS THE BAND -------------------------------------------------------
    // Matt: "We need line indicators of where the 25% 50% 75% and 100% powers are."
    //
    // ON THE PUTTER THEY SIT WHERE THE BALL GOES A QUARTER, A HALF AND THREE QUARTERS OF THE RANGE,
    // not at a quarter, a half and three quarters of the POWER (2026-09-06; `PUTT_GAMMA`: a putt's
    // distance is `range * power ** 1.6`, so even power put "50" at a third of the way). The LADDER
    // is evenly spaced on the ground (see `render.js`) and the TICKS move to the powers that make it.
    const tickPow = putting ? (f) => Math.pow(f, 1 / PUTT_GAMMA) : (f) => f;
    for (const v of [0.25, 0.5, 0.75]) {
      const a = ang(tickPow(v));
      c.lineWidth = 2.5; c.strokeStyle = 'rgba(255,255,255,0.75)';
      const [x0, y0] = polar(IN_R, a); const [x1, y1] = polar(OUT_R, a);
      c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    }

    // --- the tick labels, outside the arc: big, white, dark outline -----------------------------
    c.font = '800 17px system-ui, -apple-system, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const v of [0.25, 0.5, 0.75, 1.0]) {
      // A LABEL ONLY MOVES IF A CARET IS ACTUALLY UNDER IT (the lesson's carets; in practice only
      // the 100 % mark collides).
      const ta = ang(tickPow(v));
      const near = hasMarks && marks.some((m) => m.power != null
        && Math.abs(((ang(m.power) - ta + Math.PI) % (2 * Math.PI)) - Math.PI) < CARET_NEAR);
      const [lx, ly] = polar(OUT_R + (near ? CARET_GAP + CARET_LEN + 8 : 16), ta);
      c.lineWidth = 4; c.strokeStyle = '#0b0f07'; c.lineJoin = 'round';
      c.strokeText(String(v * 100), lx, ly);
      c.fillStyle = '#ffffff';
      c.fillText(String(v * 100), lx, ly);
    }

    // --- the accuracy bar: the ring's own first stretch, either side of straight down ------------
    // `barPosOf` turns a needle position into 0..1 across the bar (0 = the BAR_HALF end); `bot(u)`
    // is that spot on the bar's OUTER edge (the lesson's bar caret hangs from it).
    const vOf = (u) => BAR_HALF * (1 - 2 * u);
    const bot = (u) => polar(OUT_R, ang(vOf(u)));
    const bClub = opts.club || this._activeClub();
    // THE BAND SHRINKS AS THE NEEDLE CLIMBS PAST 100 % (2026-09-10), which is why the power is read
    // BEFORE the bands are computed rather than after: during the backswing `read.power` is the live
    // marker; through the downswing it is the locked value `mishit` scores the strike with.
    const preRead = opts.read || this.swing.read(now);
    // FULL SHOTS PAINT THE COURSE-MAP BANDS (`fullBandsFor`, 2026-12-04), the SAME call `mishit`
    // scores with; the putter keeps the classic bands its stroke is scored with.
    const bLie = lieOf(opts.lie || this._lie()).zone; const bPow = preRead && preRead.power ? preRead.power : 0;
    const b = putting
      ? bandsFor(bLie, swingZone(bClub), GREEN_FLOOR[clubTier(bClub)] || 0, overZone(bPow))
      : fullBandsFor(bLie, swingZone(bClub), GREEN_FLOOR[clubTier(bClub)] || 0, bPow, maxedZone(bClub));
    arc(-BAR_HALF, BAR_HALF, '#0b0f07', IN_R - 4, OUT_R + 4);
    arc(-BAR_HALF, BAR_HALF, '#ffffff', IN_R - 2, OUT_R + 2);
    arc(-BAR_HALF, BAR_HALF, '#e8140c');
    seg(IN_R, OUT_R, -BAR_HALF, BAR_HALF); stripes('rgba(255,255,255,0.18)');
    arc(-b.orange * BAR_HALF, b.orange * BAR_HALF, '#f07c03');
    arc(-b.green * BAR_HALF, b.green * BAR_HALF, '#3fd14a');
    arc(-(b.light || b.green * 0.45) * BAR_HALF, (b.light || b.green * 0.45) * BAR_HALF, '#7ff07f');
    {
      const [x0, y0] = polar(IN_R, A0); const [x1, y1] = polar(OUT_R, A0);
      c.strokeStyle = '#ffffff'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    }

    // --- the planted power marker, and the needle ----------------------------------------------
    // Both radial lines at `ang(v)` on the one scale, so the needle lands inside the bar when
    // |pos| <= BAR_HALF and on the band otherwise from the same expression.
    const read = preRead;
    const needleAt = (v, wOuter, wInner, colour) => {
      const [x0, y0] = polar(IN_R - 3, ang(v)); const [x1, y1] = polar(OUT_R + 3, ang(v));   // just past the band (Matt: "shorten the white needle")
      c.lineCap = 'round';
      c.lineWidth = wOuter; c.strokeStyle = '#0b0f07';
      c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
      c.lineWidth = wInner; c.strokeStyle = colour;
      c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
      c.lineCap = 'butt';
    };
    // THE PLANTED MARKER IS THE WHOLE POINT OF TAP 2: it stays on the arc, showing the power you
    // committed to, for the entire downswing. A GOLD NOTCH across the band, so it is never taken for
    // the needle coming down past it.
    if (read.power != null) {
      const a = ang(read.power);
      const [x0, y0] = polar(IN_R - 3, a); const [x1, y1] = polar(OUT_R + 3, a);
      c.strokeStyle = '#0b0f07'; c.lineWidth = 8; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
      c.strokeStyle = '#ffce3a'; c.lineWidth = 4; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    }
    // THE CHARGE. `PUTTER_DEAD_MS` holds the putter's needle at zero for 250 ms after tap 1, and for
    // that quarter second the meter gave no sign it had heard the tap (Matt: "the putting double tap
    // bug is back"). So the needle CHARGES: gold and fatter, easing back to white as the hold runs out.
    // It touches nothing else - not the dial, the tempo, the dead zone or a power number.
    // Never on the tutorial's STILL dial: that one is handed a fabricated `read` and has no clock.
    const charge = opts.read ? 0 : this._chargeK(now, read);
    if (charge > 0) {
      needleAt(read.pos, 9 + 4 * charge, 5 + 3 * charge, '#ffce3a');
    } else {
      needleAt(read.pos, 9, 5, '#ffffff');
    }

    // ============================================================================================
    // THE LESSON POINTS AT THE DIAL (2026-09-09). Matt: "Use arrows. point to where they should aim
    // to hit on the power meter."
    //
    // TWO GOLD CARETS, AND THEY ARE ON SCREEN BEFORE THE FIRST TAP - never revealed mid-swing.
    // That is the whole constraint here: the backswing is 1585 ms per power unit, so anything that
    // APPEARS while the needle is moving cannot be found, read and acted on in time (the three
    // cards this replaced failed exactly that way). A mark that was already there is read at a
    // glance, which is what an arrow is for and a sentence is not.
    //
    //   * on the BAND, at 100 % power - where to stop it on the way up;
    //   * in the BAR, at dead centre - where to stop it on the way down.
    //
    // Drawn for the whole lesson and for no other player, gold (#ffce3a, the repo's standing
    // "this one" accent) on a black key so it reads over the band, the block and the bar alike.
    // MARKS. Gold carets pointing at a power on the band and/or a spot in the accuracy bar. The
    // lesson uses them two ways: on the LIVE dial while it is teaching the swing, and inside its own
    // popups, which paint a still dial through this same function.
    if (hasMarks) {
      // A CARET STANDS OFF THE METER AND POINTS AT IT. Matt, with a screenshot of the bad-swing
      // card: "The small arrows on the power meter are ON the meter rather than outside the meter
      // pointing at a spot on the meter." They were: the anchor was `OUT_R + 6` (r 60) but the
      // triangle was drawn 9 to 19 px back along the pointing direction, so it occupied r 41-51 -
      // inside a band that runs 35 to 54. It was a mark ON the thing it was labelling.
      //
      // Built from the two ends now rather than from an anchor plus a local shape, because that is
      // what got it wrong: `apex` is the point being named and `base` is CARET_LEN further away
      // from it, so the caret cannot end up on the wrong side of its own target however the
      // rotation is read.
      const tri = (ax, ay, bx, by) => {
        const dx = bx - ax, dy = by - ay;
        const len = Math.hypot(dx, dy) || 1;
        const px = -dy / len * CARET_HALF, py = dx / len * CARET_HALF;
        c.beginPath();
        c.moveTo(ax, ay); c.lineTo(bx + px, by + py); c.lineTo(bx - px, by - py); c.closePath();
        c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.75)'; c.lineJoin = 'round'; c.stroke();
      };
      const caret = (v, inBar, colour) => {
        let ax, ay, bx, by;
        if (inBar) {
          // The bar sits in the ring's mouth, so "off it" is BELOW it: the apex touches the bar's
          // outer edge and the caret hangs under it. `bot()` is that edge (`top()` is the inner
          // one, which is where the old code put the apex - inside the bar).
          const [ex, ey] = bot(barPosOf(v));
          ax = ex; ay = ey + CARET_GAP; bx = ex; by = ay + CARET_LEN;
        } else {
          [ax, ay] = polar(OUT_R + CARET_GAP, ang(v));
          [bx, by] = polar(OUT_R + CARET_GAP + CARET_LEN, ang(v));
        }
        tri(ax, ay, bx, by);
        c.fillStyle = colour || '#ffce3a'; c.fill();
      };
      for (const m of marks) {
        if (m.power != null) caret(m.power, false, m.colour);
        if (m.bar != null) caret(m.bar, true, m.colour);
      }
    }

    // --- the hub readout: how far the PREVIOUS shot travelled ----------------------------------
    if (!opts.still && this.lastShotYd != null) {
      // BIG, BRIGHT AND WHOLE (2026-12-04, the screen test-play agent): it was 9 px and 12 px, the label a
      // dim grey, and "6.0 ft" beside the ladder's "14 ft". Now 15 / 17 px near white, whole numbers.
      c.font = '700 15px system-ui, sans-serif';
      c.fillStyle = '#eef4e6';
      c.fillText(t('last_lbl'), cx, cy - 9);
      c.font = '800 17px system-ui, sans-serif';
      c.fillStyle = '#ffffff';
      const ftv = this.lastShotYd * FT_PER_YD;
      const txt = this.lastShotPutt ? `${Math.max(1, Math.round(ftv))} ${t('ft')}` : `${Math.max(1, Math.round(this.lastShotYd))} ${t('yds')}`;
      c.fillText(txt, cx, cy + 10);
    }
  }

  // ---------------------------------------------------------------- online challenges ----
  // (2026-11-10, Matt: "Make golf multiplayer. Allow me to challenge someone to a course and certain
  // number of holes. Turn based multiplayer".) golf/js/mp.js is the data, golf/js/mp-ui.js the
  // screens around a hole; the hole itself is played by the SAME code as a solo round. What differs:
  //   - `this.mp` is set while a challenge is on screen, and `_saveRound` hands every at-rest state
  //     to `_mpLogRest` instead of the solo save (which a challenge never touches);
  //   - each shot that comes to rest is appended to the match's log (`_mpRecord` -> `_mpFlush`,
  //     queued in golf/js/mp.js's outbox until the server has it), so closing the app resumes the
  //     hole where the ball lies with its strokes, and a shot in the air is replayed (`saveShot`);
  //   - a finished hole is written as the hole's score (`d: 1`), its hole best is recorded as any
  //     hole is, and the turn passes: one hole per turn.

  async _loadMP() { if (!this.MP) this.MP = await import('./mp.js'); return this.MP; }
  async _loadMPUI() { if (!this.MPUI) this.MPUI = await import('./mp-ui.js'); return this.MPUI; }
  _myName() { try { return myName() || ''; } catch { return ''; } }

  _toast(msg, ms = 2600) {
    if (!this.rootEl || !msg) return;
    const el = document.createElement('div');
    el.className = 'gf-toast';
    el.setAttribute('role', 'status');
    el.textContent = msg;
    this.rootEl.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.remove(); }, ms);
  }

  /** Show one setup tab (no re-render). */
  _showTab(k, quiet = false) {
    const setup = this.rootEl && this.rootEl.querySelector('.gf-setup');
    if (!setup) return;
    const on = k === 'online';
    setup.classList.toggle('is-online', on);
    for (const kid of setup.children) {
      if (kid.classList.contains('gf-tabs') || kid.classList.contains('gf-result') || kid.classList.contains('ghc')) continue;
      kid.classList.toggle('gf-offtab', kid.classList.contains('gf-online') ? !on : on);
    }
    for (const b of setup.querySelectorAll('[data-gtab]')) {
      b.setAttribute('aria-pressed', String(b.dataset.gtab === k));
      b.classList.toggle('is-on', b.dataset.gtab === k);
    }
    if (on) { if (this.MPUI) this.MPUI.fitOnline(this); return; }
    if (!quiet && this.stripEl) {
      this._sizeStripRows();
      this._paintHoleStrip(this.stripEl);
    }
  }

  /** Fill the Online tab, then pick the tab: Online when a match is going, else Solo, unless the
   *  player tapped one. */
  async _countOnline(box) {
    try {
      const [MP, UI] = await Promise.all([this._loadMP(), this._loadMPUI()]);
      if (this.destroyed || !box.isConnected) return;
      const res = await UI.fillOnline(this, MP, box);
      if (!res || this.destroyed || !box.isConnected) return;
      ACTIVE_HINT = res.active;
      const n = this.rootEl.querySelector('.gf-tab-n');
      if (n) { n.hidden = !res.mine; n.textContent = res.mine ? String(res.mine) : ''; }
      if (!this._tab) this._showTab(res.active ? 'online' : 'solo');
      else if (this._tab === 'online') UI.fitOnline(this);
    } catch (err) { console.warn('[golf] the Online tab could not load', err); }
  }

  /** THE WHOLE COURSE, NOT PLAYED, JUST LOOKED AT (2026-12-03, Matt: "an option to just view the full
   *  course. not play, just move around the map and see what's going on ... you can't zoom in any
   *  farther than the normal game play view, but you can zoom out to see multiple holes at once").
   *  A course on one map only (Bay Club). Opens on the whole course; drag to move, pinch (or the mouse
   *  wheel) to zoom, between the play view's 95 yd across and the whole course. Each hole's number
   *  sits on its tee and a flag on its green. The hub's button and the back swipe return to setup. */
  _renderCourseMap(opts = {}) {
    const c = this.course;
    const fromPlay = !!opts.fromPlay;
    if (!courseReady(c)) { this._waitForCourse(() => this._renderCourseMap(opts)); return; }
    let el;
    if (fromPlay) {
      // FROM THE PAUSE MENU, MID-ROUND (2026-12-03, Matt: "yes" to opening the map from pause, centred
      // on the ball): laid OVER the hole, which stays exactly as it was; closing it returns to the shot.
      el = document.createElement('div');
      el.className = 'gf-mapview gf-mapview--over';
      this.rootEl.appendChild(el);
    } else {
      this._dropStripObs();
      this._stopLoop();
      this.hole = null;
      this.rootEl.innerHTML = '';
      el = document.createElement('div');
      el.className = 'gf-mapview';
      this.rootEl.appendChild(el);
    }
    el.innerHTML = `<canvas class="gf-mapview__cv"></canvas><p class="gf-mp-note gf-mapview__wait">${esc(t('mp_loading'))}</p><div class="gf-mapview__label" hidden></div><button type="button" class="gf-mapview__x" data-role="map-x" aria-label="${esc(t('back'))}">&times;</button>`;
    const V = { cam: { x: 0, y: 0, ppy: 1 }, overview: null, dirty: true, w: 0, h: 0, goal: null };
    const close = () => {
      this._mapView = null;
      if (fromPlay) { el.remove(); this._setMpBack(null); } else this._renderSetup();
    };
    this._setMpBack(close, 1);
    el.querySelector('[data-role="map-x"]').addEventListener('click', (e) => { e.stopPropagation(); close(); });
    const cv = el.querySelector('canvas');
    const ctx = cv.getContext('2d');
    const label = el.querySelector('.gf-mapview__label');
    const tiled = courseTiles(c.holes[0], c.theme);
    const mb = c.holes[0].map.bounds;
    const marks = c.holes.map((h) => ({ n: h.n, tee: holeToWorld(h.frame, h.tee[0], h.tee[1]), green: fromPlay && this.hole && this.hole.n === h.n && this.hole.pin
      ? holeToWorld(h.frame, this.hole.pin[0], this.hole.pin[1]) : holeToWorld(h.frame, h.pins[0][0], h.pins[0][1]) }));
    const ballW = fromPlay && this.hole && this.hole.frame ? holeToWorld(this.hole.frame, this.ball[0], this.ball[1]) : null;
    this._mapView = V;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      V.w = r.width; V.h = r.height;
      cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      V.minPpy = Math.min(V.w / (mb.maxX - mb.minX), V.h / (mb.maxY - mb.minY));   // the whole course
      V.maxPpy = V.w / VIEW_W_YDS;                                                     // the play view
      V.dirty = true;
    };
    const clamp = (cam = V.cam) => {
      cam.ppy = Math.min(V.maxPpy, Math.max(V.minPpy, cam.ppy));
      const hw = V.w / 2 / cam.ppy; const hh = V.h / 2 / cam.ppy;
      cam.x = mb.maxX - mb.minX <= hw * 2 ? (mb.minX + mb.maxX) / 2 : Math.min(mb.maxX - hw, Math.max(mb.minX + hw, cam.x));
      cam.y = mb.maxY - mb.minY <= hh * 2 ? (mb.minY + mb.maxY) / 2 : Math.min(mb.maxY - hh, Math.max(mb.minY + hh, cam.y));
      return cam;
    };
    const zoomAt = (k, sx, sy) => {
      V.goal = null;
      const cam = V.cam;
      const before = [cam.x + (sx - V.w / 2) / cam.ppy, cam.y - (sy - V.h / 2) / cam.ppy];
      cam.ppy = Math.min(V.maxPpy, Math.max(V.minPpy, cam.ppy * k));
      cam.x = before[0] - (sx - V.w / 2) / cam.ppy; cam.y = before[1] + (sy - V.h / 2) / cam.ppy;
      clamp(); V.dirty = true;
    };
    /** Frame hole `i` (its own stretch, `view`), easing there, and name it at the bottom. */
    const frameHole = (i, snap = false) => {
      const h = c.holes[i];
      const v = h.view || h.bounds;
      const pts = [[v.minX, v.minY], [v.maxX, v.minY], [v.maxX, v.maxY], [v.minX, v.maxY]].map((q) => holeToWorld(h.frame, q[0], q[1]));
      const xs = pts.map((q) => q[0]); const ys = pts.map((q) => q[1]);
      const bw = Math.max(...xs) - Math.min(...xs); const bh = Math.max(...ys) - Math.min(...ys);
      label.textContent = t('map_hole', { n: h.n, par: h.par, yds: Math.round(h.cardYards) });
      label.hidden = false;
      // The hole fits ABOVE the name bar at the bottom (2026-12-03, Bay Club's playtest: the bar covered
      // a flag at the bottom edge): fitted into the height left, centred in it.
      const lr = label.getBoundingClientRect(); const er = el.getBoundingClientRect();
      const L = lr.height ? Math.max(0, er.bottom - lr.top + 6) : 0;
      const hUse = Math.max(V.h * 0.5, V.h - L);
      const ppy = 0.92 * Math.min(V.w / bw, hUse / bh);
      const goal = clamp({ x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 - (V.h - hUse) / 2 / ppy, ppy });
      if (snap) { V.cam = goal; V.goal = null; } else V.goal = goal;
      V.dirty = true;
    };
    fit();
    // FROM PLAY: the ball AND this hole's flag in view (2026-12-04, the screen test-play agent: it opened at the
    // play view's zoom on the ball, with no flag or hole in sight).
    if (ballW) {
      const pinW = this.hole.pin ? holeToWorld(this.hole.frame, this.hole.pin[0], this.hole.pin[1]) : ballW;
      const PAD = 30;
      const bw = Math.abs(pinW[0] - ballW[0]) + PAD * 2; const bh = Math.abs(pinW[1] - ballW[1]) + PAD * 2;
      V.cam = clamp({ x: (ballW[0] + pinW[0]) / 2, y: (ballW[1] + pinW[1]) / 2, ppy: Math.min(V.maxPpy, 0.9 * Math.min(V.w / bw, V.h / bh)) });
    }
    else if (opts.hole != null) frameHole(opts.hole, true);
    else {
      // THE COURSE, NOT THE MAP'S MARGIN (2026-12-21, Matt: "Fix all four", the Worcester test-play: the map opened small,
      // flags 2, 5 and 6 crowded): the first view fits every tee, green and playing line plus MAP_FIT_PAD_YD, not the
      // map's whole box (130 yd of woods round it). Still the whole course; zooming out still reaches the whole map.
      const pts = c.holes.flatMap((h) => [h.tee, ...(h.route || []), ...(h.green && h.green.poly ? h.green.poly : [])].map((q) => holeToWorld(h.frame, q[0], q[1])));
      const xs = pts.map((q) => q[0]); const ys = pts.map((q) => q[1]);
      const x0 = Math.min(...xs) - MAP_FIT_PAD_YD, x1 = Math.max(...xs) + MAP_FIT_PAD_YD;
      const y0 = Math.min(...ys) - MAP_FIT_PAD_YD, y1 = Math.max(...ys) + MAP_FIT_PAD_YD;
      const ppy = Math.max(V.minPpy, Math.min(V.maxPpy, V.w / (x1 - x0), V.h / (y1 - y0)));
      V.cam = clamp({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, ppy });
    }
    // The overview (the whole course, once) after the first frame, so the screen is up first.
    // KEPT ON THE PHONE (2026-12-10, Matt: "make both faster"; his iPhone showed "Loading" for about 2 s
    // every time): the drawn overview is saved (`pic-store.js`, keyed by the course's version) and read
    // back on every later visit, so only the first look at a course draws it.
    const key = c.theme || '';
    const cache = (OVERVIEWS.get(c.holes[0].map) || OVERVIEWS.set(c.holes[0].map, new Map()).get(c.holes[0].map));
    const show = () => {
      V.overview = cache.get(key);
      const w = el.querySelector('.gf-mapview__wait'); if (w) w.remove();
      V.dirty = true;
    };
    const build = () => setTimeout(() => {
      if (this._mapView !== V) return;
      if (!cache.has(key)) {
        const ov = buildOverview(c.holes[0].map, c.theme);
        cache.set(key, ov);
        savePic(picPrefix(c), `overview:${key}`, ov.canvas);
      }
      show();
    }, 30);
    if (cache.has(key)) show();
    else if (picPrefix(c)) {
      loadPic(picPrefix(c), `overview:${key}`).then((bmp) => {
        if (this._mapView !== V) return;
        if (bmp && !cache.has(key)) cache.set(key, { canvas: bmp });
        if (cache.has(key)) show(); else build();
      }, build);
    } else build();
    // Drag to move; two fingers to zoom; the wheel to zoom; a TAP on a hole's number (at its tee) or its flag frames it.
    const pts = new Map();
    let pinch = null; let downAt = null; let movedPx = 0;
    const EDGE_PX = 30;
    this._on(cv, 'touchstart', (ev) => { const t0 = ev.touches && ev.touches[0]; if (t0 && (t0.clientX < EDGE_PX || t0.clientX > window.innerWidth - EDGE_PX)) ev.preventDefault(); }, { passive: false });
    this._on(cv, 'pointerdown', (ev) => {
      cv.setPointerCapture?.(ev.pointerId);
      pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
      if (pts.size === 1) { downAt = [ev.clientX, ev.clientY]; movedPx = 0; }
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), ppy: V.cam.ppy }; movedPx = 99; }
    });
    this._on(cv, 'pointermove', (ev) => {
      const prev = pts.get(ev.pointerId);
      if (!prev) return;
      const now = [ev.clientX, ev.clientY];
      pts.set(ev.pointerId, now);
      if (downAt) movedPx = Math.max(movedPx, Math.hypot(now[0] - downAt[0], now[1] - downAt[1]));
      const r = cv.getBoundingClientRect();
      if (pts.size >= 2 && pinch) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        zoomAt((pinch.ppy * d / pinch.d) / V.cam.ppy, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
      } else if (pts.size === 1 && movedPx > 6) {
        V.goal = null;
        V.cam.x -= (now[0] - prev[0]) / V.cam.ppy; V.cam.y += (now[1] - prev[1]) / V.cam.ppy;
        clamp(); V.dirty = true;
      }
    });
    const up = (ev) => {
      const was = pts.size;
      pts.delete(ev.pointerId); if (pts.size < 2) pinch = null;
      if (was === 1 && movedPx <= 6 && V.spots) {
        const r = cv.getBoundingClientRect(); const x = ev.clientX - r.left; const y = ev.clientY - r.top;
        // A tap ON a number badge or a flag is that hole, the one drawn last (on top) first (2026-12-03, Bay
        // Club's playtest: the flags of 6 and 7 framed hole 5, whose tee or flag sat nearer the tap's centre);
        // anywhere else, the nearest badge or flag within 30 px.
        let best = null; let bd = 30;
        for (let k = V.spots.length - 1; k >= 0 && !best; k--) {
          const b = V.spots[k].box;
          if (b && x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3) best = V.spots[k];
        }
        if (!best) for (const q of V.spots) { const d = Math.hypot(q.x - x, q.y - y); if (d < bd) { bd = d; best = q; } }
        if (best) frameHole(best.i);
      }
    };
    this._on(cv, 'pointerup', up); this._on(cv, 'pointercancel', (ev) => { pts.delete(ev.pointerId); pinch = null; });
    this._on(cv, 'wheel', (ev) => { ev.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top); }, { passive: false });
    const draw = () => {
      if (this.destroyed || this._mapView !== V || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      if (Math.round(r.width) !== Math.round(V.w) || Math.round(r.height) !== Math.round(V.h)) { fit(); clamp(); }
      if (V.goal) {
        const g = V.goal; const cam = V.cam; const k = 0.2;
        cam.x += (g.x - cam.x) * k; cam.y += (g.y - cam.y) * k; cam.ppy *= Math.pow(g.ppy / cam.ppy, k);
        if (Math.abs(g.x - cam.x) < 0.5 && Math.abs(g.y - cam.y) < 0.5 && Math.abs(g.ppy / cam.ppy - 1) < 0.01) { V.cam = { ...g }; V.goal = null; }
        V.dirty = true;
      }
      if (V.dirty) { V.dirty = false; V.spots = drawMapView(ctx, tiled, V.overview, V.cam, V.w, V.h, marks, ballW); }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  }

  /** A page of the online flow in place of the setup screen (golf/js/mp-ui.js `page`). */
  /** THE PHONE'S BACK SWIPE AND THE HUB BUTTON STEP BACK ONE ONLINE SCREEN (2026-11-16, Matt: "i can't swipe
   *  left to right back a screen on this"): the hub asks `back()` first (js/hub.js requestLeave); while an
   *  online page is up it runs that page's own back and the hub's button reads "‹ Back". */
  _setMpBack(fn, depth = 1) {
    this._mpBackFn = fn || null;
    // ONE HISTORY ENTRY PER ONLINE LEVEL (js/back-stack.js): the phone's swipe pops it and `onBack` runs
    // this page's own back. Online setup = 0, a page = 1, a page reached from a page = 2.
    const level = fn ? Math.max(1, depth | 0) : 0;
    if (level && !this._mpBs) this._mpBs = backStack(() => { const f = this._mpBackFn; if (f) { try { f(); } catch (e) { console.warn('[golf] back', e); this._renderSetup('online'); } } });
    if (this._mpBs) this._mpBs.sync(level);
    const step = !!fn;
    if (step === this._backStep) return;
    this._backStep = step;
    try { window.dispatchEvent(new CustomEvent('gamehub:backlabel', { detail: step })); } catch { /* old browser */ }
  }
  back() {
    const f = this._mpBackFn;
    if (!f) return false;
    if (this._mpBs) { this._mpBs.back(); return true; }   // through history, so button and swipe are one path
    try { f(); } catch (e) { console.warn('[golf] back', e); this._renderSetup('online'); }
    return true;
  }

  _mpPage(html) {
    // The caller sets its own back and depth (`_setMpBack`) right after: syncing a default here first
    // would unwind and re-push a history entry on every re-render of the same page.
    this._dropStripObs();
    this._stopLoop();
    this.hole = null;
    this.rootEl.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'gf-setup gf-mp';
    this._themeSetup(el);
    el.innerHTML = html;
    this.rootEl.appendChild(el);
    return el;
  }

  /** The hub's Multiplayer screen handed over a person: open the challenge card for them. */
  async _mpOpenPick(them) {
    if (!them || !them.code) { this._renderSetup('online'); return; }
    const [MP, UI] = await Promise.all([this._loadMP(), this._loadMPUI()]);
    if (this.destroyed) return;
    UI.challengeTo(this, MP, them);
  }

  /** Send a new challenge: the hole list (and each hole's cup) is fixed here, from the course. */
  async _mpSend(them, courseId, roundId, match = false) {
    const MP = await this._loadMP();
    const c = courseById(courseId);
    if (!c || c.id !== courseId) return { ok: false, reason: 'bad-round' };
    try { await ensureCourse(c); } catch { return { ok: false, reason: 'offline' }; }   // its cups are picked here
    if (this.destroyed) return { ok: false, reason: 'gone' };
    // The match's weather: one wind for the round, drifting hole to hole (shot.js `nextWind`), fixed here for both players.
    let wx = null;
    const holes = roundHoles(c, roundId).map((i) => {
      const h = c.holes[i];
      const np = Array.isArray(h.pins) && h.pins.length > 1 ? h.pins.length : 0;
      const tgt = nextWind(wx);
      const w = windSeedNear(h, tgt.mph, tgt.rad, Math.random, WIND_SEED_MAX - 1);
      wx = windWorld({ n: h.n, cardYards: h.cardYards, frame: h.frame, windSeed: w });
      return { i, n: h.n, par: h.par, pin: np ? Math.floor(Math.random() * np) : -1, w };
    });
    const res = await MP.createGame({ them, course: c.id, round: roundId, holes, match });
    if (this.destroyed || !res.ok) return res;
    this.settings.lastFmt = match ? 'match' : 'stroke';
    this.settings.lastCourse = c.id;
    this.settings.lastRound = roundId;
    this.settings.lastMode = roundById(roundId).mode;
    saveSettings(this.settings);
    this._mpBegin(res.game);
    return res;
  }

  /** Open one stored match. Shots still waiting on this phone go first, so none is lost; if they
   *  still cannot be sent the match does not open (it would show the ball where it USED to lie). */
  async _mpOpen(id) {
    const MP = await this._loadMP();
    await this._loadMPUI();
    if (MP.pendingFor(id)) await MP.drainOutbox(id);
    if (this.destroyed) return;
    if (MP.pendingFor(id)) { this._renderSetup('online'); this._toast(t('mp_not_sent')); return; }
    const game = await MP.readGame(id);
    if (this.destroyed) return;
    if (!game) { this._renderSetup('online'); this._toast(t('mp_not_found')); return; }
    this._mpBegin(game);
  }

  /** What to say about a match that ended with no result ('' for any other). */
  _mpEndText(game, side) {
    const MP = this.MP;
    if (!game || !MP) return '';
    if (MP.lifeOf(game).expired) return t('mp_expired');
    if (!MP.isCalledOff(game)) return '';
    const why = game.over.why === 'declined' ? 'declined' : 'cancelled';
    const iSent = side !== MP.recipientOf(game);
    const mine = why === 'cancelled' ? iSent : !iSent;
    const them = MP.themOf(game, MP.myCode());
    return t(mine ? `mp_you_${why}` : `mp_they_${why}`, { name: (them && them.name) || '?' });
  }

  _mpBegin(game) {
    const MP = this.MP;
    const side = MP.sideOf(game, MP.myCode());
    if (!side) { this._renderSetup('online'); return; }
    const endText = this._mpEndText(game, side);
    if (endText) { this._renderSetup('online'); this._toast(endText, 3200); return; }
    this._mpLeave();
    const mp = { id: game.id, side, game, them: MP.themOf(game, MP.myCode()), base: game.log.length, pending: [], sending: false,
      stop: null, finished: false, playing: false, logged: 0, loggedDone: false, longest: 0 };
    this.mp = mp;
    MP.watchGame(game.id, (g) => this._mpOnGame(g)).then((stop) => {
      if (this.mp === mp) mp.stop = stop; else { try { stop(); } catch { /* detached */ } }
    });
    this._mpMountChat();
    if (game.over) this._mpFinish();
    // Mid-turn after a finished hole (play ahead): back to the card, where Next hole and Send both are.
    else if (game.turn === side && !(game.tp >= 1 && game.pass)) this._mpPlayHole();
    else this._mpCard();
  }

  /** Play this player's hole: the round's hole list from the match, the cup it fixed, and the ball
   *  where the log says it lies. */
  _mpPlayHole() {
    const mp = this.mp;
    const MP = this.MP;
    const g = mp.game;
    const c = courseById(g.course);
    if (!c || c.id !== g.course) { this._renderSetup('online'); this._toast(t('mp_not_found')); return; }
    this.course = c;
    this.roundId = g.round;
    // A PLAYOFF hole (index past the round) plays the round's holes again from the first.
    const seq = this._mpSeq(g);
    this.holeIdxs = seq.holes.map((h) => h.i);
    while (this.holeIdxs.length <= g.hole) this.holeIdxs.push(MP.holeAt(g.holes, this.holeIdxs.length).i);
    this.pos = g.hole;
    this.scores = seq.scores(mp.side).map((v) => (Number.isFinite(v) ? v : undefined));
    this.roundStats = { birdies: 0, eagles: 0, aces: 0, points: 0, longestDriveYd: mp.longest };
    this.recorded = false;
    this.newBest = false;
    this.tutorialRun = false;
    this._dropCoach();
    const hm = MP.holeAt(g.holes, g.hole);
    this._resumePinIdx = hm.pin >= 0 ? hm.pin : null;
    this._resumeWindSeed = hm.w > 0 ? hm.w : 0;   // the match's wind for this hole; an older match: the old fixed wind
    mp.playing = true;
    mp.loggedDone = false;
    const rest = MP.restOf(g, mp.side);
    mp.logged = rest ? rest.s : 0;
    this.screen = 'mpplay';
    // THE COURSE'S NAME, going into this player's FIRST hole of the challenge (`_showCourseSign`).
    this._signNext = !rest && !this.scores.some((v) => Number.isFinite(v));
    this._enterHole();
    if (rest) {
      this.ball = [rest.x, rest.y];
      this.shotN = rest.s + 1;
      this.intro = null;
      this.club = autoSelectClub(this._distToPin(), this._lie());
      this.aimRad = startAim(this.hole, this.ball, this.club);
      this._syncTempo();
      this._aimCamera(true);
      this._paintHud();
    }
    // A SHOT IN THE AIR when the app closed: replayed to its settle, so it cannot be taken back.
    const shot = MP.shotFor(mp.id);
    if (shot) {
      const here = shot.h === g.hole && shot.s === this.shotN - 1 && Array.isArray(shot.ball)
        && Math.abs(shot.ball[0] - this.ball[0]) < 0.05 && Math.abs(shot.ball[1] - this.ball[1]) < 0.05;
      if (here && shot.spec) { this.intro = null; this._replayPending(shot.spec); }
      else MP.saveShot(mp.id, null);
    }
    // THEIR SCORE ON THIS HOLE, when they have played it.
    const otherSide = mp.side === 'a' ? 'b' : 'a';
    const theirs = seq.scores(otherSide)[g.hole];
    if (Number.isFinite(theirs)) this._showBanner(String(mp.them.name || '?').split(/\s+/)[0], t('mp_strokes', { n: theirs }));
  }

  /** The at-rest hook (`_saveRound` in a challenge): a shot about to fly is kept on this phone, a
   *  ball at rest or a finished hole is appended to the match's log. Returns true (nothing to warn). */
  _mpLogRest() {
    const mp = this.mp;
    const MP = this.MP;
    if (!mp || !mp.playing || !this.hole || mp.finished || !MP) return true;
    if (this.pendingShot) {
      MP.saveShot(mp.id, { h: this.pos, s: this.shotN - 1, ball: [this.ball[0], this.ball[1]], spec: this.pendingShot });
      return true;
    }
    if (this.anim) return true;
    const sc = this.scores[this.pos];
    let e;
    if (Number.isFinite(sc)) {
      if (mp.loggedDone) return true;
      mp.loggedDone = true;
      e = { by: mp.side, h: this.pos, s: sc, d: 1, x: this.hole.pin[0], y: this.hole.pin[1] };
    } else {
      if (this.pickedUp || this._capReached() || this.holed) return true;
      const s = this.shotN - 1;
      if (s <= mp.logged) return true;
      e = { by: mp.side, h: this.pos, s, x: this.ball[0], y: this.ball[1] };
    }
    mp.logged = e.s;
    MP.saveShot(mp.id, null);
    this._mpRecord(e);
    return true;
  }

  _mpRecord(e) {
    const mp = this.mp;
    if (!mp.pending.length && !mp.sending) mp.base = mp.game.log.length;
    mp.pending.push(e);
    this.MP.savePending(mp.id, mp.base, mp.pending);
    this._mpFlush();
  }

  async _mpFlush() {
    const mp = this.mp;
    const MP = this.MP;
    if (!mp || mp.sending || !mp.pending.length) return;
    mp.sending = true;
    const list = mp.pending.slice();
    const base = mp.base;
    MP.savePending(mp.id, base, mp.pending);          // kept on the phone until the server has it
    const res = await MP.appendLog(mp.id, base, list);
    if (this.mp !== mp) return;
    mp.sending = false;
    if (res.ok) {
      mp.pending.splice(0, list.length);
      mp.base = base + list.length;
      mp.game = res.game;
      MP.savePending(mp.id, mp.base, mp.pending);
      if (mp.pending.length) { this._mpFlush(); return; }
      if (this.screen === 'mpcard') this._mpAfterSend();
      return;
    }
    if (res.retryable) {
      this._toast(t('mp_not_sent'), 1800);
      setTimeout(() => { if (this.mp === mp) this._mpFlush(); }, 4000);
    } else if (res.reason === 'expired') {
      MP.savePending(mp.id, mp.base, []);
      mp.finished = true;
      this._renderSetup('online');
      this._toast(t('mp_expired'), 3200);
    } else {
      console.error('[golf] a shot could not be sent:', res.reason);
      this._toast(this.MPUI ? this.MPUI.reasonText(res.reason) : t('mp_send_failed'), 2600);
    }
  }

  /** The hole is over in a challenge: its score (never past the cap), its hole best, the log, then
   *  the card. On this player's last hole the round goes into golf's own record too. */
  _mpHoleResult() {
    const mp = this.mp;
    const hole = this.hole;
    if (!mp || !hole) return;
    const cap = maxStrokes(hole.par);
    const strokes = Math.min(cap, this.pickedUp ? cap : this.shotN);
    this.scores[this.pos] = strokes;
    mp.longest = Math.max(mp.longest, (this.roundStats && this.roundStats.longestDriveYd) || 0);
    this._recordHole(hole, strokes);
    this._mpLogRest();
    if (this.pos >= this.holeIdxs.length - 1) this._mpRecordRound(this.scores);
    const otherSide = mp.side === 'a' ? 'b' : 'a';
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel gf-mpres">
        <button type="button" class="gf-result__x" data-role="res-close" aria-label="${esc(t('back'))}">&times;</button>
        <div class="gf-result__name">${esc(this.pickedUp ? t('picked_up') : this._scoreName(strokes, hole.par))}</div>
        <div class="gf-mpres__line">${esc(this.pickedUp ? t('picked_up_in', { n: strokes }) : t('holed_in', { n: strokes }))} · ${esc(t('par_n', { n: hole.par }))}</div>
        ${this.MPUI ? this.MPUI.scorecardHTML(this._mpSeq(mp.game, this.pos).holes, [
    { name: this._myName(), scores: this.scores.map((v) => (Number.isFinite(v) ? v : null)), mine: true },
    { name: mp.them.name, scores: this._mpSeq(mp.game, this.pos).scores(otherSide) },
  ], this.pos, !!mp.game.mt) : ''}
        <div class="gf-actions"><button type="button" class="gf-btn" data-role="res-ok"><span>${esc(t('mp_ok'))}</span></button></div>
      </div>`;
    this.rootEl.appendChild(el);
    const go = () => { el.remove(); this._mpAfterHole(); };
    this._on(el.querySelector('[data-role="res-close"]'), 'click', go);
    this._on(el.querySelector('[data-role="res-ok"]'), 'click', go);
  }

  _mpAfterHole() {
    const mp = this.mp;
    if (!mp) return;
    mp.playing = false;
    if (mp.game.over && !mp.pending.length && !mp.sending) { this._mpFinish(); return; }
    this._mpCard();
  }
  /** The last shot of a turn has landed while the scorecard is up: repaint it (or end the match). */
  _mpAfterSend() {
    const mp = this.mp;
    if (!mp || mp.playing) return;
    if (mp.game.over) this._mpFinish(); else this._mpCard();
  }

  /** A complete challenge round goes into golf's own round record, once per match on this phone
   *  (golf/js/mp.js ROUND_LEDGER_KEY, marked BEFORE the write so a crash cannot count it twice). */
  _mpRecordRound(scores) {
    const mp = this.mp;
    const MP = this.MP;
    if (globalThis.__gfNoRecord || !mp || !MP) return;
    const holes = mp.game.holes;
    if (holes.some((_, i) => !Number.isFinite(scores[i]))) return;
    if (MP.roundRecorded(mp.id)) return;
    const c = courseById(mp.game.course);
    if (!c || c.id !== mp.game.course) return;
    // ONLY A REAL ROUND OF THAT COURSE: the match's holes must be exactly the round's holes with the
    // course's own pars, or its strokes would stand as a best for a round nobody played (THE LAW
    // rule 2: a wrong low best could never be corrected).
    const want = roundHoles(c, mp.game.round);
    if (roundById(mp.game.round).id !== mp.game.round || want.length !== holes.length
      || holes.some((h, i) => h.i !== want[i] || !c.holes[h.i] || c.holes[h.i].par !== h.par)) return;
    if (!MP.markRoundRecorded(mp.id)) return;
    const key = roundKey(c, mp.game.round);
    const st = { birdies: 0, eagles: 0, aces: 0, points: 0 };
    holes.forEach((h, i) => {
      const s = scores[i], d = s - h.par;
      if (s === 1) st.aces++; else if (d === -2) st.eagles++; else if (d === -1) st.birdies++;
      st.points += stablefordPoints(s, h.par);
    });
    const strokes = holes.reduce((a, _, i) => a + scores[i], 0);
    try {
      withMode(() => ({ round: key, holes: holes.length, online: 1 }), c.id, () => recordGolf(c.id, {
        courseId: key,
        holes: holes.length,
        strokes,
        points: st.points,
        birdies: st.birdies,
        eagles: st.eagles,
        aces: st.aces,
        longestDriveYd: Math.round(mp.longest || 0),
      }), () => ({ lo: strokes, detail: { strokes, birdies: st.birdies, eagles: st.eagles, aces: st.aces } }));
    } catch (e) { console.error('[golf] recording the challenge round FAILED', e); return; }
    const after = this._storedBest(key);
    if (!Number.isFinite(after) || after > strokes) console.error(`[golf] the challenge round did not land: ${key} reads ${after} after writing ${strokes}`);
  }

  /** MATCH PLAY's standing as this phone's player sees it ({ up, left }; up < 0 = down), or null. */
  _mpMatchFrom(g) {
    if (!g || !g.mt || !g.match || !this.mp) return null;
    return { up: this.mp.side === 'a' ? g.match.up : -g.match.up, left: g.match.left };
  }

  /** The match's columns: the round's holes, then each playoff hole begun (`po`: 1, 2...), and
   *  `scores(side)` lined up with them. `upto` adds the playoff hole being played on this phone. */
  _mpSeq(g, upto = -1) {
    const L = g.holes.length;
    const po = (g.playoff || []).slice();
    while (upto >= L && po.length < upto - L + 1) { const hm = this.MP.holeAt(g.holes, L + po.length); po.push({ n: hm.n, par: hm.par, a: null, b: null }); }
    const holes = g.holes.concat(po.map((p, k) => ({ ...this.MP.holeAt(g.holes, L + k), po: k + 1 })));
    return { holes, scores: (side) => g.scores[side].concat(po.map((p) => (Number.isFinite(p[side]) ? p[side] : null))) };
  }

  /** The scorecard screen between turns: both players' holes, whose turn, Play when it is yours. */
  _mpCard() {
    const mp = this.mp;
    if (!mp || !this.MPUI) return;
    this.screen = 'mpcard';
    const g = mp.game;
    const otherSide = mp.side === 'a' ? 'b' : 'a';
    const busy = mp.pending.length > 0 || mp.sending;
    const mine = !busy && !g.over && g.turn === mp.side;
    const inPo = g.hole >= g.holes.length;
    // A FINISHED match says who won, never "<name>'s turn" (review 2026-11-16).
    const res = g.over ? this.MP.resultOf(g, mp.side) : null;
    const endLine = !g.over ? '' : res === 'draw' ? t('mp_draw')
      : t('mp_wins', { name: String((res === 'won' ? this._myName() : mp.them.name) || '?').split(/\s+/)[0] });
    // How it ended, on its own line under the pill (one line each at 360 wide, Spanish included).
    const endWhy = !g.over ? '' : this.MPUI.endWhyText(g.over.why, String((res === 'won' ? mp.them.name : this._myName()) || '?').split(/\s+/)[0], this._mpMatchFrom(g));
    const status = g.over ? endLine : busy ? t('mp_sending') : mine ? (inPo ? t('mp_playoff_hole', { n: this.MP.holeAt(g.holes, g.hole).n }) : t('mp_hole_of', { n: g.hole + 1, all: g.holes.length }))
      : t('mp_turn_of', { name: String(mp.them.name || '?').split(/\s+/)[0] });
    const seq = this._mpSeq(g);
    const el = this._mpPage(`
      <div class="gf-mp-top">
        <button type="button" class="gf-btn gf-mp-back" data-mp="back" aria-label="${esc(t('back'))}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg></button>
        <h2 class="gf-mp-title"><span aria-hidden="true">${esc(mp.them.emoji)}</span> ${esc(mp.them.name)}</h2>
      </div>
      <div class="gf-mp-body">
        ${COURSES.some((k) => k.id === g.course) ? `<p class="gf-mp-course">${esc(t(`course_${g.course}`))}</p>` : ''}
        <p class="gf-mp-vs">${esc((COURSES.some((k) => k.id === g.course) ? t('holes_range', { range: roundRange(roundById(g.round)) }) : this.MPUI.roundLine(g.course, g.round)) + (g.mt ? ` · ${t('mp_fmt_match')}` : ''))}</p>
        ${this.MPUI.scorecardHTML(seq.holes, [
    { name: this._myName(), scores: seq.scores(mp.side), mine: true },
    { name: mp.them.name, scores: seq.scores(otherSide) },
  ], g.over ? -1 : g.hole, !!g.mt)}
        <p class="gf-mp-status">${esc(status)}</p>
        ${endWhy ? `<p class="gf-mp-note">${esc(endWhy)}</p>` : ''}
        ${mine ? `<button type="button" class="gf-btn gf-mp-wide is-cta" data-mp="play">${esc(g.tp >= 1 ? t('mp_next_hole') : t('mp_play'))}</button>` : ''}
        ${mine && g.pass ? `<button type="button" class="gf-btn gf-mp-wide" data-mp="send">${esc(t('mp_send', { name: String(mp.them.name || '?').split(/\s+/)[0] }))}</button>` : ''}
        ${!g.over && !mine && !busy ? `<button type="button" class="gf-btn gf-mp-wide is-cta" data-mp="done">${esc(t('mp_done'))}</button>` : ''}
        ${g.over ? '' : `<button type="button" class="gf-btn gf-mp-endlink" data-mp="end">${esc(this._mpEndLabel())}</button>`}
      </div>`);
    this._setMpBack(() => this._renderSetup('online'), 1);
    this._on(el.querySelector('[data-mp="back"]'), 'click', () => this._renderSetup('online'));
    const play = el.querySelector('[data-mp="play"]');
    if (play) this._on(play, 'click', () => this._mpPlayHole());
    // SEND (play ahead, 2026-11-15): hand the turn over after one or more holes.
    const send = el.querySelector('[data-mp="send"]');
    if (send) this._on(send, 'click', () => { send.disabled = true; this._mpRecord({ by: mp.side, pass: 1 }); this._mpCard(); });
    // DONE, AND RESIGN OUT OF THE WAY (2026-12-10, Matt, after sending his finished nine to Joe: "THE ONLY FUCKING BUTTON
    // AVAILABLE TO ME IS 'RESIGN' ... AND it's in the exact same spot at the previous 'proceed' button"): while it is the
    // other player's turn the gold button in that spot is Done (back to the matches); Resign / Cancel / Decline is a small
    // link at the foot of the card, well below every other button, and still asks first (`_mpAskEnd`).
    const done = el.querySelector('[data-mp="done"]');
    if (done) this._on(done, 'click', () => this._renderSetup('online'));
    const end = el.querySelector('[data-mp="end"]');
    if (end) this._on(end, 'click', () => this._mpAskEnd());
    this._mpReattachChat();
  }

  /** The match is over: counted once on this phone, then the result over the scorecard. */
  _mpFinish() {
    const mp = this.mp;
    const MP = this.MP;
    if (!mp || !this.MPUI) return;
    const g = mp.game;
    const side = mp.side;
    const otherSide = side === 'a' ? 'b' : 'a';
    const res = MP.resultOf(g, side);
    if (!mp.finished) {
      mp.finished = true;
      if (MP.RESULTS.includes(res)) {
        MP.countResult(mp.id, res === 'won' ? true : res === 'lost' ? false : null, (g.over && g.over.at) || Date.now(),
          () => MP.modeOfGame(g, side), () => ({ detail: () => MP.detailOfGame(g, side) }));
      }
      MP.markResultSeen(mp.id);
      try { MP.logMatchOnce(g); } catch { /* private log only */ }
      MP.markSeen(mp.id, g.updated);
      // A round finished on this phone before the app closed, but not yet recorded, is recorded now.
      this._mpRecordRound(g.scores[side]);
    }
    this._mpCard();
    const me = this._myName();
    const title = res === 'draw' ? t('mp_draw') : t('mp_wins', { name: String((res === 'won' ? me : mp.them.name) || '?').split(/\s+/)[0] });
    const seq = this._mpSeq(g);
    const why = this.MPUI.endWhyText(g.over.why, String((res === 'won' ? mp.them.name : me) || '?').split(/\s+/)[0], this._mpMatchFrom(g));
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel gf-mpres" role="dialog" aria-modal="true" aria-label="${esc(t('mp_game_over'))}">
        <button type="button" class="gf-result__x" data-role="res-close" aria-label="${esc(t('back'))}">&times;</button>
        <div class="gf-result__name">${esc(title)}</div>
        ${why ? `<div class="gf-mpres__line">${esc(why)}</div>` : ''}
        ${this.MPUI.scorecardHTML(seq.holes, [
    { name: me, scores: seq.scores(side), mine: true },
    { name: mp.them.name, scores: seq.scores(otherSide) },
  ], -1, !!g.mt)}
        <div class="gf-actions"><button type="button" class="gf-btn" data-role="res-ok"><span>${esc(t('mp_ok'))}</span></button></div>
      </div>`;
    this.rootEl.appendChild(el);
    this._on(el.querySelector('[data-role="res-close"]'), 'click', () => el.remove());
    this._on(el.querySelector('[data-role="res-ok"]'), 'click', () => this._renderSetup('online'));
  }

  /** The watched match changed. Their shots arrive here; our own echoes change nothing. */
  _mpOnGame(g) {
    const mp = this.mp;
    if (!mp || g.id !== mp.id || g.log.length < mp.game.log.length) return;
    if (mp.sending || mp.pending.length) return;      // our own write is landing: its result decides
    mp.game = g;
    if (this.MP.isCalledOff(g) && !mp.finished) {
      mp.finished = true;
      try { this.MP.logMatchOnce(g, 'called-off'); } catch { /* private log only */ }
      this._renderSetup('online');
      this._toast(this._mpEndText(g, mp.side), 3200);
      return;
    }
    if (mp.playing) {
      // Resigned or timed out while this phone was mid-hole: the match is over. (A match this phone's
      // own last hole finished waits for the hole card's OK: `_mpAfterHole`.)
      if (g.over && (g.over.why === 'resign' || g.over.why === 'timeout')) { mp.playing = false; this._mpFinish(); }
      return;
    }
    if (this.screen !== 'mpcard') return;
    if (g.over && !mp.finished) this._mpFinish(); else if (!g.over) this._mpCard();
  }

  /** What the end-the-match control is called right now: resign, or cancel / decline while unanswered. */
  _mpEndKind() {
    const mp = this.mp;
    if (!mp || !this.MP) return 'resign';
    const life = this.MP.lifeOf(mp.game);
    return !life.open ? 'resign' : mp.side === this.MP.recipientOf(mp.game) ? 'decline' : 'cancel';
  }
  _mpEndLabel() { const k = this._mpEndKind(); return k === 'resign' ? t('mp_resign') : t(`mp_${k}_ch`); }

  /** Asked twice: resign (a loss), or cancel / decline (a loss once the sender has played). */
  _mpAskEnd() {
    const mp = this.mp;
    if (!mp) return;
    const k = this._mpEndKind();
    const loss = k === 'resign' || this.MP.cancelCosts(mp.game);
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel gf-mpres">
        <button type="button" class="gf-result__x" data-role="e-no" aria-label="${esc(t('mp_keep'))}">&times;</button>
        <div class="gf-mpres__q">${esc(t(`mp_${k}_q`))}</div>
        ${loss ? `<div class="gf-mpres__line">${esc(t('mp_loss'))}</div>` : ''}
        <div class="gf-actions">
          <button type="button" class="gf-btn" data-role="e-no"><span>${esc(t('mp_keep'))}</span></button>
          <button type="button" class="gf-btn" data-role="e-yes"><span>${esc(this._mpEndLabel())}</span></button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    for (const b of el.querySelectorAll('[data-role="e-no"]')) this._on(b, 'click', () => el.remove());
    this._on(el.querySelector('[data-role="e-yes"]'), 'click', async () => {
      el.remove();
      const res = await this.MP.resignGame(mp.id);
      if (this.mp !== mp) return;
      if (!res.ok) { this._toast(this.MPUI ? this.MPUI.reasonText(res.reason) : t('mp_send_failed')); return; }
      mp.game = res.game;
      mp.playing = false;
      if (res.cancelled) { mp.finished = true; this._renderSetup('online'); this._toast(this._mpEndText(res.game, mp.side), 3200); return; }
      this._mpFinish();
    });
  }

  // --- quick chat in every challenge (js/match-chat-ui.js + js/match-chat.js, `golf/chat/<id>`) ---
  async _mpMountChat() {
    this._mpUnmountChat();
    const mp = this.mp;
    if (!mp) return;
    let UI, DATA;
    try { [UI, DATA] = await Promise.all([import('../../js/match-chat-ui.js'), import('../../js/match-chat.js')]); } catch { return; }
    if (this.destroyed || this.mp !== mp || this._chat) return;
    const node = 'golf';
    const side = mp.side;
    const seenAt = DATA.readChatSeen(node, mp.id);
    const chat = UI.createMatchChat({
      root: this.rootEl,
      send: (p) => DATA.sendChat({ node, id: mp.id, side }, p),
      photos: { node, id: mp.id, side },
      them: () => ({ name: mp.them.name || '?', emoji: mp.them.emoji || '' }),
      place: this.inHub ? CHAT_PLACE_HUB : CHAT_PLACE,
    });
    this._chat = chat;
    this._chatLayer = this.rootEl.querySelector(':scope > .ghc');
    const stop = await DATA.watchChat({ node, id: mp.id }, (list) => {
      let newest = 0;
      for (const c of list) {
        const mine = c.by === side;
        chat.add({ key: c.key, mine, t: c.t, v: c.v, at: c.at }, { pop: !mine && c.at > seenAt });
        if (!mine) newest = Math.max(newest, c.at);
      }
      DATA.markChatSeen(node, mp.id, newest);
    });
    if (this.destroyed || this.mp !== mp || this._chat !== chat) { try { stop(); } catch { /* detached */ } return; }
    this._chatStop = stop;
  }
  /** Every screen change empties `rootEl`: the chat's own layer is put back on top of the new one. */
  _mpReattachChat() {
    if (this.mp && this._chatLayer && this.rootEl && this._chatLayer.parentNode !== this.rootEl) this.rootEl.appendChild(this._chatLayer);
  }
  _mpUnmountChat() {
    if (this._chatStop) { try { this._chatStop(); } catch { /* detached */ } this._chatStop = null; }
    if (this._chat) { try { this._chat.destroy(); } catch { /* gone */ } this._chat = null; }
    if (this._chatLayer) { try { this._chatLayer.remove(); } catch { /* gone */ } this._chatLayer = null; }
  }

  /** Stop watching the open challenge (shots not yet sent stay in the outbox) and put the solo
   *  course back, so the setup screen reads what the player last chose. */
  _mpLeave() {
    this._mpUnmountChat();
    const mp = this.mp;
    if (!mp) return;
    this.mp = null;
    if (mp.stop) { try { mp.stop(); } catch { /* detached */ } }
    this.anim = null;
    this.pendingShot = null;
    this.course = courseById(this.settings.lastCourse || COURSES[0].id);
    this.roundId = null;
    this.screen = 'setup';
  }

  _startLoop() { if (!this.raf) this.raf = requestAnimationFrame(this._frame); }
  _stopLoop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }

  destroy() {
    this._xlLeave();
    try { this._setMpBack(null); } catch { /* gone */ }
    if (this._mpBs) { try { this._mpBs.close(); } catch { /* gone */ } this._mpBs = null; }
    try { this._mpLeave(); } catch { /* gone */ }
    if (this._onVis) { document.removeEventListener('visibilitychange', this._onVis); this._onVis = null; }
    this.destroyed = true;
    this._stopLoop();
    this._offAll();
    if (this.offViewport) { this.offViewport(); this.offViewport = null; }
    if (this.ro) { this.ro.disconnect(); this.ro = null; }
    if (this.stripObs) { this.stripObs.disconnect(); this.stripObs = null; }
    if (this._stripCache) this._stripCache.clear();
    this.container.innerHTML = '';
    this.rootEl = null; this.canvas = null; this.ctx = null; this.map = null;
  }

  /** THE HUB ASKS BEFORE IT TAKES YOU OUT OF A ROUND (2026-09-07).
   *
   *  This returned a flat `false`, on the grounds that golf "will snapshot after every stroke in
   *  Stage C, so leaving is lossless". That snapshot does not exist: `gamehub.golf.v1` holds the
   *  last course, round and length and nothing else. So the two halves were the wrong pair -
   *  no save AND no warning - and tapping the hub's back pill on the fifteenth hole of an
   *  eighteen threw the whole round away without a word.
   *
   *  `true` here is the OTHER honest answer (docs/BUILDING-A-GAME.md, "isInProgress()'s two-plus
   *  meanings"): there is nothing to resume, so say so and let the hub confirm. A hole is mounted
   *  only while a round is actually being played, and `recorded` is set the moment a round is
   *  written, so the last card and the setup screen do not nag. When the Stage C save lands this
   *  should go back to false in the same commit that adds it. */
  isInProgress() { return false; }

  /** IS THERE A SCORED ROUND HERE THAT LEAVING WOULD THROW AWAY?
   *
   *  Deliberately NARROWER than `isInProgress()` above, which is the hub's question and answers it
   *  for a practice hole too. This one is the QUIT BUTTON's question, and a practice hole is not a
   *  round: it is one unscored hole that writes no `bestRoundByCourse` entry, so stopping the
   *  player to confirm it would only teach them to dismiss the prompt that matters. */
  _roundAtStake() {
    // NOTHING IS AT STAKE WHEN THE SAVE LANDED (2026-09-09). Leaving is lossless now, so stopping
    // the player to warn them about a loss that cannot happen is the way a prompt becomes something
    // people dismiss without reading - and then it is not there for them on the day it matters.
    // `saveOk` is the VERIFIED write from `_saveRound`, not the fact that we tried: a device that
    // cannot write (storage full, private mode) still gets the old warning, which is exactly when
    // it is true again.
    if (this.saveOk && readSave()) return false;
    // A challenge is written shot by shot into its match: leaving loses nothing.
    if (this.mp) return false;
    return !!(this.hole && this.roundId && this.roundId !== 'practice' && this.holeIdxs
      && this.scores.filter((v) => Number.isFinite(v)).length < this.holeIdxs.length);
  }

  /** THE PAUSE MENU. Matt, at the end of the tutorial rework: "I want to add a feature where
   *  [players] can pause then report a bug from the pause menu... Something like this is a brand
   *  new game please report any bugs you encounter in the pause menu." The lesson's closing card
   *  says exactly that, so the menu it names has to exist.
   *
   *  IT REPLACED THE TOP-LEFT QUIT BUTTON RATHER THAN JOINING IT. That corner already holds the
   *  button and the flag, and this is an immersive game measured to fit one screen at 390x664 - a
   *  third control there is the kind of thing that fits by a rounding error. Quit is a row in the
   *  menu now, which also puts one more deliberate tap in front of the door that throws a round
   *  away; `_quit()` still asks after it, and that guard is untouched.
   *
   *  A LIVE SWING IS CANCELLED, NOT PAUSED. The needle runs off `_frame`, and `_frame` keeps
   *  running behind an overlay - so a player who taps pause mid-backswing would have the meter
   *  fire itself and be charged a stroke for a shot they never saw. `swing.settle()` puts it back
   *  to address with no stroke and nothing lost. A ball already in the AIR is left alone: the shot
   *  is resolved either way and interrupting it is the one thing that could lose it. */
  /** The hub covered the game (Leave?, the bug sheet, the sideways cover) or the app was hidden: a
   *  swing in progress goes back to address with no stroke. A ball already in the air is left alone. */
  cancelLiveSwing() {
    if (this.destroyed || this.anim || !this.swing || this.swing.phase === PHASE.IDLE) return;
    this.swing.reset();
    this._paintHud();
  }

  _pauseMenu() {
    if (this.pauseEl) return;
    // `reset()`, NOT `settle()`. Settle carries `LOCK_MS` (1.4 s), which is the lock after a ball
    // has been STRUCK - and nothing was struck here, so it left the swing button dead for 1.4 s
    // after the player resumed and swallowed their first tap. Measured in a browser: resume, tap
    // swing, phase still `idle`. A ball already in the AIR keeps its own phase and its own lock,
    // because `_settleShot` owns those and `_tap` already skips the animation rather than
    // starting a swing.
    if (!this.anim) this.swing.reset();
    this._paintHud();
    const el = document.createElement('div');
    this.pauseEl = el;
    el.className = 'gf-result gf-pause';
    el.innerHTML = `
      <div class="gf-result__card gf-panel">
        <div class="gf-pause__h">${esc(t('paused'))}</div>
        <div class="gf-pause__rows">
          <button type="button" class="gf-pause__row is-lit" data-role="p-resume">${esc(t('pause_resume'))}</button>
          ${!this.tutorialRun && !this.mp && this.roundId !== 'practice' ? `<button type="button" class="gf-pause__row" data-role="p-card">${esc(t('scorecard'))}</button>` : ''}
          ${this.course && this.course.load && !this.tutorialRun ? `<button type="button" class="gf-pause__row" data-role="p-map">${esc(t('pause_map'))}</button>` : ''}
          <button type="button" class="gf-pause__row" data-role="p-bug">${esc(t('report_bug'))}</button>
          ${this.mp ? `<button type="button" class="gf-pause__row" data-role="p-end">${esc(this._mpEndLabel())}</button>` : ''}
          <button type="button" class="gf-pause__row" data-role="p-quit">${esc(t('quit'))}</button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    const close = () => { if (this.pauseEl) { this.pauseEl.remove(); this.pauseEl = null; } };
    this._on(el.querySelector('[data-role="p-resume"]'), 'click', close);
    // Tapping the ground behind the card resumes. Safe with no confirm, because resuming loses
    // nothing; the row that DOES lose something goes through `_quit`'s own prompt.
    this._on(el, 'click', (ev) => { if (ev.target === el) close(); });
    this._on(el.querySelector('[data-role="p-quit"]'), 'click', () => { close(); this._quit(); });
    const pEnd = el.querySelector('[data-role="p-end"]');
    if (pEnd) this._on(pEnd, 'click', () => { close(); this._mpAskEnd(); });
    const pCard = el.querySelector('[data-role="p-card"]');
    if (pCard) this._on(pCard, 'click', () => { close(); this._showScorecard(); });
    const pMap = el.querySelector('[data-role="p-map"]');
    if (pMap) this._on(pMap, 'click', () => { close(); this._renderCourseMap({ fromPlay: true }); });
    this._on(el.querySelector('[data-role="p-bug"]'), 'click', () => {
      close();
      // Lazily imported: the report form pulls in the whole device-report + Firebase picture, and
      // an immersive game must not carry that on its mount path for a button most rounds never
      // press. `gameId` is the HUB id, which preselects golf in the form's own picker.
      import('../../js/bug-report-ui.js')
        .then((m) => m.openBugReport({ gameId: 'golf' }))
        .catch((err) => { console.error('[golf] bug report failed to open', err); });
    });
  }

  /** A REAL SCORECARD (2026-12-03, Matt: "this scorecard is trash. What do the numbers mean? there are
   *  no labels ... adapt a real scorecard. Hole number, par, yardage, score"): a table per nine, rows
   *  Hole / Yards / Par / Score, an Out (or In, or Total) column, then one total line under it.
   *  Birdies circled, bogeys boxed (`_scoreMark`), the hole being played lit. */
  _cardTableHTML() {
    const idx = this.holeIdxs || [];
    const holes = idx.map((i) => this.course.holes[i]);
    const groups = [];
    for (let i = 0; i < idx.length; i += 9) groups.push([i, Math.min(idx.length, i + 9)]);
    const multi = groups.length > 1;
    const now = (i) => (i === this.pos ? ' class="is-now"' : '');
    const total = (a, b, f) => { let s = 0; for (let i = a; i < b; i++) s += f(i); return s; };
    // NINE OR EIGHTEEN HOLES READ DOWN, A NINE TO A COLUMN (2026-12-03, Matt: "looks very cluttered
    // with the yardages. we might not be able to do 9 and 9 like a real scorecard"): holes down the
    // side, Par / Yds / Score across, Out or In at the foot; eighteen = the two nines side by side.
    // A three-hole set keeps the card read across.
    if (idx.length > 3) {
      const cols = groups.map(([a, b], gi) => {
        const lbl = groups.length > 1 ? (gi === 0 ? t('sc_out') : t('sc_in')) : holes[a] && holes[a].n === 10 ? t('sc_in') : t('sc_out');
        let got = 0; let any = false;
        const rows = [];
        for (let i = a; i < b; i++) {
          const sc = this.scores[i]; const mark = this._scoreMark(sc, holes[i].par);
          if (Number.isFinite(sc)) { got += sc; any = true; }
          rows.push(`<tr${now(i)}><th>${holes[i].n}</th><td>${holes[i].par}</td><td>${Math.round(holes[i].cardYards)}</td><td class="gf-scard__s">${Number.isFinite(sc) ? `<i class="gf-mark${mark ? ` is-${mark}` : ''}">${sc}</i>` : ''}</td></tr>`);
        }
        return `<table class="gf-scard gf-scard--v">
          <tr class="gf-scard__head"><th>${esc(t('sc_hole'))}</th><td>${esc(t('sc_par'))}</td><td>${esc(t('sc_yds_s'))}</td><td>${esc(t('sc_score'))}</td></tr>
          ${rows.join('')}
          <tr class="gf-scard__foot"><th>${esc(lbl)}</th><td>${total(a, b, (i) => holes[i].par)}</td><td>${Math.round(total(a, b, (i) => holes[i].cardYards)).toLocaleString()}</td><td class="gf-scard__s">${any ? got : ''}</td></tr>
        </table>`;
      }).join('');
      return `<div class="gf-scard__wrap gf-scard__wrap--v${groups.length > 1 ? ' is-two' : ''}">${cols}</div>${this._cardTotalHTML(idx, holes)}`;
    }

    const tables = groups.map(([a, b], gi) => {
      const cols = []; for (let i = a; i < b; i++) cols.push(i);
      const lbl = !multi ? (idx.length === 9 && holes[0] && holes[0].n === 10 ? t('sc_in') : idx.length === 9 ? t('sc_out') : t('sc_total')) : gi === 0 ? t('sc_out') : t('sc_in');
      let got = 0; let any = false;
      for (const i of cols) if (Number.isFinite(this.scores[i])) { got += this.scores[i]; any = true; }
      return `<table class="gf-scard" data-n="${cols.length}">
        <tr class="gf-scard__hole"><th>${esc(t('sc_hole'))}</th>${cols.map((i) => `<td${now(i)}>${holes[i].n}</td>`).join('')}<td class="gf-scard__tot">${esc(lbl)}</td></tr>
        <tr class="gf-scard__yds"><th>${esc(t('sc_yds'))}</th>${cols.map((i) => `<td${now(i)}>${Math.round(holes[i].cardYards)}</td>`).join('')}<td class="gf-scard__tot">${Math.round(total(a, b, (i) => holes[i].cardYards)).toLocaleString()}</td></tr>
        <tr class="gf-scard__par"><th>${esc(t('sc_par'))}</th>${cols.map((i) => `<td${now(i)}>${holes[i].par}</td>`).join('')}<td class="gf-scard__tot">${total(a, b, (i) => holes[i].par)}</td></tr>
        <tr class="gf-scard__score"><th>${esc(t('sc_score'))}</th>${cols.map((i) => {
          const sc = this.scores[i]; const mark = this._scoreMark(sc, holes[i].par);
          return `<td${now(i)}>${Number.isFinite(sc) ? `<i class="gf-mark${mark ? ` is-${mark}` : ''}">${sc}</i>` : ''}</td>`;
        }).join('')}<td class="gf-scard__tot">${any ? got : ''}</td></tr>
      </table>`;
    }).join('');
    return `<div class="gf-scard__wrap">${tables}</div>${this._cardTotalHTML(idx, holes)}`;
  }

  _cardTotalHTML(idx, holes) {
    const playedIdx = idx.map((_, i) => i).filter((i) => Number.isFinite(this.scores[i]));
    const strokes = playedIdx.reduce((x, i) => x + this.scores[i], 0);
    const toPar = strokes - playedIdx.reduce((x, i) => x + holes[i].par, 0);
    const toParTxt = toPar === 0 ? t('to_par_even') : toPar < 0 ? t('to_par_under', { n: -toPar }) : t('to_par_over', { n: toPar });
    return `${playedIdx.length ? `<div class="gf-result__total">${esc(t('sc_total_line', { n: strokes, par: toParTxt }))}</div>` : ''}`;
  }

  /** THE ROUND'S SCORECARD, from the pause menu (2026-12-03, Matt: yes to "scorecard and map in the
   *  pause menu"): every hole of this round, its par, and what was scored so far; the card from the
   *  result screen, with the to-par line. Closes back to the hole. */
  _showScorecard() {
    const el = document.createElement('div');
    el.className = 'gf-result gf-scorecard';
    el.innerHTML = `
      <div class="gf-result__card gf-panel gf-result__card--sc">
        <button type="button" class="gf-result__x" data-role="sc-close" aria-label="${esc(t('back'))}">&times;</button>
        <div class="gf-result__name">${esc(t(`course_${this.course.id}`))}</div>
        ${this._cardTableHTML()}
      </div>`;
    this.rootEl.appendChild(el);
    const close = () => el.remove();
    this._on(el.querySelector('[data-role="sc-close"]'), 'click', close);
    this._on(el, 'click', (ev) => { if (ev.target === el) close(); });
  }

  /** LEAVING A ROUND ASKS FIRST. The quit button sits top-left, in the corner a thumb reaches for
   *  first, and it used to drop straight back to the setup screen - one tap, no prompt, and the
   *  round gone. There is no resume and `_recordRound` writes nothing until the round is complete,
   *  so on the seventeenth hole of an eighteen that is the whole round. The hub's own back pill
   *  was fixed the same night (`isInProgress` above); this is the other door out, and it was still
   *  open. A practice hole still leaves instantly: there is nothing to lose.
   *
   *  `before` is run just ahead of the setup screen, so the result card can hand in its own
   *  teardown and stay put if the player changes their mind. */
  _quit(before) {
    const leave = () => {
      if (before) before();
      // THE TUTORIAL IS NOT A COURSE, so leaving it has to put `this.course` back before the setup
      // screen reads it - otherwise the course picker opens on a course that is not in `COURSES`
      // and the chips have nothing highlighted.
      if (this.tutorialRun) { this._leaveTutorial(); return; }
      // A PRACTICE HOLE GOES BACK TO THE PRACTICE LIST (2026-12-04, the screen test-play agent), not setup.
      if (!this.mp && this.roundId === 'practice') {
        this._xlLeave(); this._setMpBack(null); this._stopLoop(); this.hole = null;   // what _renderSetup clears
        this._renderHoleSelect(); return;
      }
      this._renderSetup(this.mp ? 'online' : undefined);
    };
    if (!this._roundAtStake()) { leave(); return; }
    const el = document.createElement('div');
    el.className = 'gf-result';
    el.innerHTML = `
      <div class="gf-result__card gf-panel">
        <button type="button" class="gf-result__x" data-role="q-no" aria-label="${esc(t('quit_no'))}">&times;</button>
        <div class="gf-result__name">${esc(t('quit_title'))}</div>
        <div class="gf-result__sub">${esc(t('quit_body'))}</div>
        <div class="gf-actions">
          <button type="button" class="gf-btn" data-role="q-no"><span>${esc(t('quit_no'))}</span></button>
          <button type="button" class="gf-btn" data-role="q-yes"><span>${esc(t('quit_yes'))}</span></button>
        </div>
      </div>`;
    this.rootEl.appendChild(el);
    for (const b of el.querySelectorAll('[data-role="q-no"]')) this._on(b, 'click', () => el.remove());
    this._on(el.querySelector('[data-role="q-yes"]'), 'click', () => { el.remove(); leave(); });
  }
}

let instance = null;

export function init(container) {
  // The stylesheet's arrival is a RE-MEASURE, not just a repaint - see `ensureCSS`. The instance is
  // read at callback time, so a mount torn down before the sheet lands re-fits nothing.
  ensureCSS(() => { if (instance && !instance.destroyed) instance._fit(); });
  if (instance) instance.destroy();
  instance = new GolfGame(container);
  exposeSeam('__gfTest', instance);   // test-visual.mjs's PLAY probe
}
export function destroy() {
  if (instance) { instance.destroy(); instance = null; }
  if (typeof window !== 'undefined') delete window.__gfTest;
}
export function isInProgress() { return instance ? instance.isInProgress() : false; }
/** The hub's back (button or the phone's swipe): one online screen back, if one is up. */
export function back() { return !!(instance && instance.back()); }
/** The hub's "Leave?", bug sheet, or sideways cover is over the game: no swing runs on under it. */
export function onCovered() { if (instance) instance.cancelLiveSwing(); }
export function onSideways(on) { if (on && instance) instance.cancelLiveSwing(); }
export default { init, destroy, isInProgress, back };
