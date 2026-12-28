// game-stats.js - shared per-device play stats for every game.
//
// One record PER DEVICE (a random UUID in gamehub.deviceId), NEVER keyed by the profile name, so
// renaming the profile never loses or forks a person's stats. Every write is additive (increment,
// never overwrite). The pre-existing per-game stores (chinchon-stats, bd-stats) are folded in ONCE
// per game (a `_leg` guard) so their history carries into the unified stats with no double-count.
//
// Shape of localStorage['gamehub.stats']:
//   { version:1,
//     games: {
//       connect4: {
//         total:  { played, won, lost },
//         byDiff: { <difficultyLabel>: { played, won, lost }, ... },   // 'legacy' = folded-in history
//         grid:   { player:{easy:{w,l},medium,hard,expert}, computer:{...} },  // by WHO MOVED FIRST
//         _leg:   true },
//       chinchon: {
//         total, byDiff,
//         cc: { closed, minusTen, chinchons },   // seeded ONCE from chinchon-stats (_ccSeeded guard)
//         _leg, _ccSeeded },
//       business|parchis: { total, byDiff, _leg },
//       filler: { total, byDiff },   // classic recordResult (beginner/intermediate/pro)
//       mancala: { total, byDiff },  // classic recordResult (beginner/intermediate/pro)
//       nutsbolts: {
//         total, byDiff,
//         nb: { solved, moves, bestLevel } },     // a solo puzzle: no loss state, no difficulty picker
//       escoba: {
//         total, byDiff,                           // byDiff keyed easy|normal|hard (the AI tier) or
//                                                   // 'mp' for a multiplayer match -- 'mp' is unmapped
//                                                   // in difficulty-tiers.js (tierOf('mp') === null),
//                                                   // so those plays count in every total and in the
//                                                   // leaderboard's All filter and claim no tier pill,
//                                                   // the same convention as tictactoe/boggle/yahtzee.
//                                                   // Escoba only started using it on 2026-08-11;
//                                                   // online matches before that are filed under
//                                                   // 'normal' and stay exactly where they are (rule 5)
//         es: { escobas } },                      // escobas the human made (solo and MP alike)
//       ballrun: {
//         total, byDiff,                           // byDiff keyed by easy|medium|hard: run counts per difficulty
//         br: { runs, bestObstacles, bestObstaclesByDiff: { easy, medium, hard } },  // a solo,
//                                                   // difficulty-scaled endless runner: no opponent, no loss
//                                                   // state, so every finished run counts as played+won (like
//                                                   // nutsbolts); the score is obstacle rows passed (fourth-
//                                                   // playthrough item 2 - distance alone was a hollow score
//                                                   // since Easy could bank 100+m without meeting an obstacle),
//                                                   // so the honest numbers are runs and best obstacle count,
//                                                   // overall and per difficulty
//         brLegacyMeters: { runs, bestDistance, bestByDiff: { easy, medium, hard } } },  // preserved verbatim
//                                                   // (never deleted) if an old meter-based `br` was found on
//                                                   // load, folded ONCE via a _brMetricMigrated guard - meters
//                                                   // and obstacle counts are not comparable units, so this is
//                                                   // a start-fresh migration, not a conversion; only present
//                                                   // on devices that had pre-migration Ball Run data.
//                                                   // _brRunsRefolded: the archived `runs` play count (unit-
//                                                   // agnostic, unlike the meter bests) is folded BACK into the
//                                                   // live br.runs once - see refoldBallRunLegacyRuns
//         brOrbital: { runs, bestObstacles, bestObstaclesByDiff: { easy, medium, hard } } },  // Ball
//                                                   // Run's second map (BALLRUNMAP2ORBITALSPEC.md, Phase 1),
//                                                   // same shape as `br` - a fresh sibling key, not a migration:
//                                                   // all pre-existing history IS Classic history (Orbital
//                                                   // didn't exist before), so `br` itself needs no change at
//                                                   // all, only a new bucket for the new map. `total`/`byDiff`
//                                                   // above stay combined across both maps (an overall play
//                                                   // count is still meaningful either way).
//       tictactoe: {
//         total, byDiff,                           // classic recordResult-shaped (beginner/intermediate/pro)
//         tt: { classic: { played, won, lost, tied }, ultimate: { played, won, lost, tied } } },
//                                                   // tic-tac-toe is draw-heavy (Pro Classic is an unbeatable
//                                                   // solved game -- see tic-tac-toe/js/ai.js -- so most Pro
//                                                   // Classic games are draws), so `tied` is stored EXPLICITLY
//                                                   // per variant here, unlike `total`/`byDiff` above which
//                                                   // keep the shared {played,won,lost} shape (a draw stays
//                                                   // derivable there as played-won-lost, same as every other
//                                                   // game); see recordTicTacToe
//       dotsboxes: {
//         total, byDiff,
//         db: { played, won, lost, tied, boxes, bestChain } },  // Medium (4x4) can end in an 8-8 tie, so
//                                                   // `tied` is stored EXPLICITLY here too, same reasoning as
//                                                   // tictactoe's tt above; `boxes` is the human's cumulative
//                                                   // claimed-box count across every game (additive), and
//                                                   // `bestChain` is the longest single-turn capture run the
//                                                   // human has ever made (Math.max only, per THE LAW rule 2 --
//                                                   // never overwritten with a lower value); see recordDotsBoxes
//       boggle: {
//         total, byDiff,
//         bg: { played, won, lost, tied, words, bestScore, longestWord: { word, len } } },  // a timed round
//                                                   // scored against the AI's own found-word total, so it CAN
//                                                   // tie -- `tied` is stored EXPLICITLY, same reasoning as
//                                                   // tictactoe/dotsboxes above; `words` is the human's
//                                                   // cumulative found-word count (additive); `bestScore` and
//                                                   // `longestWord` are bests (Math.max / longer-only, per THE
//                                                   // LAW rule 2 -- never overwritten with a lower value); see
//                                                   // recordBoggle
//       yahtzee: {
//         total, byDiff,                           // difficulty is 'ai' (solo vs the AI, no tiers exist)
//                                                   // or 'mp' (multiplayer) -- both are unrecognized by
//                                                   // difficulty-tiers.js and read as a legacy/no-pill
//                                                   // bucket in the leaderboard, same convention as every
//                                                   // other MP game's 'mp' difficulty (see tictactoe)
//         yz: { played, won, lost, tied, yahtzees, bestScore } },  // a 13-round match scored against an
//                                                   // opponent's total, so it CAN tie -- `tied` is stored
//                                                   // EXPLICITLY, same reasoning as tictactoe/dotsboxes/
//                                                   // boggle above; `yahtzees` is the human's cumulative
//                                                   // count of Yahtzee-box scores of 50 PLUS bonus Yahtzees
//                                                   // across every game (additive); `bestScore` is the
//                                                   // highest single-game total ever reached (Math.max
//                                                   // only, per THE LAW rule 2); see recordYahtzee
//       dominoes: {
//         total, byDiff,                           // byDiff keyed by easy|medium|hard (the bot tier)
//         dm: { played, won, lost, tied, rounds, bestRound, points } },  // BOTH players score the
//                                                   // pips left in the opponent's hand at every round
//                                                   // end, so both totals can cross the target in the
//                                                   // same settle and the match CAN end level --
//                                                   // `tied` is stored EXPLICITLY, same reasoning as
//                                                   // tictactoe/dotsboxes/boggle/yahtzee above (it is
//                                                   // rare, not impossible); `rounds` is the human's
//                                                   // cumulative count of rounds played and `points`
//                                                   // their cumulative match-score total, both
//                                                   // additive; `bestRound` is the highest single
//                                                   // round the human has ever scored (Math.max only,
//                                                   // per THE LAW rule 2); see recordDominoes
//       hillclimb: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert -- Hill Climb's
//                                                   // four STAGES are its difficulty axis, mapped 1:1 and
//                                                   // in unlock order (HC_STAGES), so there is no separate
//                                                   // difficulty picker to reconcile
//         hc: { runs, bestDistance, bestDistanceByStage: { countryside, desert, arctic, moon },
//               coins, bestCoins, flips } },        // a solo endless driving run: no opponent, no loss
//                                                   // state (it ends in a crash or an empty tank), so
//                                                   // every finished run counts as played+won, same as
//                                                   // ballrun/snake/nutsbolts. Distance in whole meters,
//                                                   // bests Math.max only; `coins`/`flips` are LIFETIME
//                                                   // counters and only ever add. The game's spendable
//                                                   // coin WALLET is deliberately not here -- it lives in
//                                                   // hill-climb's own save (gamehub.hillclimb.v1), so
//                                                   // nothing that can go down is ever written into the
//                                                   // shared store; see recordHillClimb
//       skeeball: {
//         total, byDiff,
//         sk: { played, won, lost, tied, balls, points,
//               bestGame, bestThrow, hundreds, fifties } },  // vs the computer, and it CAN tie (both
//                                                   // totals can land equal), so `tied` is stored
//                                                   // explicitly rather than derived. balls/points/
//                                                   // hundreds/fifties are lifetime counters (add
//                                                   // only); bestGame/bestThrow are Math.max only.
//                                                   // See recordSkeeball
//       pinball: {                            // ARCHIVED 2026-09-28: stored only, never shown or
//         total, byDiff, pb: {...} },              // written. See ARCHIVED_GAMES below.
//       brickblitz: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard (the setup screen's
//                                                   // three difficulties, stored under their own names)
//         bz: { games, bestScore, bestScoreByDiff: { easy, medium, hard }, points,
//               bricks, stages, circuits, bestCombo } },
//                                                   // solo score attack, same family as snake's sn:
//                                                   // no loss axis, so every run is played+won.
//                                                   // bestScore/bestScoreByDiff/bestCombo are Math.max
//                                                   // ONLY; games/points/bricks/stages/circuits are
//                                                   // lifetime counters, additive. The one home of a
//                                                   // Brick Breaker score (no local high-score table);
//                                                   // see recordBrickBlitz
//       tower: {                              // 2026-11-01, tower/: stack sliding blocks
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert
//         tw: { games, best, bestByDiff: { easy, medium, hard, expert }, blocks, perfects, bestStreak } },
//                                                   // solo, no loss axis: every run is played+won.
//                                                   // best/bestByDiff/bestStreak Math.max ONLY;
//                                                   // games/blocks/perfects additive. See recordTower
//       airhockey: {
//         total, byDiff,                           // byDiff easy|medium|hard|expert vs the computer,
//                                                   // 'mp' online (2026-09-27/28)
//         ah: { games, goalsFor, goalsAgainst, shutouts, bestShot, bestStreak, streak } },
//                                                   // (2026-09-28) games/goals/shutouts are lifetime
//                                                   // counters, additive; bestShot (fastest shot in
//                                                   // TABLE UNITS per second, never a converted mph)
//                                                   // and bestStreak are Math.max ONLY. `streak` is
//                                                   // the one field that goes back to 0 (on a loss):
//                                                   // it is live state, not earned history - the
//                                                   // earned part is bestStreak, which never drops.
//                                                   // Per device; players-agg does not add it up.
//                                                   // See recordAirHockey.
//       holdem: {
//         total, byDiff,
//         hb: { buyins, winnings, grants, best, cashes, entries, alley },
//         hs: { hands, won, bigPot, best, bestCat, bestCards } },
//                                                   // hs (2026-09-28): per-HAND counters, one write per
//                                                   // hand this player was dealt into. hands/won are
//                                                   // additive; bigPot (chips collected in one hand) and
//                                                   // best (a hand score, engine.evaluate) are Math.max
//                                                   // ONLY, and bestCat/bestCards ride with best as one
//                                                   // unit. See recordHoldemHand.
//                                                   // the BANKROLL (2026-09-27), kept as a LEDGER of
//                                                   // additive counters and never as a stored balance:
//                                                   // balance = HOLDEM_START_BANK + winnings + grants
//                                                   // - buyins (holdemBalance). Every field only ever
//                                                   // grows (best: Math.max), so rule 2 holds and two
//                                                   // devices' ledgers simply ADD in players-agg. See
//                                                   // recordHoldemBank.
//                                                   // Texas Hold'em (2026-09-27): one result per
//                                                   // tournament per device, via recordResult. Won =
//                                                   // held every chip at the end; lost = busted out
//                                                   // (or walked away mid-game). byDiff keyed
//                                                   // easy|medium|hard (the computers' skill, solo)
//                                                   // or 'mp' (an online table). No sub-counter.
//       sudoku: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert
//         sd: { solved, perfect, hints, mistakes,
//               bestTimeMs: { easy, medium, hard, expert } } },
//                                                   // a solo puzzle: no opponent, no loss state, so a
//                                                   // solve is played+1/won+1 same as nutsbolts.
//                                                   // solved/hints/mistakes are lifetime additive
//                                                   // counters; perfect is a solve with zero mistakes
//                                                   // AND zero hints. bestTimeMs is LOWER-is-better and
//                                                   // its zero is the "never set" sentinel (the same
//                                                   // convention as battleship's fewestShotsWin) --
//                                                   // never a real elapsed time. See recordSudoku
//         sd.clean: { <tier>: n }, sd.pre: { hints, won: { <tier>: n } }
//         sd.hc: { <tier>: { h1, h2, h3 } }  (2026-11-03) solves with 1, 2, 3+ hints + mistakes
//                                                   // (2026-10-29) no-hint solves since hint use was
//                                                   // tracked per solve; pre = the record before
//                                                   // that, snapshotted once (players-agg sdNoHintOf)
//       murdoku: { total, byDiff, mu: { clean: { <tier>: n }, hinted: { <tier>: n }, hints } }
//                                                   // (2026-10-29) recordMurdoku; before it
//                                                   // recordResult, total/byDiff only
//       wayout: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert; one
//                                                   // play+won per level cleared (recordWayOut)
//         wo: { timed: { easy, medium, hard, expert }, mistakes, hints,
//               log: { <tier>: [{t, a, r, m, h}] }, recent, best } },
//                                                   // (2026-10-13) the timer. log = EVERY timed
//                                                   // finish, in order, stored RAW: t = ms including
//                                                   // penalties, a = arrows, r = rounds, m = hearts
//                                                   // lost, h = hints. recent/best: the first build's
//                                                   // finish lists ({t, a, r}), no longer written,
//                                                   // kept (rule 5); log was seeded from recent.
//                                                   // Levels cleared before the timer, or resumed
//                                                   // from a save made before it, count in
//                                                   // total/byDiff only.
//         wo.cl: { <tier>: '<first level>:<digit per level>' }, wo.leg: { <tier>: { w, n, p, e } },
//         wo.sl: { <tier>: { L<n>: slips } }      // (2026-10-29) which levels were cleared and their
//                                                   // best points; the legacy part at the first such
//                                                   // clear; the most slips seen per level (max only).
//                                                   // js/arrow-maze-time.js, "ONE LEVEL, ONE SCORE".
//                                                   // log/replay entries may carry s (slips scored)
//                                                   // and p (slips from before the clearing try).
//         wo.replay: { <tier>: [{t, a, r, m, h, l, g, d, u}] }
//                                                   // (2026-10-26) every REPLAY of a level that
//                                                   // missed points, raw; u = points it added to
//                                                   // wo.pts (only a better result adds, only the
//                                                   // difference). Not a level: totals untouched.
//         wo.rush: { runs: { easy: [run], hard: [run] }, best: { easy: { <Monday>: s }, hard } }
//                                                   // (2026-10-14) RUSH, its own mode: EVERY run
//                                                   // stored raw (js/arrow-maze-time.js woRushRuns:
//                                                   // s arrows, b boards, ms, m mistakes, d, w week,
//                                                   // sd seed, left = lost by leaving); best = the
//                                                   // best COUNTED run per week, Math.max only. A run
//                                                   // is not a level: total/byDiff are untouched.
//       gridlock: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert; one
//                                                   // play+won per level solved (replays too)
//         gl: { lv: { L<n>: { m, s, c } }, lv2: { L<n>: { m, s, c, t } }, hint: { L<n>: ms }, hints } },
//                                                   // (2026-10-14) per LADDER level n: m = fewest
//                                                   // moves solved in (lower is better, never 0),
//                                                   // s = best stars 1-3, c = 1 once solved with no
//                                                   // hint (t = when). Each only improves. Keyed
//                                                   // 'L<n>' so Firebase never turns it into an array.
//                                                   // lv = ladder 1 (400 levels, FROZEN, read through
//                                                   // js/gridlock-v1map.js); lv2 = ladder 2; hint =
//                                                   // first hint time per ladder 2 level.
//                                                   // POINTS come from this map, never from byDiff
//                                                   // (js/gridlock-points.js). See recordGridlock
//       wordweaver: {
//         total, byDiff,                           // byDiff keyed easy|medium|hard|expert, the
//                                                   // level's band (2026-10-29); 'ladder' = plays
//                                                   // before the bands (kept as stored, counted in
//                                                   // All). One play+won per level completed
//         ww: { lv: { L<n>: { s, h, t } }, x,     // (2026-10-28) per level n, written ONCE at its
//               es: { L<n>: { s, h, t } },        // es = the SPANISH ladder (2026-10-29), same shape
//               dl: { '<en|es>-<day>': { s, h, t, ms } },  // the DAILY puzzle (2026-11-02), byDiff 'daily';
//               dh: { '<en|es>-<day>': { c, t } } } },     // its hints at tap time. See recordWordWeaverDaily
//                                                   // first completion (no replays): s = stars 1-3
//                                                   // (0 hints 3, 1 hint 2, 2+ hints 1), h = hints
//                                                   // used, t = when (ms). Only improves (wwBest).
//                                                   // Keyed 'L<n>' (Firebase arrays). x = lifetime
//                                                   // extra words found, a counter. STARS and POINTS
//                                                   // (stars x band: 1/2/3/4) come from this map
//                                                   // (js/word-weaver-points.js). See
//                                                   // recordWordWeaver
//       contexto: {
//         total, byDiff,                           // byDiff keyed en|es (the word set, no tier)
//         ct: { solved, guesses, hints, noHint, fewest, silver, bronze, medalsV } },
//                                                   // MEDALS (2026-09-29): noHint = gold solves,
//                                                   // silver = 1-hint, bronze = 2-hint solves;
//                                                   // medalsV = the one-time carry-forward ran.
//                                                   // one finished puzzle each; a give-up is a loss.
//                                                   // guesses sums SOLVED puzzles only; fewest is
//                                                   // LOWER-is-better, 0 = never set. See recordContexto
//     updatedAt }
//
// `total`/`byDiff` are KEPT for every game (family sync + admin Player Insights read them); the
// per-game screens read the richer `grid`/`cc` dimensions. All additions are strictly additive.

import { recordBoardGame, unlockBoard } from './arcade-scores.js';
import { WO_TIERS, woList, RUSH_MODES, woRushRuns, woRushBestMap, woRushExtras, woWeekKey, woEarnedPoints, woReplayList, woMissed, woClSet, woClMap, woShownLevel } from './arrow-maze-time.js';
import { glBest } from './gridlock-points.js';
import { wwBest, wwHintBest, wwStarsFor, wwBandOf, wwDailyBest, WW_DAY_RE, wwMerge, wwDailyMerge } from './word-weaver-points.js';
import { isGameLive } from './admin-config.js';
import { appendPlayLog, argsJSON, readInputQueue, writeInputQueue } from './play-log-queue.js';

const DEVICE_KEY = 'gamehub.deviceId';
const STATS_KEY = 'gamehub.stats';
// `pinball`, `pool`, `poolv2`, `pipes`, `cupbaseball` and `numbermerge` (both archived 2026-11-13) stay in GAMES even though those games are ARCHIVED (Matt,
// 2026-09-28: "archive all traces"): GAMES is the STORE's shape, and players' recorded games still
// live under those keys, in this store and in players/<id>. Nothing displays them (ARCHIVED_GAMES
// keeps them out of every total); nothing deletes them (THE LAW). To restore one, see
// archive/<game>/CLAUDE.md.
const GAMES = ['connect4', 'chinchon', 'business', 'parchis', 'nutsbolts', 'escoba', 'filler', 'mancala', 'ballrun', 'tictactoe', 'dotsboxes', 'boggle', 'snake', 'uno', 'pool', 'poolv2', 'yahtzee', 'dominoes', 'hillclimb', 'battleship', 'skeeball', 'pinball', 'pipes', 'golf', 'baseball', 'sudoku', 'minesweeper', 'hoops4', 'brickblitz', 'holdem', 'airhockey', 'cuppong', 'contexto', 'murdoku', 'darts', 'wayout', 'flicksoccer', 'gridlock', 'archery', 'eightball', 'cupbaseball', 'spellingbee', 'battlearena', 'wordweaver', 'tower', 'wordladder', 'numbermerge', 'shoveoff', 'spacepinball'];
/** Stored and synced, never displayed or counted: players-agg.js keeps these out of COMPETITIVE. */
// The challenge match being counted right now (withChallengeMatch, 2026-10-29); null otherwise.
let _mpMatch = null;
const ARCHIVED_GAMES = ['pinball', 'pool', 'poolv2', 'pipes', 'cupbaseball', 'numbermerge'];

// --- WHOSE stats these are (2026-07-23) -------------------------------------------------------------
//
// The store used to be keyed by DEVICE alone, so two people sharing one phone wrote into the same
// counters and there was no way to tell their plays apart afterwards. That is exactly what happened
// to Ana and Natalia (see CLAUDE.md, "The Ana/Natalia correction"): one device, one store, a week of
// blended history and no per-play log to unpick it with. This is the structural fix.
//
// The store is now chosen by the ACTIVE PROFILE'S PLAYER CODE, with one rule that makes the change
// free for every device that already exists:
//
//   * The FIRST code ever seen on a device becomes its OWNER and keeps `gamehub.stats` and the
//     `players/<deviceId>` sync node, exactly as before. **Nothing is migrated, copied, moved or
//     rewritten** - the owner's store is the same key holding the same bytes it held yesterday, so
//     there is no migration to get wrong and no window where history is anywhere but where it was
//     (THE LAW rules 1, 3 and 5 hold trivially rather than by careful handling).
//   * Any DIFFERENT code that later becomes active on that device gets its OWN store
//     (`gamehub.stats.p.<CODE>`) and its OWN sync node (`players/<deviceId>-<CODE>`). Two people on
//     one phone can no longer land in one record no matter what either of them does.
//   * A device with no profile code at all behaves exactly as it always did (device-wide store).
//
// The owner is recorded in `gamehub.stats.owner.v1`; every fork is appended to
// `gamehub.stats.forks.v1`, which is diagnostic only (nothing reads it but a human and
// js/device-report.js) and, per rule 5, is never pruned.
//
// KNOWN, DOCUMENTED GAP: if the SAME person loses their profile and is issued a brand-new code, this
// forks them away from their own history. Their old store is untouched on disk and their old node is
// untouched in Firebase, and players-agg.js unions devices by NAME as well as by code, so both My
// Stats and the leaderboard still show the full history whenever the device is online. Offline, the
// local view would show only the new store. js/hub.js's first-run gate narrows this by reusing the
// owner's code when the name typed matches the owner's own name; it cannot be closed completely
// without asking the player who they are, which is a product decision, not a storage one.
const OWNER_KEY = 'gamehub.stats.owner.v1';       // { code, name, at } - who owns STATS_KEY here
const FORK_KEY = 'gamehub.stats.forks.v1';        // append-only: every time a second identity appeared
const storeKeyFor = (code) => 'gamehub.stats.p.' + code;
const C4_DIFFS = ['easy', 'medium', 'hard', 'expert'];
// Nuts & Bolts difficulty tiers, lowercased to match normDiff() (its 'extraHard' -> 'extrahard').
export const NB_TIERS = ['easy', 'medium', 'hard', 'extrahard'];
/** Sudoku's four tiers already sit lowercase, matching js/difficulty-tiers.js's MAP 1:1. */
export const SD_TIERS = ['easy', 'medium', 'hard', 'expert'];

/** Minesweeper's four boards. Same words as SD_TIERS and deliberately its own constant: they are
 *  two different games' vocabularies that happen to coincide, and coupling them would make a
 *  change to one silently change the other. */
export const MS_LEVELS = ['easy', 'medium', 'hard', 'expert'];
const MS_LOSS_CAUSES = ['slip', 'misread', 'rushed', 'forced', 'chord', 'unknown'];
// Ball Run difficulties (easy|medium|hard, no expert tier).
export const BR_DIFFS = ['easy', 'medium', 'hard'];
// Snake difficulties (easy|medium|hard — speed tiers; same axis shape as Ball Run, own constant
// so the two games can diverge without a rename).
export const SN_DIFFS = ['easy', 'medium', 'hard'];
// Snake's rule-variant axis (walls kill vs wrap-around), split out for the leaderboard (2026-07-28)
// — a rule variant, not a difficulty tier, so it stays a separate constant, never folded into
// SN_DIFFS (see snake/CLAUDE.md: wrap games record under the same easy/medium/hard ids).
export const SN_WALLS = ['on', 'off'];
// Hill Climb's stages, in unlock order. They ARE this game's difficulty axis (there is no
// separate picker), and hill-climb/js/catalog.js maps them 1:1 onto easy|medium|hard|expert for
// byDiff, so the leaderboard's per-tier breakdown reads as the per-stage breakdown.
export const HC_STAGES = ['countryside', 'desert', 'arctic', 'moon'];

// Baseball (phase 0 - stats plumbing only, root CLAUDE.md / BB-0-phase-0-handoff.md). Leagues in
// ladder order; trophies 0-3; leagues numbered 1-5 to match BB_LEAGUE_MIN/MAX; hands are the two
// values `setBaseballHand` will ever accept.
export const BB_LEAGUES = ['little', 'highschool', 'college', 'minors', 'majors'];
export const BB_TROPHY_NONE = 0;
export const BB_TROPHY_BRONZE = 1;
export const BB_TROPHY_SILVER = 2;
export const BB_TROPHY_GOLD = 3;
export const BB_LEAGUE_MIN = 1;
export const BB_LEAGUE_MAX = 5;
export const BB_HANDS = ['L', 'R'];

function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function bucket() { return { played: 0, won: 0, lost: 0 }; }
function cell() { return { w: 0, l: 0 }; }
function normDiff(x) { return String(x == null ? '' : x).toLowerCase().trim() || 'unknown'; }

/** Stable per-device id, created once. Not a profile name, so it survives every rename. */
export function deviceId() {
  let id = null;
  try { id = localStorage.getItem(DEVICE_KEY); } catch { /* ignore */ }
  if (!id) {
    try { id = (self.crypto && self.crypto.randomUUID) ? self.crypto.randomUUID() : null; } catch { /* ignore */ }
    if (!id) id = 'd-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 6);
    try { localStorage.setItem(DEVICE_KEY, id); } catch { /* ignore */ }
  }
  return id;
}

/** The active profile's player code, or null. Read straight from localStorage rather than through
 *  profile-store.js: this module is imported by players-agg.js, which runs headless in Node, and the
 *  read must stay a bare, throw-proof key lookup with no module graph behind it. The regex is the
 *  same canonical form profile-store.js's `code()` enforces - keep the two in step. */
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
export function activeCode() {
  try {
    const p = JSON.parse(localStorage.getItem('gamehub.profile') || 'null');
    const c = (p && typeof p.playerId === 'string' ? p.playerId : '').trim().toUpperCase();
    return CODE_RE.test(c) ? c : null;
  } catch { return null; }
}

/** THE PLAY LOG (2026-10-28, js/play-log-queue.js): every finished game, with its time and the recorder's
 *  own arguments (score, time, moves, hints, difficulty), queued for playLog/<CODE> (admins only). Called
 *  by each recorder once its result is accepted. Evidence only: never read back, never a stat, never throws. */
export function notePlay(gameId, fn, args) {
  // A RESULT recorder called outside withMode (2026-11-02): the result still counts, filed under the
  // mode '?' (noteMode below), and the log says so ('?'), so Matt can see which game skipped its mode.
  _bare = !_mode && !NOT_A_RESULT.has(fn) ? { noted: false, fn: String(fn), g: String(gameId) } : null;
  noteCall(fn, args);
  if (_replaying) return;   // logged when it was played
  try {
    appendPlayLog(activeCode(), {
      g: gameId, f: fn, a: argsJSON(args),
      m: _mode ? _mode.key + '@' + _mode.diff : (_bare ? NO_MODE : null),
      d: _mode && _mode.dtLog ? _mode.dtLog : null,
      x: _mode && _mode.xLog ? _mode.xLog : null,
    });
  } catch (err) { console.error('[game-stats] play not logged', err); }
}
function activeName() {
  try {
    const p = JSON.parse(localStorage.getItem('gamehub.profile') || 'null');
    return (p && typeof p.name === 'string' ? p.name : '').trim();
  } catch { return ''; }
}

/** Who owns this device's original store: { code, name, at }, or null if no code has appeared yet. */
export function statsOwner() { const o = readJSON(OWNER_KEY); return (o && typeof o === 'object' && o.code) ? o : null; }

function writeOwner(o) {
  try { localStorage.setItem(OWNER_KEY, JSON.stringify(o)); }
  catch (err) { console.error('[game-stats] could not record the store owner', err); }
}

/** Note a fork the first time a given code needs its own store here. Diagnostic + append-only; a
 *  failure to record it must never stop the fork itself, which is the part that protects the data. */
function noteFork(code, prevKey) {
  try {
    const log = readJSON(FORK_KEY);
    const list = Array.isArray(log) ? log : [];
    if (list.some((e) => e && e.code === code)) return;
    let prevPlays = 0;
    try {
      const prev = JSON.parse(localStorage.getItem(prevKey) || 'null');
      for (const g of Object.keys((prev && prev.games) || {})) prevPlays += (((prev.games[g] || {}).total || {}).played | 0);
    } catch { /* diagnostic only */ }
    list.push({ code, at: new Date().toISOString(), prevKey, prevPlays });
    localStorage.setItem(FORK_KEY, JSON.stringify(list));
    console.warn(`[game-stats] a second player (${code}) is now recording on this device. Their stats go to ${storeKeyFor(code)} and players/<deviceId>-${code}; the previous player's ${prevPlays} plays stay untouched in ${prevKey}.`);
  } catch (err) { console.error('[game-stats] could not record the store fork', err); }
}

/** Resolve WHOSE store is active: { code, key, syncId, forked }. Claims ownership of the legacy
 *  device-wide store for the first code ever seen here, and keeps the owner's display name fresh. */
function resolveStore() {
  const code = activeCode();
  const id = deviceId();
  if (!code) return { code: null, key: STATS_KEY, syncId: id, forked: false };
  const owner = statsOwner();
  if (!owner) {
    writeOwner({ code, name: activeName(), at: new Date().toISOString() });
    return { code, key: STATS_KEY, syncId: id, forked: false };
  }
  if (owner.code === code) {
    const name = activeName();
    if (name && name !== owner.name) writeOwner(Object.assign({}, owner, { name }));
    return { code, key: STATS_KEY, syncId: id, forked: false };
  }
  noteFork(code, STATS_KEY);
  return { code, key: storeKeyFor(code), syncId: id + '-' + code, forked: true };
}

/** The localStorage key holding the ACTIVE player's stats on this device. */
export function statsKey() { return resolveStore().key; }

/** The id this device's ACTIVE player syncs under: `players/<statsId()>`. Equals deviceId() for the
 *  device's owner (so every record that already exists keeps its exact node) and
 *  `<deviceId>-<CODE>` for anyone else playing here. Not a network identity - multiplayer still uses
 *  deviceId(), which is per-device by design. */
export function statsId() { return resolveStore().syncId; }

