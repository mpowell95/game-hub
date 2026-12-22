// js/admin-config.js - the REMOTE ADMIN CONFIG: the small set of app-wide switches Matt can flip
// from inside the app instead of from a commit.
//
// WHY THIS EXISTS (2026-08-24, Matt: "I need an admin control page in the hub. I need to be able to
// make games admin only for testing and make them live. I need to be able to release specific
// skeeball machines too."). Both switches already existed - as SOURCE EDITS. Making a game
// admin-only meant adding `devOnly: true` to its js/hub.js entry, a GAME_META edit, a test-list
// edit, a CACHE bump and a deploy; Skeeball alone went through that cycle three times in three
// days (released 08-22, pulled back 08-23, re-released 08-24). Releasing a Skeeball machine early
// was not possible at all: a machine is opened by earning it, and the only bypass was the dev
// profile. This module moves both decisions to a value every device reads at load.
//
// THE SHAPE, at `adminConfig/v1` in the shared 'stats' Firebase app:
//
//   { games:    { golf:     { live: true, at: <ms>, by: '<deviceId>' } },
//     skeeball: { boards: { popongo: { open: false, testing: false, at: <ms>, by: '<deviceId>' } } },
//     golf:     { courses: { <courseId>: { open: false, testing: true, at: <ms>, by: '<deviceId>' } } } }
//
// A Skeeball machine has THREE states, not two (Matt, 2026-08-24, on the first version of this
// page: "this doesn't allow me to select which skeeball machines are live and can be unlocked and
// played vs what is not able to be played yet"). The two fields encode them together:
//
//   open: true                 OPEN      playable by everyone right now, no unlock needed
//   open: false, testing:false UNLOCKABLE live, earned the normal way (its goals or score)
//   testing: true              TESTING   not playable yet; only a dev profile can open it
//
// `testing` overrides boards.js's `adminOnly` flag, the same way `live` overrides a game's
// `devOnly` - and it is the field the first version was missing, which is why "Earn it" could not
// actually make an adminOnly machine earnable.
//
// A GOLF COURSE is the exact same three-field shape and the exact same three states, added under
// `golf.courses` rather than a new mechanism. The one difference: a course has no code-side
// "adminOnly" default the way a machine has `boards.js`'s `adminOnly` - every course defaults to
// TESTING when its key is absent, full stop, so `resolveCourseTesting` takes no `codeDefault`
// argument at all. `unlockable` for a course means "earned the normal way" too, but golf's own
// earn rule lives in golf/js/ui.js, not here - same division of labor as Skeeball's
// `isUnlocked()` living in skeeball/js/ui.js.
//
// NOTE (2026-09-03): these course resolvers have no caller while golf is rebuilt - the game's own
// UI was replaced by a placeholder and js/admin-ui.js has never had a per-course section at all.
// They are kept, not deleted: the rebuilt game re-adopts them, and their tests still pin the
// shape. Releasing a course to the family will need that admin section written.
//
// A THIRD branch, `corrections`, holds the admin's "those scores were thrown on a broken board and
// do not count" overlays, per player-device per machine:
//
//   corrections: { skeeball: { '<statsId>': { classic: { plays, points, best, bestThrow, upto,
//                                                        at, by, why } } } }
//
// It lives HERE, in the node phones never write, for the reason js/stats-corrections.js opens with:
// every device mirrors its whole local store over players/<id> on each hub load, so a correction
// made inside a player's own record is overwritten within minutes. This one cannot be. What it
// MEANS, and what it deliberately cannot do, is documented in js/stats-corrections.js.
//
// An ABSENT entry means "whatever the code says", which is the important half: this layer is an
// OVERRIDE of the source defaults, never a replacement for them. Clearing an override (the Default
// button on the admin page) writes null and the code default takes back over, so a config node that
// is wiped, unreachable or never written leaves the app behaving exactly as it does today.
//
// THE LAW (root CLAUDE.md): nothing here is player history. It touches no stats path, no profile,
// no players/ record, and the ONE local key it owns (`gamehub.adminConfig.v1`) is a CACHE of a
// remote value - rule 2's preference carve-out, the same class as theme or language. Two rules
// still bind and shaped the code:
//   - Rule 2, on the Skeeball half: releasing a machine is a READ-TIME `or` over the earned unlock
//     (`isUnlocked(...) || isBoardReleased(...)`). It never writes `sk.unlocked`, so nothing is
//     granted that was not earned, and - the part that matters - LOCKING A MACHINE BACK CANNOT TAKE
//     AN EARNED ONE AWAY. Someone who completed the objectives keeps the machine forever.
//   - Rule 6, on every write: each write is verified by a fresh re-read and reports failure loudly.
//     A switch that silently did not flip is exactly the "I flipped it and nothing happened" bug
//     this file would otherwise create.
//
// OFFLINE / FIRST PAINT: readers are SYNCHRONOUS reads of the localStorage cache, so the launcher
// never waits on the network to decide what to draw and a plane-mode device keeps the last known
// config. js/hub.js kicks refreshAdminConfig() once per load; when the fetched value differs from
// the cache it fires `gamehub:adminconfig` and the launcher re-renders in place.

// statsId is imported LAZILY, at its one call site, on purpose (2026-09-01).
//
// js/hub.js imports this module statically to decide which game tiles exist, so a static edge from
// here to game-stats.js put that file (91 KB) plus arcade-scores.js, firebase-boot.js and
// install-state.js on the hub's critical path - on every launch, for a value used exactly once, in
// the audit trail of an ADMIN WRITE that only Matt ever performs. Cutting js/hub.js's own
// stats-net.js import without cutting this one does nothing at all: the graph arrives anyway.
//
// GUARD: import it, do not re-implement it. statsId() is resolveStore().syncId - the identity core
// that test-stats-identity.mjs guards and that decides WHOSE stats a device is writing. A local
// copy of that logic is how two devices start disagreeing about who a player is.

/** The local cache of the remote config. A CACHE, not a source of truth: safe to lose. */
export const CACHE_KEY = 'gamehub.adminConfig.v1';
/** The remote node. Versioned so a future shape change never has to reinterpret this one. */
export const CONFIG_PATH = 'adminConfig/v1';
export const PUBLIC_PATH = 'adminPublic/v1';   // the server's copy for phones (functions/admin-public.js, 2026-11-25)
/** Fired on `window` when a refresh brought back something different from the cache. */
export const EVENT = 'gamehub:adminconfig';

// --- pure resolution (unit-tested headless by test-admin-config.mjs) ---------------------------

