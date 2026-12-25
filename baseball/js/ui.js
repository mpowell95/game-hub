// baseball/js/ui.js - phase 3 (BB-3): the real play screen. Quick Play only: pick a league, play a
// full three-inning game against one CPU team, batting and pitching both real, through the actual
// engine (`js/engine/`). No career, no stats recording, no leaderboard - see baseball/CLAUDE.md.
//
// Module contract (docs/BUILDING-A-GAME.md, "Part 1 - Building a game"): init/destroy/isInProgress.

import { DEV_SEAMS } from '../../js/seams.js';
import { makeT } from '../../js/i18n.js';
import { onViewportResize } from '../../js/viewport.js';
import { isDevProfile } from '../../js/challenge/hooks.js';
import { loadProfile } from '../../js/profile-store.js';
import { loadStats } from '../../js/game-stats.js';
import { STRINGS } from './strings.js';

import * as SETTINGS from './engine/settings.js';
import { Game } from './engine/game.js';
import { CpuPitcher, CpuBatter } from './engine/agents.js';
import { makeLeague, makePlayerTeam } from './engine/teams.js';
import { flyPitch, breakOffsetFor } from './engine/pitch.js';
// R14 (docs/BASEBALL-3D-BUILD.md section 9): the Quick Play skill-point budget - see build.js's
// own header for why this is a separate pure module rather than more code in ui.js.
import { budgetFor, capFor, scalePreset, clampBuild, randomBuild, adjust, canAdjust } from './build.js';
import { fenceFtAt, battedApexFt } from './engine/outcomes.js';
// Playtest 1 batch 4b: the live play's own geometry (where the nine stand, the base path), so the
// drawing stands everyone exactly where the engine played them from.
import { fielderSpots, pathPoint } from './engine/liveplay.js';
import {
  engineToWorld, zoneRectFt, zoneCornersFt, projectToCanvas,
  ZONE, BATTER_BOX, RUBBER, CATCHER, UMPIRE, FIGURE_HEIGHT_FT,
  // R3 (docs/BASEBALL-3D-BUILD.md section 9): the fielders' own spots and the runners' base paths.
  fielderWorld, FIELDER_FACING_RAD, basePositions, runnerPath,
  // Playtest 1 batch 3 (docs/HANDOFF-BASEBALL-PLAYTEST-1.md): the two dugouts, the intro/half-
  // inning swap's own entrance points for every actor-walk beat.
  DUGOUT_POS,
  // R4: the ball's own real-world size, for the fire trail's discs (a fraction of the ball's OWN
  // projected radius, never a literal pixel count - baseball.css's own header on why nothing here
  // hardcodes a screen size).
  // R7 (item 3): the pitcher camera's own ball pixel floor, so the fire trail's discs stay
  // proportionate to the ball they trail rather than sized off its true (near-invisible) radius.
  BALL_RADIUS_FT, BALL_MIN_PX,
} from './field.js';
import { drawRingState, RING_D } from './ring.js';
// stage 4 (docs/BASEBALL-3D-BUILD.md section 3.6): the 3D actor layer. Loaded eagerly, not lazily -
// unlike Boggle's dictionary, this is the PRIMARY visual for the live play screen, not an optional
// extra, so there is no "first play only" moment to defer it past; ui.js itself is only requested
// when Baseball actually mounts, so this import costs nothing before that.
import {
  Actors, BATTER_FACING_RAD, PITCHER_FACING_RAD, CATCHER_FACING_RAD, UMPIRE_FACING_RAD,
  FIELDER_ROLES, RUNNER_ROLES,
} from './actors.js';
// R15-B (docs/BASEBALL-3D-BUILD.md section 9, "R15"): the career screens. `engine/career.js` is
// the rules (pure, headless-tested by test-baseball-career.mjs); `career-io.js` is the one door to
// `js/career-store.js`/`js/game-stats.js` this game uses for a career's writes. ui.js never
// imports either of those two directly - see career-io.js's own header.
import {
  startSeason, nextGame, startGame as careerStartGame, checkpoint, finishGame, spend,
  gameStatsFromEvents, resumeGame, playerTeamFor, leagueTeams, playerSideFor, seasonRecord,
  standingsFor, seasonGames,
  spendLocked,
} from './engine/career.js';
import {
  loadCareer, startCareer, saveCheckpoint, saveAtBat, saveGameEnd, saveCareerState,
  recordGameResult, retire as retireCareerIO, installLifecycle, uninstallLifecycle,
  careerSyncHealth, HEALTH_PULLING, HEALTH_OFFLINE_LOCAL, HEALTH_FORK,
  compactEvents, logBaseballPlay,
} from './career-io.js';
/** The player's profile name, safe inside innerHTML. */
const meText = () => t('you').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const t = makeT(STRINGS);

/** Idempotently ensure this module's stylesheets are on the page (hub or standalone) - the hub
 *  shell does not preload a game's own CSS, same as every other in-hub module (escoba/js/ui.js's
 *  own ensureStylesheet is the reference). css/ui.css is `.gh-*` primitives (segmented control,
 *  buttons) this screen's setup/end-modal chrome is built on. */
function ensureCSS() {
  const want = [
    { href: new URL('../../css/ui.css', import.meta.url).href },
    { href: new URL('../css/baseball.css', import.meta.url).href },
  ];
  for (const { href } of want) {
    const present = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href);
    if (present) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
}

// ---------------------------------------------------------------------------------------------
// R14 (docs/BASEBALL-3D-BUILD.md section 9): the Quick Play build, stored on `gamehub.baseball.v1`'s
// own `quickPlay` field - read-modify-write, per root CLAUDE.md's hard rule, since this key's
// `career` field (js/career-store.js's CAREER_LOCAL_FIELD) is written from elsewhere and must
// never be clobbered by a whole-key replace.
const QP_KEY = 'gamehub.baseball.v1';
const QP_FIELD = 'quickPlay';

function readQPRoot() {
  try { return JSON.parse(localStorage.getItem(QP_KEY) || 'null') || {}; } catch { return {}; }
}
function writeQPField(field) {
  try {
    const root = readQPRoot();
    root[QP_FIELD] = field;
    localStorage.setItem(QP_KEY, JSON.stringify(root));
    return true;
  } catch (err) {
    console.error('[baseball] could not write the quickPlay build', err);
    return false;
  }
}

// The two-letter tags under the player chip's six digits (setup screen) - identical in both
// languages on purpose, the same convention `sb_b`/`sb_s`/`sb_o` and `widget_1b`/`2b`/`3b` already
// use for a stable short code that is not itself a translated word.
const SKILL_SHORT = { hitAcc: 'HA', hitPow: 'HP', hitSpd: 'HS', pitchSpd: 'PS', pitchAcc: 'PA', pitchSpin: 'PN' };
// Object.keys() on a plain-string-key literal preserves insertion order (settings.js's own
// declaration order) - the seven named presets, in the 4x2 grid's own reading order.
const PRESET_ORDER = Object.keys(SETTINGS.PRESETS);

// ---------------------------------------------------------------------------------------------
// Fixed geometry (the handoff's own table). Nothing here may move between batting and pitching -
// only labels/contents change.
const HUD_H = 48;
const STRIP_H = 108;
const CONTROL_H = 172;
const FIELD_FLOOR_FRAC = 0.28;

const BETWEEN_MS = SETTINGS.FEEL.ui.betweenMs;
const WINDUP_MS = SETTINGS.FEEL.ui.windupMs;
const RESULT_MS = SETTINGS.FEEL.ui.resultMs;

// STAGE 7 (docs/BASEBALL-3D-BUILD.md section 7): the flow beats added around a ball in play and a
// delivery's own end. Presentation durations, not tuned engine feel - they sit beside FEEL.ui's
// numbers rather than inside them because SETTINGS.js is out of scope for this stage (see the
// doc's own "never touch baseball/js/engine/" rule).
const CONTACT_HOLD_MS = 400;   // the plate view holds after contact before the cut to the overhead
// R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10"): FLIGHT_MS stopped being a constant. Matt, on
// v871: "When I make contact, it immediately says 'out'... Hitting a homerun is like 0.25 seconds
// from swinging to it landing. The ball should move at like a relatively realistic speed through
// the air and on the ground" - the old 900ms was the SAME whether the ball travelled 40ft or
// 420ft. `_flightMsFor(battedKind, distanceFt)` (below) replaces it: a fly/line/popup's own hang
// time from its apex, a grounder's own roll time from a decelerating start, both measured against
// the spec's own worked examples - see that function's own header and its record in
// baseball/CLAUDE.md, "R10", for the derivation and the measured numbers.
const FLIGHT_MS_MIN = 800;   // the spec's own clamp - nothing shorter, even a foot-long dribbler
const FLIGHT_MS_MAX = 5500;  // nor longer, even a towering popup
// R10 item 3: "the marker hold is the settle" - the FLOOR the landing marker stays up once the
// outcome word appears, extended (never shortened) to cover the last runner's own real arrival if
// he is still running when it would otherwise end - see `_settleAtBat`'s and
// `_animateBattedBall`'s own headers (`holdMs`).
const MARKER_HOLD_MS = 800;
// Playtest 1: how long the big OUT stays over the field (Matt: "about a second").
const BIG_OUT_MS = 1000;
// Playtest 1 batch 3 (docs/HANDOFF-BASEBALL-PLAYTEST-1.md): the game-flow animations. Every one is
// DURATION-first, not speed-first - the intro and the half-inning swap put several actors of very
// different real dugout-to-position distances through `_animateActorTo` at once and want them
// arriving together, never each at its own pace off a shared ft/s constant. Target for the whole
// pre-game intro, Matt's own words: "short... 5-6s, I have not set a number" - the four beats below
// sum to INTRO_FIELDER_RUN_MS + INTRO_BATTER_WALK_MS + PLAY_BALL_MS = 4.9s.
const INTRO_FIELDER_RUN_MS = 2800;   // the fielding team's own run-out, every fielder concurrently
const INTRO_BATTER_WALK_MS = 1100;   // the first batter's own walk to the box
const PLAY_BALL_MS = 1000;           // the umpire's "PLAY BALL!" hold
// The batter-change beat (item 4): one Walk leg each way, a short beat between them so "the batter
// walks back" and "the next batter walks up" read as two things, not one blurred cut.
const BATTER_WALK_LEG_MS = 900;
const BATTER_WALK_GAP_MS = 150;
// The half-inning jog swap (item 5): one Run/Walk leg off, one leg on - see `_playHalfInningSwap`.
const HALF_SWAP_JOG_MS = 1200;
// R10 item 2: "for an out, after a throw beat of about a second to first" - a GROUND ball out
// only, between the ball reaching the fielder and the Out word appearing. The spec's own number.
const THROW_BEAT_MS = 1000;
const PITCHER_RETURN_MS = 400; // ball-crosses-plate -> actors.toSet() (both the CPU's pitch and the human's own)
// R1 (docs/BASEBALL-3D-BUILD.md section 9): the first wind-up used to wait for `plate.webp` to
// DECODE. There is no picture any more, so it waits for the scene's own first rendered frame
// (`actors.firstFrame()`) instead - the same guarantee, against the thing that replaced it: a
// delivery must never run under an empty field.
const FIRST_FRAME_CAP_MS = 3000;
// R1: the pitch's own flight in the world. It leaves the pitcher's real hand and ends at the zone
// plane; these two shape it.
//   SAG_FT - a parabola through both endpoints lies ABOVE its own chord, which is what a thrown
//   ball actually does: it leaves the hand rising against the straight line and drops into the
//   zone faster and faster. 0.8 ft of it peaks 0.2 ft over the chord at mid-flight - enough to
//   read as a throw at the batting camera's scale, small enough that the ball still crosses
//   exactly where the engine says it does (the v843 rule, which nothing here may break).
//   The zone's own centre height is where a pitch ends laterally and vertically; the engine has no
//   vertical aim yet (that is R2), so every pitch crosses at the middle of the zone, as it did.
const PITCH_SAG_FT = 0.8;
// The batted ball's apex constants (R1/R2/R5/R10) live in engine/settings.js now, and the formula
// in engine/outcomes.js `battedApexFt` (playtest 1: the engine reads the ball's height at the wall
// from the same arc this file draws).
// R10: the grounder's own roll, decelerating from a stopped-ball start speed - solved against the
// spec's own two worked examples (a 40ft dribbler under a second, a 150ft grounder about 2.7s):
// d = v0*t - 0.5*a*t^2. GROUND_ROLL_DECEL_FT_S2 = 3.3 gives 150ft -> 2.70s (the spec's own number,
// to the hundredth) and 40ft -> 0.68s (comfortably under a second) - baseball/CLAUDE.md's R10
// entry has the derivation in full.
const GROUND_ROLL_V0_FT_S = 60;
const GROUND_ROLL_DECEL_FT_S2 = 3.3;
// R1: the strike zone is drawn by projecting its real world rectangle. On the BATTING camera that
// is about 50 px wide on a 393 px band, which is legible.
// R8 (docs/BASEBALL-3D-BUILD.md section 9, "R8", item 2): on the PITCHING camera it used to project
// to 9 px (a 72 ft-away rectangle seen through the old fov-50 lens), which is not legible - so the
// drawn box there was scaled up to a fraction of the canvas width, `PITCHING_ZONE_MIN_W_FRAC`
// (deleted with this stage). The real fix was the CAMERA, not the drawing: `CAMERAS.pitcher`
// (field.js) is now a long lens that reads the true box at 8-13% of the band's own height without
// any scaling at all - see that constant's own header for the measured numbers and why the box
// and the batter/pitcher figure ratio cannot both be pushed further toward the spec's "about
// half"/"about 30-50%" prose at once. `_zoneMap('pitching')` now returns `k = 1`.
// R4 (docs/BASEBALL-3D-BUILD.md section 9): "the batting box reads bigger" - the drawn zone box
// and both cursors on the BATTING camera, scaled about the box's own centre by this factor
// (51px -> ~82px wide, the spec's own numbers). The ball is NEVER scaled: it is a real sphere
// positioned in world feet by `_actorBallAt`/`_pitchWorldPoint`, never routed through this
// zone-unit map at all, so there is nothing here that could scale it.
const BATTING_ZONE_SCALE = 1.6;

// R4 (docs/BASEBALL-3D-BUILD.md section 9): the fire trail. Presentation only, 2-D overlay,
// skipped entirely under reduced motion (`_reducedMotion()`). Drawn over the pitch's OWN last 40%
// (frac >= FIRE_TRAIL_FROM_FRAC) when `pitchResult.isStrike` - known at release, both for the
// CPU's pitch and the human's own (`flyPitch` returns it before either flight animation starts).
const FIRE_TRAIL_FROM_FRAC = 0.6;
const FIRE_TRAIL_DISCS = 7;
const FIRE_TRAIL_STEP_FRAC = 0.05; // how far apart the discs sit along the path, in flight-fraction
// Contact burst: 12 lines radiating from the contact point, 18 to 40px, 250ms, white to gold.
const CONTACT_BURST_MS = 250;
const CONTACT_BURST_LINES = 12;
const CONTACT_BURST_R0 = 18;
const CONTACT_BURST_R1 = 40;
// HOME RUN word + confetti. The word's own 0.6->1.0 scale-in is a pure CSS keyframe
// (`bb-homerun-scale`, baseball.css - 300ms, the spec's own number); confetti falls for this long
// once triggered (cut short, cleanly, whenever `_returnToPlate()` hides the element first - no
// engine/timing change here, the spec's own rule, just an animation whose full length may not
// always be seen).
const CONFETTI_MS = 2000;
const CONFETTI_COUNT = 40;
const CONFETTI_COLORS = ['#ffce3a', '#E0532F', '#1F5FA8', '#178A7A', '#ffffff', '#ff9a2e'];

// STAGE 8 (docs/BASEBALL-3D-BUILD.md section 8, row 3): Matt, on v859: "you can't see where the
// ball goes" applied to the PLATE view too - the 3D ball vanished the instant it crossed, so a
// take (a called ball/strike) never showed WHERE it crossed relative to the zone, only the big word
// after the fact. The ball now HOLDS at its crossing point for this long before hiding - long
// enough to read against the zone rectangle, short enough to stay inside the beat's own budget
// (`_contactHold` below still takes the ball over immediately on a ball IN PLAY, per its own
// header). Orchestrator's review of the live probe: the verdict (and the big word) lands about
// 250 ms AFTER the crossing (`decideSwing`'s own take timeout), so a 600 ms hold left the ball
// and the word together for ~350 ms - the ball now stays exactly as long as the word does
// (RESULT_MS), so what the word says and where the ball sits are readable in the same look.
const CROSSING_HOLD_MS = RESULT_MS;

// R3/R10 (docs/BASEBALL-3D-BUILD.md section 9): fielders, runners, the chase, and the diamond
// widget. R10 removed the fixed RUN_WINDOW_MS every runner used to be squeezed into ("speed up ALL
// movers uniformly" if the play would not otherwise fit 2000ms) - Matt, v871: "The whole thing is
// too fast too, it's like I'm speed playing." Every runner now runs at his own real speed
// (`_animateRunners`'s own header), and `_settleAtBat` holds the play open (extends the landing
// marker's own MARKER_HOLD_MS) until the slowest one finishes, rather than compressing him to fit
// a fixed window. A WALK still runs concurrently with its own beat, unaffected - it was never
// squeezed in the first place (a forced runner's own 45ft at half speed is 3.33s, comfortably
// inside RESULT_MS + BETWEEN_MS already, and a walk has no cutaway to extend).
const RUNNER_SPEED_FT_S = 27;             // the spec's own number: 90 ft in 3.33 s
const WALK_RUNNER_SPEED_FT_S = RUNNER_SPEED_FT_S / 2; // "the forced runners walk... half speed"
const FIELDER_SPEED_FT_S = 27;
// R10 ship-review follow-up (2026-09-21): a 13.3s cutaway on every home run (the batter's own real
// 360ft trot at RUNNER_SPEED_FT_S) was too long to sit through even once the ball itself flew at a
// real, honest speed - the coordinator's own words, "the ball's 4.4s flight is right; the 360ft
// trot at 27ft/s is what pads it." Rule: on a home run ONLY, once the ball has crossed the wall
// (the same instant the HOME RUN word goes up - see `_homerCrossMs`, which both the ball's own
// `_animateBattedBall` and this mover math read so the two can never disagree), every runner still
// on the paths finishes the REST of his own run at HOMER_RUNNER_SPEEDUP x his real speed - a shown
// trot, not a real one. Everything BEFORE the crossing still runs at real RUNNER_SPEED_FT_S/
// WALK_RUNNER_SPEED_FT_S, identically to every other play; only the ground still left AFTER the
// ball is already gone gets compressed. Every other outcome (single/double/triple/out/walk) is
// untouched by this constant entirely.
const HOMER_RUNNER_SPEEDUP = 3;

// Playtest 1 batch 4b (docs/HANDOFF-BASEBALL-PLAYTEST-1.md): drawing the engine's LIVE PLAY
// (`payload.play`, liveplay.js). Presentation numbers only - every time, spot and speed that decides
// anything comes from the engine's own timeline. `_animateLivePlay` has the whole contract.
// Batch 4b: the most one frame may advance an actor walk (`_animateActorTo`), so a stalled frame
// (a first render compiling shaders) slows the walk down instead of skipping half of it.
const ACTOR_MAX_STEP_MS = 100;
const LIVE_ROLE = { P: 'pitcher', C: 'catcher', '1B': 'f1b', '2B': 'f2b', '3B': 'f3b', SS: 'fss', LF: 'flf', CF: 'fcf', RF: 'frf' };
const LIVE_RUNNER_ROLE = { '-1': 'rb', 0: 'r1', 1: 'r2', 2: 'r3' };
const LIVE_HAND_FT = 5;           // the ball's height in a fielder's hand
const LIVE_THROW_ARC = 0.03;      // a throw's apex above the straight line, feet per foot thrown
const LIVE_THROW_WINDUP_S = 0.3;  // the Throw clip's own mark (poses.js), so the arm releases on time
const LIVE_CATCH_S = 0.35;        // the Catch clip is held this long either side of a catch
const LIVE_WILD_FT_S = 30;        // a wild throw keeps rolling past its target at this speed...
const LIVE_WILD_MAX_FT = 40;      // ...for at most this far
const LIVE_OUT_HIDE_S = 0.8;      // a runner who is out stands this long, then leaves the field
const LIVE_SCORED_HIDE_S = 0.3;   // one who scored, this long after touching the plate
const LIVE_CTL_COVER_LEAD_S = 1.0; // batch 5: a player-run play's throw receiver sets off this long before it
const LIVE_BOBBLE_DROP_S = 0.35;   // batch 6: a bobbled ball falls out of the glove over this long
const FLD_PX_PER_S = 150;          // batch 6: the catch cue's ball slides this many px a second
const FLD_CUE_S = 1.1;             // ...and appears this long before the ball arrives
const LIVE_SETTLE_MS = 900;       // the held last frame once the play is over (a tap skips it)
const RUNNER_STAND_FACING_RAD = FIELDER_FACING_RAD; // facing the plate, same as every fielder

// RA (docs/BASEBALL-3D-BUILD.md section 9): STEAL, BUNT, PICKOFF - presentation only. Every rule
// these four numbers pace is decided in the engine and arrives here as an event.
const STEAL_LEAD_FT = 4;        // the spec's own lead: how far off the bag an ARMED runner stands
// The steal's own run. It has to finish inside RESULT_MS (the beat the verdict word already holds
// for), because the next pitch's wind-up starts at the end of that beat and a runner still sliding
// into second while the pitcher is delivering is two plays at once. 700 ms covers 90 ft at a
// sprint; the runner is started at the crossing (when the engine tells us) rather than at release,
// which is the one place this presentation is honestly behind the play - see `_animateSteal`.
const STEAL_RUN_MS = 700;
// The pickoff's whole beat: 1.5 s, the spec's number, spent as `Pickoff`'s own 0.5 s clip with the
// ball leaving the hand at its 0.3 s mark and flying to the bag over PICKOFF_BALL_MS, then the
// verdict word for whatever is left.
const PICKOFF_BEAT_MS = 1500;
const PICKOFF_BALL_MS = 400;
const PICKOFF_MARK_MS = 300;

// ---------------------------------------------------------------------------------------------
// R2 (docs/BASEBALL-3D-BUILD.md section 9): THE CONTROLS.
//
// THE WIND-UP'S OWN MARK. Tap PITCH once and the delivery plays; the aim is whatever the 2-D pad
// reads at this point in it, which is also where the ball leaves the hand. The reference game's
// drag window is ~0.6 s (docs/BASEBALL-REFERENCE-B9.md, pitching step 3); 700 ms is that, rounded
// to leave a beat for a thumb that starts moving on the tap rather than before it.
const PITCH_DRAG_MS = 700;
// How far the 2-D pad's travel reaches, in zone units, per state. Pitching reaches further than
// the zone on purpose - a pitch you MEANT to throw off the plate is a real pitch - and slightly
// less vertically than laterally, because the zone itself is taller than it is wide in units of
// feet and the two would otherwise feel differently geared. Batting is square: the cursor is a
// circle and a circle that travelled further one way than the other would lie about itself.
const PAD_TRAVEL = {
  pitching: { x: 1.6, y: 1.4 },
  batting: { x: 1.5, y: 1.5 },
};
// R8 (docs/BASEBALL-3D-BUILD.md section 9, "R8", item 1): Matt, on the recording: "When I move
// left, it goes right" - while PITCHING only. `this.cursor` IS the engine's own aim (`aim: {x: s.
// cursor.x, y: s.cursor.y}`, unchanged - the engine's +x is still the first-base side, always),
// and the zone box/cursors draw correctly on BOTH cameras because they are real world points
// projected through whichever camera is live (world +x draws screen-RIGHT on the batter camera,
// which looks toward -z, and screen-LEFT on the pitcher camera, which looks toward +z - that
// flip is physics, not a bug, and nothing here may "fix" it). The bug was one layer up: the PAD
// itself is a flat screen-space square with no camera of its own, and it mapped a rightward drag
// straight to +cursor.x regardless of state - correct for batting (screen-right IS world +x
// there), backwards for pitching (screen-right has to BECOME world -x, so the pitcher camera
// still draws it on the right). One sign, applied only to x (the pad's y axis never crossed a
// camera flip - both cameras have +y up on screen), applied identically in both directions
// (finger -> cursor here, cursor -> marker in `_paintPadMarker`) so the marker always shows where
// the finger actually is.
const PAD_X_SIGN = { pitching: -1, batting: 1 };
// A press that moves less than this many CSS px is a TAP, not a drag - and a tap on the pad
// cycles (the pitch type while pitching, the batting mode while batting) instead of flinging the
// cursor to wherever the thumb landed. The reference game's left button does exactly this.
const PAD_TAP_SLOP_PX = 8;
// R8 (docs/BASEBALL-3D-BUILD.md section 9, "R8", item 3): Matt, on the R7 square: "26 px of thin
// red line on brown dirt... Matt could not see it." Replaced with a FILLED disc, in zone units -
// the radius, the same "half a size" shape every other size constant in this file uses. Measured
// (node, the real batting camera against the batting-state field band AFTER R8 shrinks the strip
// - 393x553, not the old 393x429): 0.4 gives a measured 41.7 px diameter on the narrower (x) axis
// and 50.6 px on the taller (y) axis - clear of the probe's own 36 px floor with real margin, close
// to the spec's own "about 40 px" without being so large it fights the CONTACT circle (0.55 radius)
// drawn over it.
const TARGET_MARKER_R = 0.4;
// An eephus is lobbed: `BREAK_OFFSET.eephus.hump` arcs the drawn ball this far ABOVE the straight
// line at mid-flight before it drops to its own (low) crossing point. Presentation only - the
// engine never sees it, exactly like `pitchBendFrac`.
const EEPHUS_HUMP_UNITS = 0.5;

// R1: the figures' on-screen sizes are no longer fractions of a picture at all. Every figure is
// FIGURE_HEIGHT_FT (6 ft) tall in the world and the camera decides how big that is on screen, so
// NEAR_BATTER_HEIGHT_FRAC/MOUND_PITCHER_HEIGHT_FRAC are gone with the picture they were measured
// off. field.js's CAMERAS comment carries the sizes those numbers used to set by hand.

const LEAGUE_ORDER = SETTINGS.LEAGUES;
/** The league's center-field fence, in feet, from the same FIELD table the game plays on - the
 *  ONE number the Quick Play picker shows beside each league. Matt (2026-09-15): the five-segment
 *  picker "reads as a difficulty menu", and baseball is tier-blind by the doc's own lock; a
 *  ballpark distance reframes the choice as a PLACE, not a level. No shapes, no tier words. */
function fenceCenterFt(league) {
  const f = SETTINGS.FIELD[league] || SETTINGS.FIELD.majors;
  return Math.round(f.fenceFt.center);
}

let root = null;

export default { init, destroy, isInProgress };

export function init(el) {
  // Idempotency guard: a container already holding a live instance (e.g. init() called twice
  // before the first destroy(), such as a fast double-tap on the launcher tile) must not stack a
  // second .bb-root on top of the first - a real device screenshot showed exactly that ghosting
  // (a stale, differently-sized control band showing through the current one).
  if (el._bbInstance) el._bbInstance.destroy();
  root = el;
  const game = new BaseballPlayScreen(el);
  root._bbInstance = game;
}

export function destroy() {
  if (root && root._bbInstance) root._bbInstance.destroy();
  if (root) root.innerHTML = '';
  root = null;
}

/** BB-3b commit 6: `true` while a Quick Play game is actually being played (the `play` screen,
 *  game not yet decided) - `false` on setup and once the end modal is up, since leaving from
 *  either of those loses nothing. This is the hub's OWN question (`requestLeave()` in `js/hub.js`)
 *  - answering it honestly is what makes the hub's leave dialog fire from the back pill instead of
 *  silently dropping an in-progress game with no warning at all, which is what a permanent `false`
 *  did. Career autosave (so a force-quit game could actually be resumed) is still phase 4 - this
 *  only makes losing one ASK first, the same bar `isInProgress()`'s own doc contract sets. */
export function isInProgress() {
  const g = root && root._bbInstance;
  return !!(g && g.screen === 'play' && g.game && g.game.winner == null && !g.game.aborted);
}

// ---------------------------------------------------------------------------------------------

function randPick(arr, rand = Math.random) { return arr[Math.floor(rand() * arr.length)]; }

// Doc section 9 / open item 12, closed 2026-09-23 (Matt approved the list): 40 team names, one per
// (league, style). A CPU team's `name` is its generator key (`little-balanced`), never shown.
// Little League = sponsors, High School = small towns, College = made-up schools, Minors = smaller
// cities, Majors = the 8 cities the doc's parks are modelled on. Proper nouns, NOT translated (open
// item 15). The SHORT name (the last word) is what the in-game scoreboard shows, where the full
// name does not fit (Matt, 2026-09-23); every other screen shows the full name.
const TEAM_NAMES = {
  little: {
    sluggers: "Big Al's Hardware Hammers", smallBall: 'Mini Mart Minnows', patient: 'Sit Tight Dental Molars',
    flamethrowers: 'Hot Wok Kitchen Chilis', junkballers: 'Ace Salvage Yard Junkers', shifters: 'Two Guys Moving Co. Movers',
    balanced: "Tony's Pizza Pepperonis", aces: 'Top Card Games Aces',
  },
  highschool: {
    sluggers: 'Iron Ridge Miners', smallBall: 'Pine Hollow Chipmunks', patient: 'Stillwater Herons',
    flamethrowers: 'Cinder Creek Firebirds', junkballers: 'Crooked Fork Coyotes', shifters: 'Drifton Dust Devils',
    balanced: 'Maple Grove Mustangs', aces: 'Highcrest Hawks',
  },
  college: {
    sluggers: 'Big Sky State Bison', smallBall: 'Wren College Wrens', patient: 'Grayson University Tortoises',
    flamethrowers: 'Sunbelt State Scorchers', junkballers: 'Mudville A&M Mudcats', shifters: 'Tidewater College Crabs',
    balanced: 'Midland State Rangers', aces: 'Kingsbury College Kings',
  },
  minors: {
    sluggers: 'Omaha Stockyard Bulls', smallBall: 'Boise Spuds', patient: 'Fargo Ice Fishermen',
    flamethrowers: 'Tucson Sidewinders', junkballers: 'Toledo Tin Cans', shifters: 'Wichita Whirlwinds',
    balanced: 'Des Moines Hog Callers', aces: 'Reno High Rollers',
  },
  majors: {
    sluggers: 'New York Skyscrapers', smallBall: 'Denver Jackrabbits', patient: 'San Francisco Fog',
    flamethrowers: 'Houston Rocketeers', junkballers: 'Detroit Gearheads', shifters: 'Chicago Windmakers',
    balanced: 'Boston Harbormasters', aces: 'Los Angeles Stars',
  },
};
function teamDisplayName(styleId, league, fallback) {
  return (TEAM_NAMES[league] && TEAM_NAMES[league][styleId]) || fallback || '?';
}
function teamShortName(styleId, league, fallback) {
  const full = TEAM_NAMES[league] && TEAM_NAMES[league][styleId];
  return full ? full.split(' ').pop() : (fallback || '?');
}

// Ship review (Matt, 2026-09-22: "use trophies for gold silver and bronze - not just the colors"):
// one inline SVG cup per tier. The tiers differ in more than hue (root CLAUDE.md, colorblind-safe):
// Gold is the tallest cup and carries a star, Silver a band, Bronze the smallest plain cup, and every
// one sits over its own name. An unwon trophy renders as a grey silhouette (CSS), a won one in metal.
const TROPHY_METAL = {
  1: { fill: '#c67b3b', dark: '#7a4a1e', light: '#e9a86a' },
  2: { fill: '#c3c9d2', dark: '#6e7681', light: '#eef1f5' },
  3: { fill: '#e8b923', dark: '#a67c00', light: '#fff0a6' },
};
function trophySVG(tier) {
  const m = TROPHY_METAL[tier] || TROPHY_METAL[1];
  const cupTop = tier === 3 ? 8 : tier === 2 ? 12 : 16;      // Gold tallest, Bronze shortest
  const mark = tier === 3
    ? `<polygon points="32,15 34.4,20.4 40.2,21 35.9,25 37.1,30.8 32,27.9 26.9,30.8 28.1,25 23.8,21 29.6,20.4" fill="${m.dark}"/>`
    : tier === 2 ? `<rect x="21" y="21" width="22" height="4" rx="2" fill="${m.dark}"/>` : '';
  return `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
    <path d="M12 ${cupTop + 6} h-4 a6 6 0 0 0 0 12 h6" fill="none" stroke="${m.dark}" stroke-width="3"/>
    <path d="M52 ${cupTop + 6} h4 a6 6 0 0 1 0 12 h-6" fill="none" stroke="${m.dark}" stroke-width="3"/>
    <path d="M18 ${cupTop} h28 v${34 - cupTop} a14 14 0 0 1 -28 0 z" fill="${m.fill}" stroke="${m.dark}" stroke-width="2.5"/>
    <path d="M22 ${cupTop + 4} v${28 - cupTop} a10 10 0 0 0 4 8" fill="none" stroke="${m.light}" stroke-width="2.5" stroke-linecap="round"/>
    ${mark}
    <rect x="29" y="46" width="6" height="7" fill="${m.dark}"/>
    <rect x="19" y="52" width="26" height="6" rx="2" fill="${m.fill}" stroke="${m.dark}" stroke-width="2"/>
  </svg>`;
}


class BaseballPlayScreen {
  constructor(container) {
    this.container = container;
    this.destroyed = false;
    this.screen = 'setup'; // setup | play | end
    this.league = LEAGUE_ORDER[0]; // Quick Play opens on Little League (the ladder's first rung), never mid-ladder

    // R18 (docs/BASEBALL-3D-BUILD.md section 9): Career is the landing tab. Matt, on the shipped
    // R15-B default: "My landing page is still quick play." Quick Play is one tap away, and a
    // resumable in-progress career game still wins the race in `_loadCareerAsync` below (it only
    // ever MOVES the tab to Career, so defaulting here to Career already is a no-op for that case).
    this.tab = 'career'; // 'career' | 'quickPlay'
    this._tabChosenByPlayer = false; // true once the player has tapped a tab themselves this session
    this.career = null;         // { doc, state, health } | null, once loaded
    this.careerLoaded = false;  // true once the first loadCareer() attempt has settled
    this.careerGame = false;    // true while `this.game` is a CAREER game, not Quick Play
    this.careerMeta = null;     // the {kind, idx, opponentIndex, home, seed} of the live career game
    this.playerSide = 'away';   // which engine side the human plays - always 'away' in Quick Play,
                                 // 'home' or 'away' in a career (playerSideFor(meta))
    this._loadCareerAsync();
    // Found wrong against the real file while wiring the stage 1 dev screen (docs/BASEBALL-3D-BUILD.md
    // section 3.7): this called `isDevProfile()` with no argument, so it could never match a real
    // profile name and the Frames panel (and now the 3D preview inside it) was unreachable for
    // anyone, dev names included. Every other caller in the repo passes the loaded profile's own
    // name (skeeball/js/ui.js, golf/js/ui.js, js/hub.js) - matched here. `__bbDevForce` is a
    // test-only seam, the same shape as skeeball's `__skTest`/yahtzee's `__yzTest`, for a headless
    // screenshot that cannot know Matt's real secret name.
    let profName = '';
    try { profName = (loadProfile()?.name || '').trim(); } catch { /* stay non-dev */ }
    this.dev = isDevProfile(profName) || !!globalThis.__bbDevForce;

    // R14 (docs/BASEBALL-3D-BUILD.md section 9): the Quick Play build - loaded once here, budgeted
    // for whatever league the setup screen opens on (`this.league`, just set above).
    this.quickPlay = this._loadQuickPlay();
    if (this.quickPlay.league !== this.league) this._recomputeBuildForLeague();
    // Deliberately BEFORE `_startGame`'s own `window.__bbTest` write below, and merged onto it
    // rather than replacing it - `setBuild` has to exist from the SETUP screen (a probe drives the
    // build before tapping Play), while `forceHalf`/`noScatter`/`putOnFirst` only make sense once
    // `this.game` exists.
    if (this.dev) {
      window.__bbTest = window.__bbTest || {};
      window.__bbTest.setBuild = (build) => {
        if (!build || typeof build !== 'object') return null;
        const next = Object.assign({}, this.quickPlay);
        if (build.presetId) next.presetId = build.presetId;
        if (build.hand === 'L' || build.hand === 'R') next.hand = build.hand;
        if (build.skills && typeof build.skills === 'object') {
          const skills = {};
          for (const id of SETTINGS.SKILL_IDS) {
            skills[id] = Number.isFinite(build.skills[id]) ? build.skills[id] : (this.quickPlay.skills[id] || 0);
          }
          next.skills = skills;
        }
        next.league = this.league;
        next.updatedAt = Date.now();
        this.quickPlay = next;
        this._saveQuickPlay();
        if (this.screen === 'setup') this._paintPlayerChip();
        else if (this.screen === 'player') this._renderPlayer();
        return this.quickPlay;
      };
      // R15-B item 5: the career dev seams, merged onto the same object - never replacing it.
      // `careerState()` is read-only; `newCareerNow`/`scriptSeason` are async because every real
      // write in career-io.js is (loadCareer/startCareer/push), and a probe awaits them.
      window.__bbTest.careerState = () => (this.career ? this.career.state : null);
      window.__bbTest.newCareerNow = (build) => this._devStartCareer(build);
      window.__bbTest.scriptSeason = (results) => this._devScriptSeason(results);
    }
    installLifecycle();

    // STAGE 4 (docs/BASEBALL-3D-BUILD.md section 3.6): the 3D actor layer starts loading here, at
    // MOUNT (the setup screen), not at _startGame - a player who spends a few seconds picking a
    // league gets that time for free against the model fetch. `this.actors.canvas` lives detached
    // from the document until _renderPlay() reparents it into the real field-wrap (a DOM node can
    // be built and even rendered into off-tree; only initGL()'s WebGL context needs the canvas to
    // exist, which it does the moment `new Actors()` creates it).
    // STAGE 5 (docs/BASEBALL-3D-BUILD.md section 3.10): there is no sprite path to fall back to any
    // more, so `initGL()` returning false or `load()` rejecting sets `_actorsFailed` instead of
    // silently carrying on - `_renderLoadError()` is what the Play button shows for it (see
    // `_initActors3D`'s own header). Every place in this file that used to branch on a live-vs-
    // sprite flag now just calls `this.actors` directly: by the time any of them can run,
    // `_startGame` has already been reached, which is only possible past the Play click's own
    // `_actorsFailed` check, so `this.actors` is guaranteed live there.
    this._actorsHost = document.createElement('div');
    this.actors = null;
    this._actorsSettled = true;
    this._actorsFailed = false;
    this._actorsReadyPromise = null;
    this._initActors3D();

    // THE CUTAWAY FLAG (docs/BASEBALL-3D-BUILD.md section 7, row 6): true for the WHOLE overhead
    // cutaway (contact hold through the landing-marker hold), cleared only by `_returnToPlate()`.
    // `_drawStaticField()` is a no-op while it is set, whoever calls it - see that function's own
    // guard. Matt: a slider touch during the cutaway redrew the plate view underneath and re-showed
    // the 3D layer over the overhead picture; v858 fixed one call path, this flag closes all of them
    // at once, structurally, rather than needing every future caller to remember to check.
    // R1: the same flag, guarding the same thing one layer down - the cutaway is a CAMERA now
    // (`chaseCam`), so what must not happen on an input redraw is the batter/pitcher camera coming
    // back over a ball still in flight.
    this._cutawayUp = false;

    // R3: the defense's current shift (from the 'atBatStart' event, additive) - what `_syncFielders`
    // rotates the outfielders by; the runner roles' own standing state, so `_syncBaseRunners` only
    // ever calls `idle()`/`hide()` on a REAL change instead of restarting the loop every redraw; and
    // the set of roles `_animateRunners` currently owns, so `_syncBaseRunners` never fights it mid-run.
    this._currentShiftDeg = 0;
    this._runnerStanding = { r1: null, r2: null, r3: null };
    this._runnersInMotion = null;
    this._chasingFielderRole = null;
    // R6 (docs/BASEBALL-3D-BUILD.md section 9, "R6"): true only for the exact window a REAL 'rb'
    // mover is running (`_animateRunners` set it, this play has a batter-runner). `_syncActors`
    // (below, via `_syncBatterRunner`) hides 'rb' on every redraw whenever this is false - so a
    // batter-runner can never outlive his own play, no matter how `_returnToPlate()` or the next
    // at-bat races against his own animation loop. See `_syncBatterRunner`'s own header for the
    // exact bug this closes.
    this._rbActive = false;

    ensureCSS();

    // Golf's own reference pattern (golf/js/ui.js's `_fitInsets`): the hub's floating immersive
    // back pill is `position: absolute` OVER this game, not reserving layout space for it, and
    // `.bb-root` is itself `position: fixed`, which ignores `.hub-main-immersive`'s own top
    // padding entirely (that padding only helps a normally-flowed root). So the HUD's top
    // clearance has to be measured against the pill directly, every fit, or it collides with the
    // status bar and the pill exactly as a real-device screenshot showed on 2026-09-14.
    this.inHub = !!container.closest('.hub-game');

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'bb-root';
    container.appendChild(this.rootEl);

    this.offViewport = onViewportResize(() => this._fit());
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this._fit());
      this.ro.observe(container);
      if (container.parentElement) this.ro.observe(container.parentElement);
    }
    // STAGE 4: a backgrounded tab pauses the actor layer's own render loop (never a leaked RAF
    // while nothing is visible) and resumes it on return, same shape as the resize/fit call this
    // listener already made.
    this._onVis = () => {
      if (document.visibilityState === 'visible') {
        this._fit();
        // R1: there is only one layer now (the scene IS the field), so a return to the tab always
        // resumes it - the cutaway no longer hides anything, it moves the camera.
        if (this.actors) this.actors.resume();
      } else if (this.actors) {
        this.actors.pause();
      }
    };
    document.addEventListener('visibilitychange', this._onVis);

    // Rapid-tap cure (Hill Climb's own fix, root CLAUDE.md's Part 0 "iOS rapid-tap cure"): block
    // the double-tap select gesture at the source rather than fight it after the fact.
    this._onSelectStart = (e) => e.preventDefault();
    this.rootEl.addEventListener('selectstart', this._onSelectStart);
    this.rootEl.addEventListener('contextmenu', (e) => e.preventDefault());

    this._renderSetup();
    this._fit();
    requestAnimationFrame(() => this._fit());
  }

  /** STAGE 4: start the 3D model loading the moment Baseball mounts (the setup screen), per
   *  docs/BASEBALL-3D-BUILD.md section 3.6's own "Loading" bullet. `this._actorsSettled` gates the
   *  setup screen's Play button (`_renderSetup`/`_updatePlayButtonState`) - true the instant there
   *  is nothing left to wait for, whichever way it went.
   *  STAGE 5: there is no sprite path to fall back to any more. `initGL()` returning false (no
   *  WebGL context at all - a permanent, hardware-level fact) or `load()` rejecting (WebGL works
   *  but the fetch/parse of player.glb failed) both set `_actorsFailed` instead of silently
   *  carrying on - the Play click checks it and shows `_renderLoadError()` in place of starting a
   *  game with nothing to draw its two figures. */
  _initActors3D() {
    this._actorsFailed = false;
    try {
      const a = new Actors(this._actorsHost);
      if (!a.initGL()) {
        this.actors = null;
        this._actorsSettled = true;
        this._actorsFailed = true;
        return;
      }
      this.actors = a;
      this._actorsSettled = false;
      // `globalThis.__bbModelUrlOverride` is a test-only seam (same shape as `_open3DCheck`'s own
      // `__bbDevModelUrl`) for forcing a load failure from outside the app - a genuinely bad path
      // that a service-worker interception can't quietly rescue, unlike a Playwright route abort
      // on the real model URL, which the cache-first REST tier can already be holding.
      const modelUrl = globalThis.__bbModelUrlOverride || new URL('../models/player.glb', import.meta.url).href;
      this._actorsReadyPromise = a.load(modelUrl)
        .catch((e) => {
          console.warn('baseball 3D: player.glb failed to load', e);
          this._actorsFailed = true;
          if (this.actors) { this.actors.dispose(); this.actors = null; }
        })
        .then(() => {
          this._actorsSettled = true;
          // R1: build the stadium and compile its shaders HERE, at mount, not on the Play tap -
          // see `Actors.warm()` for the 227 ms this moves off the critical path. The league can
          // still be changed on the setup screen, so `_renderPlay` rebuilds if it has.
          if (this.actors) {
            this.actors.buildField(this._fenceFt(), this.league);
            this._fieldLeague = this._fieldKey();
            this.actors.warm();
          }
          this._updatePlayButtonState();
        });
    } catch (e) {
      console.warn('baseball 3D: actor layer unavailable', e);
      this.actors = null;
      this._actorsSettled = true;
      this._actorsFailed = true;
    }
  }

  /** The setup screen's Play button, kept in sync with `_actorsSettled` without a full
   *  `_renderSetup()` (which would also reset the league selection mid-load). A no-op once the
   *  screen has moved on (`_renderSetup` calls this once up front; the load promise's own
   *  `.then()` calls it again later, possibly after Play). */
  _updatePlayButtonState() {
    if (this.destroyed || this.screen !== 'setup') return;
    const btn = this.rootEl && this.rootEl.querySelector('[data-act="play"]');
    if (!btn) return;
    btn.textContent = this._actorsSettled ? t('setup_play') : t('load_model');
    if (this._actorsSettled) btn.removeAttribute('aria-disabled'); else btn.setAttribute('aria-disabled', 'true');
  }

  /** STAGE 5 (docs/BASEBALL-3D-BUILD.md section 3.6's own "Loading" bullet, boggle/js/ui.js's
   *  `renderLoadError()` pattern): shown in place of the setup screen when the Play tap finds
   *  `_actorsFailed` true, so a failed model load is a real, translated screen with a way back in
   *  rather than a play screen with a blank field where two figures should be (docs/BUILDING-A-GAME.md
   *  Part 0, "if you paint before the data has arrived, name the path back to the truth"). Retry
   *  disposes whatever the failed attempt left behind and starts a fresh load. */
  _renderLoadError() {
    if (this.destroyed || !this.rootEl) return;
    this.rootEl.innerHTML = `
      <div class="bb-setup bb-load-error">
        <p class="bb-load-error-msg">${t('load_error')}</p>
        <button type="button" class="gh-btn gh-btn--primary" data-act="retry">${t('retry')}</button>
      </div>`;
    this.rootEl.querySelector('[data-act="retry"]').addEventListener('click', () => {
      if (this.destroyed) return;
      if (this.actors) { this.actors.dispose(); this.actors = null; }
      this._initActors3D();
      this._renderSetup();
    });
  }

  destroy() {
    // R2: the wind-up's own sample timer (`decidePitch`) - a screen torn down mid-delivery must
    // not fire a pitch into a dead DOM.
    if (this._pitchDragTimer) { clearTimeout(this._pitchDragTimer); this._pitchDragTimer = null; }
    // a Quick Play game left unfinished (the hub, a closed screen): its play so far, private log only
    if (this._qp && this._qp.game && this._qp.game.winner == null) this._logQuickPlay('left');
    this.destroyed = true;
    // R2: release a batting turn that is still waiting for its READY tap (see decideSwing).
    if (this._pendingReady) this._pendingReady();
    if (this.offViewport) this.offViewport();
    if (this.ro) this.ro.disconnect();
    document.removeEventListener('visibilitychange', this._onVis);
    if (this._onWindowPointerUp) window.removeEventListener('pointerup', this._onWindowPointerUp);
    if (this._rafBall) cancelAnimationFrame(this._rafBall);
    if (this._liveRaf) cancelAnimationFrame(this._liveRaf);
    if (this._pitchRaf) cancelAnimationFrame(this._pitchRaf);
    if (this._flightRaf) cancelAnimationFrame(this._flightRaf);
    if (this._contactRaf) cancelAnimationFrame(this._contactRaf);
    // STAGE 8 row 4: the marker hold is a rAF loop now (it redraws the pulse ring), not a bare
    // setTimeout - `_markerTimer` is gone, `_markerRaf` is what a mid-hold destroy must cancel.
    if (this._markerRaf) cancelAnimationFrame(this._markerRaf);
    if (this._crossingHideTimer) clearTimeout(this._crossingHideTimer);
    if (this._pitcherReturnTimer) clearTimeout(this._pitcherReturnTimer);
    // R3: the runner and fielder-chase loops (docs/BASEBALL-3D-BUILD.md section 9) - both rAF
    // loops that can be mid-flight exactly like the ball's own, and both need the same guard.
    if (this._runnersRaf) cancelAnimationFrame(this._runnersRaf);
    if (this._fielderRaf) cancelAnimationFrame(this._fielderRaf);
    // RA: the steal's run and the pickoff's throw, both rAF loops that can be mid-flight, plus the
    // widget's own hold timer - the same guard every other loop on this screen already has.
    if (this._stealRaf) cancelAnimationFrame(this._stealRaf);
    if (this._pickoffRaf) cancelAnimationFrame(this._pickoffRaf);
    if (this._stealWidgetTimer) clearTimeout(this._stealWidgetTimer);
    // batch 2: a held bunt's own release listener lives on `document`, not this screen's root -
    // a teardown mid-hold must remove it or it leaks for the life of the tab.
    this._endBuntHold();
    if (this.actors) { this.actors.dispose(); this.actors = null; }
    if (this._popTimer) clearTimeout(this._popTimer);
    if (this._bigOutTimer) clearTimeout(this._bigOutTimer);
    if (this._bigOutTap && this.rootEl) this.rootEl.removeEventListener('pointerdown', this._bigOutTap, true);
    if (this._safeAreaProbe) { this._safeAreaProbe.remove(); this._safeAreaProbe = null; }
    if (this._devActors) { this._devActors.dispose(); this._devActors = null; }
    if (this.gameAbort) this.gameAbort();
    uninstallLifecycle();
  }

  _fit() {
    if (this.destroyed || !this.rootEl) return;
    this._fitInsets();
    const el = this.rootEl;
    el.style.height = '';
    const rect = el.getBoundingClientRect();
    const vh = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0);
    const top = rect.top;
    let h = Math.max(320, Math.round(vh - top));
    el.style.height = h + 'px';
    if (this._sizeCanvas) this._sizeCanvas();
  }

  /** Measure the hub's own floating immersive back pill (`.hub-back`) and reserve exactly enough
   *  top clearance to clear it - golf's own `_fitInsets` pattern. Because `.bb-root` is `position:
   *  fixed`, `.hub-main-immersive`'s CSS padding never reaches it, so this has to be a real
   *  measurement rather than a hardcoded constant: absent, hidden or clear of us, the pad is 0. */
  _fitInsets() {
    if (!this.rootEl) return;
    const r = this.rootEl.getBoundingClientRect();
    let pad = 0;
    if (this.inHub) {
      const back = document.querySelector('.hub-back');
      if (back && back.offsetParent !== null) {
        const b = back.getBoundingClientRect();
        if (b.bottom > r.top && b.right > r.left && b.left < r.right) pad = Math.ceil(b.bottom - r.top) + 6;
      }
    } else {
      // Standalone: no hub chrome to clear, but the device's own status bar/notch still needs
      // clearance. env(safe-area-inset-top) can't be read directly in JS, so it's measured off a
      // one-off probe element - the same trick because a CSS-only padding here would double-count
      // against the hub-back measurement above on devices where both apply.
      if (!this._safeAreaProbe) {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding-top:env(safe-area-inset-top, 0px);pointer-events:none;visibility:hidden;';
        document.body.appendChild(probe);
        this._safeAreaProbe = probe;
      }
      pad = Math.ceil(parseFloat(getComputedStyle(this._safeAreaProbe).paddingTop) || 0);
    }
    this.rootEl.style.setProperty('--bb-top-pad', Math.max(0, pad) + 'px');
  }

  // ------------------------------------------------------------ R14: the Quick Play build ----
  /** `gamehub.baseball.v1`'s `quickPlay` field, sanitized: unrecognized/missing skill ids read as
   *  0, an unrecognized hand reads as 'R', a missing/malformed record is a fresh default (the
   *  first named preset, scaled to this screen's own opening league). Never throws on bad data -
   *  a corrupt quickPlay field must never crash the setup screen (the same "readers try/catch"
   *  rule the shared profile follows). */
  _loadQuickPlay() {
    const stored = readQPRoot()[QP_FIELD];
    const makeDefault = () => {
      const presetId = PRESET_ORDER[0];
      const budget = budgetFor(this.league);
      const cap = capFor(this.league);
      return { presetId, hand: 'R', skills: scalePreset(SETTINGS.PRESETS[presetId], budget, cap), league: this.league, updatedAt: Date.now() };
    };
    if (!stored || typeof stored !== 'object' || !stored.skills || typeof stored.skills !== 'object') return makeDefault();
    const skills = {};
    for (const id of SETTINGS.SKILL_IDS) {
      const v = stored.skills[id];
      skills[id] = Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
    }
    return {
      presetId: typeof stored.presetId === 'string' ? stored.presetId : PRESET_ORDER[0],
      hand: stored.hand === 'L' || stored.hand === 'R' ? stored.hand : 'R',
      skills,
      league: typeof stored.league === 'string' ? stored.league : this.league,
      updatedAt: Number.isFinite(stored.updatedAt) ? stored.updatedAt : Date.now(),
    };
  }

  _saveQuickPlay() { writeQPField(this.quickPlay); }

  /** Called on the initial load and on every league tap: `presetId === 'random'` re-rolls a fresh
   *  random build at the new budget/cap; a named preset (`SETTINGS.PRESETS[presetId]`) is rescaled
   *  from that preset's own row; anything else (`'custom'`, or a hand-tuned build with no exact
   *  preset name any more) is clamped in place - trimmed and repaired to the new budget/cap, never
   *  re-derived from scratch. */
  _recomputeBuildForLeague() {
    const budget = budgetFor(this.league);
    const cap = capFor(this.league);
    const qp = this.quickPlay;
    let skills;
    if (qp.presetId === 'random') skills = randomBuild(budget, cap);
    else if (SETTINGS.PRESETS[qp.presetId]) skills = scalePreset(SETTINGS.PRESETS[qp.presetId], budget, cap);
    else skills = clampBuild(qp.skills, budget, cap);
    this.quickPlay = Object.assign({}, qp, { skills, league: this.league, updatedAt: Date.now() });
    this._saveQuickPlay();
  }

  /** `bb.hand` from the stats store (`js/game-stats.js`'s `setBaseballHand`, written by a career,
   *  R15) - `null` while no career has recorded a hand yet. Quick Play only ever READS this; it
   *  never calls `setBaseballHand` itself (spec's own rule). */
  _lockedHand() {
    try {
      const st = loadStats();
      const h = st && st.games && st.games.baseball && st.games.baseball.bb && st.games.baseball.bb.hand;
      return h && (h.v === 'L' || h.v === 'R') ? h.v : null;
    } catch { return null; }
  }

  /** The hand this screen actually plays with: the locked career hand once one exists, otherwise
   *  the player's own free Quick Play choice. */
  _effectiveHand() { return this._lockedHand() || this.quickPlay.hand || 'R'; }

  /** The setup screen's player chip: hand, preset name, and the six values under their two-letter
   *  tags (`SKILL_SHORT`). Returns inner HTML only, so both the initial `_renderSetup()` markup and
   *  a league-tap repaint (`_paintPlayerChip`) build it from the one function. */
  _playerChipInnerHTML() {
    const qp = this.quickPlay;
    const hand = this._effectiveHand();
    // R18: no separate "Random" label any more - a Randomize roll reads as Custom, same as any
    // other build that matches none of the three named presets (item 2).
    const presetLabel = SETTINGS.PRESETS[qp.presetId] ? t('preset_' + qp.presetId) : t('preset_custom');
    const digits = SETTINGS.SKILL_IDS.map((id) => `<span class="bb-pcd"><b>${SKILL_SHORT[id]}</b>${qp.skills[id] || 0}</span>`).join('');
    return `
      <div class="bb-playerchip-top"><span>${t('hand_' + hand.toLowerCase())}</span><span>${presetLabel}</span></div>
      <div class="bb-playerchip-digits">${digits}</div>`;
  }

  _paintPlayerChip() {
    const el = this.rootEl && this.rootEl.querySelector('[data-act="player"]');
    if (el) el.innerHTML = this._playerChipInnerHTML();
  }

  // ------------------------------------------------------------------------------- R15-B: career
  /** `loadCareer()` (career-io.js): local copy first, then a short remote pull. Kicked off from the
   *  constructor so the Career tab is never the reason a device waits - a load that turns up
   *  nothing (or turns up a career with no game in progress) leaves Quick Play's own default tab
   *  alone. A RESUMABLE game is the one case worth landing on automatically: a player who force-
   *  closed mid-game, or a device that simply hasn't opened the hub since, should see career home
   *  and its Resume button rather than Quick Play - but only if they have not already tapped a tab
   *  for themselves this session (`_tabChosenByPlayer`), so this can never yank the screen out from
   *  under a deliberate choice. */
  async _loadCareerAsync() {
    try {
      this.career = await loadCareer();
    } catch (err) {
      console.error('[baseball] loadCareer threw', err);
      this.career = null;
    }
    if (this.destroyed) return;
    this.careerLoaded = true;
    if (this.career && this.career.state.game && !this._tabChosenByPlayer && this.tab === 'quickPlay') {
      this.tab = 'career';
    }
    if (this.screen === 'setup') this._renderSetup();
  }

  /** Re-reads sync health fresh (career-io.js writes it on every push/pull) and re-paints only the
   *  one line that shows it, when the career tab is the one on screen. */
  _refreshCareerHealth() {
    if (this.screen === 'setup' && this.tab === 'career' && this.rootEl) {
      const el = this.rootEl.querySelector('[data-role="careersync"]');
      if (el) el.innerHTML = this._careerSyncLineHTML();
    }
  }

  _careerSyncLineHTML() {
    const health = careerSyncHealth() || {};
    const words = {
      [HEALTH_PULLING]: { glyph: '↻', text: t('sync_pulling') },
      [HEALTH_OFFLINE_LOCAL]: { glyph: '⚠', text: t('sync_offline') },
      [HEALTH_FORK]: { glyph: '⚠', text: t('sync_fork') },
    };
    const w = words[health.state];
    if (!w) return ''; // doc section 15: "nothing shown when OK" (and Denied logs loudly, shows nothing)
    return `<span class="bb-sync-glyph" aria-hidden="true">${w.glyph}</span>${w.text}`;
  }

  /** Dev seam (`window.__bbTest.newCareerNow`): starts a brand-new career from a build (defaulting
   *  to the Little League start budget/cap with the first preset) and starts its first season, so
   *  the career home a probe reaches immediately has a season to show. Merged onto `this.career`
   *  the same way the real Start flow does (`_doStartCareer`). */
  async _devStartCareer(build) {
    if (!this.dev) return null;
    const budget = SETTINGS.START_POINTS_PER_SIDE, cap = SETTINGS.START_CAP;
    const b = build && typeof build === 'object' ? build : {};
    const skills = b.skills && typeof b.skills === 'object' ? b.skills : scalePreset(SETTINGS.PRESETS[PRESET_ORDER[0]], budget, cap);
    const hand = b.hand === 'L' || b.hand === 'R' ? b.hand : (this._lockedHand() || 'R');
    return this._doStartCareer({ presetId: b.presetId || PRESET_ORDER[0], hand, skills });
  }

  /** Dev seam (`window.__bbTest.scriptSeason`): plays the CURRENT regular season through
   *  `finishGame` with SCRIPTED results, no engine, exactly the shape `test-baseball-career.mjs`
   *  already exercises headlessly - this just does it against the live instance's own career so a
   *  device probe can reach the standings/playoffs/trophy screens without twelve real at-bats.
   *  `results` is an array of booleans, one per regular-season game (true = win); extra entries play
   *  the semifinal/championship once the regular season is full. Every result is a modest, plausible
   *  scoreline (never 0-0), not a real simulated game - this is a screen-reachability tool, not
   *  another simulator. */
  async _devScriptSeason(results) {
    if (!this.dev || !this.career) return null;
    let state = this.career.state;
    if (!state.season || state.season.phase === 'done') state = startSeason(state);
    const beforeUnspent = state.unspent, beforePointsLost = state.pointsLost;
    const rs = Array.isArray(results) ? results : [];
    let i = 0;
    let resolved = false, trophy = null;
    while (state.season && state.season.phase !== 'done' && i < rs.length) {
      const meta = nextGame(state);
      if (!meta) break;
      const won = !!rs[i];
      const you = won ? 5 : 2, cpu = won ? 2 : 5;
      const out = finishGame(state, { won, you, cpu, forfeit: false, meta });
      state = out.state;
      recordGameResult(out.record, () => ({ why: 'devScript', meta, you, them: cpu, won }));
      if (out.resolved) { resolved = true; trophy = out.trophy; }
      i += 1;
    }
    this.career.state = state;
    const saved = saveCareerState(state);
    if (saved) this.career.doc = saved;
    if (!this.destroyed && this.screen === 'setup' && this.tab === 'career') this._renderSetup();
    if (!this.destroyed && resolved) {
      const pointsEarned = Math.max(0, (state.unspent - beforeUnspent) + (state.pointsLost - beforePointsLost));
      this._showSeasonModal({ trophy, pointsEarned });
    }
    return state;
  }

  /** `.bb-playerchip`'s inner HTML for a CAREER build (career home's player chip, and the top of
   *  the career player screen) - hand and the six values, no preset label (a career build has no
   *  meaningful preset identity once it has been spent into). */
  _careerChipInnerHTML(state) {
    const digits = SETTINGS.SKILL_IDS.map((id) => `<span class="bb-pcd"><b>${SKILL_SHORT[id]}</b>${state.player.skills[id] || 0}</span>`).join('');
    return `
      <div class="bb-playerchip-top"><span>${t('hand_' + state.player.hand.toLowerCase())}</span>${(state.unspent | 0) > 0 ? `<span class="bb-playerchip-unspent">${t('points_left').replace('{n}', String(state.unspent | 0))}</span>` : ''}<span>${t('player_title')}</span></div>
      <div class="bb-playerchip-digits">${digits}</div>`;
  }

  /** The five-step ladder (doc section 4, [Locked]): five markers, the current rung filled with a
   *  check - never colour alone. `bestLeague` is not shown separately; the current rung IS the one
   *  that matters for "what do I play next", and the trophy shelf below already carries the
   *  per-league best. */
  _careerLadderHTML(state) {
    const cur = LEAGUE_ORDER.indexOf(state.league);
    return `<div class="bb-ladder" role="list" aria-label="${t('league_ladder')}">${
      LEAGUE_ORDER.map((lg, i) => `
        <div class="bb-ladder-step${i === cur ? ' is-current' : ''}${i < cur ? ' is-past' : ''}" role="listitem">
          <span class="bb-ladder-mark" aria-hidden="true">${i === cur ? '&#10003;' : ''}</span>
          <span class="bb-ladder-label">${t('leagueshort_' + lg)}</span>
        </div>`).join('')
    }</div>`;
  }

  /** The season line: the record so far, which game of 12, or the playoff round name. `null`
   *  season (before the first `startSeason`) reads the same as a fresh league - never reached by a
   *  real player (Start always starts season 1) but kept honest for the dev seam. */
  _careerSeasonLineHTML(state) {
    const s = state.season;
    if (!s) return t('season_new');
    const rec = seasonRecord(state);
    const recordText = t('season_record').replace('{w}', rec.wins).replace('{l}', rec.losses);
    let phase;
    // R16: the season's OWN length, off its own snapshot - 3 games at Little League, 14 at the
    // Majors, and the frozen 12 for a season document written before R16 (THE LAW).
    if (s.phase === 'regular') phase = t('season_game').replace('{n}', String(s.results.length + 1)).replace('{of}', String(seasonGames(state)));
    else if (s.phase === 'semifinal') phase = t('season_semifinal');
    else if (s.phase === 'championship') phase = t(s.league === 'majors' ? 'season_world_series' : 'season_championship');
    else phase = t('season_done');
    return `${recordText} &middot; ${phase}`;
  }

  /** The next opponent's name and home/away, or nothing once the season is done and waiting on the
   *  player to start the next one. */
  _careerOpponentHTML(state) {
    if (!state.season || state.season.phase === 'done') return '';
    const meta = nextGame(state);
    if (!meta) return '';
    const teams = leagueTeams(state);
    const opp = teams[meta.opponentIndex];
    const where = meta.home ? t('home_game') : t('away_game');
    // Doc item 11: a Majors game names the park it is played at (proper noun, not translated).
    const s = state.season;
    const parkId = (s.parks && opp) ? SETTINGS.parkFor(s.league, !!meta.home, opp.styleId) : 'default';
    const park = SETTINGS.PARKS[parkId] && SETTINGS.PARKS[parkId].name;
    return `${t('vs_team').replace('{team}', opp ? teamDisplayName(opp.styleId, state.season.league, opp.name) : '?')} &middot; ${where}${park ? ` &middot; ${park}` : ''}`;
  }

  /** The standings table, the player's own row marked (never colour alone - a glyph, not just the
   *  accent fill every row already gets from `.bb-league-row`-style selection). One column, in
   *  `standingsFor`'s own order. It was two columns (ranks 1-5, 6-9) until the real team names
   *  landed (2026-09-23): a half-width column cut most of them off. */
  _careerStandingsHTML(state) {
    if (!state.season) return '';
    const rows = standingsFor(state);
    const rowHTML = (r, i) => `
      <div class="bb-standing-row${r.isPlayer ? ' is-you' : ''}">
        <span class="bb-standing-rank">${i + 1}</span>
        <span class="bb-standing-name">${r.isPlayer ? `<span class="bb-check" aria-hidden="true">&#10003;</span>${meText()}` : teamDisplayName(r.styleId, state.season.league, r.id)}</span>
        <span class="bb-standing-rec">${r.wins}-${r.losses}</span>
      </div>`;
    // 2026-09-23 (team names): ONE column at every league. The full names ("Grayson University
    // Tortoises") were cut off in a 110px half-column at 360 wide; nine rows fit one screen.
    return `<div class="bb-standings"><div class="bb-standings-col">${rows.map((r, i) => rowHTML(r, i)).join('')}</div></div>`;
  }

  /** The trophy shelf: Bronze a circle, Silver a triangle, Gold a diamond - filled when won for
   *  THIS league, outline otherwise (doc's own shapes, root CLAUDE.md's colorblind palette). Reads
   *  `bestTrophyByLeague[state.league]`, the current rung's own best, not the career's all-time
   *  best (a Majors Gold does not make Little League's shelf light up). */
  _careerTrophyHTML(state) {
    const best = Number(state.bestTrophyByLeague[state.league]) || 0;
    const shapes = [
      { n: 1, cls: 'bronze', key: 'trophy_bronze' },
      { n: 2, cls: 'silver', key: 'trophy_silver' },
      { n: 3, cls: 'gold', key: 'trophy_gold' },
    ];
    // Doc item 10 (Matt, 2026-09-23): in the Majors the Gold cup carries the World Series title count.
    const titles = state.league === 'majors' ? Number(state.wsTitles) || 0 : 0;
    const label = (s) => (s.n === 3 && titles > 0 ? `${t(s.key)} &times;${titles}` : t(s.key));
    return `<div class="bb-trophies">${shapes.map((s) => `
      <div class="bb-trophy bb-trophy--${s.cls}${best >= s.n ? ' is-won' : ''}" title="${t(s.key)}">
        <span class="bb-trophy-shape" aria-hidden="true">${trophySVG(s.n)}</span>
        <span class="bb-trophy-label">${label(s)}</span>
      </div>`).join('')}</div>`;
  }

  /** What the career home's ONE primary button says and does: Resume (a saved mid-game), Play next
   *  game (a season in progress or none started yet), or Start a career (no career at all). */
  _careerPrimaryLabel() {
    if (!this.career) return t('start_career');
    if (this.career.state.game) return t('resume_game');
    return t('play_next');
  }

  async _onCareerPrimary() {
    if (!this.career) { this._openPlayerScreen('careerStart'); return; }
    if (this.career.state.game) { this._resumeCareerGame(); return; }
    let state = this.career.state;
    if (!state.season || state.season.phase === 'done') {
      state = startSeason(state);
      this.career.state = state;
      const saved = saveCareerState(state);
      if (saved) this.career.doc = saved;
    }
    const meta = nextGame(state);
    if (!meta) return; // should not happen once a season is in progress
    this._startCareerGame(meta, null);
  }

  _resumeCareerGame() {
    const state = this.career.state;
    if (!state.game) return;
    this._startCareerGame(state.game.meta, state.game.snap);
  }

  /** Opens the player screen in one of its two career flavors. 'careerStart' seeds
   *  `this._careerStartBuild` once, on the very first open (a re-open after Randomize/etc. keeps
   *  what is there, same as Quick Play's `this.quickPlay` persisting across screen visits). */
  _openPlayerScreen(mode) {
    if (mode === 'careerStart' && !this._careerStartBuild) {
      const league = LEAGUE_ORDER[0]; // R15-A: a career always starts at Little League
      const budget = budgetFor(league), cap = capFor(league);
      const presetId = PRESET_ORDER[0];
      this._careerStartBuild = {
        presetId, hand: this._lockedHand() || 'R',
        skills: scalePreset(SETTINGS.PRESETS[presetId], budget, cap),
      };
    }
    this._renderPlayer(mode);
  }

  /** The Start button on the career player screen: mints the career (career-io.js's
   *  `startCareer`, which also stamps `bb.hand` once and bumps `careersStarted`), starts season 1
   *  right away (a career always has a season in progress or just resolved, never neither), and
   *  lands back on career home. */
  async _doStartCareer(build) {
    if (!build) return null;
    const res = await startCareer({ hand: build.hand, presetId: build.presetId, skills: build.skills, now: Date.now() });
    if (!res) { console.error('[baseball] startCareer failed; staying on the player screen'); return null; }
    const state = startSeason(res.state);
    const saved = saveCareerState(state);
    this.career = { doc: saved || res.doc, state, health: careerSyncHealth() };
    this._careerStartBuild = null;
    this.careerLoaded = true;
    this.tab = 'career';
    this.screen = 'setup';
    if (!this.destroyed) { this._renderSetup(); this._fit(); }
    return this.career.state;
  }

  /** R18 item 4: the first-season block, career start mode only, between the skills and the
   *  buttons. Fragments only, no sentence, no explanation (Matt: "EXTREMELY SHORT AND CONCISE").
   *  Every number is read from `SETTINGS.SEASON`/`POINTS.little`/`CAPS.little` - never typed here -
   *  so a future tuning pass to the Little League economy can never leave this block stale. A
   *  career always starts at `LEAGUE_ORDER[0]` (Little League), so this never reads any other
   *  league's row. */
  _firstSeasonBlockHTML() {
    const league = LEAGUE_ORDER[0];
    const games = SETTINGS.gamesForLeague(league);
    const teams = SETTINGS.slotsForLeague(league).length + 1; // the CPU slots plus the player
    const rounds = SETTINGS.SEASON.playoffRounds
      .map((r) => (r === 'championship' ? t('first_season_final') : t('season_' + r)))
      .join(' · ');
    const pts = SETTINGS.POINTS[league];
    const cap = SETTINGS.CAPS[league];
    return `
      <div class="bb-first-season">
        <div class="bb-fs-title">${t('first_season_title').replace('{league}', t('league_' + league))}</div>
        <div class="bb-fs-line">${t('first_season_games').replace('{games}', String(games)).replace('{teams}', String(teams))}</div>
        <div class="bb-fs-line">${rounds}</div>
        <div class="bb-fs-line">${t('first_season_points')
          .replace('{win}', String(pts.win)).replace('{loss}', String(pts.loss))
          .replace('{bronze}', String(pts.bronze)).replace('{silver}', String(pts.silver)).replace('{gold}', String(pts.gold))}</div>
        <div class="bb-fs-line">${t('first_season_cap').replace('{cap}', String(cap))}</div>
      </div>`;
  }

  // -------------------------------------------------------------------------- player screen ----
  /** R14 item 1, extended by R15-B item 1 and R18 items 2-4: hand, the preset chip row (the three
   *  named presets plus Custom when nothing matches), two skill columns with the first-season
   *  block below them in career-start mode, and Randomize/Done at the bottom. Fits one phone
   *  screen at both heights in both hosts, nothing scrolls (`.bb-player-topspacer` clears the
   *  hub's floating back pill the same way `.bb-play`'s own top spacer does). Full re-render on
   *  every tap - a handful of DOM nodes, no animation, the same pattern `_renderSetup` already
   *  uses for its league rows.
   *
   *  `mode` is one of:
   *    'quickPlay'   - R14/R18: Balanced/Hitter/Pitcher plus Custom, Randomize, a minus AND a plus
   *                    per skill, a per-SIDE points-left pill (hitting/pitching budgets, `build.js`).
   *    'careerStart' - the same controls, budgeted at Little League's own start budget/cap
   *                    (`budgetFor('little')`/`capFor('little')`, the doc's own 15/15, cap 10),
   *                    building `this._careerStartBuild` rather than `this.quickPlay`. The button
   *                    reads Start and calls `startCareer`.
   *    'careerSpend' - an EXISTING career's `unspent` pool: no minus, no Randomize, no presets, the
   *                    hand is always the career's own fixed hand, ONE points-left pill (the pool,
   *                    not per-side), and a plus calls `spend(state, id)` through a save. */
  _renderPlayer(mode) {
    if (this.destroyed || !this.rootEl) return;
    this.screen = 'player';
    this.playerScreenMode = mode || this.playerScreenMode || 'quickPlay';
    const m = this.playerScreenMode;
    const careerState = m === 'careerSpend' && this.career ? this.career.state : null;
    const spendLockedNow = !!(careerState && spendLocked(careerState));
    if (m === 'careerSpend' && !careerState) { this.playerScreenMode = 'quickPlay'; return this._renderPlayer('quickPlay'); }

    const build = m === 'quickPlay' ? this.quickPlay : m === 'careerStart' ? this._careerStartBuild : { skills: careerState.player.skills };
    const budget = m === 'careerSpend' ? null : budgetFor(m === 'careerStart' ? LEAGUE_ORDER[0] : this.league);
    const cap = m === 'careerSpend' ? careerState.cap : capFor(m === 'careerStart' ? LEAGUE_ORDER[0] : this.league);
    const hand = m === 'careerSpend' ? careerState.player.hand : build.hand;
    const lockedHand = m === 'careerSpend' ? hand : this._lockedHand();
    const presetsEnabled = m !== 'careerSpend';
    const minusEnabled = m !== 'careerSpend';
    const randomizeEnabled = m !== 'careerSpend';

    const handHTML = lockedHand
      ? `<div class="bb-hand-locked"><span class="bb-check" aria-hidden="true">&#10003;</span>${t('hand_' + lockedHand.toLowerCase())}</div>`
      : ['L', 'R'].map((h) => {
        const sel = hand === h;
        return `<button type="button" class="bb-hand-btn" data-act="hand" data-hand="${h}" aria-pressed="${sel}">${sel ? '<span class="bb-check" aria-hidden="true">&#10003;</span>' : ''}${t('hand_' + h.toLowerCase())}</button>`;
      }).join('');

    // R18 item 2: the three named presets are always shown, always tappable; Custom is a fourth
    // chip that appears only while the build matches none of them (a Randomize roll, or a
    // hand-tuned plus/minus), and is never itself something to tap.
    const isNamedPreset = PRESET_ORDER.includes(build.presetId);
    const presetChipsHTML = !presetsEnabled ? '' : PRESET_ORDER.map((pid) => {
      const sel = build.presetId === pid;
      return `<button type="button" class="bb-preset-chip" data-act="preset" data-preset="${pid}" aria-pressed="${sel}">${sel ? '<span class="bb-check" aria-hidden="true">&#10003;</span> ' : ''}${t('preset_' + pid)}</button>`;
    }).join('') + (isNamedPreset ? '' : `<div class="bb-preset-chip bb-preset-chip--custom" aria-pressed="true"><span class="bb-check" aria-hidden="true">&#10003;</span> ${t('preset_custom')}</div>`);

    const skillRowHTML = (id) => {
      const val = build.skills[id] || 0;
      const canMinus = minusEnabled && canAdjust(build.skills, id, -1, budget, cap);
      const canPlus = m === 'careerSpend' ? (!spendLockedNow && careerState.unspent > 0 && val < cap) : canAdjust(build.skills, id, 1, budget, cap);
      const cells = Array.from({ length: cap }, (_, i) => `<span class="bb-seg-cell${i < val ? ' is-filled' : ''}"></span>`).join('');
      const label = t('skill_' + id);
      return `
        <div class="bb-skill-row">
          <div class="bb-skill-row-top"><span class="bb-skill-label">${label}</span><span class="bb-skill-num">${val}</span></div>
          <div class="bb-skill-row-bar">
            ${minusEnabled ? `<button type="button" class="bb-skill-btn" data-act="minus" data-skill="${id}" aria-label="${label} -1"${canMinus ? '' : ' aria-disabled="true"'}>&minus;</button>` : ''}
            <div class="bb-skill-segbar" aria-hidden="true">${cells}</div>
            <button type="button" class="bb-skill-btn" data-act="plus" data-skill="${id}" aria-label="${label} +1"${canPlus ? '' : ' aria-disabled="true"'}>+</button>
          </div>
        </div>`;
    };

    const pointsLeft = (n) => t('points_left').replace('{n}', String(n));
    // R19: in a league whose points are spent between seasons, the pill says so instead of offering them.
    const singlePillHTML = m === 'careerSpend' ? `<div class="bb-points-pill bb-points-pill--single">${pointsLeft(careerState.unspent)}${spendLockedNow ? ` · ${t('spend_after_season')}` : ''}</div>` : '';
    const hitLeft = m === 'careerSpend' ? null : budget - SETTINGS.HIT_SKILL_IDS.reduce((s, id) => s + (build.skills[id] || 0), 0);
    const pitchLeft = m === 'careerSpend' ? null : budget - SETTINGS.PITCH_SKILL_IDS.reduce((s, id) => s + (build.skills[id] || 0), 0);
    // R18 item 3: the points-left pill sits BESIDE its column header, not stacked below it - one
    // less row of vertical space spent per column.
    const colHeadHTML = (label, left) => `
      <div class="bb-skill-col-head-row">
        <span class="bb-skill-col-head">${label}</span>
        ${m === 'careerSpend' ? '' : `<span class="bb-points-pill">${pointsLeft(left)}</span>`}
      </div>`;

    const doneAct = m === 'careerStart' ? 'start-career' : 'done';
    const doneLabel = m === 'careerStart' ? t('start_career') : t('done');

    this.rootEl.innerHTML = `
      <div class="bb-player">
        <div class="bb-player-topspacer"></div>
        <div class="bb-player-body">
          <h2 class="bb-player-title">${t('player_title')}</h2>
          <div class="bb-hand-row">${handHTML}</div>
          ${presetChipsHTML ? `<div class="bb-preset-block"><div class="bb-preset-label">${t('preset_heading')}</div><div class="bb-preset-grid">${presetChipsHTML}</div></div>` : ''}
          ${singlePillHTML}
          <div class="bb-skill-cols">
            <div class="bb-skill-col">
              ${colHeadHTML(t('hitting_col'), hitLeft)}
              ${SETTINGS.HIT_SKILL_IDS.map(skillRowHTML).join('')}
            </div>
            <div class="bb-skill-col">
              ${colHeadHTML(t('pitching_col'), pitchLeft)}
              ${SETTINGS.PITCH_SKILL_IDS.map(skillRowHTML).join('')}
            </div>
          </div>
          ${m === 'careerStart' ? this._firstSeasonBlockHTML() : ''}
          <div class="bb-player-actions">
            ${randomizeEnabled ? `<button type="button" class="gh-btn gh-btn--sm" data-act="randomize">${t('randomize')}</button>` : ''}
            <button type="button" class="gh-btn gh-btn--primary gh-btn--sm" data-act="${doneAct}">${doneLabel}</button>
          </div>
        </div>
      </div>`;

    this._wirePlayerEvents(m);
    this._fit();
  }

  _wirePlayerEvents(mode) {
    const root = this.rootEl;
    const m = mode || this.playerScreenMode || 'quickPlay';
    const targetBuild = () => (m === 'quickPlay' ? this.quickPlay : this._careerStartBuild);
    const setBuild = (next) => {
      if (m === 'quickPlay') { this.quickPlay = next; this._saveQuickPlay(); }
      else { this._careerStartBuild = next; }
    };
    root.querySelectorAll('[data-act="hand"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setBuild(Object.assign({}, targetBuild(), { hand: btn.dataset.hand, updatedAt: Date.now() }));
        this._renderPlayer(m);
      });
    });
    // R18 item 2: only the three named presets are ever rendered as buttons here - Custom is a
    // display-only chip (see `_renderPlayer`'s `presetChipsHTML`), so `pid` is always a real
    // `SETTINGS.PRESETS` key.
    root.querySelectorAll('[data-act="preset"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.preset;
        const league = m === 'careerStart' ? LEAGUE_ORDER[0] : this.league;
        const budget = budgetFor(league);
        const cap = capFor(league);
        const cur = targetBuild();
        const skills = scalePreset(SETTINGS.PRESETS[pid], budget, cap);
        setBuild(Object.assign({}, cur, { presetId: pid, skills, league, updatedAt: Date.now() }));
        this._renderPlayer(m);
      });
    });
    root.querySelectorAll('[data-act="minus"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const id = btn.dataset.skill;
        const league = m === 'careerStart' ? LEAGUE_ORDER[0] : this.league;
        const budget = budgetFor(league);
        const cap = capFor(league);
        const cur = targetBuild();
        const next = adjust(cur.skills, id, -1, budget, cap);
        if (next === cur.skills) return; // refused: no visible change, no write
        setBuild(Object.assign({}, cur, { skills: next, presetId: 'custom', league, updatedAt: Date.now() }));
        this._renderPlayer(m);
      });
    });
    root.querySelectorAll('[data-act="plus"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const id = btn.dataset.skill;
        if (m === 'careerSpend') {
          if (!this.career) return;
          const next = spend(this.career.state, id);
          if (next === this.career.state) return; // refused: no visible change, no write
          this.career.state = next;
          saveCareerState(next); // fire and forget, same shape as `saveAtBat`
          this._renderPlayer(m);
          return;
        }
        const league = m === 'careerStart' ? LEAGUE_ORDER[0] : this.league;
        const budget = budgetFor(league);
        const cap = capFor(league);
        const cur = targetBuild();
        const next = adjust(cur.skills, id, 1, budget, cap);
        if (next === cur.skills) return; // refused: no visible change, no write
        // A manual tweak is no longer an exact preset (unless it happens to land back on one -
        // not worth detecting; 'custom' is honest either way).
        setBuild(Object.assign({}, cur, { skills: next, presetId: 'custom', league, updatedAt: Date.now() }));
        this._renderPlayer(m);
      });
    });
    const randBtn = root.querySelector('[data-act="randomize"]');
    if (randBtn) randBtn.addEventListener('click', () => {
      const league = m === 'careerStart' ? LEAGUE_ORDER[0] : this.league;
      const budget = budgetFor(league);
      const cap = capFor(league);
      const cur = targetBuild();
      setBuild(Object.assign({}, cur, { presetId: 'random', skills: randomBuild(budget, cap), league, updatedAt: Date.now() }));
      this._renderPlayer(m);
    });
    const doneBtn = root.querySelector('[data-act="done"]');
    if (doneBtn) doneBtn.addEventListener('click', () => {
      this.screen = 'setup';
      if (m === 'careerSpend') this.tab = 'career';
      this._renderSetup();
      this._fit();
    });
    const startBtn = root.querySelector('[data-act="start-career"]');
    if (startBtn) startBtn.addEventListener('click', async () => {
      if (this._startingCareer) return;
      this._startingCareer = true;
      startBtn.setAttribute('aria-disabled', 'true');
      try { await this._doStartCareer(this._careerStartBuild); }
      finally { this._startingCareer = false; }
    });
  }

  // -------------------------------------------------------------------------------- setup screen
  /** R15-B item 1: the setup screen now has two tabs, Career and Quick Play - the chosen one
   *  filled with a check mark (never colour alone). Quick Play is exactly R14's screen, just
   *  wrapped in its own body div; Career is new (`_careerTabHTML`). `this.tab` decides which body
   *  renders; both bodies' own event wiring is unchanged in shape from before this stage. */
  _renderSetup() {
    this.screen = 'setup';
    const tabHTML = (id, label) => `<button type="button" class="bb-tab" data-act="tab" data-tab="${id}" aria-pressed="${this.tab === id}">${this.tab === id ? '<span class="bb-check" aria-hidden="true">&#10003;</span> ' : ''}${label}</button>`;
    this.rootEl.innerHTML = `
      <div class="bb-setup">
        <div class="bb-setup-tabs" role="tablist">
          ${tabHTML('career', t('tab_career'))}
          ${tabHTML('quickPlay', t('tab_quickplay'))}
        </div>
        <div class="bb-setup-body" data-role="setupbody">
          ${this.tab === 'career' ? this._careerTabHTML() : this._quickPlayTabHTML()}
        </div>
      </div>`;
    this.rootEl.querySelectorAll('[data-act="tab"]').forEach((b) => {
      b.addEventListener('click', () => {
        this._tabChosenByPlayer = true;
        if (this.tab === b.dataset.tab) return;
        this.tab = b.dataset.tab;
        this._renderSetup();
        this._fit();
      });
    });
    if (this.tab === 'career') this._wireCareerTab(); else this._wireQuickPlayTab();
  }

  /** R14's setup body, unchanged in markup/behavior from before this stage - league list, player
   *  chip, Play button, the dev-only Tune/Frames buttons. */
  _quickPlayTabHTML() {
    return `
      <div class="bb-setup-quickplay">
        <h1 class="bb-setup-title">${t('setup_quick')}</h1>
        <div class="bb-league-list" role="radiogroup" aria-label="${t('setup_league')}">
          ${LEAGUE_ORDER.map((lg) => `
            <button type="button" class="bb-league-row" data-league="${lg}" role="radio" aria-checked="${lg === this.league}" aria-pressed="${lg === this.league}">
              <span class="bb-league-mark" aria-hidden="true"></span>
              <span class="bb-league-name">${t('league_' + lg)}</span>
              <span class="bb-league-fence">${t('setup_fence').replace('{ft}', String(fenceCenterFt(lg)))}</span>
            </button>
          `).join('')}
        </div>
        <button type="button" class="bb-playerchip" data-act="player" aria-label="${t('player_title')}">${this._playerChipInnerHTML()}</button>
        <button type="button" class="gh-btn gh-btn--primary bb-play-btn" data-act="play"${this._actorsSettled ? '' : ' aria-disabled="true"'}>${this._actorsSettled ? t('setup_play') : t('load_model')}</button>
        ${this.dev ? `<button type="button" class="bb-tune-open" data-act="tune">${t('tune_open')}</button>` : ''}
        ${this.dev ? `<button type="button" class="bb-tune-open" data-act="frames">Frames</button>` : ''}
      </div>`;
  }

  _wireQuickPlayTab() {
    this.rootEl.querySelectorAll('[data-league]').forEach((b) => {
      b.addEventListener('click', () => {
        this.league = b.dataset.league;
        this.rootEl.querySelectorAll('[data-league]').forEach((x) => {
          const sel = x === b;
          x.setAttribute('aria-checked', sel ? 'true' : 'false');
          x.setAttribute('aria-pressed', sel ? 'true' : 'false');
        });
        // R14: the build's budget/cap is per-league - a league tap rescales the current preset,
        // re-rolls a random build, or clamps a Custom one, per `_recomputeBuildForLeague`'s header.
        this._recomputeBuildForLeague();
        this._paintPlayerChip();
      });
    });
    const playerChipBtn = this.rootEl.querySelector('[data-act="player"]');
    if (playerChipBtn) playerChipBtn.addEventListener('click', () => this._renderPlayer('quickPlay'));
    // STAGE 4: the button stays a real, always-tappable <button> (never HTML `disabled`) so a
    // tap that lands during the model load isn't silently dropped - it just awaits the same
    // promise the button's own label is already counting down, then starts the game exactly as a
    // tap after loading would. `_actorsReadyPromise` is null the instant there is nothing to wait
    // for (no WebGL, or already settled), so this resolves immediately in that case.
    // STAGE 5: once settled, a failed load (`_actorsFailed`) goes to `_renderLoadError()` instead
    // of `_startGame()` - there is no sprite path left to play without the model.
    this.rootEl.querySelector('[data-act="play"]').addEventListener('click', async () => {
      if (this._actorsReadyPromise) await this._actorsReadyPromise;
      if (this.destroyed || this.screen !== 'setup') return;
      if (this._actorsFailed) { this._renderLoadError(); return; }
      this._startGame();
    });
    const tuneBtn = this.rootEl.querySelector('[data-act="tune"]');
    if (tuneBtn) tuneBtn.addEventListener('click', () => this._openTune());
    const framesBtn = this.rootEl.querySelector('[data-act="frames"]');
    if (framesBtn) framesBtn.addEventListener('click', () => this._openFrameCheck());
  }

  /** R15-B item 1: career home, or the empty "no career yet" state. Compact by necessity - nine
   *  standings rows, a five-step ladder and three trophies all have to fit beside the player chip
   *  and the primary button with nothing scrolling (root CLAUDE.md's "no game in this hub may
   *  scroll"). */
  _careerTabHTML() {
    if (!this.career) {
      return `
        <div class="bb-career bb-career--empty">
          <button type="button" class="gh-btn gh-btn--primary" data-act="start-career">${t('start_career')}</button>
        </div>`;
    }
    const state = this.career.state;
    const inProgress = !!state.game;
    return `
      <div class="bb-career">
        <button type="button" class="bb-playerchip" data-act="career-player" aria-label="${t('player_title')}">${this._careerChipInnerHTML(state)}</button>
        ${this._careerLadderHTML(state)}
        <div class="bb-career-line">${this._careerSeasonLineHTML(state)}</div>
        <div class="bb-career-line bb-career-opp">${this._careerOpponentHTML(state)}</div>
        ${this._careerStandingsHTML(state)}
        ${this._careerTrophyHTML(state)}
        <div class="bb-career-sync" data-role="careersync">${this._careerSyncLineHTML()}</div>
        <div class="bb-career-actions">
          <button type="button" class="gh-btn gh-btn--primary" data-act="career-primary">${this._careerPrimaryLabel()}</button>
          <button type="button" class="bb-retire-btn" data-act="career-retire">${inProgress ? t('forfeit') : t('retire')}</button>
        </div>
      </div>`;
  }

  _wireCareerTab() {
    const startBtn = this.rootEl.querySelector('[data-act="start-career"]');
    if (startBtn) startBtn.addEventListener('click', () => this._openPlayerScreen('careerStart'));
    const chipBtn = this.rootEl.querySelector('[data-act="career-player"]');
    if (chipBtn) chipBtn.addEventListener('click', () => this._openPlayerScreen('careerSpend'));
    const primaryBtn = this.rootEl.querySelector('[data-act="career-primary"]');
    if (primaryBtn) primaryBtn.addEventListener('click', () => this._onCareerPrimary());
    const retireBtn = this.rootEl.querySelector('[data-act="career-retire"]');
    if (retireBtn) retireBtn.addEventListener('click', () => this._onCareerRetireTap());
  }

  /** The career home's bottom button: Forfeit while a game is saved mid-play, Retire otherwise
   *  (doc section 15, [Locked]: "blocked while a game is in progress: forfeit first, then retire
   *  from career home"). Both go through a confirm modal first. */
  async _onCareerRetireTap() {
    if (!this.career) return;
    if (this.career.state.game) {
      const leave = await this._confirmForfeitModal();
      if (!leave) return;
      await this._forfeitSavedCareerGame();
    } else {
      const ok = await this._confirmRetireModal();
      if (!ok) return;
      await this._doRetireCareer();
    }
  }

  /** Forfeits a game that is SAVED (`state.game` set) but not currently being played - reached
   *  from career home, never from the play screen itself (`_forfeitLiveCareerGame` is that path).
   *  No engine involved: `finishGame` is a pure fold over `state`, so a pending game can be
   *  forfeited without ever resuming it. */
  async _forfeitSavedCareerGame() {
    const state = this.career.state;
    const meta = state.game.meta;
    const beforeUnspent = state.unspent, beforePointsLost = state.pointsLost;
    const out = finishGame(state, { won: false, you: 0, cpu: 0, forfeit: true, meta });
    this.career.state = out.state;
    recordGameResult(out.record, () => ({ why: 'forfeitSaved', meta, league: state.season && state.season.league }));
    const res = await saveGameEnd(out.state);
    if (res && res.saved) this.career.doc = res.saved;
    this.career.health = careerSyncHealth();
    if (!this.destroyed) { this._renderSetup(); this._fit(); }
    if (out.resolved && !this.destroyed) {
      const pointsEarned = Math.max(0, (out.state.unspent - beforeUnspent) + (out.state.pointsLost - beforePointsLost));
      this._showSeasonModal({ trophy: out.trophy, pointsEarned });
    }
  }

  _confirmRetireModal() {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'gh-overlay';
      overlay.innerHTML = `
        <div class="gh-modal" role="dialog" aria-modal="true">
          <p>${t('confirm_retire')}</p>
          <div class="gh-modal__actions">
            <button type="button" class="gh-btn" data-act="cancel">${t('cancel')}</button>
            <button type="button" class="gh-btn gh-btn--primary" data-act="retire">${t('retire')}</button>
          </div>
        </div>`;
      this.rootEl.appendChild(overlay);
      const done = (ok) => { overlay.remove(); resolve(ok); };
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => done(false));
      overlay.querySelector('[data-act="retire"]').addEventListener('click', () => done(true));
    });
  }

  /** Retire is the only way to end a career (doc section 4, [Locked]). A failed retire changes
   *  nothing - the career is still there, still playable (career-io.js's own contract) - so this
   *  only clears the local `this.career` once `retireCareerIO` actually reports success. */
  async _doRetireCareer() {
    const res = await retireCareerIO(this.career.state, Date.now());
    if (res && res.ok) this.career = null;
    if (!this.destroyed) { this._renderSetup(); this._fit(); }
  }

  // -------------------------------------------------------------------------------- game start
  /** Builds the CPU's `decidePitch`/`decideSwing` pair for one opponent team. Shared by Quick Play
   *  and a career game (R15-B) - the only difference between the two is which real team object
   *  `cpuTeam` is and which league it plays at. */
  _cpuAgentFor(cpuTeam, league) {
    return {
      decidePitch: (v) => new CpuPitcher({ league, settings: SETTINGS, ladderOffset: cpuTeam.ladderOffset }).decidePitch(v),
      decideSwing: (v) => {
        const batter = cpuTeam.players.find((p) => p.id === v.batterId) || cpuTeam.players[0];
        return new CpuBatter({ league, skills: batter.skills, settings: SETTINGS, styleId: cpuTeam.styleId, ladderOffset: cpuTeam.ladderOffset }).decideSwing(v);
      },
    };
  }

  /** The play screen's own runtime state object, fresh for a new game. `wsTitles` only matters for
   *  a career (`unlockedPitchesFor`'s second argument, doc section 11) - Quick Play always passes 0
   *  (RA: it throws the league's own ladder, not a title-unlocked one). `initialMode` is 'batting'
   *  in Quick Play (the human is always away, and away always bats first) but has to be computed
   *  for a career, where the human can be either side - see `playerSideFor`. */
  _freshPlayState(league, wsTitles, initialMode) {
    return {
      mode: initialMode, // 'batting' | 'pitching'
      selectedPitch: 'fastball',
      unlockedPitches: SETTINGS.unlockedPitchesFor(league, wsTitles || 0),
      line1: '', line2: '',
      lastPitches: [], // batting strip: last 8 of the at-bat
      recentPitches: [], // pitching strip: last 4
      pendingPitchType: null, // Line 2's readout - see _pitchReadout
      pendingPitch: null, // STAGE 8 row 5: the strip's own tile, staged at decideSwing, pushed at crossing - see _flushPendingPitch
      // R2 (docs/BASEBALL-3D-BUILD.md section 9): the batting mode (the LEFT control's own cycle
      // while batting) and the word on the RIGHT button, both painted by `_paintModeLabels`.
      battingMode: 'contact',
      actionLabel: 'act_ready',
      // RA: what the three action wells have been ARMED for, if anything. Both are one-pitch
      // choices made between pitches and both clear the instant that pitch resolves - a steal
      // because the runner has already gone, a bunt because the spec says so ("Bunt mode clears
      // after the pitch").
      armedSteal: false,
      armedBunt: false,
    };
  }

  /** STAGE 8/R2/RA's dev-only test seams that need a live `this.game` - `forceHalf`, `noScatter`
   *  and `putOnFirst`. Shared by Quick Play and a career game so `test-baseball-device.mjs`'s
   *  existing seams keep working against a career play screen too. Merged onto `window.__bbTest`,
   *  never replacing it (see `setBuild`'s own comment for why). */
  _installDevGameSeams() {
    if (!this.dev) return;
    const forceHalf = (h) => { if (this.game) this.game.half = h; };
    if (DEV_SEAMS && window.__bbForceHalfNext) { forceHalf(window.__bbForceHalfNext); window.__bbForceHalfNext = null; }
    const putOnFirst = () => {
      if (!this.game) return null;
      const side = this.game.half === 'top' ? 'away' : 'home';
      const team = this.game[side];
      const batterId = this.game._currentBatterId(side);
      const id = team.battingOrder.find((x) => x !== batterId) || team.battingOrder[0];
      this.game.bases[0] = id;
      this._runnerStanding = {};
      this._paintHud();
      this._paintActionSlots();
      if (!this._flightActive) this._drawStaticField();
      return id;
    };
    Object.assign(window.__bbTest, { forceHalf, noScatter: (on) => { this._testNoScatter = on !== false; }, putOnFirst });
  }

  _startGame() {
    this._logQuickPlay('abandon');   // a Quick Play game still open is left for this one (private log only)
    const league = this.league;
    const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    // Playtest 1 batch 4b: Quick Play plays the model a new career season would (LIVE_PLAY.on),
    // with that model's own CPU roster level.
    const cpuLeague = SETTINGS.LIVE_PLAY.on
      ? makeLeague(league, { rosterLevel: SETTINGS.LIVE_PLAY.cpuRosterLevel[league] }) : makeLeague(league);
    const cpuTeam = randPick(cpuLeague);
    // R14 (docs/BASEBALL-3D-BUILD.md section 9): the player's build is the one set up on the
    // player screen (or its default), never a random preset and a coin-flip hand.
    const hand = this._effectiveHand();
    const skills = { ...this.quickPlay.skills };
    const playerTeam = makePlayerTeam({ skills, hand });
    playerTeam.league = league;

    this.careerGame = false;
    this.careerMeta = null;
    this.playerSide = 'away'; // RA: Quick Play is always away
    this.human = new HumanAgent(this, league, playerTeam);
    const agents = { away: this.human, home: this._cpuAgentFor(cpuTeam, league) };

    // RA (docs/BASEBALL-3D-BUILD.md section 9): this screen is QUICK PLAY and nothing else.
    // R11 (same doc, section 9): Quick Play no longer unlocks all eight - both sides throw the
    // league's own ladder now (Little League fastball only), the same `unlockedPitchesFor` career
    // reads. `quickPlay: true` still rides on the Game/view (additive, other code may read it
    // later) but no longer changes which pitches are unlocked or how the CPU picks one.
    // Doc item 11: Quick Play is always away, so a Majors game is at the CPU team's own park.
    const parkId = SETTINGS.parkFor(league, false, cpuTeam.styleId);
    this.game = new Game({ home: cpuTeam, away: playerTeam, seed, agents, settings: SETTINGS, quickPlay: true, parkId, livePlays: !!SETTINGS.LIVE_PLAY.on,
      runControl: !!(SETTINGS.LIVE_PLAY.on && SETTINGS.LIVE_PLAY.runControl),
      fieldControl: !!(SETTINGS.LIVE_PLAY.on && SETTINGS.LIVE_PLAY.fieldControl), runSpeedV: SETTINGS.LIVE_PLAY.runSpeedV });
    this.cpuTeam = cpuTeam;
    this.playerTeam = playerTeam;
    // PRIVATE play data (2026-11-16): Quick Play records no result, so its whole game goes to the admin
    // play log only (`_logQuickPlay`), never the stats. Every engine event is kept for it.
    this._qpEvents = [];
    this._qp = { game: this.game, logged: false, t0: Date.now(), seed, league, parkId, hand,
      preset: this.quickPlay.presetId || null, skills, cpu: cpuTeam.styleId || cpuTeam.name || null };
    this.state = this._freshPlayState(league, 0, 'batting');
    // THE 2-D CURSOR, in zone units, shared by both states (R2) - the pitcher's aim while
    // pitching, the batter's circle while batting. It deliberately PERSISTS across pitches and
    // across the half-inning swap: a player who found a spot keeps it, exactly as the reference
    // game does, and the pad's marker is always showing the truth about where it is.
    this.cursor = { x: 0, y: 0 };
    this._target = null;        // the batting target marker's live position, or null between pitches
    this._targetMarkerPx = null; // where it last projected - read by test-baseball-device.mjs
    this.gameAbort = () => { if (this.game) this.game.abort(); };
    // STAGE 8 test seam (docs/BASEBALL-3D-BUILD.md section 8): dev-profile only (`this.dev`, same
    // gate `__bbDevForce` already uses), a no-op otherwise. `test-baseball-device.mjs`'s
    // tap-tap-pitch probe needs the human's OWN pitching turn, which the top half of an inning
    // never starts on - this reaches it without first playing through a whole half-inning of takes.
    // `this.game.half` is read fresh at the top of every `playAtBat()` (`baseball/js/engine/
    // game.js`), only TWO awaits after `playGame()` is called below (`emit('gameStart')` then
    // `emit('halfInningStart')`) - both can resolve before a test's own separate `page.evaluate()`
    // round-trip ever reaches the page, so `window.__bbForceHalfNext` (set by the test, in the SAME
    // evaluate call that taps Play, before this method even runs) is applied here SYNCHRONOUSLY,
    // in the same tick `this.game` is created - the only timing that is guaranteed safe.
    this._installDevGameSeams();

    this.screen = 'play';
    this._renderPlay();
    this._fit();

    this.game.onEvent = (type, payload) => this._onEngineEvent(type, payload);
    const qpGame = this.game;
    this.game.playGame().then(() => {
      this._logQuickPlay(qpGame.aborted ? 'abandon' : 'end', qpGame);
      if (this.destroyed) return;
      this._showEndModal();
    });
  }

  /** Quick Play's whole game, ONCE, to the admin play log's `x` only (`logPlayData`; it counts for
   *  nothing, so no stat changes). `g` = the game it is about (default the current Quick Play game). */
  _logQuickPlay(why, g) {
    try {
      const qp = this._qp;
      if (!qp || qp.logged || (g && qp.game !== g)) return;
      const game = qp.game;
      if (!game || !this._qpEvents || !this._qpEvents.length) return;
      qp.logged = true;
      const sc = game.score || {};
      logBaseballPlay(why === 'end' ? 'quick' : 'quickLeft', () => ({
        why, league: qp.league, seed: qp.seed, park: qp.parkId, hand: qp.hand, preset: qp.preset, skills: qp.skills,
        cpu: qp.cpu, side: 'away', you: sc.away, them: sc.home, winner: game.winner == null ? null : game.winner,
        inning: game.inning, ms: Date.now() - qp.t0, ...compactEvents(this._qpEvents),
      }), { mode: { kind: 'quick' }, diff: qp.league, key: String(qp.seed) });
    } catch (e) { console.error('[baseball] Quick Play not logged', e); }
  }

  /** A career game's private play data (the play log's `x` only), built when its result is recorded. */
  _careerLog(why, extra) {
    const g = this.game;
    const meta = this.careerMeta || null;
    return {
      why, meta, league: this.league, side: this.playerSide, cpu: this.cpuTeam ? (this.cpuTeam.styleId || this.cpuTeam.name) : null,
      skills: this.career && this.career.state && this.career.state.player ? this.career.state.player.skills : null,
      resumed: !!this._careerResumed, ms: this._careerT0 ? Date.now() - this._careerT0 : null,
      score: g && g.score ? { ...g.score } : null, inning: g ? g.inning : null,
      ...(extra || {}), ...compactEvents(this._careerEvents),
      // (2026-11-25, js/trip-wires/baseball.js) t0 = the epoch ms the game (or its resume) began; sw = each of the player's
      // own swings [ms since t0, 1 = a bunt, the timing word of the count that followed] (at most 400).
      t0: this._careerT0 || null, sw: this._careerSwings(),
    };
  }
  _careerSwings() {
    const out = [];
    try {
      const ev = this._careerEvents || [];
      for (let k = 0; k < ev.length && out.length < 400; k++) {
        const q = ev[k], p = (q && q.payload) || {};
        if (!q || q.type !== 'swing' || p.side !== this.playerSide || p.action !== 'swing') continue;
        let word = null;
        for (let j = k + 1; j < ev.length && j < k + 8; j++) {
          const ty = ev[j] && ev[j].type;
          if (ty === 'count') { word = (ev[j].payload && ev[j].payload.timingWord) || null; break; }
          if (ty === 'pitch' || ty === 'swing' || ty === 'atBatEnd' || ty === 'atBatStart') break;
        }
        out.push([Number.isFinite(q.t) && this._careerT0 ? q.t - this._careerT0 : null, p.bunt ? 1 : 0, word]);
      }
    } catch (e) { /* logging never blocks play */ }
    return out;
  }

  // ------------------------------------------------------------------------- R15-B: career game
  /** Opens a career game, freshly started or resumed from `state.game.snap`. Builds the agents the
   *  same way `_startGame` does (a `HumanAgent` for the player's own side, `CpuPitcher`/
   *  `CpuBatter` for the CPU team read off `leagueTeams(state)[meta.opponentIndex]`), but which
   *  side is which follows `playerSideFor(meta)` - a career opponent can be home OR away, unlike
   *  Quick Play. */
  _startCareerGame(meta, resumeSnap) {
    const state = this.career.state;
    const league = state.season.league;
    this.league = league; // _renderPlay rebuilds the stadium below when this differs from `_fieldLeague`

    const teams = leagueTeams(state);
    const cpuTeam = teams[meta.opponentIndex];
    const you = playerTeamFor(state);

    this.careerGame = true;
    this.careerMeta = meta;
    this.playerSide = playerSideFor(meta);
    this.human = new HumanAgent(this, league, you);
    const cpuAgent = this._cpuAgentFor(cpuTeam, league);
    const agents = this.playerSide === 'home' ? { home: this.human, away: cpuAgent } : { away: this.human, home: cpuAgent };

    if (resumeSnap) {
      this.game = resumeGame(state, agents);
    } else {
      const built = careerStartGame(state, meta.seed, agents);
      this.career.state = built.state;
      this.game = built.game;
      // A crash right before the first pitch must still resume into this game, not back to the
      // primary button re-minting a duplicate one (doc section 4: "leave to the hub or force close
      // the app mid-game and resume exactly where you were").
      const saved = saveCheckpoint(this.career.state);
      if (saved) this.career.doc = saved;
    }
    this.cpuTeam = cpuTeam;
    this.playerTeam = you;
    this.state = this._freshPlayState(league, state.wsTitles, this.playerSide === 'away' ? 'batting' : 'pitching');
    this.cursor = { x: 0, y: 0 };
    this._target = null;
    this._targetMarkerPx = null;
    this.gameAbort = () => { if (this.game) this.game.abort(); };
    this._installDevGameSeams();
    // Fed by `_onEngineEvent` for the whole game, read once at the end by `gameStatsFromEvents` -
    // the per-game counters `recordBaseball` takes (career.js's own header names which event
    // carries what).
    this._careerEvents = [];
    this._careerResumed = !!resumeSnap; this._careerT0 = Date.now();   // private play log only
    // Guards `_onCareerGameEnd`/`_forfeitLiveCareerGame` against BOTH running for the same game -
    // `game.abort()` still resolves `playGame()`'s promise, so a manual forfeit that aborts the
    // engine would otherwise also trigger the ordinary end-of-game fold right behind it.
    this._careerEndHandled = false;

    this.screen = 'play';
    this._renderPlay();
    this._fit();

    this.game.onEvent = (type, payload) => this._onEngineEvent(type, payload);
    this.game.playGame().then(() => {
      if (this.destroyed) return;
      this._onCareerGameEnd();
    });
  }

  /** Folds the finished career game (`finishGame`), records it exactly once
   *  (`recordGameResult`), saves and verifies (`saveGameEnd`), then shows the ordinary end modal -
   *  chained into the season modal afterward when this game also resolved the season. */
  async _onCareerGameEnd() {
    if (this.destroyed || !this.game || this._careerEndHandled) return;
    this._careerEndHandled = true;
    const g = this.game;
    const you = g.score[this.playerSide];
    const cpu = g.score[this.playerSide === 'home' ? 'away' : 'home'];
    const won = g.winner === this.playerSide;
    const events = this._careerEvents || [];
    const gameStats = gameStatsFromEvents(events, { playerSide: this.playerSide });
    const before = this.career.state;
    const beforeUnspent = before.unspent, beforePointsLost = before.pointsLost;
    const out = finishGame(before, { won, you, cpu, forfeit: false, gameStats, meta: this.careerMeta });
    this.career.state = out.state;
    recordGameResult(out.record, () => this._careerLog('end', { you, them: cpu, won, gameStats }));
    const res = await saveGameEnd(out.state);
    if (res && res.saved) this.career.doc = res.saved;
    this.career.health = careerSyncHealth();
    this._lastCareerGameResult = {
      you, cpu, won, pointsEarned: Math.max(0, (out.state.unspent - beforeUnspent) + (out.state.pointsLost - beforePointsLost)),
      resolved: out.resolved, trophy: out.trophy,
    };
    this._showEndModal();
  }

  // -------------------------------------------------------------------------------- play screen shell
  _renderPlay() {
    this.rootEl.innerHTML = `
      <div class="bb-play">
        <div class="bb-top-spacer" data-role="topspacer"></div>
        <div class="bb-field-wrap" data-role="fieldwrap">
          <div class="bb-hud" data-role="hud"></div>
          <div class="bb-pop" data-role="pop" aria-live="polite">
            <div class="bb-pop-word" data-role="popword"></div>
            <div class="bb-pop-line" data-role="popline1"></div>
            <div class="bb-pop-line" data-role="popline2"></div>
          </div>
          <canvas class="bb-field-canvas" data-role="canvas"></canvas>
          <div class="bb-lines">
            <div class="bb-line1" data-role="line1"></div>
            <div class="bb-line2" data-role="line2"></div>
          </div>
          <div class="bb-bigout" data-role="bigout" aria-live="polite"></div>
          <div class="bb-homerun" data-role="homerun" aria-live="polite">
            <div class="bb-homerun-word" data-role="hrword"></div>
            <div class="bb-homerun-strip" data-role="hrstrip"></div>
          </div>
          ${diamondWidgetHTML()}
        </div>
        <div class="bb-strip" data-role="strip"></div>
        <div class="bb-control" data-role="control"></div>
      </div>
      ${this.inHub ? '' : `<button type="button" class="bb-back" data-act="back" aria-label="${t('back')}">&larr;</button>`}
    `;
    this.canvas = this.rootEl.querySelector('[data-role="canvas"]');
    this.ctx = this.canvas.getContext('2d');
    const fieldwrap = this.rootEl.querySelector('[data-role="fieldwrap"]');
    // STAGE 4: the actor canvas was built detached (constructor time, docs/BASEBALL-3D-BUILD.md
    // section 3.6) so the model could start loading before this screen existed at all - reparent it
    // into the real field-wrap now. A DOM append MOVES an existing node rather than cloning it, so
    // the same live WebGL context (and whatever it has already rendered) survives the move; CSS
    // (`.bb-actor-canvas`, baseball.css) stacks it over `.bb-field-canvas` and under `.bb-pop`.
    // STAGE 5: `this.actors` is guaranteed non-null and ready here - the Play click that reached
    // `_startGame` already routed a failed load to `_renderLoadError()` instead.
    fieldwrap.appendChild(this.actors.canvas);
    // R1: the stadium itself, built once per play screen for THIS league's fence shape (the only
    // geometry that varies by league - settings.js's own `fieldScale` scales named-park distances
    // inside the engine, never the diamond, so the base paths and the rubber are regulation here
    // at every league exactly as they are there).
    // Doc item 11: keyed on the PARK as well as the league - two Majors games in a row can be at
    // two different parks.
    if (this._fieldLeague !== this._fieldKey()) {
      this.actors.buildField(this._fenceFt(), this.league);
      this._fieldLeague = this._fieldKey();
    }
    this.actors.setCamera(this.state.mode === 'pitching' ? 'pitcher' : 'batter');
    this.actors.idle('batter');
    this.actors.idle('pitcher');
    this.actors.idle('catcher');
    this.actors.idle('umpire');
    // R3: the nine fielders' own Idle loop starts once, here - same as the four figures above.
    // `_syncFielders()` (every `_syncActors()` call) only ever repositions them after this; calling
    // `idle()` again on every sync would restart the clip from its own t=0 every single frame.
    for (const role of FIELDER_ROLES) this.actors.idle(role);
    this.actors.start();
    this._sizeCanvas = () => {
      const wrap = this.rootEl.querySelector('[data-role="fieldwrap"]');
      if (!wrap) return;
      const r = wrap.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) { requestAnimationFrame(this._sizeCanvas); return; }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(r.width * dpr);
      this.canvas.height = Math.round(r.height * dpr);
      this.canvas.style.width = r.width + 'px';
      this.canvas.style.height = r.height + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this._fieldW = r.width;
      this._fieldH = r.height;
      this.actors.resize(r.width, r.height);
      this._drawStaticField();
    };
    const backBtn = this.rootEl.querySelector('[data-act="back"]');
    if (backBtn) backBtn.addEventListener('click', () => this._confirmBack());
    this._paintHud();
    this._paintStrip();
    this._paintControl();
    requestAnimationFrame(() => { this._sizeCanvas(); });
  }

  /** The fence the play screen draws and measures against: the live game's own park (doc item 11 -
   *  a named Majors park, walls and all) once a game exists, the league's field before that. The
   *  engine's `_parkFt()` is the one source, so the drawn wall and the scored wall cannot differ. */
  _fenceFt() {
    if (this.game && this.game.league === this.league && typeof this.game._parkFt === 'function') return this.game._parkFt();
    return (SETTINGS.FIELD[this.league] || SETTINGS.FIELD.majors).fenceFt;
  }
  _fieldKey() {
    return `${this.league}:${(this.game && this.game.league === this.league && this.game.parkId) || 'default'}`;
  }

  /** THE LIVE CAMERA. R1 (docs/BASEBALL-3D-BUILD.md section 9) replaced "draw the painted plate
   *  picture and place two figures on it" with "point the scene's camera at the right place and
   *  redraw the overlay": `batterCam` while batting, `pitcherCam` while pitching. The 2-D canvas
   *  above the scene now carries only the strike-zone box, projected from the world through
   *  whichever camera is live (`field.js`'s `projectToCanvas`).
   *
   *  The name is kept, and so is every caller, because what it MEANS is unchanged: "put the pitch
   *  view back on screen the way this state wants it." */
  _drawStaticField() {
    // STAGE 7 (section 7, row 6): a NO-OP for the whole cutaway, whoever calls it - the pad
    // handler's own cursor write, a half-inning swap, all of them. Matt's
    // report: a slider touch during the cutaway brought the plate view back over the ball in play.
    // R1 keeps the flag doing exactly this job one layer down: while it is set the chase camera is
    // live and nothing may switch it back. Only `_returnToPlate()` clears it.
    if (this._cutawayUp) return;
    if (!this.ctx || !this._fieldW) return;
    const mode = this.state.mode === 'pitching' ? 'pitching' : 'batting';
    this.actors.setCamera(mode === 'pitching' ? 'pitcher' : 'batter');
    this._syncActors();
    this._drawOverlay(mode);
  }

  /** The 2-D overlay: the strike-zone box, the control cursor, and (during a flight) the batting
   *  target marker. Every point is a real world point run through the live camera, so what is
   *  drawn is where the ball will actually cross and cannot drift from it (the v843 rule, in
   *  world units).
   *
   *  R8: the pitching camera draws the zone box at TRUE scale now (`CAMERAS.pitcher`'s own long
   *  lens makes that legible - see its header); only the BATTING camera still scales at all
   *  (`BATTING_ZONE_SCALE`), and `_zoneMap` scales its cursors by the same factor about the same
   *  centre so the aiming picture stays one coherent drawing.
   */
  _drawOverlay(mode) {
    const ctx = this.ctx, w = this._fieldW, h = this._fieldH;
    if (!ctx || !w) return;
    ctx.clearRect(0, 0, w, h);
    const map = this._zoneMap(mode);
    if (!map) return;
    const { x0, y0, x1, y1 } = map;
    ctx.save();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
    if (mode === 'pitching') this._drawPitchCursor(map);
    else this._drawBatCursor(map);
  }

  /** R4: the TRUE, unscaled projected strike-zone box - four world corners through the live
   *  camera, nothing else. This is what `test-baseball-device.mjs`'s `zone-world`/`zone-scale`
   *  probes read (independently, straight off `field.js`), and what `_zoneMap` below scales UP
   *  from for drawing - one true box, read once, never two competing computations of "how big is
   *  the zone" that could silently drift apart. `null` when nothing is mounted yet or the zone is
   *  behind the camera (should not happen at either camera; guarded anyway). */
  _zoneBoxPx() {
    const w = this._fieldW, h = this._fieldH;
    const cam = this.actors && this.actors.camera;
    if (!cam || !w) return null;
    const pts = zoneCornersFt().map((p) => projectToCanvas(cam, p, w, h));
    if (pts.some((p) => p.behind)) return null;
    const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    const y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
    return { x0, y0, x1, y1 };
  }

  /** THE ONE PLACE zone units become canvas pixels (R2). `toPx(u, v)` projects the real world
   *  point at zone-unit `(u, v)` through the live camera and then applies this mode's own box
   *  scale about the box's centre, so a cursor at (0,0) is always in the middle of the drawn box
   *  and one at (1,1) is always on its top-right corner, at either camera. `unit` is how many px
   *  one zone unit spans in each axis, for radii.
   *
   *  R4: the batting camera now scales too (`BATTING_ZONE_SCALE`, "the batting box reads bigger"),
   *  the same about-centre rule `PITCHING_ZONE_MIN_W_FRAC` used to apply on the other camera -
   *  both read the SAME true box from `_zoneBoxPx()`, so neither can drift from what
   *  `test-baseball-device.mjs`'s `zone-world`/`zone-scale` probes measure independently.
   *
   *  R8 (item 2): `PITCHING_ZONE_MIN_W_FRAC`'s floor is deleted. `CAMERAS.pitcher` (field.js) is
   *  now a long lens chosen so the TRUE box already reads at 8-13% of the band's height ("the box
   *  is drawn at true scale on both cameras" - the spec's own words) - scaling it up on top of
   *  that would just reintroduce "a huge box over tiny men" one number smaller. Pitching mode now
   *  takes `k = 1` unconditionally, same as no scaling ever ran. */
  _zoneMap(mode) {
    const w = this._fieldW, h = this._fieldH;
    const cam = this.actors && this.actors.camera;
    if (!cam || !w) return null;
    const box = this._zoneBoxPx();
    if (!box) return null;
    const z = zoneRectFt();
    const halfH = z.h / 2;
    let { x0, y0, x1, y1 } = box;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    let k = 1;
    if (mode === 'batting') {
      k = BATTING_ZONE_SCALE;
    }
    if (k !== 1) {
      x0 = cx - (cx - x0) * k; x1 = cx + (x1 - cx) * k;
      y0 = cy - (cy - y0) * k; y1 = cy + (y1 - cy) * k;
    }
    const toPx = (u, v) => {
      const p = projectToCanvas(cam, { x: u * ZONE.halfW, y: z.cy + v * halfH, z: ZONE.z }, w, h);
      return { x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k };
    };
    return { toPx, x0, y0, x1, y1, cx, cy, k, unitX: (x1 - x0) / 2, unitY: (y1 - y0) / 2 };
  }

  /** PITCHING: the control cursor (a ring with a crosshair) at the aim, plus - for a pitch that
   *  breaks - the yellow POINT CURSOR at where the ball will actually end up. The reference game's
   *  own pair (docs/BASEBALL-REFERENCE-B9.md, pitching step 3: "the ball goes to the point
   *  cursor"). Colour is never the only cue: the control cursor is a ring with a cross in it and
   *  the point cursor is a ring with a dot, and a line joins the two so which is which is legible
   *  in one look (root CLAUDE.md's colorblind-safe rule). */
  _drawPitchCursor(map) {
    const ctx = this.ctx;
    const c = this.cursor;
    const a = map.toPx(c.x, c.y);
    const r = Math.max(7, map.unitX * 0.30);
    const brk = this._pitchBreakUnits();
    ctx.save();
    if (brk && (brk.x || brk.y)) {
      const b = map.toPx(c.x + brk.x, c.y + brk.y);
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = '#ffce3a';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#ffce3a';
      ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(2, r * 0.28), 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 4;
    this._crosshair(a, r);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    this._crosshair(a, r);
    ctx.restore();
  }

  _crosshair(a, r) {
    const ctx = this.ctx;
    ctx.beginPath(); ctx.arc(a.x, a.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(a.x - r * 1.5, a.y); ctx.lineTo(a.x - r * 0.4, a.y);
    ctx.moveTo(a.x + r * 0.4, a.y); ctx.lineTo(a.x + r * 1.5, a.y);
    ctx.moveTo(a.x, a.y - r * 1.5); ctx.lineTo(a.x, a.y - r * 0.4);
    ctx.moveTo(a.x, a.y + r * 0.4); ctx.lineTo(a.x, a.y + r * 1.5);
    ctx.stroke();
  }

  /** BATTING: the pitch's own TARGET marker (from release to crossing, starting at the straight-
   *  line spot and sliding to where the ball will really cross - `_targetAt`), and the mode's own
   *  circle where the batter is holding it. The circle is drawn as an ellipse because one zone unit
   *  is a different number of pixels across than it is up.
   *
   *  R8 (item 3, docs/BASEBALL-3D-BUILD.md section 9): Matt, on the R7 square: "26 px of thin red
   *  line on brown dirt... Matt could not see it." Now a FILLED marker - a white disc, a dark
   *  outline, a red centre dot - `TARGET_MARKER_R` zone units in radius on each axis separately
   *  (never forced circular in px, the same rule the mode circle below already follows), drawn
   *  FIRST so the cursor circle you are steering ends up on TOP of it (docs/BASEBALL-REFERENCE-
   *  B9.md: "you drag the cursor circle onto it"), and NEVER clipped: it is drawn at whatever
   *  pixel `map.toPx` returns, on or off the zone box, exactly like the cursor circle itself - a
   *  pitch aimed for a ball outside the box still shows where it is really going. */
  _drawBatCursor(map) {
    const ctx = this.ctx;
    const tgt = this._target;
    if (tgt) {
      const p = map.toPx(tgt.x, tgt.y);
      this._targetMarkerPx = { x: p.x, y: p.y };   // read by test-baseball-device.mjs's target-marker probe
      const hx = Math.max(4, Math.abs(map.unitX * TARGET_MARKER_R));
      const hy = Math.max(4, Math.abs(map.unitY * TARGET_MARKER_R));
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.ellipse(p.x, p.y, hx, hy, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#E0532F';
      ctx.beginPath(); ctx.ellipse(p.x, p.y, hx * 0.38, hy * 0.38, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    } else {
      this._targetMarkerPx = null;
    }
    const c = this.cursor;
    const a = map.toPx(c.x, c.y);
    // Batch 2 (Matt): "a bunt isn't a swing" - while the bat is held, a horizontal BAR replaces
    // the CONTACT/POWER circle entirely, drawn at exactly the reach `swing.js`'s `buntSwing`/
    // `outcomes.js`'s `resolveBunt` score against (`BUNT_BAR_HALF_X`/`BUNT_BAR_HALF_Y`) - the same
    // "the drawn thing is the scored thing" rule the zone box and every cursor here already follow,
    // so the bar a player sees can never disagree with where contact actually happens.
    if (this.state.armedBunt) {
      const halfX = SETTINGS.BUNT_BAR_HALF_X != null ? SETTINGS.BUNT_BAR_HALF_X : 0.95;
      const halfY = SETTINGS.BUNT_BAR_HALF_Y != null ? SETTINGS.BUNT_BAR_HALF_Y : 0.28;
      const bw = Math.abs(map.unitX * halfX);
      const bh = Math.abs(map.unitY * halfY);
      ctx.save();
      ctx.fillStyle = 'rgba(158,110,66,0.92)';
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.rect(a.x - bw, a.y - bh, bw * 2, bh * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }
    const r = SETTINGS.FEEL.engine.cursorR[this.state.battingMode] || SETTINGS.FEEL.engine.cursorR.contact;
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.ellipse(a.x, a.y, Math.abs(map.unitX * r), Math.abs(map.unitY * r), 0, 0, Math.PI * 2); ctx.stroke();
    // POWER's circle is smaller AND drawn heavier, so the two modes differ in weight as well as
    // size - a player who cannot see the size change at a glance still sees which one is live,
    // and the pad's own two-tile label says it in words either way.
    ctx.strokeStyle = this.state.battingMode === 'power' ? '#ffce3a' : '#fff';
    ctx.lineWidth = this.state.battingMode === 'power' ? 3 : 2;
    ctx.beginPath(); ctx.ellipse(a.x, a.y, Math.abs(map.unitX * r), Math.abs(map.unitY * r), 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  /** The break the CURRENTLY SELECTED pitch will take, in zone units, from the same function the
   *  engine scores it with (`breakOffsetFor`) - never a second copy of the table. A knuckleball's
   *  own randomness is unknowable before the pitch is thrown, so the point cursor shows its
   *  TYPICAL break (both draws at their midpoint, i.e. none) and the ball then goes where it goes,
   *  which is the pitch's whole character. R14: the human's own pitchSpin points ride along too,
   *  so the drawn point cursor is never a smaller break than the pitch that actually crosses. */
  _pitchBreakUnits() {
    const type = this.state.selectedPitch;
    const hand = this._ownPitcherHand();
    const pitchSpinPts = this._ownPitcherSkills().pitchSpin || 0;
    return breakOffsetFor(type, hand, 0.5, 0.5, SETTINGS, pitchSpinPts);
  }

  /** The human's own pitcher's throwing hand - which way a handed break goes. */
  _ownPitcherHand() {
    const team = this.playerTeam;
    const p = team && team.players.find((x) => x.id === team.pitcherId);
    return (p && p.throws) || 'R';
  }

  /** The human's own pitcher's raw skill points (R14) - every player is nine copies of the same
   *  build (`makePlayerTeam`), so any roster slot reads it, but the pitcher slot is the one this
   *  screen already has a handle on via `_ownPitcherHand`. */
  _ownPitcherSkills() {
    const team = this.playerTeam;
    const p = team && team.players.find((x) => x.id === team.pitcherId);
    return (p && p.skills) || {};
  }

  /** THE CUTAWAY FLAG's only exit (stage 7, section 7, row 6): clears `_cutawayUp`, then puts the
   *  pitch camera back for real (`_drawStaticField()` no-ops while the flag is set, so clearing it
   *  first is what lets that call do anything). Also where the beat's own end-of-delivery poses
   *  land: the batter drops out of its held Swing follow-through into Idle and the pitcher
   *  cross-fades into Set, called from here rather than scattered across every caller of
   *  `_animateBattedBall` since this is the one place that always runs once, on the way back.
   *
   *  R6: also the OTHER way `'rb'` retires (`_syncBatterRunner`'s own header - "whichever comes
   *  first," his own natural finish or this). `_animateRunners` is never awaited (its own header:
   *  awaiting it would risk lengthening the beat), so its rAF loop and this call are on two
   *  independently-clocked timers with nothing forcing one to wait for the other - clearing
   *  `_rbActive` HERE, unconditionally, is what stops a batter-runner still mid-run from
   *  outliving the cutaway that is about to put the NEXT batter in the same box. The explicit
   *  `hide('rb')` covers the one frame between this call and the `_drawStaticField()` a few lines
   *  down (which reaches the same backstop via `_syncActors` -> `_syncBatterRunner`) - belt and
   *  braces, cheap and idempotent either way. */
  _returnToPlate() {
    this._cutawayUp = false;
    this._setDiamondVisible(false);
    // R4: whatever the HOME RUN word/confetti was doing, it is done the moment the plate view
    // comes back - cut cleanly rather than let a 2s confetti fall or a 300ms scale-in outlive the
    // marker hold it belongs to (its own header: "no engine/timing change... just an animation
    // whose full length may not always be seen").
    this._hideHomerun();
    this._rbActive = false;
    if (this.actors) {
      this.actors.clearMarker();
      this.actors.setBall(null);
      // R9 (item 1): clear the batter's own force-hide here too, not only via `_syncBatterRunner`'s
      // next call - `_returnToPlate()` is the "whichever comes first" half of THE ONE-BATTER RULE,
      // and the batter must be showable again the instant it runs, same as 'rb' below is hidden here
      // rather than left to the next redraw.
      this.actors.setForceHidden('batter', false);
      this.actors.idle('batter');
      this.actors.toSet();
      this.actors.hide('rb');
    }
    this._drawStaticField();
  }

  /** R1: the four figures' own placement, in WORLD FEET. The batter stands in his own box (mirrored
   *  to the other side when he bats left, exactly as the sprite era's `nearBoxLeft`/`nearBoxRight`
   *  pair did); the
   *  pitcher stands on the rubber; the catcher crouches behind the plate and the umpire stands
   *  behind him, both fixed. Fire-and-forget: `setBatter`/`setPitcher` are async only on an actual
   *  side change (a real texture swap), which this screen does not need to await on every redraw -
   *  this runs on every `_drawStaticField()` call, several times a second during a pitch.
   *
   *  R6 (docs/BASEBALL-3D-BUILD.md section 9, "R6"): the batting side comes from `this.game.half`,
   *  never from `mode`. `mode` is which CONTROL the human is holding this turn ('pitching' means
   *  the human is pitching), and the human is always `away` - so in the pitching state the team AT
   *  BAT is `home` (the CPU), not `away`. The old `mode === 'pitching' ? 'away' : 'home'` line read
   *  that backwards: it cast the batter to `away` (the human's own colours) exactly when the human
   *  was NOT batting, which is why the CPU's batter and the CPU's runners wore the human's cream
   *  and the human's own batter/runners wore the CPU's navy (Matt's v865 recording, items 2-4).
   *  Fielders and runners already read `this.game.half` correctly (`_syncFielders`/
   *  `_syncBaseRunners`, both below) - one rule for all fifteen roles now. Before `this.game`
   *  exists (the very first `_drawStaticField()`, called from `_sizeCanvas` inside `_renderPlay`,
   *  which itself runs after `this.game = new Game(...)` in `_startGame` - so in practice this
   *  branch is a defensive fallback, never actually taken on the live path) the human bats, so the
   *  batter is `away`, matching the spec's own words. Takes no argument any more - `mode` (which
   *  control the human is holding) never belonged in this decision; `_drawStaticField` still needs
   *  it for the camera and the overlay, both unchanged. */
  _syncActors() {
    const flip = this._currentBatterFlip();
    const pitcherFlip = this._currentPitcherFlip();
    // R2: the batter STANDS STILL. The pad used to walk him across his own box (the 1-D aim), and
    // it now moves a cursor drawn over the zone instead - which is the reference game's own
    // picture, and the only one that can mean anything in two axes (nobody aims a bat by jumping).
    const boxX = flip ? BATTER_BOX.x : -BATTER_BOX.x;
    const battingSide = this.game ? (this.game.half === 'top' ? 'away' : 'home') : 'away';
    const batterSide = battingSide;
    const pitcherSide = battingSide === 'away' ? 'home' : 'away';
    this.actors.setBatter({
      side: batterSide, bats: flip ? 'L' : 'R', facingRad: BATTER_FACING_RAD,
      pos: { x: boxX, y: 0, z: BATTER_BOX.z }, heightFt: FIGURE_HEIGHT_FT,
    });
    this.actors.setPitcher({
      side: pitcherSide, throws: pitcherFlip ? 'L' : 'R', facingRad: PITCHER_FACING_RAD,
      pos: { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, heightFt: FIGURE_HEIGHT_FT,
    });
    // The catcher wears the DEFENSE's colours (the same side the pitcher does), so he swaps with
    // the half-inning like the other two; the umpire is his own side and never changes. Both stand
    // still, so their positions are constants rather than anything this recomputes.
    this.actors.setCatcher({ side: pitcherSide, pos: { x: CATCHER.x, y: 0, z: CATCHER.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: CATCHER_FACING_RAD });
    this.actors.setUmpire({ pos: { x: UMPIRE.x, y: 0, z: UMPIRE.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: UMPIRE_FACING_RAD });
    // R3: the nine fielders and the standing base runners. Both no-op cleanly while `this.game`
    // does not exist yet (the very first `_drawStaticField()`, before `_startGame` has run) and
    // both skip whatever role `_animateRunners`/`_animateFielderChase` currently owns, so this
    // (called every `_drawStaticField()`, several times a second) never fights either animation.
    this._syncFielders();
    this._syncBaseRunners();
    // R6: 'rb' forced hidden on every redraw unless a real batter-runner mover owns him right now.
    this._syncBatterRunner();
  }

  /** R3: the nine fielders' own spots (docs/BASEBALL-3D-BUILD.md section 9) - the four infielders
   *  and the pitcher/catcher never move; the three outfielders scale with the league's fence and
   *  rotate with the defense's current shift (`field.js`'s `fielderWorld`, fed `_currentShiftDeg`
   *  from the 'atBatStart' event). Skips whichever role `_animateFielderChase` currently owns - that
   *  one fielder is mid-chase and this must not snap him back to his stand position under it. */
  _syncFielders() {
    if (!this.actors || !this.game) return;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const defenseSide = battingSide === 'away' ? 'home' : 'away';
    const fenceFt = this._fenceFt();
    for (const role of FIELDER_ROLES) {
      if (role === this._chasingFielderRole) continue;
      const pos = this._fielderStand(role, fenceFt, this._currentShiftDeg || 0);
      if (!pos) continue;
      this.actors.setActor(role, { side: defenseSide, pos, heightFt: FIGURE_HEIGHT_FT, facingRad: FIELDER_FACING_RAD });
    }
  }

  /** Playtest 1 batch 4b: where fielder `role` stands between plays, world feet. A LIVE-PLAY game
   *  stands the seven the engine's own way (`liveplay.js` `fielderSpots`, the spots every live play
   *  is played from), so the figures a player watches at contact are exactly where the play starts
   *  them; an out-zone game keeps `field.js`'s `fielderWorld`, unchanged. */
  _fielderStand(role, fenceFt, shiftDeg = 0) {
    if (this.game && this.game.livePlays) {
      const pos = Object.keys(LIVE_ROLE).find((k) => LIVE_ROLE[k] === role);
      const spot = pos && fielderSpots(this.game.league, fenceFt, shiftDeg)[pos];
      if (spot) return engineToWorld(spot.x, spot.y, 0);
    }
    return fielderWorld(role, fenceFt, shiftDeg);
  }

  /** R3: the runners standing on their bags between pitches, driven ONLY by `this.game.bases` (the
   *  engine's own state - this never decides who is on base, it just shows it). `_runnerStanding`
   *  remembers each role's last-known occupant so a base that hasn't changed costs nothing (calling
   *  `idle()` again every redraw would restart the Idle clip from t=0 on every single frame). Skips
   *  entirely while `_animateRunners` owns any runner - `this.game.bases` is already the PLAY'S
   *  after-state the instant it resolves (game.js mutates it synchronously before the event
   *  fires), so syncing from it while a runner is still mid-run would snap him straight to where
   *  he is headed instead of letting him run there. */
  _syncBaseRunners() {
    if (!this.actors || !this.game) return;
    if (this._runnersInMotion && this._runnersInMotion.size) return;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const pos = basePositions();
    const ROLE = ['r1', 'r2', 'r3'];
    const AT = [pos.first, pos.second, pos.third];
    const bases = this.game.bases;
    // RA (docs/BASEBALL-3D-BUILD.md section 9): "the runner figure takes a 4 ft lead when armed."
    // Only the runner the STEAL button would actually send - the engine's own candidate - and only
    // while the well is armed; the lead is along his own base path, so he is visibly leaning the
    // way he is about to run rather than just standing next to the bag.
    const armedIdx = (this.state && this.state.armedSteal) ? (this._stealCandidate() || {}).from : null;
    const NEXT = [pos.second, pos.third, pos.home];   // third's own next base is home; the engine never offers it (see its `_stealCandidate`)
    for (let i = 0; i < 3; i++) {
      const role = ROLE[i];
      const occupant = bases[i];
      if (occupant != null) {
        const lead = armedIdx === i;
        // The memo carries the lead, not just the occupant: an unchanged runner who has just been
        // armed still has to be re-placed, and one who has just been disarmed has to go back.
        const memo = occupant + (lead ? '|lead' : '');
        if (this._runnerStanding[role] === memo) continue;
        this._runnerStanding[role] = memo;
        let at = AT[i];
        if (lead) {
          const to = NEXT[i];
          const dx = to.x - at.x, dz = to.z - at.z;
          const len = Math.hypot(dx, dz) || 1;
          at = { x: at.x + (dx / len) * STEAL_LEAD_FT, y: 0, z: at.z + (dz / len) * STEAL_LEAD_FT };
        }
        this.actors.setActor(role, { side: battingSide, pos: at, heightFt: FIGURE_HEIGHT_FT, facingRad: RUNNER_STAND_FACING_RAD });
        this.actors.idle(role);
      } else if (this._runnerStanding[role] !== null) {
        this._runnerStanding[role] = null;
        this.actors.hide(role);
      }
    }
  }

  /** R6 (docs/BASEBALL-3D-BUILD.md section 9, "R6"): THE ONE-BATTER RULE, structurally. `'rb'` has
   *  no bag to stand on between pitches (unlike r1/r2/r3, `_syncBaseRunners` above never places or
   *  shows him) - the ONLY role that is ever allowed to place/show him is `_animateRunners`'s own
   *  step loop, and only while `this._rbActive` is true (set the instant a real batter-runner mover
   *  is built, cleared the instant he finishes, is retired, or this play never had one at all - see
   *  `_animateRunners`'s own header). Called every `_syncActors()` - so every `_drawStaticField()`,
   *  many times a second - this is the backstop: whatever raced, whatever got cut short, whatever a
   *  stale mover's own rAF frame did a moment ago, the very next redraw puts him back to invisible
   *  unless something legitimate is currently running him.
   *
   *  What this closes (Matt's v865 recording, item 3 - "the batter-runner figure is still standing
   *  on the plate when the next batter is placed"): `_animateRunners`'s own rAF-driven finish and
   *  `_returnToPlate()`'s cutaway-clearing redraw are two independently-clocked things with no HARD
   *  lock between them. R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10", item 3) narrowed the gap -
   *  `_settleAtBat` now reads `_animateRunners`'s own `longestMs` UP FRONT and hands it to
   *  `_animateBattedBall`, whose marker hold (the "settle") is extended to try to cover it before
   *  `_returnToPlate()` fires - but that is an ESTIMATE, computed before any of it has actually
   *  played out under real frame timing, not a lock. Under real jitter (a dropped frame, a slow
   *  paint) the loop's own `this.actors.setActor('rb', {...})` can still land AFTER
   *  `_returnToPlate()` has already put the NEXT batter's own figure up, which is what put two
   *  figures in the box for a beat before this guard existed. `_returnToPlate()` also clears
   *  `_rbActive` unconditionally (its own header), so the cutaway returning to the plate is the
   *  OTHER thing (besides the mover's own natural finish) that closes this - "whichever comes
   *  first", the spec's own words. (`_settleAtBat` also awaits `_animateRunners`'s own promise
   *  AFTER the cutaway, as a second, sequencing-only backstop - see its own header - but that runs
   *  after `_returnToPlate()` has already fired, so it cannot substitute for this one.)
   *
   *  R9 (docs/BASEBALL-3D-BUILD.md section 9, "R9", item 1) extends the same backstop to the OTHER
   *  half of the double-batter bug: R6 (above) closed the RETURN (a stale 'rb' outliving his play);
   *  this closes the START ('rb' placed while the batter actor is still standing in the box, at
   *  contact - Matt's own recording, glitch-sheet.jpg 28.6s/46.4s). `actors.setForceHidden('batter',
   *  this._rbActive)` is the same one-flag-drives-both-figures rule: whenever a real batter-runner
   *  is running, the batter is force-hidden; the instant he is not, the batter is showable again AND
   *  'rb' is hidden - the two figures can never both be visible on the same redraw. */
  _syncBatterRunner() {
    if (!this.actors) return;
    // R9 (item 1): the batter's own force-hide follows `_rbActive` exactly the way 'rb' itself does
    // below - the same flag, the same backstop, generalised to the second figure it now also gates.
    this.actors.setForceHidden('batter', this._rbActive);
    if (this._rbActive) return;
    this.actors.hide('rb');
  }

  /** THE PITCH, in the world (R1). `xNorm` is the engine's own lateral aim (-1 at the zone's left
   *  edge, +1 at its right, already multiplied by whatever presentation bend the caller applies);
   *  `yNorm` is the same in the vertical axis (R2 - the zone has a height now, and a pitch ends
   *  somewhere in it rather than always at its middle); `frac` is 0 at release and 1 at the
   *  crossing.
   *
   *  The line runs from the pitcher's REAL throwing hand - sampled once, on the first frame of the
   *  flight, which is the release instant - to the crossing point `(xNorm * ZONE.halfW, zone centre
   *  height, ZONE.z)`, with `PITCH_SAG_FT` of gravity arc on the way. There is no pinhole law and
   *  no `plateBallPos` any more: a real camera does the perspective, so the ball grows on its own
   *  and the old screen-space curve is not just unnecessary, it would fight the camera. */
  _actorBallAt(xNorm, yNorm, frac) {
    if (!this.actors) return;
    this.actors.setBall(this._pitchWorldPoint(xNorm, yNorm, frac));
  }
  /** R4: the same line `_actorBallAt` used to compute inline, pulled out so the fire trail
   *  (`_drawFireTrail`) can ask "where was the ball at an EARLIER frac of this same flight" without
   *  touching `this.actors` at all - it only ever reads world points, it never sets the 3D ball's
   *  position (that stays `_actorBallAt`'s own job, called once per frame from the real flight
   *  loop). Samples the pitcher's real hand once per flight, same as before. */
  _pitchWorldPoint(xNorm, yNorm, frac) {
    if (!this._releaseFrom) {
      const hand = this.actors && this.actors.handWorld('pitcher');
      this._releaseFrom = hand || { x: RUBBER.x, y: RUBBER.y + 5, z: RUBBER.z + 1 };
    }
    const z = zoneRectFt();
    const from = this._releaseFrom;
    const to = { x: xNorm * ZONE.halfW, y: z.cy + yNorm * (z.h / 2), z: ZONE.z };
    const f = Math.max(0, Math.min(1, frac));
    return {
      x: from.x + (to.x - from.x) * f,
      y: from.y + (to.y - from.y) * f + PITCH_SAG_FT * f * (1 - f),
      z: from.z + (to.z - from.z) * f,
    };
  }
  /** Forget the release point, so the NEXT pitch samples the hand again at its own release rather
   *  than re-using the last one. Called at the start of every flight. */
  _resetReleasePoint() { this._releaseFrom = null; }

  /** R4 (docs/BASEBALL-3D-BUILD.md section 9): the fire trail - 7 fading discs behind the ball,
   *  drawn on the 2-D overlay over the last 40% of a STRIKE's flight (`pitchResult.isStrike`, known
   *  at release for both the CPU's pitch and the human's own - `flyPitch` returns it before either
   *  flight animation starts). Each disc samples an EARLIER point of the SAME path
   *  (`_pitchWorldPoint`/`pitchPointAt`, never a second curve), projected through the live camera,
   *  sized down from the ball's own projected radius (0.9x nearest, 0.3x farthest) and faded
   *  (alpha 0.6 to 0.1, orange to white), `globalCompositeOperation: 'lighter'` so overlapping
   *  discs brighten. Drawn AFTER `_drawStaticField()`'s own zone-box redraw in the same frame,
   *  never clearing it. Skipped entirely under reduced motion (the caller's own gate).
   *
   *  R7 (item 3): on the PITCHER camera `baseR` is floored the same way `Actors.setBall` floors the
   *  ball mesh itself (`BALL_MIN_PX`) - both read the same constant, so the trail's own discs never
   *  read smaller than the ball they are supposed to trail behind. */
  _drawFireTrail(pitchResult, frac) {
    if (!this.ctx || !this._fieldW || !this.actors || !this.actors.camera) return;
    const ballPos = this.actors.lastBallPos();
    if (!ballPos) return;
    const p0 = projectToCanvas(this.actors.camera, ballPos, this._fieldW, this._fieldH);
    if (p0.behind) return;
    const p1 = projectToCanvas(this.actors.camera,
      { x: ballPos.x + BALL_RADIUS_FT, y: ballPos.y, z: ballPos.z }, this._fieldW, this._fieldH);
    let baseR = Math.max(2, Math.hypot(p1.x - p0.x, p1.y - p0.y));
    if (this.actors.cameraName === 'pitcher') baseR = Math.max(baseR, BALL_MIN_PX);
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 1; i <= FIRE_TRAIL_DISCS; i++) {
      const tf = Math.max(0, frac - i * FIRE_TRAIL_STEP_FRAC);
      const wp = pitchPointAt(pitchResult, tf);
      const world = this._pitchWorldPoint(wp.x, wp.y + (wp.hump || 0), tf);
      const proj = projectToCanvas(this.actors.camera, world, this._fieldW, this._fieldH);
      if (proj.behind) continue;
      const kk = (i - 1) / Math.max(1, FIRE_TRAIL_DISCS - 1);
      const r = baseR * (0.9 - 0.6 * kk);
      const alpha = 0.6 - 0.5 * kk;
      const col = lerpColor([255, 154, 46], [255, 255, 255], kk);
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha})`;
      ctx.beginPath();
      ctx.arc(proj.x, proj.y, Math.max(1, r), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** The one gate `_animatePitchFlight` and `HumanAgent._throw`'s own flight loop both call before
   *  drawing the trail - a STRIKE, past FIRE_TRAIL_FROM_FRAC of its flight, and motion allowed. */
  _maybeDrawFireTrail(pitchResult, frac) {
    if (!pitchResult.isStrike || frac < FIRE_TRAIL_FROM_FRAC || this._reducedMotion()) return;
    this._drawFireTrail(pitchResult, frac);
  }
  _actorBallHide() { if (this.actors) this.actors.setBall(null); }

  /** A batted ball's world position at `frac` of its flight: a parabola from the contact point to
   *  the landing point with `apexFt` of height at the middle. One function, so the contact hold
   *  (which flies the first slice of it on the pitch camera) and the chase (which flies the rest)
   *  can never draw two different arcs. */
  _battedBallAt(from, to, apexFt, frac) {
    const f = Math.max(0, Math.min(1, frac));
    return {
      x: from.x + (to.x - from.x) * f,
      y: from.y + (to.y - from.y) * f + apexFt * 4 * f * (1 - f),
      z: from.z + (to.z - from.z) * f,
    };
  }
  /** The apex stage 8 chose, in feet rather than in band-height fractions (section 9's own
   *  restatement): a grounder barely lifts, anything else arcs higher the farther it carried.
   *  `battedKind` unset or anything other than the engine's own `'ground'`/`'popup'`/`'line'` is a
   *  fly. */
  _battedApexFt(battedKind, distanceFt) {
    return battedApexFt(battedKind, distanceFt);
  }

  /** R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10", item 1): how long this play's own ball
   *  actually takes, in ms, from contact to landing/rolling-to-the-fielder - INCLUDING
   *  CONTACT_HOLD_MS (the first slice of the same one arc/roll, shown on the plate camera before
   *  the cut - see `_contactHold`'s own header). Two physical models, chosen by `battedKind`:
   *
   *  Fly/line/popup: the hang time of a parabola through the apex `_battedApexFt` already computes,
   *  `t = 2 * sqrt(2 * apex / 32.2)` (32.2 ft/s^2, g) - the spec's own formula.
   *
   *  Grounder: a roll decelerating from GROUND_ROLL_V0_FT_S at GROUND_ROLL_DECEL_FT_S2, solved for
   *  time at `distanceFt`: `d = v0*t - 0.5*a*t^2` => `t = (v0 - sqrt(v0^2 - 2*a*d)) / a`. Both
   *  constants are measured against the spec's own two worked examples - see their own header.
   *
   *  Clamped FLIGHT_MS_MIN to FLIGHT_MS_MAX either way - the spec's own numbers, so a token
   *  dribbler and an absurd moonshot both still play out inside a beat a person can sit through. */
  _flightMsFor(battedKind, distanceFt) {
    const d = distanceFt || 0;
    let rawMs;
    if (battedKind === 'ground') {
      const v0 = GROUND_ROLL_V0_FT_S, a = GROUND_ROLL_DECEL_FT_S2;
      const disc = Math.max(0, v0 * v0 - 2 * a * d);
      rawMs = ((v0 - Math.sqrt(disc)) / a) * 1000;
    } else {
      const apexFt = this._battedApexFt(battedKind, d);
      rawMs = 2000 * Math.sqrt((2 * apexFt) / 32.2);
    }
    return Math.max(FLIGHT_MS_MIN, Math.min(FLIGHT_MS_MAX, rawMs));
  }

  /** R10 ship-review follow-up: the instant, in ms after contact, this play's own ball crosses the
   *  fence - `null` for anything that isn't a real, positive-distance homer. Shared by
   *  `_animateBattedBall` (which already computed this fraction inline for the HOME RUN word/
   *  `_triggerHomerun` trigger) and `_animateRunners` (the new HOMER_RUNNER_SPEEDUP kink point), so
   *  the ball's own visual crossing and every runner's own speed-change instant can never disagree
   *  - both read the identical `fenceFtAt(sprayAngleDeg, this._fenceFt()) / distanceFt` fraction
   *  against the identical `_flightMsFor` total. */
  _homerCrossMs(battedKind, distanceFt, sprayAngleDeg) {
    if (!(distanceFt > 0)) return null;
    const totalMs = this._flightMsFor(battedKind, distanceFt);
    const frac = Math.max(0, Math.min(1, fenceFtAt(sprayAngleDeg, this._fenceFt()) / distanceFt));
    return totalMs * frac;
  }

  /** The model is built right-handed; a LEFT-handed batter is the mirror, standing in the other
   *  box (world +x rather than -x - `_syncActors`). Whichever team is BATTING supplies the hand,
   *  regardless of which state the human is in - see `_drawStaticField`'s mode note. Same rule
   *  for both sets: your own batting hand in the batting state, the CPU batter's hand (teams.js's
   *  lefty rate) in the pitching state. */
  _currentBatterFlip() {
    if (!this.game) return false;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const battingId = this.game._currentBatterId ? this.game._currentBatterId(battingSide) : null;
    const team = this.game[battingSide];
    const batter = team && battingId ? team.players.find((p) => p.id === battingId) : null;
    return !!(batter && batter.bats === 'L');
  }

  /** Same rule as the batter, for the mound figure: both pitcher sets are drawn RIGHT-handed, so
   *  a LEFT-handed pitcher (teams.js's own `throws`) is the flip. Whichever team is PITCHING
   *  (the defense) supplies the hand, regardless of which state the human is in. */
  _currentPitcherFlip() {
    if (!this.game) return false;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const defenseSide = battingSide === 'away' ? 'home' : 'away';
    const team = this.game[defenseSide];
    const pitcher = team ? team.players.find((p) => p.id === team.pitcherId) : null;
    return !!(pitcher && pitcher.throws === 'L');
  }

  /** The pitcher's real 1400ms delivery (spec section 9, R1) before every pitch the CPU throws to
   *  a human batter: `actors.play('pitcher', 'Pitch', { markAtMs: WINDUP_MS })` starts the authored
   *  delivery clip so its release keyframe (poses.js's `CLIPS.Pitch.mark`) lands exactly
   *  `WINDUP_MS` from now - the same instant these two sleeps below time out at, which is what
   *  makes that call a signal `test-baseball-device.mjs`'s r2-cadence probe can watch (call time +
   *  `markAtMs`) instead of a frame number (STAGE 5, docs/BASEBALL-3D-BUILD.md section 3.10 -
   *  proven equivalent to the frame-based signal it replaces before the frames were deleted;
   *  baseball/CLAUDE.md has the measured numbers). The caller starts the flight right after this
   *  resolves. A human's OWN pitch (`this.state.mode === 'pitching'`) steps the delivery a
   *  different way instead - see `HumanAgent.decidePitch`'s `tick()`/`finish()`. */
  async _stepWindup() {
    // THE FIRST FRAME (stage 7 row 7, restated for R1). Matt's report was "~1.1s of flat green
    // after Play, and the first wind-up starts under it" - the picture was racing the pitcher's
    // first delivery. There is no picture now, so the thing to wait for is the SCENE having
    // rendered at least once: `actors.firstFrame()` resolves inside the render loop's own tick, the
    // frame after `renderer.render` actually ran. Capped, and a no-op on every later wind-up (the
    // promise is already settled), so it only ever costs time once, on the very first pitch.
    if (!this._firstWindupAwaited) {
      this._firstWindupAwaited = true;
      await Promise.race([this.actors.firstFrame(), sleep(FIRST_FRAME_CAP_MS)]);
      if (this.destroyed) return;
      // `_sizeCanvas()` is scheduled with `requestAnimationFrame` from `_renderPlay()` and this
      // await can resolve on a microtask before that first tick, leaving `this._fieldW` unset.
      // `getBoundingClientRect()` needs no animation frame, so calling it directly here is what
      // closes the race.
      if (!this._fieldW && this._sizeCanvas) this._sizeCanvas();
      else this._drawStaticField();
    }
    const total = WINDUP_MS;
    const leadIn = Math.max(0, total - 400);
    this.actors.play('pitcher', 'Pitch', { markAtMs: WINDUP_MS });
    if (leadIn > 0) await sleep(leadIn);
    if (this.destroyed) return;
    await sleep(Math.min(400, total));
  }

  // -------------------------------------------------------------------------------- HUD
  /** R8 (docs/BASEBALL-3D-BUILD.md section 9, "R8", item 4). Matt, on the recording: "the current
   *  count and the overall score is difficult to find or see." The 48 px full-width bar (12 px
   *  text, its own flex ROW pushing the field band down by a fixed height) becomes a scoreboard
   *  BLOCK, absolutely positioned top-left INSIDE `.bb-field-wrap` (over the scene, like the
   *  reference's own corner scoreboard) - `.bb-hud` keeps its class name (`test-baseball-device.
   *  mjs`'s `hud-vs-back` probe reads it) but is no longer a flex sibling of the field band; it now
   *  SITS inside it, which is also what gives the field band its 48 px back (`.bb-field-wrap` no
   *  longer shares the column with a fixed-height HUD row). Runs are >= 18 px, the B/S/O dots are
   *  >= 10 px with their own letters (never colour alone - root CLAUDE.md's colorblind rule), the
   *  mini-diamond is unchanged (`basesSvg`). The batter's own jersey/position line is dropped -
   *  the spec names exactly four things (runs, inning, the three count rows, the diamond) and
   *  "the most legible thing over the field" is not served by a fifth. */
  _paintHud() {
    const hud = this.rootEl.querySelector('[data-role="hud"]');
    if (!hud || !this.game) return;
    const g = this.game;
    // R15-B: Quick Play is always 'away'; a career opponent can put the player at 'home'. The
    // score's OWN order is always away-home (the real scoreboard convention, universal), only the
    // You/CPU label and the "is-you" mark move.
    const you = this.playerSide === 'home' ? 'home' : 'away';
    const arrow = g.half === 'top' ? '▲' : '▼';
    const cpuLabel = this.cpuTeam ? teamShortName(this.cpuTeam.styleId, this.league, t('cpu')) : t('cpu');
    hud.innerHTML = `
      <div class="bb-sb-top">
        <span class="bb-sb-team${you === 'away' ? ' is-you' : ''}">${you === 'away' ? meText() : cpuLabel}</span>
        <span class="bb-sb-runs">${g.score.away}</span>
        <span class="bb-sb-dash">-</span>
        <span class="bb-sb-runs">${g.score.home}</span>
        <span class="bb-sb-team${you === 'home' ? ' is-you' : ''}">${you === 'home' ? meText() : cpuLabel}</span>
        <span class="bb-sb-inning">${arrow} ${g.inning}</span>
      </div>
      <div class="bb-sb-count">
        <div class="bb-sb-row"><span class="bb-sb-label">${t('sb_b')}</span><span class="bb-dotrow" aria-label="balls">${dots(g.balls, 3, 'b')}</span></div>
        <div class="bb-sb-row"><span class="bb-sb-label">${t('sb_s')}</span><span class="bb-dotrow" aria-label="strikes">${dots(g.strikes, 2, 's')}</span></div>
        <div class="bb-sb-row"><span class="bb-sb-label">${t('sb_o')}</span><span class="bb-dotrow" aria-label="outs">${dots(g.outs, 2, 'o')}</span></div>
      </div>
      <div class="bb-sb-diamond">${basesSvg(g.bases)}</div>
    `;
  }

  // -------------------------------------------------------------------------------- strip
  /** BB-3b commit 6: the strip is eight fixed tiles in ONE ROW while PITCHING (the handoff's own
   *  numbers section: "44 wide, 92 tall, 1px gaps" - `.bb-strip-tiles` in baseball.css) - the
   *  pitch SELECTOR, one well per `SETTINGS.PITCH_TYPES` entry (always 8, in that fixed order). A
   *  locked one is an empty well with a lock glyph, per SPEC.md section 5, never simply omitted
   *  (omitting it would silently reflow every tile after it).
   *
   *  R8 (docs/BASEBALL-3D-BUILD.md section 9, "R8", item 5): Matt, on the recording: "the type of
   *  pitch is way too prominent, it takes up a ton of space" - while BATTING. The 108px/92px-tile
   *  band made sense as a selector; a batter never picks from it, it just shows the last 8 pitches
   *  of the at-bat as they resolve, so the same footprint read as a wall of empty wells for most
   *  of an at-bat. Batting now paints `.bb-strip-chips`, one 32px row of small chips (code + mph,
   *  11px text, the same `pitch_*` two-letter codes the selector already uses) - `.bb-strip`
   *  itself carries `bb-strip--compact` in this mode, which is what actually shrinks the band
   *  (baseball.css); `_onEngineEvent`'s halfInningStart swap re-sizes the canvas to match (see its
   *  own comment). **This deliberately breaks BB-3b's "nothing moves between states" rule for the
   *  strip** - the two states are separated by a cross-fade (nothing is ever seen mid-change) and
   *  batting has no use for a selector-sized band, so the freed 76px goes to the field. Pitching
   *  is UNCHANGED: it is still the pitch selector, still 108px, still 92px tiles. */
  _paintStrip() {
    const strip = this.rootEl.querySelector('[data-role="strip"]');
    if (!strip) return;
    strip.classList.toggle('bb-strip--compact', this.state.mode !== 'pitching');
    if (this.state.mode === 'pitching') {
      strip.innerHTML = `<div class="bb-strip-tiles">${
        SETTINGS.PITCH_TYPES.map((p) => {
          if (!this.state.unlockedPitches.includes(p)) {
            return `<div class="bb-pitch-tile is-locked" aria-hidden="true">&#128274;</div>`;
          }
          // R4 (docs/BASEBALL-3D-BUILD.md section 9): "each unlocked pitch tile shows its readout
          // mph under the code" - the same `pitchMph`/READOUT this pitch itself is thrown at
          // (`_throw`'s own `flyPitch` call), never a second number.
          return `<button type="button" class="bb-pitch-tile${p === this.state.selectedPitch ? ' is-sel' : ''}" data-pitch="${p}">
            <span class="bb-pitch-name">${t('pitch_' + p)}</span>
            <span class="bb-pitch-mph">${Math.round(pitchMph({ type: p }, this.league))}</span>
          </button>`;
        }).join('')
      }</div>`;
      strip.querySelectorAll('[data-pitch]').forEach((b) => {
        b.addEventListener('click', () => {
          this.state.selectedPitch = b.dataset.pitch;
          this._paintStrip();
          // R2: the pad's head row names the selected pitch and the world overlay draws THAT
          // pitch's point cursor, so choosing from the strip has to repaint both - otherwise the
          // yellow ring goes on promising the break of the pitch you just stopped throwing.
          this._paintModeLabels();
          if (!this._flightActive) this._drawStaticField();
        });
      });
    } else {
      const recent = this.state.lastPitches.slice(-8);
      const slots = Array.from({ length: 8 }, (_, i) => recent[i] || null);
      strip.innerHTML = `<div class="bb-strip-chips">${
        slots.map((p) => (p
          ? `<div class="bb-pitch-chip ${p.isStrike ? 'is-strike' : 'is-ball'}">
              <span class="bb-chip-code">${t('pitch_' + p.type)}</span>
              <span class="bb-chip-mph">${p.mph}</span>
              <span class="bb-chip-mark" aria-hidden="true">${p.isStrike ? '■' : '●'}</span>
            </div>`
          : `<div class="bb-pitch-chip is-empty"></div>`)).join('')
      }</div>`;
    }
  }

  /** STAGE 8 (docs/BASEBALL-3D-BUILD.md section 8, row 5): moves the strip's own push from the
   *  pitch DECISION (`decideSwing`, before the wind-up even starts) to plate CROSSING - Matt's
   *  report: the tile (type, mph AND the (bullet)/(square) result mark) was on screen before the
   *  pitch was even thrown, reading as precognition. `decideSwing` now only stages the incoming
   *  pitch in `state.pendingPitch`; this is the one place that actually pushes it into
   *  `state.lastPitches` and repaints, called from BOTH 'count' and 'atBatEnd' (whichever one
   *  resolves this exact pitch - see `_onEngineEvent`'s own header on why a strikeout/walk pitch
   *  fires both). Clearing `pendingPitch` after the first push is what stops that same pitch being
   *  pushed twice. A no-op outside batting mode (pitching mode never sets `pendingPitch` at all). */
  _flushPendingPitch() {
    if (this.state.mode === 'batting' && this.state.pendingPitch) {
      this.state.lastPitches.push(this.state.pendingPitch);
      this.state.pendingPitch = null;
      this._paintStrip();
    }
  }

  // -------------------------------------------------------------------------------- control band
  /** R2 (docs/BASEBALL-3D-BUILD.md section 9): the LEFT control is a square 2-D PAD - the same
   *  159px box the 1-D slider occupied, with the same fixed geometry, carrying a marker that moves
   *  in x AND y. Its head row is a fixed two-tile strip showing what a TAP on the pad cycles: the
   *  batting mode while batting, the selected pitch while pitching. Nothing in this band changes
   *  size or position between states - only what the tiles say.
   *  Deleted with the meter: `.bb-pad-zone`'s lateral bar, `.bb-pad-sweet`, and the steer arrow. */
  _paintControl() {
    const control = this.rootEl.querySelector('[data-role="control"]');
    if (!control) return;
    control.innerHTML = `
      <div class="bb-pad" data-role="pad">
        <div class="bb-pad-head" data-role="padhead"></div>
        <div class="bb-pad-box"></div>
        <div class="bb-pad-cross" aria-hidden="true"></div>
        <div class="bb-pad-marker" data-role="padmarker"></div>
      </div>
      <div class="bb-actions" data-role="actions"></div>
      <div class="bb-ringwrap" data-role="mainbtn" role="button" aria-label="${t('act_swing')}">
        <canvas data-role="ringcanvas" width="${RING_D}" height="${RING_D}"></canvas>
        <div class="bb-ring-label" data-role="ringlabel"></div>
      </div>
      ${fieldPanelHTML()}
    `;
    this._paintActionSlots();
    this._bindControlInput();
    this._paintModeLabels();
    this._paintRing('idle');
    this._paintPadMarker();
  }

  /** RA (docs/BASEBALL-3D-BUILD.md section 9): THE THREE ACTION WELLS ARE LIVE. Their geometry,
   *  their labels and which well each one occupies are exactly as SPEC.md section 5's control-band
   *  table set them and as every build since has drawn them - batting carries Bunt and Steal with
   *  slot 3 empty, pitching carries Pickoff with slots 1-2 empty. What changed is that they are no
   *  longer permanently `disabled`: each one is enabled by STATE.
   *
   *  The state each turns on is the spec's: STEAL between pitches (before READY) when a runner's
   *  next base is empty, BUNT before READY always, PICKOFF before PITCH when a runner is on first.
   *  "Before READY"/"before PITCH" is `state.actionLabel` - the word on the RIGHT button IS which
   *  half of the turn we are in, so the two can never disagree.
   *
   *  WHO CAN STEAL IS THE ENGINE'S ANSWER, NOT THIS FILE'S: `game._stealCandidate(side)` is the
   *  same function `_buildSwingView` feeds the agents, so an enabled button and a steal the engine
   *  would actually run are the same thing by construction. A disabled well keeps `disabled` and
   *  the `locked` title exactly as it had them.
   *
   *  ARMED is shown with a filled circle in front of the label as well as the accent colour, never
   *  colour alone (root CLAUDE.md's colorblind-safe rule). */
  _paintActionSlots() {
    const actions = this.rootEl.querySelector('[data-role="actions"]');
    if (!actions) return;
    const label = this.state.actionLabel;
    const batting = this.state.mode !== 'pitching';
    const preReady = batting && label === 'act_ready';
    const prePitch = !batting && label === 'act_pitch';
    const canSteal = preReady && !!this._stealCandidate();
    const canPickoff = prePitch && !!(this.game && this.game.bases[0] != null);
    // Batch 2: a held bunt started before READY has to keep reading as live through the wind-up
    // and the pitch itself (the hold does not end just because `preReady` did), or the well would
    // render disabled under a finger that is still down.
    const canBunt = preReady || this._buntHeld;
    const empty = () => `<div class="bb-slot is-empty" aria-hidden="true"></div>`;
    const slot = (act, enabled, armed) => (enabled
      ? `<button type="button" class="bb-slot is-live${armed ? ' is-armed' : ''}" data-act="${act}" aria-pressed="${armed ? 'true' : 'false'}">${armed ? '\u25CF ' : ''}${t('act_' + act)}</button>`
      : `<button type="button" class="bb-slot" data-act="${act}" disabled title="${t('locked')}">${t('act_' + act)}</button>`);
    actions.innerHTML = !batting
      ? `${empty()}${empty()}${slot('pickoff', canPickoff, false)}`
      : `${slot('bunt', canBunt, this.state.armedBunt)}${slot('steal', canSteal, this.state.armedSteal)}${empty()}`;
    actions.querySelectorAll('button[data-act]:not([disabled])').forEach((b) => {
      if (b.dataset.act === 'bunt') {
        // Batch 2 (Matt): "if I hold it down, the bat should stay there" - a HOLD, never a tap,
        // the same non-passive touchstart/touchend shape the main button already uses so a hold
        // here can never also start a page scroll (root CLAUDE.md's touch rules).
        b.style.touchAction = 'none';
        b.addEventListener('touchstart', (e) => { e.preventDefault(); this._onBuntDown(e); }, { passive: false });
        b.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; this._onBuntDown(e); });
      } else {
        b.style.touchAction = 'manipulation';
        b.addEventListener('click', () => this._onActionSlot(b.dataset.act));
      }
    });
  }

  /** RA: the engine's own "who could run", read through the live Game so this screen can never
   *  offer a steal the engine would refuse (or hide one it would allow). `null` between games and
   *  whenever nobody is eligible. */
  _stealCandidate() {
    if (!this.game || !this.game._stealCandidate) return null;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    return this.game._stealCandidate(battingSide);
  }

  /** RA: a tap on one of the two remaining tap wells. STEAL ARMS for the next pitch (tap again to
   *  disarm - a toggle, so a player who armed it by accident can take it back without throwing a
   *  pitch away); PICKOFF is not an arming action at all, it IS the decision, so it resolves the
   *  pitching turn immediately with no pitch thrown. Both are a TAP, never a hold (doc §3,
   *  [Locked]). **BUNT is no longer wired here** - playtest 1, batch 2 (2026-09-23) made it a HOLD
   *  instead of a tap-to-arm toggle, wired straight off pointerdown/touchstart in
   *  `_paintActionSlots()` (`_onBuntDown`/`_onBuntUp`), since a hold and a tap are different
   *  gestures, not two branches of the same handler. */
  _onActionSlot(act) {
    if (act === 'steal') {
      this.state.armedSteal = !this.state.armedSteal;
      this._paintActionSlots();
      // The lead is drawn from `_syncBaseRunners`, which reads `armedSteal` - so the figure steps
      // off the bag the instant the well lights up.
      this._runnerStanding = {};
      if (!this._flightActive) this._drawStaticField();
    } else if (act === 'pickoff') {
      if (this._onPickoff) this._onPickoff();
    }
  }

  /** Playtest 1, batch 2 (2026-09-23): pointerdown/touchstart on the BUNT well - Matt: "if I hold
   *  it down, the bat should stay there." Squares the batter the instant the finger is down, not
   *  only once READY is tapped, since the whole pitch is now covered by the hold, not just the
   *  wind-up. `_buntRelease` is bound at `document`, not this button, because `_paintActionSlots()`
   *  rebuilds the well's own DOM on every repaint (READY's own tap included) - an element-scoped
   *  listener would be dropped mid-hold the instant that happens. Both `touchend`/`touchcancel` and
   *  `pointerup`/`pointercancel` are covered, the same dual path the main button already uses.
   *
   *  A REAL, LOAD-BEARING REASON this matches the SPECIFIC touch/pointer that pressed this well,
   *  never just "any touchend/pointerup anywhere": a player has to be able to hold Bunt with one
   *  thumb and tap READY with the other, and a touchend from that OTHER tap bubbles to `document`
   *  exactly like this well's own would - a listener keyed on event TYPE alone would end the hold
   *  the instant READY is tapped, before the wind-up even starts. Found by driving this end to end
   *  (a scratch diagnostic script, not read off the code): the first build of this method armed the
   *  well, then measured `armedBunt: false` by the time the pitch's own flight began, entirely from
   *  READY's own touchend bubbling up to this same `document` listener. Once THIS press carries a
   *  real identity (`e.changedTouches[0].identifier` for a real touch, `e.pointerId` for a mouse/
   *  pen), any release that does not carry the SAME identity for the SAME input family is ignored
   *  outright - never a fallback match, or a plain touchend from an unrelated tap would still slip
   *  through. Only a press with NO identity at all (a bare `new Event(...)`, which carries neither)
   *  falls back to matching any release, which is what keeps a test dispatching bare events simple
   *  when it is not exercising this multi-touch distinction on purpose. */
  _onBuntDown(e) {
    if (this._buntHeld) return;
    this._buntHeld = true;
    this.state.armedBunt = true;
    this._paintActionSlots();
    this._paintModeLabels();
    this.actors.play('batter', 'Bunt');
    if (!this._flightActive) this._drawStaticField();
    const touchId = e && e.changedTouches && e.changedTouches.length ? e.changedTouches[0].identifier : null;
    const pointerId = e && e.pointerId !== undefined ? e.pointerId : null;
    const hasIdentity = touchId != null || pointerId != null;
    const matches = (ev) => {
      if (!hasIdentity) return true;
      if (ev.type === 'touchend' || ev.type === 'touchcancel') {
        if (touchId == null) return false;
        const touches = ev.changedTouches;
        return !!touches && Array.prototype.some.call(touches, (t) => t.identifier === touchId);
      }
      if (ev.type === 'pointerup' || ev.type === 'pointercancel') {
        return pointerId != null && ev.pointerId === pointerId;
      }
      return false;
    };
    this._buntRelease = (ev) => { if (matches(ev)) this._onBuntUp(); };
    document.addEventListener('touchend', this._buntRelease);
    document.addEventListener('touchcancel', this._buntRelease);
    document.addEventListener('pointerup', this._buntRelease);
    document.addEventListener('pointercancel', this._buntRelease);
  }

  /** The finger lifts - "release pulls the bat back." Two real cases: released before a pitch was
   *  even thrown (nothing further to do beyond dropping the arm), or released while a pitch is in
   *  flight, in which case `_resolveBuntTake` (set by `HumanAgent.decideSwing`'s own bunt branch)
   *  is what actually resolves that pitch as a take - "a bunt isn't a swing," so letting go before
   *  the ball arrives is simply not swinging at it. `_endBuntHold()` (and so this method) can only
   *  ever fire while the hold is still live, which is exactly what makes "releasing after the pitch
   *  is past does nothing" true for free: the crossing check clears the hold itself the instant it
   *  resolves the pitch, so a real release after that point finds no listener left to call. */
  _onBuntUp() {
    if (!this._buntHeld) return;
    this._endBuntHold();
    const takeResolve = this._resolveBuntTake;
    this._resolveBuntTake = null;
    if (takeResolve) {
      takeResolve();
    } else {
      this.state.armedBunt = false;
      this._paintActionSlots();
      this._paintModeLabels();
    }
    if (!this.destroyed) this.actors.idle('batter');
  }

  /** The one place the hold's own document listeners are removed - a real release (`_onBuntUp`),
   *  the crossing check resolving the pitch on its own (`HumanAgent.decideSwing`, through
   *  `_clearArmed`), and a mid-hold `destroy()` all funnel through here so there is exactly one
   *  way to stop listening, never three copies of the same four `removeEventListener` calls. */
  _endBuntHold() {
    if (this._buntRelease) {
      document.removeEventListener('touchend', this._buntRelease);
      document.removeEventListener('touchcancel', this._buntRelease);
      document.removeEventListener('pointerup', this._buntRelease);
      document.removeEventListener('pointercancel', this._buntRelease);
      this._buntRelease = null;
    }
    this._buntHeld = false;
  }

  /** RA: both one-pitch arms, cleared the moment the pitch that carried them resolves. Called from
   *  the two places a batting decision is actually returned (`HumanAgent.decideSwing`'s swing tap
   *  and its take timeout), never from an event handler - the decision object has already been
   *  built by then, so clearing here cannot change what the engine was told. Batch 2: also ends a
   *  live bunt hold (`_endBuntHold`), since the pitch that hold was covering has just resolved one
   *  way or another. */
  _clearArmed() {
    this._endBuntHold();
    this.state.armedSteal = false;
    this.state.armedBunt = false;
    this._runnerStanding = {};
    this._paintActionSlots();
    this._paintModeLabels();
  }

  /** The main button's word (PITCH / READY / SWING) and the pad's head row, repainted together
   *  because they are two halves of one statement: what the RIGHT control does now, and what the
   *  LEFT one cycles. `state.actionLabel` is set by whichever HumanAgent turn is live. */
  _paintModeLabels() {
    const label = this.rootEl.querySelector('[data-role="ringlabel"]');
    const key = this.state.actionLabel || (this.state.mode === 'pitching' ? 'act_pitch' : 'act_ready');
    if (label) label.textContent = t(key);
    const btn = this.rootEl.querySelector('[data-role="mainbtn"]');
    if (btn) btn.setAttribute('aria-label', t(key));
    const pad = this.rootEl.querySelector('[data-role="pad"]');
    if (pad) pad.dataset.mode = this.state.mode === 'pitching' ? 'pitching' : 'batting';
    const head = this.rootEl.querySelector('[data-role="padhead"]');
    if (!head) return;
    if (this.state.mode === 'pitching') {
      head.innerHTML = `<div class="bb-pad-tile is-sel">${t('pitchname_' + this.state.selectedPitch)}</div>`;
    } else if (this.state.armedBunt) {
      // RA (docs/BASEBALL-3D-BUILD.md section 9): "the mode bar highlights BUNT". Two tiles, the
      // same two this row always has (fixed geometry - nothing in this band may change size or
      // count between states), with the FIRST one reading BUNT and selected: in bunt mode the
      // contact/power circle is not what the pitch is met with, so naming the mode there would be
      // saying something untrue. The second tile still names the mode the batter will be back in
      // the moment the bunt clears.
      head.innerHTML = `<div class="bb-pad-tile is-sel">\u25CF ${t('mode_bunt')}</div>`
        + `<div class="bb-pad-tile">${t('mode_' + this.state.battingMode)}</div>`;
    } else {
      head.innerHTML = ['contact', 'power'].map((m) => (
        `<div class="bb-pad-tile${m === this.state.battingMode ? ' is-sel' : ''}">${m === this.state.battingMode ? '\u25CF ' : ''}${t('mode_' + m)}</div>`
      )).join('');
    }
  }

  /** Redraw the Swing/Pitch button in one state - see ring.js's own header for why this is a
   *  single canvas rather than a CSS-colored button overlapping an SVG ring. R2 deleted the meter
   *  that used to sweep around it, so the only states left are idle and pressed. */
  _paintRing(state) {
    const cv = this.rootEl.querySelector('[data-role="ringcanvas"]');
    if (!cv) return;
    drawRingState(cv, state);
  }

  /** The pad's own marker, from `this.cursor` (zone units) through this state's travel. R8: the
   *  exact inverse of `_setCursorFromPad`'s own sign, so the marker always sits under the finger
   *  that put it there - see `PAD_X_SIGN`'s own header. */
  _paintPadMarker() {
    const marker = this.rootEl && this.rootEl.querySelector('[data-role="padmarker"]');
    if (!marker) return;
    const mode = this.state.mode === 'pitching' ? 'pitching' : 'batting';
    const travel = PAD_TRAVEL[mode];
    const sign = PAD_X_SIGN[mode];
    const fx = Math.max(-1, Math.min(1, (sign * this.cursor.x) / travel.x));
    const fy = Math.max(-1, Math.min(1, this.cursor.y / travel.y));
    marker.style.left = (50 + fx * 45) + '%';
    marker.style.top = (50 - fy * 45) + '%';
  }

  /** THE CURSOR, in zone units, from a point inside the pad. The pad's full half-width is that
   *  state's own travel (`PAD_TRAVEL`), so the finger and the cursor move together 1:1 in pad
   *  units and the zone box sits in the middle of the square at |u| <= 1.
   *
   *  R8 (item 1): `PAD_X_SIGN` flips x for PITCHING only - the pad is flat screen space with no
   *  camera, so "finger right" has to become the engine x that the LIVE camera actually draws on
   *  the right, and that is +x for the batter camera but -x for the pitcher camera (world +x is
   *  screen-left there - see `PAD_X_SIGN`'s own header). The engine's own aim is untouched: `this.
   *  cursor` is what `_throw`/`decideSwing` read verbatim as `{x, y}`, and its +x still means
   *  "toward first base" exactly as it always has. */
  _setCursorFromPad(clientX, clientY, padRect) {
    const mode = this.state.mode === 'pitching' ? 'pitching' : 'batting';
    const travel = PAD_TRAVEL[mode];
    const sign = PAD_X_SIGN[mode];
    const fx = Math.max(-1, Math.min(1, ((clientX - padRect.left) / padRect.width) * 2 - 1));
    const fy = Math.max(-1, Math.min(1, ((clientY - padRect.top) / padRect.height) * 2 - 1));
    this.cursor = { x: sign * fx * travel.x, y: -fy * travel.y };   // screen down is zone DOWN
    this._paintPadMarker();
    if (!this._flightActive) this._drawStaticField();
    else this._drawOverlay(this.state.mode === 'pitching' ? 'pitching' : 'batting');
  }

  /** Cycle whatever the LEFT control cycles in this state: the pitch type (unlocked ones only,
   *  the same list the strip shows) or the batting mode. The reference game's left button does
   *  exactly this when it is not being dragged. */
  _cyclePad() {
    if (this.state.mode === 'pitching') {
      const list = this.state.unlockedPitches;
      const i = list.indexOf(this.state.selectedPitch);
      this.state.selectedPitch = list[(i + 1) % list.length];
      this._paintStrip();
    } else {
      this.state.battingMode = this.state.battingMode === 'power' ? 'contact' : 'power';
    }
    this._paintModeLabels();
    if (!this._flightActive) this._drawStaticField();
  }

  _bindControlInput() {
    const pad = this.rootEl.querySelector('[data-role="pad"]');
    const mainBtn = this.rootEl.querySelector('[data-role="mainbtn"]');
    pad.style.touchAction = 'none';
    mainBtn.style.touchAction = 'none';

    // THE PAD (R2): a 2-D drag, bound to the pad element only (root CLAUDE.md's "never put a
    // touchmove listener on document"). A press that never travels PAD_TAP_SLOP_PX is a TAP and
    // cycles instead of moving the cursor, so a thumb landing on the pad to change pitch does not
    // also fling the aim into the corner it landed in.
    let padDown = false, padMoved = false, padFrom = null, padRect = null;
    const padStart = (x, y) => {
      padDown = true; padMoved = false; padFrom = { x, y };
      padRect = pad.getBoundingClientRect();
    };
    const padMove = (x, y) => {
      if (!padDown) return;
      if (!padMoved && Math.hypot(x - padFrom.x, y - padFrom.y) < PAD_TAP_SLOP_PX) return;
      padMoved = true;
      this._setCursorFromPad(x, y, padRect);
    };
    const padEnd = () => {
      if (padDown && !padMoved) this._cyclePad();
      padDown = false;
    };
    pad.addEventListener('touchstart', (e) => { e.preventDefault(); padStart(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
    pad.addEventListener('touchmove', (e) => { e.preventDefault(); padMove(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
    pad.addEventListener('touchend', (e) => { e.preventDefault(); padEnd(); });
    pad.addEventListener('touchcancel', () => { padDown = false; });
    pad.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; padStart(e.clientX, e.clientY); });
    pad.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; padMove(e.clientX, e.clientY); });
    this._onWindowPointerUp = (e) => { if (e.pointerType === 'touch') return; padEnd(); };
    window.addEventListener('pointerup', this._onWindowPointerUp);

    // Main button: Hill Climb's rapid-tap cure, verbatim shape - non-passive touchstart, touch
    // drives it directly, pointer events ignore pointerType==='touch'. R2: every use of it is now
    // a TAP (tap PITCH, tap READY, tap SWING), so the hold clock the charged swing and the pitch
    // meter both read is gone; `_onMainDown` is the whole input.
    const onDown = () => {
      mainBtn.classList.add('is-down');
      this._paintRing('down');
      if (this._onMainDown) this._onMainDown();
    };
    const onUp = () => {
      mainBtn.classList.remove('is-down');
      this._paintRing('idle');
      if (this._onMainUp) this._onMainUp();
    };
    mainBtn.addEventListener('touchstart', (e) => { e.preventDefault(); onDown(); }, { passive: false });
    mainBtn.addEventListener('touchend', (e) => { e.preventDefault(); onUp(); });
    mainBtn.addEventListener('touchcancel', (e) => { e.preventDefault(); onUp(); });
    mainBtn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; onDown(); });
    mainBtn.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') return; onUp(); });
  }

  // -------------------------------------------------------------------------------- engine glue
  async _onEngineEvent(type, payload) {
    if (this.destroyed) return;
    // R15-B item 2/5: a career game collects its own event stream for `gameStatsFromEvents`
    // (career.js) once the game ends, and checkpoints locally at every pitch boundary - see the
    // 'count'/'atBatEnd' branches below for where the boundary actually is.
    if (this.careerGame && this._careerEvents) this._careerEvents.push({ type, payload, t: Date.now() });   // t: private play log only (2026-11-25)
    else if (!this.careerGame && this._qpEvents && this._qpEvents.length < 8000) this._qpEvents.push({ type, payload });
    if (type === 'gameStart') {
      // Playtest 1 batch 3, item 3: the pre-game intro. `game.js`'s own `playGame()` awaits this
      // event before it ever emits 'halfInningStart', so the whole rest of the game loop is
      // naturally gated behind it - no separate flag needed, the same way every other awaited
      // event here already serializes the engine against the UI.
      await this._playIntro();
    } else if (type === 'halfInningStart') {
      const swap = () => {
        // R15-B: which SIDE bats first is universal (away bats the top of every inning) but which
        // one is the HUMAN is not, once a career opponent can be home. Quick Play's `playerSide` is
        // always 'away', so this is unchanged there.
        const battingSide = this.game.half === 'top' ? 'away' : 'home';
        this.state.mode = battingSide === this.playerSide ? 'batting' : 'pitching';
        this.state.lastPitches = [];
        // R2: the RIGHT button's word belongs to whichever turn is live, and between halves there
        // is none - clearing it lets `_paintModeLabels` fall back to this state's own first word
        // (PITCH or READY) instead of leaving the last one up for the beat before the turn starts.
        this.state.actionLabel = null;
        this.actors.idle('batter'); this.actors.idle('pitcher');
        this._paintHud(); this._paintStrip(); this._paintActionSlots(); this._paintModeLabels();
        // R8 (item 5): the strip's own height now DEPENDS on `state.mode` (32px batting, 108px
        // pitching - `_paintStrip`'s own header), so `.bb-field-wrap` changes size on every
        // half-inning swap where the strip does. The `ResizeObserver` above only watches the
        // OUTER mount host (`.bb-root` is always viewport-sized, so an internal flex reflow never
        // fires it) - `_sizeCanvas`, when it exists, re-measures the field band and resizes both
        // canvases; this and the `_drawStaticField()` two lines down run in the same synchronous
        // tick as the strip's own class flip, with no `await` between them, so the browser never
        // paints the in-between state - the resize itself is never seen, only its result.
        if (this._sizeCanvas) this._sizeCanvas();
        this._drawStaticField();
      };
      if (this._pendingHalfSwap) {
        // A real half-inning transition (not the game's very first half, where there is nothing
        // to swap FROM and no beat to split). Playtest 1 batch 3, item 5: `_playHalfInningSwap`
        // (the whole team's own jog off/on) replaces the old `_crossFadeSwap` here - instant under
        // reduced motion, exactly like the fade it replaces.
        this._pendingHalfSwap = false;
        await this._playHalfInningSwap(swap);
        this._setLine1(''); this._setLine2('');
      } else {
        swap();
      }
    } else if (type === 'atBatStart') {
      // R3: the defense's current shift for this at-bat (additive on the event, `game.js`'s own
      // `_shiftDegFor`) - what `_syncFielders` rotates the outfielders by. It cannot change again
      // until the NEXT at-bat (nothing in this engine re-shifts mid-at-bat).
      this._currentShiftDeg = payload.shiftDeg || 0;
      this._paintHud();
    } else if (type === 'count') {
      this._careerCheckpoint();
      this._paintHud();
      // R4 (docs/BASEBALL-3D-BUILD.md section 9): Line 1/Line 2 (`.bb-lines`, the band's bottom)
      // go EMPTY on a pitch - the verdict word, the pitch readout and the swing line all moved into
      // the pop itself, anchored over the batter. `_settleAtBat` still sets Line 1 to the at-bat's
      // own outcome word (Single/Strikeout/...) below; that is unchanged.
      this._setLine1(''); this._setLine2('');
      // STAGE 8 row 5: the strip tile (type, mph AND the (bullet)/(square) result mark) is pushed
      // and painted HERE, at plate crossing - the same moment the pop's pitch line already reads -
      // never at the pitch DECISION (`decideSwing`'s own header explains why that read as
      // precognition).
      this._flushPendingPitch();
      // Playtest 1 (Matt, 2026-09-23): Early/Late/Perfect only when the PLAYER bats - a CPU
      // batter's swing shows its plain verdict (Strike/Foul) instead. Overrules design doc section
      // 8's "Fooled feedback" pop for the CPU.
      const timingWord = this._humanBatting() ? payload.timingWord : null;
      const opts = { pitchLine: this._pitchReadout(), swingLine: this._swingLine(payload.verdict, timingWord) };
      if (timingWord) {
        this._showPop(t('v_' + payload.timingWord), payload.timingWord, opts);
      } else if (payload.verdict === 'ball') {
        this._showPop(t('v_ball'), 'ball', opts);
      } else if (payload.verdict === 'strike' || payload.verdict === 'miss') {
        // A CPU swing-and-miss (no timing word since playtest 1) is simply a strike.
        this._showPop(t('v_strike'), 'strike', opts);
      } else if (payload.verdict === 'foul') {
        this._showPop(t('v_foul'), 'foul', opts);
      }
      // R2 (handoff section 5): "the verdict holds for resultMs, then betweenMs passes, then the
      // wind-up runs for windupMs, then the flight." `_settleAtBat` already applies the same
      // result-hold + between-pitch gap when a pitch CONCLUDES the at-bat; this is the other
      // case - a plain ball/strike/foul that doesn't - so every pitch gets the identical pause
      // before the next one's wind-up begins (`_stepWindup`, already wired since commit 3).
      //
      // BUT: game.js emits 'count' for EVERY pitch that doesn't put the ball in play, strikeout
      // and walk included - it checks the strikeout/walk thresholds and emits 'atBatEnd' right
      // AFTER this handler returns, on the exact same pitch. Pausing here too doubled the beat on
      // those two outcomes (resultMs+betweenMs from this handler, then resultMs+betweenMs again
      // from `_settleAtBat`) - a review fix. So: skip the pause here when this count is about to
      // conclude the at-bat, and let `_settleAtBat`'s own (single) pause cover it instead.
      const strikeoutPending = payload.strikes >= SETTINGS.MECHANICS.strikesForOut;
      const walkPending = payload.balls >= SETTINGS.MECHANICS.ballsForWalk;
      if (!strikeoutPending && !walkPending) {
        await sleep(RESULT_MS);
        await sleep(BETWEEN_MS);
      }
    } else if (type === 'pitch') {
      // Handled inline by HumanAgent while the ball is in flight (it owns the visual) - but Line
      // 2 (SPEC.md section 5: "pitch name and mph, painted the instant the ball crosses the
      // plate") needs to know WHICH pitch just resolved once 'count'/'atBatEnd' fires, so the
      // type rides here, at release, and is read back out at crossing.
      this.state.pendingPitchType = payload.type;
    } else if (type === 'swing') {
      // BB-3b commit 4: additive event (game.js) - the only way this UI learns the CPU batter
      // swung when the HUMAN is pitching (the decision is otherwise made and consumed entirely
      // inside playAtBat). Only relevant in the pitching state, where the away batter is what's
      // on screen (see field.js's header - the near-box figure is always whichever team is
      // BATTING). Irrelevant while batting (the human's own swing already plays its own Swing
      // clip directly via HumanAgent.decideSwing's settle()).
      if (this.state.mode === 'pitching') {
        if (payload.bunt) {
          // RA: the CPU batter squared to bunt. It is a LOOP, held from here through contact, so
          // there is no swing to snap into and the ordinary cross-fade is right.
          this.actors.play('batter', 'Bunt');
        } else if (payload.action === 'swing') {
          // STAGE 7 (docs/BASEBALL-3D-BUILD.md section 7, row 4): fade:0 - a swing is a snap, never
          // a 150ms dissolve in from Idle.
          this.actors.play('batter', 'Swing', { markAtMs: 80, fade: 0 });
        } else {
          this.actors.idle('batter');
          this._drawStaticField();
        }
      }
    } else if (type === 'pickoff') {
      // RA (docs/BASEBALL-3D-BUILD.md section 9): the throw over to first, the whole 1.5 s beat.
      // AWAITED, unlike the steal below: the engine goes straight back to the next pitch decision
      // the instant this resolves, so this IS the beat rather than something running beside one.
      await this._playPickoff(payload);
    } else if (type === 'steal') {
      // RA: the runner's own run, started here and deliberately NOT awaited - it has to run
      // alongside the verdict beat the 'count' event is about to hold (`_animateSteal`'s own
      // header), never in front of it, or every steal would add a second to the game's cadence.
      this._animateSteal(payload);
    } else if (type === 'atBatEnd') {
      this._careerCheckpoint();
      this._careerSaveAtBat();
      this._paintHud();
      await this._settleAtBat(payload);
    } else if (type === 'halfInningEnd') {
      // First half of the 3000ms beat (SPEC.md section 5); the 'halfInningStart' that follows
      // (always immediately - nothing awaits between the two in game.js's own loop) runs the
      // jog swap (`_playHalfInningSwap`, batch 3) and holds the second half, then clears both lines.
      this._setLine1(t('half_end'));
      this._pendingHalfSwap = true;
      await sleep(BETWEEN_MS / 2);
    } else if (type === 'gameEnd') {
      // The end modal (_showEndModal, via the playGame().then() in _startGame) covers this
      // whole screen anyway, but a game that ends ON a half-inning-ending pitch never gets a
      // following 'halfInningStart' to clear the "Side retired" beat's own text (there is no
      // next half) - clear defensively rather than leave it stuck under the modal.
      this._pendingHalfSwap = false;
      this._setLine1(''); this._setLine2('');
    }
  }

  /** Playtest 1 batch 3, item 3: the pre-game intro. Runs once, on the engine's own 'gameStart'
   *  event (the ONE event `game.js`'s `playGame()` awaits before it ever emits 'halfInningStart'),
   *  so nothing about the ordinary game loop needs to know it happened: an overhead camera, the
   *  fielding team running out of its own dugout (`DUGOUT_POS`, field.js) to position, the first
   *  batter walking to the box, the umpire's "PLAY BALL!", then the ordinary batter/pitcher camera
   *  and the game starts for real. Reduced motion (or a tap, mid-beat) skips straight to exactly
   *  the positions `_syncActors()` would have placed everyone at anyway - never the dugouts, so a
   *  reduced-motion player never even sees them empty for a frame.
   *
   *  `_renderPlay()` has already drawn every actor standing in his ordinary spot by the time this
   *  runs (its own `idle()` calls) - the very first thing this method does, before any `await`, is
   *  jump them all back to their dugouts SYNCHRONOUSLY, so the "run out" is the first thing a
   *  player actually sees rather than a flash of the finished picture first (no browser paint can
   *  land between two synchronous calls in the same tick). */
  async _playIntro() {
    if (this.destroyed || !this.actors || !this.game) return;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const defenseSide = battingSide === 'away' ? 'home' : 'away';
    const fenceFt = this._fenceFt();
    const flip = this._currentBatterFlip();
    const boxPos = { x: flip ? BATTER_BOX.x : -BATTER_BOX.x, y: 0, z: BATTER_BOX.z };
    if (this._skipFlowAnim()) {
      for (const role of FIELDER_ROLES) {
        const pos = this._fielderStand(role, fenceFt, 0);
        if (pos) this.actors.setActor(role, { side: defenseSide, pos, heightFt: FIGURE_HEIGHT_FT, facingRad: FIELDER_FACING_RAD });
      }
      this.actors.setActor('pitcher', { side: defenseSide, pos: { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: PITCHER_FACING_RAD });
      this.actors.setActor('catcher', { side: defenseSide, pos: { x: CATCHER.x, y: 0, z: CATCHER.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: CATCHER_FACING_RAD });
      this.actors.setActor('batter', { side: battingSide, pos: boxPos, heightFt: FIGURE_HEIGHT_FT, facingRad: BATTER_FACING_RAD, mirrored: flip });
      this.actors.setCamera(this.state.mode === 'pitching' ? 'pitcher' : 'batter');
      this._drawStaticField();
      return;
    }

    this._cutawayUp = true;   // the same "ordinary sync must not fight this animation" guard the
                               // ball-in-play cutaway uses (`_drawStaticField`'s own header)
    const defenseDugout = DUGOUT_POS[defenseSide];
    const offenseDugout = DUGOUT_POS[battingSide];
    for (const role of FIELDER_ROLES) {
      this.actors.setActor(role, { side: defenseSide, pos: defenseDugout, heightFt: FIGURE_HEIGHT_FT, facingRad: 0 });
    }
    this.actors.setActor('pitcher', { side: defenseSide, pos: defenseDugout, heightFt: FIGURE_HEIGHT_FT, facingRad: 0 });
    this.actors.setActor('catcher', { side: defenseSide, pos: defenseDugout, heightFt: FIGURE_HEIGHT_FT, facingRad: 0 });
    this.actors.setActor('batter', { side: battingSide, pos: offenseDugout, heightFt: FIGURE_HEIGHT_FT, facingRad: BATTER_FACING_RAD, mirrored: flip });
    this.actors.setUmpire({ pos: { x: UMPIRE.x, y: 0, z: UMPIRE.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: UMPIRE_FACING_RAD });
    this.actors.setCamera('overhead');

    const skipRef = { skipped: false };
    const onTap = () => { skipRef.skipped = true; };
    this.rootEl.addEventListener('pointerdown', onTap, { capture: true, passive: true });
    const cleanup = () => this.rootEl.removeEventListener('pointerdown', onTap, true);

    const runs = [];
    for (const role of FIELDER_ROLES) {
      const pos = this._fielderStand(role, fenceFt, 0);
      if (pos) runs.push(this._animateActorTo(role, defenseSide, defenseDugout, pos, { durationMs: INTRO_FIELDER_RUN_MS, clip: 'Run', skipRef, facingRad: FIELDER_FACING_RAD }));
    }
    runs.push(this._animateActorTo('pitcher', defenseSide, defenseDugout, { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, { durationMs: INTRO_FIELDER_RUN_MS, clip: 'Run', skipRef, facingRad: PITCHER_FACING_RAD }));
    runs.push(this._animateActorTo('catcher', defenseSide, defenseDugout, { x: CATCHER.x, y: 0, z: CATCHER.z }, { durationMs: INTRO_FIELDER_RUN_MS, clip: 'Run', skipRef, facingRad: CATCHER_FACING_RAD }));
    await Promise.all(runs);
    if (this.destroyed) { cleanup(); return; }

    await this._animateActorTo('batter', battingSide, offenseDugout, boxPos, { durationMs: INTRO_BATTER_WALK_MS, clip: 'Walk', skipRef, facingRad: BATTER_FACING_RAD, mirrored: flip });
    if (this.destroyed) { cleanup(); return; }

    this._showBigWord(t('play_ball'), PLAY_BALL_MS, { small: true });
    await this._skippableSleep(PLAY_BALL_MS, skipRef);
    cleanup();
    if (this.destroyed) return;
    this._cutawayUp = false;
    this.actors.setCamera(this.state.mode === 'pitching' ? 'pitcher' : 'batter');
    this._drawStaticField();
  }

  /** Playtest 1 batch 3, item 5: replaces the old `_crossFadeSwap` for a REAL half-inning
   *  transition (the game's very first half has nothing to swap FROM - `_onEngineEvent`'s own
   *  `_pendingHalfSwap` guard, unchanged). `this.game.half` is already the UPCOMING half by the
   *  time this runs (the 'halfInningStart' payload carries it), so "outgoing"/"incoming" read off
   *  it directly: the team that was just fielding is the team about to bat, and vice versa - one
   *  jog off (every fielder plus the last batter, to their OWN team's dugout), one jog on (the new
   *  defense from ITS dugout to its spots, the new leadoff batter from HIS to the box), then
   *  `swap()` - the existing state/HUD update this replaces the fade around - runs once, against
   *  exactly the positions the jog just finished at, so nothing visibly moves a second time. */
  async _playHalfInningSwap(swap) {
    if (this.destroyed || !this.actors || !this.game) { swap(); return; }
    if (this._skipFlowAnim()) { swap(); return; }
    const newBattingSide = this.game.half === 'top' ? 'away' : 'home';
    const newDefenseSide = newBattingSide === 'away' ? 'home' : 'away';
    const oldDefenseSide = newBattingSide;   // was fielding, about to bat
    const oldBattingSide = newDefenseSide;   // was batting, about to field
    const fenceFt = this._fenceFt();

    this._cutawayUp = true;
    this.actors.setCamera('overhead');
    const skipRef = { skipped: false };
    const onTap = () => { skipRef.skipped = true; };
    this.rootEl.addEventListener('pointerdown', onTap, { capture: true, passive: true });
    const cleanup = () => this.rootEl.removeEventListener('pointerdown', onTap, true);

    // PASS 1: everyone currently on the field/at the plate jogs to their OWN team's dugout. The
    // batter's own FROM position uses `mirroredOf` (his stance as it stands right now), not
    // `_currentBatterFlip()` - `this.game.half` has already flipped, so that call would answer for
    // the NEXT half's leadoff batter, not the one who just finished this one.
    const off = [];
    for (const role of FIELDER_ROLES) {
      const pos = this._fielderStand(role, fenceFt, this._currentShiftDeg || 0);
      if (pos) off.push(this._animateActorTo(role, oldDefenseSide, pos, DUGOUT_POS[oldDefenseSide], { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef }));
    }
    off.push(this._animateActorTo('pitcher', oldDefenseSide, { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, DUGOUT_POS[oldDefenseSide], { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef }));
    off.push(this._animateActorTo('catcher', oldDefenseSide, { x: CATCHER.x, y: 0, z: CATCHER.z }, DUGOUT_POS[oldDefenseSide], { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef }));
    const oldFlip = this.actors.mirroredOf('batter');
    const oldBoxPos = { x: oldFlip ? BATTER_BOX.x : -BATTER_BOX.x, y: 0, z: BATTER_BOX.z };
    off.push(this._animateActorTo('batter', oldBattingSide, oldBoxPos, DUGOUT_POS[oldBattingSide], { durationMs: HALF_SWAP_JOG_MS, clip: 'Walk', skipRef }));
    await Promise.all(off);
    if (this.destroyed) { cleanup(); swap(); return; }

    // PASS 2: the new defense takes the field from ITS dugout, the new leadoff batter walks up
    // from his - `swap()` has not run yet, so nothing here has been painted by the ordinary sync.
    const on = [];
    for (const role of FIELDER_ROLES) {
      const pos = this._fielderStand(role, fenceFt, 0);
      if (pos) on.push(this._animateActorTo(role, newDefenseSide, DUGOUT_POS[newDefenseSide], pos, { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef, facingRad: FIELDER_FACING_RAD }));
    }
    on.push(this._animateActorTo('pitcher', newDefenseSide, DUGOUT_POS[newDefenseSide], { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef, facingRad: PITCHER_FACING_RAD }));
    on.push(this._animateActorTo('catcher', newDefenseSide, DUGOUT_POS[newDefenseSide], { x: CATCHER.x, y: 0, z: CATCHER.z }, { durationMs: HALF_SWAP_JOG_MS, clip: 'Run', skipRef, facingRad: CATCHER_FACING_RAD }));
    const newFlip = this._currentBatterFlip();   // correct here - `this.game.half` already reads newBattingSide
    const newBoxPos = { x: newFlip ? BATTER_BOX.x : -BATTER_BOX.x, y: 0, z: BATTER_BOX.z };
    on.push(this._animateActorTo('batter', newBattingSide, DUGOUT_POS[newBattingSide], newBoxPos, { durationMs: HALF_SWAP_JOG_MS, clip: 'Walk', skipRef, facingRad: BATTER_FACING_RAD, mirrored: newFlip }));
    await Promise.all(on);
    cleanup();
    if (this.destroyed) { swap(); return; }
    swap();
    this._cutawayUp = false;
    this.actors.setCamera(this.state.mode === 'pitching' ? 'pitcher' : 'batter');
    this._drawStaticField();
  }

  /** Playtest 1 batch 3, item 4: after every out that does not end the half, the batter walks back
   *  to his own dugout and the same actor (recast - there is one 'batter' mesh) walks back in as
   *  the NEXT batter. On a hit or a walk `batterOut` is false: the batter who just finished is a
   *  RUNNER now (a different actor entirely - 'rb', or a base slot), so only the walk-IN half runs,
   *  leaving the box empty for exactly as long as it takes the next batter to reach it, the same
   *  gap a real broadcast shows. Skipped entirely when this out ends the half-inning -
   *  `_playHalfInningSwap` (the whole team's own jog) covers that batter as part of its own PASS 1,
   *  or the two would double up. */
  async _playBatterChange(batterOut) {
    if (this.destroyed || !this.actors || !this.game) return;
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const dugout = DUGOUT_POS[battingSide];
    const flip = this._currentBatterFlip();
    const boxPos = { x: flip ? BATTER_BOX.x : -BATTER_BOX.x, y: 0, z: BATTER_BOX.z };
    if (this._skipFlowAnim()) {
      this.actors.setActor('batter', { side: battingSide, pos: boxPos, heightFt: FIGURE_HEIGHT_FT, facingRad: BATTER_FACING_RAD, mirrored: flip });
      this._drawStaticField();
      return;
    }
    this._cutawayUp = true;
    const skipRef = { skipped: false };
    const onTap = () => { skipRef.skipped = true; };
    this.rootEl.addEventListener('pointerdown', onTap, { capture: true, passive: true });
    const cleanup = () => this.rootEl.removeEventListener('pointerdown', onTap, true);
    if (batterOut) {
      // The outgoing batter's own mirrored state is whatever it already is (`_currentBatterFlip()`
      // now answers for the NEXT batter, the lineup pointer having already advanced - `game.js`'s
      // `_advanceLineup` runs before every 'atBatEnd') - leave `mirrored` unset so `setActor` keeps it.
      await this._animateActorTo('batter', battingSide, boxPos, dugout, { durationMs: BATTER_WALK_LEG_MS, clip: 'Walk', skipRef, facingRad: BATTER_FACING_RAD });
      if (this.destroyed) { cleanup(); return; }
      await this._skippableSleep(BATTER_WALK_GAP_MS, skipRef);
    } else {
      this.actors.setActor('batter', { side: battingSide, pos: dugout, heightFt: FIGURE_HEIGHT_FT, facingRad: BATTER_FACING_RAD, mirrored: flip });
    }
    if (!this.destroyed && this.actors) {
      await this._animateActorTo('batter', battingSide, dugout, boxPos, { durationMs: BATTER_WALK_LEG_MS, clip: 'Walk', skipRef, facingRad: BATTER_FACING_RAD, mirrored: flip });
    }
    cleanup();
    if (this.destroyed) return;
    this._cutawayUp = false;
    this._drawStaticField();
  }

  /** R15-B item 2: called on every pitch boundary ('count' for a pitch that does not conclude the
   *  at-bat, 'atBatEnd' for one that does - together, every single pitch) - `checkpoint()`
   *  (career.js) replaces `state.game.snap` with the engine's own fresh `snapshot()`, and
   *  `saveCheckpoint` (career-io.js) writes it LOCAL ONLY, no network (doc section 15's own per-
   *  at-bat push cadence). A no-op for Quick Play (`this.careerGame` false). */
  _careerCheckpoint() {
    if (!this.careerGame || !this.career || !this.game) return;
    this.career.state = checkpoint(this.career.state, this.game.snapshot());
    const saved = saveCheckpoint(this.career.state);
    if (saved) this.career.doc = saved;
  }

  /** R15-B item 2: every at-bat end also pushes remotely, coalesced and NOT awaited (career-io.js's
   *  own `saveAtBat` - an at-bat must not wait on a network round trip). */
  _careerSaveAtBat() {
    if (!this.careerGame || !this.career) return;
    saveAtBat(this.career.state);
  }

  /** R4 (docs/BASEBALL-3D-BUILD.md section 9): true whenever the OS/browser asks for reduced
   *  motion. Read fresh every call (never cached) - the same check `_runMarkerHold` already makes
   *  inline; this is the one place the R4 effects (fire trail, contact burst, HOME RUN
   *  confetti/scale) gate through, so there is exactly one query to keep honest rather than
   *  several copies of the same media-query string. */
  _reducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  }

  /** Playtest 1 batch 3: whether the intro/half-inning-swap/batter-change beats should skip
   *  straight to their end state - `_reducedMotion()`, OR `navigator.webdriver` (true for every
   *  Playwright/automation-driven page, never for a real player's browser). The device suite
   *  (`test-baseball-device.mjs`) mounts dozens of short, timing-sensitive probes that tap Play
   *  and immediately drive the game; none of them are testing THIS beat's own motion (that is
   *  what a dedicated probe is for - see this file's own header), so the fixed ~5s intro and the
   *  per-out/per-half beats would otherwise multiply the whole suite's real runtime for no signal
   *  anyone reads. A real device never sets `navigator.webdriver`, so a real player never sees a
   *  beat skip for this reason. */
  _skipFlowAnim() {
    return this._reducedMotion() || (typeof navigator !== 'undefined' && navigator.webdriver === true);
  }

  /** R4: the batter's own head, in world feet - 6.9 ft above his stand position. There is only
   *  ONE batter figure (`_syncActors` never moves him between modes, only the CAMERA changes), so
   *  "the near batter's position in the batting state, the far batter's in the pitching state"
   *  (the spec's own words) is the same world point either way; what differs is only which camera
   *  projects it, which `_positionPop` reads off `this.actors.camera` at call time. */
  _batterHeadWorld() {
    const flip = this._currentBatterFlip();
    const boxX = flip ? BATTER_BOX.x : -BATTER_BOX.x;
    return { x: boxX, y: 6.9, z: BATTER_BOX.z };
  }

  /** R4: places `.bb-pop` at the batter's head, projected through whichever camera is live right
   *  now, clamped to stay inside the field band with a 12px margin either side (the spec's own
   *  number) so the word can never run off the edge of a narrow phone. A behind-camera projection
   *  (should not happen - both cameras always frame the batter) leaves the element at its last
   *  position rather than snapping it to (0,0).
   *
   *  R7 (item 1, docs/BASEBALL-3D-BUILD.md section 9): the OLD clamp bounded the projected CENTRE
   *  point alone, never the element's own rendered size - so a wide word ("Perfect" for a
   *  left-handed batter, who mirrors to the side of the box closer to the band's edge - field.js's
   *  own CAMERAS comment: a lefty lands at 68% across) could still run half off the edge even
   *  though its CENTRE was safely inside the margin. Clamped by the element's own measured width/
   *  height now (`getBoundingClientRect`, read AFTER `_showPop` has already set the word/lines, so
   *  it reflects the real content, not a stale layout) - half of each dimension plus the margin, so
   *  the whole box, not just its centre, stays on screen. Called from `_showPop` only (never on a
   *  timer, never per frame) - positioned ONCE per pop, exactly the spec's own rule. */
  _positionPop() {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="pop"]');
    if (!el || !this.actors || !this.actors.camera || !this._fieldW) return;
    const p = projectToCanvas(this.actors.camera, this._batterHeadWorld(), this._fieldW, this._fieldH);
    if (p.behind) return;
    const margin = 12;
    const rect = el.getBoundingClientRect();
    const halfW = rect.width ? rect.width / 2 : 0;
    const halfH = rect.height ? rect.height / 2 : 0;
    const x = Math.max(margin + halfW, Math.min(this._fieldW - margin - halfW, p.x));
    const y = Math.max(margin + halfH, Math.min(this._fieldH - margin - halfH, p.y));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }
  /** R7 (item 1): the pop's ONLY hide outside its own `RESULT_MS` timer - called the instant the
   *  camera cuts to the chase (`_animateBattedBall`, below), because the pop was positioned through
   *  whichever camera was live AT THAT MOMENT (`_positionPop`'s own header: positioned once, never
   *  re-projected) and a cut to the chase moves the whole scene out from under it - the reference
   *  shows no word over the chase at all (the outcome word is the marker hold's own job, via
   *  `_runMarkerHold`'s label). Idempotent: clearing an already-hidden pop is a no-op. */
  _hidePop() {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="pop"]');
    if (!el) return;
    if (this._popTimer) { clearTimeout(this._popTimer); this._popTimer = null; }
    el.classList.remove('is-on');
    const wordEl = el.querySelector('[data-role="popword"]');
    const line1El = el.querySelector('[data-role="popline1"]');
    const line2El = el.querySelector('[data-role="popline2"]');
    if (wordEl) wordEl.textContent = '';
    if (line1El) line1El.textContent = '';
    if (line2El) line2El.textContent = '';
  }

  /** THE BIG WORD. Matt (2026-09-15): *"They should be obvious... They should be big and on the
   *  screen, not in tiny text on a line somewhere."* Early / Late / Perfect on every swing (a miss
   *  included, since which WAY you missed is the whole point), Nice / Hung on your own release.
   *  One reserved element in the field band, empty except for the beat after the event, so nothing
   *  else moves (fixed geometry - only WHERE inside the band it sits moves, via `_positionPop`,
   *  never its size or the layout around it). Each word carries its own shape (chevrons for
   *  early/late, a star for perfect/nice), never color alone. Transform/opacity only; reduced
   *  motion holds it still.
   *
   *  R4: moved from a fixed 26%-down spot to a point projected from the world, over the batter's
   *  head (`_positionPop`), and grew two lines under the word - `opts.pitchLine` (pitch name + mph)
   *  and `opts.swingLine` (which swing outcome this was), both optional and both cleared when not
   *  supplied so no stale text from the last pop (e.g. a pickoff's plain Out/Safe) survives under
   *  it. */
  _showPop(word, kind, opts) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="pop"]');
    if (!el) return;
    // STAGE 8 row 3: Ball/Strike carry the SAME shape marks the strip already uses for them (\u25CF/\u25A0,
    // baseball.css's `.bb-pitch-tile`) so the big word and the strip agree at a glance - color is
    // never the only cue (root CLAUDE.md's colorblind-safe rule). Foul keeps its own word alone
    // (it was never a shape in the strip either).
    // RA: Out and Safe carry the SAME two shapes Strike and Ball already do - a square for the
    // verdict that costs you something, a circle for the one that does not - so a player reads the
    // shape without having to learn a second vocabulary, and colour is never the only cue.
    const mark = kind === 'early' ? '\u25C0 ' : (kind === 'perfect' || kind === 'nice') ? '\u2605 '
      : (kind === 'ball' || kind === 'safe') ? '\u25CF ' : (kind === 'strike' || kind === 'out') ? '\u25A0 ' : '';
    const tail = kind === 'late' ? ' \u25B6' : '';
    const wordEl = el.querySelector('[data-role="popword"]');
    const line1El = el.querySelector('[data-role="popline1"]');
    const line2El = el.querySelector('[data-role="popline2"]');
    if (wordEl) wordEl.textContent = mark + word + tail;
    if (line1El) line1El.textContent = (opts && opts.pitchLine) || '';
    if (line2El) line2El.textContent = (opts && opts.swingLine) || '';
    el.className = 'bb-pop is-' + kind;
    this._positionPop();
    if (this._popTimer) clearTimeout(this._popTimer);
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    el.classList.add('is-on');
    this._popTimer = setTimeout(() => { el.classList.remove('is-on'); if (wordEl) wordEl.textContent = ''; if (line1El) line1El.textContent = ''; if (line2El) line2El.textContent = ''; }, RESULT_MS);
  }

  /** Is the human the batting side right now? (The player bats in the top when away.) */
  _humanBatting() {
    if (!this.game) return this.state && this.state.mode === 'batting';
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    return battingSide === this.playerSide;
  }

  /** Playtest 1 (Matt, 2026-09-23): a big word over the field for `ms`, dismissed early by any tap.
   *  Fixed geometry (`.bb-bigout`, opacity/transform only), pointer-events none so it never blocks
   *  input on its own. `_showBigOut()` (below) is this with its own word/timer; batch 3's pre-game
   *  "PLAY BALL!" (`_playIntro`) is the other caller, `small` for its longer text (`.is-long`,
   *  baseball.css). */
  _showBigWord(text, ms, { small } = {}) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="bigout"]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-long', !!small);
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    el.classList.add('is-on');
    if (this._bigOutTimer) clearTimeout(this._bigOutTimer);
    const hide = () => {
      if (this._bigOutTimer) { clearTimeout(this._bigOutTimer); this._bigOutTimer = null; }
      el.classList.remove('is-on');
      if (this._bigOutTap) { this.rootEl.removeEventListener('pointerdown', this._bigOutTap, true); this._bigOutTap = null; }
    };
    if (this._bigOutTap) this.rootEl.removeEventListener('pointerdown', this._bigOutTap, true);
    this._bigOutTap = hide;
    this.rootEl.addEventListener('pointerdown', hide, { capture: true, passive: true });
    this._bigOutTimer = setTimeout(hide, ms);
  }
  _showBigOut() {
    this._showBigWord('\u25A0 ' + t('big_out'), BIG_OUT_MS);
  }

  _setLine1(text) { const el = this.rootEl.querySelector('[data-role="line1"]'); if (el) el.textContent = text; }
  _setLine2(text) { const el = this.rootEl.querySelector('[data-role="line2"]'); if (el) el.textContent = text; }

  /** R4 (docs/BASEBALL-3D-BUILD.md section 9): the pop's OWN third line - which swing outcome this
   *  was, distinct from the big word above it (which stays Ball/Strike/Early/Late/Perfect/Foul,
   *  `_showPop`'s own vocabulary, unchanged). Shown only "when there was one" (the spec's own
   *  words): a swing-and-miss always reads `swing_miss` regardless of its timing (the miss is the
   *  headline fact), a foul reads `swing_foul`, and a swing that connected reads `swing_late`/
   *  `swing_early` ONLY when its timing missed the perfect window - a perfectly-timed swing (or a
   *  called ball/strike, which is not a swing at all) gets no second line, same as the reference
   *  game's own third line only ever appearing on a miss. */
  _swingLine(verdict, timingWord) {
    if (verdict === 'miss') return t('swing_miss');
    if (verdict === 'foul') return t('swing_foul');
    if (timingWord === 'late') return t('swing_late');
    if (timingWord === 'early') return t('swing_early');
    return '';
  }

  /** The pop's own pitch line: "pitch name + mph", painted the instant the ball crosses the plate -
   *  `state.pendingPitchType` was recorded at release (the 'pitch' event) since the resolving
   *  events ('count'/'atBatEnd') don't carry the pitch's own type. R4: moved out of Line 2 (which
   *  is now empty on every pitch) and into the pop itself; the function is unchanged, only its
   *  caller. */
  _pitchReadout() {
    const type = this.state.pendingPitchType;
    if (!type) return '';
    const mph = Math.round(pitchMph({ type }, this.league));
    return `${t('pitchname_' + type)} ${mph}`;
  }

  async _settleAtBat(payload) {
    const outKind = payload.outcome;
    const inPlay = payload.distanceFt != null && payload.sprayAngleDeg != null;
    // Playtest 1 batch 3, item 4: true for every outcome that retires the BATTER specifically (a
    // strikeout, or an in-play out/sacrifice/bunt-popup) - false for a walk, where he is forced to
    // first instead (`_animateRunners`'s own 'rb'), same as a hit. Hoisted here, ahead of the
    // `inPlay` branch that used to compute the identical expression locally, so `_playBatterChange`
    // (below) reads the one true answer rather than a second copy of the same regex.
    // Batch 4b: a live play says so itself (its own outs list), since a live 'fielders-choice' or
    // 'wild-throw' leaves the batter safe and a caught ball retires him whatever it is called.
    const isBatterOut = payload.play ? payload.play.outs.some((o) => o.batter)
      : (/out$/.test(outKind) || outKind === 'strikeout' || outKind === 'sacrifice' || outKind === 'bunt-popup');
    // STAGE 7 (docs/BASEBALL-3D-BUILD.md section 7, row 4): a walk/strikeout has no batted ball to
    // hold for, so the batter returns to rest right away, same as every at-bat did before this
    // stage. A ball IN PLAY does NOT reset here - the Swing clip keeps playing through the contact
    // hold below and the whole overhead cutaway, and only drops to Idle once `_returnToPlate()`
    // brings the plate view back (paired there with the pitcher's own return to Set).
    if (!inPlay) this.actors.idle('batter');
    const word = t('res_' + outcomeWord(outKind, payload.bases));
    // R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10", item 2): a ball IN PLAY no longer announces
    // its own outcome HERE, at contact - Matt, v871: "When I make contact, it immediately says
    // 'out'... Wait for the ball to stop moving before announcing the result." Only a walk/
    // strikeout (no flight to wait for, the play IS already over) still gets its word immediately.
    // `_animateBattedBall` paints `word` itself, at the moment the play is actually over - see its
    // own header.
    if (!inPlay) this._setLine1(word);
    // R4: Line 2 goes empty here too - its old job (the pitch readout) now lives under the pop's
    // own word (`opts.pitchLine` below), same as 'count'. Line 1 keeps its at-bat outcome word,
    // unchanged (the spec's own words: "the result word Strikeout/Walk/Single etc. still shows on
    // Line 1 for at-bat ends, as now").
    this._setLine2('');
    // STAGE 8 row 5: same push point as the 'count' handler - this is the OTHER moment the pop's
    // pitch line paints (a pitch that concludes the at-bat gets 'atBatEnd', not 'count'), so the
    // strip tile still lands at crossing either way. `_flushPendingPitch` no-ops if 'count' already
    // flushed it for this exact pitch (the strikeout/walk double-fire case, its own header).
    this._flushPendingPitch();
    // STAGE 8 row 3: only a ball IN PLAY pops from here. game.js emits 'count' BEFORE 'atBatEnd'
    // on the exact same pitch for a strikeout or a walk (that handler's own header), and 'count'
    // already popped that pitch's word (the timing word, or Strike/Ball for a take) - popping it
    // again here restarted the same word's animation a few ms later, a visible flicker. A ball in
    // play never gets a 'count' event, so its timing word is popped here and nowhere else. There is
    // no `verdict` on a ball-in-play payload (game.js never sets one for that branch), so
    // `_swingLine` only ever reads its timingWord here - exactly right, since a miss/foul can never
    // put a ball in play.
    // Batch 5: a play the player ran himself already popped its timing word at contact (`_runBasesLive`).
    if (inPlay && payload.timingWord && this._humanBatting() && !this._liveCtx) {   // playtest 1: the player's swings only
      this._showPop(t('v_' + payload.timingWord), payload.timingWord,
        { pitchLine: this._pitchReadout(), swingLine: this._swingLine(undefined, payload.timingWord) });
    }
    const outsPerInning = SETTINGS.MECHANICS.outsPerInning;
    if (inPlay && payload.play) {
      // Batch 4b: a live play draws the engine's own timeline instead (`_animateLivePlay`); an
      // out-zone season, and a bunt in any season (`resolveBunt`, no timeline), keep the drawing
      // below, unchanged.
      await this._animateLivePlay(payload, word);
      if (this.destroyed) return;
      const skipBetween = this.game && this.game.outs >= outsPerInning;
      if (!skipBetween) await sleep(BETWEEN_MS);
    } else if (inPlay) {
      // RA: 'sacrifice' is an out that does not END in "out" - the landing marker would otherwise
      // draw a bunt the batter was thrown out on in the green of a base hit. Batch 2: 'bunt-popup'
      // is the same fact for a popped-up bunt (always an out, `outcomes.js`'s `resolveBunt`). Same
      // expression as `isBatterOut`, above - kept as its own local so this branch reads as it always
      // has (`isOut` feeds `_animateBattedBall`'s own `kind` argument three lines down).
      const isOut = isBatterOut;
      const isHr = outKind === 'homer';
      const rad = (payload.sprayAngleDeg * Math.PI) / 180;
      const xFt = Math.sin(rad) * payload.distanceFt;
      const yFt = Math.cos(rad) * payload.distanceFt;
      // R3/R10: every runner this play moves starts running AT CONTACT, in parallel with the whole
      // contact-hold/chase/marker sequence below. R10 item 3: `longestMs` (his own natural,
      // uncompressed duration) is read NOW, before any of it plays out, and handed to
      // `_animateBattedBall` so its own marker hold can be extended to cover him - see that call's
      // own header. `runnersPromise` is awaited further down, AFTER the cutaway, as a backstop.
      const { promise: runnersPromise, longestMs: runnersLongestMs } = this._animateRunners(payload);
      // THE CONTACT HOLD (row 4): CONTACT_HOLD_MS on the plate view before the cut.
      await this._contactHold(xFt, yFt, payload.battedKind, payload.distanceFt);
      if (this.destroyed) return;
      // THE OVERHEAD (R10 items 1-3): flight/roll time from the play's own physics, the outcome
      // word only once the play is actually over, and a marker hold long enough for the slowest
      // runner - see `_animateBattedBall`'s own header. `_returnToPlate()` (which clears the
      // cutaway flag and repaints the plate view) fires from inside it, at the end of the hold.
      // STAGE 8 (docs/BASEBALL-3D-BUILD.md section 8, row 4): `battedKind`/`distanceFt` ride along
      // so the overhead flight can tell a grounder from a fly ball and size the lift by how far it
      // actually carried - `game.js`'s own `_onEngineEvent`/`atBatEnd` payload already carries both
      // (`swingResult.kind`, `outcome.distanceFt`). R3 adds `sprayAngleDeg`, for the chasing
      // fielder to find the fence at the SAME angle on a home run.
      await this._animateBattedBall(xFt, yFt, isOut ? 'out' : (isHr ? 'hr' : 'hit'), basesLabel(payload.bases), payload.battedKind, payload.distanceFt, payload.sprayAngleDeg, payload.exitVeloMph, payload.launchAngleDeg, word, runnersLongestMs);
      // R10 item 3: "the play holds until the last runner arrives or is out" - the backstop for
      // whatever the marker hold's own estimate above did not cover exactly (real frame timing,
      // never awaited until now on purpose - see `_syncBatterRunner`'s own header on why the
      // force-hide guard still matters even with this in place).
      if (runnersPromise) await runnersPromise;
      // R10 item 3: "the between beat is the same BETWEEN_MS as today... the in-play at-bat is
      // simply longer, by however long the play took" - no more borrowing from a fixed
      // RESULT_MS+BETWEEN_MS budget (the play can now run far longer than either on its own, e.g.
      // a home-run trot), just the same flat pause every other at-bat end gets, skipped at the end
      // of a half-inning exactly like the non-contact branch below.
      const skipBetween = this.game && this.game.outs >= outsPerInning;
      if (!skipBetween) await sleep(BETWEEN_MS);
    } else {
      // R3: a walk's forced runners (the batter included) - a strikeout moves nobody, and
      // `_animateRunners` is a no-op the instant it sees that outcome (nothing to build a mover
      // list from). Same non-blocking rule as the in-play branch above.
      this._animateRunners(payload);
      if (outKind === 'strikeout') this._showBigOut();
      await sleep(RESULT_MS);
      // R2's between-pitch gap - unless this at-bat ALSO just ended the half-inning, in which case
      // `_onEngineEvent`'s 'halfInningEnd' case supplies the one gap that transition already gets
      // (spec section 5: the half-inning transition's own beat IS betweenMs) - applying both here
      // would double the pause.
      if (this.game && this.game.outs < outsPerInning) await sleep(BETWEEN_MS);
    }
    // Playtest 1 batch 3, item 4: the batter-change beat - skipped when this at-bat's own out just
    // ended the half-inning (`_playHalfInningSwap`'s own PASS 1 walks this exact batter off as part
    // of the whole team's jog; running both would double the trip to the dugout).
    if (this.game && this.game.outs < outsPerInning) {
      await this._playBatterChange(isBatterOut);
    }
    this._setLine1(''); this._setLine2('');
  }

  /** THE CONTACT HOLD (stage 7, section 7, row 4): CONTACT_HOLD_MS on the PITCH camera before the
   *  cut to the chase. `_settleAtBat` does not call `idle('batter')` for an in-play outcome, so the
   *  Swing clip's own follow-through keeps playing through this whole hold, and the ball is
   *  animated leaving the bat instead of vanishing on contact.
   *
   *  R1: it flies the FIRST SLICE of the real batted parabola (`_battedBallAt`, the same function
   *  the chase then continues) rather than the old screen-space drift toward the mound anchor - so
   *  the ball a player watches leave the bat is already on the path the chase picks up, and the cut
   *  moves the camera without moving the ball. */
  _contactHold(xFt, yFt, battedKind, distanceFt) {
    // STAGE 8 row 3: a ball in play still crosses first (it is, after all, a pitch) - the CROSSING
    // HOLD's own hide timer may already be counting down toward `_actorBallHide()` when contact
    // takes the ball over. Cancel it here, before anything else, so that hide can never fire out
    // from under this hold's own animation.
    if (this._crossingHideTimer) { clearTimeout(this._crossingHideTimer); this._crossingHideTimer = null; }
    return new Promise((resolve) => {
      if (this.destroyed || !this.actors) { resolve(); return; }
      const z = zoneRectFt();
      const start = this.actors.lastBallPos() || { x: 0, y: z.cy, z: ZONE.z };
      const land = engineToWorld(xFt, yFt, 0);
      const apexFt = this._battedApexFt(battedKind, distanceFt);
      // Only the CONTACT POINT is handed forward. The landing point and the apex are recomputed
      // by `_animateBattedBall` from its own arguments every time, so a stale pair from the last
      // ball in play can never leak into the next one (the cutaway probe calls that function
      // directly, with no hold in front of it, which is exactly where that would show up).
      this._battedFrom = start;
      // How much of the flight is spent on the pitch camera before the cut. The chase then covers
      // the rest, so the two together are one continuous arc, not two. R10: `totalMs` is this
      // play's own real flight/roll time (`_flightMsFor`), not a constant - `_animateBattedBall`
      // recomputes the SAME value from the SAME two arguments, so the two halves of the arc can
      // never disagree about how long the whole thing takes.
      const totalMs = this._flightMsFor(battedKind, distanceFt);
      const preFrac = CONTACT_HOLD_MS / totalMs;
      // R4: the contact burst - 12 lines radiating from the CONTACT POINT, projected ONCE here
      // (the point itself does not move; only the ball leaving it does) and drawn every frame for
      // CONTACT_BURST_MS (< CONTACT_HOLD_MS, so it always finishes inside this hold). Skipped
      // entirely under reduced motion.
      if (!this._reducedMotion() && this._fieldW && this.actors.camera) {
        this._contactBurstStart = performance.now();
        this._contactBurstPx = projectToCanvas(this.actors.camera, start, this._fieldW, this._fieldH);
      } else {
        this._contactBurstStart = null;
      }
      const t0 = performance.now();
      const step = (now) => {
        if (this.destroyed) return resolve();
        const frac = Math.min(1, (now - t0) / CONTACT_HOLD_MS);
        this.actors.setBall(this._battedBallAt(start, land, apexFt, frac * preFrac));
        this._drawStaticField();
        if (this._contactBurstStart != null) this._drawContactBurst(now - this._contactBurstStart);
        if (frac < 1) this._contactRaf = requestAnimationFrame(step);
        else resolve();
      };
      this._contactRaf = requestAnimationFrame(step);
    });
  }

  /** R4: the contact burst itself - 12 lines flying out from `_contactBurstPx` (set once, at
   *  contact), 18 to 40px over CONTACT_BURST_MS, white fading to the hub's gold accent, then gone.
   *  Drawn on TOP of `_drawStaticField()`'s own zone-box redraw (never cleared by it - this call
   *  always comes after, in `_contactHold`'s step), `globalCompositeOperation: 'lighter'` so
   *  overlapping lines brighten rather than muddy. */
  _drawContactBurst(elapsedMs) {
    if (!this.ctx || !this._contactBurstPx || this._contactBurstPx.behind || elapsedMs > CONTACT_BURST_MS) return;
    const frac = Math.max(0, Math.min(1, elapsedMs / CONTACT_BURST_MS));
    const r0 = CONTACT_BURST_R0 + (CONTACT_BURST_R1 - CONTACT_BURST_R0) * frac;
    const alpha = 1 - frac;
    const { x, y } = this._contactBurstPx;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 2;
    for (let i = 0; i < CONTACT_BURST_LINES; i++) {
      const ang = (i / CONTACT_BURST_LINES) * Math.PI * 2;
      const inner = r0 * 0.4;
      const col = lerpColor([255, 255, 255], [255, 206, 58], frac);
      ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha})`;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(ang) * inner, y + Math.sin(ang) * inner);
      ctx.lineTo(x + Math.cos(ang) * r0, y + Math.sin(ang) * r0);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** The ball is IN PLAY - R1 cuts to the CHASE CAMERA, which follows the ball over the field, in
   *  place of the painted overhead picture and its 2 px dot. Section 9: "a painting cannot follow a
   *  ball." The ball flies the rest of the parabola `_contactHold` already started - from
   *  `_battedFrom`, the contact point that hold recorded, to a landing point and an apex this
   *  recomputes from its OWN arguments every time - the chase camera eases along behind and above
   *  it, and the landing marker is a real disc on the ground where it comes down.
   *
   *  R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10"): the partitioning changed shape, item by item:
   *
   *  Item 1: `dur` (the chase-camera portion) is this play's own real flight/roll time
   *  (`_flightMsFor`) minus CONTACT_HOLD_MS, not a constant 900ms - a 420ft homer's own ball is now
   *  actually in the air for seconds, not a fixed fraction of one.
   *
   *  Item 2: `outWord` (the translated Line 1 outcome word, computed once by `_settleAtBat` before
   *  this call) is painted here, not before it - "nothing is announced until the play is over." A
   *  homer announces itself the moment it crosses the fence (`homerCrossFrac`, unchanged from R4)
   *  since the chase already computes that instant and the spec names it explicitly. Everything
   *  else announces once the flight loop below ends (the ball has reached the fielder or landed) -
   *  except a GROUND ball OUT, which adds THROW_BEAT_MS first ("a throw beat of about a second to
   *  first"). A caught fly/line/popup and a base hit are NOT distinguished further: both are
   *  presented as "the ball reached the fielder", since the fielder's own chase (below) is already
   *  built never to arrive earlier than the ball (`Math.max` in `_animateFielderChase`) - the one
   *  simplification worth naming for whoever reads this next: on a very deep ball where the nearest
   *  fielder's own run genuinely outlasts the flight, the word can appear a beat before his own
   *  animation visually reaches the spot. Presentation only; the OUTCOME was never in question.
   *
   *  Item 3: `holdMs`, handed to `_runMarkerHold`, is MARKER_HOLD_MS (the "settle") extended to
   *  cover whichever runner `_settleAtBat` found to be slowest (`longestRunnerMs`, this play's own
   *  longest natural run, measured from CONTACT - the time already spent on the flight/throw-beat
   *  above is subtracted out here) - never shortened below MARKER_HOLD_MS. On a home run this is
   *  routinely many seconds (the batter's own trot around all four bases); `_settleAtBat`'s own
   *  await of `_animateRunners`'s promise, AFTER this whole method resolves, is the backstop for
   *  whatever this estimate does not cover exactly (see `_syncBatterRunner`'s own header on why
   *  that backstop still matters).
   *
   *  R3 (unchanged): THE CUT is also when the diamond widget appears (`_setDiamondVisible(true)`,
   *  hidden again only by `_returnToPlate()`) and when the nearest fielder starts his own run
   *  (`_animateFielderChase`) - the spec's own words, "starting at the cut". `sprayAngleDeg` rides
   *  along only for that: finding the fence at the SAME angle on a ball that clears it.
   *
   *  R4/STAGE 7 (unchanged): `_cutawayUp` is set here and cleared only by `_returnToPlate()`, so no
   *  input path can switch the camera back over a ball still in the air; on a homer the HOME RUN
   *  word triggers mid-chase, the moment the ball's own ground distance from home crosses
   *  `fenceFtAt(spray)` - ground distance is linear in the flight's total completion fraction
   *  (`_battedBallAt`'s x/z are a straight lerp from contact to the landing point), so
   *  `homerCrossFrac = fenceFt / distanceFt` needs no per-frame trig, just a threshold on the same
   *  `totalFrac` the ball's own position already uses. */
  async _animateBattedBall(xFt, yFt, kind, label, battedKind, distanceFt, sprayAngleDeg, exitVeloMph, launchAngleDeg, outWord, longestRunnerMs) {
    this._cutawayUp = true;
    this._setDiamondVisible(true);
    // R7 (item 1): the verdict pop is a plate-camera word, positioned once through whichever camera
    // was live at contact - the moment the camera cuts to the chase it is no longer over anything
    // real, so it is hidden here rather than left to fade out over its own RESULT_MS while the
    // scene has already moved on (the reference shows no word over the chase at all).
    this._hidePop();
    const isHr = kind === 'hr';
    const isOut = kind === 'out';
    const homerCrossFrac = (isHr && distanceFt > 0)
      ? Math.max(0, Math.min(1, fenceFtAt(sprayAngleDeg, this._fenceFt()) / distanceFt)) : null;
    let homerShown = false;
    const from = this._battedFrom || { x: 0, y: zoneRectFt().cy, z: ZONE.z };
    const to = engineToWorld(xFt, yFt, 0);
    const apexFt = this._battedApexFt(battedKind, distanceFt);
    // R10 item 1: the SAME totalMs/preFrac `_contactHold` already computed from these same two
    // arguments - never a second, independently-rounded number.
    const totalMs = this._flightMsFor(battedKind, distanceFt);
    const preFrac = CONTACT_HOLD_MS / totalMs;
    const dur = Math.max(1, totalMs - CONTACT_HOLD_MS);
    const first = this._battedBallAt(from, to, apexFt, preFrac);
    this.actors.setCamera('chase');
    this.actors.chaseAt(first, true);   // snap, so the chase does not fly in from the last ball
    this._animateFielderChase(xFt, yFt, distanceFt, sprayAngleDeg, dur);
    await new Promise((resolve) => {
      const t0 = performance.now();
      const step = (now) => {
        if (this.destroyed) return resolve();
        const frac = Math.min(1, (now - t0) / dur);
        const totalFrac = preFrac + (1 - preFrac) * frac;
        const p = this._battedBallAt(from, to, apexFt, totalFrac);
        this.actors.setBall(p);
        this.actors.chaseAt(p);
        this._drawOverlayChase(null);
        if (!homerShown && homerCrossFrac != null && totalFrac >= homerCrossFrac) {
          homerShown = true;
          this._triggerHomerun({ distanceFt, exitVeloMph, launchAngleDeg });
          // R10 item 2: HOME RUN announces itself the moment it crosses the wall - never held back
          // to the flight's own end like every other outcome below.
          this._setLine1(outWord);
        }
        if (frac < 1) this._rafBall = requestAnimationFrame(step);
        else resolve();
      };
      this._rafBall = requestAnimationFrame(step);
    });
    if (this.destroyed) return;
    // R10 item 2: the ball has reached the fielder (or landed) - announce now, unless this is a
    // ground ball out, which gets one more beat first (the throw to first).
    let throwBeatMs = 0;
    if (!isHr) {
      if (isOut && battedKind === 'ground') {
        throwBeatMs = THROW_BEAT_MS;
        await sleep(THROW_BEAT_MS);
        if (this.destroyed) return;
      }
      this._setLine1(outWord);
      if (isOut) this._showBigOut();
    }
    // R10 item 3: the settle - MARKER_HOLD_MS at minimum, extended to cover the last runner's own
    // real arrival if he needs longer. `elapsedMs` is how much of `longestRunnerMs` (measured from
    // CONTACT) is already spent by the time we get here.
    const elapsedMs = totalMs + throwBeatMs;
    const holdMs = Math.max(MARKER_HOLD_MS, (longestRunnerMs || 0) - elapsedMs);
    await this._runMarkerHold(xFt, yFt, kind, label, holdMs);
  }

  /** THE MARKER HOLD (row 5). R1: the marker is a disc in the WORLD at the landing point (actors.js
   *  `setMarker`, the stage 8 colours and the two-pulse ring kept), and its LABEL - 1B/2B/3B, HR,
   *  or an X for an out - is drawn on the 2-D overlay at the projected position of that same point,
   *  because text on a world quad would be a texture to build and throw away every ball in play.
   *  Reduced motion withholds `pulseT`, so the ring never moves, same total hold.
   *
   *  R10 item 3: `dur` is no longer the module constant `MARKER_HOLD_MS` directly -
   *  `_animateBattedBall` passes its own computed `holdMs` (MARKER_HOLD_MS itself, or longer if a
   *  runner is still running - see that call's own header). `_returnToPlate()` still fires at the
   *  end, unchanged - this is still the ONE place it is called from on the in-play path. */
  _runMarkerHold(xFt, yFt, kind, label, dur) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const land = engineToWorld(xFt, yFt, 0);
      this.actors.setBall(null);
      this.actors.setMarker({ x: land.x, z: land.z, kind });
      this.actors.chaseAt({ x: land.x, y: 2, z: land.z });
      const step = (now) => {
        if (this.destroyed) return resolve();
        const elapsed = now - t0;
        this.actors.markerPulse(reduced ? null : Math.min(1, elapsed / dur));
        this._drawOverlayChase({ land, kind, label });
        if (elapsed < dur) {
          this._markerRaf = requestAnimationFrame(step);
        } else {
          this._returnToPlate();
          resolve();
        }
      };
      this._markerRaf = requestAnimationFrame(step);
    });
  }

  // -------------------------------------------------------------------------------- R3: runners
  /** A jersey number for the widget's own filled cell - scanned off both rosters (bases only ever
   *  hold the BATTING team's own players, but scanning both is one cheap `find` and never wrong). */
  _jerseyFor(id) {
    if (!this.game || id == null) return '';
    for (const side of ['home', 'away']) {
      const team = this.game[side];
      const p = team && team.players.find((x) => x.id === id);
      if (p) return p.jersey;
    }
    return '';
  }

  /** docs/BASEBALL-3D-BUILD.md section 9, "R3": opacity only, never layout - `.bb-diamond.is-visible`
   *  is the one class this toggles. Shown from the cut (`_animateBattedBall`) until
   *  `_returnToPlate()`; never shown for a walk or a strikeout (there is no cut for either). */
  _setDiamondVisible(show) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="diamond"]');
    if (el) el.classList.toggle('is-visible', !!show);
  }

  /** Paints the widget's four cells (filled + jersey number, from `this.game.bases` - the engine's
   *  own current state, MINUS whichever base index a mover is still travelling TO, so a runner in
   *  transit is shown only as the moving dot, never as also already standing on the base he left or
   *  the one he hasn't reached yet) and up to `DIAMOND_DOT_COUNT` moving dots, one per in-transit
   *  mover. Called every frame from `_animateRunners`'s own loop; harmless while hidden (opacity 0,
   *  the DOM still updates underneath). */
  _paintDiamondWidget(movers) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="diamond"]');
    if (!el || !this.game) return;
    const bases = this.game.bases;
    const inTransitTo = new Set(movers.filter((m) => m.frac < 1 && m.to >= 0 && m.to <= 2).map((m) => m.to));
    const CELL = ['1b', '2b', '3b'];
    for (let i = 0; i < 3; i++) {
      const cellEl = el.querySelector(`[data-cell="${CELL[i]}"]`);
      if (!cellEl) continue;
      const on = bases[i] != null && !inTransitTo.has(i);
      cellEl.classList.toggle('is-on', on);
      const numEl = cellEl.querySelector('[data-role="num"]');
      if (numEl) numEl.textContent = on ? String(this._jerseyFor(bases[i])) : '';
    }
    const inTransit = movers.filter((m) => m.frac < 1);
    for (let i = 0; i < DIAMOND_DOT_COUNT; i++) {
      const dotEl = el.querySelector(`[data-dot="${i}"]`);
      if (!dotEl) continue;
      const m = inTransit[i];
      if (!m) { dotEl.style.opacity = '0'; continue; }
      const p = lerpDiamondPct(m.from, m.to, m.frac);
      dotEl.style.left = p.x + '%';
      dotEl.style.top = p.y + '%';
      dotEl.style.opacity = '1';
    }
  }

  /** A world point at `frac` of the way along a polyline `wp` (world x/z), by DISTANCE - the same
   *  shape as `lerpDiamondPct` above, one dimension higher. Shared by every runner AND the chasing
   *  fielder's own straight-line path (a 2-point `wp` there). */
  _pointOnPath(wp, frac) {
    if (wp.length < 2) return wp[0];
    const lens = []; let total = 0;
    for (let i = 1; i < wp.length; i++) { const d = Math.hypot(wp[i].x - wp[i - 1].x, wp[i].z - wp[i - 1].z); lens.push(d); total += d; }
    let target = Math.max(0, Math.min(1, frac)) * total;
    for (let i = 0; i < lens.length; i++) {
      if (target <= lens[i] || i === lens.length - 1) {
        const tt = lens[i] > 0 ? target / lens[i] : 1;
        const a = wp[i], b = wp[i + 1];
        return { x: a.x + (b.x - a.x) * tt, z: a.z + (b.z - a.z) * tt };
      }
      target -= lens[i];
    }
    return wp[wp.length - 1];
  }

  /** EVERY RUNNER THIS PLAY MOVES, driven ONLY by `payload.basesBefore` -> `this.game.bases` (the
   *  engine's own before/after, R3, docs/BASEBALL-3D-BUILD.md section 9) plus `payload.runnersOut` -
   *  this never decides an advancement itself, it reads one. Starts CONCURRENTLY with whatever beat
   *  called it, at contact.
   *
   *  R10 (docs/BASEBALL-3D-BUILD.md section 9, "R10", item 3): every mover's own 27 ft/s (or half
   *  that, forced on a walk) duration is used AS-IS now - the old "speed up ALL movers uniformly if
   *  the slowest would not fit a fixed 2000ms `RUN_WINDOW_MS`" rule is gone (Matt, v871: "it's like
   *  I'm speed playing"). `_settleAtBat` is what now waits for the slowest one: it reads this
   *  return's own `longestMs` BEFORE the cutaway starts and hands it to `_animateBattedBall`, whose
   *  own marker hold (the "settle") is extended to cover it, and `_settleAtBat` also awaits this
   *  call's own `promise` after the cutaway, as a backstop - see both of their own headers.
   *
   *  R10 ship-review follow-up (2026-09-21): real speed for EVERY play except one - on a HOME RUN
   *  only, once the ball has crossed the wall (`homerCrossMs`, the same instant `_animateBattedBall`
   *  fires the HOME RUN word/`_triggerHomerun`), any runner still on the paths finishes the rest of
   *  his own run at HOMER_RUNNER_SPEEDUP (3x) speed - a shown trot, not a real one. A solo homer's
   *  cutaway (batter-runner only, 360ft) lands around 7.3s from contact instead of a real 13.3s; a
   *  runner already standing on a closer base when the wall is crossed needs less post-crossing
   *  ground and so finishes sooner still. Everything before the crossing, and every non-homer play
   *  in its entirety, is untouched real speed.
   *
   *  Deriving each mover from the before/after diff, rather than from `outcome` alone, is what lets
   *  ONE small function cover a single, a double play, a sac fly and a bases-loaded walk: an
   *  existing runner who is gone from `after` and not in `runnersOut` simply scored (nobody had to
   *  say so); an existing runner in `runnersOut` was forced out exactly one base ahead of where he
   *  stood (the only shape this engine's double play has); the batter-runner on ANY out (including
   *  a productive one, e.g. a sac fly or the front end of a double play) jogs to first and vanishes
   *  there, per the spec, whatever actually happened to him.
   *
   *  A role (r1/r2/r3) is a BASE SLOT, not a person - `_syncBaseRunners` already owns that
   *  convention (whichever actor is currently shown standing on first is always 'r1'). A runner who
   *  advances is animated by the SLOT ACTOR HE STARTED IN (there is no fourth actor to hand him off
   *  to mid-run), so the instant every mover here is done, every one of them - reached a new base,
   *  scored, or was put out, it makes no difference - is simply HIDDEN, and `_syncBaseRunners()` is
   *  called once more to re-derive who is standing where, fresh, off `this.game.bases`, under the
   *  slot roles that actually own those bases now. That one extra call is what stops, say, first's
   *  own 'r1' actor being left standing at third after a triple while a freshly-placed 'r3' actor
   *  also appears there.
   *
   *  Returns `{ promise, longestMs }` - `promise` is `null` when this play moves nobody (a
   *  strikeout, most walks with the bases empty), `longestMs` is the slowest mover's own natural
   *  duration (0 when nobody moves), always a number so a caller never has to guard it. */
  _animateRunners(payload) {
    if (!this.actors || this.destroyed || !this.game) return { promise: null, longestMs: 0 };
    if (this._runnersRaf) cancelAnimationFrame(this._runnersRaf);
    const before = payload.basesBefore || [null, null, null];
    const after = this.game.bases;
    const outSet = new Set(payload.runnersOut || []);
    const path = runnerPath();
    const side = payload.side;
    const RUNNER_ROLE = ['r1', 'r2', 'r3'];
    const raw = [];
    for (let i = 0; i < 3; i++) {
      const id = before[i];
      if (id == null) continue;
      const afterAt = after.indexOf(id);
      const toIdx = outSet.has(id) ? i + 1 : (afterAt >= 0 ? afterAt : 3);
      if (toIdx === i) continue; // this engine never leaves a runner exactly where he was and still calls it a move
      raw.push({ role: RUNNER_ROLE[i], from: i, to: toIdx, speedFt: RUNNER_SPEED_FT_S });
    }
    if (payload.outcome !== 'strikeout') {
      // RA: same exception `_settleAtBat` makes - on a sacrifice the batter-runner jogs to first
      // and vanishes there like any other out, while the runners he moved up keep running. Batch 2:
      // 'bunt-popup' is the same fact - a popped-up bunt is always an out.
      const wasOut = /out$/.test(payload.outcome || '') || payload.outcome === 'sacrifice' || payload.outcome === 'bunt-popup';
      const toIdx = payload.outcome === 'walk' ? 0 : (wasOut ? 0 : (payload.bases || 1) - 1);
      const speedFt = payload.outcome === 'walk' ? WALK_RUNNER_SPEED_FT_S : RUNNER_SPEED_FT_S;
      raw.push({ role: 'rb', from: -1, to: toIdx, speedFt });
    }
    // R6: this play's own answer to "is there a real batter-runner running right now" -
    // `_syncBatterRunner()` (called from every `_syncActors()`) hides 'rb' on every redraw unless
    // this is true, so a strikeout (no 'rb' pushed above) or any other play with no batter-runner
    // immediately retires whatever 'rb' a PREVIOUS play left active - "a fresh at-bat never
    // inherits a visible rb," the spec's own words.
    this._rbActive = raw.some((m) => m.role === 'rb');
    // R9 (docs/BASEBALL-3D-BUILD.md section 9, "R9", item 1): the OTHER half of the double-batter
    // bug - R6 closed the RETURN (a stale 'rb' outliving his play); this closes the START. Matt's
    // recording (glitch-sheet.jpg, 28.6s/46.4s): 'rb' is placed at the plate and starts running
    // WHILE the batter actor is still standing in the box, so two navy figures share the plate for
    // the first ~half second of every ball in play. Set here, synchronously, the instant this play
    // is known to have a real batter-runner - before this method's own step loop or
    // `_contactHold`'s first `_drawStaticField()` call ever runs, so there is no frame where both
    // are shown. `_syncBatterRunner()` (below) is the ongoing per-redraw backstop, the same
    // belt-and-braces pattern this file already uses for 'rb' itself.
    if (this.actors) this.actors.setForceHidden('batter', this._rbActive);
    if (!raw.length) { this._runnersInMotion = null; return { promise: null, longestMs: 0 }; }
    // R10 ship-review follow-up: on a home run only, everything still on the paths once the ball
    // has crossed the wall finishes at HOMER_RUNNER_SPEEDUP x real speed - see the constant's own
    // header. `homerCrossMs` is computed once, up front, from the SAME formula `_animateBattedBall`
    // uses for the HOME RUN word/`_triggerHomerun` trigger, so the ball's own visual crossing and
    // every runner's own speed change land at the identical instant.
    const homerCrossMs = payload.outcome === 'homer'
      ? this._homerCrossMs(payload.battedKind, payload.distanceFt, payload.sprayAngleDeg) : null;
    const movers = raw.map((m) => {
      const wp = path.slice(m.from + 1, m.to + 2);
      let lenFt = 0;
      for (let i = 1; i < wp.length; i++) lenFt += Math.hypot(wp[i].x - wp[i - 1].x, wp[i].z - wp[i - 1].z);
      const facingRad = Math.atan2(wp[1].x - wp[0].x, wp[1].z - wp[0].z);
      // R10 item 3: naturalMs is the mover's own REAL, uncompressed duration - no scaling to fit a
      // fixed window. R10 ship-review follow-up: if this run would still be going once the ball has
      // crossed the wall (naturalMs > homerCrossMs), it is split at that instant - crossMs (real
      // speed, identical to every other play) then postMs, the remaining ground at 3x speed, a shown
      // trot rather than a real one. Everything that finishes its own natural run BEFORE the
      // crossing (homerCrossMs == null, or the runner is simply fast/short enough) is untouched -
      // crossMs === naturalMs and postMs === 0, so this collapses to the old single-rate behavior.
      const naturalMs = (lenFt / m.speedFt) * 1000;
      let crossMs = naturalMs, postMs = 0;
      if (homerCrossMs != null && naturalMs > homerCrossMs) {
        crossMs = homerCrossMs;
        postMs = (naturalMs - homerCrossMs) / HOMER_RUNNER_SPEEDUP;
      }
      return { ...m, wp, naturalS: lenFt / m.speedFt, naturalMs, crossMs, postMs, facingRad, frac: 0, started: false, done: false };
    });
    const longestMs = Math.max(...movers.map((m) => m.crossMs + m.postMs));
    // Orchestrator's RA ship review: this loop and `_animateSteal`'s used to share ONE
    // `this._runnersInMotion` Set and each nulled it on finishing - so when a steal's run and a
    // hit's run overlapped (a caught-stealing beat still animating when the next ball in play
    // cut), the survivor's frame called `.delete` on null. Measured as a page error in the
    // runners-move probe. Each animation owns its own Set now and only clears the field if it is
    // still the one it installed; a previous runners loop is cancelled rather than raced.
    if (this._runnersRaf) cancelAnimationFrame(this._runnersRaf);
    const motion = new Set(movers.map((m) => m.role));
    this._runnersInMotion = motion;
    const t0 = performance.now();
    const promise = new Promise((resolve) => {
      const step = (now) => {
        if (this.destroyed) { if (this._runnersInMotion === motion) this._runnersInMotion = null; return resolve(); }
        let allDone = true;
        for (const m of movers) {
          if (m.done) continue;
          // R6: 'rb' can be RETIRED from outside this loop (`_returnToPlate()`, on the cutaway
          // returning to the plate before this mover's own natural finish - "whichever comes
          // first," the spec's own words). Once retired, this loop must never place or show him
          // again, or the very next frame would undo `_returnToPlate()`'s own hide() - `place()`
          // sets `pivot.visible = true` unconditionally (actors.js's own comment on that).
          if (m.role === 'rb' && !this._rbActive) { m.done = true; motion.delete(m.role); this.actors.hide(m.role); continue; }
          if (!m.started) { m.started = true; this.actors.play(m.role, 'Run'); }
          // R10 ship-review follow-up: piecewise - real speed up to crossMs, then (only on a home
          // run, only for a runner who would still be going) HOMER_RUNNER_SPEEDUP x speed for the
          // remaining postMs. A play with no speedup (postMs === 0) collapses back to the single
          // linear rate this loop always used.
          {
            const elapsed = now - t0;
            if (elapsed <= m.crossMs) {
              m.frac = m.naturalMs > 0 ? Math.min(1, elapsed / m.naturalMs) : 1;
            } else {
              const frac0 = m.naturalMs > 0 ? m.crossMs / m.naturalMs : 1;
              const t1 = elapsed - m.crossMs;
              m.frac = m.postMs > 0 ? frac0 + (1 - frac0) * Math.min(1, t1 / m.postMs) : 1;
            }
          }
          if (m.frac < 1) { allDone = false; }
          else {
            m.done = true; motion.delete(m.role); this.actors.hide(m.role);
            if (m.role === 'rb') this._rbActive = false; // reached his own finish honestly - the other way this closes
            continue;
          }
          const p = this._pointOnPath(m.wp, m.frac);
          this.actors.setActor(m.role, { side, pos: p, heightFt: FIGURE_HEIGHT_FT, facingRad: m.facingRad });
        }
        this._paintDiamondWidget(movers);
        if (!allDone) {
          this._runnersRaf = requestAnimationFrame(step);
        } else {
          this._runnersRaf = 0;
          if (this._runnersInMotion === motion) this._runnersInMotion = null;
          this._syncBaseRunners(); // hand every mover off to the slot role that actually owns its base now
          resolve();
        }
      };
      this._runnersRaf = requestAnimationFrame(step);
    });
    return { promise, longestMs };
  }

  /** RA (docs/BASEBALL-3D-BUILD.md section 9): THE PICKOFF, from the tap to the next pitch. The
   *  whole 1.5 s beat lives here and is AWAITED by the event handler, because the engine's next
   *  `decidePitch` fires the instant this returns - so the beat is this method's own duration,
   *  never a number computed somewhere else and hoped to match.
   *
   *  What happens, in order: the `Pickoff` clip plays with its mark (the release) at
   *  PICKOFF_MARK_MS; at the mark the ball leaves the pitcher's REAL hand (`actors.handWorld`, the
   *  same sample the pitch flight takes, so the ball and the arm can never disagree) and flies to
   *  the bag over PICKOFF_BALL_MS; the verdict pops as soon as it arrives; the pitcher returns to
   *  Set and whatever is left of the beat is spent holding the word.
   *
   *  The runner needs no clip of his own - the spec says so ("`Idle` is fine, no new clip"), and
   *  `_syncBaseRunners` puts him back flat on the bag on the next redraw because the LEAD is
   *  cleared here: a pickoff throw is exactly the thing that sends a leaning runner back. If the
   *  engine says he was out, `game.bases[0]` is already null by the time this runs, so the same
   *  redraw hides him with no second decision made here. */
  async _playPickoff(payload) {
    if (this.destroyed || !this.actors) return;
    // "Either way a CPU steal planned for that pitch is cancelled" - for the HUMAN batting side,
    // the plan is `armedSteal`, and the throw over is what cancels it. (A CPU batter's own steal
    // needs no cancelling: it is decided inside `decideSwing`, which a pickoff never reaches.)
    if (this.state.armedSteal) { this.state.armedSteal = false; this._paintActionSlots(); }
    this._runnerStanding = {};
    const t0 = performance.now();
    this.actors.play('pitcher', 'Pickoff', { markAtMs: PICKOFF_MARK_MS });
    this._drawStaticField();
    await sleep(PICKOFF_MARK_MS);
    if (this.destroyed || !this.actors) return;
    // The throw, in world feet, hand to bag.
    const from = this.actors.handWorld('pitcher') || { x: RUBBER.x, y: RUBBER.y + 5, z: RUBBER.z };
    const bag = basePositions().first;
    const to = { x: bag.x, y: 2.5, z: bag.z };
    await new Promise((resolve) => {
      const start = performance.now();
      const step = (now) => {
        if (this.destroyed || !this.actors) { resolve(); return; }
        const frac = Math.min(1, (now - start) / PICKOFF_BALL_MS);
        // A flat throw with a touch of arc, the same shape the pitch's own sag draws: a parabola
        // through both ends lying above its chord.
        const lift = PITCH_SAG_FT * 4 * frac * (1 - frac);
        this.actors.setBall({
          x: from.x + (to.x - from.x) * frac,
          y: from.y + (to.y - from.y) * frac + lift,
          z: from.z + (to.z - from.z) * frac,
        });
        this._drawStaticField();
        if (frac < 1) this._pickoffRaf = requestAnimationFrame(step);
        else { this._pickoffRaf = 0; resolve(); }
      };
      this._pickoffRaf = requestAnimationFrame(step);
    });
    if (this.destroyed || !this.actors) return;
    this._showPop(t(payload.out ? 'v_out' : 'v_safe'), payload.out ? 'out' : 'safe');
    if (payload.out) this._showBigOut();
    this._setLine1(t(payload.out ? 'v_out' : 'v_safe'));
    this.actors.setBall(null);
    this.actors.toSet();
    this._drawStaticField();
    await sleep(Math.max(0, PICKOFF_BEAT_MS - (performance.now() - t0)));
    if (this.destroyed) return;
    this._setLine1('');
  }

  /** RA: THE STEAL, as a picture. NOT awaited by its caller, on purpose: the engine emits 'steal'
   *  and then goes straight on to emit 'count', whose own handler already holds RESULT_MS +
   *  BETWEEN_MS - so this run happens INSIDE a beat that exists rather than adding one. Untouched
   *  by R10 - a steal is its own beat, not the ball-in-play cutaway `_animateRunners` now extends
   *  for. The run is STEAL_RUN_MS, comfortably inside RESULT_MS, so the runner is standing on his new bag
   *  before the next wind-up begins.
   *
   *  `this.game.bases` is already the after-state when this fires (the engine mutates it
   *  synchronously before the emit), so `_runnersInMotion` is what stops `_syncBaseRunners` from
   *  snapping the runner straight to where he is headed - the identical guard, for the identical
   *  reason, as a runner advancing on a hit. A runner who was thrown out is hidden at the bag he
   *  was running to, which is where the play ended. */
  _animateSteal(payload) {
    if (!this.actors || this.destroyed || !this.game) return undefined;
    if (this._stealRaf) cancelAnimationFrame(this._stealRaf);
    const ROLE = ['r1', 'r2', 'r3'];
    const role = ROLE[payload.from];
    if (!role) return undefined;
    const side = this.game.half === 'top' ? 'away' : 'home';
    const wp = runnerPath().slice(payload.from + 1, payload.to + 2);
    if (wp.length < 2) return undefined;
    const facingRad = Math.atan2(wp[1].x - wp[0].x, wp[1].z - wp[0].z);
    const motion = new Set([role]); // own Set - see `_animateRunners`'s comment on the shared-null bug
    this._runnersInMotion = motion;
    this._setDiamondVisible(true);
    this.actors.play(role, 'Run');
    const t0 = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        if (this.destroyed || !this.actors) { if (this._runnersInMotion === motion) this._runnersInMotion = null; resolve(); return; }
        const frac = Math.min(1, (now - t0) / STEAL_RUN_MS);
        const p = this._pointOnPath(wp, frac);
        this.actors.setActor(role, { side, pos: p, heightFt: FIGURE_HEIGHT_FT, facingRad });
        this._paintDiamondWidget([{ from: payload.from, to: payload.to, frac }]);
        if (frac < 1) { this._stealRaf = requestAnimationFrame(step); return; }
        this._stealRaf = 0;
        if (this._runnersInMotion === motion) this._runnersInMotion = null;
        this.actors.hide(role);
        this._runnerStanding = {};
        this._syncBaseRunners();   // the slot role that owns his new bag re-derives him, standing
        this._showPop(t(payload.safe ? 'v_safe' : 'v_out'), payload.safe ? 'safe' : 'out');
        if (!payload.safe) this._showBigOut();
        this._paintHud();
        // The widget holds one beat on the finished play, then clears - it is only ever shown for
        // something in motion (R3's own rule: shown from the cut, cleared at `_returnToPlate`).
        this._stealWidgetTimer = setTimeout(() => {
          this._stealWidgetTimer = null;
          if (!this.destroyed) this._setDiamondVisible(false);
        }, RESULT_MS);
        resolve();
      };
      this._stealRaf = requestAnimationFrame(step);
    });
  }

  /** THE CHASE (R3): the fielder nearest the landing point - or, on a ball that clears the fence,
   *  nearest the fence AT THAT SPRAY ANGLE (the spec's own "(or the fence, for a homer)") - jogs
   *  there starting at the cut, arriving no earlier than the ball (`Math.max` against `flightDurMs`,
   *  R10: this play's own real chase-portion duration, no longer the constant `FLIGHT_MS`), then
   *  `Idle`. No fielding AI: the ENGINE already decided the outcome: this is presentation, run
   *  concurrently with the ball's own flight exactly like `_animateRunners`. */
  _animateFielderChase(xFt, yFt, distanceFt, sprayAngleDeg, flightDurMs) {
    if (this._fielderRaf) cancelAnimationFrame(this._fielderRaf);
    if (!this.actors || !this.game || sprayAngleDeg == null) { this._chasingFielderRole = null; return; }
    const fenceFt = this._fenceFt();
    const wallFt = fenceFtAt(sprayAngleDeg, fenceFt);
    const overFence = (distanceFt || 0) >= wallFt;
    let targetPlan = { x: xFt, y: yFt };
    if (overFence) {
      const rad = (sprayAngleDeg * Math.PI) / 180;
      targetPlan = { x: Math.sin(rad) * wallFt, y: Math.cos(rad) * wallFt };
    }
    const targetWorld = engineToWorld(targetPlan.x, targetPlan.y, 0);
    const shiftDeg = this._currentShiftDeg || 0;
    let nearestRole = null, nearestDist = Infinity, nearestPos = null;
    for (const role of FIELDER_ROLES) {
      const pos = fielderWorld(role, fenceFt, shiftDeg);
      if (!pos) continue;
      const d = Math.hypot(pos.x - targetWorld.x, pos.z - targetWorld.z);
      if (d < nearestDist) { nearestDist = d; nearestRole = role; nearestPos = pos; }
    }
    if (!nearestRole) { this._chasingFielderRole = null; return; }
    const battingSide = this.game.half === 'top' ? 'away' : 'home';
    const defenseSide = battingSide === 'away' ? 'home' : 'away';
    const naturalS = nearestDist / FIELDER_SPEED_FT_S;
    const arriveMs = Math.max(naturalS, (flightDurMs || 0) / 1000) * 1000;
    const facingRad = Math.atan2(targetWorld.x - nearestPos.x, targetWorld.z - nearestPos.z);
    this._chasingFielderRole = nearestRole;
    this.actors.play(nearestRole, 'Run');
    const t0 = performance.now();
    const wp = [nearestPos, targetWorld];
    const step = (now) => {
      if (this.destroyed) { this._chasingFielderRole = null; return; }
      const frac = Math.min(1, (now - t0) / arriveMs);
      const p = this._pointOnPath(wp, frac);
      this.actors.setActor(nearestRole, { side: defenseSide, pos: { x: p.x, y: 0, z: p.z }, heightFt: FIGURE_HEIGHT_FT, facingRad });
      if (frac < 1) {
        this._fielderRaf = requestAnimationFrame(step);
      } else {
        this.actors.idle(nearestRole);
        this._chasingFielderRole = null;
        this._fielderRaf = 0;
      }
    };
    this._fielderRaf = requestAnimationFrame(step);
  }

  /** Playtest 1 batch 3: walk or run one actor from `from` to `to` (world feet) over `durationMs`,
   *  playing `clip` ('Run' or 'Walk') the whole way and Idle once arrived. DURATION-first, not
   *  speed-first, unlike `_animateFielderChase` above - the pre-game intro and the half-inning jog
   *  swap put several actors of very different real distances through this AT ONCE and want them
   *  arriving together, not each at its own pace.
   *
   *  `skipRef` (a plain `{ skipped }` a caller flips from a tap listener) is checked every frame and
   *  snaps straight to `to` the instant it is set - root CLAUDE.md's "every new animation is
   *  skippable with a tap", and the one thing every batch-3 beat must do. Snapping to the exact
   *  target rather than just stopping is what keeps a skip from leaving anyone stranded mid-field:
   *  `to` is always a real, already-correct position (a fielder's own `fielderWorld` spot, a dugout
   *  entrance, the batter's box), the same one `_syncActors()` would have placed him at anyway. */
  _animateActorTo(role, side, from, to, { durationMs, clip = 'Run', skipRef, facingRad, mirrored } = {}) {
    return new Promise((resolve) => {
      if (this.destroyed || !this.actors) { resolve(); return; }
      const dx = to.x - from.x, dz = to.z - from.z;
      const dist = Math.hypot(dx, dz);
      const face = facingRad != null ? facingRad : (dist > 0.01 ? Math.atan2(dx, dz) : 0);
      const finish = () => {
        this.actors.setActor(role, { side, pos: to, heightFt: FIGURE_HEIGHT_FT, facingRad: face, mirrored });
        this.actors.idle(role);
        resolve();
      };
      if (!(durationMs > 0) || dist < 0.01) { finish(); return; }
      this.actors.play(role, clip);
      // Batch 4b: the clock only advances by what a frame can SHOW - each frame's step is capped
      // at ACTOR_MAX_STEP_MS. The intro calls this right after cutting to the overhead camera,
      // whose first render stalls for 1.2-1.4 s on a slow device (measured, software GL at 3x
      // density, the same at v939 as now); timed by the wall clock, every fielder was already
      // halfway out of the dugout on the first frame anyone saw. That was the `game-flow-intro`
      // probe's failure: no commit broke it, it raced the stall and lost.
      let elapsed = 0, last = null;
      const step = (now) => {
        if (this.destroyed || !this.actors) { resolve(); return; }
        if (skipRef && skipRef.skipped) { finish(); return; }
        elapsed += last == null ? 0 : Math.min(ACTOR_MAX_STEP_MS, now - last);
        last = now;
        const frac = Math.min(1, elapsed / durationMs);
        const p = { x: from.x + dx * frac, y: 0, z: from.z + dz * frac };
        this.actors.setActor(role, { side, pos: p, heightFt: FIGURE_HEIGHT_FT, facingRad: face, mirrored });
        if (frac < 1) requestAnimationFrame(step); else finish();
      };
      requestAnimationFrame(step);
    });
  }

  /** The hold half of a skippable beat (`_playIntro`'s "PLAY BALL!") - `ms`, or however much of it
   *  is left once `skipRef.skipped` goes true, whichever is shorter. Polls on the render loop's own
   *  clock rather than a raw `setTimeout`, so it shares one cancellation idiom with
   *  `_animateActorTo` above instead of a second, promise-racing one. */
  _skippableSleep(ms, skipRef) {
    return new Promise((resolve) => {
      if (!(ms > 0)) { resolve(); return; }
      const t0 = performance.now();
      const step = () => {
        if (this.destroyed || (skipRef && skipRef.skipped) || performance.now() - t0 >= ms) { resolve(); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  // ------------------------------------------------------------ playtest 1 batch 4b: live plays
  /** THE LIVE PLAY, DRAWN (docs/HANDOFF-BASEBALL-PLAYTEST-1.md batch 4b). The engine has already
   *  played the ball out in time (`liveplay.js` `resolveLivePlay`) and handed the whole timeline over
   *  as `payload.play`; this draws it frame by frame and decides NOTHING. One clock, in seconds from
   *  contact, drives everything: the ball (its sampled flight, bounce, roll and wall carom; then in a
   *  fielder's hand; then along each throw, a relay being two), all nine fielders (the one who takes
   *  it runs to where he took it; every throw's receiver runs to where he caught it; a fielder who
   *  made an out without a throw ran the ball to the bag himself), and every runner along his own
   *  legs on the 0..360 base path (`pathPoint`). A catch, an out, a run: each happens on screen at
   *  the instant the engine says it did, so the drawing can never disagree with the result.
   *
   *  The beats: the first CONTACT_HOLD_MS on the plate camera (the contact burst), the cut to the
   *  chase camera following the ball, the result word once the play is over (a home run's the
   *  instant it clears the wall), LIVE_SETTLE_MS held, then `_returnToPlate()`. A home run's trot
   *  runs at HOMER_RUNNER_SPEEDUP once the ball is gone, as the out-zone drawing always did.
   *
   *  A TAP SKIPS IT (Matt: every new animation): the clock jumps to the end, the final frame is
   *  drawn once, the word is set and the plate view comes straight back - input is never blocked
   *  once skipped. `_cutawayUp` is set for the whole play so no ordinary redraw fights it. */
  async _animateLivePlay(payload, word) {
    const play = payload.play;
    if (!this.actors || !this.game || !play) { this._liveCtx = null; return; }
    // Batch 5: the player already ran this play (`_runBasesLive`, before the engine booked it); the
    // engine's final timeline is the one he last saw, so only its last frame is drawn again here.
    const pre = this._liveCtx;
    this._liveCtx = null;
    const ctx = pre || this._liveBegin(play, payload.side || (this.game.half === 'top' ? 'away' : 'home'));
    ctx.payload = payload; ctx.word = word;
    if (pre) {
      this._hidePop();
      ctx.model = this._livePlayModel(play);
      this._liveDraw(ctx, ctx.model.endT);
    } else {
      await this._liveClock(ctx);
    }
    if (this.destroyed) return;
    await this._liveFinish(ctx, payload, word);
  }

  /** Batch 5 (Matt): "if I hit the ball and it lands in the outfield, I have to click something to
   *  send the batter to second, then again to third, then again to home. And I could change my mind
   *  halfway." `HumanAgent.runBases`: the live play is drawn exactly as `_animateLivePlay` draws it,
   *  but WHILE it runs every base on the (bigger) diamond widget is a tap target. A tap on a base is
   *  an order `{t, k}` at the play clock's current second; the engine replays the whole play with the
   *  orders so far (`view.resolve`, game.js `_livePlay`) and the drawing carries on from the same
   *  moment on the new timeline - nothing before the tap can change (liveplay.js `controlPlay`). A
   *  tap anywhere else skips to the end, the runners doing what they were last told. The orders go
   *  back to the engine, which books the same play for real; `_animateLivePlay` then only settles it. */
  async _runBasesLive(view) {
    if (this.destroyed || !this.actors || !this.game || !view || !view.play) return [];
    // The swing's timing word pops at contact, exactly as it did when 'atBatEnd' came at contact.
    this._flushPendingPitch();
    if (view.timingWord) {
      this._showPop(t('v_' + view.timingWord), view.timingWord,
        { pitchLine: this._pitchReadout(), swingLine: this._swingLine(undefined, view.timingWord) });
    }
    const ctx = this._liveBegin(view.play, view.side);
    const orders = [];
    const diamond = this.rootEl.querySelector('[data-role="diamond"]');
    ctx.tapFilter = (e) => !!(diamond && e.target && diamond.contains(e.target));
    const onBase = (e) => {
      const cell = e.target && e.target.closest && e.target.closest('[data-base]');
      if (!cell || ctx.skipRef.skipped || !ctx.running || this.destroyed) return;
      e.preventDefault();
      const k = Number(cell.dataset.base);
      const t = Math.round(ctx.clock * 1000) / 1000;
      if (t >= ctx.model.endT) return;
      const next = orders.concat([{ t, k }]);
      const play = view.resolve(next);
      if (!play) return;
      orders.push({ t, k });
      ctx.model = this._livePlayModel(play);
      cell.classList.remove('is-tapped'); void cell.offsetWidth; cell.classList.add('is-tapped');
    };
    if (diamond) diamond.addEventListener('pointerdown', onBase);
    ctx.onCut = () => { ctx.running = true; if (diamond) diamond.classList.add('is-running'); };
    await this._liveClock(ctx);
    ctx.running = false;
    if (diamond) { diamond.classList.remove('is-running'); diamond.removeEventListener('pointerdown', onBase); }
    ctx.tapFilter = null;
    if (!this.destroyed) this._liveCtx = ctx;
    return orders;
  }

  /** Batch 6 (Matt): "if the ball is hit to an outfielder, I'd have to time pressing a button
   *  correctly in order to catch it. If I mis-time it, I bobble it... and if the ball lands, I'd
   *  choose where to throw it." `HumanAgent.fieldBall`: the live play is drawn as `_animateLivePlay`
   *  draws it, with the FIELDING PANEL over the control band (always the band's own box, so nothing
   *  moves). His fielder runs to the ball on his own. CATCH: a ball slides along the button's track
   *  toward the target box and reaches its centre as the ball reaches the glove; a tap while it is
   *  inside the box (`est.catchWinS`) catches it, any other tap - or none by the time it leaves the
   *  box - bobbles it. Then the five throw buttons (Cutoff, which is Hold on an infield ball, 1B,
   *  2B, 3B, Home) are live from the moment he has the ball until `est.tAuto`, when he throws on
   *  his own. Each input re-resolves the play (`view.resolve`) and the drawing carries on from the
   *  same moment. Taps on the field do nothing until the throw is made (the play is his to play,
   *  not to skip), then skip the rest as always. */
  async _fieldBallLive(view) {
    if (this.destroyed || !this.actors || !this.game || !view || !view.play || !view.est) return {};
    this._flushPendingPitch();
    const est = view.est;
    const ctx = this._liveBegin(view.play, view.side === 'home' ? 'away' : 'home');
    const panel = this.rootEl.querySelector('[data-role="fieldpanel"]');
    const input = { catchT: undefined, throw: null };
    let phase = 'catch';      // catch -> have (throw buttons live) -> done
    let e = est;              // the est of the play as last resolved (the catch changes tHave)
    const q = (sel) => panel && panel.querySelector(sel);
    const catchBtn = q('[data-role="fldcatch"]');
    const label = q('[data-role="fldlabel"]');
    const ballEl = q('[data-role="fldball"]');
    const target = q('[data-role="fldtarget"]');
    const btns = panel ? [...panel.querySelectorAll('[data-to]')] : [];
    const resolve = () => {
      const play = view.resolve({ catchT: input.catchT, throw: input.throw });
      if (!play) return;
      e = play.est || e;
      ctx.model = this._livePlayModel(play);
    };
    const paintThrows = () => {
      for (const b of btns) {
        const live = phase === 'have';
        const chosen = input.throw && String(input.throw.to) === b.dataset.to;
        b.disabled = !live;
        b.classList.toggle('is-live', live);
        b.classList.toggle('is-armed', !!chosen);
        const name = b.dataset.to === 'cut' ? (e.infield ? t('fld_hold') : t('fld_cut')) : t('fld_' + ['1b', '2b', '3b', 'home'][Number(b.dataset.to)]);
        b.textContent = (chosen ? '\u25CF ' : '') + name;
      }
    };
    const setCatchWord = (key) => { if (label) label.textContent = t(key); };
    const afterCatch = () => {
      phase = e.throwNeeded ? 'wait' : 'done';
      if (catchBtn) { catchBtn.disabled = true; catchBtn.classList.remove('is-live'); }
      ctx.minEndT = phase === 'wait' ? e.tAuto : 0;
      paintThrows();
    };
    const onCatch = (ev) => {
      if (phase !== 'catch' || ctx.skipRef.skipped || this.destroyed) return;
      ev.preventDefault();
      input.catchT = Math.round(ctx.clock * 1000) / 1000;
      resolve();
      setCatchWord(e.bobble ? 'fld_bobble' : 'fld_caught');
      if (catchBtn) catchBtn.dataset.result = e.bobble ? 'bobble' : 'caught';
      afterCatch();
    };
    const onThrow = (ev) => {
      const b = ev.target && ev.target.closest && ev.target.closest('[data-to]');
      if (!b || phase !== 'have' || this.destroyed) return;
      ev.preventDefault();
      const tt = Math.round(ctx.clock * 1000) / 1000;
      input.throw = { t: tt, to: b.dataset.to === 'cut' ? 'cut' : Number(b.dataset.to) };
      resolve();
      phase = 'done';
      ctx.minEndT = 0;
      paintThrows();
    };
    if (panel) {
      setCatchWord('fld_catch');
      if (catchBtn) { catchBtn.disabled = false; catchBtn.classList.add('is-live'); delete catchBtn.dataset.result; }
      if (target) target.style.width = Math.round(2 * est.catchWinS * FLD_PX_PER_S) + 'px';
      if (ballEl) ballEl.style.transform = `translateX(${-FLD_CUE_S * FLD_PX_PER_S}px)`;
      paintThrows();
      panel.classList.add('is-on');
      panel.setAttribute('aria-hidden', 'false');
      if (catchBtn) catchBtn.addEventListener('pointerdown', onCatch);
      panel.addEventListener('pointerdown', onThrow);
    }
    // Nothing on the field skips the play until the throw is made.
    ctx.tapFilter = (ev) => (panel && ev.target && panel.contains(ev.target)) || phase !== 'done';
    ctx.minEndT = est.takeT + est.catchWinS + 0.1;
    ctx.onFrame = (clock) => {
      if (ballEl) {
        const dx = Math.max(-FLD_CUE_S, Math.min(FLD_CUE_S, clock - est.takeT)) * FLD_PX_PER_S;
        ballEl.style.transform = `translateX(${dx.toFixed(1)}px)`;
        ballEl.classList.toggle('is-in', phase === 'catch' && Math.abs(clock - est.takeT) <= est.catchWinS);
      }
      if (phase === 'catch' && clock > est.takeT + est.catchWinS) {
        input.catchT = null;          // it went by: bobbled
        resolve();
        setCatchWord('fld_bobble');
        if (catchBtn) catchBtn.dataset.result = 'bobble';
        afterCatch();
      }
      if (phase === 'wait' && clock >= e.tHave) { phase = 'have'; paintThrows(); }
      if (phase === 'have' && clock >= e.tAuto) { phase = 'done'; ctx.minEndT = 0; paintThrows(); }
    };
    await this._liveClock(ctx);
    ctx.onFrame = null;
    ctx.tapFilter = null;
    if (panel) {
      if (catchBtn) catchBtn.removeEventListener('pointerdown', onCatch);
      panel.removeEventListener('pointerdown', onThrow);
      panel.classList.remove('is-on');
      panel.setAttribute('aria-hidden', 'true');
    }
    if (!this.destroyed) this._liveCtx = ctx;
    return { catchT: input.catchT === undefined ? null : input.catchT, throw: input.throw };
  }

  /** The start of a drawn live play: everything `_liveClock` and `_liveFinish` share. */
  _liveBegin(play, battingSide) {
    const defenseSide = battingSide === 'away' ? 'home' : 'away';
    const ctx = {
      play, model: this._livePlayModel(play), battingSide, defenseSide,
      mode: this.state.mode === 'pitching' ? 'pitching' : 'batting',
      skipRef: { skipped: false }, clips: {}, outsShown: new Set(), cut: false, homerShown: false,
      lastBall: null, clock: 0, running: false, tapFilter: null, onCut: null, payload: null, word: null,
    };
    ctx.onTap = (e) => { if (ctx.tapFilter && ctx.tapFilter(e)) return; ctx.skipRef.skipped = true; };
    this.rootEl.addEventListener('pointerdown', ctx.onTap, { capture: true, passive: true });
    if (this._crossingHideTimer) { clearTimeout(this._crossingHideTimer); this._crossingHideTimer = null; }
    this._cutawayUp = true;
    this._hidePop();
    // The runners are this play's now: nothing else may stand them on a bag until it is over.
    ctx.runnerRoles = new Set(play.runners.map((r) => LIVE_RUNNER_ROLE[r.from]).filter(Boolean));
    this._runnersInMotion = ctx.runnerRoles;
    this._rbActive = ctx.runnerRoles.has('rb');
    this.actors.setForceHidden('batter', this._rbActive);
    const contactPos = this.actors.lastBallPos() || { x: 0, y: zoneRectFt().cy, z: ZONE.z };
    const ball0 = engineToWorld(0, 0, (play.ball.samples[0] || [0, 0, 3])[2]);
    ctx.contactOff = { x: contactPos.x - ball0.x, y: contactPos.y - ball0.y, z: contactPos.z - ball0.z };
    ctx.lastBall = contactPos;
    if (!this._reducedMotion() && this._fieldW && this.actors.camera) {
      this._contactBurstStart = performance.now();
      this._contactBurstPx = projectToCanvas(this.actors.camera, contactPos, this._fieldW, this._fieldH);
    } else {
      this._contactBurstStart = null;
    }
    return ctx;
  }

  /** One frame of a live play at time `t`, from `ctx.model` (which a base-running tap replaces). */
  _liveDraw(ctx, t) {
    const model = ctx.model, play = model.play, payload = ctx.payload || {};
    // The ball: the engine's own position, with the contact point's small offset from home plate
    // blended out over its first 0.35 s so it leaves exactly where the bat met it.
    const b = this._liveBallAt(model, t);
    const k = Math.max(0, 1 - t / 0.35);
    const off = ctx.contactOff;
    ctx.lastBall = b ? { x: b.x + off.x * k, y: Math.max(0.3, b.y + off.y * k), z: b.z + off.z * k } : null;
    this.actors.setBall(ctx.lastBall);
    this._drawLiveFielders(model, t, ctx.defenseSide, ctx.clips, ctx.lastBall);
    const states = this._drawLiveRunners(model, t, ctx.battingSide, ctx.clips);
    this._paintDiamondLive(states);
    for (const o of play.outs) {
      const key = `${o.id}@${o.t}`;
      if (t >= o.t && !ctx.outsShown.has(key)) { ctx.outsShown.add(key); if (!ctx.skipRef.skipped) this._showBigOut(); }
    }
    if (play.ball.homer && !ctx.homerShown && t >= model.homerT) {
      ctx.homerShown = true;
      if (!ctx.skipRef.skipped) this._triggerHomerun({ distanceFt: payload.distanceFt, exitVeloMph: payload.exitVeloMph, launchAngleDeg: payload.launchAngleDeg });
      if (ctx.word) this._setLine1(ctx.word);
    }
    if (!ctx.cut && t >= CONTACT_HOLD_MS / 1000) {
      ctx.cut = true;
      this.actors.setCamera('chase');
      this._setDiamondVisible(true);
      this.actors.chaseAt(ctx.lastBall || model.lastHeld || { x: 0, y: 2, z: -60 }, true);
      if (ctx.onCut) ctx.onCut();
    }
    if (ctx.cut) {
      if (ctx.lastBall) this.actors.chaseAt(ctx.lastBall);
      this._drawOverlayChase(null);
    } else {
      this._drawOverlay(ctx.mode);
      if (this._contactBurstStart != null) this._drawContactBurst(performance.now() - this._contactBurstStart);
    }
  }

  /** The play's clock: seconds from contact, each frame's step capped at ACTOR_MAX_STEP_MS so a
   *  stalled frame (the chase camera's first render) slows the play instead of skipping it. It runs
   *  until `ctx.model.endT` - which a base-running tap can move either way. */
  _liveClock(ctx) {
    return new Promise((resolve) => {
      let last = null;
      const step = (now) => {
        if (this.destroyed) { resolve(); return; }
        ctx.clock += last == null ? 0 : Math.min(ACTOR_MAX_STEP_MS, now - last) / 1000;
        last = now;
        // Batch 6: a fielding play is held open while the catch or the throw is still the player's.
        const endT = Math.max(ctx.model.endT, ctx.minEndT || 0);
        if (ctx.skipRef.skipped) ctx.clock = Math.max(ctx.clock, endT);
        if (ctx.onFrame) ctx.onFrame(Math.min(ctx.clock, endT));
        this._liveDraw(ctx, Math.min(ctx.clock, endT));
        if (ctx.clock < endT) this._liveRaf = requestAnimationFrame(step);
        else { this._liveRaf = 0; resolve(); }
      };
      this._liveRaf = requestAnimationFrame(step);
    });
  }

  /** The end of a drawn live play: the result word, LIVE_SETTLE_MS held, back to the plate. */
  async _liveFinish(ctx, payload, word) {
    if (!ctx.cut) { this.actors.setCamera('chase'); this._setDiamondVisible(true); }
    if (!ctx.homerShown) this._setLine1(word);
    if (payload.doublePlay) this._setLine1(t('res_double_play'));
    await this._skippableSleep(LIVE_SETTLE_MS, ctx.skipRef);
    this.rootEl.removeEventListener('pointerdown', ctx.onTap, true);
    if (this.destroyed) return;
    // Hand everyone back to the ordinary between-pitch picture: the runners re-derived from the
    // engine's bases (`_runnerStanding` cleared so every slot is placed fresh), every fielder the
    // play moved back on his rest clip, and `_returnToPlate()` redraws them all on their spots.
    for (const role of RUNNER_ROLES) this.actors.hide(role);
    if (this._runnersInMotion === ctx.runnerRoles) this._runnersInMotion = null;
    this._runnerStanding = {};
    for (const role of Object.keys(ctx.clips)) {
      if (role === 'pitcher' || RUNNER_ROLES.includes(role)) continue;
      this.actors.idle(role);
    }
    this._returnToPlate();
  }

  /** Everything `_animateLivePlay` needs precomputed from the engine's timeline, in WORLD feet:
   *  each fielder's own list of runs (the chase, a run to cover a bag, a run to tag it himself), who
   *  holds the ball when, and the play's real end time (a home run's trot compressed as drawn). */
  _livePlayModel(play) {
    const L = SETTINGS.LIVE_PLAY;
    const lgv = (tab) => (tab[this.game.league] != null ? tab[this.game.league] : tab.majors);
    const spd = lgv(L.fielderFtS);
    const react = lgv(L.reactionS);
    const W = (p) => engineToWorld(p.x, p.y, 0);
    const moves = {};   // role -> [{t0, to:{x,z}, spd, arriveBy}]
    const addMove = (pos, t0, to, arriveBy) => {
      const role = LIVE_ROLE[pos];
      if (!role) return;
      (moves[role] = moves[role] || []).push({ t0, to, arriveBy });
    };
    const spots = {};
    for (const [pos, p] of Object.entries(play.fielders || {})) if (LIVE_ROLE[pos]) spots[LIVE_ROLE[pos]] = W(p);
    const ps = play.possession;
    // Who holds the ball, from when: [{t, role}] - the fielder who took it, then each throw's
    // receiver on its arrival (a wild throw is nobody's until the play ends).
    const holders = [];
    if (ps) {
      const reach = ps.caught ? L.catchReachFt : L.fieldReachFt;
      const from = W(ps.runFrom), at = W(ps);
      const d = Math.hypot(at.x - from.x, at.z - from.z);
      const f = d > reach ? (d - reach) / d : 0;
      addMove(ps.pos, ps.runStartT, { x: from.x + (at.x - from.x) * f, z: from.z + (at.z - from.z) * f }, ps.t);
      // Batch 6: a bobbled ball is his again only once he has picked it up.
      holders.push({ t: ps.bobble ? ps.pickT : ps.t, role: LIVE_ROLE[ps.pos], pos: ps.pos });
    }
    const throws = play.throws || [];
    // A fielder is busy until he lets go of the ball: the one who took it until his first throw,
    // and each receiver until he throws it on (a double play's pivot).
    const busy = {};
    if (ps) busy[ps.pos] = throws.length && throws[0].from === ps.pos ? throws[0].tRelease : ps.t;
    for (const th of throws) {
      const to = W(th.toPt);
      // The receiver: off at his reaction (or once he has thrown, if he was the thrower), there
      // before the ball - he was, in the engine.
      // Batch 5: a player-run play is redrawn on every tap, and a throw a tap brought about must not
      // make its receiver jump - he starts for the bag LIVE_CTL_COVER_LEAD_S before the throw, not
      // at his reaction time (in the past, on the new timeline).
      // Batch 6: the same on a play the player fields (a throw he chose).
      const lead = (play.controlled || play.fielded) ? th.tRelease - LIVE_CTL_COVER_LEAD_S : 0;
      addMove(th.to, Math.max(react, busy[th.to] || 0, lead), to, th.tArrive);
      busy[th.from] = Math.max(busy[th.from] || 0, th.tRelease);
      if (!th.wild) holders.push({ t: th.tArrive, role: LIVE_ROLE[th.to], pos: th.to });
    }
    // An out with no throw arriving at that bag at that moment: the fielder holding the ball ran it
    // there himself (liveplay.js `planDelivery`'s 'run').
    for (const o of play.outs || []) {
      if (o.base == null || o.base < 0) continue;
      const bp = W(pathPoint(90 * (o.base + 1)));
      const thrown = throws.some((th) => Math.abs(th.tArrive - o.t) < 0.05 && Math.hypot(W(th.toPt).x - bp.x, W(th.toPt).z - bp.z) < 3);
      if (thrown) continue;
      const h = holders.filter((x) => x.t <= o.t + 1e-6).pop();
      if (h) addMove(h.pos, (play.controlled || play.fielded) ? Math.max(h.t, o.t - LIVE_CTL_COVER_LEAD_S) : h.t, bp, o.t);
    }
    for (const role of Object.keys(moves)) moves[role].sort((a, b) => a.t0 - b.t0);
    // The play's drawn end: the engine's own end, or later if a runner is still going (a home run's
    // trot is drawn at HOMER_RUNNER_SPEEDUP once the ball is gone).
    const homerT = play.ball.homer ? play.endT : null;
    const warp = (t) => (homerT != null && t > homerT ? homerT + (t - homerT) * HOMER_RUNNER_SPEEDUP : t);
    const unwarp = (t) => (homerT != null && t > homerT ? homerT + (t - homerT) / HOMER_RUNNER_SPEEDUP : t);
    // Over when the ball is held and nobody is still running: the last catch or throw, and every
    // runner either standing on a base, across the plate, or out and off the field. (The engine's
    // own `endT` also counts a runner's run past the moment he was put out, which is not drawn.)
    let endT = Math.max(homerT || 0, ps ? ps.t : 0, holdSFloor());
    for (const r of play.runners || []) {
      const g = r.legs[r.legs.length - 1];
      if (r.outT != null) endT = Math.max(endT, unwarp(r.outT) + LIVE_OUT_HIDE_S);
      else if (g) endT = Math.max(endT, unwarp(g.t0 + Math.abs(g.s1 - g.s0) / g.spd));
    }
    for (const th of throws) endT = Math.max(endT, th.tArrive + (th.wild ? LIVE_WILD_MAX_FT / LIVE_WILD_FT_S : 0));
    return { play, spots, moves, holders, spd, homerT, warp, endT: endT + 0.2, lastHeld: null };
    function holdSFloor() { return CONTACT_HOLD_MS / 1000 + 0.3; }
  }

  /** The ball at time `t` (world feet), or null once it has left the park. */
  _liveBallAt(model, t) {
    const play = model.play;
    const ps = play.possession;
    if (!ps || t < ps.t) {
      const sm = play.ball.samples;
      if (play.ball.homer && t > model.homerT + 0.6) return null;
      let i = 1;
      while (i < sm.length - 1 && sm[i][0] < t) i++;
      const a = sm[i - 1] || sm[0], b = sm[i] || a;
      const f = b[0] > a[0] ? Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0]))) : 1;
      let s = a[1] + (b[1] - a[1]) * f;
      const h = a[2] + (b[2] - a[2]) * f;
      if (play.ball.homer && t > sm[sm.length - 1][0]) s = sm[sm.length - 1][1] + (t - sm[sm.length - 1][0]) * 60;
      const rad = (play.ball.spray * Math.PI) / 180;
      return engineToWorld(Math.sin(rad) * s, Math.cos(rad) * s, Math.max(0.3, h));
    }
    if (ps.bobble && t < ps.pickT) {
      // Batch 6: bobbled - out of the glove and down at his feet, a step on along the ball's line,
      // until he picks it up.
      const f = Math.min(1, (t - ps.t) / LIVE_BOBBLE_DROP_S);
      const rad = (play.ball.spray * Math.PI) / 180;
      const a = engineToWorld(ps.x + Math.sin(rad) * 3 * f, ps.y + Math.cos(rad) * 3 * f, 0);
      return { x: a.x, y: Math.max(0.3, LIVE_HAND_FT * (1 - f * f)), z: a.z };
    }
    const throws = play.throws || [];
    let last = null;
    for (const th of throws) {
      if (t < th.tRelease) break;
      last = th;
      if (t < th.tArrive) {
        const f = (t - th.tRelease) / Math.max(0.01, th.tArrive - th.tRelease);
        const a = engineToWorld(th.fromPt.x, th.fromPt.y, 0), b = engineToWorld(th.toPt.x, th.toPt.y, 0);
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        return { x: a.x + (b.x - a.x) * f, y: LIVE_HAND_FT + d * LIVE_THROW_ARC * 4 * f * (1 - f), z: a.z + (b.z - a.z) * f };
      }
    }
    if (last && last.wild) {
      // Past the man it was thrown to, rolling away along the throw's own line.
      const a = engineToWorld(last.fromPt.x, last.fromPt.y, 0), b = engineToWorld(last.toPt.x, last.toPt.y, 0);
      const d = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const more = Math.min(LIVE_WILD_MAX_FT, (t - last.tArrive) * LIVE_WILD_FT_S);
      return { x: b.x + ((b.x - a.x) / d) * more, y: 0.3, z: b.z + ((b.z - a.z) / d) * more };
    }
    // In somebody's hand: the latest holder, wherever he is right now.
    const h = model.holders.filter((x) => x.t <= t + 1e-6).pop();
    const p = h && this._liveFielderAt(model, h.role, t);
    if (!p) return model.lastHeld;
    model.lastHeld = { x: p.x, y: LIVE_HAND_FT, z: p.z };
    return model.lastHeld;
  }

  /** Where fielder `role` is at time `t`: his spot, then each of his runs in order (a run starts
   *  from wherever the last one left him and goes at league speed, faster only if that is what it
   *  takes to be there when the engine says he was). Returns {x, z, moving, dir}. */
  _liveFielderAt(model, role, t) {
    let cur = model.spots[role];
    if (!cur) return null;
    cur = { x: cur.x, z: cur.z };
    let moving = false, dir = null;
    const list = model.moves[role] || [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (t <= m.t0) break;
      const tEnd = i + 1 < list.length ? Math.min(t, list[i + 1].t0) : t;
      const dx = m.to.x - cur.x, dz = m.to.z - cur.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.01) continue;
      const need = m.arriveBy != null ? Math.max(0.01, m.arriveBy - m.t0) : Infinity;
      const v = Math.max(model.spd, d / need);
      const go = v * (tEnd - m.t0);
      if (go >= d) { cur = { x: m.to.x, z: m.to.z }; continue; }
      cur = { x: cur.x + (dx / d) * go, z: cur.z + (dz / d) * go };
      if (tEnd === t) { moving = true; dir = Math.atan2(dx, dz); }
    }
    return { x: cur.x, z: cur.z, moving, dir };
  }

  /** All nine fielders at time `t`, with the clip each one should be on: Run while running, Throw
   *  around each of his releases, Catch around each catch, otherwise his resting clip - and a
   *  fielder the play never moved keeps whatever he was doing (the pitcher's follow-through). */
  _drawLiveFielders(model, t, side, clips, ball) {
    const play = model.play;
    for (const role of Object.keys(model.spots)) {
      const p = this._liveFielderAt(model, role, t);
      if (!p) continue;
      let clip = p.moving ? 'Run' : null;
      let facing = p.moving ? p.dir : (ball ? Math.atan2(ball.x - p.x, ball.z - p.z) : 0);
      for (const th of play.throws || []) {
        if (LIVE_ROLE[th.from] === role && t >= th.tRelease - LIVE_THROW_WINDUP_S && t < th.tRelease + 0.4) {
          clip = 'Throw';
          const to = engineToWorld(th.toPt.x, th.toPt.y, 0);
          // The Throw clip (the pickoff's own motion) throws to the figure's right: turn so the
          // target is there (the left, for a mirrored figure).
          facing = Math.atan2(to.x - p.x, to.z - p.z) + (this.actors.mirroredOf(role) ? Math.PI / 2 : -Math.PI / 2);
        } else if (LIVE_ROLE[th.to] === role && !th.wild && Math.abs(t - th.tArrive) < LIVE_CATCH_S && clip !== 'Throw') {
          clip = 'Catch';
        }
      }
      const ps = play.possession;
      if (ps && LIVE_ROLE[ps.pos] === role && Math.abs(t - ps.t) < LIVE_CATCH_S && clip !== 'Throw') clip = 'Catch';
      if (!clip && clips[role]) clip = 'Idle';
      this.actors.setActor(role, { side, pos: { x: p.x, y: 0, z: p.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: facing });
      if (clip && clips[role] !== clip) { clips[role] = clip; this.actors.play(role, clip); }
    }
  }

  /** Every runner at time `t` on his own legs (`liveplay.js`'s `at()`, drawn): a runner leading off
   *  eases out to where his first leg starts; one who is out stops there and leaves the field
   *  LIVE_OUT_HIDE_S later; one who scored leaves once he has touched the plate. Returns each
   *  runner's drawn state for the diamond widget. */
  _drawLiveRunners(model, t, side, clips) {
    const states = [];
    for (const r of model.play.runners || []) {
      const role = LIVE_RUNNER_ROLE[r.from];
      if (!role) continue;
      const tr = model.warp(t);
      const base = r.from < 0 ? 0 : 90 * (r.from + 1);
      const sAt = (tt) => {
        const legs = r.legs;
        if (!legs.length) return base;
        if (tt < legs[0].t0) return base + (legs[0].s0 - base) * (legs[0].t0 > 0 ? Math.max(0, tt) / legs[0].t0 : 1);
        let g = legs[0];
        for (const x of legs) if (x.t0 <= tt) g = x;
        const dirS = Math.sign(g.s1 - g.s0);
        return g.s0 + dirS * Math.min(Math.abs(g.s1 - g.s0), g.spd * (tt - g.t0));
      };
      const outT = r.outT != null ? r.outT : null;
      const s = sAt(outT != null ? Math.min(tr, outT) : tr);
      const sPrev = sAt(outT != null ? Math.min(tr - 0.05, outT) : tr - 0.05);
      const scored = s >= 359.5 && r.scoredT != null;
      const gone = (outT != null && tr > outT + LIVE_OUT_HIDE_S) || (s >= 359.5 && tr > this._liveReachT(r, 359.5) + LIVE_SCORED_HIDE_S);
      states.push({ role, id: r.id, s, moving: Math.abs(s - sPrev) > 0.05, out: outT != null && tr >= outT, gone, scored });
      if (gone) { this.actors.hide(role); continue; }
      const p = pathPoint(s), q = pathPoint(Math.min(360, s + (s >= sPrev ? 1 : -1)));
      const w = engineToWorld(p.x, p.y, 0), wq = engineToWorld(q.x, q.y, 0);
      const facing = Math.abs(s - sPrev) > 0.05 ? Math.atan2(wq.x - w.x, wq.z - w.z) : RUNNER_STAND_FACING_RAD;
      this.actors.setActor(role, { side, pos: { x: w.x, y: 0, z: w.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: facing });
      const clip = Math.abs(s - sPrev) > 0.05 ? 'Run' : 'Idle';
      if (clips[role] !== clip) { clips[role] = clip; this.actors.play(role, clip); }
    }
    return states;
  }

  /** The (drawn) time runner `r` first reaches base-path position `s`, or Infinity. */
  _liveReachT(r, s) {
    for (const g of r.legs) {
      if (g.s1 >= s && g.s0 <= s && g.s1 > g.s0) return g.t0 + (s - g.s0) / g.spd;
    }
    return Infinity;
  }

  /** The diamond widget from the drawn runners, not from `this.game.bases` (already the play's
   *  after-state): a base is filled by whoever is standing on it right now, and every runner
   *  between bases is a moving dot. */
  _paintDiamondLive(states) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="diamond"]');
    if (!el) return;
    const CELL = ['1b', '2b', '3b'];
    for (let i = 0; i < 3; i++) {
      const cellEl = el.querySelector(`[data-cell="${CELL[i]}"]`);
      if (!cellEl) continue;
      const on = states.find((st) => !st.gone && !st.out && Math.abs(st.s - 90 * (i + 1)) < 0.5);
      cellEl.classList.toggle('is-on', !!on);
      const numEl = cellEl.querySelector('[data-role="num"]');
      if (numEl) numEl.textContent = on ? String(this._jerseyFor(on.id)) : '';
    }
    const moving = states.filter((st) => !st.gone && !st.out && st.s < 359.5 && Math.abs(st.s - 90 * Math.round(st.s / 90)) >= 0.5);
    for (let i = 0; i < DIAMOND_DOT_COUNT; i++) {
      const dotEl = el.querySelector(`[data-dot="${i}"]`);
      if (!dotEl) continue;
      const st = moving[i];
      if (!st) { dotEl.style.opacity = '0'; continue; }
      const from = Math.max(-1, Math.min(2, Math.floor(st.s / 90) - 1));
      const p = lerpDiamondPct(from, from + 1, (st.s - 90 * (from + 1)) / 90);
      dotEl.style.left = p.x + '%';
      dotEl.style.top = p.y + '%';
      dotEl.style.opacity = '1';
    }
  }

  /** The overlay while the chase camera is live: nothing at all during the flight (the ball is a
   *  real object in the scene now, not a drawn dot), and the landing marker's LABEL once it is
   *  down. Kept separate from `_drawOverlay` because that one draws the strike zone, which means
   *  nothing out in the outfield. */
  _drawOverlayChase(marker) {
    const ctx = this.ctx, w = this._fieldW, h = this._fieldH;
    if (!ctx || !w) return;
    ctx.clearRect(0, 0, w, h);
    // R4: confetti draws on every frame the chase overlay redraws, marker or not - a homer can
    // trigger mid-flight (`marker` still null then) and confetti must keep falling on into the
    // marker hold that follows, right up until `_returnToPlate()` (`_hideHomerun`) cuts it off.
    if (this._homerActive && !this._reducedMotion()) this._drawConfetti(performance.now() - this._homerConfettiStart);
    if (!marker || !this.actors || !this.actors.camera) return;
    const p = projectToCanvas(this.actors.camera, { x: marker.land.x, y: 0.3, z: marker.land.z }, w, h);
    if (p.behind) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    const text = marker.kind === 'out' ? '\u2715' : (marker.kind === 'hr' ? 'HR' : (marker.label || ''));
    if (!text) { ctx.restore(); return; }
    ctx.strokeText(text, p.x, p.y);
    ctx.fillStyle = marker.kind === 'hr' ? '#111' : '#fff';
    ctx.fillText(text, p.x, p.y);
    ctx.restore();
  }

  /** R4 (docs/BASEBALL-3D-BUILD.md section 9): fires once per home run, from
   *  `_animateBattedBall`'s own step the instant the ball's ground distance crosses the fence.
   *  Seeds the confetti particles (so every particle's own random fall is fixed for this one homer,
   *  not re-rolled every frame) and shows the DOM word/strip. */
  _triggerHomerun(stats) {
    this._homerConfettiStart = performance.now();
    this._homerActive = true;
    if (!this._reducedMotion()) this._initConfetti();
    this._showHomerun(stats);
  }

  /** The `HOME RUN` word and its stats strip (`{ft} ft  {mph} mph  {deg}°`) - one DOM element,
   *  opacity/transform only (fixed geometry: it has a reserved spot in the field band, `.bb-homerun`
   *  in baseball.css, and never affects layout). Reduced motion still shows both, just without the
   *  0.6->1.0 scale-in (`.bb-homerun.is-on` under `prefers-reduced-motion: reduce`, baseball.css). */
  _showHomerun(stats) {
    const el = this.rootEl && this.rootEl.querySelector('[data-role="homerun"]');
    if (!el) return;
    const wordEl = el.querySelector('[data-role="hrword"]');
    const stripEl = el.querySelector('[data-role="hrstrip"]');
    if (wordEl) wordEl.textContent = t('homerun');
    if (stripEl) {
      const ft = Math.round(stats.distanceFt || 0);
      const mph = Math.round(stats.exitVeloMph || 0);
      const deg = Math.round(stats.launchAngleDeg || 0);
      stripEl.textContent = `${t('stats_ft', { n: ft })}   ${t('stats_mph', { n: mph })}   ${deg}°`;
    }
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    el.classList.add('is-on');
  }

  /** The homer element's only hide - `_returnToPlate()`'s own call, so it can never outlive the
   *  cutaway (a homer that somehow never got here would leave the word stuck over the plate view). */
  _hideHomerun() {
    this._homerActive = false;
    const el = this.rootEl && this.rootEl.querySelector('[data-role="homerun"]');
    if (el) el.classList.remove('is-on');
  }

  /** CONFETTI_COUNT rectangles, each with a fixed x/delay/colour/spin drawn ONCE per homer so every
   *  frame's fall is deterministic relative to its own start rather than re-randomised. */
  _initConfetti() {
    this._confettiParticles = Array.from({ length: CONFETTI_COUNT }, (_, i) => ({
      x: Math.random(),
      delay: Math.random() * (CONFETTI_MS * 0.3),
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      rot: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.006,
    }));
  }

  /** 40 falling 6x10px rectangles, from the top of the field band, over CONFETTI_MS - drawn on the
   *  overlay canvas by `_drawOverlayChase`, every frame `_homerActive` is set. A particle past
   *  CONFETTI_MS (relative to its own staggered `delay`) is simply skipped, so the fall thins out
   *  rather than snapping off all at once. */
  _drawConfetti(elapsedMs) {
    const ctx = this.ctx, w = this._fieldW, h = this._fieldH;
    if (!ctx || !w || !this._confettiParticles) return;
    ctx.save();
    for (const p of this._confettiParticles) {
      const t2 = elapsedMs - p.delay;
      if (t2 < 0 || t2 > CONFETTI_MS) continue;
      const frac = t2 / CONFETTI_MS;
      ctx.save();
      ctx.translate(p.x * w, frac * h);
      ctx.rotate(p.rot + p.spin * t2);
      ctx.fillStyle = p.color;
      ctx.fillRect(-3, -5, 6, 10);
      ctx.restore();
    }
    ctx.restore();
  }

  /** The pitch, through the batting camera: the ball leaves the pitcher's hand and
   *  GROWS as it approaches - real engine data (`pitchResult.x`/`timeToPlateS`), not a cosmetic
   *  approximation, since the human batter's own decideSwing has the real resolved pitch in hand.
   *  BB-3b commit 4: the lateral position now follows `_pitchBendFrac` - the engine's own `path`
   *  is a straight line (pitch.js never models an intermediate curve), so a literal read of it
   *  would draw every pitch type identically; the bend shape is presentation only, per the spec
   *  ("curveball bends from release, slider from steerFromFrac") - it always reaches exactly
   *  `pitchResult.x` at t=1, so the engine's own value stays the truth at the plate. Also carries
   *  R1: `_actorBallAt` puts a real sphere on a real line from the pitcher's own hand to the zone
   *  (its own header). The bend is unchanged - it is still presentation only, still exactly the
   *  engine's `x` at t=1 - it just feeds a world x rather than a screen-space lateral offset, and
   *  the ball GROWS because the camera is a camera, not because a pinhole law was written out by
   *  hand. */
  _animatePitchFlight(pitchResult) {
    return new Promise((resolveP) => {
      const dur = pitchResult.timeToPlateS * 1000;
      const t0 = performance.now();
      this._flightActive = true;
      this._resetReleasePoint();
      const resolve = () => {
        // R2: the target marker lives only while the ball does. `_target` is what `_drawBatCursor`
        // draws; clearing it here is what takes the marker off the screen at the crossing.
        this._target = null;
        // STAGE 8 row 3 (THE CROSSING HOLD): leave the ball exactly where it crossed
        // (`setBall` already left it there) instead of hiding it this same frame, so
        // a take's big word (Ball/Strike/Foul) has something to point at. `_contactHold` cancels
        // this if a ball IN PLAY takes the ball over first - see its own header.
        if (this._crossingHideTimer) clearTimeout(this._crossingHideTimer);
        this._crossingHideTimer = setTimeout(() => {
          this._crossingHideTimer = null;
          if (!this.destroyed) this._actorBallHide();
        }, CROSSING_HOLD_MS);
        this._flightActive = false;
        // THE PITCHER RETURNS TO SET (stage 7, docs/BASEBALL-3D-BUILD.md section 7, row 3): the
        // CPU's own delivery cross-fades back to Set PITCHER_RETURN_MS after the ball crosses the
        // plate - never at release, so the clip's own follow-through tail (past poses.js's `mark`)
        // gets to play out first. Never scheduled once the screen is gone.
        if (!this.destroyed) {
          if (this._pitcherReturnTimer) clearTimeout(this._pitcherReturnTimer);
          this._pitcherReturnTimer = setTimeout(() => {
            if (!this.destroyed && this.actors) this.actors.toSet();
          }, PITCHER_RETURN_MS);
        }
        resolveP();
      };
      const step = (now) => {
        if (this.destroyed) return resolve();
        const frac = Math.min(1, (now - t0) / dur);
        // R2: the ball travels from the pitch's own STRAIGHT point to where it really crosses, in
        // both axes, on the bend shape its type is drawn with - and the batting TARGET MARKER
        // rides the same two numbers, so what the marker promises is exactly where the ball goes.
        const p = pitchPointAt(pitchResult, frac);
        this._target = p;
        this._drawStaticField();
        this._actorBallAt(p.x, p.y + (p.hump || 0), frac);
        // R4: the fire trail, drawn on top of `_drawStaticField()`'s own zone-box redraw this same
        // frame - never before `_actorBallAt`, or the trail would sample a ball position one frame
        // stale.
        this._maybeDrawFireTrail(pitchResult, frac);
        if (frac < 1) {
          this._pitchRaf = requestAnimationFrame(step);
        } else {
          resolve();
        }
      };
      this._pitchRaf = requestAnimationFrame(step);
    });
  }

  /** BB-3b commit 6: the standalone `.bb-back` button's own leave confirm - `window.confirm` is
   *  banned by the handoff's own contract (section 7), and was also the only one anywhere in this
   *  repo. In-hub, `isInProgress()` above answers the SAME question for the hub's own leave
   *  dialog (`requestLeave()` in `js/hub.js`), so this only fires standalone; both paths now ask
   *  before dropping a game with the same `.gh-overlay`/`.gh-modal` primitive every other confirm
   *  in this repo uses, never a browser dialog. */
  async _confirmBack() {
    if (this.screen === 'play' && this.game && this.game.winner == null && !this.game.aborted) {
      const leave = await this._confirmForfeitModal();
      if (!leave) return;
      // R15-B: leaving mid-CAREER-game from the standalone back button really does end that game
      // (unlike the hub's own back pill, which just pauses - see `destroy()`'s header) - the doc's
      // own forfeit button, reached from the same confirm this screen already had. `game.abort()`
      // still resolves `playGame()`, so `_careerEndHandled` stops the ordinary end-of-game fold
      // from ALSO firing right behind this one.
      if (this.careerGame && this.career) { await this._forfeitLiveCareerGame(); return; }
    }
    if (this.game) this.game.abort();
    this._backToLauncher();
  }

  _confirmForfeitModal() {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'gh-overlay';
      overlay.innerHTML = `
        <div class="gh-modal" role="dialog" aria-modal="true">
          <p>${t('confirm_forfeit')}</p>
          <div class="gh-modal__actions">
            <button type="button" class="gh-btn" data-act="cancel">${t('cancel')}</button>
            <button type="button" class="gh-btn gh-btn--primary" data-act="leave">${t('leave')}</button>
          </div>
        </div>`;
      this.rootEl.appendChild(overlay);
      const done = (leave) => { overlay.remove(); resolve(leave); };
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => done(false));
      overlay.querySelector('[data-act="leave"]').addEventListener('click', () => done(true));
    });
  }

  /** Forfeits the career game CURRENTLY being played (standalone back button only - see
   *  `_confirmBack`). Records the score as it stood at the moment of leaving, then goes to career
   *  home directly - not `_backToLauncher()`, which is the HUB's launcher and means nothing for a
   *  standalone career page (its `history.back()` is a no-op on a page with no prior entry). */
  async _forfeitLiveCareerGame() {
    if (this._careerEndHandled) return;
    this._careerEndHandled = true;
    const g = this.game;
    if (g) g.abort();
    const you = g ? (g.score[this.playerSide] || 0) : 0;
    const cpu = g ? (g.score[this.playerSide === 'home' ? 'away' : 'home'] || 0) : 0;
    const before = this.career.state;
    const beforeUnspent = before.unspent, beforePointsLost = before.pointsLost;
    const out = finishGame(before, { won: false, you, cpu, forfeit: true, meta: this.careerMeta });
    this.career.state = out.state;
    recordGameResult(out.record, () => this._careerLog('forfeit', { you, them: cpu, won: false }));
    await saveGameEnd(out.state);
    this.career.health = careerSyncHealth();
    if (this.destroyed) return;
    this.tab = 'career';
    this.screen = 'setup';
    this._renderSetup();
    this._fit();
    if (out.resolved) {
      const pointsEarned = Math.max(0, (out.state.unspent - beforeUnspent) + (out.state.pointsLost - beforePointsLost));
      this._showSeasonModal({ trophy: out.trophy, pointsEarned });
    }
  }

  _backToLauncher() {
    window.dispatchEvent(new CustomEvent('gamehub:backtolauncher'));
    if (window.history.length > 1) window.history.back();
  }

  // -------------------------------------------------------------------------------- end modal
  _showEndModal() {
    if (this.destroyed || !this.game) return;
    const g = this.game;
    // R15-B: a career opponent can put the player at 'home' - Quick Play's `playerSide` is always
    // 'away', so this branch is a no-op there.
    const you = g.score[this.playerSide], cpu = g.score[this.playerSide === 'home' ? 'away' : 'home'];
    const wonYou = g.winner === this.playerSide;
    const modal = document.createElement('div');
    modal.className = 'bb-end-overlay';

    if (this.careerGame && this.career) {
      // R15-B item 3: the score, the season record, and the points earned this game, with Continue
      // back to career home (never Play again - a career game is not repeatable on demand).
      const r = this._lastCareerGameResult || { pointsEarned: 0, resolved: false, trophy: null };
      const rec = seasonRecord(this.career.state);
      modal.innerHTML = `
        <div class="bb-end-modal">
          <button type="button" class="bb-end-close" data-act="close" aria-label="${t('close')}">&times;</button>
          <div class="bb-end-title">${wonYou ? t('end_win') : (g.winner === 'tie' ? t('end_tie') : t('end_loss'))}</div>
          <div class="bb-end-line">${meText()} ${you} - ${cpu} ${t('cpu')}</div>
          <div class="bb-end-line">${t('season_record').replace('{w}', String(rec.wins)).replace('{l}', String(rec.losses))}</div>
          <div class="bb-end-line">${t('points_earned').replace('{n}', String(r.pointsEarned || 0))}</div>
          <div class="bb-end-actions">
            <button type="button" class="gh-btn gh-btn--primary" data-act="continue">${t('continue_btn')}</button>
          </div>
        </div>`;
      this.rootEl.appendChild(modal);
      const toHome = () => {
        modal.remove();
        this.tab = 'career';
        this.screen = 'setup';
        this._renderSetup();
        this._fit();
        if (r.resolved) this._showSeasonModal(r);
      };
      modal.querySelector('[data-act="close"]').addEventListener('click', toHome);
      modal.querySelector('[data-act="continue"]').addEventListener('click', toHome);
      return;
    }

    modal.innerHTML = `
      <div class="bb-end-modal">
        <button type="button" class="bb-end-close" data-act="close" aria-label="${t('close')}">&times;</button>
        <div class="bb-end-title">${wonYou ? t('end_win') : (g.winner === 'tie' ? t('end_tie') : t('end_loss'))}</div>
        <div class="bb-end-line">${meText()} ${you} - ${cpu} ${t('cpu')}</div>
        <div class="bb-end-actions">
          <button type="button" class="gh-btn gh-btn--primary" data-act="again">${t('play_again')}</button>
          <button type="button" class="gh-btn" data-act="done">${t('done')}</button>
        </div>
      </div>`;
    this.rootEl.appendChild(modal);
    const close = () => { modal.remove(); this._backToLauncher(); };
    modal.querySelector('[data-act="close"]').addEventListener('click', close);
    modal.querySelector('[data-act="done"]').addEventListener('click', close);
    modal.querySelector('[data-act="again"]').addEventListener('click', () => {
      modal.remove();
      this.screen = 'setup';
      this._renderSetup();
      this._fit();
    });
  }

  /** R15-B item 3: shown after the end modal when the finishing game also resolved the season -
   *  the trophy shape and name, or Missed the playoffs, the points earned, and the new league name
   *  when a Gold advanced the ladder. */
  _showSeasonModal(result) {
    if (this.destroyed || !this.career || !this.rootEl) return;
    const trophy = Number.isInteger(result.trophy) ? result.trophy : 0;
    const state = this.career.state;
    const season = state.season; // still 'done', still carrying the league just played
    const advanced = trophy === 3 && season && season.league !== state.league;

    const titleText = trophy === 1 ? t('trophy_bronze') : trophy === 2 ? t('trophy_silver')
      : trophy === 3 ? t('trophy_gold') : t('season_missed');
    // Doc item 10 (Matt, 2026-09-23): a World Series win gets its own celebration - the title
    // number, a Perfect Season, and any pitch it unlocked (Eephus at 1, Cutter at 2). The next Majors
    // season is ready behind Continue; caps and difficulty do not change.
    const ws = trophy === 3 && season && season.league === 'majors';
    const titles = Number(state.wsTitles) || 0;
    const newPitches = ws ? SETTINGS.unlockedPitchesFor('majors', titles)
      .filter((p) => !SETTINGS.unlockedPitchesFor('majors', titles - 1).includes(p)) : [];
    const wsLines = ws ? `
        <div class="bb-end-line">${t('ws_title_n').replace('{n}', String(titles))}</div>
        ${season.perfect ? `<div class="bb-end-line">${t('ws_perfect')}</div>` : ''}
        ${newPitches.map((p) => `<div class="bb-end-line">${t('ws_new_pitch').replace('{pitch}', t('pitchname_' + p))}</div>`).join('')}` : '';
    const modal = document.createElement('div');
    modal.className = 'bb-end-overlay';
    modal.innerHTML = `
      <div class="bb-end-modal">
        <button type="button" class="bb-end-close" data-act="close" aria-label="${t('close')}">&times;</button>
        <div class="bb-end-title">${ws ? t('ws_champions') : t('season_over')}</div>
        ${trophy > 0 ? `<div class="bb-trophy-big" aria-hidden="true">${trophySVG(trophy)}</div>` : ''}
        ${ws ? wsLines : `<div class="bb-end-line">${titleText}</div>`}
        <div class="bb-end-line">${t('points_earned').replace('{n}', String(result.pointsEarned || 0))}</div>
        ${advanced ? `<div class="bb-end-line">${t('league_advanced').replace('{league}', t('league_' + state.league))}</div>` : ''}
        <div class="bb-end-actions">
          <button type="button" class="gh-btn gh-btn--primary" data-act="ok">${t('continue_btn')}</button>
        </div>
      </div>`;
    this.rootEl.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector('[data-act="close"]').addEventListener('click', close);
    modal.querySelector('[data-act="ok"]').addEventListener('click', close);
  }

  // -------------------------------------------------------------------------------- Tune panel (dev only)
  _openTune() {
    if (!this.dev) return;
    // R2 (docs/BASEBALL-3D-BUILD.md section 9): the meter's and the charged swing's own knobs are
    // gone from settings.js, so a slider for each of them would read `undefined` and write a key
    // nothing consumes. The 2-D cursor's radii and the vertical bands are what took their place.
    const KEYS_ENGINE = ['fastballMs', 'timingWindow', 'foulMult', 'swingDelay', 'perfectMs',
      'flyOffsetFrac', 'popupOffsetFrac', 'offsetSprayDeg', 'aimScatter'];
    const KEYS_UI = ['betweenMs', 'windupMs', 'resultMs'];
    const sheet = document.createElement('div');
    sheet.className = 'bb-tune-overlay';
    const row = (label, group, key, val, min, max, step) => `
      <label class="bb-tune-row">
        <span>${label}</span>
        <input type="range" data-group="${group}" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${val}">
        <span class="bb-tune-val" data-out="${group}.${key}">${val}</span>
      </label>`;
    let html = '<div class="bb-tune-sheet"><h2>Tune</h2>';
    for (const k of KEYS_ENGINE) {
      const v = SETTINGS.FEEL.engine[k];
      html += row(k, 'engine', k, v, 0, Math.max(2, v * 3), v < 2 ? 0.01 : 1);
    }
    for (const k of KEYS_UI) {
      const v = SETTINGS.FEEL.ui[k];
      html += row(k, 'ui', k, v, 0, Math.max(2, v * 3), 1);
    }
    html += `<div class="bb-tune-actions">
      <button type="button" class="gh-btn" data-act="copy">Copy settings</button>
      <button type="button" class="gh-btn gh-btn--primary" data-act="close">Close</button>
    </div></div>`;
    sheet.innerHTML = html;
    document.body.appendChild(sheet);
    sheet.querySelectorAll('input[type="range"]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const group = inp.dataset.group, key = inp.dataset.key;
        const val = parseFloat(inp.value);
        SETTINGS.FEEL[group][key] = val;
        const out = sheet.querySelector(`[data-out="${group}.${key}"]`);
        if (out) out.textContent = val;
      });
    });
    sheet.querySelector('[data-act="close"]').addEventListener('click', () => sheet.remove());
    sheet.querySelector('[data-act="copy"]').addEventListener('click', () => {
      const json = JSON.stringify(SETTINGS.FEEL, null, 2);
      if (navigator.clipboard) navigator.clipboard.writeText(json).catch(() => {});
    });
  }

  // -------------------------------------------------------------------------------- Frames panel (dev only)
  /** BB-3b correction: "Build the dev-only flip-through page first and check foot drift across
   *  the eight frames before wiring the timeline." Originally a sprite flip-through with a "3D
   *  preview" button beside it (stages 1-4); stage 5 (docs/BASEBALL-3D-BUILD.md section 3.10)
   *  removed the sprite frames it flipped through along with the rest of the sprite path, so this
   *  now opens straight on the 3D preview (`_open3DCheck`) - the only figures left to check. */
  _openFrameCheck() {
    if (!this.dev) return;
    const sheet = document.createElement('div');
    sheet.className = 'bb-tune-overlay';
    sheet.innerHTML = `
      <div class="bb-tune-sheet">
        <h2>Frames</h2>
        <div class="bb-tune-actions">
          <button type="button" class="gh-btn gh-btn--primary" data-act="close">Close</button>
        </div>
      </div>`;
    document.body.appendChild(sheet);
    sheet.querySelector('[data-act="close"]').addEventListener('click', () => {
      if (this._devActors) { this._devActors.dispose(); this._devActors = null; }
      sheet.remove();
    });
    this._open3DCheck(sheet);
  }

  /** docs/BASEBALL-3D-BUILD.md section 3.7, rebuilt for R1: the dev-only 3D check. It used to be
   *  both figures anchored on a small copy of `plate.webp`; there is no picture any more, so it is
   *  now the REAL scene - a second `Actors` with its own stadium and the same three cameras, in the
   *  panel's own box - plus the clip buttons, the scrubber, a home/away recolour and a camera
   *  picker, so a pose can be seeked to and held, and each camera's composition checked, on the
   *  phone. The model path is `globalThis.__bbDevModelUrl` when a test harness sets it; a
   *  missing/failed load is caught and shown in the panel, never thrown. */
  async _open3DCheck(sheet) {
    if (this._devActors) { this._devActors.dispose(); this._devActors = null; }
    const tuneSheet = sheet.querySelector('.bb-tune-sheet');
    let wrap = sheet.querySelector('[data-role="dev3d-wrap"]');
    if (wrap) wrap.remove();
    // Stale clip buttons/scrubber from a previous open would otherwise keep listeners closed over
    // the actors instance just disposed above - drop them here, unconditionally, not only on the
    // success path below (a failed initGL()/load() must not leave a dead control behind).
    const staleClipCtl = tuneSheet.querySelector('[data-role="dev3d-clipctl"]');
    if (staleClipCtl) staleClipCtl.remove();
    wrap = document.createElement('div');
    wrap.dataset.role = 'dev3d-wrap';
    wrap.className = 'bb-dev3d-wrap';
    tuneSheet.insertBefore(wrap, tuneSheet.querySelector('.bb-tune-actions'));
    const w = 320, h = 342;

    if (closedOrGoneCheck(this, sheet)) return;
    const [{ Actors, BATTER_FACING_RAD, PITCHER_FACING_RAD, CATCHER_FACING_RAD, UMPIRE_FACING_RAD }, { CLIPS }] =
      await Promise.all([import('./actors.js'), import('./poses.js')]);
    if (closedOrGoneCheck(this, sheet)) return;
    const actors = new Actors(wrap);
    this._devActors = actors;
    if (!actors.initGL()) {
      wrap.appendChild(Object.assign(document.createElement('div'), { className: 'bb-dev3d-err', textContent: 'No WebGL context' }));
      return;
    }
    actors.resize(w, h);
    const modelUrl = globalThis.__bbDevModelUrl || new URL('../models/player.glb', import.meta.url).href;
    try {
      await actors.load(modelUrl);
    } catch (e) {
      console.warn('baseball 3D dev preview: model failed to load', e);
      wrap.appendChild(Object.assign(document.createElement('div'), { className: 'bb-dev3d-err', textContent: 'No model yet (baseball/models/player.glb)' }));
      return;
    }
    if (closedOrGoneCheck(this, sheet)) { actors.dispose(); this._devActors = null; return; }
    actors.buildField(this._fenceFt(), this.league);
    await actors.setBatter({ side: 'home', pos: { x: -BATTER_BOX.x, y: 0, z: BATTER_BOX.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: BATTER_FACING_RAD });
    await actors.setPitcher({ side: 'away', pos: { x: RUBBER.x, y: RUBBER.y, z: RUBBER.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: PITCHER_FACING_RAD });
    await actors.setCatcher({ side: 'away', pos: { x: CATCHER.x, y: 0, z: CATCHER.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: CATCHER_FACING_RAD });
    await actors.setUmpire({ pos: { x: UMPIRE.x, y: 0, z: UMPIRE.z }, heightFt: FIGURE_HEIGHT_FT, facingRad: UMPIRE_FACING_RAD });
    if (closedOrGoneCheck(this, sheet)) { actors.dispose(); this._devActors = null; return; }
    actors.setCamera('batter');
    actors.idle('pitcher'); actors.idle('catcher'); actors.idle('umpire');
    actors.start();

    // Clip buttons + a scrubber, so a pose can be seeked to and held next to a sprite frame on the
    // phone. Every named CLIPS entry with authored keys gets a button, grouped by the actor that
    // owns it (CLIP_ROLE). The scrubber pauses the mixer action at the chosen time instead of
    // racing the running render loop. A home/away select recolours the players together; R1 adds
    // the camera picker, which is the only way to check the three compositions without playing.
    const CLIP_ROLE = { Idle: 'batter', Swing: 'batter', Miss: 'batter', Set: 'pitcher', Pitch: 'pitcher', Crouch: 'catcher' };
    const clipCtl = document.createElement('div');
    clipCtl.dataset.role = 'dev3d-clipctl';
    clipCtl.className = 'bb-dev3d-clipctl';
    const clipsFor = (role) => Object.keys(CLIPS).filter((n) => CLIPS[n].keys.length && CLIP_ROLE[n] === role);
    clipCtl.innerHTML = `
      <div class="bb-tune-actions" data-role="dev3d-clipbtns">
        ${clipsFor('batter').map((n) => `<button type="button" class="gh-btn" data-clip="${n}">${n}</button>`).join('')}
      </div>
      <div class="bb-tune-actions" data-role="dev3d-clipbtns-pitcher">
        ${[...clipsFor('pitcher'), ...clipsFor('catcher')].map((n) => `<button type="button" class="gh-btn" data-clip="${n}">${n}</button>`).join('')}
      </div>
      <label class="bb-tune-row"><span>Time</span>
        <input type="range" data-role="dev3d-scrub" min="0" max="1" step="0.01" value="0">
        <span class="bb-tune-val" data-role="dev3d-scrub-val">0.00s</span>
      </label>
      <label class="bb-tune-row"><span>Camera</span>
        <select data-role="dev3d-cam"><option value="batter">batter</option><option value="pitcher">pitcher</option><option value="chase">chase</option></select>
      </label>
      <label class="bb-tune-row"><span>Colours</span>
        <select data-role="dev3d-side"><option value="home">home</option><option value="away">away</option></select>
      </label>`;
    tuneSheet.insertBefore(clipCtl, tuneSheet.querySelector('.bb-tune-actions'));
    const scrub = clipCtl.querySelector('[data-role="dev3d-scrub"]');
    const scrubVal = clipCtl.querySelector('[data-role="dev3d-scrub-val"]');
    const sideSel = clipCtl.querySelector('[data-role="dev3d-side"]');
    const camSel = clipCtl.querySelector('[data-role="dev3d-cam"]');
    let currentClip = null;
    let currentRole = null;
    const playClip = (name) => {
      const def = CLIPS[name];
      if (!def || !def.keys.length) return;
      currentClip = name;
      currentRole = CLIP_ROLE[name] || 'batter';
      const dur = def.keys[def.keys.length - 1].t;
      scrub.max = String(dur || 1);
      scrub.value = '0';
      scrubVal.textContent = '0.00s';
      actors.play(currentRole, name);
      const a = actors.actors[currentRole].actions[name];
      if (a) a.paused = false;
    };
    for (const btn of clipCtl.querySelectorAll('[data-clip]')) {
      btn.addEventListener('click', () => playClip(btn.dataset.clip));
    }
    scrub.addEventListener('input', () => {
      if (!currentClip || !currentRole) return;
      const a = actors.actors[currentRole].actions[currentClip];
      if (!a) return;
      a.paused = true;
      a.time = parseFloat(scrub.value);
      scrubVal.textContent = `${a.time.toFixed(2)}s`;
    });
    camSel.addEventListener('change', () => {
      actors.setCamera(camSel.value);
      if (camSel.value === 'chase') actors.chaseAt({ x: 0, y: 8, z: -120 }, true);
    });
    sideSel.addEventListener('change', () => {
      const side = sideSel.value;
      actors.setBatter({ side });
      actors.setPitcher({ side });
    });
    playClip('Idle');
  }
}

/** True once the game instance or the Frames sheet itself is gone - checked after every await in
 *  _open3DCheck so a slow model load never places actors into, or leaves a render loop running
 *  against, a screen nobody is looking at any more. */
function closedOrGoneCheck(screen, sheet) {
  return screen.destroyed || !sheet.isConnected;
}

// ---------------------------------------------------------------------------------------------
// HumanAgent: implements decidePitch/decideSwing by driving the real UI and waiting for input.
class HumanAgent {
  constructor(screen, league, playerTeam) {
    this.screen = screen;
    this.league = league;
    this.playerTeam = playerTeam;
    // BB-3b commit 4: opts into game.js's pre-rolled scatter seam (see its own header) - a CPU/
    // model agent never sets this, so its own pitches never consume the extra draw and stay
    // byte-identical to every prior phase.
    this.previewsPitch = true;
  }

  /** The human's own pitcher (whichever player teams.js put at the top of the roster - see
   *  makePlayerTeam) - needed to replicate flyPitch's aim-scatter formula in the UI's own preview,
   *  see decidePitch's own header. */
  _ownPitcher() {
    const team = this.playerTeam;
    if (!team) return null;
    return team.players.find((p) => p.id === team.pitcherId) || null;
  }

  async decidePitch(view) {
    const s = this.screen;
    if (s.destroyed) return { type: 'fastball', aim: { x: 0, y: 0 } };
    s.state.mode = 'pitching';
    // 'Set' (== idle('pitcher')) until the tap - a continuous loop clip, so nothing needs to be
    // replayed per tick. The away batter is static until the 'swing' event.
    s.actors.idle('pitcher'); s.actors.idle('batter');
    s.state.actionLabel = 'act_pitch';
    s._onPickoff = null;   // RA: rebound below, per turn - a stale handler would answer a dead promise
    s._paintStrip();
    s._paintModeLabels();
    s._paintActionSlots();
    s._setLine1(''); s._setLine2('');
    s._paintPadMarker();
    s._drawStaticField(); // cut back to the pitch camera - the last at-bat may have left the
                          // chase camera up (_animateBattedBall)
    s._paintRing('idle');

    // R2 (docs/BASEBALL-3D-BUILD.md section 9): TAP ONCE, THEN AIM. There is no meter, no second
    // tap and no steering after release - the reference game's own shape
    // (docs/BASEBALL-REFERENCE-B9.md, pitching steps 2 and 3). The tap starts the delivery; the
    // pad is live through it; at `PITCH_DRAG_MS` (the delivery's own mark, where the ball leaves
    // the hand) the cursor is SAMPLED and that is the pitch.
    return new Promise((resolve) => {
      let thrown = false;
      s._onMainUp = null;
      // RA (docs/BASEBALL-3D-BUILD.md section 9): THE PICKOFF WELL. It is not an arming action -
      // tapping it IS the decision, so it resolves this turn with `{pickoff: true}` and no pitch is
      // thrown at all. It shares `thrown` with the PITCH tap below, so whichever comes first wins
      // and the other is dead: a tap on PICKOFF while the wind-up is already running cannot throw
      // a second ball from the same hand. The well is only enabled before PITCH in the first place
      // (`_paintActionSlots`), and it is cleared the moment either path fires.
      s._onPickoff = () => {
        if (s.destroyed || thrown) return;
        thrown = true;
        s._onPickoff = null; s._onMainDown = null;
        s.state.actionLabel = null;
        s._paintModeLabels(); s._paintActionSlots();
        resolve({ pickoff: true, type: s.state.selectedPitch, aim: { x: s.cursor.x, y: s.cursor.y } });
      };
      s._onMainDown = () => {
        if (s.destroyed || thrown) return;
        thrown = true;
        s._onMainDown = null;
        // RA: the delivery has started, so the pickoff well goes dead and dark with it.
        s._onPickoff = null;
        s.state.actionLabel = null;
        s._paintActionSlots();
        s.actors.play('pitcher', 'Pitch', { markAtMs: PITCH_DRAG_MS });
        // The sample happens at the MARK, not at the tap: everything the thumb does in between is
        // the aim. Cancelled on destroy (`_pitchDragTimer`, cleared in `destroy()`), so a screen
        // torn down mid-wind-up never throws a pitch into a dead DOM.
        if (s._pitchDragTimer) clearTimeout(s._pitchDragTimer);
        s._pitchDragTimer = setTimeout(() => {
          s._pitchDragTimer = null;
          if (s.destroyed) { resolve({ type: s.state.selectedPitch, aim: { x: 0, y: 0 } }); return; }
          this._throw(view, resolve);
        }, PITCH_DRAG_MS);
      };
    });
  }

  /** The pitch itself, once the wind-up has reached its mark: sample the cursor, run the REAL
   *  `flyPitch` on the REAL pre-rolled draws to learn exactly where this pitch is going, fly it,
   *  and resolve with the aim so `game.js` computes the identical result a moment later.
   *
   *  Running the engine's own function here is what replaces BB-3's hand-copied replica of the
   *  scatter/Nice/hang formula: there is one implementation of "where does this pitch end up", and
   *  the drawn ball and the scored pitch are the same object by construction. The four draws come
   *  from `view.scatterDraw` (game.js's `previewsPitch` seam), so no extra randomness is spent. */
  _throw(view, resolve) {
    const s = this.screen;
    const type = s.state.selectedPitch;
    const aim = { x: s.cursor.x, y: s.cursor.y };
    const pitcher = this._ownPitcher();
    const hand = (pitcher && pitcher.throws) || 'R';
    if (s._testNoScatter) view.scatterDraw = { x: 0.5, y: 0.5, bx: 0.5, by: 0.5 };
    const draws = view.scatterDraw || { x: Math.random(), y: Math.random(), bx: Math.random(), by: Math.random() };
    const cap = SETTINGS.CAPS[this.league] != null ? SETTINGS.CAPS[this.league] : SETTINGS.CAPS.majors;
    const skill01 = Math.max(0, Math.min(1, ((pitcher && pitcher.skills.pitchAcc) || 0) / cap));
    const preview = flyPitch(type, aim, skill01, SETTINGS, () => 0.5, (pitcher && pitcher.skills) || {},
      { scatter: draws, pitcherHand: hand }, this.league);

    // What this delivery actually asked for and where it is actually going - the pitch-drag
    // probe's own read, and the honest answer to "did the drag reach the engine".
    s._lastThrow = { aim, type, preview };
    const durationMs = preview.timeToPlateS * 1000;
    const t0 = performance.now();
    s._resetReleasePoint();   // R1: sample the hand at THIS release, never the last one
    s._flightActive = true;
    const flightStep = (now) => {
      if (s.destroyed) return finishFlight();
      const frac = Math.min(1, (now - t0) / durationMs);
      const p = pitchPointAt(preview, frac);
      s._drawStaticField();
      s._actorBallAt(p.x, p.y + (p.hump || 0), frac);
      // R4: the human's OWN pitch gets the same fire trail as the CPU's - `preview.isStrike` is
      // known here the same way (`flyPitch` already ran, above).
      s._maybeDrawFireTrail(preview, frac);
      if (frac < 1) s._flightRaf = requestAnimationFrame(flightStep);
      else finishFlight();
    };
    const finishFlight = () => {
      s._flightActive = false;
      // STAGE 8 row 3 (THE CROSSING HOLD): hold the ball at its crossing point rather than hiding
      // it this same frame, so a called ball/strike on the human's OWN pitch also shows where it
      // crossed. `_contactHold` cancels this if the pitch turns out to be put in play.
      if (s._crossingHideTimer) clearTimeout(s._crossingHideTimer);
      s._crossingHideTimer = setTimeout(() => {
        s._crossingHideTimer = null;
        if (!s.destroyed) s._actorBallHide();
      }, CROSSING_HOLD_MS);
      // THE PITCHER RETURNS TO SET (stage 7, section 7, row 3), and the CPU batter drops back to
      // Idle at the same moment rather than staying wherever its last 'swing' event left it.
      if (!s.destroyed) {
        if (s._pitcherReturnTimer) clearTimeout(s._pitcherReturnTimer);
        s._pitcherReturnTimer = setTimeout(() => {
          if (s.destroyed || !s.actors) return;
          s.actors.toSet();
          s.actors.idle('batter');
        }, PITCHER_RETURN_MS);
      }
      resolve({ type, aim });
    };
    s._flightRaf = requestAnimationFrame(flightStep);
  }

  /** Batch 5: the player runs his own runners by tapping bases on the diamond while the play is
   *  drawn (`_runBasesLive`); returns his taps as orders for the engine to book. */
  async runBases(view) {
    const s = this.screen;
    if (s.destroyed) return [];
    return s._runBasesLive(view);
  }

  /** Batch 6: the CPU put the ball in play and the player fields it: the play is drawn with the
   *  fielding panel live (`_fieldBallLive`); returns his catch tap and throw for the engine to book. */
  async fieldBall(view) {
    const s = this.screen;
    if (s.destroyed) return {};
    return s._fieldBallLive(view);
  }

  async decideSwing(view) {
    const s = this.screen;
    if (s.destroyed) return { action: 'take' };
    s.state.mode = 'batting';
    s.actors.idle('batter');
    s.state.actionLabel = 'act_ready';
    s._onPickoff = null;   // RA: this is the batting turn; nothing here answers the pickoff well
    s._paintModeLabels();
    s._paintActionSlots();
    s._paintPadMarker();
    s._drawStaticField();
    const pitch = view.pitch;
    // STAGE 8 row 5: staged here, pushed at plate CROSSING (`_flushPendingPitch`).
    s.state.pendingPitch = { type: pitch.type, isStrike: pitch.isStrike, mph: Math.round(pitchMph(pitch, this.league)) };

    // R2: READY, then the pitch. Nothing moves until the player asks for it - the reference
    // game's own batting flow (docs/BASEBALL-REFERENCE-B9.md, batting steps 1 and 2), and the
    // reason the batting half no longer starts a wind-up under a player who is still choosing a
    // mode. The pad is live from READY onward; the button becomes SWING.
    await new Promise((ready) => {
      if (s.destroyed) { ready(); return; }
      s._onMainUp = null;
      // `_pendingReady` is what `destroy()` calls: a screen torn down while this turn is waiting
      // for READY would otherwise leave this promise pending for ever (nothing else can settle it -
      // there is no timer here by design, since a player may take as long as they like), and the
      // engine's own `playAtBat` would sit awaiting a decision that can never arrive.
      s._pendingReady = () => { s._pendingReady = null; s._onMainDown = null; ready(); };
      s._onMainDown = () => { s._pendingReady = null; s._onMainDown = null; ready(); };
    });
    if (s.destroyed) return { action: 'take', steal: !!s.state.armedSteal };
    s.state.actionLabel = 'act_swing';
    s._paintModeLabels();
    // RA (docs/BASEBALL-3D-BUILD.md section 9): READY has been tapped, so STEAL and BUNT are no
    // longer offered - both are decisions made BETWEEN pitches, and the pitch is now coming.
    s._paintActionSlots();
    // Batch 2: the squaring itself already happened at `_onBuntDown`, the instant the well was
    // held - there is nothing left to start here, and re-playing the clip on every READY tap would
    // restart its loop for no reason under a bat that never actually moved.

    // The CPU's own wind-up (FEEL.ui.windupMs), THEN the ball leaves the hand.
    await s._stepWindup();
    if (s.destroyed) return { action: 'take', steal: !!s.state.armedSteal };

    const flightPromise = s._animatePitchFlight(pitch);

    // Playtest 1, batch 2 (2026-09-23): Matt: "if I hold it down, the bat should stay there... if
    // the pitch crosses the bat, contact happens on its own - no timing tap." A held bunt resolves
    // POSITIONALLY, at the pitch's own crossing instant, never on a tap - the tap-to-swing path
    // below is for an ordinary (non-bunt) turn only. `state.armedBunt` cannot go from false to true
    // past this point (the well only ever arms while `preReady`, before this promise exists), so
    // one check here is enough to know which turn this is for its whole remaining life.
    if (s.state.armedBunt) {
      return new Promise((resolve) => {
        let resolved = false;
        let crossTimer = null;
        const finish = (result) => {
          if (resolved) return;
          resolved = true;
          if (crossTimer) clearTimeout(crossTimer);
          s._resolveBuntTake = null;
          s._clearArmed();
          resolve(result);
        };
        // Released before the pitch arrives: the bat is pulled back - an ordinary take, exactly
        // "a take in bunt mode is an ordinary take."
        s._resolveBuntTake = () => finish({ action: 'take', steal: !!s.state.armedSteal });
        const crossMs = pitch.timeToPlateS * 1000;
        crossTimer = setTimeout(() => {
          // Still held when the pitch crosses: contact happens on its own, wherever the bar
          // actually is right now - no swing tap, no timing quality. `swing.js`'s `buntSwing`/
          // `outcomes.js`'s `resolveBunt` decide fair/foul/pop-up from this position alone.
          // `finish()`'s own `_clearArmed()` ends the hold (`_endBuntHold`) in the same breath, so
          // a stray real release a moment later finds no listener left: "releasing after the pitch
          // is past does nothing."
          finish({ action: 'swing', cursor: { x: s.cursor.x, y: s.cursor.y }, bunt: true,
            mode: s.state.battingMode, steal: !!s.state.armedSteal });
        }, crossMs);
        if (flightPromise && flightPromise.catch) flightPromise.catch(() => {});
      });
    }

    return new Promise((resolve) => {
      let resolved = false;
      let timer = null;
      const F = SETTINGS.FEEL.engine;
      const releaseMs0 = performance.now();
      // ONE TAP (R2): the charged swing is gone, so the swing happens on the way DOWN and the
      // timing is that instant - never a release time, which is what the hold-to-charge made it.
      const settle = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        s._onMainDown = null; s._onMainUp = null;
        const releaseMs = performance.now() - releaseMs0;
        const timing = timingFromRelease(releaseMs, pitch.timeToPlateS, F);
        const steal = !!s.state.armedSteal;
        s.actors.play('batter', 'Swing', { markAtMs: 80, fade: 0 });
        s._clearArmed();
        resolve({ action: 'swing', cursor: { x: s.cursor.x, y: s.cursor.y }, timingErrorMs: timing, mode: s.state.battingMode, steal });
      };
      s._onMainDown = settle;
      s._onMainUp = null;

      const timeoutMs = pitch.timeToPlateS * 1000 + 250;
      timer = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        s._onMainDown = null; s._onMainUp = null;
        // A take: the batter never left Idle (no half-cock pose exists - inventing one is a
        // feature not discussed, docs/BASEBALL-3D-BUILD.md section 3.6).
        // RA: a take still carries the steal - the runner left with the pitch, not with the swing.
        const steal = !!s.state.armedSteal;
        s._clearArmed();
        resolve({ action: 'take', steal });
      }, timeoutMs);
      // The flight promise is what the crossing hold and the pitcher's return hang off; nothing
      // here waits on it (the swing resolves on its own tap or its own timeout), but a rejection
      // must not become an unhandled one.
      if (flightPromise && flightPromise.catch) flightPromise.catch(() => {});
    });
  }
}

function timingFromRelease(releaseMs, timeToPlateS, F) {
  const crossMs = timeToPlateS * 1000;
  const idealReleaseMs = crossMs - F.swingDelay;
  return releaseMs - idealReleaseMs;
}

function pitchMph(pitch, league) {
  const readout = (SETTINGS.READOUT[league] || SETTINGS.READOUT.majors);
  return readout[pitch.type] || readout.fastball;
}

/** R4: a flat [r,g,b] lerp, shared by the fire trail (orange->white) and the contact burst
 *  (white->gold) - the two R4 effects that fade a colour over a fraction 0..1. */
function lerpColor(a, b, t) {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
}

/** Presentation-only break SHAPE: what fraction of the pitch's own total break has happened at
 *  flight-fraction `t`. Always 1 at t=1, so the drawn ball always ends exactly on the engine's own
 *  truth - only the PATH there differs by type: a curveball bends from the moment it leaves the
 *  hand, a slider late, a fastball not at all (it has no break to shape). `pitch.js` models the
 *  break as a single offset at the plate, so this is the whole of the curve a player sees. */
function pitchBendFrac(type, t) {
  if (type === 'curveball') return 1 - Math.pow(1 - t, 2.2); // bends early, eases into its final spot
  if (type === 'slider' || type === 'cutter') {
    // Late break: nothing for the first half, then all of it (the slider's own character, and the
    // cutter's more so). `SLIDER_BEND_FROM` replaces the steer table's own deleted steerFromFrac.
    if (t <= SLIDER_BEND_FROM) return 0;
    const local = (t - SLIDER_BEND_FROM) / (1 - SLIDER_BEND_FROM);
    return local * local;
  }
  return t;
}
const SLIDER_BEND_FROM = 0.5;

/** WHERE THE BALL IS, in zone units, at `frac` of its flight (R2) - the ONE function the pitch
 *  animation and the batting target marker both read, so the marker can never promise a spot the
 *  ball does not reach. It runs from the pitch's own straight point to its real crossing point on
 *  `pitchBendFrac`'s shape, in both axes. `hump` is the eephus's lob, PRESENTATION only and added
 *  to the drawn ball's height but never to the marker or to anything the engine scores. */
function pitchPointAt(pitchResult, frac) {
  const sx = pitchResult.straightX != null ? pitchResult.straightX : pitchResult.x;
  const sy = pitchResult.straightY != null ? pitchResult.straightY : (pitchResult.y || 0);
  const b = pitchBendFrac(pitchResult.type, frac);
  const p = {
    x: sx + (pitchResult.x - sx) * b,
    y: sy + ((pitchResult.y || 0) - sy) * b,
  };
  if (pitchResult.type === 'eephus') p.hump = EEPHUS_HUMP_UNITS * 4 * frac * (1 - frac);
  return p;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function dots(n, max, cls) {
  let out = '';
  for (let i = 0; i < max; i++) out += `<span class="bb-dot bb-dot-${cls}${i < n ? ' is-on' : ''}"></span>`;
  return out;
}

/** R6 (orchestrator's ship review): the HUD's own mini-diamond reads from behind the plate like
 *  the chase-time widget: index 0 (first base) draws on the RIGHT, index 2 (third) on the LEFT.
 *  Playtest 1 (Matt, 2026-09-23: unclear): bigger bases, and an occupied one is SOLID `#ffce3a`
 *  with a dark outline while an empty one is an outline only - filled vs hollow, never hue alone.
 *  Same 38px box as before (fixed geometry). */
function basesSvg(bases) {
  const on = (i) => bases[i] != null;
  const base = (cx, cy, i) => `<rect x="${cx - 5.5}" y="${cy - 5.5}" width="11" height="11" transform="rotate(45 ${cx} ${cy})" class="${on(i) ? 'is-on' : ''}"></rect>`;
  return `<svg viewBox="0 0 40 40" class="bb-bases-svg">
    ${base(20, 9, 1)}
    ${base(31, 21, 0)}
    ${base(9, 21, 2)}
  </svg>`;
}

// ---------------------------------------------------------------------------------------------
// R3 (docs/BASEBALL-3D-BUILD.md section 9): THE DIAMOND WIDGET. Four cells, percent positions
// within the widget's own 84x84 box; `-1`/`3` (home, both ends) share one entry, same as
// `field.js`'s `runnerPath()` shares its own `home` at both ends of the array this indexes into.
// R6: first base is on the RIGHT and third on the LEFT, seen from behind home plate (the
// reference game's own view) - this array is a SEPARATE hardcoded copy of the CSS positions
// (`.bb-diamond-cell[data-cell]` in baseball.css), not derived from them, so R3's original mirror
// had to be undone in both places, together (Matt's v865 recording, item 4). It no longer claims
// to agree with `basesSvg` above, though both now draw first base on the right.
const DIAMOND_PCT = [
  { x: 50, y: 85 }, { x: 85, y: 50 }, { x: 50, y: 15 }, { x: 15, y: 50 }, { x: 50, y: 85 },
];
/** A point along the widget's own diamond edges between base index `from` and `to` (the same -1..3
 *  domain `runnerPath()` uses), `frac` of the way there by DISTANCE (not by corner count), so a
 *  two-base move (a runner on first taking a double to third) moves the dot at a constant rate
 *  through second rather than snapping through it. */
function lerpDiamondPct(from, to, frac) {
  const wp = DIAMOND_PCT.slice(from + 1, to + 2);
  if (wp.length < 2) return wp[0] || DIAMOND_PCT[0];
  const lens = []; let total = 0;
  for (let i = 1; i < wp.length; i++) { const d = Math.hypot(wp[i].x - wp[i - 1].x, wp[i].y - wp[i - 1].y); lens.push(d); total += d; }
  let target = Math.max(0, Math.min(1, frac)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      const tt = lens[i] > 0 ? target / lens[i] : 1;
      const a = wp[i], b = wp[i + 1];
      return { x: a.x + (b.x - a.x) * tt, y: a.y + (b.y - a.y) * tt };
    }
    target -= lens[i];
  }
  return wp[wp.length - 1];
}
const DIAMOND_DOT_COUNT = 4; // batter + up to three existing runners, the most one play ever moves
function diamondWidgetHTML() {
  // The rotated diamond LOOK is its own inner `.bb-diamond-cell-shape` - the cell itself (and so
  // its label/number children) stays UNROTATED, because a `position:absolute` child of a rotated
  // ancestor is carried along that same rotation when painted (it does not just inherit the
  // ancestor's coordinate SYSTEM, the whole painted box swings through the rotation), which is
  // what put "3B" a few px past the viewport's own right edge - found by measuring its real
  // getBoundingClientRect, not by eye.
  // Batch 5: `data-base` is the engine's base index (0 first .. 3 home) a tap on it orders.
  const cell = (key, label, k) => `<div class="bb-diamond-cell" data-cell="${key}" data-base="${k}"><div class="bb-diamond-cell-shape"></div><span>${label}</span><b data-role="num"></b></div>`;
  let dots = '';
  for (let i = 0; i < DIAMOND_DOT_COUNT; i++) dots += `<div class="bb-diamond-dot" data-dot="${i}"></div>`;
  return `<div class="bb-diamond" data-role="diamond" aria-hidden="true">
    ${cell('home', t('widget_home'), 3)}
    ${cell('1b', t('widget_1b'), 0)}
    ${cell('2b', t('widget_2b'), 1)}
    ${cell('3b', t('widget_3b'), 2)}
    <div class="bb-diamond-hint">${t('widget_run_hint')}</div>
    ${dots}
  </div>`;
}

/** SPEC.md section 13's exact outcome vocabulary (Single/Double/Triple/Home run/Out/Walk/
 *  Strikeout) - a hit's WORD comes from `bases` (the authoritative count `game.js`'s own
 *  `resolveContact` already resolves), never re-derived from the finer-grained `kind` string
 *  (`ground-gap`/`blooper`/`line-through`/... - those exist for measurement, not for display). */
/** Batch 6: the fielding panel, laid over the control band (its own fixed box) only while the
 *  player fields a ball: five throw buttons in a row and the CATCH button with its timing track. */
function fieldPanelHTML() {
  const b = (to) => `<button type="button" class="bb-fld-btn" data-to="${to}" disabled></button>`;
  return `<div class="bb-fieldpanel" data-role="fieldpanel" aria-hidden="true">
    <div class="bb-fld-row">${b('cut')}${b(0)}${b(1)}${b(2)}${b(3)}</div>
    <button type="button" class="bb-fld-catch" data-role="fldcatch" disabled>
      <span class="bb-fld-label" data-role="fldlabel"></span>
      <span class="bb-fld-track"><span class="bb-fld-target" data-role="fldtarget"></span><span class="bb-fld-ball" data-role="fldball"></span></span>
    </button>
  </div>`;
}

function outcomeWord(kind, bases) {
  // RA (docs/BASEBALL-3D-BUILD.md section 9): the three bunt outcomes get their own words. They
  // have to be named BEFORE the generic tests below, both because 'bunt-out' ends in "out" and
  // would otherwise read as a plain Out, and because 'bunt-single' carries bases 1 and would read
  // as a plain Single - true in both cases, and in both cases losing the only thing that made the
  // play worth a button.
  if (kind === 'bunt-out') return 'bunt_out';
  if (kind === 'bunt-single') return 'bunt_single';
  // Batch 2 (2026-09-23): a popped-up bunt, named apart from `res_out` for the same reason as the
  // other two - "Out" is true and loses the only thing that made the play worth a button.
  if (kind === 'bunt-popup') return 'bunt_popup';
  if (kind === 'sacrifice') return 'sacrifice';
  if (kind === 'homer') return 'homer';
  // Playtest 1 batch 4b: the live play's own results. Named before the "out" test below, since
  // 'thrown-out' ends in it; 'inside-park-homer' carries bases 4, which the fallback cannot read,
  // and the two a batter reaches on without a hit carry bases 0.
  if (kind === 'fielders-choice') return 'fielders_choice';
  if (kind === 'wild-throw') return 'wild_throw';
  if (kind === 'thrown-out') return 'thrown_out';
  if (kind === 'inside-park-homer') return 'inside_park_homer';
  if (kind === 'wall-single') return 'wall_single';
  if (kind === 'walk') return 'walk';
  if (kind === 'strikeout') return 'strikeout';
  if (/out$/.test(kind)) return 'out';
  if (bases === 3) return 'triple';
  if (bases === 2) return 'double';
  return 'single';
}

function basesLabel(bases) {
  if (bases === 1) return '1B';
  if (bases === 2) return '2B';
  if (bases === 3) return '3B';
  return '';
}
