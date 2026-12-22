// players-agg.js - PURE, Node-safe aggregation of the synced players/ records into ONE row per person.
//
// Display-only: it never writes or merges the stored per-device records, so nothing is lost and
// per-device counts never double-count (a game is only ever recorded on the device it was played on,
// so summing across a person's devices is exact). Imports ONLY the GAMES and ARCHIVED_GAMES constants from game-stats.js
// (no DOM, no localStorage at import time), so it unit-tests headless with `node`.
//
// Identity precedence: a player code (profile.playerId) groups devices across renames; falling back to
// the (lowercased) profile name, then to the device id. Legacy records with no code group by name,
// exactly like today, so nothing regresses.

import { GAMES, ARCHIVED_GAMES, NB_TIERS, nbParseRanges, CARRY_TEST, carriedGame, wlBest, wlHintBest } from './game-stats.js';
import { mergeBoards, mergeUnlocked } from './arcade-scores.js';
import { correctStats, isVoidedMatch, FULL_LEVEL, fullLevelGame, adjustGame, adjustModesGame, withHandAdjust, HAND_RESULTS, handResultsGame, flickTestGame } from './stats-corrections.js';
import { mergePlayVoidAdj, applyPlayCaps } from './play-voids.js';
import { WO_TIERS, woList, RUSH_MODES, woRushRuns, woRushBestMap, woCapCl, woLegacyAdd } from './arrow-maze-time.js';
import { glBest } from './gridlock-points.js';
import { wwMerge, wwHintBest, wwDailyMerge, WW_DAY_RE } from './word-weaver-points.js';

export const SOLO = new Set(['nutsbolts', 'ballrun', 'snake', 'hillclimb', 'skeeball', 'golf', 'sudoku', 'minesweeper', 'contexto', 'brickblitz', 'murdoku', 'wayout', 'gridlock', 'spellingbee', 'wordweaver', 'tower', 'wordladder']);  // solo: win-only (no loss axis) or score-based

/** 'You' is profile-store's default when a name is left blank, so it is a placeholder, not a name. */
export const isPlaceholderName = (n) => { const s = (typeof n === 'string' ? n : '').trim().toLowerCase(); return !s || s === 'you'; };
// An ARCHIVED game (js/game-stats.js) is still in GAMES because its records are still stored, but
// it is counted nowhere: not solo, not competitive, not in any total.
export const COMPETITIVE = GAMES.filter((g) => !SOLO.has(g) && !ARCHIVED_GAMES.includes(g));

const DIFFS = ['easy', 'medium', 'hard', 'expert'];
const emptyGrid = () => {
  const side = () => ({ easy: { w: 0, l: 0 }, medium: { w: 0, l: 0 }, hard: { w: 0, l: 0 }, expert: { w: 0, l: 0 } });
  return { player: side(), computer: side() };
};

// Alternate profile names known to be the same person (hand-maintained for this family hub).
// Keys and values are LOWERCASED names; the value is the identity everything folds into.
//
// `lill` -> `lili` (2026-07-31): Lili has two devices whose local profiles spell her name
// differently, so she rendered as two rows. This was "fixed" once before by editing the record in
// Firebase, and it came back - because a server-side rename does not stick. `stats-net.js`'s
// syncMyStats() mirrors each device's OWN localStorage profile up on every hub load, so the phone
// still holding `name: "Lill"` simply rewrote the record back the next time it opened the app.
// Aliasing here is immune to that: it is applied at READ time, on every render, no matter what the
// devices push. (The durable alternative is renaming the profile ON the device itself, or linking
// both devices to one player code - either would also work, and this alias stays harmless if so.)
// 2026-11-02, Matt: "merge Begoña and Bego ... Andrew Powell with Andrew P. Use their more recent name"
// (each pair was two codes; the newer record's name wins: Begoña synced Oct 31, Bego Aug 1; Andrew P Aug 1,
// Andrew Powell Jul 31).
const NAME_ALIAS = { matt: 'mattyice', lill: 'lili', bego: 'begoña', 'andrew powell': 'andrew p' };
const canonName = (n) => NAME_ALIAS[n] || n;
/** The name an ALIAS folds into ('matt' -> 'mattyice'), or null for a name that is not an alias. Such a
 *  name is RESERVED (2026-10-29, js/stats-net.js usernameStatus): only the code that owns the target may
 *  newly take it, or anyone typing "Matt" would merge into MattyIce's row. */
export const aliasTarget = (raw) => {
  const k = (typeof raw === 'string' ? raw : '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(NAME_ALIAS, k) ? NAME_ALIAS[k] : null;
};
/** The alias-folded, lowercased form of a profile name - what two names must share to be one person. */
export const canonicalName = (raw) => canonName((typeof raw === 'string' ? raw : '').trim().toLowerCase());

// Preferred DISPLAY spelling for a folded identity, keyed by the canonical (lowercased) name.
// Grouping alone is not enough: `grp.name` below takes the most recently active device's raw name,
// so a merged Lili would still have flickered between "Lili" and "Lill" depending on which phone
// synced last. An entry here pins the row's label. Names with no entry are displayed exactly as the
// device wrote them (which is why `mattyice` has none - its display behaviour is unchanged).
const DISPLAY_NAME = { lili: 'Lili', 'begoña': 'Begoña', 'andrew p': 'Andrew P' };
const displayName = (raw) => {
  const s = (typeof raw === 'string' ? raw : '').trim();
  return DISPLAY_NAME[canonName(s.toLowerCase())] || s;
};

const codeOf = (p) => (typeof (p || {}).playerId === 'string' ? p.playerId : '').trim().toUpperCase();
const nameOf = (p) => canonName((typeof (p || {}).name === 'string' ? p.name : '').trim().toLowerCase());

/**
 * Identity as a GRAPH rather than a precedence list: two devices are the same person when they share
 * a player code OR a (canonical) profile name, and that relation is transitive. So a person whose
 * devices are partly coded and partly not - or who has two codes under one name - still resolves to a
 * SINGLE player, which is exactly how history was getting stranded on separate rows. Devices with
 * neither a code nor a name stay on their own until they get one.
 * Returns { keyFor(profileLike, deviceId) -> stable group key }.
 */
export function buildIdentity(all) {
  const parent = new Map();
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); return x; };
  const find = (x) => { add(x); while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  // A CODE'S NAME IS ITS NEWEST RECORD'S NAME (2026-09-24). Matt: "The stats for Test1 and MattyIce
  // are identical. They shouldn't be." One stale record - device 2b0d7c05, last synced 2026-09-13,
  // named "test1" while carrying QZCC4, a code MattyIce uses - bridged the two for ever:
  // test1(DREG5) -> name "test1" -> that record -> QZCC4 -> MattyIce. A record whose name is not its
  // code's CURRENT name is a leftover of a rename, so it still joins its CODE (its history stays with
  // the code's owner) but no longer lends that old name to the graph. A record with no code keeps
  // joining by name exactly as before. Measured against all 280 synced records the day it shipped:
  // exactly one grouping changed (test1/DREG5 split back out); every other person was identical.
  const current = new Map();
  for (const id of Object.keys(all || {})) {
    const rec = all[id] || {};
    const code = codeOf(rec.profile);
    if (!code) continue;
    const at = +rec.updatedAt || 0;
    const cur = current.get(code);
    if (!cur || at >= cur.at) current.set(code, { at, name: nameOf(rec.profile) });
  }
  for (const id of Object.keys(all || {})) {
    const p = (all[id] || {}).profile || {};
    const dev = add('device:' + id), code = codeOf(p), name = nameOf(p);
    if (code) union(dev, 'code:' + code);
    if (name && (!code || current.get(code).name === name)) union(dev, 'name:' + name);
  }
  return {
    keyFor(profileLike, fallbackId) {
      const code = codeOf(profileLike), name = nameOf(profileLike);
      if (code) return find('code:' + code);
      if (name) return find('name:' + name);
      return find('device:' + fallbackId);
    },
  };
}

/** Single-record identity (no cross-record graph). Kept for callers that only have one profile. */
export function identityKey(profileLike, fallbackId) {
  const code = codeOf(profileLike), name = nameOf(profileLike);
  if (code) return { key: 'code:' + code, playerId: code };
  if (name) return { key: 'name:' + name, playerId: null };
  return { key: 'device:' + fallbackId, playerId: null };
}

/** ONE CHALLENGE MATCH, COUNTED ONCE PER PERSON (2026-10-29). Each challenge game counts a finished
 *  match once per phone storage, so the same person on two devices (or Safari and the Home Screen app)
 *  had it twice. `grp._mp[game][matchId]` lists what each of their devices added for it ('w' won,
 *  'l' lost, 'd' played only); every copy past the first is taken back out of `byDiff.mp` and `total`
 *  (and Battleship's `bs`). Read time only: no record is changed. A match in VOIDED_MATCHES is left to
 *  its own `vd` correction. Counts that carry no id (live rooms, anything before 2026-10-29) are untouched. */