/** Coerce anything into the config shape, so every reader below can assume it. Never throws. */
export function normalizeConfig(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const games = (src.games && typeof src.games === 'object') ? src.games : {};
  const sk = (src.skeeball && typeof src.skeeball === 'object') ? src.skeeball : {};
  const boards = (sk.boards && typeof sk.boards === 'object') ? sk.boards : {};
  const corr = (src.corrections && typeof src.corrections === 'object') ? src.corrections : {};
  const skCorr = (corr.skeeball && typeof corr.skeeball === 'object') ? corr.skeeball : {};
  const hbCorr = (corr.holdem && typeof corr.holdem === 'object') ? corr.holdem : {};
  const adjCorr = (corr.adjust && typeof corr.adjust === 'object') ? corr.adjust : {};   // Matt's console edits (js/stats-corrections.js adjustGame)
  const pvCorr = (corr.playVoids && typeof corr.playVoids === 'object') ? corr.playVoids : {};   // voided plays, built by the server (js/play-voids.js)
  const golf = (src.golf && typeof src.golf === 'object') ? src.golf : {};
  const courses = (golf.courses && typeof golf.courses === 'object') ? golf.courses : {};
  const resets = (src.deviceResets && typeof src.deviceResets === 'object') ? src.deviceResets : {};
  const online = (src.online && typeof src.online === 'object') ? src.online : {};
  const bee = (src.bee && typeof src.bee === 'object') ? src.bee : {};
  const beeUndo = (bee.undo && typeof bee.undo === 'object') ? bee.undo : {};
  const integ = (src.integrity && typeof src.integrity === 'object') ? src.integrity : {};
  const integUndo = (integ.undo && typeof integ.undo === 'object') ? integ.undo : {};
  const integVoid = (integ.void && typeof integ.void === 'object') ? integ.void : {};
  const integPlays = (integ.plays && typeof integ.plays === 'object') ? integ.plays : {};   // Matt's void / undo of one play (js/play-voids.js)
  const reviewed = (src.reviewed && typeof src.reviewed === 'object') ? src.reviewed : {};
  const si = (src.signin && typeof src.signin === 'object') ? src.signin : {};
  const signin = { ask: (si.ask && typeof si.ask === 'object') ? si.ask : {}, everyone: si.everyone === true };
  const watch = (src.watch && typeof src.watch === 'object') ? src.watch : {};   // Watch closely (2026-11-25)
  return { games, skeeball: { boards }, corrections: { skeeball: skCorr, holdem: hbCorr, adjust: adjCorr, playVoids: pvCorr }, golf: { courses }, deviceResets: resets, online, bee: { undo: beeUndo }, integrity: { undo: integUndo, void: integVoid, plays: integPlays }, reviewed, signin, watch };
}

// --- ONLINE PLAY NEEDS AN ACCOUNT MATT HAS LET IN (2026-10-08) ----------------------------------
//
// Matt: "Get rid of the play yourself cheat." Nothing checked that the two players in an online game
// are different people, so a second phone or a private browser window with a made-up name was a
// free opponent: lose to yourself on purpose and every win counted on the leaderboard. Nothing
// client-side can tell two people from one person with two windows, but every made-up player is a
// NEW player code, and that is something this app can gate.
//
// So: a player code may play online (create or join a room, send or be sent a challenge) only when
// it is on this list. Everyone who already had a code when this shipped is on it by default (the
// set below, read from players/ that morning), so nobody who was already playing notices anything.
// A code minted after that day needs Matt to turn it on from the admin page (Online play), one tap.
// `online/<CODE>` in the config is the override: true lets a code in, false shuts a listed code out.
//
// What it does NOT do, said plainly: somebody Matt has let in can still play a FRIEND who loses on
// purpose. That is two real people colluding, not one person playing themselves, and it shows on
// the board as a person with a long losing record against one opponent.
export const ONLINE_BEFORE = new Set([
  'QZCC4', '3VN33', 'K99MB', '3G2EC', 'MQMVP', 'C5PXN', 'X279T', 'AXAT9', 'DREG5', '7FM6N', 'FBMY4',
  'TGW5J', 'KWJDB', '4NFG7', 'S4SK5', 'S2BEP', 'JM8ZU', 'Y3D55', 'XV382', 'SDSDV', 'X5SDH', '8FKDC',
  '9F7FB', 'JTJEF', 'ZZZZ2', 'SYAQR', '2Z7NB', 'Z64CX', 'SC6XQ', 'Z6GF9', '3TYF5', '6VCRJ', '89N3N',
  'Q7FEF', '32Y8X', 'MCWKP', 'PRFJD', '4XR5R', 'EK977', '6PZYT', 'WN9VB', 'XXQ5R', '28RDR', '54RRG',
  'MQ4Q9',
]);

const codeOf = (code) => (typeof code === 'string' ? code.trim().toUpperCase() : '');

/** Matt's own choice for this code, or null when he has made none (the default list decides). */
export function onlineOverride(cfg, code) {
  const v = normalizeConfig(cfg).online[codeOf(code)];
  return typeof v === 'boolean' ? v : null;
}

// 2026-12-22, Matt: "Show me new accounts. But don't require me to approve": a new code may play online at once. Only
// `online/<CODE>: false` (the Plays online switch on a person's page) shuts one out. ONLINE_BEFORE no longer lets
// anyone in; the server uses it to tell a new account from an old one.
/** May this player code play online? Yes, unless Matt shut it out. */
export function resolveOnlineAllowed(cfg, code) {
  const c = codeOf(code);
  if (!c) return false;
  return onlineOverride(cfg, c) !== false;
}

// --- ALLOW / DENY SIGN IN: who is asked (2026-11-15, js/signin-rules.js) -------------------------------
//
// A phone joining an EXISTING code waits for that code's other phone to tap Allow, but ONLY for codes in this
// ask set (NOT cleared for players: Matt's "ship it" is the release). Every other code links as it always has.
// The set: SIGNIN_ASK_DEFAULT (test1's code), plus `signin/ask/<CODE>: true` (Admin > People > a person >
// Ask to sign in), plus `signin/everyone: true`, the release switch (absent = off). `signin/ask/<CODE>: false`
// takes a code out (even a default one). Synchronous cache read, offline-safe like every resolver here.
export const SIGNIN_ASK_DEFAULT = new Set(['DREG5']);

/** Matt's choice for this code (true/false), or null when he made none. */
export function signinAskOverride(cfg, code) {
  const v = normalizeConfig(cfg).signin.ask[codeOf(code)];
  return typeof v === 'boolean' ? v : null;
}
/** Does a new phone joining this code need an Allow? */
// RELEASED (2026-11-25, Matt: "do it. build everything"): every code asks for Allow on Link and on "That's me" for a
// name over a day old, in CODE, so a phone that cannot read the config still asks (docs/SECURITY-DEVICE-KEYS.md, "The
// release", step 2). `signin/ask/<CODE>: false` still takes one code out.
export const SIGNIN_EVERYONE = true;
export function resolveSigninAsk(cfg, code) {
  const c = codeOf(code);
  if (!c) return false;
  const n = normalizeConfig(cfg);
  const o = signinAskOverride(n, c);
  if (o !== null) return o;
  return SIGNIN_EVERYONE || n.signin.everyone || SIGNIN_ASK_DEFAULT.has(c);
}