// --- STATS THAT CANNOT BE READ ARE NEVER WRITTEN OVER (2026-12-22) -------------------------------------
// A store that would not parse used to read as an EMPTY one: the next load saved the empty one over it, and the next
// sync copied the zeros over the good copy in players/<id>. Now such a store ('damaged'), one that has gone while its
// synced plays are on record ('missing', js/stats-net.js SYNC_SIG_KEY `n`), or one the browser will not hand over
// ('blocked') is left exactly as it is: persistRaw() refuses, new results wait in PENDING_KEY, nothing is uploaded, and
// syncMyStats() puts the server's copy back (restoreStats), the unreadable text kept beside it.
const DAMAGED_PREFIX = 'gamehub.stats.damaged.';
const _badStores = new Map();   // stats key -> 'damaged' | 'missing' | 'blocked', as of the last read
function readStore(store) {
  let text = null, raw = null, bad = '';
  try { text = localStorage.getItem(store.key); } catch { bad = 'blocked'; }
  if (text != null) {
    try { raw = JSON.parse(text); } catch { raw = null; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { raw = null; bad = 'damaged'; }
  } else if (!bad) {
    const sig = readJSON('gamehub.syncSig.v1');
    if (sig && sig.id === store.syncId && (+sig.n || 0) > 0) bad = 'missing';
  }
  if (bad && _badStores.get(store.key) !== bad) {
    console.error(`[game-stats] the stats in ${store.key} are ${bad.toUpperCase()}. Nothing is written over them; new results wait until the next sync puts the server's copy back.`);
  }
  if (bad) _badStores.set(store.key, bad); else _badStores.delete(store.key);
  return { raw, bad, text };
}
/** '' when the active player's stats read normally, else 'damaged' | 'missing' | 'blocked'. */
export function statsTrouble() { return readStore(resolveStore()).bad; }

/** The database hands an object keyed 1, 2, 3 back as a list with a hole at 0; the games keep those as objects. A list
 *  with no hole was a list. */
function unlist(v) {
  if (Array.isArray(v)) {
    let hole = false;
    for (let i = 0; i < v.length; i++) if (v[i] == null) hole = true;
    if (!hole) return v.map(unlist);
    const o = {};
    v.forEach((x, i) => { if (x != null) o[i] = unlist(x); });
    return o;
  }
  if (!v || typeof v !== 'object') return v;
  const o = {};
  for (const k of Object.keys(v)) o[k] = unlist(v[k]);
  return o;
}
/** Put the server's copy (`players/<statsId()>/stats`, or null when the server has none) where an unreadable store was.
 *  The unreadable text is kept first, for good. Verified by re-read. True when the stats read normally again. */
export function restoreStats(server) {
  const store = resolveStore();
  const { bad, text } = readStore(store);
  if (!bad) return true;
  if (bad === 'blocked') return false;
  try {
    if (text != null) {
      const keep = DAMAGED_PREFIX + store.key + '.' + Date.now();
      localStorage.setItem(keep, text);
      if (localStorage.getItem(keep) !== text) throw new Error('the damaged copy did not read back');
    }
    localStorage.setItem(store.key, JSON.stringify(server && typeof server === 'object' ? unlist(server) : { version: 1, games: {} }));
    // An empty first record must not read as 'missing' again; the next sync writes a fresh signature.
  } catch (err) { console.error('[game-stats] the stats could not be put back yet; it is tried again at the next sync', err); return false; }
  const ok = !readStore(store).bad;
  if (ok) console.warn(`[game-stats] ${store.key} was ${bad}: ${server ? "the server's copy is back in place" : 'the server has no copy, so a new record starts'}.`);
  return ok;
}

/** Connect 4: the WHO-MOVED-FIRST grid (player|computer x easy/medium/hard/expert x {w,l}). */
function ensureGrid(g) {
  if (!g.grid || typeof g.grid !== 'object') g.grid = {};
  for (const side of ['player', 'computer']) {
    if (!g.grid[side] || typeof g.grid[side] !== 'object') g.grid[side] = {};
    for (const d of C4_DIFFS) if (!g.grid[side][d]) g.grid[side][d] = cell();
  }
}

/** Chinchón: the close-quality counters (all one-per-round events the human triggered). */
function ensureCc(g) {
  if (!g.cc || typeof g.cc !== 'object') g.cc = { closed: 0, minusTen: 0, chinchons: 0 };
  if (!Number.isFinite(g.cc.closed)) g.cc.closed = 0;
  if (!Number.isFinite(g.cc.minusTen)) g.cc.minusTen = 0;
  if (!Number.isFinite(g.cc.chinchons)) g.cc.chinchons = 0;
}

/** Nuts & Bolts: the solo-puzzle counters. A puzzle has no opponent and no loss state, so the
 *  real story is levels solved, moves spent, and how far you got. */
function ensureNb(g) {
  if (!g.nb || typeof g.nb !== 'object') g.nb = { solved: 0, moves: 0, bestLevel: 0 };
  if (!Number.isFinite(g.nb.solved)) g.nb.solved = 0;
  if (!Number.isFinite(g.nb.moves)) g.nb.moves = 0;
  if (!Number.isFinite(g.nb.bestLevel)) g.nb.bestLevel = 0;
}

/** Sudoku: the solo-puzzle counters. `bestTimeMs` is LOWER-is-better, unlike every other best in
 *  this file - 0 is the "never set" sentinel (Battleship's `fewestShotsWin` is the precedent),
 *  never a real elapsed time. `solved`/`perfect`/`hints`/`mistakes` are lifetime, additive
 *  counters (THE LAW rule 2); `perfect` is a solve with zero mistakes AND zero hints. */
function ensureSd(g) {
  if (!g.sd || typeof g.sd !== 'object') {
    g.sd = { solved: 0, perfect: 0, hints: 0, mistakes: 0, bestTimeMs: {} };
  }
  if (!Number.isFinite(g.sd.solved)) g.sd.solved = 0;
  if (!Number.isFinite(g.sd.perfect)) g.sd.perfect = 0;
  if (!Number.isFinite(g.sd.hints)) g.sd.hints = 0;
  if (!Number.isFinite(g.sd.mistakes)) g.sd.mistakes = 0;
  if (!g.sd.bestTimeMs || typeof g.sd.bestTimeMs !== 'object') g.sd.bestTimeMs = {};
  for (const tier of SD_TIERS) if (!Number.isFinite(g.sd.bestTimeMs[tier])) g.sd.bestTimeMs[tier] = 0;
}

/** Minesweeper: boards cleared, lifetime correct flags, and the best time per level.
 *
 *  `bestTimeMs` is LOWER-is-better, so it merges and improves with Math.min, not Math.max. That is
 *  not an exception to THE LAW rule 2 ("bests only improve"), it is what improving means for a
 *  time - golf's `bestRoundByCourse` is the existing precedent in this file. 0 is the "never set"
 *  sentinel and never wins a comparison, so a real time always beats an absent one.
 *
 *  Losses are NOT stored here: `total.played - total.won` already is the loss count, and a second
 *  copy of a number is a second thing that can disagree with the first (rule 4's cousin). */
function ensureMs(g) {
  if (!g.ms || typeof g.ms !== 'object') {
    g.ms = { cleared: 0, flagsRight: 0, bestTimeMs: {} };
  }
  if (!Number.isFinite(g.ms.cleared)) g.ms.cleared = 0;
  if (!Number.isFinite(g.ms.flagsRight)) g.ms.flagsRight = 0;
  if (!g.ms.bestTimeMs || typeof g.ms.bestTimeMs !== 'object') g.ms.bestTimeMs = {};
  for (const lv of MS_LEVELS) if (!Number.isFinite(g.ms.bestTimeMs[lv])) g.ms.bestTimeMs[lv] = 0;
  // (2026-10-15) Best % of the board cleared per level, higher-is-better (Math.max), 0 = none yet.
  // ADDED, nothing before that date exists: a lost board's % used to be shown and dropped.
  if (!g.ms.bestClearedPct || typeof g.ms.bestClearedPct !== 'object') g.ms.bestClearedPct = {};
  for (const lv of MS_LEVELS) if (!Number.isFinite(g.ms.bestClearedPct[lv])) g.ms.bestClearedPct[lv] = 0;
}

/** Arrow Maze's timed finishes (2026-10-13). Lists may come back from Firebase as objects keyed
 *  0..n; woList reads both. `log` is seeded once from the first build's `recent` list, so a finish
 *  timed before `log` existed is not lost; `recent` and `best` themselves are left as stored. */
function ensureWo(g) {
  if (!g.wo || typeof g.wo !== 'object') g.wo = { timed: {}, mistakes: 0, hints: 0, log: {} };
  for (const k of ['mistakes', 'hints']) if (!Number.isFinite(g.wo[k])) g.wo[k] = 0;
  if (!g.wo.timed || typeof g.wo.timed !== 'object' || Array.isArray(g.wo.timed)) g.wo.timed = {};
  // (2026-10-17) Points earned by levels scored with their hints and lost lives, and how many levels
  // that is, per difficulty (js/arrow-maze-time.js, woPoints). Plain counters: they only go up.
  for (const k of ['pts', 'ptsN']) if (!g.wo[k] || typeof g.wo[k] !== 'object' || Array.isArray(g.wo[k])) g.wo[k] = {};
  const seed = !g.wo.log || typeof g.wo.log !== 'object' || Array.isArray(g.wo.log);
  if (seed) g.wo.log = {};
  for (const tier of WO_TIERS) {
    if (!Number.isFinite(g.wo.timed[tier])) g.wo.timed[tier] = 0;
    for (const k of ['pts', 'ptsN']) if (!Number.isFinite(g.wo[k][tier])) g.wo[k][tier] = 0;
    g.wo.log[tier] = woList(seed ? (g.wo.recent || {})[tier] : g.wo.log[tier]);
  }
  // (2026-10-26) Every replay of a level that missed points, raw (recordWayOutReplay).
  if (g.wo.replay != null && (typeof g.wo.replay !== 'object' || Array.isArray(g.wo.replay))) g.wo.replay = {};
  if (g.wo.replay) for (const tier of WO_TIERS) if (g.wo.replay[tier] != null) g.wo.replay[tier] = woReplayList(g.wo.replay[tier]);
}

/** Gridlock (2026-10-14): the per-level map and a lifetime hint count. A malformed map or entry is
 *  left out of the map rather than guessed at; every well formed entry is kept as stored. */
function ensureGl(g) {
  if (!g.gl || typeof g.gl !== 'object' || Array.isArray(g.gl)) g.gl = { lv: {}, lv2: {}, hint: {}, hints: 0 };
  if (!Number.isFinite(g.gl.hints)) g.gl.hints = 0;
  // `lv` is LADDER 1 (frozen, kept as stored and read through js/gridlock-v1map.js); `lv2` and `hint`
  // are ladder 2 (2026-10-14). See js/gridlock-points.js.
  for (const k of ['lv', 'lv2', 'hint']) if (!g.gl[k] || typeof g.gl[k] !== 'object' || Array.isArray(g.gl[k])) g.gl[k] = {};
}

/** Word Weaver (2026-10-28): the per-level map and the lifetime extra-word count. A malformed map
 *  is replaced by an empty one rather than guessed at; every well formed entry is kept as stored. */
function ensureWw(g) {
  if (!g.ww || typeof g.ww !== 'object' || Array.isArray(g.ww)) g.ww = { lv: {}, x: 0 };
  if (!g.ww.lv || typeof g.ww.lv !== 'object' || Array.isArray(g.ww.lv)) g.ww.lv = {};
  if (!Number.isFinite(g.ww.x) || g.ww.x < 0) g.ww.x = 0;
  // The Spanish ladder's map (2026-10-29) exists only once a Spanish level is completed.
  if (g.ww.es !== undefined && (!g.ww.es || typeof g.ww.es !== 'object' || Array.isArray(g.ww.es))) g.ww.es = {};
  if (g.ww.b !== undefined && !(Number.isFinite(g.ww.b) && g.ww.b >= 0)) g.ww.b = 0;
  if (g.ww.fl !== undefined && !(Number.isFinite(g.ww.fl) && g.ww.fl >= 0)) g.ww.fl = 0;
  // Free hints used (2026-11-01) exists only once one is used.
  if (g.ww.fu !== undefined && !(Number.isFinite(g.ww.fu) && g.ww.fu >= 0)) g.ww.fu = 0;
  // Bonus stars SPENT on hints (2026-11-02) and hints bought by kind exist only once one is bought.
  if (g.ww.sp !== undefined && !(Number.isFinite(g.ww.sp) && g.ww.sp >= 0)) g.ww.sp = 0;
  if (g.ww.by !== undefined && (!g.ww.by || typeof g.ww.by !== 'object' || Array.isArray(g.ww.by))) g.ww.by = {};
  // The hint maps (2026-10-29) exist only once a hint is used.
  // The daily puzzle's maps (2026-11-02) exist only once a daily is completed / hinted.
  for (const k of ['hint', 'esHint', 'dl', 'dh']) if (g.ww[k] !== undefined && (!g.ww[k] || typeof g.ww[k] !== 'object' || Array.isArray(g.ww[k]))) g.ww[k] = {};
}

/** Contexto (2026-09-28): one finished puzzle per record. `solved`/`hints`/`noHint`/`guesses` are
 *  additive lifetime counters (`guesses` sums the typed guesses of SOLVED puzzles only, so
 *  guesses/solved is an honest average). `fewest` is the fewest typed guesses in any solve,
 *  LOWER-is-better with 0 as the "never set" sentinel - Sudoku's bestTimeMs convention. A give-up
 *  is total.lost; it is not copied here (see ensureMs on second copies). */
function ensureCt(g) {
  if (!g.ct || typeof g.ct !== 'object') g.ct = { solved: 0, guesses: 0, hints: 0, noHint: 0, fewest: 0 };
  for (const k of ['solved', 'guesses', 'hints', 'noHint', 'fewest', 'silver', 'bronze']) if (!Number.isFinite(g.ct[k])) g.ct[k] = 0;
}

/** Contexto's medal for one solve (Matt, 2026-09-29): gold = no hints, silver = 1 hint, bronze = 2
 *  hints, 3 or more = solved with no medal (null). The ONE place this rule lives; the game's
 *  result panel imports it. Gold is stored as `ct.noHint` (it predates medals), silver and bronze
 *  as `ct.silver` / `ct.bronze`; solves with no medal are `solved - noHint - silver - bronze`. */
export function contextoMedal(hints) {
  const h = Math.max(0, hints | 0);
  return h === 0 ? 'gold' : h === 1 ? 'silver' : h === 2 ? 'bronze' : null;
}

/** ONE-TIME carry-forward of medals for solves recorded before medals existed (2026-09-29).
 *  Those solves are already in `solved`/`noHint`, but silver and bronze were not counted. The
 *  game's own save still holds each puzzle's hints, so contexto/js/ui.js counts them and hands the
 *  totals here once. Guarded by `ct.medalsV`, so it never adds twice. CAPPED at the hint solves
 *  this store actually recorded (`solved - noHint`, minus any silver/bronze already counted): the
 *  save is per DEVICE while this store is per PLAYER, and a second profile on the same phone must
 *  never be credited with medals for solves it did not record (rule 4, never fabricate). Additive
 *  only (rule 2). Returns true if it wrote. */
export function backfillContextoMedals(counts) {
  const st = loadStats();
  const g = st.games.contexto;
  ensureCt(g);
  if (g.ct.medalsV) return false;
  let room = Math.max(0, (g.ct.solved | 0) - (g.ct.noHint | 0) - (g.ct.silver | 0) - (g.ct.bronze | 0));
  const silver = Math.min(room, Math.max(0, (counts && counts.silver) | 0)); room -= silver;
  const bronze = Math.min(room, Math.max(0, (counts && counts.bronze) | 0));
  g.ct.silver += silver;
  g.ct.bronze += bronze;
  g.ct.medalsV = 1;
  st.updatedAt = new Date().toISOString();
  return persistRaw(st);
}

/** Escoba: the capture-quality counter (escobas the human made). */
function ensureEs(g) {
  if (!g.es || typeof g.es !== 'object') g.es = { escobas: 0 };
  if (!Number.isFinite(g.es.escobas)) g.es.escobas = 0;
}

/** Ball Run: the solo-difficulty-scaled counters. A run has no opponent and no loss state (only a
 *  crash or a fall ends it), so `br.runs` is the true play count and `br.bestObstacles` /
 *  `br.bestObstaclesByDiff` are the honest scoreboard (max, never decreases). Fourth-playthrough
 *  item 2: the score is obstacle rows passed, not meters (see migrateBallRunMetric for the one-time
 *  fold of any pre-existing meter-based data into brLegacyMeters). */
function ensureBr(g) {
  if (!g.br || typeof g.br !== 'object') g.br = { runs: 0, bestObstacles: 0, bestObstaclesByDiff: {} };
  if (!Number.isFinite(g.br.runs)) g.br.runs = 0;
  if (!Number.isFinite(g.br.bestObstacles)) g.br.bestObstacles = 0;
  if (!g.br.bestObstaclesByDiff || typeof g.br.bestObstaclesByDiff !== 'object') g.br.bestObstaclesByDiff = {};
  for (const d of BR_DIFFS) if (!Number.isFinite(g.br.bestObstaclesByDiff[d])) g.br.bestObstaclesByDiff[d] = 0;
}

/** Ball Run's second map, Orbital (BALLRUNMAP2ORBITALSPEC.md, Phase 1). `br` above is Classic's
 *  bucket and stays completely untouched by this - all pre-existing history IS Classic history
 *  (Orbital didn't exist before this), so there is nothing to migrate or carry forward here, only
 *  a fresh, empty, additive sibling key for the new map. Same shape as `br`, same Math.max-only
 *  discipline (THE LAW rule 2). */
function ensureBrOrbital(g) {
  if (!g.brOrbital || typeof g.brOrbital !== 'object') g.brOrbital = { runs: 0, bestObstacles: 0, bestObstaclesByDiff: {} };
  if (!Number.isFinite(g.brOrbital.runs)) g.brOrbital.runs = 0;
  if (!Number.isFinite(g.brOrbital.bestObstacles)) g.brOrbital.bestObstacles = 0;
  if (!g.brOrbital.bestObstaclesByDiff || typeof g.brOrbital.bestObstaclesByDiff !== 'object') g.brOrbital.bestObstaclesByDiff = {};
  for (const d of BR_DIFFS) if (!Number.isFinite(g.brOrbital.bestObstaclesByDiff[d])) g.brOrbital.bestObstaclesByDiff[d] = 0;
}

/** Fourth-playthrough item 2: Ball Run's recorded metric changed from bestDistance/bestByDiff
 *  (meters) to bestObstacles/bestObstaclesByDiff (obstacle rows passed) - old meter values are NOT
 *  comparable to counts and are never converted. One-time, guarded migration (same fold-once pattern
 *  as seedChinchonExtras, guard `_brMetricMigrated`): if the pre-normalize `br` was still in the OLD
 *  meter shape, it is moved VERBATIM to `brLegacyMeters` (never deleted, per this file's "never
 *  overwrite, always additive" discipline) and `br` is reset to a fresh, zeroed obstacle-count shape.
 *  Takes `preNormalizeBr` - a snapshot of `br` taken BEFORE normalize()/ensureBr ran (loadStats()
 *  clones it off `raw` first). Fifth-playthrough fix: this used to be handed `raw.games` itself, but
 *  normalize() mutates `raw` IN PLACE (`st` and `raw` are the same object reference, never cloned),
 *  and normalize() already calls ensureBr() on `st.games.ballrun` before this function ever runs - so
 *  by the time this looked at "raw", ensureBr had already stamped bestObstacles:0 /
 *  bestObstaclesByDiff:{...} onto the still-old-shaped object. The old-shape CHECK below still passed
 *  (bestDistance survives ensureBr, which only ever adds missing fields), so runs kept migrating
 *  correctly, but brLegacyMeters ended up a hybrid of the real old meter fields plus bogus zeroed
 *  count fields bolted on - not the verbatim old record this function's own contract promises. A
 *  cloned pre-normalize snapshot, taken before any mutation, is genuinely untouched. */
function migrateBallRunMetric(st, preNormalizeBr) {
  const g = st.games.ballrun;
  if (g._brMetricMigrated) return false;
  g._brMetricMigrated = true;
  const rawBr = preNormalizeBr;
  const oldShape = rawBr && typeof rawBr === 'object'
    && (Number.isFinite(rawBr.bestDistance) || (rawBr.bestByDiff && typeof rawBr.bestByDiff === 'object'));
  if (oldShape) {
    g.brLegacyMeters = rawBr;
    g.br = { runs: 0, bestObstacles: 0, bestObstaclesByDiff: {} };
  }
  return true;
}

/** Sixth-playthrough incident, the real root cause: the migration above archived the ENTIRE old
 *  `br` object, including `runs`, and reset the live counter to 0 - but `runs` is a play count,
 *  not a meter value; it was never unit-incompatible and should have carried forward. Both the
 *  Game Stats tab and the Leaderboard gate their whole Ball Run display on `br.runs > 0`, so
 *  zeroing it made a player's entire (still stored, never deleted) history invisible on every
 *  screen at once - which reads exactly like deleted data to the player. This folds the archived
 *  play count back into the live counter, once (its own guard, so devices that migrated before
 *  this fix existed are repaired on their next load, and devices migrating fresh get the same
 *  result). The meter-valued best fields stay archived in brLegacyMeters, never converted. */
function refoldBallRunLegacyRuns(st) {
  const g = st.games.ballrun;
  if (g._brRunsRefolded) return false;
  g._brRunsRefolded = true;
  const legacy = g.brLegacyMeters;
  if (legacy && typeof legacy === 'object' && (legacy.runs | 0) > 0) {
    ensureBr(g);
    g.br.runs += legacy.runs | 0;
  }
  return true;
}

/** Snake: the solo-run counters, Ball Run's proven shape (a run has no opponent and no loss
 *  state — it ends in a crash — so `sn.runs` is the true play count and the length bests are
 *  the scoreboard, Math.max only, per THE LAW rule 2). `bestLen` is the snake's LENGTH (start 3
 *  + food eaten) — the iconic "how long did it get" number. `bestLen`/`bestLenByDiff`/`runs`
 *  stay the combined-across-modes totals forever (rule 1: whatever already reads them keeps
 *  working). `bestLenByWalls`/`bestLenByDiffWalls`/`runsByWalls` (2026-07-28, the walls-mode
 *  leaderboard split) are the SAME numbers again, bucketed by `'on'|'off'` — additive fields
 *  alongside the originals, never replacing them. */
function ensureSn(g) {
  if (!g.sn || typeof g.sn !== 'object') g.sn = { runs: 0, bestLen: 0, bestLenByDiff: {} };
  if (!Number.isFinite(g.sn.runs)) g.sn.runs = 0;
  if (!Number.isFinite(g.sn.bestLen)) g.sn.bestLen = 0;
  if (!g.sn.bestLenByDiff || typeof g.sn.bestLenByDiff !== 'object') g.sn.bestLenByDiff = {};
  for (const d of SN_DIFFS) if (!Number.isFinite(g.sn.bestLenByDiff[d])) g.sn.bestLenByDiff[d] = 0;
  if (!g.sn.bestLenByWalls || typeof g.sn.bestLenByWalls !== 'object') g.sn.bestLenByWalls = { on: 0, off: 0 };
  for (const w of SN_WALLS) if (!Number.isFinite(g.sn.bestLenByWalls[w])) g.sn.bestLenByWalls[w] = 0;
  if (!g.sn.bestLenByDiffWalls || typeof g.sn.bestLenByDiffWalls !== 'object') g.sn.bestLenByDiffWalls = { on: {}, off: {} };
  for (const w of SN_WALLS) {
    if (!g.sn.bestLenByDiffWalls[w] || typeof g.sn.bestLenByDiffWalls[w] !== 'object') g.sn.bestLenByDiffWalls[w] = {};
    for (const d of SN_DIFFS) if (!Number.isFinite(g.sn.bestLenByDiffWalls[w][d])) g.sn.bestLenByDiffWalls[w][d] = 0;
  }
  if (!g.sn.runsByWalls || typeof g.sn.runsByWalls !== 'object') g.sn.runsByWalls = { on: 0, off: 0 };
  for (const w of SN_WALLS) if (!Number.isFinite(g.sn.runsByWalls[w])) g.sn.runsByWalls[w] = 0;
}

/** One-time seed (2026-07-28, Snake walls-mode leaderboard split). Every run recorded before this
 *  milestone carries no `walls` tag at all — Matt's explicit call is to treat that entire history
 *  as Walls off (a policy decision, not a recovered fact, the same footing as the Ana/Natalia date
 *  rule in js/CLAUDE.md), so it seeds the off-bucket from the legacy `bestLen`/`bestLenByDiff`/
 *  `runs` ONCE. The legacy fields themselves are never touched by this (THE LAW rule 5) and keep
 *  being updated by every future run regardless of mode, so anything still reading them (My Stats'
 *  combined tallies, the leaderboard's "Longest snake" texture chip) stays correct. Guarded so it
 *  can never re-run and clobber a real Walls-on score with a stale legacy value. */
function seedSnWallsLegacy(g) {
  if (g._snWallsSeeded) return false;
  g._snWallsSeeded = true;
  const sn = g.sn;
  sn.bestLenByWalls.off = Math.max(sn.bestLenByWalls.off | 0, sn.bestLen | 0);
  for (const d of SN_DIFFS) {
    sn.bestLenByDiffWalls.off[d] = Math.max(sn.bestLenByDiffWalls.off[d] | 0, sn.bestLenByDiff[d] | 0);
  }
  sn.runsByWalls.off += sn.runs | 0;
  return true;
}

/** Tic Tac Toe: the per-variant W/L/Tie counters. Draw-heavy by design (Pro
 *  Classic is unbeatable, see tic-tac-toe/js/ai.js), so `tied` is tracked
 *  explicitly here rather than left to be derived, unlike `total`/`byDiff`. */
function ensureTt(g) {
  if (!g.tt || typeof g.tt !== 'object') g.tt = {};
  for (const v of ['classic', 'ultimate']) {
    if (!g.tt[v] || typeof g.tt[v] !== 'object') g.tt[v] = { played: 0, won: 0, lost: 0, tied: 0 };
    for (const k of ['played', 'won', 'lost', 'tied']) if (!Number.isFinite(g.tt[v][k])) g.tt[v][k] = 0;
  }
}

/** Dots and Boxes: the per-match W/L/Tie counters plus the human's cumulative box
 *  count and best single-turn chain. Medium (4x4) can end 8-8, so `tied` is tracked
 *  explicitly here, same reasoning as ensureTt above. */
function ensureDb(g) {
  if (!g.db || typeof g.db !== 'object') g.db = { played: 0, won: 0, lost: 0, tied: 0, boxes: 0, bestChain: 0 };
  for (const k of ['played', 'won', 'lost', 'tied', 'boxes', 'bestChain']) if (!Number.isFinite(g.db[k])) g.db[k] = 0;
}

/** Boggle: the per-round W/L/Tie counters plus the human's cumulative found-word
 *  count and two bests (highest score, longest word). Scored against the AI's own
 *  found-word total, so it CAN tie -- `tied` is tracked explicitly, same reasoning
 *  as ensureTt/ensureDb above. */
function ensureBg(g) {
  if (!g.bg || typeof g.bg !== 'object') g.bg = { played: 0, won: 0, lost: 0, tied: 0, words: 0, bestScore: 0, longestWord: { word: '', len: 0 } };
  for (const k of ['played', 'won', 'lost', 'tied', 'words', 'bestScore']) if (!Number.isFinite(g.bg[k])) g.bg[k] = 0;
  if (!g.bg.longestWord || typeof g.bg.longestWord !== 'object') g.bg.longestWord = { word: '', len: 0 };
  if (typeof g.bg.longestWord.word !== 'string') g.bg.longestWord.word = '';
  if (!Number.isFinite(g.bg.longestWord.len)) g.bg.longestWord.len = 0;
}

/** Yahtzee: the per-match W/L/Tie counters plus the human's cumulative Yahtzee count
 *  and best single-game total. A 13-round match is scored against an opponent's
 *  total, so it CAN tie -- `tied` is tracked explicitly, same reasoning as
 *  ensureTt/ensureDb/ensureBg above. */
function ensureYz(g) {
  if (!g.yz || typeof g.yz !== 'object') g.yz = { played: 0, won: 0, lost: 0, tied: 0, yahtzees: 0, bestScore: 0 };
  for (const k of ['played', 'won', 'lost', 'tied', 'yahtzees', 'bestScore']) if (!Number.isFinite(g.yz[k])) g.yz[k] = 0;
}

/** Dominoes: the per-match W/L/Tie counters plus the human's cumulative rounds and points and
 *  their best single round. Every round end pays BOTH players the pips left in the opponent's
 *  hand, so both totals can cross the target in the same settle and the match can end level --
 *  `tied` is tracked explicitly, same reasoning as ensureTt/ensureDb/ensureBg/ensureYz above.
 *  `bestRound` is Math.max only (THE LAW rule 2). */
function ensureDm(g) {
  if (!g.dm || typeof g.dm !== 'object') g.dm = { played: 0, won: 0, lost: 0, tied: 0, rounds: 0, bestRound: 0, points: 0 };
  for (const k of ['played', 'won', 'lost', 'tied', 'rounds', 'bestRound', 'points']) if (!Number.isFinite(g.dm[k])) g.dm[k] = 0;
}

/** Hill Climb: a solo, distance-scored driving run. Same shape family as Ball Run's `br` and
 *  Snake's `sn` — a run has no opponent and no loss axis (it ends in a crash or an empty tank),
 *  so `hc.runs` is the true play count and the distance bests are the scoreboard.
 *    bestDistance / bestDistanceByStage   furthest meters, overall and per stage. Math.max ONLY
 *                                         (THE LAW rule 2), same discipline as every other best.
 *    coins / flips                        lifetime totals, pure counters, additive forever. These
 *                                         are the EARNED history; the spendable wallet balance
 *                                         lives only in hill-climb's own save (see its store.js),
 *                                         never here, precisely so nothing that can go DOWN is
 *                                         ever written into the shared store.
 *    bestCoins                            best single-run coin haul, Math.max. */
function ensureHc(g) {
  if (!g.hc || typeof g.hc !== 'object') g.hc = { runs: 0, bestDistance: 0, bestDistanceByStage: {}, coins: 0, bestCoins: 0, flips: 0 };
  for (const k of ['runs', 'bestDistance', 'coins', 'bestCoins', 'flips']) {
    if (!Number.isFinite(g.hc[k])) g.hc[k] = 0;
  }
  if (!g.hc.bestDistanceByStage || typeof g.hc.bestDistanceByStage !== 'object') g.hc.bestDistanceByStage = {};
  for (const s of HC_STAGES) if (!Number.isFinite(g.hc.bestDistanceByStage[s])) g.hc.bestDistanceByStage[s] = 0;
}

/** Battleship: W/L counters plus shots/hits/ships-sunk and two bests. This game has NO DRAW
 *  (root CLAUDE.md, section 3: the first fleet fully sunk loses, and only one side's fleet can
 *  finish being sunk on any single shot), so there is deliberately no `tied` field here -- do not
 *  add one; a later session "fixing" its omission would be fixing a bug that isn't one.
 *
 *  `fewestShotsWin` is the repo's FIRST best that improves by going DOWN (every other best in
 *  this file is Math.max). `0` is an unset sentinel meaning "no win recorded yet", never "zero
 *  shots" -- a real win always takes at least one shot. Handled explicitly here AND at the
 *  aggregation site (js/players-agg.js): a naive `Math.min(dst, src)` there would latch every
 *  player at 0 the moment a device with no wins syncs. `bestAccuracy` is a percentage 0-100,
 *  Math.max, and only updated here (recordBattleship is only ever called on a FINISHED game), so
 *  a quit game can never mint a fake accuracy. */
function ensureBs(g) {
  if (!g.bs || typeof g.bs !== 'object') g.bs = { played: 0, won: 0, lost: 0, shots: 0, hits: 0, sunk: 0, bestAccuracy: 0, fewestShotsWin: 0 };
  for (const k of ['played', 'won', 'lost', 'shots', 'hits', 'sunk', 'bestAccuracy', 'fewestShotsWin']) {
    if (!Number.isFinite(g.bs[k])) g.bs[k] = 0;
  }
}

/** Skeeball: W/L/T counters plus the things a skeeball player actually brags about -- the best
 *  single game, the best single throw, and how many times they have found a 100 cup or the 50.
 *  `tied` is explicit rather than derived (two totals can genuinely land equal), matching
 *  tt/db/bg/yz/dm. `balls` and `points` are LIFETIME counters and only ever add; `bestGame` and
 *  `bestThrow` are Math.max only (THE LAW rule 2). `points` is the lifetime total the player has
 *  scored across every game, which is why it is not derivable from bestGame and gets its own
 *  counter rather than being recomputed. */
function ensureSk(g) {
  if (!g.sk || typeof g.sk !== 'object') g.sk = { played: 0, won: 0, lost: 0, tied: 0, balls: 0, points: 0, bestGame: 0, bestThrow: 0, hundreds: 0, fifties: 0 };
  for (const k of ['played', 'won', 'lost', 'tied', 'balls', 'points', 'bestGame', 'bestThrow', 'hundreds', 'fifties']) {
    if (!Number.isFinite(g.sk[k])) g.sk[k] = 0;
  }
  // Added 2026-08-20 for the unlock goal "land a ball in every point value", and ADDITIVE in the
  // same way `boards`/`unlocked` were: absent on any device that has not played since, defaulted
  // to 0 here, only ever incremented. The 50s and 100s were already counted; these four complete
  // the set so the goal can be answered honestly rather than inferred.
  for (const k of ['tens', 'twenties', 'thirties', 'forties']) {
    if (!Number.isFinite(g.sk[k])) g.sk[k] = 0;
  }
  // Added 2026-08-22 for POPONGO's "all four colors in one game" objective (skeeball/js/goals.js):
  // how many racks have landed every scoring color at least once. ADDITIVE like the block above -
  // absent on any device that has not played since, defaulted to 0 here, only ever incremented.
  if (!Number.isFinite(g.sk.colorSweeps)) g.sk.colorSweeps = 0;
  // Added 2026-08-26 for HOT SHOT: RUNAWAY's first objective (skeeball/js/goals.js): how many
  // balls have been landed in that machine's top-row basket WHILE IT WAS SWEEPING. ADDITIVE in
  // exactly the same way as colorSweeps above - absent on any device that has not played since,
  // defaulted to 0 here, only ever incremented. It exists because that machine's rack opens with
  // two STILL 100s, so a bestThrow of 100 no longer proves the moving one was ever caught.
  if (!Number.isFinite(g.sk.runaways)) g.sk.runaways = 0;
  // Added 2026-08-11 with the boards rework, both ADDITIVE and both still absent on any device
  // that has not played since: `boards` is per-machine records (see js/arcade-scores.js, which
  // owns their shape and the date-keyed daily map), `unlocked` is which machines are open.
  if (!g.sk.boards || typeof g.sk.boards !== 'object') g.sk.boards = {};
  if (!g.sk.unlocked || typeof g.sk.unlocked !== 'object') g.sk.unlocked = {};
  // Added 2026-08-24: racks thrown on a machine the admin page has set to TESTING. They are KEPT
  // (Matt's call: "record, but never count") and they are kept HERE, in their own branch, so that
  // no counter above can ever be reached by them - not played, not points, not a best, not an
  // unlock, not a goal, not the leaderboard. Same per-board shape as `boards` so js/arcade-scores.js
  // records and merges them with the same functions, and My Stats shows them on their own labelled
  // row (stored-but-never-shown would be THE LAW rule 1 all over again).
  //
  // WHY THIS EXISTS: tuning a machine used to write straight into everybody's real record, and
  // twice - THE CLASSIC and BASKET FEVER - a half-tuned board handed out scores nobody could have
  // thrown on the finished one. Those scores then had to be chased out of Firebase by hand. A
  // machine in testing now cannot contaminate a single number to begin with.
  if (!g.sk.practice || typeof g.sk.practice !== 'object') g.sk.practice = {};
  if (!g.sk.practice.boards || typeof g.sk.practice.boards !== 'object') g.sk.practice.boards = {};
}

/** Golf: rounds/holes/strokes are lifetime counters and only ever add; `points` is the lifetime
 *  Modified Stableford total (can go negative, so it is never clamped to Math.max like a "best").
 *  `birdies`/`eagles`/`aces` add. `longestDriveYd` is Math.max only (THE LAW rule 2).
 *  `bestRoundByCourse` is a `{courseId: strokes}` map, Math.min per key (fewer strokes is
 *  better) - this repo's first per-key-Math.min map; see js/players-agg.js's merge branch for
 *  why a naive Math.min needs the same non-zero-sentinel guard js/game-stats.js already uses
 *  for Battleship's fewestShotsWin (a course never played has no entry at all, never a 0). */
function ensureGf(g) {
  if (!g.gf || typeof g.gf !== 'object') g.gf = {
    rounds: 0, holes: 0, strokes: 0, points: 0,
    birdies: 0, eagles: 0, aces: 0, longestDriveYd: 0, bestRoundByCourse: {}
  };
  for (const k of ['rounds', 'holes', 'strokes', 'points', 'birdies', 'eagles', 'aces', 'longestDriveYd'])
    if (!Number.isFinite(g.gf[k])) g.gf[k] = 0;
  if (!g.gf.bestRoundByCourse || typeof g.gf.bestRoundByCourse !== 'object') g.gf.bestRoundByCourse = {};
  // Added Part 8 (§14): rounds played on a course the admin page has set to TESTING. Mirrors
  // sk.practice exactly - a parallel, courseId-keyed bucket, additive, kept, reachable by no
  // counter/best/leaderboard/GAME_META row. Absent on any device that has not played a testing
  // course since, defaulted to {} here, same as sk.practice's own arrival.
  if (!g.gf.practice || typeof g.gf.practice !== 'object') g.gf.practice = {};
  // Added 2026-09-05 (Matt: "we'll have individual hole records"). Keyed `<courseId>:<holeNumber>`
  // by golf/js/rounds.js's `holeKey`, value = fewest strokes ever taken on that hole, Math.min.
  // ADDITIVE and never merged with bestRoundByCourse: a hole score and a round score are not the
  // same measurement (THE LAW rule 4), and they sit in separate keys so nothing can compare them.
  // Absent on any device that has not played golf since, defaulted to {} here, exactly as
  // gf.practice arrived.
  if (!g.gf.bestHole || typeof g.gf.bestHole !== 'object') g.gf.bestHole = {};
}

/** Fold a `{ '<courseId>:<n>': strokes }` map into gf.bestHole, keeping the lower of each. */
function bumpHoleBests(g, map) {
  if (!map || typeof map !== 'object') return;
  ensureGf(g);
  for (const [k, v] of Object.entries(map)) {
    if (!Number.isFinite(v) || v <= 0) continue;
    const prev = g.gf.bestHole[k];
    g.gf.bestHole[k] = Number.isFinite(prev) ? Math.min(prev, v) : v;
    // When a hole in one was FIRST made, for its badge (2026-12-22, js/golf-aces.js). Written once per hole, never moved.
    if (v === 1 && prev !== 1) {
      if (!g.gf.aceAt || typeof g.gf.aceAt !== 'object') g.gf.aceAt = {};
      if (!g.gf.aceAt[k]) g.gf.aceAt[k] = playNow();
    }
  }
}

/** Baseball: career-mode counters (phase 0 - no game yet, see BB-0-phase-0-handoff.md and its
 *  "final bb key list" amendment, 2026-09-12, which took this from 28 keys to 42). Integer
 *  counters are additive lifetime totals; `bestRunsGame`/`bestStrikeoutsPitchedGame`/
 *  `bestWinStreak` are Math.max only (THE LAW rule 2); `bestLeague` is the furthest ladder rung
 *  (1-5) any career has reached, `bestTrophyByLeague` the best trophy earned per league, both
 *  Math.max; `hand` is a one-tap preference written once (see setBaseballHand, never THE LAW's
 *  subject); `history` holds one row per FINISHED career, keyed by careerId, and is never pruned
 *  (rule 5) - the full career document lives under `careers/<CODE>/baseball/history/<careerId>`
 *  in Firebase (js/career-store.js), this row is only the leaderboard/My-Stats-facing summary
 *  written by recordBaseballCareerFinished.
 *
 *  Six facts pinned here rather than re-derived by a later session:
 *  - `atBats` is plate appearances minus `walksDrawn` minus `sacFlies` minus `sacBunts`.
 *  - `runsScored` is the player's OWN team; `runsAllowed` is the opponent's.
 *  - `seasons` increments when a season RESOLVES: after the championship game, or when the
 *    regular season ends with no playoff place. A missed playoff season still counts.
 *  - `forfeits` is a breakout of `total.lost` (bumpTotals already counts a forfeit as a loss);
 *    it exists so "how many of my losses were forfeits" doesn't need a second store to answer.
 *  - `careersFinished` equals the number of `history` rows, and `bestLeague` is derivable from
 *    `byDiff`. **Both are kept as stored and never recomputed from those sources - do not add a
 *    third copy that has to agree with two others.**
 *  - `bronzes`/`silvers`/`golds` count TROPHIES WON, additively, because `bestTrophyByLeague` is
 *    a Math.max PER LEAGUE and loses every repeat (winning bronze in Minors twice only ever shows
 *    once there). Missed-playoff seasons = `seasons` minus `(bronzes + silvers + golds)`. */
function ensureBb(g) { if (!g.bb || typeof g.bb !== 'object') g.bb = {
  careersStarted: 0, careersFinished: 0, seasons: 0, forfeits: 0, wsTitles: 0, perfectSeasons: 0,
  hits: 0, doubles: 0, triples: 0, homers: 0, atBats: 0, runsScored: 0, walksDrawn: 0,
  runsAllowed: 0, hitsAllowed: 0, walksIssued: 0, inningsPitchedOuts: 0,
  strikeoutsBatting: 0, strikeoutsPitched: 0,
  sacFlies: 0, sacBunts: 0, rbi: 0, stolenBases: 0, caughtStealing: 0, pickoffs: 0, homersAllowed: 0,
  bronzes: 0, silvers: 0, golds: 0,
  shutouts: 0, walkoffWins: 0, extraInningGames: 0,
  noHitters: 0, perfectGames: 0, grandSlams: 0,
  bestRunsGame: 0, bestStrikeoutsPitchedGame: 0, bestWinStreak: 0,
  bestLeague: 0, bestTrophyByLeague: {}, hand: null, history: {},
};
  for (const k of ['careersStarted', 'careersFinished', 'seasons', 'forfeits', 'wsTitles', 'perfectSeasons',
    'hits', 'doubles', 'triples', 'homers', 'atBats', 'runsScored', 'walksDrawn',
    'runsAllowed', 'hitsAllowed', 'walksIssued', 'inningsPitchedOuts',
    'strikeoutsBatting', 'strikeoutsPitched',
    'sacFlies', 'sacBunts', 'rbi', 'stolenBases', 'caughtStealing', 'pickoffs', 'homersAllowed',
    'bronzes', 'silvers', 'golds',
    'shutouts', 'walkoffWins', 'extraInningGames',
    'noHitters', 'perfectGames', 'grandSlams',
    'bestRunsGame', 'bestStrikeoutsPitchedGame', 'bestWinStreak', 'bestLeague']) {
    if (!Number.isFinite(g.bb[k])) g.bb[k] = 0;
  }
  if (!g.bb.bestTrophyByLeague || typeof g.bb.bestTrophyByLeague !== 'object') g.bb.bestTrophyByLeague = {};
  for (const lg of BB_LEAGUES) if (!Number.isFinite(g.bb.bestTrophyByLeague[lg])) g.bb.bestTrophyByLeague[lg] = 0;
  if (g.bb.hand !== null && (typeof g.bb.hand !== 'object' || BB_HANDS.indexOf(g.bb.hand.v) < 0)) g.bb.hand = null;
  if (!g.bb.history || typeof g.bb.history !== 'object') g.bb.history = {};
}

// Every additive lifetime counter EXCEPT bronzes/silvers/golds, which are derived from `extras.trophy`
// (see applyBaseball) rather than accepted as a generic named field - a caller cannot hand them a
// number directly, only earn them through a trophy result.
const BB_ADDITIVE_KEYS = ['careersStarted', 'careersFinished', 'seasons', 'forfeits', 'wsTitles', 'perfectSeasons',
  'hits', 'doubles', 'triples', 'homers', 'atBats', 'runsScored', 'walksDrawn',
  'runsAllowed', 'hitsAllowed', 'walksIssued', 'inningsPitchedOuts',
  'strikeoutsBatting', 'strikeoutsPitched',
  'sacFlies', 'sacBunts', 'rbi', 'stolenBases', 'caughtStealing', 'pickoffs', 'homersAllowed',
  'shutouts', 'walkoffWins', 'extraInningGames',
  'noHitters', 'perfectGames', 'grandSlams'];

/** Fold one game's worth of `extras` into `g.bb`, additive counters plus the Math.max bests and
 *  the league/trophy bests. Shared by recordBaseball and the pending-results replay so the two
 *  paths cannot drift apart (same reasoning as bumpTotals). `bronzes`/`silvers`/`golds` are
 *  written HERE, on the same call that raises `bestTrophyByLeague`, rather than accepted as a
 *  generic extras field - see BB_ADDITIVE_KEYS's comment and ensureBb's header. */
function applyBaseball(g, league, extras) {
  ensureBb(g);
  const e = extras || {};
  for (const k of BB_ADDITIVE_KEYS) g.bb[k] += Math.max(0, e[k] | 0);
  g.bb.bestRunsGame = Math.max(g.bb.bestRunsGame | 0, e.runsThisGame | 0);
  g.bb.bestStrikeoutsPitchedGame = Math.max(g.bb.bestStrikeoutsPitchedGame | 0, e.strikeoutsPitchedThisGame | 0);
  g.bb.bestWinStreak = Math.max(g.bb.bestWinStreak | 0, e.winStreak | 0);
  const leagueIdx = BB_LEAGUES.indexOf(league);
  if (leagueIdx >= 0) {
    g.bb.bestLeague = Math.max(g.bb.bestLeague | 0, leagueIdx + 1);
    if (Number.isFinite(e.trophy) && e.trophy > 0) {
      g.bb.bestTrophyByLeague[league] = Math.max(g.bb.bestTrophyByLeague[league] | 0, e.trophy | 0);
      if (e.trophy === BB_TROPHY_BRONZE) g.bb.bronzes += 1;
      else if (e.trophy === BB_TROPHY_SILVER) g.bb.silvers += 1;
      else if (e.trophy === BB_TROPHY_GOLD) g.bb.golds += 1;
    }
  }
}

/** Fill any missing structure so the rest of the code can assume a full shape. */
function normalize(raw) {
  const st = (raw && typeof raw === 'object') ? raw : {};
  st.version = st.version || 1;
  if (!st.games || typeof st.games !== 'object') st.games = {};
  for (const k of GAMES) {
    const g = st.games[k] || (st.games[k] = {});
    if (!g.total) g.total = bucket();
    if (!g.byDiff || typeof g.byDiff !== 'object') g.byDiff = {};
  }
  ensureGrid(st.games.connect4);
  ensureCc(st.games.chinchon);
  ensureNb(st.games.nutsbolts);
  ensureSd(st.games.sudoku);
  ensureEs(st.games.escoba);
  ensureBr(st.games.ballrun);
  ensureBrOrbital(st.games.ballrun);
  ensureTt(st.games.tictactoe);
  ensureDb(st.games.dotsboxes);
  ensureBg(st.games.boggle);
  ensureYz(st.games.yahtzee);
  ensureDm(st.games.dominoes);
  ensureSn(st.games.snake);
  ensureHc(st.games.hillclimb);
  ensureBs(st.games.battleship);
  ensureSk(st.games.skeeball);
  ensureGf(st.games.golf);
  ensureBb(st.games.baseball);
  ensureMs(st.games.minesweeper);
  ensureCt(st.games.contexto);
  ensureWo(st.games.wayout);
  ensureGl(st.games.gridlock);
  ensureWw(st.games.wordweaver);
  ensureBz(st.games.brickblitz);
  ensureTw(st.games.tower);
  ensureWl(st.games.wordladder);
  ensureHb(st.games.holdem);
  ensureAh(st.games.airhockey);
  ensureCp(st.games.cuppong);
  ensureHs(st.games.holdem);
  return st;
}

/** Additively bump a game's total + per-difficulty bucket for one finished game. */
function bumpTotals(g, d, won) {
  if (!g.byDiff[d]) g.byDiff[d] = bucket();
  g.total.played += 1; g.byDiff[d].played += 1;
  if (won === true) { g.total.won += 1; g.byDiff[d].won += 1; }
  else if (won === false) { g.total.lost += 1; g.byDiff[d].lost += 1; }
  noteMode(g, won, d);
  // A CHALLENGE result (withChallengeMatch below) notes WHICH match this 'mp' count was, in the
  // same write as the count itself, so the two can never disagree (2026-10-29).
  if (_mpMatch && !_mpMatch.noted && d === 'mp') {
    if (!g.mpIds || typeof g.mpIds !== 'object' || Array.isArray(g.mpIds)) g.mpIds = {};
    if (!g.mpIds[_mpMatch.id]) g.mpIds[_mpMatch.id] = won === true ? 'w' : won === false ? 'l' : 'd';
    // ...and its mode (2026-10-30), so a later per-mode board can take a duplicate copy out too.
    if (_mode && _mode.key) {
      if (!g.mpModes || typeof g.mpModes !== 'object' || Array.isArray(g.mpModes)) g.mpModes = {};
      if (!g.mpModes[_mpMatch.id]) g.mpModes[_mpMatch.id] = _mode.key;
    }
    _mpMatch.noted = true;
  }
}

// --- WHICH MODE a game was (2026-10-30, Matt: "they MUST be recorded for posterity") -----------------
// Until this day most games kept only a difficulty bucket: Darts never said Cricket or 301, Pool never
// said 8-ball or 9-ball, a shorter match was folded one tier down, and an online match said only 'mp'.
// That lost what game was actually played (THE LAW). Now a game wraps its recorder in withMode(), and
// the same write that bumps `byDiff` also bumps
//     games.<id>.byMode[<mode key>][<difficulty chosen>] = { played, won, lost }
// where the mode key is every option that defines the game ('kind=301|legs=3', sorted by name) and the
// difficulty is the one the player PICKED (`byDiff` keeps the bucket the game counted it under).
// ADDITIVE ONLY: a new field, counters only grow, `byDiff`/`total` untouched (rules 2 and 5). Games
// from before this carry no mode and cannot be given one (rule 4). The play log gets the key too (`m`).
const MODE_PART_RE = /[^A-Za-z0-9_-]/g;
/** A mode object ({kind: '301', legs: 3}) as a stable Firebase-safe key, or '' for nothing usable. */
export function modeKey(mode) {
  if (!mode || typeof mode !== 'object') return '';
  const parts = [];
  for (const k of Object.keys(mode).sort()) {
    const v = mode[k];
    if (v == null || v === '' || typeof v === 'object' || typeof v === 'function') continue;
    const kk = String(k).replace(MODE_PART_RE, '').slice(0, 16);
    const vv = String(v).replace(MODE_PART_RE, '').slice(0, 24);
    if (kk && vv) parts.push(kk + '=' + vv);
  }
  return parts.join('|').slice(0, 120);
}
let _mode = null;
// --- EVERY result is moded, or it says so (2026-11-02, Matt: "it is IMPERATIVE that ALL game data is
// logged ... FIX THIS PERMANENTLY"). Filler and Mancala recorded no mode for days because the static
// check only read a list of files. Now tools/test-game-modes.mjs scans every file, AND at run time a
// result recorder reached outside withMode still counts exactly as before (never lost), is filed under
// the mode key '?' (`byMode['?'][<counted diff>]`), logs loudly and marks its play log entry `m: '?'`.
// Recorders that are not a game's result (a hint, a bankroll line, the head-to-head side count) carry
// no mode; tools/scan-game-modes.mjs AUX lists the same names with the reason for each.
export const NO_MODE = '?';
const NOT_A_RESULT = new Set([
  'recordHeadToHead', 'recordGridlockHint', 'recordWordWeaverFreeLost', 'recordWordWeaverFreeHint',
  'recordWordWeaverHint', 'recordWordWeaverDailyHint', 'recordWordWeaverBuy', 'recordWordLadderHint', 'recordHoldemBank', 'recordHoldemHand',
  'recordBaseballCareerStarted', 'recordBaseballCareerFinished', 'recordLiveResult', 'quitLoss',
  'noteWayOutSlips', 'recordSpellingBeeGenius',
]);
let _bare = null;
// --- PER-MATCH DETAIL (2026-11-02): `withMode(mode, diff, record, { detail: {...} })` (also inside a
// modeTag's score). Counters (non-negative numbers, true = 1) are ADDED into `games.<id>.dt.<key>`;
// string facts count their value, `games.<id>.dt.<key>.<value> += 1`; `dt._n` counts the results that
// carried detail (the denominator: detail exists only from this day on). Additive only; a negative,
// NaN or oversized value is ignored, never stored. The play log entry carries the detail too (`d`).
// js/players-agg.js sums `dt` across a person's devices.
const DT_MAX_KEYS = 24;
/** A detail object cleaned for storage: { c: {key: n}, f: {key: 'value'} } or null. */
export function cleanDetail(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const c = {}, f = {};
  let n = 0;
  for (const k0 of Object.keys(detail)) {
    if (n >= DT_MAX_KEYS) break;
    const k = String(k0).replace(MODE_PART_RE, '').slice(0, 16);
    if (!k || k === '_n') continue;
    const v = detail[k0];
    if (typeof v === 'boolean') { c[k] = v ? 1 : 0; n++; }
    else if (typeof v === 'number') { if (Number.isFinite(v) && v >= 0 && v <= 1e9) { c[k] = Math.floor(v); n++; } }
    else if (typeof v === 'string') { const s = v.replace(MODE_PART_RE, '').slice(0, 24); if (s) { f[k] = s; n++; } }
  }
  return n ? { c, f } : null;
}
function noteDetail(g, dt) {
  try {
    if (!g.dt || typeof g.dt !== 'object' || Array.isArray(g.dt)) g.dt = {};
    const t = g.dt;
    t._n = Math.max(0, +t._n || 0) + 1;
    for (const k of Object.keys(dt.c)) {
      if (t[k] != null && typeof t[k] !== 'number') { console.error('[game-stats] detail key is a fact, not a counter:', k); continue; }
      t[k] = Math.max(0, +t[k] || 0) + dt.c[k];
    }
    for (const k of Object.keys(dt.f)) {
      if (t[k] != null && (typeof t[k] !== 'object' || Array.isArray(t[k]))) { console.error('[game-stats] detail key is a counter, not a fact:', k); continue; }
      const m = t[k] || (t[k] = {});
      m[dt.f[k]] = Math.max(0, +m[dt.f[k]] || 0) + 1;
    }
  } catch (err) { console.error('[game-stats] detail not noted', err); }
}
/** Run `record` (the game's own recorder) noting the game's mode with the count it adds. `mode` is a
 *  flat object of every option that defines the game; `diff` the difficulty the player chose ('mp'
 *  online). `score` (optional): `{ hi: n }` a higher-is-better best, `{ lo: n }` lower-is-better (a
 *  time), kept per mode as `hi` (Math.max) / `lo` (Math.min of nonzero), and/or `{ detail: {...} }`
 *  the match's own numbers and facts (see cleanDetail). Returns whatever `record` returns. Never throws
 *  for a bad mode: the result still counts. A mode with no usable option is key '-' (declared, none).
 *
 *  THUNKS (2026-11-02): `mode`, `diff`, `score` and `score.detail` may each be a FUNCTION returning the
 *  value, and every call site passes them that way (tools/scan-game-modes.mjs fails any other shape).
 *  They are evaluated HERE, inside a try: a mode that throws records the result under '?', a detail that
 *  throws records it with no detail, and the play log says which (`d: {"_err": ...}`). A result never
 *  depends on mode or detail code succeeding (THE LAW: before this an argument that threw at the call
 *  site skipped the record call itself). A mode that is null/undefined (not given) is also '?'. */
function resolveMode(mode) {
  if (mode === NO_MODE) return { key: NO_MODE, err: null };
  let m = mode;
  try { if (typeof m === 'function') m = m(); } catch (err) { console.error('[game-stats] the MODE threw; the result is recorded under \'?\'', err); return { key: NO_MODE, err: 'mode' }; }
  if (m == null || typeof m !== 'object') return { key: NO_MODE, err: null };
  let key = '';
  try { key = modeKey(m); } catch (err) { console.error('[game-stats] the MODE could not be read; the result is recorded under \'?\'', err); return { key: NO_MODE, err: 'mode' }; }
  return { key: key || '-', err: null, m };
}
function resolveScore(score) {
  let s = score;
  try { if (typeof s === 'function') s = s(); } catch (err) { console.error('[game-stats] the score/detail threw; the result is recorded without it', err); return { s: null, dt: null, err: 'score' }; }
  if (!s || typeof s !== 'object') return { s: null, dt: null, err: null };
  let detail = s.detail, err = null;
  try { if (typeof detail === 'function') detail = detail(); } catch (e) { console.error('[game-stats] the DETAIL threw; the result is recorded without it', e); detail = null; err = 'detail'; }
  let dt = null;
  try { dt = cleanDetail(detail); } catch (e) { console.error('[game-stats] the DETAIL could not be read; the result is recorded without it', e); dt = null; err = 'detail'; }
  // `log` (2026-11-16, Matt: "ALL data from ALL games played should be recorded ... somewhere that only I
  // can see"): ANY data (lists, boards, every shot), sent ONLY to the admin play log as `x` (privateLog),
  // never into the stats store, players/ or the board. `hi`/`lo` ride along so the log has the score too.
  let xLog = null;
  try { xLog = privateLog(s.log, { hi: s.hi, lo: s.lo }); } catch (e) { console.error('[game-stats] the LOG could not be read; recorded without it', e); err = err || 'log'; }
  return { s: { hi: s.hi, lo: s.lo }, dt, xLog, err };
}
/** A play's private data as JSON for the play log's `x` (at most X_MAX characters; a longer one keeps its
 *  first X_MAX and says `_cut`). `extra` = score numbers added in front. null when there is nothing. */
export const X_MAX = 20000;
export function privateLog(log, extra) {
  let v = log;
  if (typeof v === 'function') v = v();
  const o = {};
  if (extra && typeof extra === 'object') for (const k of Object.keys(extra)) if (extra[k] != null) o[k] = extra[k];
  if (v != null) { if (typeof v === 'object' && !Array.isArray(v)) Object.assign(o, v); else o.data = v; }
  if (!Object.keys(o).length) return null;
  const j = JSON.stringify(o);
  return j.length <= X_MAX ? j : JSON.stringify({ _cut: j.length, part: j.slice(0, X_MAX - 60) });
}
/** PRIVATE DATA WITH NO RESULT (2026-11-16): a play that counts for nothing (pass and play, practice,
 *  a game abandoned) or a play's own extra lines (every throw, every move), sent ONLY to the admin play
 *  log: `{ g: gameId, e: what (<= 12 chars), m: mode, k: key (<= 40), x: JSON }`. Never a stat, never
 *  read back, never throws. Returns the entry's id or null. */
export function logPlayData(gameId, what, data, opts = {}) {
  try {
    let m = null;
    try { const md = opts.mode == null ? null : resolveMode(opts.mode); m = md ? md.key + '@' + (String(opts.diff == null ? '' : opts.diff).replace(MODE_PART_RE, '').slice(0, 24) || '-') : null; } catch { m = null; }
    const x = privateLog(data, null);
    return appendPlayLog(activeCode(), { g: gameId, e: String(what || 'data').slice(0, 12), k: opts.key == null ? null : String(opts.key).slice(0, 40), m, x });
  } catch (err) { console.error('[game-stats] private play data not logged', gameId, what, err); return null; }
}
export function withMode(mode, diff, record, score) {
  let md = { key: NO_MODE, err: 'mode' }, sc = { s: null, dt: null, err: null }, df = '';
  try { md = resolveMode(mode); } catch { /* resolveMode never throws; belt and braces */ }
  try { sc = resolveScore(score); } catch { /* idem */ }
  try { df = typeof diff === 'function' ? diff() : diff; } catch (err) { console.error('[game-stats] the chosen difficulty threw', err); df = ''; }
  let dtLog = null;
  try {
    const errs = [md.err, sc.err].filter(Boolean);
    const o = sc.dt ? { ...sc.dt.c, ...sc.dt.f } : {};
    if (errs.length) o._err = errs.join('+');
    if (Object.keys(o).length) dtLog = JSON.stringify(o).slice(0, 400);
  } catch { dtLog = null; }
  const prev = _mode;
  _mode = { key: md.key, diff: String(df == null ? '' : df).replace(MODE_PART_RE, '').slice(0, 24) || '-', noted: false, score: sc.s, dt: sc.dt, dtLog, xLog: sc.xLog || null };
  try { return record(); } finally { _mode = prev; }
}
/** The mode a deferred result (a quit loss, a live-room leave) carries until it is recorded. Takes the
 *  same thunks as withMode, evaluated NOW (at arm time) inside a try: it never throws, so arming a loss
 *  can never fail because of mode or detail code. A mode that threw travels as '?'; a detail that threw
 *  travels as none. */
export function modeTag(mode, diff, score) {
  let m = null;
  try { m = typeof mode === 'function' ? mode() : mode; } catch (err) { console.error('[game-stats] the MODE threw at arm time; the result will be recorded under \'?\'', err); m = NO_MODE; }
  let d = '';
  try { d = typeof diff === 'function' ? diff() : diff; } catch (err) { console.error('[game-stats] the chosen difficulty threw at arm time', err); d = ''; }
  let s = null;
  try {
    const r = typeof score === 'function' ? score() : score;
    if (r && typeof r === 'object') {
      let det = r.detail;
      try { if (typeof det === 'function') det = det(); } catch (err) { console.error('[game-stats] the DETAIL threw at arm time; recorded without it', err); det = null; }
      let lg = r.log;
      try { if (typeof lg === 'function') lg = lg(); } catch (err) { console.error('[game-stats] the LOG threw at arm time; recorded without it', err); lg = null; }
      s = { hi: r.hi, lo: r.lo, ...(det && typeof det === 'object' ? { detail: det } : {}), ...(lg != null ? { log: lg } : {}) };
    }
  } catch (err) { console.error('[game-stats] the score/detail threw at arm time; recorded without it', err); s = null; }
  if (m !== NO_MODE && (!m || typeof m !== 'object')) return null;
  return { m, d: d == null ? '' : String(d), s };
}
function withTag(tag, record) {
  return tag && typeof tag === 'object' && tag.m ? withMode(tag.m, tag.d, record, tag.s) : record();
}
/** Note the mode (and detail) of the result being counted into `g` under the counted bucket `d`. Every
 *  result recorder calls it once (bumpTotals does; recorders that bump by hand call it themselves). */
function noteMode(g, won, d) {
  noteModeOnly(g, won, d);
  if (won === true) announceWin(g, d);
}
function noteModeOnly(g, won, d) {
  if (!_mode) {
    if (!_bare || _bare.noted) return;
    _bare.noted = true;
    try {
      console.error(`[game-stats] ${_bare.fn} for '${_bare.g}' ran OUTSIDE withMode: counted, filed under mode '${NO_MODE}'. Wrap the call in withMode (tools/test-game-modes.mjs).`);
      if (!g.byMode || typeof g.byMode !== 'object' || Array.isArray(g.byMode)) g.byMode = {};
      const m = g.byMode[NO_MODE] && typeof g.byMode[NO_MODE] === 'object' ? g.byMode[NO_MODE] : (g.byMode[NO_MODE] = {});
      const dk = String(d == null ? '' : d).replace(MODE_PART_RE, '').slice(0, 24) || '-';
      const b = m[dk] && typeof m[dk] === 'object' ? m[dk] : (m[dk] = bucket());
      b.played = (b.played | 0) + 1;
      if (won === true) b.won = (b.won | 0) + 1;
      else if (won === false) b.lost = (b.lost | 0) + 1;
    } catch (err) { console.error('[game-stats] mode not noted', err); }
    return;
  }
  if (_mode.noted) return;
  _mode.noted = true;
  if (_mode.dt) noteDetail(g, _mode.dt);
  try {
    if (!g.byMode || typeof g.byMode !== 'object' || Array.isArray(g.byMode)) g.byMode = {};
    const m = g.byMode[_mode.key] && typeof g.byMode[_mode.key] === 'object' ? g.byMode[_mode.key] : (g.byMode[_mode.key] = {});
    const b = m[_mode.diff] && typeof m[_mode.diff] === 'object' ? m[_mode.diff] : (m[_mode.diff] = bucket());
    b.played = (b.played | 0) + 1;
    if (won === true) b.won = (b.won | 0) + 1;
    else if (won === false) b.lost = (b.lost | 0) + 1;
    const sc = _mode.score;
    if (sc && Number.isFinite(+sc.hi) && +sc.hi > 0) b.hi = Math.max(+b.hi || 0, +sc.hi);
    if (sc && Number.isFinite(+sc.lo) && +sc.lo > 0) b.lo = +b.lo > 0 ? Math.min(+b.lo, +sc.lo) : +sc.lo;
    // EVERY SCORE, not only the best (Matt, 2026-11-06: "You should be saving all data related to all games
    // played"): a running total and count per mode and difficulty/course, so an AVERAGE game can be read
    // (`hs`/`hn` for a higher-is-better score, `ls`/`ln` lower-is-better). Counters only add (THE LAW rule 2).
    if (sc && Number.isFinite(+sc.hi) && +sc.hi >= 0) { b.hs = (+b.hs || 0) + (+sc.hi); b.hn = (b.hn | 0) + 1; }
    if (sc && Number.isFinite(+sc.lo) && +sc.lo > 0) { b.ls = (+b.ls || 0) + (+sc.lo); b.ln = (b.ln | 0) + 1; }
  } catch (err) { console.error('[game-stats] mode not noted', err); }
}

// --- WHICH challenge match an 'mp' count was (2026-10-29) -------------------------------------------
// Every challenge game counts a finished match once per phone STORAGE (its own `counted` ledger). The
// same player in Safari and in the Home Screen app, or on two phones, counted the same match on each,
// and js/players-agg.js sums a person's devices: one online win showed as two. Now the count also notes
// the match id, `games.<id>.mpIds[<matchId>] = 'w' | 'l' | 'd'` (exactly what was added: won, lost, or
// played only), and players-agg.js takes every extra copy of one id across a person's devices back out
// of `byDiff.mp` and `total` at read time. ADDITIVE: an id is never removed (THE LAW rules 2 and 5);
// the raw counters are never touched. Live-room games in the same 'mp' bucket carry no id and count as
// before. Counts from before 2026-10-29 carry no id either, so they cannot be de-duplicated.
const MP_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
/** Run `record` (the game's own recorder, called with difficulty 'mp') noting `matchId` with the count
 *  it adds. Returns whatever `record` returns. A refused or failed record notes nothing. */
export function withChallengeMatch(gameId, matchId, record) {
  const id = String(matchId == null ? '' : matchId);
  if (!MP_ID_RE.test(id) || GAMES.indexOf(gameId) < 0) return record();
  const prev = _mpMatch;
  _mpMatch = { id, noted: false };
  try { return record(); } finally { _mpMatch = prev; }
}

// --- a storage that never counted a game's challenges does not count their HISTORY (2026-10-29) ----
// Each game's `counted` ledger lives in ONE storage. A fresh one (a new install, the Home Screen app
// beside Safari, cleared site data) used to count every finished match in the player's index again.
// The first time a storage with no ledger for a game asks, it stamps "counting since now" under
// `<ledgerKey>.since`, and from then on counts only matches that FINISHED after that (less a grace for
// two phones' clocks). A storage that already had a ledger never gets a stamp and behaves as before.
export const COUNT_GRACE_MS = 10 * 60 * 1000;
// SECOND PASS (2026-10-29): a fresh storage opened with the phone's date set BACK stamped an early
// "counting since" and re-counted the history it was meant to skip. The stamp is now never earlier than
// the day this rule began (COUNT_FLOOR; also applied on READ to a stamp already stored), and is taken
// from the SERVER's clock when one is known (js/challenge-clock.js registers js/server-time.js
// serverNow here; game-stats.js itself stays free of network imports, it is copied to the server). A
// stamp found in the future of the server's clock (a phone set forward) is brought back to it, so an
// honest result is never skipped for it. Everything since COUNT_FLOOR carries its match id
// (withChallengeMatch), so a re-count within it is taken back out per person by js/players-agg.js.
export const COUNT_FLOOR = Date.UTC(2026, 9, 29);
let _trustedClock = null;
/** Register the server's clock (a function returning ms, or null when unknown). */
export function setTrustedClock(fn) { _trustedClock = typeof fn === 'function' ? fn : null; }
function trustedNow() {
  try { const v = _trustedClock ? +_trustedClock() : NaN; return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}
/** When this storage started counting that game's challenges: 0 = it counted before this rule. */
export function countingSince(ledgerKey, now = Date.now()) {
  const k = String(ledgerKey) + '.since';
  const server = trustedNow();
  try {
    const s = +localStorage.getItem(k);
    if (Number.isFinite(s) && s > 0) {
      if (server != null && s > server + COUNT_GRACE_MS) {
        const fixed = Math.max(server, COUNT_FLOOR);
        try { localStorage.setItem(k, String(fixed)); } catch { /* read as fixed below anyway */ }
        return fixed;
      }
      return Math.max(s, COUNT_FLOOR);
    }
    if (localStorage.getItem(ledgerKey) != null) return 0;
    const stamp = Math.max(server != null ? server : (Number.isFinite(+now) ? +now : Date.now()), COUNT_FLOOR);
    localStorage.setItem(k, String(stamp));
    return stamp;
  } catch { return Math.max(server != null ? server : Date.now(), COUNT_FLOOR); }
}
/** May this storage count a match that finished at `finishedAt` (ms)? */
export function mayCountChallenge(ledgerKey, finishedAt, now = Date.now()) {
  const since = countingSince(ledgerKey, now);
  if (!since) return true;
  const at = Number.isFinite(+finishedAt) ? +finishedAt : 0;
  return at > 0 && at >= since - COUNT_GRACE_MS;
}

/** Fold a legacy store into a game's totals ONCE (guarded by game._leg). Additive; returns true
 *  if it did anything (so the caller can persist the one-time migration). */
function foldLegacy(st, gameId, legacyKey, map) {
  const g = st.games[gameId];
  if (g._leg) return false;
  const legacy = readJSON(legacyKey);
  if (legacy) {
    const t = map(legacy);
    if ((t.played | 0) > 0) {
      g.total.played += t.played | 0; g.total.won += t.won | 0; g.total.lost += t.lost | 0;
      g.byDiff.legacy = { played: t.played | 0, won: t.won | 0, lost: t.lost | 0 };
    }
  }
  g._leg = true;
  return true;
}

/** Seed Chinchón's close-quality counters from chinchon-stats ONCE (its own guard, separate from
 *  `_leg` which is already set on live devices). closes/chinchons carry over; minusTen was never
 *  tracked before so it starts at 0 (or from a newer chinchon-stats that now records it). */
function seedChinchonExtras(st) {
  const g = st.games.chinchon;
  if (g._ccSeeded) return false;
  g._ccSeeded = true;
  ensureCc(g);
  const legacy = readJSON('chinchon-stats');
  if (legacy) {
    g.cc.closed += legacy.closes | 0;
    g.cc.chinchons += legacy.chinchons | 0;
    g.cc.minusTen += legacy.minusTen | 0;
  }
  return true;
}

/** Forked-store counterparts of foldAll/seedChinchonExtras: set the same fold-once guards so the
 *  device-wide legacy stores are never folded into a second player's store, and never will be on a
 *  later load either. The legacy keys themselves are left completely untouched (THE LAW rule 5) -
 *  they still belong to, and still show for, the owner. */
function latchLegacyGuards(st) {
  let changed = false;
  for (const id of ['chinchon', 'business']) { if (!st.games[id]._leg) { st.games[id]._leg = true; changed = true; } }
  return changed;
}
function latchChinchonSeed(st) {
  const g = st.games.chinchon;
  if (g._ccSeeded) return false;
  g._ccSeeded = true;
  ensureCc(g);
  return true;
}

function foldAll(st) {
  let changed = foldLegacy(st, 'chinchon', 'chinchon-stats', (c) => ({ played: c.games | 0, won: c.wins | 0, lost: c.losses | 0 }));
  changed = foldLegacy(st, 'business', 'bd-stats', (b) => ({ played: b.played | 0, won: b.won | 0, lost: b.lost | 0 })) || changed;
  return changed;
}

// F1 (durability, ARCH-REVIEW.md S4-1/S5-1): Monopoly Deal queues a play here
// (gamehub.bd.pendingStats.v1, in business-deal/js/ui.js's _recordResult) when its own
// window.__ghStats was unavailable at game-end - e.g. offline on a device whose install of BD's
// nested service worker predates game-stats-global.js being added to that worker's own cache
// list. Draining it here, on every hub load (loadStats() runs via hub.js's syncMyStats on every
// visit - see js/hub.js), guarantees the play still reaches the unified store: the hub's own ESM
// code is loaded fresh over the network by the ROOT service worker regardless of what BD's
// nested-SW seam is doing. Additive only, through the same bumpTotals() every other recorder uses.
const PENDING_BD_KEY = 'gamehub.bd.pendingStats.v1';
function drainPendingBusinessDeal(st) {
  const q = readJSON(PENDING_BD_KEY);
  if (!Array.isArray(q) || !q.length) return null;
  // Its own mode, never the mode or challenge id of the result being recorded now (see drainPendingResults).
  const held = _mpMatch, heldMode = _mode, heldBare = _bare;
  _mpMatch = null;
  try {
    for (const e of q) {
      if (!e || GAMES.indexOf(e.game) < 0) continue;
      let key = '';
      try { key = modeKey(e.mode); } catch { key = ''; }
      _mode = key ? { key, diff: String(e.diff == null ? '' : e.diff).replace(MODE_PART_RE, '').slice(0, 24) || '-', noted: false, score: null, dt: null } : null;
      _bare = _mode ? null : { noted: false, fn: 'queued Monopoly Deal result', g: String(e.game) };
      bumpTotals(st.games[e.game], normDiff(e.diff), e.won);
    }
  } finally { _mpMatch = held; _mode = heldMode; _bare = heldBare; }
  return q;
}
/** Only once the write that absorbed them has landed (2026-12-22: the queue used to go first, so a failed write lost it). */
function clearPendingBusinessDeal(q) {
  try { localStorage.removeItem(PENDING_BD_KEY); }
  catch (err) { console.error('[game-stats] the Monopoly Deal queue was applied but not cleared', err); }
  // each one's PRIVATE play data (2026-11-16): the play log's `x` only (logPlayData never throws)
  for (const e of q) if (e && e.x != null && GAMES.indexOf(e.game) >= 0) logPlayData(e.game, 'queued', e.x, { mode: e.mode || null, diff: e.diff });
  console.warn(`[game-stats] drained ${q.length} pending Monopoly Deal stat(s) that were queued while __ghStats was unavailable`);
}

// --- Results that could not be written, kept instead of dropped (2026-08-11) ------------------
//
// Matt: "Make it so that is impossible. Nothing should ever be able to be lost. That's the rule."
//
// Once a finished match is recorded at the moment the engine DECIDES it (escoba/js/game.js's
// onDecided hook), the only way left to lose a result is for the write itself to fail -- a full
// quota, private mode, a storage exception. `persist()` has returned false and logged loudly since
// the sixth-playthrough Ball Run incident, but a logged loss is still a loss: the play was gone.
//
// So a failed write now parks the result in its OWN small key and `loadStats()` drains it on the
// next load, exactly like `drainPendingBusinessDeal` above (same shape, same reasoning, same
// additive `bumpTotals` path). The queue is deliberately tiny and separate from the stats blob:
// the case it exists for is "the big object would not fit", so the retry must not depend on
// writing that same big object. If even the queue cannot be written there is nothing further this
// module can do, and it says so at console.error rather than pretending.
//
// Two shapes. A PLAIN entry (`game`, `diff`, `won`, `extras`, `h2h`, `bank`, `hand`: Escoba, Baseball, Hold'em,
// head-to-head, and Monopoly Deal / Parchis through game-stats-global.js) is applied by drainQueued(). A CALL entry (`fn`,
// `a`; every other recorder, 2026-12-22) is the recorder's own call, run again by replayCalls(). Each names the store it
// belongs to (`k`), so another player on the phone never receives it.
const PENDING_KEY = 'gamehub.pendingResults.v1';
const PENDING_MAX = 2000;   // a bound, not a policy: this queue drains on the next load that can write

const readPending = () => { const q = readJSON(PENDING_KEY); return Array.isArray(q) ? q : []; };
function writePending(q) {
  if (q.length) localStorage.setItem(PENDING_KEY, JSON.stringify(q)); else localStorage.removeItem(PENDING_KEY);
}
function queueResult(entry) {
  try {
    const list = readPending();
    // its mode rides with it (2026-11-02), so the replay files it where the live result would have
    const m = _mode && _mode.key ? { key: _mode.key, diff: _mode.diff } : null;
    list.push(Object.assign({ at: Date.now(), id: Math.random().toString(36).slice(2, 10), k: statsKey() }, m ? { m } : {}, entry));
    if (list.length > PENDING_MAX) console.error(`[game-stats] more than ${PENDING_MAX} results are waiting; the oldest is dropped`);
    const keep = list.slice(-PENDING_MAX);
    for (let tries = 0; ; tries++) {
      try { writePending(keep); break; }
      catch (err) {
        // A full phone: the queued TOUCH LOGS make room (evidence; a result outranks it, THE LAW), oldest half first.
        const logs = readInputQueue();
        if (tries >= 8 || !logs.length) throw err;
        console.error(`[game-stats] storage is full: the oldest ${Math.ceil(logs.length / 2)} waiting touch logs are dropped so this result can be kept`);
        writeInputQueue(logs.slice(Math.ceil(logs.length / 2)));
      }
    }
    console.warn('[game-stats] the stats write failed, so this result was queued and will be '
      + 'applied on the next load', entry);
    return true;
  } catch (err) {
    console.error('[game-stats] the stats write failed AND the result could not be queued; this '
      + 'result is lost. Free some storage.', { entry, err });
    return false;
  }
}

// THE CALL BEING RECORDED (2026-12-22): every recorder says its name and arguments (notePlay, or noteCall for one that
// logs no play). When its write fails, persist() queues that call, with its mode, detail, and challenge match, and
// replayCalls() runs the same recorder again once a write can land: the sub-counters, bests, and stars come out the
// same as live. A replay is not a new play: no rate gate, no log entry, no activity stamp, no points toast, and
// playNow() is the time it was played.
const REPLAYABLE = () => ({
  recordFlickSoccerTest, recordPassPlay, recordResult, recordSpellingBeeGenius, noteVoidedResult, recordConnect4, recordChinchon,
  recordSudoku, recordMurdoku, recordContexto, noteContextoFewestNoHint, recordMinesweeper, recordWayOut, recordWayOutReplay,
  noteWayOutSlips, recordWayOutRush, recordGridlock, recordGridlockHint, recordWordWeaverFreeLost, recordWordWeaverBuy,
  recordWordWeaverFreeHint, recordWordWeaverHint, recordWordWeaver, recordWordWeaverDaily, recordWordWeaverDailyHint,
  recordNutsBolts, setBaseballHand, recordBaseballCareerStarted, recordBaseballCareerFinished, recordBallRun, recordTicTacToe,
  recordDotsBoxes, recordBoggle, recordYahtzee, recordDominoes, recordSnake, recordHillClimb, recordBattleship, recordGolf,
  recordSkeeball, unlockSkeeballBoard, recordBrickBlitz, recordWordLadder, recordWordLadderHint, recordWordLadderDaily,
  recordTower, keepTowerShape, recordAirHockey, recordCupPongSolo, recordCupPong,
});
const REPLAY_WAIT_MS = 3000;   // after a replay that could not be written, before the next try
let _call = null;        // { fn, a: JSON } of the recorder running now
let _replaying = null;   // the queue entry being replayed
let _replayLanded = false;
let _replayFailed = false;
let _replayAfter = 0;
function noteCall(fn, args) { if (!_replaying) _call = { fn: String(fn), a: argsJSON(args) }; }
/** The time of the play being recorded: now, or, in a replay, when it was played. */
function playNow() { return _replaying && +_replaying.at > 0 ? +_replaying.at : Date.now(); }
function queueCall() {
  const c = _call;
  _call = null;
  if (!c || !Object.prototype.hasOwnProperty.call(REPLAYABLE(), c.fn)) return false;
  const m = _mode && _mode.key ? { key: _mode.key, diff: _mode.diff, score: _mode.score || null, dt: _mode.dt || null } : null;
  return queueResult({ fn: c.fn, a: JSON.parse(c.a), ...(m ? { m } : {}), ...(_mpMatch ? { mp: _mpMatch.id } : {}) });
}
/** Run every queued call of the active player again, oldest first, each leaving the queue only once its write landed. */
function replayCalls(key) {
  if (_replaying || Date.now() < _replayAfter) return;
  const mine = readPending().filter((e) => e && e.fn && e.k === key);
  if (!mine.length) return;
  const held = { _call, _mode, _bare, _mpMatch, _curGame, _winHelp };
  let done = 0;
  try {
    for (const e of mine) {
      const fns = REPLAYABLE();
      if (!Object.prototype.hasOwnProperty.call(fns, e.fn)) continue;   // a newer build's recorder: kept for it
      _replaying = e; _replayLanded = false; _replayFailed = false;
      _mode = e.m && e.m.key ? { key: String(e.m.key), diff: String(e.m.diff || '-'), noted: false, score: e.m.score || null, dt: e.m.dt || null } : null;
      _mpMatch = e.mp ? { id: String(e.mp), noted: false } : null;
      try { fns[e.fn](...(Array.isArray(e.a) ? e.a : [])); }
      catch (err) { console.error('[game-stats] a queued result could not be replayed; it stays queued', e, err); if (!_replayLanded) continue; }
      if (_replayFailed) { _replayAfter = Date.now() + REPLAY_WAIT_MS; break; }
      // Landed, or the recorder had nothing to change (a best that is already better).
      try { writePending(readPending().filter((x) => !(x && x.id === e.id))); }
      catch (err) { console.error('[game-stats] a queued result was applied but could not be taken off the queue; it may count twice', e, err); }
      done++;
    }
  } finally {
    _replaying = null;
    ({ _call, _mode, _bare, _mpMatch, _curGame, _winHelp } = held);
  }
  if (done) console.warn(`[game-stats] ${done} result(s) that an earlier write could not save are now counted`);
}

/** Apply a stats write and, if it did not land, keep the result instead of dropping it. */
function persistOrQueue(st, entry) {
  if (persistRaw(st)) return true;
  queueResult(entry);
  return false;
}

/** Replay anything a previous load could not write, into `st`. Additive, through the same paths a
 *  live result takes.
 *
 *  **It does NOT clear the queue.** That is `clearPendingResults()`, which the caller runs only
 *  after the write it triggered actually succeeded. Clearing here looked equivalent and was not:
 *  a load whose own persist ALSO fails (the overwhelmingly likely case, since the queue exists
 *  because writes are failing) would have dropped the queue and the results with it -- the exact
 *  loss this whole mechanism exists to prevent, reintroduced inside the fix. Caught by scenario F
 *  in test-stats-replay.mjs, which drains once under a still-failing write before letting one
 *  through. Draining twice is harmless: the second drain lands on a store that never kept the
 *  first one. */
const isPlain = (e, key) => !!e && !e.fn && (!e.k || e.k === key);   // no `k`: queued by a build before 2026-12-22
function drainPendingResults(st, key) {
  const q = readPending().filter((e) => isPlain(e, key));
  if (!q.length) return false;
  // A queued result is an OLDER play: it must not take the id of the challenge being counted now.
  const held = _mpMatch;
  _mpMatch = null;
  // ...nor the MODE of the result being recorded now (drains run inside loadStats(), inside a recorder):
  // each queued result is noted under its own mode, or '?' when it carries none (2026-11-02).
  const heldMode = _mode, heldBare = _bare;
  try { return drainQueued(st, q); } finally { _mpMatch = held; _mode = heldMode; _bare = heldBare; }
}
function drainQueued(st, q) {
  let applied = 0;
  for (const e of q) {
    if (!e || GAMES.indexOf(e.game) < 0) continue;
    if (e.h2h) { applyHeadToHead(st, e.game, e.h2h, e.won); applied++; continue; }
    if (e.bank) { applyHoldemBank(st.games.holdem, e.bank); applied++; continue; }
    if (e.hand) { applyHoldemHand(st.games.holdem, e.hand); applied++; continue; }
    _mode = e.m && typeof e.m === 'object' && e.m.key ? { key: String(e.m.key), diff: String(e.m.diff || '-'), noted: false, score: null, dt: e.m.dt || null } : null;
    _bare = _mode ? null : { noted: false, fn: 'queued result', g: String(e.game) };
    bumpTotals(st.games[e.game], normDiff(e.diff), e.won);
    if (e.game === 'escoba') {
      ensureEs(st.games.escoba);
      st.games.escoba.es.escobas += ((e.extras && e.extras.escobas) | 0);
    }
    if (e.game === 'baseball') {
      applyBaseball(st.games.baseball, normDiff(e.diff), e.extras);
    }
    applied++;
  }
  if (applied) console.warn(`[game-stats] replaying ${applied} queued result(s) that an earlier write could not save`);
  return applied > 0;
}

/** Retire the queue, only ever after the write that absorbed it succeeded. */
function clearPendingResults(key) {
  try { writePending(readPending().filter((e) => e && !isPlain(e, key))); }
  catch (err) {
    // removeItem frees space rather than needing it, so this is close to impossible -- but if it
    // ever happens the queue would replay on the next load and double-count, which is worth
    // saying out loud rather than discovering as drifting numbers.
    console.error('[game-stats] queued results were applied but the queue could not be cleared; '
      + 'they may be applied a second time on the next load', err);
  }
}

// --- Escoba: extracting the multiplayer plays back out of the AI bucket (2026-08-11) ----------
//
// Matt: "Extract them and create a MP column for wins and losses." Escoba's `_commitStats` used to
// file every ONLINE match under the opponent's AI difficulty, which for a remote seat resolved to
// the `'normal'` default -- so a player's multiplayer record sat blended into their Intermediate
// vs-the-AI record with nothing to tell the two apart. Leaving it there was the wrong answer: it is
// history no screen can show for what it is, which is THE LAW rule 1's whole subject.
//
// **There IS independent evidence, and this migration uses only that.** `recordHeadToHead` has
// written `h2h.escoba[<opponentDeviceId>] = {name, w, l}` from the SAME `_commitStats` call, once
// per opponent, on every multiplayer match since the day it shipped. Escoba's multiplayer was
// two-seat for that entire period, so exactly one h2h increment exists per match, and
// `sum(w)`/`sum(l)` across that map IS this store's multiplayer won/lost count. Nothing is
// inferred, estimated or apportioned: every play moved here is one this store can PROVE was
// multiplayer. That is the line THE LAW rule 4 draws, and this stays on the right side of it.
//
// What it deliberately does NOT do: guess about matches played before head-to-head capture
// existed. Those left no trace on either device, so an Intermediate play that is really an old
// multiplayer play is indistinguishable from a genuine one, and inventing a split would be
// fabrication. They stay in `normal`, fully visible, exactly where they have always been --
// nothing is hidden or archived away, so rule 3's "still SHOWN" obligation is met by not moving
// them at all.
//
// Safety, point by point:
//   * `total` is NEVER touched. byDiff is a partition of it, so re-bucketing inside byDiff cannot
//     change a single play count, and the verification below asserts exactly that by fresh re-read.
//   * Every move is clamped to what `normal` actually holds, so no counter can go negative even on
//     a store whose h2h and byDiff disagree (they agree on all five real devices; see the test).
//   * Runs ONCE per store, latched on `escoba._esMpSplit` before any evidence is read, so a store
//     with nothing to move still never reconsiders. New multiplayer plays go straight to `'mp'`
//     from here on, so a later h2h increment can never trigger a second extraction.
//   * The pre-migration numbers, the evidence used, and anything it could not resolve are archived
//     on `escoba.esMpSplit` and never pruned (rule 5) -- the migration is fully reversible by hand
//     from what it writes down.
function splitEscobaMp(st) {
  const g = st.games.escoba;
  if (g._esMpSplit) return false;
  g._esMpSplit = true;                       // latch FIRST: no evidence is also a decided outcome
  const h2h = (st.h2h && st.h2h.escoba) || {};
  let hw = 0, hl = 0;
  for (const k of Object.keys(h2h)) {
    const row = h2h[k] || {};
    hw += row.w | 0; hl += row.l | 0;
  }
  if (!(hw + hl)) return true;               // no multiplayer history here; the latch is the change
  const from = g.byDiff.normal || (g.byDiff.normal = bucket());
  const normalBefore = { played: from.played | 0, won: from.won | 0, lost: from.lost | 0 };
  const moveW = Math.min(hw, normalBefore.won);
  const moveL = Math.min(hl, normalBefore.lost);
  const moveP = Math.min(moveW + moveL, normalBefore.played);
  from.played -= moveP; from.won -= moveW; from.lost -= moveL;
  const mp = g.byDiff.mp || (g.byDiff.mp = bucket());
  mp.played += moveP; mp.won += moveW; mp.lost += moveL;
  g.esMpSplit = {
    at: new Date().toISOString(),
    normalBefore,
    moved: { played: moveP, won: moveW, lost: moveL },
    evidence: { won: hw, lost: hl },
    // Head-to-head says these matches happened but `normal` did not have the room to release them.
    // Zero on every device this was written against; non-zero would mean the two records disagree,
    // which is worth knowing about rather than silently clamping away.
    unresolved: { won: hw - moveW, lost: hl - moveL },
  };
  if (g.esMpSplit.unresolved.won || g.esMpSplit.unresolved.lost) {
    console.warn('[game-stats] escoba MP split: head-to-head claims more multiplayer plays than the '
      + 'normal bucket could release; the surplus was left alone rather than invented elsewhere',
      g.esMpSplit);
  }
  console.warn(`[game-stats] escoba: moved ${moveP} proven multiplayer play(s) (${moveW}W/${moveL}L) `
    + `out of the Intermediate bucket into 'mp'. Totals unchanged.`, g.esMpSplit);
  return true;
}

/** THE LAW rule 6, applied to the one migration in this file that MOVES numbers rather than only
 *  adding them: prove it landed by reading the store back FRESH, not by trusting the object we
 *  just handed to setItem. Checks the thing that actually matters -- that no play was created or
 *  destroyed -- plus the two buckets it rewrote. Loud on any mismatch; never throws into a caller
 *  that is only trying to load stats. */
function verifyEscobaMpSplit(st, persisted) {
  const expect = st.games.escoba;
  if (!persisted) {
    console.error('[game-stats] escoba MP split could NOT be saved; it will be retried on the next '
      + 'load (nothing was lost: the split only re-buckets what is already stored)', expect.esMpSplit);
    return false;
  }
  const fresh = (readJSON(statsKey()) || {});
  const got = ((fresh.games || {}).escoba) || {};
  const same = (a, b) => (a.played | 0) === (b.played | 0) && (a.won | 0) === (b.won | 0) && (a.lost | 0) === (b.lost | 0);
  const ok = same(got.total || {}, expect.total)
    && same((got.byDiff || {}).mp || {}, expect.byDiff.mp)
    && same((got.byDiff || {}).normal || {}, expect.byDiff.normal);
  if (!ok) {
    console.error('[game-stats] escoba MP split did not verify on re-read', { expected: expect, got });
    return false;
  }
  return true;
}

// Sixth-playthrough incident (Ball Run): a storage-write failure here was completely silent, with
// no trace anywhere a player or a future debugging session could see it. Every call site already
// discards this function's return value, so returning a success flag (instead of nothing) and
// logging on failure is purely additive: zero risk to any existing game, strictly more visibility
// for every game that shares this store.
function persistRaw(st) {
  const key = statsKey();
  if (_badStores.has(key)) { console.error(`[game-stats] not saved: ${key} is ${_badStores.get(key)}, and is never written over`); return false; }
  try { localStorage.setItem(key, JSON.stringify(storedShape(st))); return true; }
  catch (err) { console.error(`[game-stats] persist failed, this write was not saved (${key})`, err); return false; }
}

/** A recorder's write. True when it is stored, or, failing that, when the recorder's call is safely queued. */
function persist(st) {
  if (persistRaw(st)) { _call = null; _replayLanded = true; _replayAfter = 0; return true; }
  if (_replaying) { _replayFailed = true; return false; }
  return queueCall();
}

// ONE-TIME, ONE-DEVICE reset of King of Games' Skeeball objectives (Matt, 2026-08-24). His phone
// keeps playing and is out of Matt's reach, and it is the AUTHORITY on its own stats - syncMyStats
// overwrites players/<id>/stats wholesale from local on every open - so a server-side edit cannot
// stick; the correction has to run on HIS device. This does it exactly once: only on the single
// deviceId below, gated by a localStorage flag so it never re-fires and future play accumulates
// normally from the baseline. It rides loadStats()'s migration chain, so the same persist() that
// saves every other migration saves this, and the next syncMyStats() (which sends loadStats())
// pushes the corrected store up, healing whatever the phone last mirrored.
//
// It REDUCES stored values - a deliberate, Matt-directed exception to THE LAW rule 2's "bests only
// improve", scoped to ONE persona Matt controls and ONE device. Every other device returns at the
// deviceId guard, untouched. Matches the server-side edit already applied to
// players/090215fa.../stats/games/skeeball. Target: Classic points -> 5000, and the other two
// Classic objectives restarted (five 100s and a single round >= 360): sk.hundreds -> 0,
// classic.best -> 0; the high-score records are cleared.
let _kogChecked = false;
function resetKingOfGamesSkeeball(st) {
  if (_kogChecked) return false;         // once per page load; the flag below is the cross-session guard
  _kogChecked = true;
  const KOG = '090215fa-e525-4bbe-99d7-58f9ae3cd437';
  const FLAG = 'gamehub.skeeball.kogReset.v1';
  try {
    if (localStorage.getItem(FLAG)) return false;
    if (deviceId() !== KOG) return false;
    const sk = st && st.games && st.games.skeeball && st.games.skeeball.sk;
    if (!sk) { localStorage.setItem(FLAG, '1'); return false; }   // nothing to reset; do not re-check
    sk.hundreds = 0;
    sk.bestGame = 0;
    sk.bestThrow = 0;
    const c = sk.boards && sk.boards.classic;
    if (c) { c.best = 0; c.bestThrow = 0; c.points = 5000; delete c.daily; }
    localStorage.setItem(FLAG, '1');
    console.log('[game-stats] applied one-time King of Games Skeeball reset (Classic 5000 pts, objectives restarted)');
    return true;
  } catch (err) { console.error('[game-stats] KoG Skeeball reset failed', err); return false; }
}

// --- ADMIN-ONLY GAMES PLAY INTO A TEST AREA (Matt, 2026-10-28) -----------------------------------
//
// Matt: "admin only games should be released with 0 plays by anyone... Leave all data as is, and
// start doing this going forward." While a game is admin-only, loadStats() hands every caller a
// view in which `games.<id>` (and `h2h.<id>`) IS that game's test record, kept in the store under
// `testGames.<id>` / `testH2h.<id>` (new fields, THE LAW rule 5). So the recorders and the games'
// own progress reads (Gridlock's cleared levels, Battle Arena's unlocks) work unchanged during
// testing, while the REAL record is left exactly as it was (a new test record starts as a copy of
// it, so a tester's progress carries on). persist() always writes the stored
// shape back (real record under `games`, test record under `testGames`), and everything that shows
// or uploads stats reads loadStoredStats(), so a test play can never reach a leaderboard, My Stats
// or players/. At release (no longer admin-only) the swap stops and the game starts on its real
// record. Plays recorded before this existed sit in the real record and count (Matt's choice).
// Nothing is moved, zeroed or deleted; `testGames` is kept forever, counted by nothing.
//
// Stats id -> hub id for every game js/hub.js marks devOnly (tools/test-leaderboard-rank.mjs fails
// if this, the hub's list and game-stats-ui.js TABS drift apart). The release commit drops the id.
export const ADMIN_ONLY = {
  archery: 'archery', baseball: 'baseball',
  shoveoff: 'shove-off',
  spacepinball: 'space-pinball',
};
/** Is this stats id admin-only right now (its code default, unless Matt switched it live)? */
export function isTestGame(id) {
  const hub = Object.prototype.hasOwnProperty.call(ADMIN_ONLY, id) ? ADMIN_ONLY[id] : '';
  if (!hub) return false;
  try { return !isGameLive(hub, false); } catch { return true; }
}
const REAL = Symbol('realRecords');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
/** Put each admin-only game's test record where the recorders and the game look. */
function swapInTestGames(st) {
  const real = { games: {}, h2h: {} };
  let any = false;
  for (const id of Object.keys(ADMIN_ONLY)) {
    if (GAMES.indexOf(id) < 0 || !isTestGame(id)) continue;
    if (!isObj(st.testGames)) st.testGames = {};
    real.games[id] = st.games[id];
    // A test record that does not exist yet STARTS AS A COPY of the real one, so a tester's own
    // progress (Gridlock's levels, Battle Arena's unlocks) carries on. The real record is untouched.
    st.games[id] = isObj(st.testGames[id]) ? st.testGames[id] : clone(st.games[id] || {});
    const hasRealH2h = isObj(st.h2h) && Object.prototype.hasOwnProperty.call(st.h2h, id);
    real.h2h[id] = hasRealH2h ? st.h2h[id] : undefined;
    const testH2h = isObj(st.testH2h) && isObj(st.testH2h[id]) ? st.testH2h[id] : (hasRealH2h && isObj(st.h2h[id]) ? clone(st.h2h[id]) : null);
    if (testH2h) { if (!isObj(st.h2h)) st.h2h = {}; st.h2h[id] = testH2h; }
    else if (isObj(st.h2h)) delete st.h2h[id];
    any = true;
  }
  if (!any) return st;
  Object.defineProperty(st, REAL, { value: real, enumerable: false, configurable: true });
  normalize(st);   // fill a fresh test record's shape (total/byDiff + its sub-counter)
  return st;
}
// --- TEST PLAYS CARRIED INTO THE REAL RECORD (Matt, 2026-11-02, after Word Weaver's release: "go back and count all
// me Ana and lilis games from before it went live") ----------------------------------------------------------------
// The default stays "an admin-only game launches with 0 plays"; a game listed here is the exception Matt asked for.
// Every real Word Weaver record was EMPTY when its test record was copied from it (checked on every record in players/
// 2026-11-02: no real level or daily older than the release day), so real + test counts nothing twice. ONE write per
// store: games.<id> := combine(real, test), stamped `carried.<id>` (a new field, rule 5). The test record is never
// touched or deleted. A record not carried yet (a phone on an older build) is combined at READ time by
// js/players-agg.js, the same function, so the boards count it now. Additive only: every number only grows.
export const CARRY_TEST = { wordweaver: true, tower: true, battlearena: true, wordladder: true };   // wordladder: Matt, 2026-11-20 "Yes" (test plays count), released the same day   // battlearena: Matt, 2026-11-13 "have test plays count"; carried at its release (isTestGame skips it until then)
const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** Add counters key by key (nested objects recurse); `hi` keeps the max, `lo` the least non-zero (byMode). */
function addCounts(a, b) {
  if (!plainObj(a)) return plainObj(b) ? clone(b) : a;
  if (!plainObj(b)) return clone(a);
  const out = clone(a);
  for (const k of Object.keys(b)) {
    const x = out[k], y = b[k];
    if (plainObj(y)) out[k] = addCounts(plainObj(x) ? x : {}, y);
    else if (typeof y === 'number' && Number.isFinite(y)) {
      const xv = Number.isFinite(+x) ? +x : 0;
      out[k] = k === 'hi' ? Math.max(xv, y) : k === 'lo' ? (xv > 0 && y > 0 ? Math.min(xv, y) : (xv || y)) : xv + y;
    } else if (x === undefined) out[k] = y;
  }
  return out;
}
const mergeMap = (a, b, fn) => {
  const out = plainObj(a) ? { ...a } : {};
  if (plainObj(b)) for (const k of Object.keys(b)) { const m = fn(out[k], b[k]); if (m) out[k] = m; }
  return out;
};
/** Word Weaver: two records of one person combined (pure; neither argument is changed). Levels and days merge (each
 *  counted once, the most hints any record used: wwMerge), counters add. */
export function combineWwRecords(real, test) {
  const r = plainObj(real) ? real : {}, t = plainObj(test) ? test : {};
  const out = { ...clone(r) };
  for (const k of ['total', 'byDiff', 'byMode', 'dt']) if (r[k] !== undefined || t[k] !== undefined) out[k] = addCounts(r[k] || {}, t[k] || {});
  const rw = plainObj(r.ww) ? r.ww : {}, tw = plainObj(t.ww) ? t.ww : {};
  const w = { ...clone(rw) };
  for (const k of ['lv', 'es']) if (rw[k] || tw[k]) w[k] = mergeMap(rw[k], tw[k], wwMerge);
  for (const k of ['hint', 'esHint', 'dh']) if (rw[k] || tw[k]) w[k] = mergeMap(rw[k], tw[k], wwHintBest);
  if (rw.dl || tw.dl) w.dl = mergeMap(rw.dl, tw.dl, wwDailyMerge);
  for (const k of ['x', 'b', 'fu', 'fl', 'sp']) {
    const v = (Math.max(0, Math.floor(+rw[k] || 0))) + (Math.max(0, Math.floor(+tw[k] || 0)));
    if (v || rw[k] !== undefined) w[k] = v;
  }
  if (rw.by || tw.by) w.by = addCounts(rw.by || {}, tw.by || {});
  if (Object.keys(w).length) out.ww = w;
  for (const k of Object.keys(t)) if (out[k] === undefined) out[k] = clone(t[k]);
  return out;
}
/** Tower Stack: two records of one person combined (pure). Counters add; bests take the max; each difficulty's best
 *  SHAPE is the taller one. Ready for the release commit's `CARRY_TEST.tower` (Matt, 2026-11-12: test plays count). */
export function combineTowerRecords(real, test) {
  const r = plainObj(real) ? real : {}, t = plainObj(test) ? test : {};
  const out = { ...clone(r) };
  for (const k of ['total', 'byDiff', 'byMode', 'dt']) if (r[k] !== undefined || t[k] !== undefined) out[k] = addCounts(r[k] || {}, t[k] || {});
  const rt = plainObj(r.tw) ? r.tw : {}, tt = plainObj(t.tw) ? t.tw : {};
  if (Object.keys(rt).length || Object.keys(tt).length) {
    const w = { ...clone(rt) };
    const n = (v) => Math.max(0, Math.floor(+v || 0));
    for (const k of ['games', 'blocks', 'perfects']) w[k] = n(rt[k]) + n(tt[k]);
    for (const k of ['best', 'bestStreak']) w[k] = Math.max(n(rt[k]), n(tt[k]));
    w.bestByDiff = mergeMap(rt.bestByDiff, tt.bestByDiff, (a, b) => Math.max(n(a), n(b)));
    // Lowest run per difficulty: the least of the two (by hand: mergeMap drops a 0, and 0 is a real low).
    const lo = {};
    for (const m of [rt.lowByDiff, tt.lowByDiff]) if (plainObj(m)) for (const k of Object.keys(m)) {
      const v = +m[k];
      if (Number.isFinite(v) && v >= 0) lo[k] = k in lo ? Math.min(lo[k], Math.floor(v)) : Math.floor(v);
    }
    if (Object.keys(lo).length) w.lowByDiff = lo; else delete w.lowByDiff;
    const sh = mergeMap(rt.shapes, tt.shapes, (a, b) => {
      const ok = (v) => plainObj(v) && typeof v.s === 'string';
      if (!ok(b)) return ok(a) ? a : null;
      return ok(a) && n(a.n) >= n(b.n) ? a : clone(b);
    });
    if (Object.keys(sh).length) w.shapes = sh;
    out.tw = w;
  }
  for (const k of Object.keys(t)) if (out[k] === undefined) out[k] = clone(t[k]);
  return out;
}
/** Battle Arena (Matt, 2026-11-13: "have test plays count. and have plays from non-admins count"): real + test of one
 *  person (pure). Its test record STARTED AS A COPY of the real one (swapInTestGames, 2026-10-28) and the real one never
 *  moved after (the game was never switched live: adminConfig/v1/games/battle-arena absent, checked 2026-11-13), so
 *  ADDING them would count the games before 2026-10-28 twice (Matt's phone: real 6 played, test 7 = 7, not 13). Each
 *  number takes the LARGER of the two (`lo`, a least-non-zero best, the smaller non-zero); lists join; a key only one
 *  side has is kept. With the test record a superset that is exactly the test record; if a real record ever did move
 *  after the copy, neither side drops below its own count. Also used for its head-to-head (testH2h, same copy). */
function mergeCopied(a, b, key) {
  if (a === undefined || a === null) return b === undefined || b === null ? undefined : clone(b);
  if (b === undefined || b === null) return clone(a);
  if (typeof a === 'number' && typeof b === 'number') {
    if (key === 'lo') return a > 0 && b > 0 ? Math.min(a, b) : Math.max(a, b);
    return Math.max(a, b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const out = clone(a), seen = new Set(a.map((x) => JSON.stringify(x)));
    for (const x of b) if (!seen.has(JSON.stringify(x))) out.push(clone(x));
    return out;
  }
  if (plainObj(a) && plainObj(b)) {
    const out = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const v = mergeCopied(a[k], b[k], k); if (v !== undefined) out[k] = v; }
    return out;
  }
  return clone(b);
}
export function combineCopiedRecords(real, test) {
  const r = plainObj(real) ? real : {}, t = plainObj(test) ? test : {};
  return mergeCopied(r, t, '') || {};
}
/** Word Ladder (2026-11-20, ready for a release that carries its test plays; CARRY_TEST is Matt's call): its test record
 *  STARTED AS A COPY of the real one (swapInTestGames), like Battle Arena's, so counters take the LARGER of the two
 *  (mergeCopied), never a sum. Each level / day entry is the better attempt kept WHOLE (wlBest: never the larger moves
 *  of one with the stars of another, rule 4); hint counters the most hints, the earliest time (wlHintBest). Pure. */
export function combineWlRecords(real, test) {
  const r = plainObj(real) ? real : {}, t = plainObj(test) ? test : {};
  const out = mergeCopied({ ...r, wl: undefined }, { ...t, wl: undefined }, '') || {};
  delete out.wl;
  const rw = plainObj(r.wl) ? r.wl : {}, tw = plainObj(t.wl) ? t.wl : {};
  if (Object.keys(rw).length || Object.keys(tw).length) {
    const w = mergeCopied({ ...rw, lv: undefined, es: undefined, dl: undefined, hu: undefined, hues: undefined },
      { ...tw, lv: undefined, es: undefined, dl: undefined, hu: undefined, hues: undefined }, '') || {};
    for (const k of ['lv', 'es', 'dl', 'hu', 'hues']) delete w[k];
    for (const k of ['lv', 'es', 'dl']) if (rw[k] || tw[k]) w[k] = mergeMap(rw[k], tw[k], wlBest);
    for (const k of ['hu', 'hues']) if (rw[k] || tw[k]) w[k] = mergeMap(rw[k], tw[k], wlHintBest);
    if (!w.lv) w.lv = {};
    out.wl = w;
  }
  return out;
}
// Every game that may ever be listed in CARRY_TEST needs its combiner here (tools/test-tower.mjs checks Tower's).
export const CARRY_COMBINE = { wordweaver: combineWwRecords, tower: combineTowerRecords, battlearena: combineCopiedRecords, wordladder: combineWlRecords };
// A carried game whose test HEAD-TO-HEAD started as a copy too (live rooms write h2h): combined the same way, once.
const CARRY_H2H = { battlearena: combineCopiedRecords };
/** The record as it COUNTS: real + test for a carried game whose store has not been stamped yet (read time). */
export function carriedGame(stats, id) {
  const real = stats && stats.games && stats.games[id];
  const test = stats && stats.testGames && stats.testGames[id];
  if (!CARRY_TEST[id] || !CARRY_COMBINE[id] || !plainObj(test) || (plainObj(stats.carried) && stats.carried[id]) || isTestGame(id)) return real;
  return CARRY_COMBINE[id](real, test);
}
/** One write per store and game: the real record becomes real + test, stamped `carried.<id>`. Verified by re-read. */
function carryTestRecords(st) {
  let changed = false;
  for (const id of Object.keys(CARRY_TEST)) {
    if (!CARRY_COMBINE[id] || isTestGame(id) || !plainObj(st.testGames) || !plainObj(st.testGames[id])) continue;
    if (plainObj(st.carried) && st.carried[id]) continue;
    st.games[id] = CARRY_COMBINE[id](st.games[id], st.testGames[id]);
    if (CARRY_H2H[id] && plainObj(st.testH2h) && plainObj(st.testH2h[id])) {
      if (!plainObj(st.h2h)) st.h2h = {};
      st.h2h[id] = CARRY_H2H[id](st.h2h[id], st.testH2h[id]);
    }
    if (!plainObj(st.carried)) st.carried = {};
    st.carried[id] = Date.now();
    changed = true;
  }
  if (changed) normalize(st);
  return changed;
}

/** The store as it is SAVED: real records under `games`/`h2h`, test records under `testGames`/`testH2h`. */
function storedShape(st) {
  const real = st && st[REAL];
  if (!real) return st;
  const out = { ...st, games: { ...st.games }, testGames: { ...(st.testGames || {}) } };
  const h2h = isObj(st.h2h) ? { ...st.h2h } : null;
  const testH2h = { ...(isObj(st.testH2h) ? st.testH2h : {}) };
  for (const id of Object.keys(real.games)) {
    out.testGames[id] = st.games[id];
    out.games[id] = real.games[id];
    if (h2h && isObj(h2h[id])) testH2h[id] = h2h[id];
    if (real.h2h[id] === undefined) { if (h2h) delete h2h[id]; } else { (out.h2h = h2h || {})[id] = real.h2h[id]; }
  }
  if (h2h) out.h2h = h2h;
  if (Object.keys(testH2h).length) out.testH2h = testH2h;
  return out;
}
/** The stats as STORED (no test swap): for everything that shows or uploads stats. */
export function loadStoredStats() { return storedShape(loadStats()); }

/** The unified stats, with the legacy stores folded in (persisted the first time). */
export function loadStats() {
  const store = resolveStore();
  const { raw, bad } = readStore(store);
  if (bad) {   // an empty VIEW only: nothing is folded, drained, or saved until the stats are back
    const empty = swapInTestGames(normalize(null));
    ensureBr(empty.games.ballrun);
    ensureBrOrbital(empty.games.ballrun);
    return empty;
  }
  if (!_replaying) {
    const waiting = readPending().some((e) => e && e.fn && e.k === store.key);
    if (waiting) { replayCalls(store.key); return loadNow(store, readStore(store).raw); }
  }
  return loadNow(store, raw);
}
function loadNow(store, raw) {
  // Snapshot `br` BEFORE normalize() runs: normalize() mutates `raw` in place (`st` below is the
  // same object, never cloned) and calls ensureBr() on it, which would otherwise stamp fresh
  // bestObstacles/bestObstaclesByDiff fields onto an old-shape `br` before migrateBallRunMetric
  // gets a chance to look at it. A deep clone taken here is genuinely untouched either way.
  const rawBr = raw && raw.games && raw.games.ballrun && raw.games.ballrun.br;
  const preNormalizeBr = rawBr && typeof rawBr === 'object' ? JSON.parse(JSON.stringify(rawBr)) : null;
  const st = normalize(raw);
  // The per-game legacy stores (chinchon-stats, bd-stats) are DEVICE-wide: they predate player codes
  // entirely, so they belong to whoever owned this device's original store. Folding them into a
  // second person's forked store would hand them the first person's history - the exact blending
  // this whole split exists to prevent. Latch the fold-once guards without folding instead.
  let changed = store.forked ? latchLegacyGuards(st) : foldAll(st);
  changed = (store.forked ? latchChinchonSeed(st) : seedChinchonExtras(st)) || changed;
  changed = migrateBallRunMetric(st, preNormalizeBr) || changed;
  changed = refoldBallRunLegacyRuns(st) || changed;
  changed = seedSnWallsLegacy(st.games.snake) || changed;
  const fromBd = drainPendingBusinessDeal(st);
  changed = !!fromBd || changed;
  // Escoba's multiplayer plays, out of the AI bucket they were misfiled into. Runs on a FORKED
  // store too, unlike the legacy folds above: unlike chinchon-stats/bd-stats, the evidence it reads
  // (`h2h`) lives in THIS store and describes only this player's own matches, so there is nobody
  // else's history it could hand over.
  const splitRan = splitEscobaMp(st);
  changed = splitRan || changed;
  const movedAny = splitRan && st.games.escoba.esMpSplit && st.games.escoba.esMpSplit.moved.played > 0;
  // Queued results are folded in BEFORE the write below, so a queued result and a migration that
  // both land on the same load are saved together rather than one overwriting the other.
  changed = carryTestRecords(st) || changed;   // released games' test plays, once (CARRY_TEST)
  swapInTestGames(st);   // admin-only games: the view below plays into their test record
  const drained = drainPendingResults(st, store.key);
  changed = drained || changed;
  changed = resetKingOfGamesSkeeball(st) || changed;   // one-time, one-device (see the function's note)
  ensureBr(st.games.ballrun); // re-fill BR_DIFFS defaults; migration may have reset `br` to a bare shape
  ensureBrOrbital(st.games.ballrun);
  if (changed) {
    const persisted = persistRaw(st);
    if (drained && persisted) clearPendingResults(store.key);   // only once it is genuinely stored
    if (fromBd && persisted) clearPendingBusinessDeal(fromBd);
    if (movedAny) verifyEscobaMpSplit(st, persisted);
  }
  return st;
}

/** Record one finished game. `difficulty` is the game's own label (easy/normal/hard/expert, or
 *  beginner/intermediate/pro/expert, etc). `won` is true (human won), false (human lost), or null
 *  for a draw (counted in `played` only; draws = played - won - lost). Additive; never overwrites. */
// --- NO HUMAN PLAYS THIS FAST (2026-09-12) ----------------------------------------------------
//
// A player botted Tic Tac Toe: 4,725 games, ONE loss, 1,896 draws, all on one laptop. Matt, after
// it came to light: *"put safeguards in place to prevent him from doing it again... on either of
// these games - or any others."* So this sits in the one place every game's result passes through.
//
// It is a RATE gate, not a cleverness gate, because rate is the only thing every game in this hub
// has in common. Hill Climb could be checked properly (its coins have a conservation law - see
// hill-climb/js/store.js); a "win" in Tic Tac Toe is just a counter, and no arithmetic can tell a
// real one from a typed one. What a counter CANNOT hide is how fast it moved.
//
// RATE_MAX/RATE_WINDOW_MS is 30 results a minute, PER GAME - one every two seconds, sustained for
// a full minute. The fastest game here is Beginner Tic Tac Toe, where a person sprinting takes
// five to eight seconds a game, so the gate sits three to four times above the quickest human
// anyone here could be. That headroom is the point: this must never cost a real player a real
// play (THE LAW rule 1), and the cost of a bot getting a few results through is nil next to the
// cost of one honest play refused.
//
// **Be honest about what it does not do.** A bot that sleeps two seconds between games walks
// straight past it, and nothing client-side can stop somebody typing a number into localStorage
// directly. It removes the thing that actually happened - an unattended script grinding thousands
// of games - and it makes the attempt VISIBLE: every refusal is counted and rides the stats mirror
// to Firebase (js/stats-net.js sends it as the `rate` child, the same additive-diagnostic shape as
// `device` and `announce`), so a device doing this shows up in the data even if a later, slower
// bot gets its results counted.
//
// **If you ever add a game that records a BATCH of results at once, this gate is what will eat
// them.** Nothing here does that today (Skeeball records per rack, Brick Breaker per run, and the
// offline queue bypasses the recorders entirely) - but Baseball is the obvious candidate, since a
// simulated season would bank a hundred-plus games in seconds and look exactly like a bot. Give a
// batch writer its own path through bumpTotals(), the way drainPendingResults() does, rather than
// raising RATE_MAX - the threshold is calibrated against how fast a PERSON can play, and moving it
// to accommodate a simulator would quietly un-calibrate it for every other game.
//
// The refusal happens BEFORE the store is read or touched: each recorder returns null and mutates
// nothing, the same signal recordResult() already gives for an unknown game. Nothing is queued
// either - a throttled result is refused, not deferred - and drainPendingResults() applies the
// offline queue through bumpTotals() directly rather than through these recorders, so a device
// coming back online with a backlog is never mistaken for a bot.
const RATE_KEY = 'gamehub.rate.v1';
const RATE_WINDOW_MS = 60000;
const RATE_MAX = 30;

/** Pure: given the timestamps already seen for a game and `now`, is this one too fast?
 *  Exported for the headless tests; the storage half is below. */
export function rateDecision(stamps, now) {
  const recent = (Array.isArray(stamps) ? stamps : []).filter((t) => Number.isFinite(t) && now - t < RATE_WINDOW_MS);
  return { blocked: recent.length >= RATE_MAX, recent };
}

// --- "+X pts" (2026-11-02, Matt: show points being earned on every wins game's result screen) --------
// The game a recorder is counting right now (set in tooFast's allowed branch, the gate every live recorder
// passes). After a WIN is counted, the game's record is announced as `gamehub:win` {id, d, mode, g}; the hub's
// js/points-toast.js works out the points it added (js/lb-points.js) and shows "+X pts". Display only: the
// event carries a copy, nothing listens for it to write anything.
// 2026-11-16 (Matt: Minesweeper showed no "+1 pt"; "All games should have that"): the event also carries
// `after` (the record once the recorder has finished, copied when the event fires) and `help` (Sudoku /
// Murdoku: hints + mistakes of this solve, null = unknown), so the puzzle boards' points can be shown too.
let _curGame = '';
let _winHelp;
function announceWin(g, d) {
  const help = _winHelp;
  _winHelp = undefined;
  try {
    if (!_curGame || typeof window === 'undefined' || typeof CustomEvent !== 'function') { _curGame = ''; return; }
    const id = _curGame;
    _curGame = '';   // one win per recorder call; a later replay (no tooFast) announces nothing
    const detail = { id, d: String(d == null ? '' : d), mode: _mode ? _mode.key : '', diff: _mode ? _mode.diff : '', g: JSON.parse(JSON.stringify(g)) };
    if (help !== undefined) detail.help = help;
    setTimeout(() => {
      try { detail.after = JSON.parse(JSON.stringify(g)); } catch { /* display only */ }
      try { window.dispatchEvent(new CustomEvent('gamehub:win', { detail })); } catch { /* display only */ }
    }, 0);
  } catch { /* display only: never touches the result */ }
}
function tooFast(gameId) {
  if (!gameId || _replaying) return false;
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(RATE_KEY) || 'null'); } catch { rec = null; }
  if (!rec || typeof rec !== 'object') rec = { seen: {}, blocked: {} };
  if (!rec.seen || typeof rec.seen !== 'object') rec.seen = {};
  if (!rec.blocked || typeof rec.blocked !== 'object') rec.blocked = {};
  const now = Date.now();
  const { blocked, recent } = rateDecision(rec.seen[gameId], now);
  if (blocked) {
    const b = rec.blocked[gameId] || { n: 0, firstAt: now };
    b.n = (b.n | 0) + 1; b.lastAt = now; b.firstAt = b.firstAt || now;
    rec.blocked[gameId] = b;
    rec.seen[gameId] = recent;
    try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch { /* nothing to do */ }
    console.warn(`[game-stats] "${gameId}" result REFUSED: ${RATE_MAX}+ results in ${RATE_WINDOW_MS / 1000}s is faster than anyone can play. Nothing was recorded.`);
    return true;
  }
  _curGame = gameId;
  recent.push(now);
  rec.seen[gameId] = recent;
  try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch { /* a full disk must not block a real play */ }
  if (GAMES.indexOf(gameId) >= 0) noteActivity(gameId, now);
  return false;
}

