// golf/js/board.js - GOLF'S OWN LEADERBOARD, the detail the hub board deliberately does not carry.
//
// HANDOFF-GOLF-LAUNCH.md job C3. Matt: *"Since the golf leaderboard is likely a lot, maybe we have
// the more specific info within the golf game itself?"* Yes, and there is precedent: Skeeball shows
// ONE number on the hub board and the full picture on the machine's own backboard.
//
// WHAT THE HUB BOARD SHOWS AND WHY IT STAYS THAT WAY. `GOLF_BOARD_COURSE` is `pinevalley3` - the
// best three-hole round on Pine Valley, as a score to par, lower wins. It is the only metric on the
// whole leaderboard where lower is better, and the sort direction, the game-list filter and the
// rank badges were all changed for it. It is well chosen because 1-3 is the first thing the ladder
// opens, so it is the one round everybody has, which is what makes it comparable. This screen is
// the OTHER half: every round, for people who want to know.
//
// IT INVENTS NO DATA AND NO AGGREGATION. The round keys are frozen and already stored and synced
// (`pinevalley3`, `pinevalley3b`..`3f`, `pinevalley9`, `pinevalley9b`, `pinevalley18`). The people
// come from `readPlayersOnce()` -> `aggregatePlayers()`, which is exactly how the hub board reads
// them, and the number comes from `golfBestAt(group, roundKey)`, which is the same extractor the
// hub board uses with a different key. A second aggregation here would be a second answer to
// "who has played what", and the two would drift.
//
// A ROUND KEY WITH NO PAR ROW SHOWS A DASH, NEVER A FABRICATED ZERO (THE LAW rule 4). `golfBestAt`
// subtracts `GOLF_COURSE_PAR[key] || 0`, so on a key the par table has never heard of it would
// quietly return raw STROKES dressed as a score to par - a number that looks like a great round.
// This screen checks the par table itself before it will print a to-par figure.
//
// LENGTHS ARE NEVER MERGED OR COMPARED. A three-hole best and an eighteen-hole best are not the
// same measurement (rule 4), which is why the round is CHOSEN rather than summarised: every list on
// this screen is one round key, and the chips above it say which.

import { COURSES, ROUNDS, courseById, roundsForCourse, modesForCourse, roundKey, roundRange, roundPar }
  from './rounds.js';
import { golfBestAt, GOLF_COURSE_PAR } from '../../js/leaderboard-rank.js';
import { aggregatePlayers, buildIdentity } from '../../js/players-agg.js';
import { isHiddenName } from '../../js/hidden-players.js';
import { loadProfile } from '../../js/profile-store.js';
import { statsId } from '../../js/game-stats.js';
import { makeT } from '../../js/i18n.js';
import { STRINGS } from './strings.js';

const t = makeT(STRINGS);
const esc = (s) => String(s == null ? '' : s)
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Is this round key one the par table actually knows? See the header: without this check a key it
 *  has never heard of prints raw strokes as if they were a score to par. */
export function hasPar(key) { return Number.isFinite(GOLF_COURSE_PAR[key]); }

/** A score to par, as golf writes it: E, -3, +5. Null (never played, or no par row) is a dash.
 *
 *  `board_even` is GOLF'S OWN key, not the hub's `lb_golf_even`. This module's `t` is built from
 *  golf/js/strings.js, so a hub key resolves to nothing and prints itself - which is exactly what
 *  it did the first time this screen was driven: every level-par row read "lb_golf_even". */
export function toParText(v) {
  if (!Number.isFinite(v)) return '–';
  if (v === 0) return t('board_even');
  return v > 0 ? `+${v}` : String(v);
}

/**
 * One round's board: everyone who has a score on `key`, best first.
 *
 * PURE, so it can be tested without a browser - the whole ranking question lives here and the DOM
 * below only prints it. `players` is the raw `players/` map; `meKey` is this viewer's identity key
 * (`buildIdentity(...).keyFor(...)`), which is how every other screen in this app answers "which of
 * these rows is me" - a group carries a device COUNT, not a list of device ids.
 */
/** A person's AVERAGE strokes on this board's round, LOWER = better, from every score saved per mode
 *  (byMode `ls`/`ln`, saved from 2026-11-06, the bucket whose mode names this round key); null when none is saved.
 *  Project rule (Matt, 2026-11-06: "all ties across the gamehub should be treated this way"): a tie goes to the
 *  better AVERAGE game, never to fewer plays. Same maths as js/leaderboard-ui.js `cmpAvgGame` (golf). */
export function roundAvg(g, key) {
  const bm = ((((g && g.games) || {}).golf || {}).byMode) || {};
  let sum = 0; let n = 0;
  for (const mk of Object.keys(bm)) {
    if (!mk.split('|').includes('round=' + key)) continue;
    for (const dk of Object.keys(bm[mk] || {})) {
      const b = bm[mk][dk] || {};
      if (+b.ln > 0) { sum += +b.ls || 0; n += +b.ln; }
    }
  }
  return n > 0 ? sum / n : null;
}
/** The all-time strokes a hole, lower = better, or null when no hole is counted. */
export function allTimeAvg(g) {
  const f = (((g && g.games) || {}).golf || {}).gf || {};
  return (f.holes | 0) > 0 ? (f.strokes | 0) / f.holes : null;
}
/** Negative = `a` ranks higher. The average at this round when both have one, else the all-time strokes a hole
 *  when both have one, else 0 (tied: fewer plays never decides it). */