/**
 * Is this game on the launcher for ordinary players?
 * @param {object} cfg   a normalized config
 * @param {string} id    the HUB registry id ('golf', 'skeeball', ...)
 * @param {boolean} codeDefault  what js/hub.js's registry says (`!g.devOnly`)
 * @returns {boolean}
 */
export function resolveGameLive(cfg, id, codeDefault) {
  const row = normalizeConfig(cfg).games[id];
  if (row && typeof row.live === 'boolean') return row.live;
  return !!codeDefault;
}

/**
 * PER-PLAYER ACCESS (2026-09-24, Matt: *"an admin control specific for this game where I can
 * select users who can see it and it remains hidden for everyone else"*). `games/<id>/allow` is a
 * map of PLAYER CODE -> true. It only ever ADDS a player to a hidden game's audience; it never
 * hides a live game from anyone. Keyed by code, not device, so it follows a person to every phone.
 * @returns {boolean}
 */
export function resolveGameAllowed(cfg, id, code) {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!c) return false;
  const row = normalizeConfig(cfg).games[id];
  const allow = row && row.allow && typeof row.allow === 'object' ? row.allow : null;
  return !!(allow && allow[c] === true);
}

/** Every player code allowed to see this game, A-Z. */
export function gameAllowList(cfg, id) {
  const row = normalizeConfig(cfg).games[id];
  const allow = row && row.allow && typeof row.allow === 'object' ? row.allow : {};
  return Object.keys(allow).filter((c) => allow[c] === true).sort();
}

/** The override on a game, or null when the code default is in force. */
export function gameOverride(cfg, id) {
  const row = normalizeConfig(cfg).games[id];
  return row && typeof row.live === 'boolean' ? row.live : null;
}

/**
 * Has this Skeeball machine been released to everyone by the admin? Callers OR this with the
 * player's own earned unlock - see the header: it never replaces the earned state, only adds to it.
 */
export function resolveBoardReleased(cfg, boardId) {
  const row = normalizeConfig(cfg).skeeball.boards[boardId];
  return !!(row && row.open === true);
}

/** The override on a machine's "open to everyone" field, or null when nothing has been set. */
export function boardOverride(cfg, boardId) {
  const row = normalizeConfig(cfg).skeeball.boards[boardId];
  return row && typeof row.open === 'boolean' ? row.open : null;
}

/**
 * Is this machine still in testing - not playable by anybody but a dev profile? The override sits
 * on top of boards.js's `adminOnly`, exactly as a game's `live` sits on top of `devOnly`.
 * @param {object} cfg
 * @param {string} boardId
 * @param {boolean} codeDefault  the machine's own `adminOnly` flag
 */
export function resolveBoardTesting(cfg, boardId, codeDefault) {
  const row = normalizeConfig(cfg).skeeball.boards[boardId];
  if (row && typeof row.testing === 'boolean') return row.testing;
  return !!codeDefault;
}

/** The override on a machine's testing field, or null when nothing has been set. */
export function boardTestingOverride(cfg, boardId) {
  const row = normalizeConfig(cfg).skeeball.boards[boardId];
  return row && typeof row.testing === 'boolean' ? row.testing : null;
}

/** Every score correction, as js/stats-corrections.js wants them: { skeeball: { <statsId>: {...} } }. */
export function resolveCorrections(cfg) { return normalizeConfig(cfg).corrections; }

/** One player-device's Skeeball corrections, or null. */
export function resolveBoardCorrections(cfg, statsIdOf) {
  const row = normalizeConfig(cfg).corrections.skeeball[statsIdOf];
  return row && typeof row === 'object' ? row : null;
}

/**
 * The one answer the admin page and the game both work from: 'open' | 'unlockable' | 'testing'.
 * Testing wins over open - a machine nobody may play yet cannot also be open to everyone, and
 * resolving it in one place stops the two fields from ever being read as a contradiction.
 */
export function resolveBoardMode(cfg, boardId, codeAdminOnly) {
  if (resolveBoardTesting(cfg, boardId, codeAdminOnly)) return 'testing';
  return resolveBoardReleased(cfg, boardId) ? 'open' : 'unlockable';
}

/**
 * Has this Golf course been released to everyone by the admin? §14 of GOLF-HANDOFF.md: read by
 * ui.js at setup, ORed with its own "the previous course has a bestRoundByCourse entry" earned-
 * unlock rule the same way Skeeball ORs this with isUnlocked() - never replaces it.
 */
export function resolveCourseReleased(cfg, courseId) {
  const row = normalizeConfig(cfg).golf.courses[courseId];
  return !!(row && row.open === true);
}

/** The override on a course's "open to everyone" field, or null when nothing has been set. */
export function courseOverride(cfg, courseId) {
  const row = normalizeConfig(cfg).golf.courses[courseId];
  return row && typeof row.open === 'boolean' ? row.open : null;
}

/**
 * Is this Golf course still in testing - not playable by anybody but a dev profile? Unlike a
 * Skeeball machine, a course has no code-side "adminOnly" default to sit on top of: every course
 * defaults to testing until Matt writes an override (§14: "Missing key -> testing").
 */
export function resolveCourseTesting(cfg, courseId) {
  const row = normalizeConfig(cfg).golf.courses[courseId];
  if (row && typeof row.testing === 'boolean') return row.testing;
  return true;
}

/** The override on a course's testing field, or null when nothing has been set. */
export function courseTestingOverride(cfg, courseId) {
  const row = normalizeConfig(cfg).golf.courses[courseId];
  return row && typeof row.testing === 'boolean' ? row.testing : null;
}

/**
 * COURSE TESTERS (2026-12-05, Matt: "How do I test multiplayer then? I can't add anyone as a fresh pond
 * tester. I want to challenge Joe"). `golf/courses/<id>/allow` = PLAYER CODE -> true, the games' allow
 * list for one admin-only course: that player sees it in golf and in a challenge to or from them.
 * It only ever ADDS a player; it never hides a course from anyone.
 */
export function resolveCourseAllowed(cfg, courseId, code) {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!c) return false;
  const row = normalizeConfig(cfg).golf.courses[courseId];
  const allow = row && row.allow && typeof row.allow === 'object' ? row.allow : null;
  return !!(allow && allow[c] === true);
}