function dedupeChallenges(grp, outcomes = null) {
  for (const g of Object.keys(grp._mp)) {
    const dst = grp.games[g];
    if (!dst) continue;
    const per = grp._mp[g];
    let played = 0, won = 0, lost = 0;
    for (const mid of Object.keys(per)) {
      const copies = per[mid];
      if (copies.length < 2 || isVoidedMatch(g, mid)) continue;
      // WHICH COPY STAYS when a person's devices DISAGREE about one match (2026-10-29, second pass).
      // The first pass kept a win over anything, so one device that counted a forged win (a phone
      // clock set forward "timed out" the opponent) beat the loss the real match gave on another.
      // Now: the match's real outcome for this person decides when the caller knows it
      // (`corrections.mpOutcomes[game][matchId][CODE]`); otherwise the LEAST favourable copy stays
      // (a loss, then played-only, then a win). A phone only ever counts a loss from a match that
      // says this person lost, and nobody forges a loss against themselves, so a loss that
      // contradicts a win is the copy to believe; a win that contradicts a draw/void is kept as
      // played. Devices that AGREE are untouched (any copy is the same). Nothing stored changes.
      // Disagreement is judged on what each device RECORDED: a win an integrity void turned into
      // played-only on one device is the same answer as the other device's win (that win is kept).
      const known = outcomes && grp.playerId && outcomes[g] && outcomes[g][mid] ? outcomes[g][mid][grp.playerId] : null;
      const disagree = new Set(copies.map((c) => c.raw)).size > 1;
      const sorted = copies.slice().sort(disagree
        ? (x, y) => ({ l: 0, d: 1, w: 2 })[x.raw] - ({ l: 0, d: 1, w: 2 })[y.raw]
        : (x, y) => ({ w: 0, l: 1, d: 2 })[x.v] - ({ w: 0, l: 1, d: 2 })[y.v]);
      const hit = (known === 'w' || known === 'l' || known === 'd') ? sorted.findIndex((c) => c.raw === known) : -1;
      const keep = hit >= 0 ? hit : 0;
      const extra = sorted.filter((_, i) => i !== keep).map((c) => c.v);
      for (const v of extra) { played++; if (v === 'w') won++; else if (v === 'l') lost++; }
    }
    if (!played) continue;
    const less = (b) => {
      if (!b) return;
      b.played = Math.max(0, (b.played | 0) - played);
      b.won = Math.max(0, (b.won | 0) - won);
      b.lost = Math.max(0, (b.lost | 0) - lost);
    };
    less(dst.byDiff.mp);
    less(dst.total);
    if (g === 'battleship') less(dst.bs);
  }
}

/** Nuts & Bolts: ONE WIN PER LEVEL PER PERSON (2026-10-29). A fresh storage (Safari beside the Home
 *  Screen app, cleared data) starts every tier at level 1 again, so the same easy Expert levels were
 *  won again and the person's devices added up. Since then each solve also names its level
 *  (`nb.lv[tier]`, js/game-stats.js recordNutsBolts) and the record keeps how far its older, untracked
 *  wins reach (`nb.leg[tier]`; a record with no snapshot reaches its best level at that tier, else its
 *  win count). Per person and tier, a tracked level counts once, and not at all when one of their
 *  records' untracked wins already reaches it. Every extra copy is taken back out of that tier's
 *  played/won, `total` and `nb.solved`. Read time only; untracked wins count exactly as before. */
function rangesCount(rs) { let n = 0; for (const [a, b] of rs) n += b - a + 1; return n; }
function rangesMinus(u, c) {
  let n = 0;
  for (const [a, b] of u) {
    let cur = a;
    for (const [x, y] of c) {
      if (y < cur) continue;
      if (x > b) break;
      if (x > cur) n += Math.min(b, x - 1) - cur + 1;
      cur = Math.max(cur, y + 1);
      if (cur > b) break;
    }
    if (cur <= b) n += b - cur + 1;
  }
  return n;
}
function nbCollect(grp, src) {
  const nb = src.nb || {};
  const per = grp._nb || (grp._nb = {});
  for (const t of NB_TIERS) {
    const lv = nbParseRanges(((nb.lv || {})[t]));
    const leg = nb.leg && typeof nb.leg === 'object' ? Number(nb.leg[t]) : NaN;
    const best = (((nb.bestByTier || {})[t]) | 0);
    const top = Number.isFinite(leg) ? Math.max(0, leg | 0) : (best > 0 ? best : ((((src.byDiff || {})[t] || {}).won) | 0));
    if (!lv.length && !top) continue;
    (per[t] || (per[t] = [])).push({ lv, top });
  }
}
/** Sudoku / Murdoku help counts (`hc`: { <tier>: { h1, h2, h3 } }, 2026-11-03) added into `dst.hc`. */
function addHelpCounts(dst, hc) {
  if (!hc || typeof hc !== 'object' || Array.isArray(hc)) return;
  if (!dst.hc || typeof dst.hc !== 'object') dst.hc = {};
  for (const t of Object.keys(hc)) {
    const b = hc[t];
    if (!b || typeof b !== 'object') continue;
    const d = dst.hc[t] || (dst.hc[t] = {});
    for (const k of ['h1', 'h2', 'h3']) if (b[k] != null) d[k] = (d[k] | 0) + Math.max(0, b[k] | 0);
  }
}
function dedupeNutsBolts(grp) {
  const dst = grp.games.nutsbolts;
  for (const t of Object.keys(grp._nb)) {
    const recs = grp._nb[t];
    let sum = 0;
    const all = [];
    for (const r of recs) { sum += rangesCount(r.lv); all.push(...r.lv); }
    if (!sum) continue;
    const union = nbParseRanges(all.map(([a, b]) => `${a}-${b}`).join(','));
    const cover = nbParseRanges(recs.filter((r) => r.top > 0).map((r) => `1-${r.top}`).join(','));
    const extra = sum - rangesMinus(union, cover);
    if (extra <= 0) continue;
    const less = (b) => { if (!b) return; b.played = Math.max(0, (b.played | 0) - extra); b.won = Math.max(0, (b.won | 0) - extra); };
    less(dst.byDiff[t]);
    less(dst.total);
    if (dst.nb) dst.nb.solved = Math.max(0, (dst.nb.solved | 0) - extra);
  }
}

/** Has this Arrow Maze record cleared anything (so its clears count, even with no `wo` yet)? */
const woHasWins = (game) => !!game && WO_TIERS.some((t) => (((game.byDiff || {})[t] || {}).won | 0) > 0);

/** Sudoku's NO-HINT solves per tier for ONE record (2026-10-29, Matt: a hint solve is a win "but
 *  ranked below" every no-hint solve). `sd.clean[tier]` counts the solves with zero hints recorded
 *  since hint use was tracked per solve. Wins from before that (`sd.pre.won`, snapshotted at the
 *  first tracked solve; the whole byDiff when there is no snapshot yet) are no-hint ONLY when
 *  proven: that record's lifetime hints were 0 then (`sd.pre.hints`, else `sd.hints`), so none of
 *  them can have used one. Otherwise they stay wins and rank with the hint solves. Never more than
 *  the tier's stored wins. */
export function sdNoHintOf(game) {
  const g = game || {};
  const sd = g.sd || {}, bd = g.byDiff || {};
  const pre = sd.pre && typeof sd.pre === 'object' && !Array.isArray(sd.pre) ? sd.pre : null;
  const legacyHints = pre ? Number(pre.hints) : Number(sd.hints);
  const proven = Number.isFinite(legacyHints) && legacyHints === 0;
  const clean = sd.clean && typeof sd.clean === 'object' ? sd.clean : {};
  const out = {};
  for (const k of DIFFS) {
    const won = Math.max(0, ((bd[k] || {}).won) | 0);
    const legacy = proven ? Math.max(0, (pre ? ((pre.won || {})[k]) : won) | 0) : 0;
    const n = Math.min(won, Math.max(0, clean[k] | 0) + legacy);
    if (n > 0) out[k] = n;
  }
  return out;
}

/** Aggregate the players/ map (deviceId -> record) into an UNSORTED list of one-per-person groups.
 *  Each group's `games[g]` is in the CANONICAL stats shape ({ total, byDiff, +grid/cc/es/nb }) so the
 *  same object doubles as a valid `st.games` for the Stats screens. Group also carries roll-ups:
 *  { key, playerId, name, emoji, message, messageAt, devices, updatedAt, games, comp:{played,won,lost},
 *  solo:{solved,bestLevel,moves}, totalPlays }.
 *  `opts.noHand` (2026-11-23): skip the per-person hand numbers (HAND_RESULTS, HAND_ADJUST, console adjust). For
 *  withRestoredBoard, which merges a few restored records into a board row that already has them: applied a second
 *  time they doubled (Matt's row: +1 Dots and Boxes win, +2 Hoops Medium wins). */