// --- WHEN each game is played (2026-10-11) ---------------------------------------------------------
//
// Matt: *"I want trends data. What game has the most traction right now? What game do people come
// back to the most?"* The stats store only ever held LIFETIME counters, so "when" had no answer for
// any game but Skeeball. This adds it, in its OWN key so the stats store's shape is untouched:
//
//   localStorage['gamehub.activity.v1'] = { <statsKey()>: { <gameId>: { first, last, w: { <week>: n } } } }
//
// `first`/`last` are ms timestamps; `w` counts plays per week, keyed by that week's MONDAY as a local
// YYYY-MM-DD (bounded: ~52 rows a year per game). Keyed by the store key so two players sharing one
// phone keep separate activity, exactly like their stats. Stamped here, at the one gate EVERY live
// recorder passes (a refused result is not stamped; a replayed queued result is not re-stamped,
// because the drain never calls tooFast). ADDITIVE ONLY: counts increment, `first` never moves
// later, `last` never moves earlier, nothing is pruned. It is a REPORT riding the stats mirror as
// `players/<id>/activity` (js/stats-net.js); no gameplay or stats path reads it back, so it cannot
// change a counter on anybody's phone. js/game-stats-global.js stamps Monopoly Deal and Parchís the
// same way. Read it with `node read-activity.mjs`.
const ACTIVITY_KEY = 'gamehub.activity.v1';