/** Every player code allowed on this course, A-Z. */
export function courseAllowList(cfg, courseId) {
  const row = normalizeConfig(cfg).golf.courses[courseId];
  const allow = row && row.allow && typeof row.allow === 'object' ? row.allow : {};
  return Object.keys(allow).filter((c) => allow[c] === true).sort();
}

/** The one answer ui.js's setup screen works from: 'open' | 'unlockable' | 'testing'. Same
 *  testing-wins-over-open rule as resolveBoardMode, for the same reason. */
export function resolveCourseMode(cfg, courseId) {
  if (resolveCourseTesting(cfg, courseId)) return 'testing';
  return resolveCourseReleased(cfg, courseId) ? 'open' : 'unlockable';
}

// --- the local cache ---------------------------------------------------------------------------

let _mem = null;   // last value read/written this page load, so repeated reads cost nothing

// --- DEVICE RESET: clearing a device's history from the other side of the internet ------------
//
// 2026-09-12. A player told Matt he had botted Tic Tac Toe (4,725 games, one loss) and edited his
// coins in devtools, both on his Windows laptop. Matt: *"we should delete all activity that took
// place on his windows device."*
//
// Deleting `players/<id>` is one line and lasts about as long as it takes him to open the hub
// again. js/stats-net.js's syncMyStats() sends `stats: loadStats()` - the device's ENTIRE local
// store - and writes it over that node on every load, and the laptop still holds all 4,725 games
// in its own localStorage. So the server-side delete is only half; the device has to be told to
// drop its copy, and it can only be told through something it already reads.
//
// It already reads this config, once per hub load. So a reset is a TIMESTAMP per stats id here,
// and the device compares it against its own local acknowledgement (see stats-net.js's
// applyDeviceReset). Newer than the ack means "clear your store, then stamp the ack" - which
// makes it happen exactly ONCE per stamp, not on every load for ever, so the player can go on to
// build a fresh history that nothing keeps wiping.
//
// **This is the only thing in this repo that deletes a player's history, and it exists because
// Matt explicitly overruled THE LAW for it** (root CLAUDE.md; his words: *"It's my game, I
// control every aspect of it... The rules are for YOU"*). That authority is his and does not
// generalise: do not reach for this to solve a problem he has not personally asked you to solve
// this way, and do not quietly widen it. The restorable copy lives in `backups/rtdb-<date>.json`,
// taken before the delete.

/** When was this device told to clear itself? 0 when never. */
export function resolveDeviceReset(cfg, statsIdOf) {
  const v = normalizeConfig(cfg).deviceResets[statsIdOf];
  const at = (v && typeof v === 'object') ? v.at : v;
  return Number.isFinite(at) ? at : 0;
}

/** The cached config, normalized. Synchronous, never throws, `{}`-shaped when there is nothing. */
/** Spelling Bee: has Matt undone the void on this player's day? `bee/undo/<boardKey>/<CODE>` = true. */
export function resolveBeeUndone(cfg, boardKey, code) {
  const u = normalizeConfig(cfg).bee.undo[boardKey];
  return !!(u && typeof u === 'object' && u[code] === true);
}

/** Integrity checks (2026-10-28, js/integrity.js): has Matt undone the void on this record's game?
 *  `integrity/undo/<statsId>/<gameId>` = true. */
export function resolveIntegrityUndone(cfg, statsIdOf, gameId) {
  const u = normalizeConfig(cfg).integrity.undo[statsIdOf];
  return !!(u && typeof u === 'object' && u[gameId] === true);
}

/** Has Matt marked this flag checked on the admin page's Now tab (Keep, 2026-10-29)?
 *  `reviewed/<kind>/<a>/<b>` = true. kind: 'bee' (<boardKey>/<CODE>), 'iv' (<statsId>/<gameId>), 'ma' (an
 *  integrityAlerts <key>/<ruleKey>). A note for the admin page ONLY: no game, board or rule reads it. */
export function resolveReviewed(cfg, kind, a, b) {
  const k = normalizeConfig(cfg).reviewed[kind];
  const row = k && typeof k === 'object' ? k[a] : null;
  return !!(row && typeof row === 'object' && row[b] === true);
}

export function readCachedConfig() {
  if (_mem) return _mem;
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch { raw = null; }
  _mem = normalizeConfig(raw);
  return _mem;
}

function writeCachedConfig(cfg) {
  _mem = normalizeConfig(cfg);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(_mem)); } catch { /* private mode: memory only */ }
  return _mem;
}

// --- what the rest of the app calls -------------------------------------------------------------

/** Is this hub game live for ordinary players? `codeDefault` is `!g.devOnly`. */
export function isGameLive(id, codeDefault) { return resolveGameLive(readCachedConfig(), id, codeDefault); }

/** Has the admin picked this player (by code) to see this game? Synchronous cache read. */
export function isGameAllowed(id, code) { return resolveGameAllowed(readCachedConfig(), id, code); }

/** Has this Skeeball machine been released to everyone? OR it with the earned unlock, never replace. */
export function isBoardReleased(boardId) { return resolveBoardReleased(readCachedConfig(), boardId); }

/** When this device was last told to clear its local history; 0 when never. See the block above. */
export function deviceResetAt(statsIdOf) { return resolveDeviceReset(readCachedConfig(), statsIdOf); }

/** Is this machine still in testing (nobody but a dev profile may open it)? `codeDefault` is its
 *  own `adminOnly` flag from boards.js. */
export function isBoardTesting(boardId, codeDefault) {
  return resolveBoardTesting(readCachedConfig(), boardId, codeDefault);
}

/** 'open' | 'unlockable' | 'testing' for this machine, from the cache. */
export function boardMode(boardId, codeAdminOnly) {
  return resolveBoardMode(readCachedConfig(), boardId, codeAdminOnly);
}

/** Has this Golf course been released to everyone? OR it with the earned unlock, never replace. */
export function isCourseReleased(courseId) { return resolveCourseReleased(readCachedConfig(), courseId); }

/** Is this Golf course still in testing (nobody but a dev profile may open it)? */
export function isCourseTesting(courseId) { return resolveCourseTesting(readCachedConfig(), courseId); }

/** 'open' | 'unlockable' | 'testing' for this course, from the cache. */
export function courseMode(courseId) { return resolveCourseMode(readCachedConfig(), courseId); }

/** Every score correction, from the cache. Synchronous, so a screen can apply it while painting. */
export function corrections() { return resolveCorrections(readCachedConfig()); }

/** This player-device's Skeeball corrections, from the cache. */
export function myBoardCorrections(statsIdOf) { return resolveBoardCorrections(readCachedConfig(), statsIdOf); }

