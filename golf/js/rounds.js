// golf/js/rounds.js - the course list and what a ROUND is. Pure and DOM-free.
//
// A round is a course plus a slice of its holes. It is a separate concept from the course because
// the stored best is per ROUND, not per course: a 3-hole best and an 18-hole best on the same
// course are not the same measurement and must never be merged or compared (THE LAW rule 4).

import PINE_VALLEY from '../courses/pinevalley.js';
// RED MESA, OASIS SANDS AND CORAL KEYS ARE ARCHIVED (2026-12-03, Matt: "if a course never went live for
// everybody, or if it did and it's never been played, remove it and archive it so phones don't download
// it ... moving forward i'm only going to recreate real courses we play"). Only Matt had played two of
// them (Red Mesa 4 rounds, Coral Keys 1; Oasis Sands none; no challenge on any): their files are in
// archive/golf-courses/ (the hole editor and the engine tests still read them), and every stored
// round, best and name stays where it is and stays on My Stats (js/game-stats-ui.js GOLF_COURSES).
import { BAY_CLUB_CARD } from '../courses/bayclub-card.js';
import { FRESH_POND_CARD } from '../courses/freshpond-card.js';
import { WORCESTER_CARD } from '../courses/worcester-card.js';
import { HERITAGE_CARD } from '../courses/heritage-card.js';

/** A COURSE LOADED ONLY WHEN PICKED (2026-12-03, Matt: "yes make it load only when picked"). Bay Club
 *  is a real course on one big map (about 630 KB in three files), admin only, and every golf player's phone downloaded
 *  it. Until it is loaded its holes are the scorecard's (`n`, `par`, `cardYards`, `view`: all the
 *  setup screen, the rounds and the score lists read); `ensureCourse` swaps the real holes in, on
 *  the SAME object, so everything holding the course sees them. Anything that plays a hole or
 *  draws one awaits `ensureCourse` first (ui.js `_enterHole`, `_resumeSaved`, `_paintHoleStrip`,
 *  `_mpSend`). The file is LAZY in sw.js: fetched the first time it is asked for, never warmed. */
function lazyCourse(card, load) {
  return {
    ...card,
    holes: card.holes.map((h) => ({ ...h, card: true })),
    get par() { return this.holes.reduce((a, h) => a + h.par, 0); },
    load,
    loaded: false,
  };
}
export function courseReady(c) { return !c || !c.load || c.loaded; }
export function ensureCourse(c) {
  if (courseReady(c)) return Promise.resolve(c);
  if (!c._loading) {
    c._loading = c.load().then((m) => {
      // The scorecard names the course files it belongs with (`v`): a phone handed an older copy
      // (an update still arriving) is refused rather than played on a mismatched list of holes.
      if (c.v && m.V !== c.v) throw new Error(`[golf] ${c.id}: course ${m.V} does not match its scorecard ${c.v}`);
      const full = m.default || m;
      c.holes = full.holes;
      c.loaded = true;
      return c;
    }).catch((e) => { c._loading = null; throw e; });   // offline: the next pick tries again
  }
  return c._loading;
}
const BAY_CLUB = lazyCourse(BAY_CLUB_CARD, () => import('../courses/bayclub.js'));
// Fresh Pond, Cambridge MA (2026-12-03, Matt: "Build Fresh Pond Golf Course ... the same way Bay Club was
// built"): the second real course, 9 holes, loaded only when picked like Bay Club.
const FRESH_POND = lazyCourse(FRESH_POND_CARD, () => import('../courses/freshpond.js'));

// Worcester CC, Worcester MA (2026-12-09, Matt: "I'd like to build Worcester CC in Golf. The same way we built
// fresh pond and the bay club"): the third real course, 18 holes, loaded only when picked. ADMIN ONLY
// (progress.js COURSE_ADMIN_ONLY_BY_DEFAULT) until Matt says "release it".
const WORCESTER = lazyCourse(WORCESTER_CARD, () => import('../courses/worcester.js'));

// Heritage CC, Charlton MA (2026-12-22, Matt: "Make another golf course. Heritage cc in Charlton MA"): the fourth
// real course, 18 holes, loaded only when picked. ADMIN ONLY (progress.js COURSE_ADMIN_ONLY_BY_DEFAULT) until
// Matt says "release it".
const HERITAGE = lazyCourse(HERITAGE_CARD, () => import('../courses/heritage.js'));