/** Monday of `now`'s local week as YYYY-MM-DD. */
export function activityWeek(now) {
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Pure: fold one play of `gameId` at `now` into an activity slice ({ <gameId>: {...} }). */
export function stampActivity(slice, gameId, now) {
  const a = (slice && typeof slice === 'object' && !Array.isArray(slice)) ? slice : {};
  const g = (a[gameId] && typeof a[gameId] === 'object') ? a[gameId] : (a[gameId] = {});
  if (!g.w || typeof g.w !== 'object' || Array.isArray(g.w)) g.w = {};
  const wk = activityWeek(now);
  g.w[wk] = (g.w[wk] | 0) + 1;
  if (!(+g.first > 0) || now < +g.first) g.first = now;
  if (!(+g.last > 0) || now > +g.last) g.last = now;
  return a;
}

function noteActivity(gameId, now) {
  try {
    const key = statsKey();
    let all = readJSON(ACTIVITY_KEY);
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
    all[key] = stampActivity(all[key], gameId, now);
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify(all));
  } catch (err) {
    console.warn('[game-stats] could not note when this game was played (the result itself is unaffected)', err);
  }
}

/** The ACTIVE player's activity slice, for the stats mirror. `null` until they have played
 *  something since this shipped, so the caller can leave the node alone rather than blank it. */