/** May this player code play online? Synchronous cache read; see ONLINE_BEFORE above. */
export function isBeeUndone(boardKey, code) { return resolveBeeUndone(readCachedConfig(), boardKey, code); }

export function isOnlineAllowed(code) { return resolveOnlineAllowed(readCachedConfig(), code); }
/** Does a new phone joining this code need an Allow (js/signin-rules.js)? Synchronous cache read. */
export function isSigninAsk(code) { return resolveSigninAsk(readCachedConfig(), code); }

/** Subscribe to config changes (a refresh that actually changed something). Returns an unsubscribe. */
export function onAdminConfig(cb) {
  const h = () => { try { cb(readCachedConfig()); } catch (err) { console.error('[admin-config] listener failed', err); } };
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}

// --- the network half ---------------------------------------------------------------------------

async function boot() {
  const { getStatsApp } = await import('./firebase-boot.js');
  return getStatsApp();
}

/**
 * Fetch the remote config and update the cache. Best effort: offline, unconfigured or failing, the
 * cached value simply stays in force (which is why every reader is a cache read). Fires EVENT only
 * when something actually changed, so a re-render is never triggered for nothing.
 * @returns {Promise<object|null>} the fresh config, or null when it could not be read
 */
export async function refreshAdminConfig() {
  try {
    const r = await boot();
    if (!r) return null;
    const { db, api } = r;
    // Phones read the server's public copy (2026-11-25: adminConfig/v1 is admins + reader only; it showed a player he
    // was watched and every voided play). Matt's devices read the whole thing. No public copy yet (the first minutes
    // after the deploy): the old path; refused: the cached config stays in force (below), never an empty one.
    let snap = null;
    if (!isAdminDevice()) {
      try { snap = await api.get(api.ref(db, PUBLIC_PATH)); } catch { snap = null; }
      if (snap && !snap.exists()) snap = null;
    }
    if (!snap) snap = await api.get(api.ref(db, CONFIG_PATH));
    const fresh = normalizeConfig(snap.exists() ? snap.val() : {});
    const before = JSON.stringify(readCachedConfig());
    writeCachedConfig(fresh);
    if (JSON.stringify(_mem) !== before) {
      try { window.dispatchEvent(new CustomEvent(EVENT, { detail: _mem })); } catch { /* no DOM: cache is still updated */ }
    }
    return _mem;
  } catch (err) {
    console.warn('[admin-config] could not read the remote config; the cached one stays in force', err);
    return null;
  }
}

// --- who is actually an admin -------------------------------------------------------------------
//
// Matt, 2026-09-01: "nobody else should see 'admin mode' as an option and especially should never
// see 'read all messages' or whatever."
//
// Every admin surface used to be gated on `isAdmin(profile.name)` - a hash of the PROFILE NAME.
// That name is printed on the leaderboard, so anyone in the family could read it off their own
// screen, type it into their profile, and be handed the Admin button and the read-all button. The
// database has refused them the actual threads since the rules landed, but the OPTION was there,
// and `adminConfig` is still `auth != null` for writes - so a renamed profile could flip games
// live or into testing for everybody.
//
// So the UI now asks the SAME QUESTION THE DATABASE ASKS: is this device's anonymous auth uid in
// `admins/`? That node is `".write": false` in database.rules.json - unreachable from any client,
// only editable in the Firebase console - so this cannot be faked by renaming, by editing
// localStorage, or by anything short of console access.
//
// `admins` is `".read": "auth != null"`, so a device is allowed to ask about itself. Reading
// another uid's row tells you nothing you can act on.
const ADMIN_DEVICE_KEY = 'gamehub.adminDevice.v1';
let _adminDevice = null;

/** Cached answer, SYNCHRONOUS, so a render never waits on the network (same shape as the config
 *  cache above). Unknown until the first successful read, and `false` is the safe default: a
 *  device that has never been able to ask simply does not show the controls. */
export function isAdminDevice() {
  if (_adminDevice !== null) return _adminDevice;
  try { _adminDevice = localStorage.getItem(ADMIN_DEVICE_KEY) === '1'; }
  catch { _adminDevice = false; }
  return _adminDevice;
}

/**
 * Ask the database whether THIS device is on the allowlist, and cache it. Called once per hub load
 * and by the profile page.
 *
 * A FAILED READ NEVER REVOKES a cached yes: offline, or with Firebase unreachable, Matt keeps the
 * controls he had on his own phone. A successful read that says no DOES clear it, so removing a
 * uid in the console really does take the buttons away on that device's next load.
 * @returns {Promise<boolean|null>} the fresh answer, or null when it could not be read
 */
export async function refreshAdminDevice() {
  try {
    const r = await boot();
    if (!r || !r.uid) return null;
    const { db, api } = r;
    const snap = await api.get(api.ref(db, 'admins/' + r.uid));
    const yes = snap.exists() && snap.val() === true;
    _adminDevice = yes;
    try { localStorage.setItem(ADMIN_DEVICE_KEY, yes ? '1' : '0'); } catch { /* memory only */ }
    return yes;
  } catch (err) {
    console.warn('[admin-config] could not read the admins allowlist; the cached answer stays', err);
    return null;
  }
}

/** This device's anonymous auth uid - the value that goes in `admins/`. Shown on the profile page
 *  so there is a way to BOOTSTRAP: a device that is not on the list yet has no admin UI at all, so
 *  without this there would be nowhere to read the id it needs to be granted. Harmless to show to
 *  anyone: it is an identifier, not a credential, and `admins` cannot be written from a client. */
export async function myAuthUid() {
  try { const r = await boot(); return (r && r.uid) || null; } catch { return null; }
}

// A DEV SERVER NEVER WRITES APP-WIDE CONFIG, for the same reason js/stats-net.js never writes
// player records from one: this node is shared by every device in the family, and a switch flipped
// while poking at localhost would go live for everyone. Same opt-in key as stats-net's, so a
// browser deliberately set up to talk to the real database gets both.
const DEV_SYNC_OK = 'gamehub.devAllowSync.v1';
function isDevOrigin() {
  try {
    const h = String(location.hostname || '').toLowerCase();
    return h === 'localhost' || h === '0.0.0.0' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
  } catch { return false; }
}
function writesAllowed() {
  // Test automation never writes (js/automation.js's rule, inlined: this file is copied to the server and imports nothing).
  try { if (typeof navigator !== 'undefined' && navigator.webdriver === true) return false; } catch { /* not automation */ }
  if (!isDevOrigin()) return true;
  try { if (localStorage.getItem(DEV_SYNC_OK) === '1') return true; } catch { /* fall through */ }
  return false;
}

/** Thrown-free result shape shared by both writers: { ok, error }. */
function fail(msg) { console.error('[admin-config] ' + msg); return { ok: false, error: msg }; }