export const COURSES = [PINE_VALLEY, BAY_CLUB, FRESH_POND, WORCESTER, HERITAGE];
// A Course Creator preview (golf/index.html, `?editor=custom`) is a course that exists nowhere
// else: index.html pushes its override onto this list for that page load only, AFTER the static
// import graph (this file included) has evaluated - so nothing here can see it at module time.

// HANDOFF-GOLF-HOLE-EDITOR.md phase 2: the hole editor's Play button opens the game with
// `?editor=1`, which builds a course object from the editor's own localStorage document and sets
// this override BEFORE init() runs (golf/index.html) - so a practice round can play an edited hole
// without the edit ever touching golf/courses/redmesa.js. Guarded by id so the override only ever
// substitutes for the course it was actually built from.
export function courseById(id) {
  if (globalThis.__gfCourseOverride && globalThis.__gfCourseOverride.id === id) return globalThis.__gfCourseOverride;
  return COURSES.find((c) => c.id === id) || COURSES[0];
}

/** HOW A COURSE IS PLAYED. Matt, 2026-09-05: *"I want 3 modes: 3 hole, 9 hole, and 18 hole.
 *  That's the first selection. Then the second selection should be the course. If I chose 3 holes,
 *  each course should be broken into 6 options of 3 holes. if 9 holes is chosen, 2 options, and 18
 *  holes, just 1."*
 *
 *  THE FROZEN KEYS SURVIVE THIS UNTOUCHED, and that is not luck - it is why the suffixes below
 *  look the way they do. `roundKey` is `<course.id><suffix>`, so the four keys that already exist
 *  in players' stores (`pinevalley3`, `pinevalley9`, `pinevalley9b`, `pinevalley18`, and the same
 *  four for `redmesa`) are exactly the four rounds that already existed:
 *
 *    holes 1-3   suffix '3'    - was "Quick 3", is now three-hole SET 1. Same three holes, same
 *                                par, so the stored best still means precisely what it meant.
 *    holes 1-9   suffix '9'    - the front nine, unchanged.
 *    holes 10-18 suffix '9b'   - the back nine, unchanged.
 *    all 18      suffix '18'   - unchanged.
 *
 *  The five NEW three-hole sets take new suffixes ('3b'..'3f'). Nothing is renamed, nothing is
 *  repurposed and nothing is compared across lengths (THE LAW rules 4 and 5).
 *
 *  `mode` is what the player picks FIRST, and `set` numbers the options inside it. */
export const ROUNDS = [
  { id: 'quick3', mode: 3, set: 1, suffix: '3', labelKey: 'round_quick3', from: 0, to: 3 },
  { id: 'set3b', mode: 3, set: 2, suffix: '3b', labelKey: 'round_set3b', from: 3, to: 6 },
  { id: 'set3c', mode: 3, set: 3, suffix: '3c', labelKey: 'round_set3c', from: 6, to: 9 },
  { id: 'set3d', mode: 3, set: 4, suffix: '3d', labelKey: 'round_set3d', from: 9, to: 12 },
  { id: 'set3e', mode: 3, set: 5, suffix: '3e', labelKey: 'round_set3e', from: 12, to: 15 },
  { id: 'set3f', mode: 3, set: 6, suffix: '3f', labelKey: 'round_set3f', from: 15, to: 18 },
  { id: 'front9', mode: 9, set: 1, suffix: '9', labelKey: 'round_front9', from: 0, to: 9 },
  { id: 'back9', mode: 9, set: 2, suffix: '9b', labelKey: 'round_back9', from: 9, to: 18 },
  { id: 'full18', mode: 18, set: 1, suffix: '18', labelKey: 'round_full18', from: 0, to: 18 },
];

/** The three lengths, in the order the setup screen offers them. */
export const MODES = [3, 9, 18];

/** Every round of one length, in order. */
export function roundsOfMode(mode) { return ROUNDS.filter((r) => r.mode === mode); }