export function activityReport() {
  const all = readJSON(ACTIVITY_KEY);
  const a = all && typeof all === 'object' ? all[statsKey()] : null;
  return (a && typeof a === 'object' && Object.keys(a).length) ? a : null;
}

/** What this device has refused, for the stats mirror (js/stats-net.js). `null` when nothing has
 *  ever been refused, so the node stays absent on every ordinary device. */
export function rateReport() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(RATE_KEY) || 'null'); } catch { return null; }
  const b = rec && rec.blocked;
  if (!b || typeof b !== 'object' || !Object.keys(b).length) return null;
  return b;
}

// --- QUITTING AND EASIER SETTINGS (2026-10-29, docs/INTEGRITY-CHECKS-SPEC.md "Holes closed 2026-10-29:
// quitting and easier settings") ------------------------------------------------------------------
// Matt's two rules for games against the computer: quitting after your first move is a LOSS (each game
// records it through its own recorder, once, behind its own one-shot guard), and an easier setting still
// counts, never at the top: a table of several computers records at the EASIEST one's difficulty, and a
// shortened match (one hand, first to 1, unlimited reracks...) records ONE step down its own ladder.
// Both only choose the bucket a NEW result goes into; nothing stored is ever re-bucketed (THE LAW 2-5).

/** The easiest of `diffs` on `ladder` (the game's own ids, easiest first). Ids not on the ladder are
 *  ignored; none on it = `fallback`. Pure. */