/**
 * Write one node's override fields and VERIFY THEY LANDED by fresh re-read (THE LAW rule 6).
 * A field whose value is `null` is CLEARED, handing that decision back to the code default.
 * @param {string} path    a path under CONFIG_PATH, e.g. 'games/golf'
 * @param {object} fields  { field: boolean|null, ... } - written together, so a machine's two
 *                         fields can never land half-applied and read as a contradiction
 * @param {(cfg:object)=>boolean} verify  re-read check, run against the freshly fetched config
 */
async function writeNode(path, fields, verify, { stamp = true } = {}) {
  if (!writesAllowed()) {
    return fail(`write BLOCKED: this is a dev origin (${location.hostname}) and dev never writes the family's config. `
      + `To allow it in this browser: localStorage.setItem('${DEV_SYNC_OK}', '1')`);
  }
  const r = await boot();
  if (!r) return fail('write failed: Firebase is unreachable or unconfigured (are you offline?)');
  const { db, api } = r;
  const full = `${CONFIG_PATH}/${path}`;
  const cleared = Object.keys(fields).every((k) => fields[k] === null);
  let by = '';
  try { by = (await import('./game-stats.js')).statsId() || ''; } catch { by = ''; }
  // `stamp: false` for a map of plain entries (an allow list): its `at`/`by` would land inside
  // the map as if they were two more entries, and clearing one entry must not wipe a release date.
  const patch = !stamp ? Object.assign({}, fields)
    : Object.assign({}, fields, cleared ? { at: null, by: null } : { at: Date.now(), by });
  try {
    await api.update(api.ref(db, full), patch);
  } catch (err) {
    return fail(`write to ${full} failed: ${(err && err.message) || err}`);
  }
  // Fresh re-read of the WHOLE node, not of the fields we just wrote: it both verifies the write
  // and leaves the cache holding exactly what every other device will read.
  const fresh = await refreshAdminConfig();
  if (!fresh) return fail(`write to ${full} could not be verified (the re-read failed)`);
  if (!verify(fresh)) return fail(`write to ${full} did not take: the re-read disagrees with what was sent`);
  return { ok: true, config: fresh };
}

/**
 * Show or hide a game for ordinary players.
 * @param {string} id     hub registry id
 * @param {boolean|null} live  true = live for everyone, false = admin only (testing), null = code default
 */
/** WHEN this game was last set live for everyone, in epoch ms, or 0 when no override says so.
 *
 *  `writeNode` stamps `at` on every override write, so this is simply that stamp, read back. It is
 *  gated on `live === true` because the same field is stamped when a game is pulled BACK, and
 *  "when was it hidden" is not a release date. A game that is live by the registry's own default
 *  (no override at all) has no stamp here and returns 0 - its `released` field is the answer for
 *  those, and js/new-badge.js prefers it anyway.
 *
 *  Read by the launcher's New pill and by its Newest sort, so a game released from THIS PAGE
 *  announces itself with no commit and no deploy. Synchronous cache read, like every other
 *  resolver in this file. */
export function gameLiveAt(id) {
  const cfg = readCachedConfig();
  const row = cfg && cfg.games && cfg.games[id];
  if (!row || typeof row !== 'object' || row.live !== true) return 0;
  const at = Number(row.at);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/** Let one player (by code) see a hidden game, or take that back. Verified by fresh re-read. */
export function setGameAllowed(id, code, on) {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!/^[A-Z0-9]{3,12}$/.test(c)) return Promise.resolve(fail(`not a player code: ${code}`));
  return writeNode(`games/${id}/allow`, { [c]: on ? true : null },
    (cfg) => resolveGameAllowed(cfg, id, c) === !!on, { stamp: false });
}

/** Let one player (by code) see an admin-only golf course, or take that back. Verified by fresh re-read. */
export function setCourseAllowed(courseId, code, on) {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!/^[A-Z0-9]{3,12}$/.test(c)) return Promise.resolve(fail(`not a player code: ${code}`));
  if (!/^[a-z0-9]{2,24}$/.test(String(courseId || ''))) return Promise.resolve(fail(`not a course: ${courseId}`));
  return writeNode(`golf/courses/${courseId}/allow`, { [c]: on ? true : null },
    (cfg) => resolveCourseAllowed(cfg, courseId, c) === !!on, { stamp: false });
}

export function setGameLive(id, live) {
  const want = live === null ? null : !!live;
  return writeNode(`games/${id}`, { live: want }, (cfg) => gameOverride(cfg, id) === want);
}

/**
 * Tell one device to clear its local stats store on its next hub load. See the DEVICE RESET block
 * above for why this exists and why it is stamped rather than flagged.
 *
 * Pass `null` to withdraw an un-acted-on reset. Withdrawing after the device has already acted on
 * it does nothing - the history is gone by then, and the only copy is the backup taken before the
 * matching server-side delete.
 */
export function setDeviceReset(statsIdOf, at) {
  const want = at === null ? null : (Number.isFinite(at) ? at : Date.now());
  return writeNode(`deviceResets/${statsIdOf}`, { at: want },
    (cfg) => resolveDeviceReset(cfg, statsIdOf) === (want === null ? 0 : want));
}

/** The two stored fields behind each mode. `testing` wins on read, but both are always written
 *  explicitly so a mode change can never leave the previous mode's field behind. */
const MODE_FIELDS = {
  open:       { open: true,  testing: false },
  unlockable: { open: false, testing: false },
  testing:    { open: false, testing: true },
};

/**
 * Set a Skeeball machine's state - the three-way choice the admin page offers:
 *   'open'        playable by everyone right now, no unlock needed
 *   'unlockable'  live, earned the normal way (its goals or score)
 *   'testing'     not playable yet; only a dev profile can open it
 *   null          clear the override; boards.js's own `adminOnly` decides again
 *
 * Nothing here can un-earn a machine: `open` is ORed with the player's earned unlock at read time
 * and no path from this file writes `sk.unlocked` (THE LAW rule 2). Moving a machine to 'testing'
 * declines to HONOR an earned unlock while it is set, and honors it again the moment it is not.
 */
export function setBoardMode(boardId, mode) {
  const fields = mode === null ? { open: null, testing: null } : MODE_FIELDS[mode];
  if (!fields) return Promise.resolve(fail(`unknown machine mode "${mode}"`));
  return writeNode(`skeeball/boards/${boardId}`, fields, (cfg) => {
    if (mode === null) return boardOverride(cfg, boardId) === null && boardTestingOverride(cfg, boardId) === null;
    return boardOverride(cfg, boardId) === fields.open && boardTestingOverride(cfg, boardId) === fields.testing;
  });
}