export function tieByAvg(a, b, key) {
  const x = roundAvg(a, key); const y = roundAvg(b, key);
  if (x != null && y != null) return x - y;
  const p = allTimeAvg(a); const q = allTimeAvg(b);
  return p == null || q == null ? 0 : p - q;
}

export function boardRows(players, key, meKey, groups = null) {
  if (!hasPar(key)) return [];
  const rows = [];
  // `groups`: the server-built board's people, already grouped (2026-10-22, js/stats-net.js readPeople).
  for (const g of groups || aggregatePlayers(players || {})) {
    if (isHiddenName(g.name)) continue;
    const v = golfBestAt(g, key);
    if (!Number.isFinite(v)) continue;                    // never played this round: not a zero
    rows.push({ name: (g.name || '').trim(), toPar: v, key: g.key, g });
  }
  // LOWER WINS. A tie on the score goes to the better AVERAGE (`tieByAvg`); only a pair equal on both is tied, and
  // the rank is the position of the first row of that pair, so two tied on -1 are both 1st and the next is 3rd.
  // Names settle the print order inside a true tie so the list does not reshuffle between renders.
  const cmp = (a, b) => a.toPar - b.toPar || tieByAvg(a.g, b.g, key);
  rows.sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
  rows.forEach((r, i) => {
    r.rank = i > 0 && cmp(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1;
    r.isMe = !!(meKey && r.key === meKey);
  });
  for (const r of rows) delete r.g;
  return rows;
}

function ensureCss() {
  if (document.getElementById('gf-board-css')) return;
  const el = document.createElement('style');
  el.id = 'gf-board-css';
  el.textContent = `
  /* FULLY OPAQUE. At 94 % the setup screen behind it showed through - the hole strip, the round
     buttons and their own "Best:" figures - which on a screen that is itself a list of scores is
     not a texture, it is a second set of numbers. */
  .gf-board { position: absolute; inset: 0; z-index: 60; display: flex; flex-direction: column;
              background: #0c1207; box-sizing: border-box; overflow: hidden;
              /* BELOW THE HUB'S "< Hub" PILL AND THE SAFE AREA (2026-12-04): the pill's own height is measured into
                 --gf-top-pad (ui.js _fitInsets); standalone there is no pill, only the safe area. */
              padding: calc(10px + max(var(--gf-top-pad, 0px), var(--gh-st, env(safe-area-inset-top)))) 10px 0; }
  .gf-board__top { display: flex; align-items: center; gap: 8px; flex: none; }
  .gf-board__hw { flex: 1; min-width: 0; }
  .gf-board__h { font-size: 20px; font-weight: 800; color: var(--gf-ink); }
  .gf-board__sub2 { font-size: 15px; font-weight: 600; color: #e9f1dd; }
  .gf-board__top .gf-btn { min-height: 44px; min-width: 64px; font-size: 17px; }
  .gf-board__picks { flex: none; display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }
  /* The chips WRAP (a 402 px phone showed 5 of 6 rounds and the rest hid off the right edge). */
  .gf-board__row { display: flex; flex-wrap: wrap; gap: 6px; }
  .gf-board__row .gf-chip { flex: 0 0 auto; min-height: 44px; padding: 4px 12px; font-size: 17px; }
  /* THE LIST IS THE ONLY THING THAT SCROLLS, and it contains its own scroll: the game may not
     scroll (root CLAUDE.md), and a flick that reached the end of an uncontained list would pan
     whatever is behind it. */
  .gf-board__list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
                    padding-bottom: max(10px, env(safe-area-inset-bottom)); }
  .gf-board__r { display: flex; align-items: center; gap: 10px; padding: 9px 10px; margin-bottom: 6px;
                 background: rgba(255, 255, 255, .07); border: 1px solid rgba(0, 0, 0, .5); }
  .gf-board__r.is-me { background: rgba(255, 206, 58, .16); border-color: #8a6a00; }
  .gf-board__n { flex: none; width: 26px; font-size: 17px; font-weight: 800; color: #e9f1dd;
                 font-variant-numeric: tabular-nums; }
  .gf-board__who { flex: 1; min-width: 0; font-size: 17px; font-weight: 700; color: var(--gf-ink);
                   overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gf-board__v { flex: none; font-size: 18px; font-weight: 900; color: #ffce3a;
                 font-variant-numeric: tabular-nums; }
  .gf-board__sub { flex: none; font-size: 12px; font-weight: 700; color: #b9c4a8; }
  .gf-board__empty { padding: 18px 6px; font-size: 17px; color: #e9f1dd; text-align: center; }
  .gf-board__empty .gf-btn { margin-top: 12px; min-height: 44px; padding: 6px 22px; font-size: 17px; }
  `;
  document.head.appendChild(el);
}

/**
 * Open the board over golf's own root. `players` is passed in already read, so this module never
 * touches the network: the caller decides when to pay for that and can show its own loading state.
 * Returns a `close()`.
 */
export function openBoard(root, opts = {}) {
  ensureCss();
  const players = opts.players || {};
  let course = courseById(opts.courseId || COURSES[0].id);
  const modes = modesForCourse(course);
  let mode = modes.includes(opts.mode) ? opts.mode : modes[0];
  let round = null;
  let groups = Array.isArray(opts.groups) ? opts.groups : null;
  let failed = !!opts.failed;                // the read failed (no connection): not the same as "nobody played"
  let meKey = groups ? String(opts.meKey || '') : '';
  if (!groups && !failed) { try { meKey = buildIdentity(players).keyFor(loadProfile() || {}, statsId()); } catch { meKey = ''; } }

  const host = document.createElement('div');
  host.className = 'gf-board';
  root.appendChild(host);
  let closed = false;
  const close = () => { if (closed) return; closed = true; host.remove(); if (opts.onClose) opts.onClose(); };

  const paint = () => {
    const rounds = roundsForCourse(course, mode);
    if (!round || !rounds.some((r) => r.id === round)) round = rounds.length ? rounds[0].id : null;
    const key = round ? roundKey(course, round) : null;
    const rows = key && !failed ? boardRows(players, key, meKey, groups) : [];
    const r = ROUNDS.find((x) => x.id === round);
    host.innerHTML = `
      <div class="gf-board__top">
        <div class="gf-board__hw"><div class="gf-board__h">${esc(t('board_title'))}</div>
          <div class="gf-board__sub2">${esc(t(`course_${course.id}`))}${r ? ` · ${esc(roundRange(r))} · ${esc(t('round_meta', { par: roundPar(course, r.id) }))}` : ''}</div></div>
        ${opts.noClose ? '' : `<button type="button" class="gf-btn gf-btn--sm" data-role="b-close"><span>${esc(t('back'))}</span></button>`}
      </div>
      <div class="gf-board__picks">
        <div class="gf-board__row" role="group" aria-label="${esc(t('board_length'))}">
          ${modes.map((m) => `<button type="button" class="gf-btn gf-chip${m === mode ? ' is-on' : ''}"
            data-bmode="${m}"><span>${esc(t('mode_holes', { n: m }))}</span></button>`).join('')}
        </div>
        <div class="gf-board__row" role="group" aria-label="${esc(t('board_round'))}">
          ${rounds.map((x) => `<button type="button" class="gf-btn gf-chip${x.id === round ? ' is-on' : ''}"
            data-bround="${esc(x.id)}"><span>${esc(roundRange(x))}</span></button>`).join('')}
        </div>
      </div>
      <div class="gf-board__list">
        ${rows.length ? rows.map((row) => `<div class="gf-board__r${row.isMe ? ' is-me' : ''}">
          <span class="gf-board__n">${row.rank}</span>
          <span class="gf-board__who">${esc(row.name || t('board_unnamed'))}</span>
          <span class="gf-board__v">${esc(toParText(row.toPar))}</span>
        </div>`).join('')
    : failed
      ? `<div class="gf-board__empty">${esc(t('board_offline'))}<br><button type="button" class="gf-btn" data-role="b-retry"><span>${esc(t('board_retry'))}</span></button></div>`
      : `<div class="gf-board__empty">${esc(key && hasPar(key) ? t('board_empty') : t('board_nopar'))}</div>`}
      </div>`;
    // The course, the round and its par sit once under the title (not on every row).
    const rt = host.querySelector('[data-role="b-retry"]');
    if (rt) {
      rt.addEventListener('click', async () => {
        rt.disabled = true;
        let res = null;
        try { res = opts.retry ? await opts.retry() : null; } catch { res = null; }
        if (res && Array.isArray(res.groups)) { groups = res.groups; meKey = String(res.meKey || ''); failed = false; }
        paint();
      });
    }

    const bc = host.querySelector('[data-role="b-close"]');
    if (bc) bc.addEventListener('click', close);
    // `data-bmode` / `data-bround`, NOT `data-mode` / `data-round`. The setup screen owns those two
    // and is still in the DOM behind this overlay, so a document-wide query for either finds ITS
    // chip - which is how the first drive of this screen ended up tapping a locked button on a
    // screen nobody could see. The handlers below are scoped to `host` and so were never wrong;
    // the names were, and a name that is only safe because of where you happen to look it up is a
    // trap for the next person to debug this.
    for (const b of host.querySelectorAll('[data-bmode]')) {
      b.addEventListener('click', () => { mode = +b.dataset.bmode; round = null; paint(); });
    }
    for (const b of host.querySelectorAll('[data-bround]')) {
      b.addEventListener('click', () => { round = b.dataset.bround; paint(); });
    }
  };
  paint();
  return close;
}

export default { openBoard, boardRows, toParText, hasPar };