export function aggregatePlayers(all, corrections, opts) {
  const noHand = !!(opts && opts.noHand);
  const groups = new Map();
  const ident = buildIdentity(all);
  for (const id of Object.keys(all || {})) {
    const rec = all[id] || {};
    const prof = rec.profile || {};
    const key = ident.keyFor(prof, id);
    const playerId = codeOf(prof) || null;
    let grp = groups.get(key);
    if (!grp) {
      grp = {
        key, playerId, name: '', emoji: '', message: '', messageAt: 0, devices: 0, updatedAt: 0, games: {},
      };
      for (const g of GAMES) grp.games[g] = { total: { played: 0, won: 0, lost: 0 }, byDiff: {} };
      groups.set(key, grp);
    }
    grp.devices += 1;
    if (playerId && !grp.playerId) grp.playerId = playerId;
    const upd = +rec.updatedAt || 0;                       // NOT `| 0` (server timestamps overflow 32 bits)
    const rawName = (prof.name || '').trim();
    if (upd >= grp.updatedAt) { grp.updatedAt = upd; if (prof.emoji) grp.emoji = prof.emoji; }
    // Display name: a real name ALWAYS beats the 'You' placeholder (a freshly linked device saves
    // blank -> 'You', and being newest would otherwise rename the whole player); within the same
    // class, the most recently active device wins.
    if (rawName) {
      const curPlace = isPlaceholderName(grp.name), newPlace = isPlaceholderName(rawName);
      if (!grp.name || (curPlace && !newPlace) || (curPlace === newPlace && upd >= (grp._nameAt || 0))) {
        // displayName() pins the label for a folded identity (see DISPLAY_NAME above); every other
        // name passes through untouched.
        grp.name = displayName(rawName); grp._nameAt = upd;
      }
    }
    // Message: newest EDIT wins, keyed off messageAt (the profile's own edit stamp), NOT rec.updatedAt
    // (the record's sync time). A device that merely re-synced without ever setting a message has
    // messageAt 0 and can never overwrite. A CLEARED message with a newer stamp is allowed to win:
    // this is a preference, not history (THE LAW rule 2's carve-out), so clearing must work.
    const msgAt = +prof.messageAt || 0;
    if (msgAt >= grp.messageAt) { grp.messageAt = msgAt; grp.message = (prof.message || '').trim(); }
    // ADMIN CORRECTIONS (2026-08-24) are applied HERE, per source record, before anything merges:
    // they are keyed by statsId (this record's key), and merging first would blend a voided board's
    // numbers into a person's total where no per-device correction could reach them any more.
    // Purely a read-time overlay - `rec` is never mutated, and players/<id> is never written by any
    // path in this file. See js/stats-corrections.js. A missing corrections argument (every caller
    // that predates this, and every test) leaves the record exactly as it was.
    const corrected = corrections ? correctStats(rec.stats, id, corrections) : rec.stats;
    let games = (corrected && corrected.games) || {};
    // Flick Soccer's pre-v1507 Test games (games.flicksoccer.fx) count, per record (Matt, 2026-11-08: "count all test games").
    if (games.flicksoccer) { const f = flickTestGame(games.flicksoccer); if (f !== games.flicksoccer) games = { ...games, flicksoccer: f }; }
    // A released game's TEST plays count too where Matt asked (js/game-stats.js CARRY_TEST, 2026-11-02): a record
    // whose phone has not stamped `carried` yet is combined here, at read time; `rec` is never changed.
    for (const cg of Object.keys(CARRY_TEST)) {
      if (!corrected || !corrected.testGames || !corrected.testGames[cg]) continue;
      const c = carriedGame(corrected, cg);
      if (c !== games[cg]) games = { ...games, [cg]: c };
    }
    for (const g of GAMES) {
      const src = games[g] || {};
      const t = src.total || {};
      const dst = grp.games[g];
      dst.total.played += t.played | 0; dst.total.won += t.won | 0; dst.total.lost += t.lost | 0;
      const bd = src.byDiff || {};
      for (const k of Object.keys(bd)) {
        const b = bd[k] || {}; const d = dst.byDiff[k] || (dst.byDiff[k] = { played: 0, won: 0, lost: 0 });
        d.played += b.played | 0; d.won += b.won | 0; d.lost += b.lost | 0;
      }
      // WHICH MODE each game was (2026-10-30, js/game-stats.js withMode): summed per person, like
      // byDiff. Challenge copies counted on two of a person's devices are NOT taken back out here yet
      // (each copy's mode is kept in `mpModes` for that); nothing reads byMode for a board yet.
      const bm = src.byMode;
      if (bm && typeof bm === 'object' && !Array.isArray(bm)) {
        const dm = dst.byMode || (dst.byMode = {});
        for (const mk of Object.keys(bm)) {
          const per = bm[mk];
          if (!per || typeof per !== 'object') continue;
          const to = dm[mk] || (dm[mk] = {});
          for (const dk of Object.keys(per)) {
            const b = per[dk] || {}; const d = to[dk] || (to[dk] = { played: 0, won: 0, lost: 0 });
            d.played += b.played | 0; d.won += b.won | 0; d.lost += b.lost | 0;
            // The mode's best (2026-11-02, read by the stats screens): `hi` the most, `lo` the least non-zero.
            if (Number.isFinite(+b.hi) && +b.hi > 0) d.hi = Math.max(+d.hi || 0, +b.hi);
            if (Number.isFinite(+b.lo) && +b.lo > 0) d.lo = +d.lo > 0 ? Math.min(+d.lo, +b.lo) : +b.lo;
            // Every score's running total and count (2026-11-06): summed, like played.
            for (const k of ['hs', 'hn', 'ls', 'ln']) if (Number.isFinite(+b[k]) && +b[k] > 0) d[k] = (+d[k] || 0) + (+b[k]);
          }
        }
      }
      // PER-MATCH DETAIL (2026-11-02, js/game-stats.js withMode's `detail`): `dt.<key>` counters and
      // `dt.<key>.<value>` fact counts, summed per person (all counters, so they add). Without this
      // branch a person's second device would hide the first one's detail (js/CLAUDE.md).
      const sdt = src.dt;
      if (sdt && typeof sdt === 'object' && !Array.isArray(sdt)) {
        const ddt = dst.dt || (dst.dt = {});
        for (const k of Object.keys(sdt)) {
          const v = sdt[k];
          if (typeof v === 'number') {
            if (!Number.isFinite(v) || v < 0 || (ddt[k] != null && typeof ddt[k] !== 'number')) continue;
            ddt[k] = (ddt[k] || 0) + v;
          } else if (v && typeof v === 'object' && !Array.isArray(v)) {
            if (ddt[k] != null && (typeof ddt[k] !== 'object' || Array.isArray(ddt[k]))) continue;
            const to = ddt[k] || (ddt[k] = {});
            for (const fv of Object.keys(v)) { const n = +v[fv]; if (Number.isFinite(n) && n > 0) to[fv] = (to[fv] || 0) + n; }
          }
        }
      }
      // Which challenge matches this device's 'mp' counts were (2026-10-29, js/game-stats.js
      // withChallengeMatch): gathered per person, so a match counted on two of their devices is
      // taken back out once per extra copy below. An integrity void (correctStats) already took this
      // record's wins away, so its copies count as played only.
      if (src.mpIds && typeof src.mpIds === 'object' && !Array.isArray(src.mpIds)) {
        const ivd = !!(corrections && corrections.integrity && corrections.integrity[id] && corrections.integrity[id][g] === true);
        const per = (grp._mp || (grp._mp = {}))[g] || (grp._mp[g] = {});
        for (const mid of Object.keys(src.mpIds)) {
          const raw = src.mpIds[mid];
          if (raw !== 'w' && raw !== 'l' && raw !== 'd') continue;
          // `v` is what this copy still adds; `raw` what the device recorded (disagreement is judged on it).
          (per[mid] || (per[mid] = [])).push({ v: ivd && raw === 'w' ? 'd' : raw, raw });
        }
      }
      if (g === 'connect4' && src.grid) {
        if (!dst.grid) dst.grid = emptyGrid();
        for (const side of ['player', 'computer']) for (const d of DIFFS) {
          const c = (src.grid[side] && src.grid[side][d]) || {};
          dst.grid[side][d].w += c.w | 0; dst.grid[side][d].l += c.l | 0;
        }
      } else if (g === 'chinchon' && src.cc) {
        if (!dst.cc) dst.cc = { closed: 0, minusTen: 0, chinchons: 0 };
        dst.cc.closed += src.cc.closed | 0; dst.cc.minusTen += src.cc.minusTen | 0; dst.cc.chinchons += src.cc.chinchons | 0;
      } else if (g === 'escoba' && src.es) {
        if (!dst.es) dst.es = { escobas: 0 };
        dst.es.escobas += src.es.escobas | 0;
      } else if (g === 'nutsbolts' && (src.nb || src.byDiff)) {
        nbCollect(grp, src);
        if (src.nb) {
          if (!dst.nb) dst.nb = { solved: 0, moves: 0, bestLevel: 0 };
          dst.nb.solved += src.nb.solved | 0; dst.nb.moves += src.nb.moves | 0;
          dst.nb.bestLevel = Math.max(dst.nb.bestLevel, src.nb.bestLevel | 0);
        }
      } else if (g === 'sudoku' && src.sd) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without this branch
        // every Sudoku counter reads ZERO the moment a person's second device syncs, while each
        // device's own local store stays intact - THE LAW rule 1. Counters add; bestTimeMs is
        // LOWER-is-better and merges per tier with the same zero-sentinel Math.min guard as the
        // writer (js/game-stats.js's recordSudoku) - 0 never wins a merge.
        if (!dst.sd) dst.sd = { solved: 0, perfect: 0, hints: 0, mistakes: 0, bestTimeMs: {} };
        dst.sd.solved += src.sd.solved | 0;
        dst.sd.perfect += src.sd.perfect | 0;
        dst.sd.hints += src.sd.hints | 0;
        dst.sd.mistakes += src.sd.mistakes | 0;
        const sbt = src.sd.bestTimeMs || {};
        if (!dst.sd.bestTimeMs) dst.sd.bestTimeMs = {};
        for (const k of Object.keys(sbt)) {
          const cur = dst.sd.bestTimeMs[k] | 0;
          const val = sbt[k] | 0;
          if (val > 0) dst.sd.bestTimeMs[k] = cur > 0 ? Math.min(cur, val) : val;
        }
        // NO-HINT SOLVES per tier (2026-10-29): worked out PER RECORD before adding, because the
        // legacy proof (that record's own lifetime hints were 0) is lost once two records' hints add.
        if (!dst.sd.noHint) dst.sd.noHint = {};
        const nh = sdNoHintOf(src);
        for (const k of Object.keys(nh)) dst.sd.noHint[k] = (dst.sd.noHint[k] | 0) + nh[k];
        // Solves WITH help, by how much (2026-11-03, `sd.hc[tier].h1|h2|h3`): counters, so they add.
        addHelpCounts(dst.sd, src.sd.hc);
        if (src.sd.hcHelp != null) dst.sd.hcHelp = (dst.sd.hcHelp | 0) + Math.max(0, src.sd.hcHelp | 0);
      } else if (g === 'murdoku' && src.mu) {
        // Murdoku's no-hint solves (2026-10-29, js/game-stats.js recordMurdoku): counters, so they
        // add. Solves recorded before it have no hint record and are in neither count.
        if (!dst.mu) dst.mu = { clean: {}, hinted: {}, hints: 0 };
        dst.mu.hints += Math.max(0, src.mu.hints | 0);
        for (const key of ['clean', 'hinted']) {
          const m = src.mu[key];
          if (!m || typeof m !== 'object') continue;
          for (const k of Object.keys(m)) dst.mu[key][k] = (dst.mu[key][k] | 0) + Math.max(0, m[k] | 0);
        }
        addHelpCounts(dst.mu, src.mu.hc);   // `mu.hc[tier].h1|h2|h3` (2026-11-03), counters
      } else if (g === 'minesweeper' && src.ms) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without this branch every
        // Minesweeper counter reads ZERO the moment a person's second device syncs, while each
        // device's own local store stays intact - THE LAW rule 1. Counters add; bestTimeMs is
        // LOWER-is-better and merges per level with the same zero-sentinel Math.min guard as the
        // writer (js/game-stats.js's recordMinesweeper) - 0 never wins a merge.
        if (!dst.ms) dst.ms = { cleared: 0, flagsRight: 0, bestTimeMs: {} };
        dst.ms.cleared += src.ms.cleared | 0;
        dst.ms.flagsRight += src.ms.flagsRight | 0;
        const mbt = src.ms.bestTimeMs || {};
        if (!dst.ms.bestTimeMs) dst.ms.bestTimeMs = {};
        for (const k of Object.keys(mbt)) {
          const cur = dst.ms.bestTimeMs[k] | 0;
          const val = mbt[k] | 0;
          if (val > 0) dst.ms.bestTimeMs[k] = cur > 0 ? Math.min(cur, val) : val;
        }
        // Loss reasons, no-guess test rounds (2026-10-15) and counted no-guess plays (2026-10-16):
        // plain counters, so they add.
        for (const key of ['lossBy', 'practice', 'noGuess']) {
          const srcMap = src.ms[key];
          if (!srcMap || typeof srcMap !== 'object') continue;
          if (!dst.ms[key] || typeof dst.ms[key] !== 'object') dst.ms[key] = {};
          for (const [lv, counts] of Object.entries(srcMap)) {
            if (!counts || typeof counts !== 'object') continue;
            const d = dst.ms[key][lv] || (dst.ms[key][lv] = {});
            for (const [k, v] of Object.entries(counts)) d[k] = (d[k] | 0) + (v | 0);
          }
        }
        // Best % cleared per level (2026-10-15): higher-is-better, so the best device wins.
        const mbc = src.ms.bestClearedPct || {};
        if (!dst.ms.bestClearedPct) dst.ms.bestClearedPct = {};
        for (const k of Object.keys(mbc)) {
          dst.ms.bestClearedPct[k] = Math.max(dst.ms.bestClearedPct[k] | 0, mbc[k] | 0);
        }
      } else if (g === 'wayout' && (src.wo || woHasWins(src))) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without it Arrow Maze's
        // timed counts read as nothing the moment a second device syncs (THE LAW rule 1). Counters
        // add. Finish logs cannot be added across devices (each phone's is its own sequence), so per
        // difficulty the person keeps the log of the device with the most timed finishes there. A
        // record from before `log` existed offers its `recent` list instead.
        if (!dst.wo) dst.wo = { timed: {}, mistakes: 0, hints: 0, log: {}, _n: {} };
        // ONE LEVEL, ONE SCORE PER PERSON (2026-10-29, js/arrow-maze-time.js woPoints): each record's
        // legacy clears add into `lg[band]` (with the level numbers they cover), and the level sets
        // `cl[band]` unite, best per level, so a level cleared on two storages counts once. Every
        // record with Arrow Maze wins takes part, `wo` or not (its wins are legacy clears).
        if (!dst.wo.lg) dst.wo.lg = {};
        if (!dst.wo.cl) dst.wo.cl = {};
        // Each record's level set is gathered with its clear and slip stamps and the person's set is
        // built once every record is in (woCapCl, 2026-10-29: a clear is capped by the slips the
        // person's OTHER records stored on that level before it). `sl` merges per level, max only.
        const sw = src.wo || {};
        for (const tier of WO_TIERS) {
          dst.wo.lg[tier] = woLegacyAdd(dst.wo.lg[tier], src, tier);
          const c = (sw.cl || {})[tier];
          const pick = (k) => { const m = (sw[k] || {})[tier]; return m && typeof m === 'object' && !Array.isArray(m) ? m : null; };
          if (typeof c === 'string' && c) {
            const per = (grp._wo || (grp._wo = {}))[tier] || (grp._wo[tier] = []);
            per.push({ cl: c, ct: pick('ct'), sl: pick('sl'), sf: pick('sf') });
          } else if (pick('sl')) {
            const per = (grp._wo || (grp._wo = {}))[tier] || (grp._wo[tier] = []);
            per.push({ cl: '', ct: null, sl: pick('sl'), sf: pick('sf') });
          }
          const sl = pick('sl');
          if (sl) {
            if (!dst.wo.sl) dst.wo.sl = {};
            const into = dst.wo.sl[tier] || (dst.wo.sl[tier] = {});
            for (const k of Object.keys(sl)) {
              const v = Math.max(0, Math.floor(Number(sl[k]) || 0));
              if (/^L\d{1,7}$/.test(k) && v > 0) into[k] = Math.max(into[k] | 0, v);
            }
          }
        }
        if (src.wo) {
          dst.wo.mistakes += src.wo.mistakes | 0;
          dst.wo.hints += src.wo.hints | 0;
          if (!dst.wo.pts) dst.wo.pts = {};
          if (!dst.wo.ptsN) dst.wo.ptsN = {};
          for (const tier of WO_TIERS) {
            const n = ((src.wo.timed || {})[tier]) | 0;
            dst.wo.timed[tier] = (dst.wo.timed[tier] | 0) + n;
            // Points earned with hints and lost lives counted (2026-10-17): counters, so they add.
            dst.wo.pts[tier] = (dst.wo.pts[tier] | 0) + (((src.wo.pts || {})[tier]) | 0);
            dst.wo.ptsN[tier] = (dst.wo.ptsN[tier] | 0) + (((src.wo.ptsN || {})[tier]) | 0);
            const log = woList(((src.wo.log || src.wo.recent) || {})[tier]);
            if (n > (dst.wo._n[tier] | 0)) { dst.wo._n[tier] = n; dst.wo.log[tier] = log; }
          }
          // RUSH (2026-10-14): each week's best is the best on ANY of the person's devices (Math.max,
          // never a sum); the run lists are each phone's own sequence, so the person keeps the longest.
          if (src.wo.rush && typeof src.wo.rush === 'object') {
            if (!dst.wo.rush) dst.wo.rush = { runs: {}, best: {} };
            for (const m of RUSH_MODES) {
              const best = woRushBestMap((src.wo.rush.best || {})[m]);
              const into = dst.wo.rush.best[m] || (dst.wo.rush.best[m] = {});
              for (const [w, v] of Object.entries(best)) into[w] = Math.max(into[w] ?? -1, v);
              const runs = woRushRuns((src.wo.rush.runs || {})[m]);
              if (runs.length > (dst.wo.rush.runs[m] || []).length) dst.wo.rush.runs[m] = runs;
            }
          }
        }
      } else if (g === 'gridlock' && src.gl) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without it Gridlock's
        // levels, stars and points read as nothing the moment a second device syncs (THE LAW rule
        // 1). A level cleared on two phones is ONE level: per level the best of each field
        // (fewest moves, most stars, the crown and the EARLIEST time it was earned), never a sum.
        // Hint times keep the earliest. Ladder 1 (`lv`) and ladder 2 (`lv2`) merge separately;
        // js/gridlock-points.js reads them together. Hints counts add.
        if (!dst.gl) dst.gl = { lv: {}, lv2: {}, hint: {}, hints: 0 };
        dst.gl.hints += src.gl.hints | 0;
        for (const key of ['lv', 'lv2']) {
          const lv = (src.gl[key] && typeof src.gl[key] === 'object') ? src.gl[key] : {};
          for (const k of Object.keys(lv)) {
            if (!/^L\d+$/.test(k)) continue;
            const best = glBest(dst.gl[key][k], lv[k]);
            if (best) dst.gl[key][k] = best;
          }
        }
        const hint = (src.gl.hint && typeof src.gl.hint === 'object') ? src.gl.hint : {};
        for (const k of Object.keys(hint)) {
          const v = Number(hint[k]);
          if (!/^L\d+$/.test(k) || !(v > 0)) continue;
          dst.gl.hint[k] = dst.gl.hint[k] > 0 ? Math.min(dst.gl.hint[k], v) : v;
        }
      } else if (g === 'wordweaver' && src.ww) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without it Word Weaver's
        // levels and stars read as nothing the moment a second device syncs (THE LAW rule 1). A level
        // finished on two phones is ONE level: per level the best of each field (most stars, fewest
        // hints, the EARLIEST time), never a sum (js/word-weaver-points.js wwMerge: the MOST hints any record used,
        // stars capped by them; 2026-10-29, restored 2026-11-01). Extra words add.
        if (!dst.ww) dst.ww = { lv: {}, x: 0 };
        dst.ww.x += Math.max(0, Math.floor(Number(src.ww.x) || 0));
        // Free hints used (2026-11-01) add, like the bonus words that earn them.
        const fu = Math.max(0, Math.floor(Number(src.ww.fu) || 0));
        if (fu) dst.ww.fu = (dst.ww.fu || 0) + fu;
        // Free hints lost over the cap of 3 (2026-11-02) add the same way.
        const fl = Math.max(0, Math.floor(Number(src.ww.fl) || 0));
        if (fl) dst.ww.fl = (dst.ww.fl || 0) + fl;
        // Bonus squares (2026-11-02) add the same way.
        const bsq = Math.max(0, Math.floor(Number(src.ww.b) || 0));
        if (bsq) dst.ww.b = (dst.ww.b || 0) + bsq;
        // Bonus stars spent on hints, and hints bought by kind (2026-11-02), add the same way.
        const sp = Math.max(0, Math.floor(Number(src.ww.sp) || 0));
        if (sp) dst.ww.sp = (dst.ww.sp || 0) + sp;
        if (src.ww.by && typeof src.ww.by === 'object' && !Array.isArray(src.ww.by)) {
          for (const k of ['l', 'q', 'w']) {
            const n = Math.max(0, Math.floor(Number(src.ww.by[k]) || 0));
            if (n) { if (!dst.ww.by) dst.ww.by = {}; dst.ww.by[k] = (dst.ww.by[k] || 0) + n; }
          }
        }
        const lv = (src.ww.lv && typeof src.ww.lv === 'object') ? src.ww.lv : {};
        for (const k of Object.keys(lv)) {
          if (!/^L\d+$/.test(k)) continue;
          const best = wwMerge(dst.ww.lv[k], lv[k]);
          if (best) dst.ww.lv[k] = best;
        }
        // The Spanish ladder (2026-10-29), merged the same way into its own map.
        const es = (src.ww.es && typeof src.ww.es === 'object' && !Array.isArray(src.ww.es)) ? src.ww.es : {};
        for (const k of Object.keys(es)) {
          if (!/^L\d+$/.test(k)) continue;
          const best = wwMerge((dst.ww.es || {})[k], es[k]);
          if (best) (dst.ww.es || (dst.ww.es = {}))[k] = best;
        }
        // Hints recorded at tap time (2026-10-29): per level the most hints and the earliest first hint.
        for (const key of ['hint', 'esHint']) {
          const hm = (src.ww[key] && typeof src.ww[key] === 'object' && !Array.isArray(src.ww[key])) ? src.ww[key] : {};
          for (const k of Object.keys(hm)) {
            if (!/^L\d+$/.test(k)) continue;
            const best = wwHintBest((dst.ww[key] || {})[k], hm[k]);
            if (best) (dst.ww[key] || (dst.ww[key] = {}))[k] = best;
          }
        }
        // The DAILY puzzle (2026-11-02), keyed '<en|es>-<day>': per day the most hints, stars capped by them, the
        // earliest time, the fastest solve (wwDailyMerge); its tap-time hints like the ladder's.
        const dl = (src.ww.dl && typeof src.ww.dl === 'object' && !Array.isArray(src.ww.dl)) ? src.ww.dl : {};
        for (const k of Object.keys(dl)) {
          if (!WW_DAY_RE.test(k)) continue;
          const best = wwDailyMerge((dst.ww.dl || {})[k], dl[k]);
          if (best) (dst.ww.dl || (dst.ww.dl = {}))[k] = best;
        }
        const dh = (src.ww.dh && typeof src.ww.dh === 'object' && !Array.isArray(src.ww.dh)) ? src.ww.dh : {};
        for (const k of Object.keys(dh)) {
          if (!WW_DAY_RE.test(k)) continue;
          const best = wwHintBest((dst.ww.dh || {})[k], dh[k]);
          if (best) (dst.ww.dh || (dst.ww.dh = {}))[k] = best;
        }
      } else if (g === 'contexto' && src.ct) {
        // The edit that gets forgotten (docs/BUILDING-A-GAME.md item 7): without it every Contexto
        // counter reads ZERO once a second device syncs (THE LAW rule 1). Counters add; `fewest`
        // is LOWER-is-better with the writer's zero sentinel (js/game-stats.js recordContexto).
        if (!dst.ct) dst.ct = { solved: 0, guesses: 0, hints: 0, noHint: 0, fewest: 0 };
        dst.ct.solved += src.ct.solved | 0;
        dst.ct.guesses += src.ct.guesses | 0;
        dst.ct.hints += src.ct.hints | 0;
        dst.ct.noHint += src.ct.noHint | 0;
        dst.ct.silver = (dst.ct.silver | 0) + (src.ct.silver | 0);   // medals, 2026-09-29
        dst.ct.bronze = (dst.ct.bronze | 0) + (src.ct.bronze | 0);
        const f = src.ct.fewest | 0;
        if (f > 0) dst.ct.fewest = (dst.ct.fewest | 0) > 0 ? Math.min(dst.ct.fewest, f) : f;
        const fn = src.ct.fewestNH | 0;   // no-hint solves only (2026-11-02), same rule
        if (fn > 0) dst.ct.fewestNH = (dst.ct.fewestNH | 0) > 0 ? Math.min(dst.ct.fewestNH, fn) : fn;
        // The daily board's own counters (2026-10-30, js/game-stats.js recordContexto): add.
        if (src.ct.d && typeof src.ct.d === 'object') {
          if (!dst.ct.d || typeof dst.ct.d !== 'object') dst.ct.d = {};
          for (const k of ['played', 'solved', 'guesses', 'hints', 'noHint', 'silver', 'bronze']) dst.ct.d[k] = (dst.ct.d[k] | 0) + (src.ct.d[k] | 0);
        }
      } else if (g === 'ballrun' && src.br) {
        // Fourth-playthrough item 2: Ball Run's shared metric is obstacle count (bestObstacles /
        // bestObstaclesByDiff), not meters. Old meter-shaped records (pre-migration, no
        // bestObstacles field) simply contribute 0 here, same as a record with no runs yet - their
        // meter data is preserved locally under brLegacyMeters (game-stats.js) but never aggregated
        // as if it were a comparable count.
        if (!dst.br) dst.br = { runs: 0, bestObstacles: 0, bestObstaclesByDiff: {} };
        dst.br.runs += src.br.runs | 0;
        dst.br.bestObstacles = Math.max(dst.br.bestObstacles | 0, src.br.bestObstacles | 0);
        const sbd = src.br.bestObstaclesByDiff || {};
        for (const k of Object.keys(sbd)) dst.br.bestObstaclesByDiff[k] = Math.max(dst.br.bestObstaclesByDiff[k] | 0, sbd[k] | 0);
        // Orbital (BALLRUNMAP2ORBITALSPEC.md, Phase 1): a second, independent best-score bucket
        // for the second map, same combine shape as `br` above. Root CLAUDE.md's "Adding a game"
        // item 7 is explicit that a sub-counter missing its own branch here is silently dropped
        // the moment a second device syncs, even though `br`/`total` stay correct - so this is
        // added alongside `br`'s branch from Orbital's first day, not bolted on after a report.
        if (src.brOrbital) {
          if (!dst.brOrbital) dst.brOrbital = { runs: 0, bestObstacles: 0, bestObstaclesByDiff: {} };
          dst.brOrbital.runs += src.brOrbital.runs | 0;
          dst.brOrbital.bestObstacles = Math.max(dst.brOrbital.bestObstacles | 0, src.brOrbital.bestObstacles | 0);
          const sbdO = src.brOrbital.bestObstaclesByDiff || {};
          for (const k of Object.keys(sbdO)) dst.brOrbital.bestObstaclesByDiff[k] = Math.max(dst.brOrbital.bestObstaclesByDiff[k] | 0, sbdO[k] | 0);
        }
      } else if (g === 'tictactoe' && src.tt) {
        // Ties are a first-class, explicitly-stored category here (see game-stats.js), so the
        // combined cross-device view must carry them forward too - dropping `tt` here would zero
        // out the per-variant W/L/T breakdown on the Stats screen the moment two devices sync,
        // even though `total` above is still correct (a THE-LAW-rule-1-shaped bug: data present
        // but not shown).
        if (!dst.tt) dst.tt = { classic: { played: 0, won: 0, lost: 0, tied: 0 }, ultimate: { played: 0, won: 0, lost: 0, tied: 0 } };
        for (const v of ['classic', 'ultimate']) {
          const sv = src.tt[v] || {};
          const dv = dst.tt[v];
          dv.played += sv.played | 0; dv.won += sv.won | 0; dv.lost += sv.lost | 0; dv.tied += sv.tied | 0;
        }
      } else if (g === 'dotsboxes' && src.db) {
        // Same hazard again (found while adding Boggle's `bg` below, 2026-07-22): Dots and
        // Boxes' Stats screen reads `db` for ties, cumulative boxes claimed and the best
        // single-turn chain, so without this branch all three blanked out as soon as a second
        // device synced -- stored on every device, invisible on the combined screen.
        // Counters add; bestChain is a best, so it takes the max (never the sum).
        if (!dst.db) dst.db = { played: 0, won: 0, lost: 0, tied: 0, boxes: 0, bestChain: 0 };
        dst.db.played += src.db.played | 0; dst.db.won += src.db.won | 0;
        dst.db.lost += src.db.lost | 0; dst.db.tied += src.db.tied | 0;
        dst.db.boxes += src.db.boxes | 0;
        dst.db.bestChain = Math.max(dst.db.bestChain | 0, src.db.bestChain | 0);
      } else if (g === 'snake' && src.sn) {
        // Same THE-LAW-rule-1 hazard as every sub-counter above (missed twice before this list
        // existed): without this branch Snake's runs and length bests blank out the moment a
        // second device syncs. Counters add; the length bests take the max, never a sum.
        if (!dst.sn) dst.sn = { runs: 0, bestLen: 0, bestLenByDiff: {}, bestLenByWalls: { on: 0, off: 0 }, bestLenByDiffWalls: { on: {}, off: {} }, runsByWalls: { on: 0, off: 0 } };
        dst.sn.runs += src.sn.runs | 0;
        dst.sn.bestLen = Math.max(dst.sn.bestLen | 0, src.sn.bestLen | 0);
        const sbd = src.sn.bestLenByDiff || {};
        for (const k of Object.keys(sbd)) dst.sn.bestLenByDiff[k] = Math.max(dst.sn.bestLenByDiff[k] | 0, sbd[k] | 0);
        // Walls-mode split (2026-07-28). `src.sn.bestLenByWalls`/etc. are absent on a remote
        // record from a device that hasn't reloaded (and so run the local seed) since this
        // shipped -- which, the moment this ships, is EVERY device until it next opens the hub.
        // Without a fallback here, every player reads 0/0 on the leaderboard split until their
        // own device happens to resync, silently contradicting the local seed's policy (all
        // pre-split history is Walls off) for however long that takes. So a source record with no
        // split fields at all contributes its legacy bestLen/bestLenByDiff/runs to the OFF bucket
        // right here, same policy, applied at aggregation time instead of waiting for a reload.
        if (!dst.sn.bestLenByWalls) dst.sn.bestLenByWalls = { on: 0, off: 0 };
        if (!dst.sn.bestLenByDiffWalls) dst.sn.bestLenByDiffWalls = { on: {}, off: {} };
        if (!dst.sn.runsByWalls) dst.sn.runsByWalls = { on: 0, off: 0 };
        const hasSplit = !!src.sn.bestLenByWalls;
        const sbw = hasSplit ? src.sn.bestLenByWalls : { on: 0, off: src.sn.bestLen | 0 };
        const sbdw = hasSplit ? (src.sn.bestLenByDiffWalls || {}) : { on: {}, off: sbd };
        const srw = hasSplit ? (src.sn.runsByWalls || {}) : { on: 0, off: src.sn.runs | 0 };
        for (const w of ['on', 'off']) {
          dst.sn.bestLenByWalls[w] = Math.max(dst.sn.bestLenByWalls[w] | 0, sbw[w] | 0);
          dst.sn.runsByWalls[w] += srw[w] | 0;
          if (!dst.sn.bestLenByDiffWalls[w]) dst.sn.bestLenByDiffWalls[w] = {};
          const swd = sbdw[w] || {};
          for (const k of Object.keys(swd)) dst.sn.bestLenByDiffWalls[w][k] = Math.max(dst.sn.bestLenByDiffWalls[w][k] | 0, swd[k] | 0);
        }
      } else if (g === 'boggle' && src.bg) {
        // Same THE-LAW-rule-1 hazard as tictactoe's tt above: `total` aggregates fine on its
        // own, but Boggle's Stats screen reads `bg` for ties, best score, words found and the
        // longest word, so dropping it here would blank all four the moment a second device
        // syncs -- data present in every device's own store, invisible on the combined screen.
        // Counters add; bests take the max across devices, and the longest word carries its
        // TEXT from whichever device actually holds the longest one (a max on `len` alone
        // would keep a length with the wrong word next to it).
        if (!dst.bg) dst.bg = { played: 0, won: 0, lost: 0, tied: 0, words: 0, bestScore: 0, longestWord: { word: '', len: 0 } };
        dst.bg.played += src.bg.played | 0; dst.bg.won += src.bg.won | 0;
        dst.bg.lost += src.bg.lost | 0; dst.bg.tied += src.bg.tied | 0;
        dst.bg.words += src.bg.words | 0;
        dst.bg.bestScore = Math.max(dst.bg.bestScore | 0, src.bg.bestScore | 0);
        const slw = src.bg.longestWord || {};
        if ((slw.len | 0) > (dst.bg.longestWord.len | 0)) {
          dst.bg.longestWord = { word: typeof slw.word === 'string' ? slw.word : '', len: slw.len | 0 };
        }
      } else if (g === 'yahtzee' && src.yz) {
        // Same THE-LAW-rule-1 hazard as boggle's bg above: `total` aggregates fine on its own,
        // but Yahtzee's Stats screen reads `yz` for ties, Yahtzee count and best score, so
        // dropping it here would blank all three the moment a second device syncs. Counters
        // add; the best score takes the max across devices.
        if (!dst.yz) dst.yz = { played: 0, won: 0, lost: 0, tied: 0, yahtzees: 0, bestScore: 0 };
        dst.yz.played += src.yz.played | 0; dst.yz.won += src.yz.won | 0;
        dst.yz.lost += src.yz.lost | 0; dst.yz.tied += src.yz.tied | 0;
        dst.yz.yahtzees += src.yz.yahtzees | 0;
        dst.yz.bestScore = Math.max(dst.yz.bestScore | 0, src.yz.bestScore | 0);
      } else if (g === 'dominoes' && src.dm) {
        // Same THE-LAW-rule-1 hazard as every sub-counter above: `total` aggregates fine on its
        // own, but Dominoes' Stats screen reads `dm` for rounds played, cumulative points and
        // the best single round, so dropping it here would blank all three the moment a second
        // device syncs. Counters add; the best round takes the max, never a sum.
        if (!dst.dm) dst.dm = { played: 0, won: 0, lost: 0, tied: 0, rounds: 0, bestRound: 0, points: 0 };
        dst.dm.played += src.dm.played | 0; dst.dm.won += src.dm.won | 0; dst.dm.lost += src.dm.lost | 0;
        dst.dm.tied += src.dm.tied | 0;
        dst.dm.rounds += src.dm.rounds | 0;
        dst.dm.points += src.dm.points | 0;
        dst.dm.bestRound = Math.max(dst.dm.bestRound | 0, src.dm.bestRound | 0);
      } else if (g === 'hillclimb' && src.hc) {
        // Root CLAUDE.md "Adding a game" item 7's third edit, present from Hill Climb's first day
        // rather than after a bug report: without this branch the game's own Stats screen reads
        // zeroes the moment a person's second device syncs, even though total/byDiff stay right
        // and every device's local store is intact. Counters (runs, lifetime coins, flips) ADD;
        // every distance best and the best coin haul take Math.max, never a sum.
        if (!dst.hc) dst.hc = { runs: 0, bestDistance: 0, bestDistanceByStage: {}, coins: 0, bestCoins: 0, flips: 0 };
        dst.hc.runs += src.hc.runs | 0;
        dst.hc.coins += src.hc.coins | 0;
        dst.hc.flips += src.hc.flips | 0;
        dst.hc.bestDistance = Math.max(dst.hc.bestDistance | 0, src.hc.bestDistance | 0);
        dst.hc.bestCoins = Math.max(dst.hc.bestCoins | 0, src.hc.bestCoins | 0);
        const sbs = src.hc.bestDistanceByStage || {};
        for (const k of Object.keys(sbs)) dst.hc.bestDistanceByStage[k] = Math.max(dst.hc.bestDistanceByStage[k] | 0, sbs[k] | 0);
      } else if (g === 'brickblitz' && src.bz) {
        // Root CLAUDE.md "Adding a game" item 7's third edit, present from day one. Lifetime
        // counters ADD; every best (overall, per difficulty, combo) takes Math.max, never a sum.
        if (!dst.bz) dst.bz = { games: 0, bestScore: 0, bestScoreByDiff: {}, points: 0, bricks: 0, stages: 0, circuits: 0, bestCombo: 0 };
        dst.bz.games += src.bz.games | 0;
        dst.bz.points += src.bz.points | 0;
        dst.bz.bricks += src.bz.bricks | 0;
        dst.bz.stages += src.bz.stages | 0;
        dst.bz.circuits += src.bz.circuits | 0;
        dst.bz.bestScore = Math.max(dst.bz.bestScore | 0, src.bz.bestScore | 0);
        dst.bz.bestCombo = Math.max(dst.bz.bestCombo | 0, src.bz.bestCombo | 0);
        const sbd = src.bz.bestScoreByDiff || {};
        for (const k of Object.keys(sbd)) dst.bz.bestScoreByDiff[k] = Math.max(dst.bz.bestScoreByDiff[k] | 0, sbd[k] | 0);
      } else if (g === 'wordladder' && src.wl) {
        // Word Ladder (2026-11-13). Per level / per day, one entry per person: stars Math.max, moves and hints
        // Math.min, the earliest time (wlBest). Maps of their own (lv English, es Spanish, dl daily), never mixed.
        if (!dst.wl) dst.wl = { lv: {} };
        for (const mk of ['lv', 'es', 'dl']) {
          const sm = src.wl[mk];
          if (!sm || typeof sm !== 'object' || Array.isArray(sm)) continue;
          const dm = dst.wl[mk] || (dst.wl[mk] = {});
          for (const k of Object.keys(sm)) dm[k] = wlBest(dm[k], sm[k]);
        }
        // The hint cap across phones (2026-11-20, js/game-stats.js wlCapped): every device's hint counters (most hints,
        // earliest time) PLUS each finished entry's own hints at its finish time, so a hint taken on one phone (finished
        // there or not) caps a clean finish on another that came after it. Read time; nothing stored changes.
        for (const [lm, hk] of [['lv', 'hu'], ['es', 'hues']]) {
          const sh = src.wl[hk], sm = src.wl[lm];
          const add = (k, e) => { const dh = dst.wl[hk] || (dst.wl[hk] = {}); const m = wlHintBest(dh[k], e); if (m) dh[k] = m; };
          if (sh && typeof sh === 'object' && !Array.isArray(sh)) for (const k of Object.keys(sh)) add(k, sh[k]);
          if (sm && typeof sm === 'object' && !Array.isArray(sm)) {
            for (const k of Object.keys(sm)) {
              const e = sm[k];
              const h = e && typeof e === 'object' ? Math.floor(Number(e.h) || 0) : 0;
              const t = h >= 1 ? Math.floor(Number(e.w) || Number(e.t) || 0) : 0;
              if (t) add(k, { c: h, t });
            }
          }
        }
      } else if (g === 'tower' && src.tw) {
        // Tower (2026-11-01). Counters ADD; every best (overall, per difficulty, streak) takes Math.max.
        if (!dst.tw) dst.tw = { games: 0, best: 0, bestByDiff: {}, blocks: 0, perfects: 0, bestStreak: 0 };
        dst.tw.games += src.tw.games | 0;
        dst.tw.blocks += src.tw.blocks | 0;
        dst.tw.perfects += src.tw.perfects | 0;
        dst.tw.best = Math.max(dst.tw.best | 0, src.tw.best | 0);
        dst.tw.bestStreak = Math.max(dst.tw.bestStreak | 0, src.tw.bestStreak | 0);
        const tbd = src.tw.bestByDiff || {};
        for (const k of Object.keys(tbd)) dst.tw.bestByDiff[k] = Math.max(dst.tw.bestByDiff[k] | 0, tbd[k] | 0);
        // The lowest run per difficulty (2026-11-14): the LEAST across the person's devices; a missing key is no low.
        const tlo = src.tw.lowByDiff && typeof src.tw.lowByDiff === 'object' ? src.tw.lowByDiff : {};
        for (const k of Object.keys(tlo)) {
          const v = +tlo[k];
          if (!Number.isFinite(v) || v < 0) continue;
          if (!dst.tw.lowByDiff) dst.tw.lowByDiff = {};
          const cur = dst.tw.lowByDiff[k];
          dst.tw.lowByDiff[k] = Number.isFinite(cur) ? Math.min(cur, Math.floor(v)) : Math.floor(v);
        }
        // Best tower shapes (2026-11-12): per difficulty, the TALLEST across the person's devices (a copy).
        const tsh = src.tw.shapes || {};
        for (const k of Object.keys(tsh)) {
          const sv = tsh[k];
          if (!sv || typeof sv !== 'object' || typeof sv.s !== 'string') continue;
          if (!dst.tw.shapes) dst.tw.shapes = {};
          const dv = dst.tw.shapes[k];
          if (!dv || (sv.n | 0) > (dv.n | 0)) dst.tw.shapes[k] = { n: sv.n | 0, s: sv.s, l: String(sv.l || ''), t: Number(sv.t) || 0 };
        }
      } else if (g === 'airhockey' && src.ah) {
        // Air Hockey records (js/game-stats.js, recordAirHockey). Counters ADD; bestShot and
        // bestStreak take Math.max, never a sum. `streak` is one device's live state and is not
        // combined (two devices' current streaks do not add up to anything true).
        if (!dst.ah) dst.ah = { games: 0, goalsFor: 0, goalsAgainst: 0, shutouts: 0, bestShot: 0, bestStreak: 0 };
        for (const k of ['games', 'goalsFor', 'goalsAgainst', 'shutouts']) dst.ah[k] += src.ah[k] | 0;
        dst.ah.bestShot = Math.max(dst.ah.bestShot | 0, src.ah.bestShot | 0);
        dst.ah.bestStreak = Math.max(dst.ah.bestStreak | 0, src.ah.bestStreak | 0);
      } else if (g === 'cuppong' && (src.cp || src.cr)) {
        // Cup Pong's SOLO racks (js/game-stats.js, recordCupPongSolo). Counters add; soloBest is
        // a FEWEST (lower wins) with 0 meaning "never cleared", so it takes the min of the
        // non-zero values only - Battleship's fewestShotsWin guard above, for the same reason.
        if (src.cp) {
          if (!dst.cp) dst.cp = { soloRacks: 0, soloThrows: 0, soloBest: 0 };
          dst.cp.soloRacks += src.cp.soloRacks | 0;
          dst.cp.soloThrows += src.cp.soloThrows | 0;
          const sb = src.cp.soloBest | 0;
          if (sb > 0) dst.cp.soloBest = dst.cp.soloBest ? Math.min(dst.cp.soloBest, sb) : sb;
        }
        // Reracks spent in wins vs the computer, per difficulty (recordCupPong, 2026-10-28): the
        // board's tie-breaker. Both counters add.
        if (src.cr && typeof src.cr === 'object') {
          if (!dst.cr) dst.cr = {};
          for (const [d, c] of Object.entries(src.cr)) {
            if (!c || typeof c !== 'object') continue;
            const t = dst.cr[d] || (dst.cr[d] = { w: 0, r: 0 });
            t.w += c.w | 0; t.r += c.r | 0;
          }
        }
      } else if (g === 'holdem' && (src.hb || src.hs)) {
        // Texas Hold'em's bankroll LEDGER (js/game-stats.js, recordHoldemBank). Every money field
        // is an additive counter, so a person's balance across devices is the SUM of the ledgers;
        // `best` (biggest single prize) takes Math.max, never a sum.
        if (src.hb) {
          if (!dst.hb) dst.hb = { buyins: 0, winnings: 0, grants: 0, best: 0, cashes: 0, entries: 0, alley: 0 };
          // Plain numbers, not `| 0`: a bankroll can pass 2^31 at the top tables.
          for (const k of ['buyins', 'winnings', 'grants', 'cashes', 'entries', 'alley']) dst.hb[k] += Number.isFinite(+src.hb[k]) ? Math.floor(+src.hb[k]) : 0;
          dst.hb.best = Math.max(dst.hb.best | 0, src.hb.best | 0);
        }
        // Per-hand stats (recordHoldemHand, 2026-09-28): hands/won ADD, bigPot takes Math.max, and
        // the best hand travels as one unit {best, bestCat, bestCards} so the cards always match
        // the score they are shown beside.
        if (src.hs) {
          if (!dst.hs) dst.hs = { hands: 0, won: 0, bigPot: 0, best: 0, bestCat: -1, bestCards: [] };
          dst.hs.hands += src.hs.hands | 0;
          dst.hs.won += src.hs.won | 0;
          dst.hs.bigPot = Math.max(dst.hs.bigPot | 0, src.hs.bigPot | 0);
          if ((src.hs.best | 0) > (dst.hs.best | 0)) {
            dst.hs.best = src.hs.best | 0;
            dst.hs.bestCat = Number.isFinite(src.hs.bestCat) ? src.hs.bestCat : -1;
            dst.hs.bestCards = Array.isArray(src.hs.bestCards) ? src.hs.bestCards.slice(0, 5) : [];
          }
        }
      } else if (g === 'battleship' && src.bs) {
        // Root CLAUDE.md "Adding a game" item 7's third edit. Counters (played/won/lost/shots/
        // hits/sunk) ADD; bestAccuracy takes Math.max. fewestShotsWin is this repo's first
        // DOWNWARD-improving best (js/game-stats.js's ensureBs comment): 0 is an unset sentinel,
        // never a real "won in 0 shots" - a naive Math.min(dst, src) here would latch every
        // player at 0 the instant a device with no wins syncs (js/game-stats.js's own header
        // names this as the exact silent, permanent, LAW-rule-1 wrong number to avoid). The fix
        // is to only consider a source value that is itself non-zero, then take the min of
        // whatever non-zero values exist.
        if (!dst.bs) dst.bs = { played: 0, won: 0, lost: 0, shots: 0, hits: 0, sunk: 0, bestAccuracy: 0, fewestShotsWin: 0 };
        dst.bs.played += src.bs.played | 0; dst.bs.won += src.bs.won | 0; dst.bs.lost += src.bs.lost | 0;
        dst.bs.shots += src.bs.shots | 0; dst.bs.hits += src.bs.hits | 0; dst.bs.sunk += src.bs.sunk | 0;
        dst.bs.bestAccuracy = Math.max(dst.bs.bestAccuracy | 0, src.bs.bestAccuracy | 0);
        const srcFsw = src.bs.fewestShotsWin | 0;
        if (srcFsw > 0) dst.bs.fewestShotsWin = dst.bs.fewestShotsWin ? Math.min(dst.bs.fewestShotsWin, srcFsw) : srcFsw;
      } else if (g === 'golf' && src.gf) {
        // Root CLAUDE.md "Adding a game" item 7's third edit. Counters (rounds/holes/strokes/
        // birdies/eagles/aces) ADD; `points` is a SIGNED Modified Stableford total (can go
        // negative), not a count, and still just adds like any other running total.
        // longestDriveYd takes Math.max. bestRoundByCourse is keyed per course, Math.min per key
        // (fewer strokes is better) - this repo's first per-key Math.min map. Unlike Battleship's
        // fewestShotsWin, no zero-sentinel guard is needed: a course simply ABSENT from
        // bestRoundByCourse means "never played there" (the lowest possible 9-hole score is 9,
        // never 0), so a plain per-key existence check is enough.
        if (!dst.gf) dst.gf = { rounds: 0, holes: 0, strokes: 0, points: 0, birdies: 0, eagles: 0, aces: 0, longestDriveYd: 0, bestRoundByCourse: {}, bestHole: {} };
        dst.gf.rounds += src.gf.rounds | 0; dst.gf.holes += src.gf.holes | 0; dst.gf.strokes += src.gf.strokes | 0;
        dst.gf.points += src.gf.points | 0;
        dst.gf.birdies += src.gf.birdies | 0; dst.gf.eagles += src.gf.eagles | 0; dst.gf.aces += src.gf.aces | 0;
        dst.gf.longestDriveYd = Math.max(dst.gf.longestDriveYd | 0, src.gf.longestDriveYd | 0);
        const srcBest = src.gf.bestRoundByCourse || {};
        if (!dst.gf.bestRoundByCourse) dst.gf.bestRoundByCourse = {};
        for (const k of Object.keys(srcBest)) {
          const v = srcBest[k] | 0;
          const cur = dst.gf.bestRoundByCourse[k];
          dst.gf.bestRoundByCourse[k] = Number.isFinite(cur) ? Math.min(cur, v) : v;
        }
        // PER-HOLE BESTS merge exactly like bestRoundByCourse: per key, Math.min, and 0 is not a
        // sentinel - the lowest possible score on a hole is 1, so a missing key is the only way to
        // say "never played it". Without this branch every hole record a person set on their other
        // phone would read as zero the moment the two devices synced, with both local stores
        // perfectly intact (THE LAW rule 1, and the reason players-agg.test.mjs guards it).
        const srcHole = src.gf.bestHole || {};
        if (!dst.gf.bestHole) dst.gf.bestHole = {};
        for (const [k, v] of Object.entries(srcHole)) {
          if (!Number.isFinite(v) || v <= 0) continue;
          const cur = dst.gf.bestHole[k];
          dst.gf.bestHole[k] = Number.isFinite(cur) ? Math.min(cur, v) : v;
        }
        // The day each hole in one was first made (2026-12-22): the earliest of the phones'.
        for (const [k, v] of Object.entries(src.gf.aceAt || {})) {
          if (!(v > 0)) continue;
          if (!dst.gf.aceAt) dst.gf.aceAt = {};
          dst.gf.aceAt[k] = dst.gf.aceAt[k] ? Math.min(dst.gf.aceAt[k], v) : v;
        }
        // practice (Part 8): kept and carried, same as Skeeball's sk.practice.boards - reachable
        // by nothing above (rule 1: never dropped; rule 2: never counted).
        if (src.gf.practice) {
          if (!dst.gf.practice) dst.gf.practice = {};
          for (const cid of Object.keys(src.gf.practice)) {
            const sp = src.gf.practice[cid] || {};
            const dp = dst.gf.practice[cid] || (dst.gf.practice[cid] = {
              rounds: 0, holes: 0, strokes: 0, points: 0, birdies: 0, eagles: 0, aces: 0, longestDriveYd: 0,
            });
            dp.rounds += sp.rounds | 0; dp.holes += sp.holes | 0; dp.strokes += sp.strokes | 0;
            dp.points += sp.points | 0;
            dp.birdies += sp.birdies | 0; dp.eagles += sp.eagles | 0; dp.aces += sp.aces | 0;
            dp.longestDriveYd = Math.max(dp.longestDriveYd | 0, sp.longestDriveYd | 0);
          }
        }
      } else if (g === 'baseball' && src.bb) {
        // BB-0-phase-0-handoff.md step 2, extended by its "final bb key list" amendment
        // (2026-09-12, 28 keys to 42). Integer counters ADD, `bronzes`/`silvers`/`golds`
        // included - they are earned-trophy TALLIES, not a max, so summing them across devices
        // is exactly as correct as summing hits or homers. `bestLeague`, each per-league trophy,
        // and each best* field (now including `bestWinStreak`) take Math.max (THE LAW rule 2);
        // `hand` merges by the SMALLER `at` (the earliest choice a player made stands, so a later
        // device syncing its own never-set-until-now hand cannot overwrite a hand chosen on day
        // one); `history` unions by careerId with the LATER `endedAt` winning, same rule
        // recordBaseballCareerFinished itself uses locally.
        if (!dst.bb) {
          dst.bb = {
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
        }
        for (const k of ['careersStarted', 'careersFinished', 'seasons', 'forfeits', 'wsTitles', 'perfectSeasons',
          'hits', 'doubles', 'triples', 'homers', 'atBats', 'runsScored', 'walksDrawn',
          'runsAllowed', 'hitsAllowed', 'walksIssued', 'inningsPitchedOuts',
          'strikeoutsBatting', 'strikeoutsPitched',
          'sacFlies', 'sacBunts', 'rbi', 'stolenBases', 'caughtStealing', 'pickoffs', 'homersAllowed',
          'bronzes', 'silvers', 'golds',
          'shutouts', 'walkoffWins', 'extraInningGames',
          'noHitters', 'perfectGames', 'grandSlams']) {
          dst.bb[k] += src.bb[k] | 0;
        }
        dst.bb.bestRunsGame = Math.max(dst.bb.bestRunsGame | 0, src.bb.bestRunsGame | 0);
        dst.bb.bestStrikeoutsPitchedGame = Math.max(dst.bb.bestStrikeoutsPitchedGame | 0, src.bb.bestStrikeoutsPitchedGame | 0);
        dst.bb.bestWinStreak = Math.max(dst.bb.bestWinStreak | 0, src.bb.bestWinStreak | 0);
        dst.bb.bestLeague = Math.max(dst.bb.bestLeague | 0, src.bb.bestLeague | 0);
        const srcTrophy = src.bb.bestTrophyByLeague || {};
        if (!dst.bb.bestTrophyByLeague) dst.bb.bestTrophyByLeague = {};
        for (const k of Object.keys(srcTrophy)) dst.bb.bestTrophyByLeague[k] = Math.max(dst.bb.bestTrophyByLeague[k] | 0, srcTrophy[k] | 0);
        if (src.bb.hand && typeof src.bb.hand === 'object') {
          if (!dst.bb.hand || (src.bb.hand.at | 0) < (dst.bb.hand.at | 0)) dst.bb.hand = src.bb.hand;
        }
        const srcHistory = src.bb.history || {};
        if (!dst.bb.history) dst.bb.history = {};
        for (const [cid, row] of Object.entries(srcHistory)) {
          const cur = dst.bb.history[cid];
          if (!cur || (row.endedAt | 0) > (cur.endedAt | 0)) dst.bb.history[cid] = row;
        }
      } else if (g === 'skeeball' && src.sk) {
        // Root CLAUDE.md "Adding a game" item 7's third edit, present from this game's first day.
        // Counters (played/won/lost/tied, balls thrown, lifetime points, 100s and 50s) ADD; the two
        // bests take Math.max, NEVER a sum - a summed bestGame would invent a score nobody ever
        // threw, which is rule 4 as well as rule 2.
        if (!dst.sk) {
          dst.sk = { played: 0, won: 0, lost: 0, tied: 0, balls: 0, points: 0, bestGame: 0, bestThrow: 0, hundreds: 0, fifties: 0, tens: 0, twenties: 0, thirties: 0, forties: 0, colorSweeps: 0, runaways: 0 };
        }
        // tens..forties added 2026-08-20 (the "every point value" unlock goal); colorSweeps
        // added 2026-08-22 (POPONGO's all-four-colors objective). Counters, so they ADD like
        // the rest; `| 0` covers a device that has not played since they existed.
        for (const k of ['played', 'won', 'lost', 'tied', 'balls', 'points', 'hundreds', 'fifties',
          'tens', 'twenties', 'thirties', 'forties', 'colorSweeps', 'runaways']) {
          dst.sk[k] = (dst.sk[k] | 0) + (src.sk[k] | 0);
        }
        dst.sk.bestGame = Math.max(dst.sk.bestGame | 0, src.sk.bestGame | 0);
        dst.sk.bestThrow = Math.max(dst.sk.bestThrow | 0, src.sk.bestThrow | 0);
        // Per-machine records and unlocks (2026-08-11). js/arcade-scores.js owns both merges so
        // every arcade game can never disagree about them: bests take max, each DAY takes the
        // max of that day, and unlocks are a UNION - a second device must never take away a board
        // its owner earned on the first.
        if (!dst.sk.boards) dst.sk.boards = {};
        if (!dst.sk.unlocked) dst.sk.unlocked = {};
        mergeBoards(dst.sk.boards, src.sk.boards);
        mergeUnlocked(dst.sk.unlocked, src.sk.unlocked);
        // Practice racks (2026-08-24: thrown on a machine set to TESTING) merge with the same
        // function and stay in their own branch, so they are carried across devices like every
        // other stored thing (rule 1) while remaining unreachable by any counter above.
        if (src.sk.practice && src.sk.practice.boards) {
          if (!dst.sk.practice) dst.sk.practice = { boards: {} };
          mergeBoards(dst.sk.practice.boards, src.sk.practice.boards);
        }
      }
    }
  }
  const list = [];
  for (const grp of groups.values()) {
    if (grp._mp) { dedupeChallenges(grp, corrections && corrections.mpOutcomes); delete grp._mp; }
    if (grp._nb) { dedupeNutsBolts(grp); delete grp._nb; }
    if (grp._wo) {
      const wo = grp.games.wayout.wo;
      if (wo) for (const tier of Object.keys(grp._wo)) { const c = woCapCl(grp._wo[tier], tier); if (c) wo.cl[tier] = c; }
      delete grp._wo;
    }
    // FULL LEVEL (js/stats-corrections.js, 2026-11-08): shortened matches SHOWN at the level picked, per PERSON, after
    // every merge (the result carries `fl`, which js/lb-points.js reads so the points stay the sheet's).
    // Matt's HAND RESULTS (js/stats-corrections.js, 2026-11-08): added before the full-level move, filed as the recorder would.
    if (!noHand) for (const g of Object.keys(HAND_RESULTS)) { if (grp.games[g]) grp.games[g] = handResultsGame(grp.games[g], g, grp.playerId); }
    // Matt's ADJUST BY GAME TYPE (2026-11-09, adjustModesGame): filed as the recorder would, before the full-level move.
    // VOIDED PLAYS (js/play-voids.js, 2026-11-24): one play taken out, its counters through the same adjust path.
    const pvs = grp.playerId && !noHand && corrections && corrections.playVoids ? corrections.playVoids[String(grp.playerId).toUpperCase()] : null;
    const adj = grp.playerId && !noHand ? mergePlayVoidAdj(withHandAdjust(corrections && corrections.adjust ? corrections.adjust[grp.playerId] : null, grp.playerId), pvs) : null;
    if (adj && typeof adj === 'object') for (const g of Object.keys(adj)) { if (grp.games[g]) grp.games[g] = adjustModesGame(grp.games[g], g, adj[g]); }
    for (const g of Object.keys(FULL_LEVEL)) { if (grp.games[g]) grp.games[g] = fullLevelGame(grp.games[g], g, grp.playerId); }
    // Matt's console ADJUSTMENTS (js/stats-corrections.js adjustGame, 2026-11-07): per PERSON, after every merge.
    if (adj && typeof adj === 'object') for (const g of Object.keys(adj)) { if (grp.games[g]) grp.games[g] = adjustGame(grp.games[g], adj[g]); }
    if (pvs && typeof pvs === 'object') for (const g of Object.keys(pvs)) { if (grp.games[g]) grp.games[g] = applyPlayCaps(grp.games[g], pvs[g]); }
    let cp = 0, cw = 0, cl = 0;
    for (const g of COMPETITIVE) { const t = grp.games[g].total; cp += t.played; cw += t.won; cl += t.lost; }
    const nb = grp.games.nutsbolts.nb;
    const solved = (nb && nb.solved) || (grp.games.nutsbolts.total.played | 0);   // fallback for pre-nb records
    grp.comp = { played: cp, won: cw, lost: cl };
    grp.solo = { solved, bestLevel: (nb && nb.bestLevel) | 0, moves: (nb && nb.moves) | 0 };
    grp.totalPlays = cp + solved;
    list.push(grp);
  }
  return list;
}