export function easiestDiff(diffs, ladder, fallback) {
  let best = -1;
  for (const d of Array.isArray(diffs) ? diffs : []) {
    const i = ladder.indexOf(d);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best >= 0 ? ladder[best] : fallback;
}

/** One step down `ladder` (easiest first) for a shortened match; the lowest stays the lowest, an id
 *  not on the ladder is returned unchanged. Pure. */
export function oneTierDown(diff, ladder) {
  const i = ladder.indexOf(diff);
  return i > 0 ? ladder[i - 1] : diff;
}

/** NOT CALLED since 2026-12-28 (Expert released: `recordResult`); kept for the results it filed, which now count at read time
 *  (js/stats-corrections.js flickTestGame). Flick Soccer's then admin-only Expert computer (Matt, 2026-11-06): its results are KEPT, with their mode, in a test
 *  bucket of their own, `games.flicksoccer.fx = { byDiff: {expert: {played, won, lost}}, byMode: {<mode key>:
 *  {expert: {...}}} }` (a new field, rule 5), and counted by NOTHING else: no total, no byDiff, no byMode, no
 *  points, no leaderboard (like Skeeball's `sk.practice`), so an unreleased level never reaches players' screens.
 *  Called inside withMode like every result; the play log carries the mode and detail as usual. */
export function recordFlickSoccerTest(difficulty, won) {
  if (tooFast('flicksoccer')) return null;
  notePlay('flicksoccer', 'recordFlickSoccerTest', arguments);
  const st = loadStats();
  const g = st.games.flicksoccer;
  const d = normDiff(difficulty);
  if (!g.fx || typeof g.fx !== 'object' || Array.isArray(g.fx)) g.fx = {};
  const fx = g.fx;
  const bump = (b) => { b.played = (b.played | 0) + 1; if (won === true) b.won = (b.won | 0) + 1; else if (won === false) b.lost = (b.lost | 0) + 1; };
  if (!fx.byDiff || typeof fx.byDiff !== 'object') fx.byDiff = {};
  bump(fx.byDiff[d] && typeof fx.byDiff[d] === 'object' ? fx.byDiff[d] : (fx.byDiff[d] = bucket()));
  const key = _mode ? _mode.key : NO_MODE;
  if (!_mode) console.error('[game-stats] recordFlickSoccerTest ran OUTSIDE withMode: filed under mode \'?\'');
  if (!fx.byMode || typeof fx.byMode !== 'object') fx.byMode = {};
  const m = fx.byMode[key] && typeof fx.byMode[key] === 'object' ? fx.byMode[key] : (fx.byMode[key] = {});
  bump(m[d] && typeof m[d] === 'object' ? m[d] : (m[d] = bucket()));
  if (_mode) _mode.noted = true;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** PASS AND PLAY (2026-11-16, Matt: "yes build 1"): two or more people on ONE phone. Kept, with its mode,
 *  its detail and who won, in `games.<id>.pp` = { played, byMode: {<mode key>: {<diff>: {played}}},
 *  won: {<seat>: n}, dt: {...} } (a new field, rule 5), and counted by NOTHING else: no total, no byDiff, no
 *  byMode, no points, no leaderboard (the phone's owner played both sides). `winner` = the winning seat's
 *  label ('p1', 'p2', 'p3', or 'draw'); `names` = the names typed for each seat, in seat order (play log only).
 *  Called inside withMode like every result; the play log carries the mode, the detail and the names. */
export function recordPassPlay(gameId, winner, names) {
  if (tooFast(gameId)) return null;
  notePlay(gameId, 'recordPassPlay', arguments);
  if (GAMES.indexOf(gameId) < 0) return null;
  const st = loadStats();
  const g = st.games[gameId];
  if (!g.pp || typeof g.pp !== 'object' || Array.isArray(g.pp)) g.pp = {};
  const pp = g.pp;
  pp.played = Math.max(0, +pp.played || 0) + 1;
  const w = String(winner == null ? 'none' : winner).replace(MODE_PART_RE, '').slice(0, 12) || 'none';
  if (!pp.won || typeof pp.won !== 'object' || Array.isArray(pp.won)) pp.won = {};
  pp.won[w] = Math.max(0, +pp.won[w] || 0) + 1;
  const key = _mode ? _mode.key : NO_MODE;
  const diff = _mode ? _mode.diff : '-';
  if (!_mode) console.error('[game-stats] recordPassPlay ran OUTSIDE withMode: filed under mode \'?\'');
  if (!pp.byMode || typeof pp.byMode !== 'object' || Array.isArray(pp.byMode)) pp.byMode = {};
  const m = pp.byMode[key] && typeof pp.byMode[key] === 'object' ? pp.byMode[key] : (pp.byMode[key] = {});
  const b = m[diff] && typeof m[diff] === 'object' ? m[diff] : (m[diff] = {});
  b.played = Math.max(0, +b.played || 0) + 1;
  if (_mode && _mode.dt) noteDetail(pp, _mode.dt);
  if (_mode) _mode.noted = true;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

export function recordResult(gameId, difficulty, won) {
  if (tooFast(gameId)) return null;
  notePlay(gameId, 'recordResult', arguments);
  if (GAMES.indexOf(gameId) < 0) return null;
  const st = loadStats();
  bumpTotals(st.games[gameId], normDiff(difficulty), won);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Spelling Bee: a puzzle already counted as PLAYED (recordResult(..., null) at its first word) reaches
 *  Genius, so only the win is added (Matt, 2026-10-28: "Why would you only count it if someone reaches
 *  Genius?"). Before that day a puzzle was recorded only at Genius, played and won together. */
export function recordSpellingBeeGenius() {
  if (tooFast('spellingbee')) return null;
  notePlay('spellingbee', 'recordSpellingBeeGenius', arguments);
  const st = loadStats();
  const g = st.games.spellingbee;
  if (!g.byDiff.daily) g.byDiff.daily = bucket();
  g.total.won += 1; g.byDiff.daily.won += 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** A voided online match (js/stats-corrections.js, VOIDED_MATCHES) that this device had
 *  already counted. Noted as `games.<gameId>.vd[<matchId>] = 'won' | 'lost' | 'draw'` so the display
 *  layer (correctStats) can take it back out. ADDITIVE and idempotent: no counter is touched (THE LAW
 *  rule 2), the note is never removed, and un-voiding the match makes it count again. Not rate-gated:
 *  it is not a play. Returns true once the note is stored. */
export function noteVoidedResult(gameId, matchId, result) {
  noteCall('noteVoidedResult', arguments);
  if (GAMES.indexOf(gameId) < 0 || !/^[a-z0-9]{6,24}$/.test(String(matchId || ''))) return false;
  if (!['won', 'lost', 'draw'].includes(result)) return false;
  const st = loadStats();
  const g = st.games[gameId];
  if (!g.vd || typeof g.vd !== 'object' || Array.isArray(g.vd)) g.vd = {};
  if (g.vd[matchId]) return true;
  g.vd[matchId] = result;
  st.updatedAt = new Date().toISOString();
  return persist(st);
}

/** Connect 4: record a finished game with WHO MOVED FIRST. Maintains total/byDiff (as recordResult)
 *  AND the who-moved-first grid. `firstMove` is 'player' or 'computer'; `difficulty` is the player's
 *  pick (easy/medium/hard/expert). A draw (won === null) counts in totals only, never in the grid. */
export function recordConnect4(difficulty, firstMove, won) {
  if (tooFast('connect4')) return null;
  notePlay('connect4', 'recordConnect4', arguments);
  const st = loadStats();
  const g = st.games.connect4;
  const d = normDiff(difficulty);
  bumpTotals(g, d, won);
  ensureGrid(g);
  const side = firstMove === 'computer' ? 'computer' : 'player';
  if (C4_DIFFS.indexOf(d) >= 0) {
    const c = g.grid[side][d];
    if (won === true) c.w += 1; else if (won === false) c.l += 1;
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Chinchón: record a finished match. Maintains total/byDiff (as recordResult) AND the close-quality
 *  counters `cc` from this match's per-round tallies. `extras` = { closed, minusTen, chinchons }. */
export function recordChinchon(difficulty, won, extras) {
  if (tooFast('chinchon')) return null;
  notePlay('chinchon', 'recordChinchon', arguments);
  const st = loadStats();
  const g = st.games.chinchon;
  bumpTotals(g, normDiff(difficulty), won);
  ensureCc(g);
  const e = extras || {};
  g.cc.closed += e.closed | 0;
  g.cc.minusTen += e.minusTen | 0;
  g.cc.chinchons += e.chinchons | 0;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Nuts & Bolts: record ONE solved level. A solo puzzle has no opponent and no loss state, so a
 *  solve counts as played+won and `lost` is never touched (the shared readers - family sync and
 *  admin Player Insights - only read `total`). `tier` is the difficulty the level was solved on
 *  (easy|medium|hard|extraHard); it lands in `byDiff` so levels-beaten-per-tier aggregates across a
 *  person's devices for free, and `nb.bestByTier` keeps the furthest level reached in each. Solves
 *  recorded before tiers were tracked simply have no byDiff entry; `nb.solved` stays the true total.
 *  Additive; never overwrites. Its own save (gamehub.nutsbolts.v1) is never read here. */

/**
 * Sudoku: one solved puzzle. `tooFast` first, before the store is even read (test-rate-guard.mjs's
 * structural sweep fails a recorder that reads before guarding). WRITES ARE ADDITIVE ONLY (THE
 * LAW rule 2): counters increment, `bestTimeMs[tier]` takes Math.min but ONLY against a nonzero
 * prior value - 0 means "never set", exactly Battleship's `fewestShotsWin` sentinel, and is never
 * written as a real time.
 */
export function recordSudoku(tier, extras = {}) {
  if (tooFast('sudoku')) return null;
  notePlay('sudoku', 'recordSudoku', arguments);
  const st = loadStats();
  const g = st.games.sudoku;
  ensureSd(g);
  const timeMs = Math.max(0, extras.timeMs | 0);
  const mistakes = Math.max(0, extras.mistakes | 0);
  const hints = Math.max(0, extras.hints | 0);
  const t = SD_TIERS.indexOf(normDiff(tier)) >= 0 ? normDiff(tier) : null;
  // NO-HINT SOLVES (2026-10-29, Matt: hint solves are wins "but ranked below"). The first solve
  // recorded on this build snapshots what the record held BEFORE hint use was tracked per solve
  // (`sd.pre`: lifetime hints and wins per tier; written once, never changed), then every solve
  // with zero hints adds one to `sd.clean[tier]`. Legacy wins count as no-hint only when proven:
  // `pre.hints` 0 means none of them used a hint (js/players-agg.js sdNoHintOf). Additive only.
  if (!g.sd.pre || typeof g.sd.pre !== 'object' || Array.isArray(g.sd.pre)) {
    const won = {};
    for (const k of SD_TIERS) won[k] = ((g.byDiff[k] || {}).won) | 0;
    g.sd.pre = { hints: g.sd.hints | 0, won };
  }
  if (!g.sd.clean || typeof g.sd.clean !== 'object' || Array.isArray(g.sd.clean)) g.sd.clean = {};
  // A MISTAKE counts like a hint here (Matt, 2026-10-29): the mistakes counter flags each wrong digit
  // the moment it is placed, so guessing and watching it is help. Solves recorded before that date
  // keep the bucket they were given (never re-bucketed).
  if (t && hints === 0 && mistakes === 0) g.sd.clean[t] = (g.sd.clean[t] | 0) + 1;
  // HOW MUCH HELP a solve used (2026-11-03, Matt: "hints should always reduce how many points you get"): solves
  // with help counted per level by 1, 2, or 3+ hints and mistakes (`sd.hc[tier].h1|h2|h3`), so points can step
  // down the Arrow Maze way (js/puzzle-points.js). New field; additive; nothing before it is re-bucketed.
  if (t && hints + mistakes > 0) {
    if (!g.sd.hc || typeof g.sd.hc !== 'object' || Array.isArray(g.sd.hc)) g.sd.hc = {};
    const b = g.sd.hc[t] && typeof g.sd.hc[t] === 'object' ? g.sd.hc[t] : (g.sd.hc[t] = {});
    const k = hints + mistakes === 1 ? 'h1' : hints + mistakes === 2 ? 'h2' : 'h3';
    b[k] = (b[k] | 0) + 1;
    g.sd.hcHelp = (g.sd.hcHelp | 0) + hints + mistakes;   // the help these counted solves used (js/puzzle-points.js oldHelpHeavy)
  }
  g.total.played += 1;
  g.total.won += 1;
  _winHelp = hints + mistakes;   // display only: the "+X pts" pill (js/points-toast.js)
  noteMode(g, true, t || normDiff(tier));
  g.sd.solved += 1;
  if (mistakes === 0 && hints === 0) g.sd.perfect += 1;
  g.sd.hints += hints;
  g.sd.mistakes += mistakes;
  if (t) {
    if (!g.byDiff[t]) g.byDiff[t] = bucket();
    g.byDiff[t].played += 1; g.byDiff[t].won += 1;
    if (!g.sd.bestTimeMs || typeof g.sd.bestTimeMs !== 'object') g.sd.bestTimeMs = {};
    if (timeMs > 0) {
      const cur = g.sd.bestTimeMs[t] | 0;
      g.sd.bestTimeMs[t] = cur > 0 ? Math.min(cur, timeMs) : timeMs;
    }
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Murdoku: one solved case (2026-10-29; it was `recordResult('murdoku', tier, true)`, and still
 *  counts exactly that in total/byDiff). Also feeds the `mu` sub-counter: `clean[tier]` = solves with
 *  NO hint, `hinted[tier]` = solves that used one, `hints` = hints used in solved cases. `hints` is
 *  the count from the case's save, or null when unknown (a case started before hints were saved):
 *  an unknown solve is a win in neither sub-count, so it ranks with hint solves (never fabricated).
 *  Hint solves are wins, ranked below every no-hint solve (Matt, 2026-10-29). Additive only. */
export function recordMurdoku(tier, { hints } = {}) {
  if (tooFast('murdoku')) return null;
  notePlay('murdoku', 'recordMurdoku', arguments);
  const st = loadStats();
  const g = st.games.murdoku;
  const d = normDiff(tier);
  const h = Number.isInteger(hints) && hints >= 0 ? hints : null;
  _winHelp = h;   // display only: the "+X pts" pill (js/points-toast.js)
  bumpTotals(g, d, true);
  if (!g.mu || typeof g.mu !== 'object' || Array.isArray(g.mu)) g.mu = { clean: {}, hinted: {}, hints: 0 };
  for (const k of ['clean', 'hinted']) if (!g.mu[k] || typeof g.mu[k] !== 'object' || Array.isArray(g.mu[k])) g.mu[k] = {};
  if (!Number.isFinite(g.mu.hints)) g.mu.hints = 0;
  if (h === 0) g.mu.clean[d] = (g.mu.clean[d] | 0) + 1;
  else if (h > 0) { g.mu.hinted[d] = (g.mu.hinted[d] | 0) + 1; g.mu.hints += h; }
  // How many hints, per level (2026-11-03, the same as Sudoku's `sd.hc`): `mu.hc[tier].h1|h2|h3` (3 = 3 or more).
  if (h > 0) {
    if (!g.mu.hc || typeof g.mu.hc !== 'object' || Array.isArray(g.mu.hc)) g.mu.hc = {};
    const b = g.mu.hc[d] && typeof g.mu.hc[d] === 'object' ? g.mu.hc[d] : (g.mu.hc[d] = {});
    const k = h === 1 ? 'h1' : h === 2 ? 'h2' : 'h3';
    b[k] = (b[k] | 0) + 1;
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Contexto: one finished puzzle. `lang` ('en'|'es', the word set played) keys byDiff, so the
 *  per-language play count is kept; it maps to no difficulty tier. `won` false = gave up.
 *  `extras` = { guesses, hints }: typed guesses (the winning one included) and hints used.
 *  WRITES ARE ADDITIVE ONLY (THE LAW rule 2); `fewest` takes Math.min against a nonzero prior. */
export function recordContexto(lang, won, extras = {}) {
  if (tooFast('contexto')) return null;
  notePlay('contexto', 'recordContexto', arguments);
  const st = loadStats();
  const g = st.games.contexto;
  ensureCt(g);
  const guesses = Math.max(0, extras.guesses | 0);
  const hints = Math.max(0, extras.hints | 0);
  bumpTotals(g, lang === 'es' ? 'es' : 'en', won === true);
  g.ct.hints += hints;
  if (won === true) {
    g.ct.solved += 1;
    g.ct.guesses += guesses;
    if (hints === 0) g.ct.noHint += 1;
    else if (hints === 1) g.ct.silver += 1;
    else if (hints === 2) g.ct.bronze += 1;
    if (guesses > 0) g.ct.fewest = g.ct.fewest > 0 ? Math.min(g.ct.fewest, guesses) : guesses;
    // Fewest guesses on a NO-HINT solve (2026-11-02, Matt: a 1-guess solve after 8 hints "shouldn't count").
    // A new field, so `fewest` (every solve) keeps its meaning (rule 5); shown as "Fewest guesses".
    if (hints === 0 && guesses > 0) g.ct.fewestNH = g.ct.fewestNH > 0 ? Math.min(g.ct.fewestNH, guesses) : guesses;
  }
  // The DAILY board (2026-10-30, Matt's approved mockup): a puzzle finished on its own day, by the
  // server's live clock (contexto/js/ui.js decides `daily`), is counted a second time here, apart.
  // Additive; older plays never recorded their day, so they count only on the All board.
  if (extras.daily === true) {
    if (!g.ct.d || typeof g.ct.d !== 'object') g.ct.d = {};
    const d = g.ct.d;
    for (const k of ['played', 'solved', 'guesses', 'hints', 'noHint', 'silver', 'bronze']) if (!Number.isFinite(d[k])) d[k] = 0;
    d.played += 1;
    d.hints += hints;
    if (won === true) {
      d.solved += 1;
      d.guesses += guesses;
      if (hints === 0) d.noHint += 1;
      else if (hints === 1) d.silver += 1;
      else if (hints === 2) d.bronze += 1;
    }
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Contexto's no-hint fewest from the phone's own save (2026-11-02): every puzzle this phone kept, so solves
 *  from before `fewestNH` existed count too. Only ever lowers a positive best (rule 2); not a play, so no
 *  rate gate or play log. Returns true when it wrote. */
export function noteContextoFewestNoHint(n) {
  noteCall('noteContextoFewestNoHint', arguments);
  const v = Math.floor(Number(n));
  if (!(v > 0)) return false;
  const st = loadStats();
  const g = st.games.contexto;
  if (!g || !g.ct || !((g.ct.noHint | 0) > 0)) return false;   // no no-hint solve recorded for this player
  if (g.ct.fewestNH > 0 && g.ct.fewestNH <= v) return false;
  g.ct.fewestNH = v;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return true;
}

/** Minesweeper: one finished board, won or lost.
 *
 *  Unlike Sudoku (which only ever records a solve) this game has a real loss state, so `played`
 *  counts every finished board and `won` only a cleared one - the ordinary competitive shape, even
 *  though the opponent is the board. `js/players-agg.js`'s SOLO set still holds it, following
 *  Sudoku: a cleared board is a run, not a win over a person.
 *
 *  A LOSS STILL WRITES. It counts the play, the tier bucket and the correct flags, and it leaves
 *  `bestTimeMs` alone (there is no time to record for a board you did not finish). Dropping the
 *  losing plays would make the win rate a lie and lose real history (rule 1).
 *
 *  `extras` = { timeMs, cleared, flagsRight, mines }. `cleared` is a PERCENTAGE of this one board
 *  and is deliberately not accumulated: a lifetime sum of percentages is not a number that means
 *  anything (rule 4, never fabricate a metric).
 */
export function recordMinesweeper(level, won, extras = {}) {
  if (tooFast('minesweeper')) return null;
  notePlay('minesweeper', 'recordMinesweeper', arguments);
  const st = loadStats();
  const g = st.games.minesweeper;
  ensureMs(g);
  const lvKey = MS_LEVELS.indexOf(normDiff(level)) >= 0 ? normDiff(level) : null;
  // A NO-GUESS TEST ROUND (2026-10-15, Matt testing it before anyone else gets it: "I'll need a way
  // to cancel or ignore certain rounds"): kept in its own bucket, `ms.practice[level]` = {played,
  // won}, and counted by NOTHING else (no total, no tier, no best, no leaderboard).
  // The game stopped sending `practice` on 2026-10-16 (Matt: "Make my games count"; no-guess boards
  // now take the normal path below, plus `ms.noGuess`). Kept for a phone still on the old build,
  // and the bucket stays where it is (rule 5).
  if (extras.practice) {
    if (!g.ms.practice || typeof g.ms.practice !== 'object') g.ms.practice = {};
    if (lvKey) {
      const b = g.ms.practice[lvKey] || (g.ms.practice[lvKey] = { played: 0, won: 0 });
      b.played = (b.played | 0) + 1;
      if (won) b.won = (b.won | 0) + 1;
    }
    st.updatedAt = new Date().toISOString();
    persist(st);
    return st;
  }
  const timeMs = Math.max(0, extras.timeMs | 0);
  const flagsRight = Math.max(0, extras.flagsRight | 0);
  const lv = MS_LEVELS.indexOf(normDiff(level)) >= 0 ? normDiff(level) : null;
  g.total.played += 1;
  if (won) g.total.won += 1; else g.total.lost += 1;
  noteMode(g, !!won, lv || normDiff(level));
  g.ms.flagsRight += flagsRight;
  if (won) g.ms.cleared += 1;
  if (lv) {
    if (!g.byDiff[lv]) g.byDiff[lv] = bucket();
    g.byDiff[lv].played += 1;
    if (won) g.byDiff[lv].won += 1; else g.byDiff[lv].lost += 1;
    if (!g.ms.bestTimeMs || typeof g.ms.bestTimeMs !== 'object') g.ms.bestTimeMs = {};
    if (won && timeMs > 0) {
      const cur = g.ms.bestTimeMs[lv] | 0;
      g.ms.bestTimeMs[lv] = cur > 0 ? Math.min(cur, timeMs) : timeMs;
    }
    // How close a board got (Matt, 2026-10-15: "What's the closest Ana has gotten to beating
    // hard?"). A win is 100. Only ever improves (rule 2).
    // WHY A BOARD WAS LOST (2026-10-15, Matt: "record why people lose"): `ms.lossBy[level][cause]`,
    // additive counters, cause from minesweeper/js/engine.js lossCause(). A report: nothing in the
    // game reads it; tools/read-minesweeper.mjs does.
    if (!won && MS_LOSS_CAUSES.includes(extras.cause)) {
      if (!g.ms.lossBy || typeof g.ms.lossBy !== 'object') g.ms.lossBy = {};
      const m = g.ms.lossBy[lv] || (g.ms.lossBy[lv] = {});
      m[extras.cause] = (m[extras.cause] | 0) + 1;
    }
    // NO-GUESS boards (2026-10-16): they count above like any board; this only says how many of a
    // level's plays were no-guess, so they can always be told apart later. Additive, a report.
    if (extras.noGuess) {
      if (!g.ms.noGuess || typeof g.ms.noGuess !== 'object') g.ms.noGuess = {};
      const n = g.ms.noGuess[lv] || (g.ms.noGuess[lv] = { played: 0, won: 0 });
      n.played = (n.played | 0) + 1;
      if (won) n.won = (n.won | 0) + 1;
    }
    const pct = won ? 100 : Math.min(100, Math.max(0, Math.round(+extras.cleared || 0)));
    if (!g.ms.bestClearedPct || typeof g.ms.bestClearedPct !== 'object') g.ms.bestClearedPct = {};
    g.ms.bestClearedPct[lv] = Math.max(g.ms.bestClearedPct[lv] | 0, pct);
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Arrow Maze: one level cleared (2026-10-13). Counts exactly what recordResult('wayout', tier,
 *  true) always counted (one play and one win, in total and in that tier's bucket), and, when the
 *  level was TIMED from its first tap, appends the finish to that tier's `log`.
 *
 *  `f` = { timeMs, penaltyMs, arrows, rounds, mistakes, hints, timed, level, gen } (`level` = the
 *  ladder level and `gen` its board generator, since 2026-10-14). A level resumed from a save
 *  made before the timer existed has no honest time, so `timed` is false and only the solve counts
 *  (rule 4: never invent a number). */
export function recordWayOut(tier, f = {}) {
  if (tooFast('wayout')) return null;
  notePlay('wayout', 'recordWayOut', arguments);
  const st = loadStats();
  const g = st.games.wayout;
  ensureWo(g);
  const d = normDiff(tier);
  // ONE LEVEL, ONE SCORE PER PERSON (2026-10-29, js/arrow-maze-time.js): which level this was (today's
  // number in its band, `f.n`) goes into the band's level set `wo.cl`; the first such clear on this
  // record snapshots what came before (`wo.leg[band]`, written once), which keeps counting as it did.
  const ln = Math.floor(Number(f.n) || 0);
  const tracked = WO_TIERS.includes(d) && ln >= 1 && ln <= 1e6;
  if (tracked) {
    if (!isObj(g.wo.leg)) g.wo.leg = {};
    if (!isObj(g.wo.leg[d])) g.wo.leg[d] = { w: ((g.byDiff[d] || {}).won) | 0, n: g.wo.ptsN[d] | 0, p: g.wo.pts[d] | 0, e: ln };
    // When this record first cleared the level (2026-10-29, js/arrow-maze-time.js woCapCl): the
    // server's time when the game knows it (`f.at`), written once.
    if (!isObj(g.wo.ct)) g.wo.ct = {};
    if (!isObj(g.wo.ct[d])) g.wo.ct[d] = {};
    if (!(Number(g.wo.ct[d]['L' + ln]) > 0)) g.wo.ct[d]['L' + ln] = Math.floor(Number(f.at)) > 0 ? Math.floor(Number(f.at)) : playNow();
  }
  bumpTotals(g, d, true);
  const t = Math.round(Math.max(0, +f.timeMs || 0) + Math.max(0, +f.penaltyMs || 0));
  const a = Math.max(0, f.arrows | 0), r = Math.max(0, f.rounds | 0);
  let earned = woEarnedPoints(d, 0, f.gen | 0);   // an untimed level keeps its full points (nothing invented)
  if (f.timed && WO_TIERS.includes(d) && t > 0 && a > 0 && r > 0) {
    const m = Math.max(0, f.mistakes | 0), h = Math.max(0, f.hints | 0);
    // Hearts lost in the CLEARING try (`f.tm`, 2026-11-16): a failed try's hearts no longer cost points
    // (Matt). `m` stays every heart lost on the level, as the clock's penalties count them.
    const tm = Number.isFinite(Number(f.tm)) && f.tm !== null ? Math.min(m, Math.max(0, Math.floor(Number(f.tm)))) : m;
    // Slips carried from earlier attempts of this level (New game, another storage: 2026-10-29) are
    // scored too; `s` keeps the number scored when it is more than tm + h, and `p` the slips from
    // before this attempt, which a replay of it can never win back.
    const slips = Math.max(tm + h, Math.max(0, Math.floor(Number(f.slips) || 0)));
    // HINTS CARRY OVER (Matt, 2026-10-29): the clearing try's own hints count as slips a replay can
    // never win back (only its lost hearts can be), so a level first cleared with hints keeps those
    // points even after a clean Replay.
    const prior = Math.max(0, Math.floor(Number(f.prior) || 0), h);
    g.wo.timed[d] += 1;
    g.wo.mistakes += m;
    g.wo.hints += h;
    const e = { t, a, r, m, h };
    if (tm < m) e.tm = tm;
    if (slips > tm + h) e.s = slips;
    if (prior > 0) e.p = prior;
    // Since the ladder (2026-10-14): which ladder level it was, on which board generator, and when.
    // Additive fields; kept so time can come back into the score once there is enough of it (Matt).
    if ((f.level | 0) > 0) e.l = f.level | 0;
    if ((f.gen | 0) > 0) e.g = f.gen | 0;
    e.d = playNow();
    g.wo.log[d] = g.wo.log[d].concat([e]);
    // Hints and lost lives cost points from 2026-10-17 (woEarnedPoints): a timed level's slips are
    // known, so it is scored with them. An untimed one keeps its full points (nothing invented).
    earned = woEarnedPoints(d, slips, f.gen | 0);
    g.wo.pts[d] += earned;
    g.wo.ptsN[d] += 1;
  }
  if (tracked) {
    if (!isObj(g.wo.cl)) g.wo.cl = {};
    g.wo.cl[d] = woClSet(g.wo.cl[d], ln, earned);
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Arrow Maze: one REPLAY of a level that earned less than its full points (2026-10-26; see
 *  js/arrow-maze-time.js, "REPLAY"). Not a level cleared: totals, byDiff, timed and ptsN are not
 *  touched. Only a better result adds, and only the difference, to `wo.pts[band]`; every replay is
 *  kept raw in `wo.replay[band]`. `f` = { timeMs, penaltyMs, arrows, rounds, mistakes, hints, level,
 *  gen } with `level` / `gen` exactly the replayed log entry's `l` / `g`. Returns the points added
 *  (0 or more), or null when refused. */
export function recordWayOutReplay(tier, f = {}) {
  if (!WO_TIERS.includes(normDiff(tier))) return null;
  if (tooFast('wayout')) return null;
  notePlay('wayout', 'recordWayOutReplay', arguments);
  const d = normDiff(tier);
  const l = f.level | 0, gen = f.gen | 0;
  const t = Math.round(Math.max(0, +f.timeMs || 0) + Math.max(0, +f.penaltyMs || 0));
  const a = Math.max(0, f.arrows | 0), r = Math.max(0, f.rounds | 0);
  if (!(l > 0) || !(gen > 0) || !(t > 0) || !(a > 0) || !(r > 0)) return null;
  const st = loadStats();
  const g = st.games.wayout;
  ensureWo(g);
  const m = Math.max(0, f.mistakes | 0), h = Math.max(0, f.hints | 0);
  const miss = woMissed(g, d).find((x) => x.l === l && x.g === gen);
  // Slips of earlier tries of this replay, and slips from before the level's clearing attempt (the
  // log's `p`), are scored too (2026-10-29): a replay never pays past them.
  const slips = Math.max(m + h, Math.max(0, Math.floor(Number(f.slips) || 0)), miss ? miss.p : 0);
  const earned = woEarnedPoints(d, slips, gen);   // an old Expert board's level replays at its old points
  const up = miss ? Math.max(0, earned - miss.best) : 0;
  if (!g.wo.replay) g.wo.replay = {};
  const e = { t, a, r, m, h, l, g: gen, d: playNow(), u: up };
  if (slips > m + h) e.s = slips;
  g.wo.replay[d] = woReplayList(g.wo.replay[d]).concat([e]);
  g.wo.pts[d] += up;
  // The level set (2026-10-29): a level in it improves there; a legacy level's gain is legacy points.
  const n = woShownLevel(d, l, gen);
  if (isObj(g.wo.cl) && woClMap(g.wo.cl[d]).has(n)) g.wo.cl[d] = woClSet(g.wo.cl[d], n, earned);
  else if (isObj(g.wo.leg) && isObj(g.wo.leg[d])) g.wo.leg[d].p = (Math.max(0, Math.floor(Number(g.wo.leg[d].p) || 0))) + up;
  noteMode(g, null, d);   // a replay: its mode noted as played (no win: the level was already won)
  st.updatedAt = new Date().toISOString();
  persist(st);
  return up;
}

/** ONE-TIME REPAIR (2026-11-16), one phone: Matt ran out of lives on Arrow Maze Hard 247 (3 hearts),
 *  cleared it with no mistakes on Try again (Mon Nov 16, 12:30 PM ET) and got 1 point instead of 4
 *  ("That's not right"). From today a failed try's hearts do not cost points (log `tm`); this applies
 *  that rule to that one clear: its log entry gets `tm: 0` and the level's points go up to 4 (best
 *  only, as a Replay would). Acts only on code QZCC4 and only where that exact log entry is (3 hearts
 *  lost, no hints, nothing carried). Stamped once verified by re-read. Returns the points added. */
export function repairWayOutTry1116(t = {}) {
  const STAMP = 'gamehub.repair.wo1116.v1';
  try {
    if (localStorage.getItem(STAMP)) return 0;
    if (activeCode() !== (t.code || 'QZCC4')) return 0;
    const st = loadStats();
    const g = st.games.wayout;
    if (!g || !isObj(g.wo) || !isObj(g.wo.log) || !Array.isArray(g.wo.log.hard)) return 0;
    const from = Date.UTC(2026, 10, 16, 17, 0), to = Date.UTC(2026, 10, 16, 18, 0);
    const i = g.wo.log.hard.findIndex((e) => e && e.l === 247 && e.g === 11 && e.m === 3 && (e.h | 0) === 0
      && e.tm == null && e.s == null && e.p == null && e.d >= from && e.d < to);
    if (i < 0) return 0;
    const was = woEarnedPoints('hard', 3, 11), now = woEarnedPoints('hard', 0, 11);
    const up = Math.max(0, now - was);
    g.wo.log.hard[i] = { ...g.wo.log.hard[i], tm: 0 };
    if (isObj(g.wo.pts)) g.wo.pts.hard = (Math.max(0, Math.floor(Number(g.wo.pts.hard) || 0))) + up;
    if (!isObj(g.wo.cl)) g.wo.cl = {};
    g.wo.cl.hard = woClSet(g.wo.cl.hard, 247, now);
    st.updatedAt = new Date().toISOString();
    if (!persistRaw(st)) { console.error('[game-stats] Arrow Maze repair 11-16 NOT saved'); return 0; }
    const back = loadStats().games.wayout.wo;
    if (!(back.log.hard[i] && back.log.hard[i].tm === 0 && woClMap(back.cl.hard).get(247) === now)) {
      console.error('[game-stats] Arrow Maze repair 11-16: re-read does not match');
      return 0;
    }
    localStorage.setItem(STAMP, String(Date.now()));
    return up;
  } catch (err) {
    console.error('[game-stats] Arrow Maze repair 11-16 threw', err);
    return 0;
  }
}

/** Arrow Maze: the slips (hints and hearts lost) stored for level `n` of `band` reached `slips`
 *  (2026-10-29). Kept as `wo.sl[band]['L<n>']`, the most ever seen (max only), so the person's other
 *  storages see a level that was learned with hints (js/arrow-maze-time.js, "SLIPS STAY WITH THE
 *  LEVEL"). Not a play, so not rate-gated. Returns true once stored. */
export function noteWayOutSlips(band, n, slips, at) {
  const d = normDiff(band), L = Math.floor(Number(n) || 0), s = Math.max(0, Math.floor(Number(slips) || 0));
  if (!WO_TIERS.includes(d) || !(L >= 1) || L > 1e6 || !(s > 0)) return false;
  notePlay('wayout', 'noteWayOutSlips', arguments);
  const st = loadStats();
  const g = st.games.wayout;
  ensureWo(g);
  if (!isObj(g.wo.sl)) g.wo.sl = {};
  if (!isObj(g.wo.sl[d])) g.wo.sl[d] = {};
  const k = 'L' + L;
  // When the first slip on this level was stored (2026-10-29, woCapCl): written once.
  if (!isObj(g.wo.sf)) g.wo.sf = {};
  if (!isObj(g.wo.sf[d])) g.wo.sf[d] = {};
  const stamp = !(Number(g.wo.sf[d][k]) > 0);
  if (stamp) g.wo.sf[d][k] = Math.floor(Number(at)) > 0 ? Math.floor(Number(at)) : playNow();
  if (!stamp && (Math.floor(Number(g.wo.sl[d][k]) || 0)) >= s) return true;
  g.wo.sl[d][k] = Math.max(s, Math.floor(Number(g.wo.sl[d][k]) || 0));
  st.updatedAt = new Date().toISOString();
  return persist(st);
}

/** Arrow Maze RUSH: one run ended (2026-10-14). Its own branch, `wo.rush`, created on the first run;
 *  nothing else in the record moves (a run is not a level cleared, so no points and no play count).
 *  Every run is kept raw; a run lost by LEAVING the app (`left`) is kept and never counted (Matt:
 *  "If someone leaves the app, they lose that round"); a counted run can only RAISE its week's best.
 *
 *  `run` = { arrows, boards, ms, mistakes, seed, left, at } (`at` = when it ended, default now). */
export function recordWayOutRush(mode, run = {}) {
  if (!RUSH_MODES.includes(mode)) return null;
  if (tooFast('wayout')) return null;
  notePlay('wayout', 'recordWayOutRush', arguments);
  const st = loadStats();
  const g = st.games.wayout;
  ensureWo(g);
  if (!g.wo.rush || typeof g.wo.rush !== 'object' || Array.isArray(g.wo.rush)) g.wo.rush = {};
  const r = g.wo.rush;
  if (!r.runs || typeof r.runs !== 'object' || Array.isArray(r.runs)) r.runs = {};
  if (!r.best || typeof r.best !== 'object' || Array.isArray(r.best)) r.best = {};
  for (const m of RUSH_MODES) { r.runs[m] = woRushRuns(r.runs[m]); r.best[m] = woRushBestMap(r.best[m]); }
  const d = Math.floor(+run.at) > 0 ? Math.floor(+run.at) : playNow();
  const e = { s: Math.max(0, run.arrows | 0), b: Math.max(0, run.boards | 0), ms: Math.max(0, Math.round(+run.ms || 0)),
    m: Math.max(0, run.mistakes | 0), d, w: woWeekKey(d) };
  if (Number.isFinite(+run.seed)) e.sd = +run.seed;
  if (run.left) e.left = 1;
  // `late` (2026-10-29): the run ended after its week was over by the server's clock (a phone clock
  // set back), or with the phone's clock known to be wrong. Kept, never counted (way-out/js/ui.js).
  if (run.late) e.late = 1;
  Object.assign(e, woRushExtras(run));   // the tuning data (bt, ba, bc, mx, mb, pk, gn, pn, res, rv)
  r.runs[mode] = r.runs[mode].concat([e]);
  if (!e.left && !e.late) r.best[mode][e.w] = Math.max(r.best[mode][e.w] ?? -1, e.s);
  noteMode(g, null, 'rush');   // a Rush run: its mode noted as played (it adds no win)
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Gridlock: one level solved (2026-10-14). One play and one win in total and in the level's band
 *  (a replay counts again there: it was played and solved), and the level's ladder 2 entry in
 *  `gl.lv2` only ever IMPROVES: fewest moves (Math.min), stars (Math.max), and the crown: `c` = 1
 *  only for a solve with no hint in the attempt AND no hint ever used on that level here (`gl.hint`),
 *  stamped with the time `t` it was first earned. Points are read from these maps
 *  (js/gridlock-points.js), so a replay or a second phone never adds points.
 *
 *  `f` = { level, moves, stars, hints }. A level number that is not a positive integer, or a solve
 *  with no moves, records the play but writes no level entry (rule 4: never invent a level). */
export function recordGridlock(band, f = {}) {
  if (tooFast('gridlock')) return null;
  notePlay('gridlock', 'recordGridlock', arguments);
  const st = loadStats();
  const g = st.games.gridlock;
  ensureGl(g);
  bumpTotals(g, normDiff(band), true);
  const n = Math.floor(Number(f.level) || 0), m = Math.floor(Number(f.moves) || 0);
  const h = Math.max(0, Math.floor(Number(f.hints) || 0));
  g.gl.hints += h;
  if (n >= 1 && m >= 1) {
    const s = Math.max(1, Math.min(3, Math.floor(Number(f.stars) || 1)));
    const c = h === 0 && !(Number(g.gl.hint['L' + n]) > 0) ? 1 : 0;
    const e = { m, s, c };
    // The crown's time decides it against a hint on another phone (gridlock-points glCrowned), so it
    // is the SERVER's time when the game knows it (`f.at`, 2026-10-29), not the phone's alone.
    if (c) e.t = Math.floor(Number(f.at)) > 0 ? Math.floor(Number(f.at)) : playNow();
    g.gl.lv2['L' + n] = glBest(g.gl.lv2['L' + n], e);
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Gridlock: a hint was used on ladder 2 level n. Keeps the FIRST time only (it never moves later,
 *  THE LAW rule 2's direction for this field: the earliest hint is the fact). Not a play, so not
 *  rate-gated. From then on that level earns half its points and no crown, unless it had already been
 *  solved with no hint before (js/gridlock-points.js glCrowned). */
export function recordGridlockHint(level, at) {
  notePlay('gridlock', 'recordGridlockHint', arguments);
  const n = Math.floor(Number(level) || 0);
  if (n < 1) return null;
  const st = loadStats();
  const g = st.games.gridlock;
  ensureGl(g);
  const k = 'L' + n;
  if (Number(g.gl.hint[k]) > 0) return st;
  g.gl.hint[k] = Math.floor(Number(at)) > 0 ? Math.floor(Number(at)) : playNow();   // the server's time where known (2026-10-29)
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver: `n` free hints earned while 3 were already banked (2026-11-02, Matt: "Max 3 free hints"), so they are
 *  LOST: added to the counter `ww.fl`. Never a result (no rate gate). Returns the store, or null for a bad n. */
export function recordWordWeaverFreeLost(n) {
  const k = Math.floor(Number(n) || 0);
  if (k < 1) return null;
  notePlay('wordweaver', 'recordWordWeaverFreeLost', arguments);
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  g.ww.fl = (Number(g.ww.fl) || 0) + k;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver: a hint BOUGHT with bonus stars (Matt, 2026-11-02: "You should have to spend bonus stars to buy hints").
 *  `kind` 'l' (a letter), 'q' (a square the player picks), 'w' (a word); `cost` = the stars paid (js/word-weaver-points.js
 *  WW_PRICE); `where` = the level or daily key, for the play log only. Adds `cost` to the counter `ww.sp` and 1 to
 *  `ww.by[kind]`; both only grow, merged across phones by adding. A bought hint never lowers a level's stars (it is not
 *  a hint count). Never a result (no rate gate). Returns the store, or null for a bad kind or cost (nothing written). */
export function recordWordWeaverBuy(kind, cost, where) {
  const c = Math.floor(Number(cost) || 0);
  if (!['l', 'q', 'w'].includes(kind) || !(c >= 1)) return null;
  notePlay('wordweaver', 'recordWordWeaverBuy', arguments);
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  g.ww.sp = (Number(g.ww.sp) || 0) + c;
  if (!g.ww.by) g.ww.by = {};
  g.ww.by[kind] = (Number(g.ww.by[kind]) || 0) + 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver: a FREE hint was used (2026-11-01: every 10 bonus words earn one that costs no star,
 *  js/word-weaver-points.js wwFreeHints). Adds 1 to the counter `ww.fu`; never a result (no rate gate).
 *  Returns the store. */
export function recordWordWeaverFreeHint() {
  notePlay('wordweaver', 'recordWordWeaverFreeHint', arguments);
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  g.ww.fu = (Number(g.ww.fu) || 0) + 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver: a hint was used on level n (2026-10-29, Matt: "Close the hint gap"). `count` = hints used on
 *  that level so far; the stored count only grows and the first hint's time is kept, in `ww.hint['L<n>']`
 *  (`ww.esHint` for the Spanish ladder). Synced like the rest of the store, so wiping the level's save cannot
 *  bring back 3 stars (js/word-weaver-points.js wwLevels). Not a result: no rate gate. Returns the store,
 *  or null for a level that is not a positive integer. */
export function recordWordWeaverHint(level, count, lang) {
  notePlay('wordweaver', 'recordWordWeaverHint', arguments);
  const n = Math.floor(Number(level) || 0);
  if (n < 1 || n !== Number(level)) return null;
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  const key = lang === 'es' ? 'esHint' : 'hint';
  const map = g.ww[key] || (g.ww[key] = {});
  const k = 'L' + n;
  const next = wwHintBest(map[k], { c: Math.max(1, Math.floor(Number(count) || 0)), t: playNow() });
  if (JSON.stringify(next) === JSON.stringify(map[k])) return st;
  map[k] = next;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver: a level completed for the FIRST time (2026-10-28; the game calls it once, at the
 *  level's first completion: no replays). One play and one win in total and in the level's band,
 *  `byDiff[easy|medium|hard|expert]` (2026-10-29; before that `byDiff.ladder`, kept as stored); the
 *  level's entry `ww.lv['L<n>'] = { s, h, t }` is written only where it is better than what is
 *  stored (wwBest: stars Math.max, hints Math.min, the earliest time); `extra` (extra words found on
 *  that level) is added to the lifetime counter `ww.x`.
 *
 *  `level` must be a positive integer; otherwise the play and the extras are recorded but no level
 *  entry is written (rule 4: never invent a level). `lang: 'es'` (2026-10-29) = a level of the SPANISH
 *  ladder, written to `ww.es` instead (its own numbers; same band, same play/win buckets). Returns the
 *  store, or null when rate-gated. */
export function recordWordWeaver(level, { hints, extra, sym, lang } = {}) {
  if (tooFast('wordweaver')) return null;
  notePlay('wordweaver', 'recordWordWeaver', arguments);
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  const n = Math.floor(Number(level) || 0);
  // A level number that is not a positive integer has no band: its play goes to 'ladder' (All only).
  bumpTotals(g, n >= 1 && n === Number(level) ? wwBandOf(n) : 'ladder', true);
  const h = Math.max(0, Math.floor(Number(hints) || 0));
  const x = Math.max(0, Math.floor(Number(extra) || 0));
  g.ww.x += x;
  // Bonus squares filled on that level (2026-11-02), a lifetime counter like the extra words; at most 3 a level.
  const b = Math.min(3, Math.max(0, Math.floor(Number(sym) || 0)));
  if (b) g.ww.b = (Number(g.ww.b) || 0) + b;
  if (n >= 1 && n === Number(level)) {
    const k = 'L' + n;
    const map = lang === 'es' ? (g.ww.es || (g.ww.es = {})) : g.ww.lv;
    map[k] = wwBest(map[k], { s: wwStarsFor(h), h, t: playNow() });
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver's DAILY PUZZLE (2026-11-02, Matt: "Do 1"): that day's puzzle completed. `key` = '<en|es>-<YYYY-MM-DD>'
 *  (the puzzle's language and day, never a bare number). The FIRST completion on this store is one play and one win
 *  under `byDiff.daily` (All only; no tier, no points); a later one for the same key only improves the entry. The
 *  entry `ww.dl[key] = { s, h, t, ms }` (wwDailyBest: stars Math.max, hints Math.min, the earliest time, the fastest
 *  `ms`); bonus words (`extra`) and bonus squares (`sym`, at most 3) add to `ww.x` / `ww.b` like a ladder level's, so
 *  they earn free hints. The caller wraps it in withMode({ mode: 'daily', lang }, 'daily', ...). Returns the store,
 *  or null when rate-gated or the key is malformed (nothing written). */
export function recordWordWeaverDaily(key, { hints, extra, sym, ms } = {}) {
  if (tooFast('wordweaver')) return null;
  notePlay('wordweaver', 'recordWordWeaverDaily', arguments);
  const k = String(key || '');
  if (!WW_DAY_RE.test(k)) { console.error('[game-stats] Word Weaver daily: bad key, nothing recorded', key); return null; }
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  const map = g.ww.dl || (g.ww.dl = {});
  if (!map[k]) bumpTotals(g, 'daily', true);
  const h = Math.max(0, Math.floor(Number(hints) || 0));
  g.ww.x += Math.max(0, Math.floor(Number(extra) || 0));
  const b = Math.min(3, Math.max(0, Math.floor(Number(sym) || 0)));
  if (b) g.ww.b = (Number(g.ww.b) || 0) + b;
  const t = Math.max(0, Math.floor(Number(ms) || 0));
  map[k] = wwDailyBest(map[k], { s: wwStarsFor(h), h, t: playNow(), ...(t ? { ms: t } : {}) });
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Weaver daily: a hint used on that day's puzzle, recorded at tap time (the hint-gap rule, 2026-10-29), in
 *  `ww.dh[key]` = { c, t } (the count only grows, the first hint's time kept), never in a ladder level's map. Not a
 *  result: no rate gate. Returns the store, or null for a malformed key. */
export function recordWordWeaverDailyHint(key, count) {
  notePlay('wordweaver', 'recordWordWeaverDailyHint', arguments);
  const k = String(key || '');
  if (!WW_DAY_RE.test(k)) return null;
  const st = loadStats();
  const g = st.games.wordweaver;
  ensureWw(g);
  const map = g.ww.dh || (g.ww.dh = {});
  const next = wwHintBest(map[k], { c: Math.max(1, Math.floor(Number(count) || 0)), t: playNow() });
  if (JSON.stringify(next) === JSON.stringify(map[k])) return st;
  map[k] = next;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Nuts & Bolts level sets (2026-10-29): "a-b,c-d" ranges of level numbers, sorted, merged. A
 *  string so Firebase never turns it into an array; levels are solved in order, so a whole ladder
 *  is one range. */
export function nbParseRanges(str) {
  const out = [];
  if (typeof str !== 'string' || !str) return out;
  for (const part of str.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a >= 1 && b >= a && b - a < 1e6) out.push([a, b]);
  }
  out.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
export function nbRangesStr(ranges) { return ranges.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(','); }
export function nbRangesHas(ranges, n) { return ranges.some(([a, b]) => n >= a && n <= b); }
export function nbRangesAdd(str, n) { return nbRangesStr(nbParseRanges((str ? str + ',' : '') + n)); }

export function recordNutsBolts(level, moves, tier) {
  if (tooFast('nutsbolts')) return null;
  notePlay('nutsbolts', 'recordNutsBolts', arguments);
  const st = loadStats();
  const g = st.games.nutsbolts;
  ensureNb(g);
  // ONE WIN PER LEVEL PER PERSON (2026-10-29): which level this was, per tier (`nb.lv[tier]`, a range
  // string, only added to), and once, at the first tracked solve, how far the record's untracked wins
  // reach (`nb.leg[tier]` = the best level recorded at that tier, else its win count). A fresh storage
  // re-solving Expert 1, 2, 3... adds wins here as always; js/players-agg.js counts each level once per
  // person (dedupeNutsBolts). Additive only.
  {
    const lvTier = NB_TIERS.indexOf(normDiff(tier)) >= 0 ? normDiff(tier) : null;
    if (!g.nb.leg || typeof g.nb.leg !== 'object' || Array.isArray(g.nb.leg)) {
      const leg = {};
      for (const k of NB_TIERS) {
        const best = ((g.nb.bestByTier || {})[k]) | 0;
        leg[k] = best > 0 ? best : (((g.byDiff[k] || {}).won) | 0);
      }
      g.nb.leg = leg;
    }
    if (!g.nb.lv || typeof g.nb.lv !== 'object' || Array.isArray(g.nb.lv)) g.nb.lv = {};
    const lvl = level | 0;
    if (lvTier && lvl >= 1) g.nb.lv[lvTier] = nbRangesAdd(g.nb.lv[lvTier], lvl);
  }
  g.total.played += 1;
  g.total.won += 1;
  noteMode(g, true, normDiff(tier));
  g.nb.solved += 1;
  g.nb.moves += Math.max(0, moves | 0);
  g.nb.bestLevel = Math.max(g.nb.bestLevel | 0, level | 0);
  const t = NB_TIERS.indexOf(normDiff(tier)) >= 0 ? normDiff(tier) : null;
  if (t) {
    if (!g.byDiff[t]) g.byDiff[t] = bucket();
    g.byDiff[t].played += 1; g.byDiff[t].won += 1;
    if (!g.nb.bestByTier || typeof g.nb.bestByTier !== 'object') g.nb.bestByTier = {};
    g.nb.bestByTier[t] = Math.max(g.nb.bestByTier[t] | 0, level | 0);
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Escoba: record a finished match. Maintains total/byDiff (as recordResult) AND the escoba
 *  counter from this match. `extras` = { escobas }. Additive; never overwrites. */
export function recordEscoba(difficulty, won, extras) {
  if (tooFast('escoba')) return null;
  notePlay('escoba', 'recordEscoba', arguments);
  const st = loadStats();
  const g = st.games.escoba;
  bumpTotals(g, normDiff(difficulty), won);
  ensureEs(g);
  g.es.escobas += (extras && extras.escobas) | 0;
  st.updatedAt = new Date().toISOString();
  persistOrQueue(st, { game: 'escoba', diff: difficulty, won, extras: { escobas: (extras && extras.escobas) | 0 } });
  return st;
}

/** Baseball: record one finished game within a career (phase 0 - no game calls this yet). `league`
 *  is the ladder id in play (one of BB_LEAGUES); `won` is true/false/null exactly as recordResult.
 *  `extras` carries this one game's additive counters (see BB_ADDITIVE_KEYS) plus `runsThisGame`/
 *  `strikeoutsPitchedThisGame`/`winStreak` (each folded into its matching Math.max-only best) and
 *  `trophy` (folded into bestTrophyByLeague[league], raises bestLeague to this league's rung if
 *  higher, and additively bumps bronzes/silvers/golds for whichever trophy this call reports).
 *
 *  IDEMPOTENCY CONTRACT: this writer never de-duplicates a game - the caller must call it AT MOST
 *  ONCE per finished game, the same contract every other recordX() in this file already holds.
 *  A write that fails is queued rather than dropped (persistOrQueue), same as recordEscoba above. */
export function recordBaseball(league, won, extras) {
  if (tooFast('baseball')) return null;
  notePlay('baseball', 'recordBaseball', arguments);
  const st = loadStats();
  const g = st.games.baseball;
  ensureBb(g);
  const d = normDiff(league);
  bumpTotals(g, d, won);
  applyBaseball(g, d, extras);
  st.updatedAt = new Date().toISOString();
  persistOrQueue(st, { game: 'baseball', diff: d, won, extras: extras || {} });
  return st;
}

/** Baseball: set this device's batting hand once. Writes `{ v, at: Date.now() }` only when no
 *  hand is stored yet (a one-tap preference the player picks once, not history that changes
 *  hand-to-hand - THE LAW rule 2's carve-out does not even apply, since nothing here is ever
 *  overwritten with less: it is simply never overwritten at all once set). Returns the stored
 *  value either way, so a caller always learns what is now on record. Warns (never throws) when it
 *  refused a later write, and rejects any value outside BB_HANDS. */
export function setBaseballHand(hand) {
  noteCall('setBaseballHand', arguments);
  const st = loadStats();
  const g = st.games.baseball;
  ensureBb(g);
  if (BB_HANDS.indexOf(hand) < 0) {
    console.warn(`[game-stats] setBaseballHand: '${hand}' is not one of ${BB_HANDS.join('/')}; ignored`);
    return g.bb.hand;
  }
  if (g.bb.hand) {
    console.warn('[game-stats] setBaseballHand: hand already recorded; refusing to overwrite', g.bb.hand);
    return g.bb.hand;
  }
  g.bb.hand = { v: hand, at: playNow() };
  st.updatedAt = new Date().toISOString();
  persist(st);
  return g.bb.hand;
}

/** Baseball: count one career STARTED. R15-A (docs/BASEBALL-3D-BUILD.md section 9): `careersStarted`
 *  is in BB_ADDITIVE_KEYS, so before this existed the only way to bump it was to ride an extras
 *  object on a finished GAME's `recordBaseball` call - and a career is started before its first
 *  game is played, so that call may never come (a player who starts a career and never finishes a
 *  game would have shown 0 careers started). Additive and one-way, the mirror image of
 *  `recordBaseballCareerFinished` below; like it, it is a career lifecycle event rather than a play,
 *  so it takes no rate gate (test-rate-guard.mjs's EXEMPT set names both, with this reason).
 *
 *  IDEMPOTENCY CONTRACT, same as every other recorder here: the caller calls this AT MOST ONCE per
 *  career, at the moment the career document is minted (`baseball/js/career-io.js`'s
 *  `startCareer`). */
export function recordBaseballCareerStarted() {
  notePlay('baseball', 'recordBaseballCareerStarted', arguments);
  const st = loadStats();
  const g = st.games.baseball;
  ensureBb(g);
  g.bb.careersStarted += 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Baseball: fold one finished career's summary row into `bb.history`, keyed by its careerId, and
 *  bump `careersFinished`. Additive/union only (THE LAW rules 2 and 5): an existing row for the
 *  same careerId is replaced ONLY if the incoming row's `endedAt` is later, so a stale replay can
 *  never regress a career's own recorded summary. `row` is the frozen history-row shape documented
 *  in js/CLAUDE.md, "Career sync" - the full career document lives in Firebase
 *  (careers/<CODE>/baseball/history/<careerId>), this is only the summary. */
export function recordBaseballCareerFinished(row) {
  notePlay('baseball', 'recordBaseballCareerFinished', arguments);
  const st = loadStats();
  const g = st.games.baseball;
  ensureBb(g);
  if (!row || typeof row !== 'object' || !row.careerId) return st;
  const existing = g.bb.history[row.careerId];
  if (!existing || (row.endedAt | 0) > (existing.endedAt | 0)) {
    g.bb.history[row.careerId] = row;
  }
  g.bb.careersFinished += 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Ball Run: record one finished run. `difficulty` is easy|medium|hard; `obstaclesPassed` is the
 *  obstacle-row score (floored, never negative - fourth-playthrough item 2: obstacle rows passed,
 *  not meters, see the header comment block and migrateBallRunMetric). A run has no opponent and no
 *  loss state, so it counts as played+won (mirrors Nuts & Bolts); `lost` is never touched. Additive;
 *  bestObstacles/bestObstaclesByDiff only ever go up, matching every other best-tracking field here.
 *  `mapKey` (BALLRUNMAP2ORBITALSPEC.md, Phase 1) defaults to 'classic' so any caller that hasn't
 *  been updated for maps yet keeps writing exactly where it always did; `total`/`byDiff` are bumped
 *  regardless of map (an overall play count is still meaningful across maps), only the per-map
 *  best-score bucket (`br` for Classic, `brOrbital` for Orbital) is chosen by it. */
export function recordBallRun(obstaclesPassed, difficulty, mapKey = 'classic') {
  if (tooFast('ballrun')) return null;
  notePlay('ballrun', 'recordBallRun', arguments);
  const st = loadStats();
  const g = st.games.ballrun;
  ensureBr(g);
  ensureBrOrbital(g);
  const mapBucket = mapKey === 'orbital' ? g.brOrbital : g.br;
  const d = BR_DIFFS.indexOf(normDiff(difficulty)) >= 0 ? normDiff(difficulty) : null;
  const score = Number.isFinite(obstaclesPassed) ? Math.max(0, Math.floor(obstaclesPassed)) : 0;
  if (d) bumpTotals(g, d, true); else { g.total.played += 1; g.total.won += 1; }
  mapBucket.runs += 1;
  mapBucket.bestObstacles = Math.max(mapBucket.bestObstacles | 0, score);
  if (d) mapBucket.bestObstaclesByDiff[d] = Math.max(mapBucket.bestObstaclesByDiff[d] | 0, score);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Tic Tac Toe: record a finished game, split by VARIANT. Maintains total/byDiff (as
 *  recordResult) AND the per-variant breakdown in `tt`. `variant` is 'classic' or
 *  'ultimate'; `difficulty` is beginner/intermediate/pro. `won` is true, false, or null
 *  for a draw (draws are very common here, especially Classic vs Pro -- Pro Classic is
 *  an unbeatable solved game by design, see tic-tac-toe/js/ai.js). A draw increments
 *  `played` and `tied` only; `won`/`lost` are never touched for it. Additive; never
 *  overwrites. */
export function recordTicTacToe(variant, difficulty, won) {
  if (tooFast('tictactoe')) return null;
  notePlay('tictactoe', 'recordTicTacToe', arguments);
  const st = loadStats();
  const g = st.games.tictactoe;
  bumpTotals(g, normDiff(difficulty), won);
  ensureTt(g);
  const v = variant === 'ultimate' ? 'ultimate' : 'classic';
  const rec = g.tt[v];
  rec.played += 1;
  if (won === true) rec.won += 1;
  else if (won === false) rec.lost += 1;
  else rec.tied += 1;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Dots and Boxes: record a finished match. Maintains total/byDiff (as recordResult)
 *  AND the `db` breakdown. `won` is true, false, or null for a tie (Medium/4x4 can end
 *  8-8) -- a tie increments `played` and `tied` only, matching recordTicTacToe.
 *  `extras` = { boxes, bestChain } for THIS game: `boxes` (the human's claimed-box
 *  count) is added to the running total; `bestChain` (the human's longest single-turn
 *  capture run) only ever raises the stored best (Math.max), per THE LAW rule 2.
 *  Additive; never overwrites. */
export function recordDotsBoxes(difficulty, won, extras) {
  if (tooFast('dotsboxes')) return null;
  notePlay('dotsboxes', 'recordDotsBoxes', arguments);
  const st = loadStats();
  const g = st.games.dotsboxes;
  bumpTotals(g, normDiff(difficulty), won);
  ensureDb(g);
  const e = extras || {};
  g.db.played += 1;
  if (won === true) g.db.won += 1;
  else if (won === false) g.db.lost += 1;
  else g.db.tied += 1;
  g.db.boxes += Math.max(0, e.boxes | 0);
  g.db.bestChain = Math.max(g.db.bestChain | 0, e.bestChain | 0);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Boggle: record a finished round. Maintains total/byDiff (as recordResult)
 *  AND the `bg` breakdown. `won` is true, false, or null for a tie (scored
 *  against the AI's own found-word total, so it CAN tie) -- a tie increments
 *  `played` and `tied` only, matching recordTicTacToe/recordDotsBoxes.
 *  `extras` = { words, score, longestWord: { word, len } } for THIS round:
 *  `words` (the human's found-word count) is added to the running total;
 *  `bestScore` only ever raises the stored best (Math.max), and
 *  `longestWord` is replaced only when this round's word is STRICTLY longer
 *  than the stored one, per THE LAW rule 2. Additive; never overwrites. */
export function recordBoggle(difficulty, won, extras) {
  if (tooFast('boggle')) return null;
  notePlay('boggle', 'recordBoggle', arguments);
  const st = loadStats();
  const g = st.games.boggle;
  bumpTotals(g, normDiff(difficulty), won);
  ensureBg(g);
  const e = extras || {};
  g.bg.played += 1;
  if (won === true) g.bg.won += 1;
  else if (won === false) g.bg.lost += 1;
  else g.bg.tied += 1;
  g.bg.words += Math.max(0, e.words | 0);
  g.bg.bestScore = Math.max(g.bg.bestScore | 0, e.score | 0);
  const lw = e.longestWord;
  if (lw && typeof lw.word === 'string' && (lw.len | 0) > (g.bg.longestWord.len | 0)) {
    g.bg.longestWord = { word: lw.word, len: lw.len | 0 };
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Yahtzee: record a finished 13-round match. Maintains total/byDiff (as recordResult) AND the
 *  `yz` breakdown. `difficulty` is 'ai' (solo vs the AI) or 'mp' (multiplayer) -- neither is a
 *  real tier, same convention as recordTicTacToe's 'mp' bucket. `won` is true, false, or null for
 *  a tie (matching totals) -- a tie increments `played` and `tied` only, matching
 *  recordTicTacToe/recordDotsBoxes/recordBoggle. `extras` = { yahtzees, score } for THIS game:
 *  `yahtzees` (first Yahtzee scored + every bonus Yahtzee) is added to the running total;
 *  `bestScore` only ever raises the stored best (Math.max), per THE LAW rule 2. Additive; never
 *  overwrites. */
export function recordYahtzee(difficulty, won, extras) {
  if (tooFast('yahtzee')) return null;
  notePlay('yahtzee', 'recordYahtzee', arguments);
  const st = loadStats();
  const g = st.games.yahtzee;
  bumpTotals(g, normDiff(difficulty), won);
  ensureYz(g);
  const e = extras || {};
  g.yz.played += 1;
  if (won === true) g.yz.won += 1;
  else if (won === false) g.yz.lost += 1;
  else g.yz.tied += 1;
  g.yz.yahtzees += Math.max(0, e.yahtzees | 0);
  g.yz.bestScore = Math.max(g.yz.bestScore | 0, e.score | 0);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Dominoes: record one finished MATCH (a race to the target score, not a single round).
 *  Maintains total/byDiff (as recordResult) AND the `dm` breakdown. `difficulty` is the bot tier
 *  (easy|medium|hard). `won` is true, false, or null for a tie -- both players score the pips
 *  left in the opponent's hand at every round end, so both totals can pass the target in the
 *  same settle and land equal; a tie increments `played` and `tied` only, matching
 *  recordTicTacToe/recordDotsBoxes/recordBoggle/recordYahtzee.
 *  `extras` = { rounds, bestRound, points } for THIS match: `rounds` (rounds played) and
 *  `points` (the human's final score) are added to the running totals; `bestRound` only ever
 *  raises the stored best (Math.max), per THE LAW rule 2. Additive; never overwrites. */
export function recordDominoes(difficulty, won, extras) {
  if (tooFast('dominoes')) return null;
  notePlay('dominoes', 'recordDominoes', arguments);
  const st = loadStats();
  const g = st.games.dominoes;
  bumpTotals(g, normDiff(difficulty), won);
  ensureDm(g);
  const e = extras || {};
  g.dm.played += 1;
  if (won === true) g.dm.won += 1;
  else if (won === false) g.dm.lost += 1;
  else g.dm.tied += 1;
  g.dm.rounds += Math.max(0, e.rounds | 0);
  g.dm.points += Math.max(0, e.points | 0);
  g.dm.bestRound = Math.max(g.dm.bestRound | 0, e.bestRound | 0);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Snake: record one finished run. `length` is the snake's final length (start 3 + food eaten);
 *  `difficulty` is easy|medium|hard (speed tiers); `walls` is 'on'|'off' (defaults to 'on', the
 *  game's own classic default — an unrecognized value also reads as 'on', same tolerance as the
 *  setup screen's own save-shape read in snake/js/ui.js). A run has no opponent and no loss state,
 *  so it counts as played+won and `lost` is never touched (mirrors Ball Run / Nuts & Bolts).
 *  Additive; the length bests only ever go up, in BOTH the combined legacy fields (still updated
 *  every run, per THE LAW rule 1) and their walls-mode-split counterparts. */
export function recordSnake(length, difficulty, walls) {
  if (tooFast('snake')) return null;
  notePlay('snake', 'recordSnake', arguments);
  const st = loadStats();
  const g = st.games.snake;
  ensureSn(g);
  const d = SN_DIFFS.indexOf(normDiff(difficulty)) >= 0 ? normDiff(difficulty) : null;
  const w = SN_WALLS.indexOf(walls) >= 0 ? walls : 'on';
  const len = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0;
  if (d) bumpTotals(g, d, true); else { g.total.played += 1; g.total.won += 1; }
  g.sn.runs += 1;
  g.sn.bestLen = Math.max(g.sn.bestLen | 0, len);
  if (d) g.sn.bestLenByDiff[d] = Math.max(g.sn.bestLenByDiff[d] | 0, len);
  g.sn.runsByWalls[w] += 1;
  g.sn.bestLenByWalls[w] = Math.max(g.sn.bestLenByWalls[w] | 0, len);
  if (d) g.sn.bestLenByDiffWalls[w][d] = Math.max(g.sn.bestLenByDiffWalls[w][d] | 0, len);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Hill Climb: record one finished run. `distance` is whole meters reached; `stage` is one of
 *  HC_STAGES; `extras` is { coins, flips } from the run. A run has no opponent and no loss state,
 *  so it counts as played+won and `lost` is never touched (mirrors Ball Run / Snake / Nuts &
 *  Bolts). The stage maps onto the shared easy|medium|hard|expert difficulty axis for byDiff (see
 *  HC_STAGES), so an unrecognized stage still records its play in `total`, just not per-tier.
 *  Additive; the bests only ever go up, the lifetime coin/flip counters only ever add. */
export function recordHillClimb(distance, stage, extras) {
  if (tooFast('hillclimb')) return null;
  notePlay('hillclimb', 'recordHillClimb', arguments);
  const st = loadStats();
  const g = st.games.hillclimb;
  ensureHc(g);
  const s = HC_STAGES.indexOf(String(stage || '').trim()) >= 0 ? String(stage).trim() : null;
  const d = s ? ['easy', 'medium', 'hard', 'expert'][HC_STAGES.indexOf(s)] : null;
  const dist = Number.isFinite(distance) ? Math.max(0, Math.floor(distance)) : 0;
  const x = extras || {};
  const coins = Number.isFinite(x.coins) ? Math.max(0, Math.floor(x.coins)) : 0;
  const flips = Number.isFinite(x.flips) ? Math.max(0, Math.floor(x.flips)) : 0;
  if (d) bumpTotals(g, d, true); else { g.total.played += 1; g.total.won += 1; }
  g.hc.runs += 1;
  g.hc.bestDistance = Math.max(g.hc.bestDistance | 0, dist);
  if (s) g.hc.bestDistanceByStage[s] = Math.max(g.hc.bestDistanceByStage[s] | 0, dist);
  g.hc.coins += coins;
  g.hc.bestCoins = Math.max(g.hc.bestCoins | 0, coins);
  g.hc.flips += flips;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Battleship: record one finished match. Maintains total/byDiff (as recordResult) AND the `bs`
 *  breakdown. `won` is true or false -- NEVER null (this game has no draw, see ensureBs above;
 *  callers must not pass null). `extras` = { shots, hits, sunk, accuracy } for THIS match:
 *  `shots`/`hits`/`sunk` are added to the running totals; `bestAccuracy` takes Math.max.
 *  `fewestShotsWin` only updates on a WIN, and only via the sentinel-aware Math.min below (0 =
 *  unset, never a real "won in 0 shots"). Additive; never overwrites. */
export function recordBattleship(difficulty, won, extras) {
  if (tooFast('battleship')) return null;
  notePlay('battleship', 'recordBattleship', arguments);
  const st = loadStats();
  const g = st.games.battleship;
  bumpTotals(g, normDiff(difficulty), won);
  ensureBs(g);
  const e = extras || {};
  g.bs.played += 1;
  if (won === true) g.bs.won += 1; else if (won === false) g.bs.lost += 1;
  g.bs.shots += Math.max(0, e.shots | 0);
  g.bs.hits += Math.max(0, e.hits | 0);
  g.bs.sunk += Math.max(0, e.sunk | 0);
  g.bs.bestAccuracy = Math.max(g.bs.bestAccuracy | 0, e.accuracy | 0);
  if (won === true && (e.shots | 0) > 0) {
    g.bs.fewestShotsWin = g.bs.fewestShotsWin ? Math.min(g.bs.fewestShotsWin, e.shots | 0) : (e.shots | 0);
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Golf: record one finished ROUND (9 holes). Solo, like Ball Run/Snake/Hill Climb - `bumpTotals`
 *  is fed `(e.points || 0) >= 0` as its "won" flag, the same "every solo attempt counts toward
 *  the generic total/byDiff bucket, non-negative Modified Stableford reads as the win side" rule
 *  those games use (js/leaderboard-ui.js's SOLO set is what turns this into "N rounds" rather
 *  than a wins/losses display - nothing here decides that, this is only the write side).
 *  `extras` = { holes, strokes, points, birdies, eagles, aces, longestDriveYd, courseId,
 *  practice } for THIS round: holes/strokes/points/birdies/eagles/aces add; longestDriveYd is
 *  Math.max only; bestRoundByCourse[courseId] takes the lower of strokes, keyed per course.
 *  Additive; never overwrites.
 *
 *  `practice: true` (Part 8, §14) - a round played on a course the admin page has set to
 *  TESTING. Stored in gf.practice, keyed by courseId, and RETURNS HERE: no totals, no lifetime
 *  counters, no bests, no unlock, and nothing for js/players-agg.js or the leaderboard to find.
 *  Mirrors recordSkeeball's own `e.practice` branch exactly. */
export function recordGolf(difficulty, extras) {
  if (tooFast('golf')) return null;
  notePlay('golf', 'recordGolf', arguments);
  const st = loadStats();
  if (!st.games.golf) st.games.golf = {};
  const g = st.games.golf;
  const e = extras || {};
  ensureGf(g);
  // A HOLE-ONLY WRITE. `{ holeOnly: true, holeScores }` records per-hole bests and touches nothing
  // else - not rounds, not strokes, not points, not the practice bucket. It has its own path
  // because a hole is finished eighteen times in a round: routing it through the practice branch
  // would count each one as a practice ROUND and invent a course row in My Stats for it.
  if (e.holeOnly) {
    bumpHoleBests(g, e.holeScores);
    st.updatedAt = new Date().toISOString();
    persist(st);
    return st;
  }
  if (e.practice) {
    // Default course id. This MUST NOT be a course that no longer exists: a testing-mode round
    // recorded with no courseId would write gf.practice.<that id> for ever. Harbor Links is
    // gone from the product (golf-reference-spec.md, "Harbor Links is gone"), and its stored
    // keys - gf.practice.harbor, bestRoundByCourse.harbor - are never written and never read
    // again. They are NOT removed from this shape (THE LAW rule 5: old keys are never deleted
    // and never repurposed), they are simply left alone.
    const courseId = e.courseId || 'pinevalley3';
    const p = g.gf.practice[courseId] || (g.gf.practice[courseId] = {
      rounds: 0, holes: 0, strokes: 0, points: 0, birdies: 0, eagles: 0, aces: 0, longestDriveYd: 0,
    });
    p.rounds += 1;
    p.holes += e.holes || 0;
    p.strokes += e.strokes || 0;
    p.points += e.points || 0;
    p.birdies += e.birdies || 0;
    p.eagles += e.eagles || 0;
    p.aces += e.aces || 0;
    p.longestDriveYd = Math.max(p.longestDriveYd, e.longestDriveYd || 0);
    // A PRACTICE HOLE STILL SETS A HOLE RECORD. Matt: *"You should still be able to practice any
    // hole on any course"* and *"we'll have individual hole records"* - the score on a hole is the
    // score on that hole however you came to play it, and a record you made and cannot see reads
    // as deleted (rule 1). What practice does NOT do is touch a ROUND best, because one hole is
    // not a round; that guard is unchanged and lives above.
    bumpHoleBests(g, e.holeScores);
    st.updatedAt = new Date().toISOString();
    persist(st);
    return st;
  }
  bumpTotals(g, normDiff(difficulty), (e.points || 0) >= 0);
  g.gf.rounds += 1;
  g.gf.holes += e.holes || 0;
  g.gf.strokes += e.strokes || 0;
  g.gf.points += e.points || 0;
  g.gf.birdies += e.birdies || 0;
  g.gf.eagles += e.eagles || 0;
  g.gf.aces += e.aces || 0;
  g.gf.longestDriveYd = Math.max(g.gf.longestDriveYd, e.longestDriveYd || 0);
  if (e.courseId && Number.isFinite(e.strokes)) {
    const prev = g.gf.bestRoundByCourse[e.courseId];
    g.gf.bestRoundByCourse[e.courseId] = Number.isFinite(prev) ? Math.min(prev, e.strokes) : e.strokes;
  }
  // PER-HOLE BESTS. `e.holeScores` is `{ '<courseId>:<n>': strokes }` for the holes just played.
  // Bests only ever improve (rule 2), and a hole recorded here is NEVER also folded into
  // bestRoundByCourse - they are two different measurements in two different keys (rule 4).
  bumpHoleBests(g, e.holeScores);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Skeeball: record one finished RACK on one machine.
 *
 *  Reworked 2026-08-11 (Matt): the computer opponent is gone and boards replaced difficulty, so
 *  this is now the SOLO pattern - every finished rack counts played+won and `lost` is never
 *  touched, exactly like Ball Run / Snake / Nuts & Bolts / Hill Climb.
 *
 *  THE LAW, and what is deliberately NOT touched:
 *  - `byDiff` is now keyed by BOARD ID, following Hill Climb's stages-are-the-difficulty-axis
 *    precedent. The old `easy`/`medium`/`hard` buckets from the vs-computer build are left exactly
 *    where they are (rule 5) and still count in the leaderboard's All filter (rule 1).
 *  - `sk.won` / `sk.lost` / `sk.tied` are FROZEN. They are the vs-computer win/loss record and
 *    there is no opponent to add to them any more, so this writer never increments them again -
 *    but it never clears them either, and My Stats still shows them when they are non-zero.
 *  - `played`/`balls`/`points`/`bestGame`/`bestThrow`/`hundreds`/`fifties` are mode-agnostic
 *    lifetime numbers and keep accumulating across both eras.
 *
 *  `extras` = { score, balls, tens, twenties, thirties, forties, hundreds, fifties, bestThrow, at }. `at` is the game's finish time,
 *  used only to pick the local day bucket, and is injectable so tests are not clock-dependent.
 */
export function recordSkeeball(boardId, extras) {
  if (tooFast('skeeball')) return null;
  notePlay('skeeball', 'recordSkeeball', arguments);
  const st = loadStats();
  const g = st.games.skeeball;
  const board = String(boardId || 'classic');
  const e = extras || {};
  const score = Math.max(0, e.score | 0);
  ensureSk(g);
  // `practice: true` - a rack thrown on a machine the admin page has set to TESTING. It is stored
  // in sk.practice and RETURNS HERE: no totals, no lifetime counters, no bests, no unlock, and
  // nothing for js/players-agg.js or the leaderboard to find. See ensureSk for why.
  if (e.practice) {
    recordBoardGame(g.sk.practice, board, { score, bestThrow: e.bestThrow | 0, at: e.at || (_replaying ? playNow() : undefined) });
    st.updatedAt = new Date().toISOString();
    persist(st);
    return st;
  }
  // CHALLENGE RACKS FEED NO OBJECTIVE (2026-10-29, second pass). A challenge rack is recorded and shown
  // like any rack (rule 1), but objectives (skeeball/js/goals.js) read the machine's record, so racks
  // thrown on the challenger's machine while it was still locked pre-earned its objectives and opened
  // the NEXT machine the moment it was earned. Kept beside the record, additive only:
  //   sk.chg            the challenge racks' share of the global goal counters (100s, sweeps, catches...)
  //   sk.chk[machine]   from the first challenge rack on it: `pre` = that machine's record just before
  //                     it, and `boards[machine]` = every NON-challenge rack on it since.
  // goals.js goalStore() reads pre + own racks for such a machine, and the globals minus `chg`.
  const chk = isObj(g.sk.chk) ? g.sk.chk[board] : null;
  if (e.challenge) {
    if (!isObj(g.sk.chg)) g.sk.chg = {};
    const add = { hundreds: e.hundreds, fifties: e.fifties, tens: e.tens, twenties: e.twenties, thirties: e.thirties, forties: e.forties,
      colorSweeps: e.colorSweep ? 1 : 0, runaways: e.runaways };
    for (const k of Object.keys(add)) { const n = Math.max(0, add[k] | 0); if (n) g.sk.chg[k] = (g.sk.chg[k] | 0) + n; }
    if (!isObj(g.sk.chk)) g.sk.chk = {};
    if (!isObj(chk)) {
      const b = (g.sk.boards || {})[board] || {};
      const slots = {}; for (const id of Object.keys(b.slots || {})) if (b.slots[id]) slots[id] = true;
      const hits = {}; for (const id of Object.keys(b.slotHits || {})) if (b.slotHits[id] | 0) hits[id] = b.slotHits[id] | 0;
      g.sk.chk[board] = { pre: { plays: b.plays | 0, points: b.points | 0, best: b.best | 0, bestThrow: b.bestThrow | 0, slots, cleanRacks: b.cleanRacks | 0,
        slotHits: hits, perfectRacks: b.perfectRacks | 0, fullRacks: b.fullRacks | 0 }, boards: {}, at: playNow() };
    }
  } else if (isObj(chk)) {
    recordBoardGame(chk, board, { score, bestThrow: e.bestThrow | 0, slotsHit: e.slotsHit, cleanRack: e.cleanRack,
      slotCounts: e.slotCounts, perfectRack: e.perfectRack, fullRack: e.fullRack });
  }
  bumpTotals(g, board, true);
  g.sk.played += 1;
  g.sk.balls += Math.max(0, e.balls | 0);
  g.sk.points += score;
  g.sk.hundreds += Math.max(0, e.hundreds | 0);
  g.sk.fifties += Math.max(0, e.fifties | 0);
  g.sk.tens += Math.max(0, e.tens | 0);
  g.sk.twenties += Math.max(0, e.twenties | 0);
  g.sk.thirties += Math.max(0, e.thirties | 0);
  g.sk.forties += Math.max(0, e.forties | 0);
  if (e.colorSweep) g.sk.colorSweeps += 1;
  g.sk.runaways += Math.max(0, e.runaways | 0);
  g.sk.bestGame = Math.max(g.sk.bestGame | 0, score);
  g.sk.bestThrow = Math.max(g.sk.bestThrow | 0, Math.max(0, e.bestThrow | 0));
  // slotsHit / slotCounts / cleanRack / perfectRack ride the PER-BOARD record
  // (js/arcade-scores.js), not the sk block: they
  // answer questions about ONE machine's face, and a global counter would let another machine
  // satisfy them. Both are additive there - slots union, cleanRacks climbs.
  recordBoardGame(g.sk, board, {
    score, bestThrow: e.bestThrow | 0, at: e.at || (_replaying ? playNow() : undefined), slotsHit: e.slotsHit, cleanRack: e.cleanRack,
    slotCounts: e.slotCounts, perfectRack: e.perfectRack, fullRack: e.fullRack,
  });
  // You have played it, so it is yours - EXCEPT a challenge rack (`challenge: true`, 2026-10-29): the
  // challenged person plays the challenger's machine even when it is locked for them, and that rack
  // must never open it for good. The score is still recorded like any rack.
  if (!e.challenge) unlockBoard(g.sk, board);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Open a machine the player has just earned. Additive and idempotent (js/arcade-scores.js). */
export function unlockSkeeballBoard(boardId) {
  noteCall('unlockSkeeballBoard', arguments);
  const st = loadStats();
  ensureSk(st.games.skeeball);
  unlockBoard(st.games.skeeball.sk, String(boardId || ''));
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Brick Breaker: a solo score-attack breakout. Same shape family as Snake's `sn` - no opponent,
 *  no loss axis (a run ends when the last ball is lost, or when the player walks away), so
 *  `bz.games` is the true play count and the score bests are the scoreboard.
 *    bestScore / bestScoreByDiff   highest run overall and per difficulty. Math.max ONLY.
 *    bestCombo                     longest brick streak between paddle touches. Math.max ONLY.
 *    points / bricks / stages / circuits
 *                                  lifetime counters, additive forever. `circuits` counts runs
 *                                  that cleared all five Arcade stages. */
export const BZ_DIFFS = ['easy', 'medium', 'hard'];
function ensureBz(g) {
  if (!g.bz || typeof g.bz !== 'object') {
    g.bz = { games: 0, bestScore: 0, bestScoreByDiff: {}, points: 0, bricks: 0, stages: 0, circuits: 0, bestCombo: 0 };
  }
  for (const k of ['games', 'bestScore', 'points', 'bricks', 'stages', 'circuits', 'bestCombo']) {
    if (!Number.isFinite(g.bz[k])) g.bz[k] = 0;
  }
  if (!g.bz.bestScoreByDiff || typeof g.bz.bestScoreByDiff !== 'object') g.bz.bestScoreByDiff = {};
  for (const d of BZ_DIFFS) if (!Number.isFinite(g.bz.bestScoreByDiff[d])) g.bz.bestScoreByDiff[d] = 0;
}

/** Brick Breaker: record one finished run. `score` is the final score, `difficulty` one of
 *  easy|medium|hard, `extras` = { bricks, stages, bestCombo, circuit, from } from the run. Counts as
 *  played+won (no loss state), like Snake / Hill Climb. Additive: bests only go up, counters only add. */
export function recordBrickBlitz(score, difficulty, extras) {
  if (tooFast('brickblitz')) return null;
  notePlay('brickblitz', 'recordBrickBlitz', arguments);
  const st = loadStats();
  const g = st.games.brickblitz;
  ensureBz(g);
  const d = BZ_DIFFS.indexOf(normDiff(difficulty)) >= 0 ? normDiff(difficulty) : null;
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const pts = n(score);
  const x = extras || {};
  if (d) bumpTotals(g, d, true); else { g.total.played += 1; g.total.won += 1; }
  g.bz.games += 1;
  g.bz.points += Math.max(0, pts - n(x.from));   // `from` = points already counted with an Arcade clear ("Go endless", 2026-12-22)
  g.bz.bestScore = Math.max(g.bz.bestScore | 0, pts);
  if (d) g.bz.bestScoreByDiff[d] = Math.max(g.bz.bestScoreByDiff[d] | 0, pts);
  g.bz.bricks += n(x.bricks);
  g.bz.stages += n(x.stages);
  if (x.circuit === true) g.bz.circuits += 1;
  g.bz.bestCombo = Math.max(g.bz.bestCombo | 0, n(x.bestCombo));
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Word Ladder (2026-11-13, word-ladder/): change one letter at a time from a start word to a target word.
 *  `wl` = { lv: { 'L<n>': entry }, es?: { 'L<n>': entry } (the Spanish ladder, its own numbers), dl?: { '<en|es>-<YYYY-MM-DD>': entry } }
 *  entry = { s: stars (Math.max), m: fewest moves (Math.min), p: par, h: fewest hints (Math.min), t: first completion (earliest) }.
 *  A malformed map is replaced by an empty one; every well formed entry is kept as stored. */
export const WL_DAY_RE = /^(en|es)-\d{4}-\d{2}-\d{2}$/;
function ensureWl(g) {
  if (!g.wl || typeof g.wl !== 'object' || Array.isArray(g.wl)) g.wl = { lv: {} };
  if (!g.wl.lv || typeof g.wl.lv !== 'object' || Array.isArray(g.wl.lv)) g.wl.lv = {};
  for (const k of ['es', 'dl', 'hu', 'hues']) if (g.wl[k] !== undefined && (!g.wl[k] || typeof g.wl[k] !== 'object' || Array.isArray(g.wl[k]))) g.wl[k] = {};
}
/** Two entries of one level (or day) combined: stars only rise, moves and hints only fall, the earliest time. Pure. */
export function wlBest(a, b) {
  // The BETTER attempt is kept WHOLE (more stars, then fewer moves, then fewer hints): never its moves with another
  // attempt's hints, a result nobody played (2026-11-13 review, rule 4). `t` = the earliest completion of either.
  const ok = (e) => e && typeof e === 'object' && !Array.isArray(e);
  if (!ok(a)) return ok(b) ? { ...b } : a;
  if (!ok(b)) return { ...a };
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0));
  const key = (e) => [-n(e.s), n(e.m) || Infinity, n(e.h)];
  const ka = key(a), kb = key(b);
  let best = a;
  for (let i = 0; i < 3; i++) { if (kb[i] < ka[i]) { best = b; break; } if (kb[i] > ka[i]) break; }
  const out = { s: n(best.s), m: n(best.m), h: n(best.h) };
  const p = n(best.p) || n(a.p) || n(b.p);
  if (p) out.p = p;
  const t = [n(a.t), n(b.t)].filter(Boolean);
  if (t.length) out.t = Math.min(...t);
  // `w` (2026-11-20) = when the KEPT attempt itself was finished (`t` is the earliest of all). Only entries written
  // from 2026-11-20 carry it; an entry without it was earned before the hint cap and is never capped (wlLevels).
  if (n(best.w)) out.w = n(best.w);
  return out;
}
/** Word Ladder's band of a ladder level (= word-ladder/js/engine.js BANDS: Easy 1, Medium 101, Hard 251, Expert 401). */
export function wlBandOf(n) { return n >= 401 ? 'expert' : n >= 251 ? 'hard' : n >= 101 ? 'medium' : 'easy'; }
/** Distinct ladder levels completed (English + Spanish), optionally one band: the board number, counted from the merged
 *  per-level maps, so a level finished on two phones counts once (2026-11-13 review). The daily is not a level. */
export function wlSolved(gm, band) {
  let c = 0;
  for (const r of wlLevels(gm).values()) if (!band || wlBandOf(r.n) === band) c++;
  return c;
}
/** REMADE LEVELS (2026-11-19, Matt: "Yes, remake the levels. Keep whatever points I've earned, if any"): the puzzle version
 *  of each level number, = word-ladder/js/engine.js REMADE (tools/test-word-ladder.mjs checks they agree; the data's `v`
 *  is checked by word-ladder/js/data-test.js). [first, last, version]; a number in no range is version 1.
 *  A result is stored under its puzzle: `L<n>` for version 1 (every entry before the remake), `L<n>v<ver>` after
 *  (wlKey). An entry is NEVER moved, renamed, or dropped (rule 5): an old solve of a remade number stays `L<n>` and
 *  still counts (wlSolved, the stars), shown on My Stats as an earlier puzzle (rule 3). */
// First match wins. v3 (2026-11-20, the third remake: Spanish Easy and Expert whole; English Expert only the 29 levels
// whose start repeated within 10 levels, `--respread`); v2 = 2026-11-19.
export const WL_REMADE = { en: [[402, 403, 3], [408, 408, 3], [418, 418, 3], [420, 420, 3], [430, 430, 3], [435, 435, 3], [438, 439, 3], [441, 441, 3], [443, 443, 3], [446, 446, 3], [452, 453, 3], [457, 457, 3], [459, 460, 3], [463, 463, 3], [466, 466, 3], [468, 468, 3], [472, 472, 3], [475, 475, 3], [478, 478, 3], [481, 481, 3], [486, 486, 3], [488, 488, 3], [491, 491, 3], [494, 494, 3], [500, 500, 3], [251, 500, 2]], es: [[1, 100, 3], [251, 400, 2], [401, 500, 3]] };
export function wlVersion(lang, n) {
  for (const [a, b, v] of WL_REMADE[lang === 'es' ? 'es' : 'en']) if (n >= a && n <= b) return v;
  return 1;
}
/** The stats key of level `n`'s puzzle version `ver` (1 = `L<n>`, the key every result had before the remake). */
export function wlKey(n, ver) { const v = Math.floor(Number(ver) || 1); return v > 1 ? `L${n}v${v}` : `L${n}`; }
/** { n, v } of a stats key (`L12` = level 12 version 1, `L401v2` = level 401 version 2), or null. */
export function wlParseKey(k) {
  const m = /^L(\d+)(?:v(\d+))?$/.exec(String(k));
  if (!m) return null;
  const n = Number(m[1]), v = m[2] ? Number(m[2]) : 1;
  return n >= 1 && v >= 1 ? { n, v } : null;
}
/** Every ladder level NUMBER finished, per language: Map '<en|es>:<n>' -> { lang, n, e: the best entry over every puzzle
 *  version of that number (wlBest: more stars first), cur: the CURRENT version's entry or null, old: earlier versions'
 *  entries }. A number counts ONCE however many of its versions were finished (never double counted), and an old solve
 *  keeps counting after a remake (never lost). Pure. */
export function wlLevels(gm) {
  const wl = (gm && gm.wl) || {};
  const out = new Map();
  for (const [lang, m, hm] of [['en', wl.lv, wl.hu], ['es', wl.es, wl.hues]]) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    for (const k of Object.keys(m)) {
      const p = wlParseKey(k);
      let e = m[k];
      if (!p || !e || typeof e !== 'object' || Array.isArray(e)) continue;
      e = wlCapped(e, hm && typeof hm === 'object' && !Array.isArray(hm) ? hm[k] : null);
      const id = `${lang}:${p.n}`;
      const row = out.get(id) || { lang, n: p.n, e: null, cur: null, old: [] };
      row.e = wlBest(row.e, e);
      if (p.v === wlVersion(lang, p.n)) row.cur = e; else row.old.push(e);
      out.set(id, row);
    }
  }
  return out;
}
/** THE HINT CAP ACROSS PHONES (2026-11-20, Matt: "Yes" to closing the loophole: a level hinted on one phone, then
 *  replayed clean on a second phone for 3 stars). `wl.hu` (English) / `wl.hues` (Spanish) `{ wlKey: { c, t } }` = the
 *  MOST hints this store ever used on that puzzle (c, only grows) and the first hint's time (t), written the moment a
 *  hint is used (recordWordLadderHint), so an unfinished hinted attempt counts too. js/players-agg.js merges them
 *  (most hints, earliest time) and adds each finished entry's own hints (an older hinted finish caps as well).
 *  The cap (Word Weaver's wwMerge rule): a level's stars at most what the most hints allow (1 hint 2, 2+ 1), when the
 *  first hint came at or before the finish that is kept. GRANDFATHERED: an entry without `w` (written before this day,
 *  by the old writer) is never capped, so nothing earned before is lowered. Read time only; nothing stored changes. */
export const WL_HINT_FROM = Date.UTC(2026, 10, 19, 5);   // 2026-11-19 00:00 America/New_York (before any entry with `w`)
export function wlHintBest(a, b) {
  const ok = (e) => e && typeof e === 'object' && !Array.isArray(e) && Math.floor(Number(e.c) || 0) >= 1;
  const cl = (e) => ({ c: Math.floor(Number(e.c)), t: Math.max(0, Math.floor(Number(e.t) || 0)) });
  if (!ok(a)) return ok(b) ? cl(b) : null;
  if (!ok(b)) return cl(a);
  const x = cl(a), y = cl(b);
  const t = [x.t, y.t].filter(Boolean);
  return { c: Math.max(x.c, y.c), t: t.length ? Math.min(...t) : 0 };
}
/** One entry with the hint cap applied (a copy when capped; `e` itself otherwise). */
export function wlCapped(e, hint) {
  const w = Math.floor(Number(e && e.w) || 0);
  const h = wlHintBest(hint, null);
  if (!h || w < WL_HINT_FROM || !h.t || h.t > w) return e;
  const cap = h.c === 1 ? 2 : 1;
  return (Number(e.s) || 0) > cap ? { ...e, s: cap } : e;
}
/** Word Ladder stars, the same rule as word-ladder/js/engine.js starsFor (moves at par 3, up to 2 over 2, else 1;
 *  1 hint caps at 2, 2+ at 1). */
function wlStars(moves, par, hints) {
  const m = Math.max(0, moves | 0), p = Math.max(1, par | 0), h = Math.max(0, hints | 0);
  return Math.min(m <= p ? 3 : m <= p + 2 ? 2 : 1, h === 0 ? 3 : h === 1 ? 2 : 1);
}
const WL_TIERS = ['easy', 'medium', 'hard', 'expert'];
/** Word Ladder: a ladder level finished. The FIRST completion of a level on this store is one play and one win in its
 *  band (`band`, one of easy/medium/hard/expert, from word-ladder/js/engine.js bandOf); a later one only improves its
 *  entry. `lang: 'es'` = the Spanish ladder (`wl.es`). `ver` = the level's puzzle version (wlKey). The caller wraps it in withMode({ mode: 'ladder', lang }, band, ...).
 *  Returns the store, or null when rate-gated or `level` is not a positive integer (nothing written: rule 4). */
export function recordWordLadder(level, { moves, par, hints, lang, band, ver } = {}) {
  if (tooFast('wordladder')) return null;
  notePlay('wordladder', 'recordWordLadder', arguments);
  const n = Number(level);
  if (!(Number.isInteger(n) && n >= 1)) { console.error('[game-stats] Word Ladder: bad level, nothing recorded', level); return null; }
  const st = loadStats();
  const g = st.games.wordladder;
  ensureWl(g);
  const map = lang === 'es' ? (g.wl.es || (g.wl.es = {})) : g.wl.lv;
  // The puzzle actually solved: `ver` = the level's data `v` (absent = 1: every attempt saved before the 2026-11-19
  // remake was a version 1 puzzle). A remade number's new result never lands on (or improves) the old puzzle's entry.
  const k = wlKey(n, ver);
  const now = playNow();
  const e = { s: wlStars(moves, par, hints), m: Math.max(0, Math.floor(Number(moves) || 0)), p: Math.max(0, Math.floor(Number(par) || 0)), h: Math.max(0, Math.floor(Number(hints) || 0)), t: now, w: now };
  if (!map[k]) bumpTotals(g, WL_TIERS.indexOf(band) >= 0 ? band : 'ladder', true);
  else {
    if (_mode) _mode.noted = true;
    // A better result on a level already finished (more stars = more points, js/word-ladder-points.js): announced like
    // a win so the "+X pts" pill shows the gain (display only; no play or win is counted, js/points-toast.js).
    if (e.s > (Number(map[k].s) || 0)) announceWin(g, WL_TIERS.indexOf(band) >= 0 ? band : 'ladder');
  }
  map[k] = wlBest(map[k], e);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}
/** Word Ladder: a hint used on ladder level `level` (2026-11-20, the hint cap across phones; see wlCapped). `count` =
 *  hints used on that attempt so far; `wl.hu` / `wl.hues` [wlKey(level, ver)] only grows (Math.max), the first hint's
 *  time is kept. Not a result (NOT_A_RESULT): no rate gate, no mode. Returns the store, or null for a bad level. */
export function recordWordLadderHint(level, count, { lang, ver } = {}) {
  notePlay('wordladder', 'recordWordLadderHint', arguments);
  const n = Number(level);
  if (!(Number.isInteger(n) && n >= 1)) return null;
  const c = Math.max(1, Math.floor(Number(count) || 0));
  const st = loadStats();
  const g = st.games.wordladder;
  ensureWl(g);
  const mk = lang === 'es' ? 'hues' : 'hu';
  const map = g.wl[mk] || (g.wl[mk] = {});
  const k = wlKey(n, ver);
  const next = wlHintBest(map[k], { c, t: playNow() });
  if (JSON.stringify(next) === JSON.stringify(map[k])) return st;
  map[k] = next;
  st.updatedAt = new Date().toISOString();
  persist(st);
  // THE LAW rule 6: verify by a fresh re-read.
  try {
    const back = ((((loadStats().games || {}).wordladder || {}).wl || {})[mk] || {})[k];
    if (!back || (back.c | 0) < c) console.error('[game-stats] Word Ladder hint: not on re-read', k, back);
  } catch (err) { console.error('[game-stats] Word Ladder hint: re-read failed', err); }
  return st;
}
/** Word Ladder's DAILY ladder: that day's puzzle finished. `key` = '<en|es>-<YYYY-MM-DD>'. The first completion is one
 *  play and one win under `byDiff.daily`; a later one only improves `wl.dl[key]`. Caller: withMode({ mode: 'daily', lang },
 *  'daily', ...). Returns the store, or null when rate-gated or the key is malformed (nothing written). */
export function recordWordLadderDaily(key, { moves, par, hints } = {}) {
  if (tooFast('wordladder')) return null;
  notePlay('wordladder', 'recordWordLadderDaily', arguments);
  const k = String(key || '');
  if (!WL_DAY_RE.test(k)) { console.error('[game-stats] Word Ladder daily: bad key, nothing recorded', key); return null; }
  const st = loadStats();
  const g = st.games.wordladder;
  ensureWl(g);
  const map = g.wl.dl || (g.wl.dl = {});
  if (!map[k]) bumpTotals(g, 'daily', true);
  else if (_mode) _mode.noted = true;
  const e = { s: wlStars(moves, par, hints), m: Math.max(0, Math.floor(Number(moves) || 0)), p: Math.max(0, Math.floor(Number(par) || 0)), h: Math.max(0, Math.floor(Number(hints) || 0)), t: playNow() };
  map[k] = wlBest(map[k], e);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Tower (2026-11-01, tower/): stack sliding blocks; the overhang is cut off. Solo, no loss axis,
 *  so every finished run is played+won and `tw.games` is the true play count.
 *    best / bestByDiff   tallest tower (blocks stacked) overall and per difficulty. Math.max ONLY.
 *    bestStreak          most Perfect drops in a row. Math.max ONLY.
 *    blocks / perfects   lifetime counters, additive forever. */
export const TW_DIFFS = ['easy', 'medium', 'hard', 'expert'];
function ensureTw(g) {
  if (!g.tw || typeof g.tw !== 'object') g.tw = { games: 0, best: 0, bestByDiff: {}, blocks: 0, perfects: 0, bestStreak: 0 };
  for (const k of ['games', 'best', 'blocks', 'perfects', 'bestStreak']) if (!Number.isFinite(g.tw[k])) g.tw[k] = 0;
  if (!g.tw.bestByDiff || typeof g.tw.bestByDiff !== 'object') g.tw.bestByDiff = {};
  for (const d of TW_DIFFS) if (!Number.isFinite(g.tw.bestByDiff[d])) g.tw.bestByDiff[d] = 0;
}
/** Tower: record one finished run. `height` = blocks stacked, `difficulty` one of TW_DIFFS,
 *  `extras` = { perfects, bestStreak } from the run. */
export function recordTower(height, difficulty, extras) {
  if (tooFast('tower')) return null;
  notePlay('tower', 'recordTower', arguments);
  const st = loadStats();
  const g = st.games.tower;
  ensureTw(g);
  const d = TW_DIFFS.indexOf(normDiff(difficulty)) >= 0 ? normDiff(difficulty) : null;
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const h = n(height);
  const x = extras || {};
  if (d) bumpTotals(g, d, true); else { g.total.played += 1; g.total.won += 1; }
  g.tw.games += 1;
  g.tw.blocks += h;
  g.tw.perfects += n(x.perfects);
  g.tw.best = Math.max(g.tw.best | 0, h);
  if (d) g.tw.bestByDiff[d] = Math.max(g.tw.bestByDiff[d] | 0, h);
  // The LOWEST run at each difficulty (Matt, 2026-11-14: "high, low, and average for every difficulty"): only ever
  // goes down (Math.min); a difficulty with no key has no low yet. Runs from before this field: stats-corrections.js
  // TOWER_BEFORE (read from the play log), added at read time.
  if (d) {
    if (!g.tw.lowByDiff || typeof g.tw.lowByDiff !== 'object' || Array.isArray(g.tw.lowByDiff)) g.tw.lowByDiff = {};
    const lo = g.tw.lowByDiff[d];
    g.tw.lowByDiff[d] = Number.isFinite(lo) && lo >= 0 ? Math.min(lo, h) : h;
  }
  g.tw.bestStreak = Math.max(g.tw.bestStreak | 0, n(x.bestStreak));
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}
/** Tower: keep the SHAPE of a best tower (2026-11-12, Matt: Record towers show "the actual towers"), called
 *  right after recordTower. NOT a result and not logged: a shape is far longer than a play-log row may be.
 *  `tw.shapes[diff]` = { n: height, s: "x,w;x,w;..." (base first, world units, rounded), l: look, t: ms }.
 *  Kept only when this run IS the best at that difficulty (height >= bestByDiff) and taller than the shape
 *  already kept, so a shape always belongs to a best and only ever improves (rule 2). */
export function keepTowerShape(difficulty, height, stack, look) {
  noteCall('keepTowerShape', arguments);
  const d = TW_DIFFS.indexOf(normDiff(difficulty)) >= 0 ? normDiff(difficulty) : null;
  const h = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : 0;
  if (!d || h < 1 || !Array.isArray(stack) || stack.length !== h + 1 || h > 5000) return false;
  const st = loadStats();
  const g = st.games.tower;
  ensureTw(g);
  if (h < (g.tw.bestByDiff[d] | 0)) return false;
  const old = g.tw.shapes && g.tw.shapes[d];
  if (old && (old.n | 0) >= h) return false;
  // One decimal (2026-11-12 review: whole units turned a sliver under 0.5 into width 0); a sliver keeps 0.1.
  const num = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
  const wid = (v) => (Number.isFinite(v) && v > 0 ? Math.max(0.1, num(v)) : 0);
  if (!g.tw.shapes || typeof g.tw.shapes !== 'object') g.tw.shapes = {};
  g.tw.shapes[d] = { n: h, s: stack.map((b) => num(b && b.x) + ',' + wid(b && b.w)).join(';'),
    l: typeof look === 'string' ? look.slice(0, 12) : '', t: playNow() };
  st.updatedAt = new Date().toISOString();
  persist(st);
  return true;
}

// --- Air Hockey records (2026-09-28) -----------------------------------------------------------
// Matt: "Shot speed and records" - fastest shot, shutouts, longest win streak. One call per
// finished match (first to 7), vs the computer (easy|medium|hard|expert) or online ('mp').

function ensureAh(g) {
  if (!g.ah || typeof g.ah !== 'object') g.ah = { games: 0, goalsFor: 0, goalsAgainst: 0, shutouts: 0, bestShot: 0, bestStreak: 0, streak: 0 };
  for (const k of ['games', 'goalsFor', 'goalsAgainst', 'shutouts', 'bestShot', 'bestStreak', 'streak']) {
    if (!Number.isFinite(g.ah[k])) g.ah[k] = 0;
  }
}

/** Air Hockey: record one finished match. `extras` = { goalsFor, goalsAgainst, shot } where shot
 *  is this match's fastest shot in table units per second. Additive: counters add, bestShot and
 *  bestStreak only go up; `streak` (live state) is the only field a loss sets back to 0. */
export function recordAirHockey(difficulty, won, extras) {
  if (tooFast('airhockey')) return null;
  notePlay('airhockey', 'recordAirHockey', arguments);
  const st = loadStats();
  const g = st.games.airhockey;
  ensureAh(g);
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const x = extras || {};
  const gf = n(x.goalsFor), ga = n(x.goalsAgainst);
  bumpTotals(g, normDiff(difficulty), won === true);
  g.ah.games += 1;
  g.ah.goalsFor += gf;
  g.ah.goalsAgainst += ga;
  if (won === true && ga === 0) g.ah.shutouts += 1;
  g.ah.bestShot = Math.max(g.ah.bestShot | 0, n(x.shot));
  g.ah.streak = won === true ? (g.ah.streak | 0) + 1 : 0;
  g.ah.bestStreak = Math.max(g.ah.bestStreak | 0, g.ah.streak);
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Cup Pong SOLO (2026-09-28, Matt: "a solo mode... just the full rack and there's a leaderboard
 *  for who can clear the full rack with the fewest throws"). One cleared 10-cup rack per call.
 *  Matches vs the computer stay in `total`/`byDiff` via recordResult; a solo rack has no opponent,
 *  so it never touches them (a solo clear is not a win over anyone).
 *
 *  `soloBest` improves by going DOWN, and 0 is the "never cleared" sentinel - Battleship's
 *  `fewestShotsWin` convention exactly: a real clear takes at least 10 throws. js/players-agg.js
 *  guards the same 0 so a device with no clears can never latch a person's best at 0. */
function ensureCp(g) {
  if (!g.cp || typeof g.cp !== 'object') g.cp = { soloRacks: 0, soloThrows: 0, soloBest: 0 };
  for (const k of ['soloRacks', 'soloThrows', 'soloBest']) {
    if (!Number.isFinite(g.cp[k])) g.cp[k] = 0;
  }
}

/** Cup Pong: record one CLEARED solo rack that took `throws` throws. A rack given up part way is
 *  never recorded (there is nothing to rank). Additive: counters add, the best only improves. */
export function recordCupPongSolo(throws) {
  if (tooFast('cuppong')) return null;
  notePlay('cuppong', 'recordCupPongSolo', arguments);
  const n = Number.isFinite(throws) ? Math.floor(throws) : 0;
  if (n < 1) return null;
  const st = loadStats();
  const g = st.games.cuppong;
  ensureCp(g);
  g.cp.soloRacks += 1;
  noteMode(g, true, 'solo');
  g.cp.soloThrows += n;
  g.cp.soloBest = g.cp.soloBest ? Math.min(g.cp.soloBest, n) : n;
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

/** Cup Pong vs the computer: one finished match, as recordResult, PLUS the reracks spent in it
 *  (Matt, 2026-10-28: "Starting now, we need to keep track of that and that should be the tie
 *  breaker"). A WIN adds to `cr[<difficulty>] = { w, r }`: wins tracked since that day and the
 *  reracks spent in them (a rebuttal's free reracks not counted). Equal wins on the board: fewer
 *  reracks ranks higher. Additive only; a loss touches `cr` not at all. */
export function recordCupPong(difficulty, won, reracks) {
  if (tooFast('cuppong')) return null;
  notePlay('cuppong', 'recordCupPong', arguments);
  const st = loadStats();
  const g = st.games.cuppong;
  const d = normDiff(difficulty);
  bumpTotals(g, d, won);
  if (won === true) {
    if (!g.cr || typeof g.cr !== 'object' || Array.isArray(g.cr)) g.cr = {};
    const c = g.cr[d] && typeof g.cr[d] === 'object' ? g.cr[d] : (g.cr[d] = { w: 0, r: 0 });
    c.w = (c.w | 0) + 1;
    c.r = (c.r | 0) + Math.max(0, Math.floor(Number(reracks) || 0));
  }
  st.updatedAt = new Date().toISOString();
  persist(st);
  return st;
}

// --- Texas Hold'em bankroll (2026-09-27) --------------------------------------------------------
//
// Matt: "You should have a pile of money you can grow". A ledger, not a balance: three money
// counters that only ever INCREASE (what you paid in, what you won, what you were given) plus two
// counts and a best. The balance is derived, so no write can ever overwrite money already earned,
// and a person's balance across devices is just every device's ledger added together - which is
// exactly what players-agg already does with counters. Starting money is NOT stored (it would be
// counted once per device); it is added once, here, at read time.
//
// Deliberately NOT behind the rate gate: a buy-in that was refused would let a game be played for
// free, and a prize that was refused would be money lost (THE LAW). A failed write is queued and
// replayed like any other result (persistOrQueue + drainPendingResults).
export const HOLDEM_START_BANK = 25000;

function ensureHb(g) {
  if (!g.hb || typeof g.hb !== 'object') g.hb = { buyins: 0, winnings: 0, grants: 0, best: 0, cashes: 0, entries: 0, alley: 0 };
  for (const k of ['buyins', 'winnings', 'grants', 'best', 'cashes', 'entries', 'alley']) if (!Number.isFinite(g.hb[k])) g.hb[k] = 0;
}

/** The bankroll a ledger adds up to. Accepts a partial/missing ledger. */
export function holdemBalance(hb) {
  const h = hb || {};
  // Not `| 0`: the top table pays $52M a win, so a bankroll can pass 2^31 and `| 0` would wrap it
  // negative. Plain numbers are exact far beyond anything this game can reach.
  const n = (v) => (Number.isFinite(+v) ? Math.floor(+v) : 0);
  return HOLDEM_START_BANK + n(h.winnings) + n(h.grants) - n(h.buyins);
}

function applyHoldemBank(g, e) {
  ensureHb(g);
  const n = (v) => (Number.isFinite(+v) ? Math.max(0, Math.floor(+v)) : 0);
  const buyin = n(e.buyin), prize = n(e.prize), grant = n(e.grant);
  if (buyin) { g.hb.buyins += buyin; g.hb.entries += 1; }
  if (prize) { g.hb.winnings += prize; g.hb.cashes += 1; g.hb.best = Math.max(g.hb.best | 0, prize); }
  if (grant) g.hb.grants += grant;
  // A win Behind the Dumpster (2026-10-08) is a grant that was EARNED: counted, so holdemSuspect
  // can tell it from a handout.
  if (grant && e.alley) g.hb.alley = (g.hb.alley | 0) + 1;
}

// --- cheat deterrents (2026-09-28) -------------------------------------------------------------
// Matt asked for Hold'em to be made "cheat proof", and chose DETERRENTS over a server dealer. Say
// plainly what that means: nothing here stops somebody editing localStorage by hand - there is no
// server, and every number is written by code the player controls (root CLAUDE.md, "Say plainly
// what this does not do"). What it does:
//   1. A write whose AMOUNT the game could never produce is refused (a buy-in that is not a table's
//      price, a prize that no finish at any table pays, a top-up bigger than the starting stake),
//      and every refusal is counted into the `rate` diagnostic that rides the stats mirror.
//   2. Prizes arriving faster than anyone can finish a tournament are refused (HOLDEM_PRIZE_MAX).
//   3. holdemSuspect() flags a ledger that could not have been produced by play, at READ time, so
//      the leaderboard can say "under review" instead of ranking it - and Matt can void it from the
//      admin page (js/stats-corrections.js, an overlay: the raw ledger is never touched).
// The amounts below MUST match holdem/js/ui.js's TIERS and holdem/js/engine.js's payout();
// holdem/js/test.js fails if they drift.
export const HOLDEM_BUYINS = [500, 1000, 5000, 10000, 100000, 1000000, 10000000];
// A broke player is given enough to sit at the cheapest table and nothing more (Matt, 2026-10-08:
// "If someone is broke, they can get enough to sit for the cheapest game there is and that's it").
// It was up to $25,000 before that day; grants already in a ledger are untouched (THE LAW).
export const HOLDEM_REFILL = HOLDEM_BUYINS[0];
// Behind the Dumpster (2026-10-08, Matt): the free table for broke players. A bottle cap is the
// buy-in, so no money goes in; the winner gets this much and nobody else gets anything. Matt: "make
// it 2 wins" to reach the cheapest real seat. Recorded as `{ grant, alley: true }`. The free $500
// handout (HOLDEM_REFILL) is no longer offered by the game; the cap on a grant still stands.
export const HOLDEM_ALLEY_PRIZE = HOLDEM_BUYINS[0] / 2;
const HOLDEM_MAX_SEATS = 8;
const HOLDEM_PRIZE_MAX = 20;           // prizes per minute: a heads-up game takes a person >= 10 s
// A copy of holdem/js/engine.js payout(). `v` is its rules version: v1 paid a heads-up winner the
// whole pot, v2 (2026-10-13) pays 75% of it. BOTH stay valid here for ever - every ledger already
// holding a v1 prize must never read "Under review", and a game dealt under v1 still pays v1.
function holdemPayout(place, n, b, v = 2) {
  if (!b || n < 2 || place < 1) return 0;
  const pot = b * n;
  if (n === 2) return place === 1 ? (v >= 2 ? Math.round(pot * 0.75) : pot) : 0;
  const first = Math.round(pot * 0.65);
  return place === 1 ? first : place === 2 ? pot - first : 0;
}
let _prizeSet = null;
/** Is this an amount some finish at some table actually pays? */
export function holdemValidPrize(prize) {
  if (!_prizeSet) {
    _prizeSet = new Set();
    for (const b of HOLDEM_BUYINS) for (let n = 2; n <= HOLDEM_MAX_SEATS; n++) for (const pl of [1, 2]) for (const ver of [1, 2]) {
      const v = holdemPayout(pl, n, b, ver);
      if (v > 0) _prizeSet.add(v);
    }
  }
  return _prizeSet.has(prize);
}
const HOLDEM_MAX_PRIZE = Math.max(...HOLDEM_BUYINS.map((b) => Math.max(...[2, 3, 4, 5, 6, 7, 8].map((n) => holdemPayout(1, n, b, 1)))));

/** Why a ledger could not have come from real play, or '' when it could. Pure; works on one
 *  device's ledger or a person's combined one (every check survives adding two real ledgers). A
 *  corrected ledger (after an admin void) passes: its best-based checks only run while best > 0. */
export function holdemSuspect(hb) {
  const h = hb || {};
  const f = ['buyins', 'winnings', 'grants', 'best', 'cashes', 'entries', 'alley'];
  for (const k of f) {
    const v = h[k] == null ? 0 : h[k];
    if (!Number.isFinite(v) || v < 0 || Math.floor(v) !== v) return 'bad-number';
  }
  const { buyins = 0, winnings = 0, grants = 0, best = 0, cashes = 0, entries = 0, alley = 0 } = h;
  if (cashes > entries) return 'more-prizes-than-games';
  if (winnings > 0 && !cashes) return 'winnings-without-prize';
  if (entries && buyins < entries * HOLDEM_BUYINS[0]) return 'buyins-too-small';
  if (buyins > entries * HOLDEM_BUYINS[HOLDEM_BUYINS.length - 1]) return 'buyins-too-big';
  if (grants > entries * HOLDEM_START_BANK + alley * HOLDEM_ALLEY_PRIZE) return 'too-many-top-ups';
  if (best > 0) {
    if (best > HOLDEM_MAX_PRIZE || !holdemValidPrize(best)) return 'impossible-prize';
    if (winnings > cashes * best) return 'winnings-too-big';
    if (winnings < best) return 'winnings-too-small';
  }
  return '';
}

function holdemRefuse(why, e) {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(RATE_KEY) || 'null'); } catch { rec = null; }
  if (!rec || typeof rec !== 'object') rec = { seen: {}, blocked: {} };
  if (!rec.seen || typeof rec.seen !== 'object') rec.seen = {};
  if (!rec.blocked || typeof rec.blocked !== 'object') rec.blocked = {};
  const now = Date.now();
  const b = rec.blocked['holdem-bank'] || { n: 0, firstAt: now };
  b.n = (b.n | 0) + 1; b.lastAt = now; b.firstAt = b.firstAt || now; b.why = why;
  rec.blocked['holdem-bank'] = b;
  try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch { /* the refusal itself stands */ }
  console.warn(`[game-stats] Hold'em bankroll write REFUSED (${why}): the game never produces`, e);
  return null;
}

/** Prizes are rate-limited on their own clock (not the 30/min result gate, which Hold'em's bank
 *  writes are deliberately outside of). Returns true when this prize is one too many. */
function holdemPrizeTooFast() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(RATE_KEY) || 'null'); } catch { rec = null; }
  if (!rec || typeof rec !== 'object') rec = { seen: {}, blocked: {} };
  if (!rec.seen || typeof rec.seen !== 'object') rec.seen = {};
  const now = Date.now();
  const recent = (Array.isArray(rec.seen['holdem-prize']) ? rec.seen['holdem-prize'] : []).filter((x) => Number.isFinite(x) && now - x < RATE_WINDOW_MS);
  if (recent.length >= HOLDEM_PRIZE_MAX) return true;
  recent.push(now);
  rec.seen['holdem-prize'] = recent;
  try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch { /* a full disk must not block a real prize */ }
  return false;
}

/** One bankroll movement: `{ buyin }` when a game starts, `{ prize }` when a paid place is decided,
 *  `{ grant }` for the refill to the cheapest seat (HOLDEM_REFILL), `{ grant, alley: true }` for a
 *  win Behind the Dumpster (HOLDEM_ALLEY_PRIZE). Returns this device's ledger after the write, or null when the
 *  write was refused as impossible (see the deterrents above). */
export function recordHoldemBank(e) {
  notePlay('holdem', 'recordHoldemBank', arguments);
  const n = (v) => (Number.isFinite(+v) ? Math.max(0, Math.floor(+v)) : 0);
  const buyin = n(e && e.buyin), prize = n(e && e.prize), grant = n(e && e.grant);
  const alley = !!(e && e.alley);
  if (buyin && HOLDEM_BUYINS.indexOf(buyin) < 0) return holdemRefuse('buy-in', e);
  if (prize && !holdemValidPrize(prize)) return holdemRefuse('prize', e);
  if (grant > HOLDEM_REFILL) return holdemRefuse('top-up', e);
  if (alley && (grant !== HOLDEM_ALLEY_PRIZE || buyin || prize)) return holdemRefuse('alley', e);
  if ((prize || alley) && holdemPrizeTooFast()) return holdemRefuse('too-fast', e);
  const st = loadStats();
  applyHoldemBank(st.games.holdem, e || {});
  st.updatedAt = new Date().toISOString();
  persistOrQueue(st, { game: 'holdem', bank: { buyin: e && e.buyin, prize: e && e.prize, grant: e && e.grant, alley: alley || undefined } });
  return Object.assign({}, st.games.holdem.hb);
}

/** This device's own ledger (no network). */
export function holdemLedger() {
  const g = loadStats().games.holdem;
  ensureHb(g);
  return Object.assign({}, g.hb);
}

// --- Texas Hold'em hand stats (2026-09-28) ------------------------------------------------------
// Matt picked "more stats: hands won, biggest pot, best hand ever". One write per HAND this player
// was dealt into, so it is deliberately NOT behind the 30-results-a-minute gate (a hand is not a
// result, and a fast-forwarded table can legitimately finish hands quickly). Additive counters and
// Math.max bests only (rule 2); a failed write is queued like any other.
function ensureHs(g) {
  if (!g.hs || typeof g.hs !== 'object') g.hs = { hands: 0, won: 0, bigPot: 0, best: 0, bestCat: -1, bestCards: [] };
  for (const k of ['hands', 'won', 'bigPot', 'best']) if (!Number.isFinite(g.hs[k])) g.hs[k] = 0;
  if (!Number.isFinite(g.hs.bestCat)) g.hs.bestCat = -1;
  if (!Array.isArray(g.hs.bestCards)) g.hs.bestCards = [];
}

function applyHoldemHand(g, e) {
  ensureHs(g);
  const n = (v) => (Number.isFinite(+v) ? Math.max(0, Math.floor(+v)) : 0);
  g.hs.hands += 1;
  if (e.won) {
    g.hs.won += 1;
    g.hs.bigPot = Math.max(g.hs.bigPot | 0, n(e.amt));
  }
  const score = n(e.score);
  if (score > (g.hs.best | 0) && Array.isArray(e.cards) && e.cards.length === 5) {
    g.hs.best = score;
    g.hs.bestCat = Number.isFinite(+e.cat) ? Math.floor(+e.cat) : -1;
    g.hs.bestCards = e.cards.map((c) => c | 0);
  }
}

/** One hand this player was dealt into: `{ won, amt, score, cat, cards }` - `amt` the chips they
 *  collected, `score`/`cat`/`cards` their best five when they saw all five board cards (0 / -1 /
 *  [] otherwise). */
export function recordHoldemHand(e) {
  notePlay('holdem', 'recordHoldemHand', arguments);
  const hand = {
    won: !!(e && e.won), amt: (e && e.amt) | 0, score: (e && e.score) | 0,
    cat: e && Number.isFinite(+e.cat) ? +e.cat : -1, cards: (e && Array.isArray(e.cards)) ? e.cards.slice(0, 5) : [],
  };
  const st = loadStats();
  applyHoldemHand(st.games.holdem, hand);
  st.updatedAt = new Date().toISOString();
  persistOrQueue(st, { game: 'holdem', hand });
  return Object.assign({}, st.games.holdem.hs);
}

/** Multiplayer head-to-head. CAPTURE ONLY -- nothing displays this yet, and that is deliberate.
 *
 *    gamehub.stats -> h2h: { [gameId]: { [opponentDeviceId]: { name, w, l } } }
 *
 *  A NEW top-level key holding nothing but incrementing counters, so it needs no migration and
 *  cannot disturb any existing shape (THE LAW rules 2 and 5 are satisfied by construction).
 *  stats-net.js mirrors `gamehub.stats` wholesale, so it syncs with no change there either.
 *
 *  It is written BEFORE there is a screen for it because the opponent's identity only exists while
 *  the multiplayer room is live: Chinchón and Escoba both know exactly who they just played, and
 *  both used to throw it away at match end. A display can be added whenever; matches played
 *  without this are permanently unrecoverable.
 *
 *  `opponent` is a room participant, `{ name, avatar, deviceId }` (js/net.js). `won` is true/false;
 *  anything else records the encounter without crediting either side. */
export function recordHeadToHead(gameId, opponent, won) {
  notePlay(gameId, 'recordHeadToHead', arguments);
  if (GAMES.indexOf(gameId) < 0) return null;
  const oppId = String((opponent && opponent.deviceId) || '').trim();
  if (!oppId || oppId === deviceId()) return null;         // no self-play rows
  const st = loadStats();
  applyHeadToHead(st, gameId, opponent, won);
  st.updatedAt = new Date().toISOString();
  // Escoba's own migration reads this map as its evidence for which plays were multiplayer, so a
  // dropped h2h write is not only a lost opponent record -- it is a play that can never be
  // identified as multiplayer again. Queue it rather than lose it.
  persistOrQueue(st, { game: gameId, won, h2h: { deviceId: oppId, name: (opponent && opponent.name) || '' } });
  return st;
}

/** The h2h mutation on its own, so a live call and a replayed queue entry can never drift. */
function applyHeadToHead(st, gameId, opponent, won) {
  const oppId = String((opponent && opponent.deviceId) || '').trim();
  if (!oppId) return;
  if (!st.h2h || typeof st.h2h !== 'object') st.h2h = {};
  const perGame = st.h2h[gameId] || (st.h2h[gameId] = {});
  const row = perGame[oppId] || (perGame[oppId] = { name: '', w: 0, l: 0 });
  if (!Number.isFinite(row.w)) row.w = 0;
  if (!Number.isFinite(row.l)) row.l = 0;
  const name = String((opponent && opponent.name) || '').trim();
  if (name) row.name = name;                               // keep the freshest name seen
  if (won === true) row.w += 1;
  else if (won === false) row.l += 1;
}

// --- A GAME LEFT MID-PLAY WITH NO SAVE TO RESUME (2026-10-29) -----------------------------------
//
// Matt: quitting a game against the computer after your first move is a LOSS. A game that SAVES and
// resumes needs nothing here (leaving is not quitting). A game with NO resume loses the game when it is
// left, and destroy() records the loss; but closing the app or the tab runs no destroy(). So such a game
// ARMS its loss here once the player has moved (the recorder's name and the arguments of the LOSS
// call, refreshed as the score changes) and DROPS it in the same breath as recording its real result.
// A loss still armed when the next page loads belongs to a game that died with the page, and is recorded
// then, through the game's own recorder (sub-counters included), once.
//
//   localStorage['gamehub.quitLoss.v1'] = { <gameId>: { f: <recorder>, a: [args], c: <code>, k: <statsKey>, t } }
//
// A loss is recorded only under the store it was armed in (`k`): another player active on the phone
// leaves it waiting for its owner. Never throws.
const QUIT_KEY = 'gamehub.quitLoss.v1';
const QUIT_RECORDERS = () => ({
  recordResult, recordYahtzee, recordAirHockey, recordBattleship, recordBoggle, recordCupPong,
  recordChinchon, recordEscoba, recordConnect4, recordTicTacToe, recordDotsBoxes, recordDominoes,
  recordMinesweeper, recordContexto, recordBaseball, recordLiveResult,
});
// Markers THIS page armed and still believes armed. While any is live, their time is refreshed every
// minute (second pass, 2026-10-29): the hub settles only a marker 30+ minutes old, so a game still
// running in another tab or window is never settled under it. A page frozen that long (app in the
// background) can come back to find its marker taken: `quitLossLost()` then says so, and the game must
// not record its real result too (it already counted as a loss).
const _armedHere = new Set();
let _quitTick = null;
const QUIT_TICK_MS = 60 * 1000;
function quitTick() {
  if (!_armedHere.size) { if (_quitTick) { clearInterval(_quitTick); _quitTick = null; } return; }
  const q = readQuit();
  let changed = false;
  for (const id of _armedHere) if (q[id]) { q[id].t = Date.now(); changed = true; }
  if (changed) writeQuit(q);
}

function readQuit() {
  const q = readJSON(QUIT_KEY);
  return q && typeof q === 'object' && !Array.isArray(q) ? q : {};
}
function writeQuit(q) {
  try { localStorage.setItem(QUIT_KEY, JSON.stringify(q)); } catch (err) { console.error('[game-stats] quit-loss marker not saved', err); }
}

/** The player has moved in a game with no resume: quitting it from now on is a loss, recorded as
 *  `<fn>(...args)` (one of QUIT_RECORDERS). Call again to refresh the arguments (score so far). */
export function armQuitLoss(gameId, fn, args, tag) {
  if (!QUIT_RECORDERS()[fn]) return;
  const q = readQuit();
  q[gameId] = { f: fn, a: Array.from(args || []), c: activeCode(), k: statsKey(), t: Date.now() };
  if (tag && typeof tag === 'object' && tag.m) q[gameId].m = tag;   // the game's mode (modeTag, 2026-10-30)
  writeQuit(q);
  keepFresh(gameId);
}
function keepFresh(gameId) {
  _armedHere.add(gameId);
  if (!_quitTick && typeof setInterval === 'function') {
    _quitTick = setInterval(quitTick, QUIT_TICK_MS);
    if (_quitTick && typeof _quitTick.unref === 'function') _quitTick.unref();   // node tests never wait on it
  }
}

/** Refresh an armed marker's time without changing it (the game is still being played, or a page
 *  picked the game back up), and keep it fresh from this page from now on. False = nothing armed. */
export function touchQuitLoss(gameId) {
  const q = readQuit();
  if (!q[gameId]) return false;
  q[gameId].t = Date.now();
  writeQuit(q);
  keepFresh(gameId);
  return true;
}

/** This page stops keeping `gameId`'s marker fresh (the game was put away, not finished: a live room
 *  detached on destroy). The marker stays; it settles like any page that died. */
export function releaseQuitLoss(gameId) { _armedHere.delete(gameId); }

/** The armed marker for `gameId` ({ f, a, c, k, t }), or null. */
export function quitLossInfo(gameId) { return readQuit()[gameId] || null; }

/** True when THIS page armed `gameId`'s loss and somebody else has since recorded it (the hub settled
 *  a marker this page left unrefreshed for 30 minutes). The game then records NOTHING more for that
 *  game: it already counted as a loss (one result per game). */
export function quitLossLost(gameId) { return _armedHere.has(gameId) && !readQuit()[gameId]; }

/** The game recorded its real result (or the armed loss no longer applies): forget the marker. */
export function dropQuitLoss(gameId) {
  _armedHere.delete(gameId);
  const q = readQuit();
  if (!q[gameId]) return;
  delete q[gameId];
  writeQuit(q);
}

/** Is a quit loss armed for this game? */
export function quitLossArmed(gameId) { return !!readQuit()[gameId]; }

/** Record the armed loss for `gameId` now (the game is being quit), once. True when recorded. */
export function takeQuitLoss(gameId) { return takeOne(gameId, false); }
/** `bySettle`: the hub settling a marker its page did not take on purpose. A marker THIS page armed
 *  and is still playing under stays listed in `_armedHere`, so `quitLossLost` can tell the game. */
function takeOne(gameId, bySettle) {
  const q = readQuit();
  const m = q[gameId];
  if (!m) return false;
  if (m.k && m.k !== statsKey()) return false;   // armed under another player's store: theirs to take
  if (!bySettle) _armedHere.delete(gameId);
  delete q[gameId];
  writeQuit(q);                                  // dropped BEFORE the write, so it can never count twice
  notePlay(gameId, 'quitLoss', [m.f, m.t]);      // the play log says this loss was a quit
  const fn = QUIT_RECORDERS()[m.f];
  if (!fn) return false;
  try { withTag(m.m, () => fn(...(Array.isArray(m.a) ? m.a : []))); return true; } catch (err) { console.error('[game-stats] quit loss not recorded', err); return false; }
}

/** Every loss left armed by a game that died with its page (app or tab closed mid-game). The hub calls
 *  it at load with an age (a game open in another tab keeps its marker fresher than that); a game with
 *  no resume calls `takeQuitLoss(own id)` at mount, where its previous page is certainly gone. */
export function settleQuitLosses(olderThanMs = 0) {
  const q = readQuit();
  const now = Date.now();
  for (const id of Object.keys(q)) {
    const m = q[id];
    if (!m || !(now - (+m.t || 0) >= olderThanMs)) continue;
    takeOne(id, true);
  }
}

// --- LEAVING A LIVE ROOM (second pass, 2026-10-29) -------------------------------------------------
//
// A live-room result decided by a LEAVE (the leaver's loss, the other side's win, a "Claim win") is
// recorded through the game's own recorder ('mp' bucket) plus head-to-head, at most ONCE per match per
// storage: `gamehub.liveCounted.v1` lists the matches already counted (`<game>:<room>:<game number>`).
// A match that ended normally is listed too (js/live-leave.js `done`), so a leave arriving after the
// end adds nothing. Additive only; the list keeps the last 300.
const LIVE_LEDGER = 'gamehub.liveCounted.v1';
export function liveCounted(key) {
  const l = readJSON(LIVE_LEDGER);
  return Array.isArray(l) && l.includes(String(key));
}
export function markLiveCounted(key) {
  const l = readJSON(LIVE_LEDGER);
  const list = Array.isArray(l) ? l.filter((x) => typeof x === 'string') : [];
  if (list.includes(String(key))) return;
  list.push(String(key));
  try { localStorage.setItem(LIVE_LEDGER, JSON.stringify(list.slice(-300))); } catch (err) { console.error('[game-stats] live ledger not saved', err); }
}
/** One live-room result decided by a leave: `<fn>(...args)` (the game's own recorder, 'mp' bucket),
 *  then head-to-head against each of `opps` ({ deviceId, name }). Once per `key`. True when recorded. */
export function recordLiveResult(key, statsId, fn, args, opps, won, tag) {
  if (!key || liveCounted(key)) return false;
  const rec = QUIT_RECORDERS()[fn];
  if (!rec || fn === 'recordLiveResult') return false;
  notePlay(statsId || 'live', 'recordLiveResult', [key, fn, won]);   // evidence: this result came through a live-room leave
  markLiveCounted(key);                           // listed BEFORE the write, so it can never count twice
  try { withTag(tag, () => rec(...(Array.isArray(args) ? args : []))); } catch (err) { console.error('[game-stats] live result not recorded', err); return false; }
  for (const o of Array.isArray(opps) ? opps : []) {
    if (o && o.deviceId) { try { recordHeadToHead(statsId, { deviceId: o.deviceId, name: o.name || '' }, !!won); } catch { /* never block the result */ } }
  }
  return true;
}

export { GAMES, ARCHIVED_GAMES, STATS_KEY, DEVICE_KEY, OWNER_KEY, FORK_KEY, storeKeyFor };
export default {
  deviceId, loadStats, recordResult, recordConnect4, recordChinchon, recordNutsBolts, recordEscoba,
  recordBallRun, recordTicTacToe, recordDotsBoxes, recordBoggle, recordSnake, recordYahtzee,
  recordDominoes, recordHillClimb, recordBattleship, recordSkeeball, unlockSkeeballBoard, recordHeadToHead,
  statsKey, statsId, statsOwner, activeCode,
  GAMES, STATS_KEY, DEVICE_KEY, OWNER_KEY, FORK_KEY, storeKeyFor,
};