/** The rounds a course can actually play at one length.
 *
 *  A round names a FIXED hole range, so a course with fewer holes than the range simply does not
 *  offer it. Oasis Sands has nine holes and therefore has no back nine and no eighteen: `roundHoles`
 *  would clamp `back9` to an EMPTY round, and `full18` to the same nine holes as `front9` while
 *  storing the result under an `18` key that claims to be a full round. Both are wrong, and neither
 *  is visible until someone taps it.
 *
 *  For an eighteen-hole course this returns exactly what `roundsOfMode` does, so Pine Valley and
 *  Red Mesa are unchanged. */
export function roundsFor(course) {
  return ROUNDS.filter((r) => course.holes.length >= r.to);
}

/** ...and the same set narrowed to one length. */
export function roundsForCourse(course, mode) {
  return roundsFor(course).filter((r) => r.mode === mode);
}

/** The lengths a course can be played at, in the order the setup screen offers them. */
export function modesForCourse(course) {
  return MODES.filter((m) => roundsForCourse(course, m).length > 0);
}

/** The hole NUMBERS a round covers, as a display string ("1-3", "10-18"). */
export function roundRange(round) {
  const r = typeof round === 'string' ? roundById(round) : round;
  return `${r.from + 1}-${r.to}`;
}

export function roundById(id) { return ROUNDS.find((r) => r.id === id) || ROUNDS[0]; }

/** The frozen bestRoundByCourse key for one course played one way. */
export function roundKey(course, roundId) { return `${course.id}${roundById(roundId).suffix}`; }

/** The hole INDICES this round plays, in order. A course with fewer holes than a round asks for
 *  simply plays what it has, so a nine-hole course could ship later without changing this. */
export function roundHoles(course, roundId) {
  const r = roundById(roundId);
  const out = [];
  for (let i = r.from; i < Math.min(r.to, course.holes.length); i++) out.push(i);
  return out;
}

export function roundPar(course, roundId) {
  return roundHoles(course, roundId).reduce((a, i) => a + course.holes[i].par, 0);
}

export function roundYards(course, roundId) {
  return roundHoles(course, roundId).reduce((a, i) => a + course.holes[i].cardYards, 0);
}

/** Modified Stableford points for one hole, as `js/game-stats.js` has always stored them: a pure
 *  function of (score, par), so the lifetime `gf.points` counter stays truthful with nothing
 *  fabricated (golf/CLAUDE.md, "Stored shape"). */
/** A HOLE'S MAXIMUM SCORE: double par plus one. Par 3 -> 7, par 4 -> 9, par 5 -> 11.
 *
 *  Matt, 2026-09-09: *"Double Par plus 1 should be each hole's max."* This is real golf - it is
 *  equitable stroke control, the rule that stops one disaster hole swallowing a card - so it does
 *  not read as an arbitrary game limit the way a flat "10 shots and you are out" would.
 *
 *  THE HOLE ENDS AT THE CAP; the player picks up. That is the half that makes it a feature rather
 *  than a clamp: a game that keeps asking for shots it has already decided not to count is asking
 *  the player to do work for nothing. It also bounds the whole "ball stuck in the trees" class of
 *  bug by construction - every hole now ends.
 *
 *  NEW SCORES ONLY. Nothing already stored is rewritten (THE LAW rule 5); a record of 14 made
 *  before this shipped stays 14 and stays visible. */
export function maxStrokes(par) { return 2 * par + 1; }

/** Stableford. A capped score arrives here already capped, so it lands in the same
 *  "double bogey or worse" bucket every blow-up has always landed in - the cap changes the NUMBER
 *  the hole cost, never the way this function values it. */
export function stablefordPoints(strokes, par) {
  const d = strokes - par;
  if (d <= -3) return 8;       // albatross
  if (d === -2) return 5;      // eagle
  if (d === -1) return 2;      // birdie
  if (d === 0) return 0;       // par
  if (d === 1) return -1;      // bogey
  return -3;                   // double or worse
}


/** THE PER-HOLE RECORD's key. Matt, 2026-09-05: *"we'll have individual hole records"*.
 *
 *  A course id and a hole number, and NOT a `roundKey` - a hole's best is the same number whether
 *  it was made during a 3-hole set, a nine or an eighteen, so folding the round into the key would
 *  split one record into nine and make a player's best score on a hole depend on how they happened
 *  to be playing that day. The separator is a colon, which no course id contains, so the key can
 *  never collide with a `bestRoundByCourse` key even though both live under `gf`. */
export function holeKey(course, holeNumber) { return `${course.id}:${holeNumber}`; }