/**
 * Set a Golf course's state - same three-way choice as setBoardMode, same MODE_FIELDS table:
 *   'open'        playable by everyone right now, no unlock needed
 *   'unlockable'  live, earned the normal way (the previous course has a completed round)
 *   'testing'     not playable yet; only a dev profile can open it
 *   null          clear the override; the code default ('testing', §14) is in force again
 */
export function setCourseMode(courseId, mode) {
  const fields = mode === null ? { open: null, testing: null } : MODE_FIELDS[mode];
  if (!fields) return Promise.resolve(fail(`unknown course mode "${mode}"`));
  return writeNode(`golf/courses/${courseId}`, fields, (cfg) => {
    if (mode === null) return courseOverride(cfg, courseId) === null && courseTestingOverride(cfg, courseId) === null;
    return courseOverride(cfg, courseId) === fields.open && courseTestingOverride(cfg, courseId) === fields.testing;
  });
}

/**
 * Void (or un-void) one player-device's scores on one machine.
 * @param {string} statsIdOf  the players/<id> key - a device+player, not a person
 * @param {string} boardId
 * @param {object|null} snapshot  js/stats-corrections.js's snapshotOf(board, day), or null to undo
 * @param {string} [why]  free text, stored for the record
 */
export function setSkeeballCorrection(statsIdOf, boardId, snapshot, why) {
  const path = `corrections/skeeball/${statsIdOf}/${boardId}`;
  const fields = snapshot === null
    ? { plays: null, points: null, best: null, bestThrow: null, upto: null, why: null }
    : {
      plays: snapshot.plays | 0, points: snapshot.points | 0, best: snapshot.best | 0,
      bestThrow: snapshot.bestThrow | 0, upto: String(snapshot.upto || ''), why: String(why || ''),
    };
  return writeNode(path, fields, (cfg) => {
    const got = resolveBoardCorrections(cfg, statsIdOf);
    const row = got && got[boardId];
    if (snapshot === null) return !row;
    return !!row && (row.plays | 0) === (snapshot.plays | 0) && (row.points | 0) === (snapshot.points | 0);
  });
}

/** One player-device's Hold'em bankroll void, or null. */
export function resolveHoldemCorrection(cfg, statsIdOf) {
  const row = normalizeConfig(cfg).corrections.holdem[statsIdOf];
  return row && typeof row === 'object' ? row : null;
}

/**
 * Void (or un-void) one player-device's Hold'em bankroll.
 * @param {string} statsIdOf  the players/<id> key
 * @param {object|null} snapshot  js/stats-corrections.js's holdemSnapshotOf(hb), or null to undo
 * @param {string} [why]
 */
export function setHoldemCorrection(statsIdOf, snapshot, why) {
  const keys = ['buyins', 'winnings', 'grants', 'best', 'cashes', 'entries'];
  const fields = {};
  for (const k of keys) fields[k] = snapshot === null ? null : (Number.isFinite(+snapshot[k]) ? Math.floor(+snapshot[k]) : 0);
  fields.why = snapshot === null ? null : String(why || '');
  return writeNode(`corrections/holdem/${statsIdOf}`, fields, (cfg) => {
    const got = resolveHoldemCorrection(cfg, statsIdOf);
    if (snapshot === null) return !got;
    return !!got && keys.every((k) => +got[k] === Math.floor(+snapshot[k] || 0));
  });
}

/**
 * Let a player code play online, shut it out, or (null) hand it back to the default list.
 * Verified by fresh re-read, like every writer here.
 */
/** Spelling Bee: count a voided day again (`on` true) or void it again (false). Verified by re-read. */
export function setBeeUndone(boardKey, code, on) {
  if (!/^(es-)?[a-z0]-[a-z0]{6}$/.test(String(boardKey || '')) || !/^[A-Z0-9]{3,12}$/.test(String(code || ''))) {
    return Promise.resolve(fail(`not a Spelling Bee day: ${boardKey} ${code}`));
  }
  return writeNode(`bee/undo/${boardKey}`, { [code]: on ? true : null }, (cfg) => resolveBeeUndone(cfg, boardKey, code) === !!on, { stamp: false });
}

/** Integrity checks: Matt's Void on the admin page (`integrity/void/<statsId>/<gameId>` = true), for an
 *  alert he wants voided. */
export function resolveIntegrityVoid(cfg, statsIdOf, gameId) {
  const v = normalizeConfig(cfg).integrity.void[statsIdOf];
  return !!(v && typeof v === 'object' && v[gameId] === true);
}

/** Integrity checks, the admin page's one button: `voided` true = Void (sets void, clears undo), false =
 *  Undo (sets undo, clears void). Both in one write, verified by re-read. The server rebuilds the
 *  leaderboard on the change (functions/index.js integrityOnUndo). */
export function setIntegrityVoided(statsIdOf, gameId, voided) {
  if (!/^[A-Za-z0-9-]{4,80}$/.test(String(statsIdOf || '')) || !/^[a-z0-9]{2,24}$/.test(String(gameId || ''))) {
    return Promise.resolve(fail(`not a record and game: ${statsIdOf} ${gameId}`));
  }
  const on = !!voided;
  return writeNode('integrity', { [`void/${statsIdOf}/${gameId}`]: on ? true : null, [`undo/${statsIdOf}/${gameId}`]: on ? null : true },
    (cfg) => resolveIntegrityVoid(cfg, statsIdOf, gameId) === on && resolveIntegrityUndone(cfg, statsIdOf, gameId) === !on, { stamp: false });
}
/** ONE PLAY (2026-11-24, js/play-voids.js): Matt's decision on one play-log entry, or undefined. */
export function resolvePlayDecision(cfg, code, id) {
  const row = (normalizeConfig(cfg).integrity.plays[String(code || '').toUpperCase()] || {})[id];
  return row && typeof row === 'object' && typeof row.void === 'boolean' ? row : undefined;
}
/** Void (`on` true) or Undo (false) one play: adminConfig/v1/integrity/plays/<CODE>/<id> = { void, g, at }. The
 *  server rebuilds that code's overlay (functions playVoidDecision). Verified by re-read. */
export function setPlayVoided(code, id, g, on) {
  const c = String(code || '').toUpperCase();
  if (!/^[A-Z0-9]{3,12}$/.test(c) || !/^[0-9]{13}-[0-9]{1,4}$/.test(String(id || '')) || !/^[a-z0-9]{2,24}$/.test(String(g || ''))) {
    return Promise.resolve(fail(`not a play: ${code} ${id} ${g}`));
  }
  return writeNode('integrity', { [`plays/${c}/${id}`]: { void: !!on, g: String(g), at: Date.now() } },
    (cfg) => { const d = resolvePlayDecision(cfg, c, id); return !!d && d.void === !!on; }, { stamp: false });
}
/** Kept for the first admin page build (2026-10-28): Undo (`on` true) / Void again. */
export function setIntegrityUndone(statsIdOf, gameId, on) { return setIntegrityVoided(statsIdOf, gameId, !on); }