/** The single aggregated group for a VIEWER, using their fresh LOCAL stats for their own device and
 *  remote records for their other devices (two-way sync as read-time aggregation; no copy, no
 *  double-count). Pure: caller passes profile, own deviceId, and loadStats() output. Null if no data. */
export function aggregateForViewer(all, profileLike, myDeviceId, localStats, corrections) {
  const merged = Object.assign({}, all || {});
  const baseProf = (merged[myDeviceId] && merged[myDeviceId].profile) || {};
  const myProf = Object.assign({}, baseProf, {
    name: (profileLike && profileLike.name) || baseProf.name || '',
    emoji: (profileLike && profileLike.emoji) || baseProf.emoji || '',
    playerId: (profileLike && profileLike.playerId) || baseProf.playerId || '',
    message: (profileLike && profileLike.message) || baseProf.message || '',
    messageAt: (profileLike && +profileLike.messageAt) || +baseProf.messageAt || 0,
  });
  merged[myDeviceId] = { profile: myProf, stats: localStats, updatedAt: Number.MAX_SAFE_INTEGER };
  const myKey = buildIdentity(merged).keyFor(myProf, myDeviceId);
  return aggregatePlayers(merged, corrections).find((g) => g.key === myKey) || null;
}

export default { aggregatePlayers, identityKey, buildIdentity, aggregateForViewer, COMPETITIVE, SOLO };