/** Mark a Now-tab flag checked (`on` true) or not (null clears it). Verified by re-read. */
export function setReviewed(kind, a, b, on) {
  const ok = (k) => typeof k === 'string' && k.length > 0 && k.length <= 200 && !/[.#$\[\]\/]/.test(k);
  if (!/^(bee|iv|ma)$/.test(String(kind)) || !ok(a) || !ok(b)) return Promise.resolve(fail(`not a flag: ${kind} ${a} ${b}`));
  return writeNode(`reviewed/${kind}/${a}`, { [b]: on ? true : null }, (cfg) => resolveReviewed(cfg, kind, a, b) === !!on, { stamp: false });
}

/** Matt's stats ADJUSTMENT for one person, game and level (js/stats-corrections.js adjustGame), or zeros. */
export function resolveAdjust(cfg, code, gameId, level) {
  const c = codeOf(code);
  const row = (((normalizeConfig(cfg).corrections.adjust[c] || {})[gameId]) || {})[level];
  const n = (v) => { const x = Math.trunc(Number(v)); return Number.isFinite(x) ? x : 0; };
  return { played: n(row && row.played), won: n(row && row.won), lost: n(row && row.lost) };
}
/**
 * Add `dWon` wins and `dLost` losses (either may be negative) to a person's adjustment for one game and level
 * (Matt, 2026-11-08: the admin page's Adjust, the same numbers he could type in the console). `played` moves with
 * them. Back to all zero = the entry is removed. Read time only: players/ is never touched. Verified by re-read.
 */
export function setAdjust(code, gameId, level, dWon, dLost, bySlot = false) {
  const c = codeOf(code);
  if (!/^[A-Z0-9]{3,12}$/.test(c) || !/^[a-z0-9]{2,24}$/.test(String(gameId || '')) || !(bySlot || /^[A-Za-z0-9_-]{1,24}$/.test(String(level || '')))) {
    return Promise.resolve(fail(`not a player, game and level: ${code} ${gameId} ${level}`));
  }
  const cur = resolveAdjust(readCachedConfig(), c, gameId, level);
  const w = cur.won + (Math.trunc(+dWon) || 0), l = cur.lost + (Math.trunc(+dLost) || 0);
  const want = { won: w, lost: l, played: cur.played + (Math.trunc(+dWon) || 0) + (Math.trunc(+dLost) || 0) };
  const zero = !want.won && !want.lost && !want.played;
  const fields = zero ? { played: null, won: null, lost: null } : want;
  return writeNode(`corrections/adjust/${c}/${gameId}/${level}`, fields, (cfg) => {
    const got = resolveAdjust(cfg, c, gameId, level);
    return got.won === (zero ? 0 : want.won) && got.lost === (zero ? 0 : want.lost) && got.played === (zero ? 0 : want.played);
  });
}

/**
 * Adjust BY GAME TYPE (Matt, 2026-11-09): the same as setAdjust, for results of one saved mode (a byMode key, e.g.
 * `goals=1|aids=0`) picked at `level`, stored in the slot `<level>~<key>` (js/stats-corrections.js adjustModesGame).
 */
export function setAdjustMode(code, gameId, level, modeKey, dWon, dLost) {
  const k = String(modeKey || '');
  if (!k || k === '?' || k.length > 200 || /[.#$/[\]\u0000-\u001f\u007f]/.test(k)) return Promise.resolve(fail(`not a game type: ${modeKey}`));
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(String(level || ''))) return Promise.resolve(fail(`not a level: ${level}`));
  return setAdjust(code, gameId, `${level}~${k}`, dWon, dLost, true);
}

export function setOnlineAllowed(code, on) {
  const c = codeOf(code);
  if (!/^[A-Z0-9]{3,12}$/.test(c)) return Promise.resolve(fail(`not a player code: ${code}`));
  const want = on === null ? null : !!on;
  return writeNode('online', { [c]: want }, (cfg) => onlineOverride(cfg, c) === want, { stamp: false });
}

/** Put a code in the sign-in ask set (true), take it out (false), or back to the code default (null). Verified by re-read. */
export function setSigninAsk(code, on) {
  const c = codeOf(code);
  if (!/^[A-Z0-9]{3,12}$/.test(c)) return Promise.resolve(fail(`not a player code: ${code}`));
  const want = on === null ? null : !!on;
  return writeNode('signin/ask', { [c]: want }, (cfg) => signinAskOverride(cfg, c) === want, { stamp: false });
}

/** WATCH CLOSELY (2026-11-25, Matt: "We need to collect more data on his logins. And track everything more closely"):
 *  adminConfig/v1/watch/<CODE> = true. The server pushes the admins when that code opens on a device it has not used,
 *  in a browser tab or on a computer, or changes its name or code (functions/index.js watchOpenPush). */
export function resolveWatch(cfg, code) { const c = codeOf(code); return !!c && normalizeConfig(cfg).watch[c] === true; }
export function setWatch(code, on) {
  const c = codeOf(code);
  if (!/^[A-Z0-9]{3,12}$/.test(c)) return Promise.resolve(fail(`not a player code: ${code}`));
  return writeNode('watch', { [c]: on ? true : null }, (cfg) => resolveWatch(cfg, c) === !!on, { stamp: false });
}

export default {
  SIGNIN_ASK_DEFAULT, signinAskOverride, resolveSigninAsk, isSigninAsk, setSigninAsk,
  ONLINE_BEFORE, onlineOverride, resolveOnlineAllowed, isOnlineAllowed, setOnlineAllowed, resolveReviewed, setReviewed, setAdjustMode,
  CACHE_KEY, CONFIG_PATH, EVENT, normalizeConfig, resolveGameLive, gameOverride, resolveBoardReleased,
  boardOverride, resolveBoardTesting, boardTestingOverride, resolveBoardMode, readCachedConfig,
  isGameLive, isBoardReleased, isBoardTesting, boardMode, onAdminConfig, refreshAdminConfig,
  setGameLive, gameLiveAt, setBoardMode, resolveCorrections, resolveBoardCorrections, corrections,
  resolveDeviceReset, deviceResetAt, setDeviceReset,
  myBoardCorrections, setSkeeballCorrection, resolveHoldemCorrection, setHoldemCorrection,
  resolveCourseReleased, courseOverride, resolveCourseTesting, courseTestingOverride,
  resolveCourseMode, isCourseReleased, isCourseTesting, courseMode, setCourseMode,
};
