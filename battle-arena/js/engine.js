// battle-arena/js/engine.js - THE RULES. Pure, no DOM, no clock, no Math.random.
//
// A whole match is ONE plain JSON object (newMatch), and every move is a pure function:
//   apply(state, move) -> { ok, state, events, error? }
// The input state is never mutated (apply clones). The random number generator's state lives IN
// the match (`rng`, mulberry32), so the same seed and the same moves always give the same match:
// phase 2 (live rooms, turn-by-turn challenges) replays moves on every phone and gets one board.
//
// Moves: { type: 'swap', a, b } (any two orthogonally adjacent cells; a swap that makes no line
// still spends the move), { type: 'evolve', mon } (a MOVE, with 4 berries: see evolveOptions) and
// { type: 'pass' } (the turn timer ran out).
// `events` is the ordered story of what happened, for the UI to animate (see the EVENTS list at
// the bottom of this file). Rules: docs/BATTLE-ARENA-SPEC.md; deviations in battle-arena/CLAUDE.md.
import {
  ELEMENTS, BY_ID, specialOf, costOf, BERRIES_TO_EVOLVE, TEAM_HP, BOMB_DAMAGE, MAX_BOMBS,
} from './monsters.js';

export const COLS = 7;
export const ROWS = 5;
export const N = COLS * ROWS;
export const MOVES_PER_TURN = 2;
/** A side that has not had a turn cannot be taken below this (half a team's HP; Matt, 2026-10-28). */
export const OPENING_FLOOR = TEAM_HP / 2;
/** Berries are a sixth tile that MATCHES like a gem (3+ in a line), as in the reference game:
 *  each berry in a line counts toward evolving. Roughly one tile in ten. */
export const BERRY_RATE = 0.10;
/** No new berry falls in while this many are on the board: berries charge nothing, so unmatched ones
 *  piled up (Matt saw 11 of 35, 2026-10-24); the reference shows 3-6. */
export const MAX_BERRIES = 4;
export const BOMB_RATE = 0.025;
/** RULES VERSION 4 (2026-11-15, Matt: "bombs go off too easily?", "thornpaw/briarlord just went 4 times in a single turn ... way
 *  too much"). From v4: each monster's special fires AT MOST ONCE PER TURN (a bar that fills again stays full and fires on the
 *  owner's next move); bombs are rarer (BOMB_RATE_V4, at most MAX_BOMBS_V4 on the board) and only a match made BY THE SWAP ITSELF
 *  sets one off: a cascade or a special clearing past one leaves it where it is. Before v4 (1,500 soak matches): ~9 bombs went off
 *  a match and one Thornpaw fired 15 times in a turn. Older matches keep their own rules (`rv`). */
export const BOMB_RATE_V4 = 0.0125;
export const MAX_BOMBS_V4 = 1;
const v4 = (s) => (s.rv || 1) >= 4;
/** RULES VERSION 6 (2026-12-03, Matt: "Go. Admin only"; plan: game-hub-server docs/BATTLE-ARENA-REDESIGN-2026-12-03.md). Every
 *  match vs the computer since 2026-12-28 (released with v7). From v6:
 *  - nothing takes a move away (Frostling's Freeze became Chill: the other team's next attack does half damage);
 *  - a board attack (rows, column, 2x2, Thornpaw's convert) is AIMED by quadrant (`state.wait` {t:'aim'}, move {type:'aim', q});
 *    the exact spot inside the quadrant is the match's RNG; what it clears (and the chain after it) charges ONLY the partner, and
 *    Thornpaw turns pieces into the PARTNER's colour: no monster feeds itself;
 *  - pieces past a full bar are KEPT, up to one more full bar (a special spends its cost, not the whole bar);
 *  - bombs: half as many, no timer, no chain right after a blast (pieces falling in never line up, and anything that still
 *    lines up charges nobody); the blasted pieces go into a POT the setter gives to ONE monster or swaps for +2 berries
 *    (`state.wait` {t:'pick'}, move {type:'pick', to: 0|1|'b'});
 *  - the berry shop: 2 berries buy a 5 shield or a 5 heal (move {type:'buy', item}), costing no move; berries keep coming
 *    once both monsters have evolved. */
const v6 = (s) => (s.rv || 1) >= 6;
/** RULES VERSION 7 (2026-12-03, Matt: "build all 5. admin only", after a playtest graded v6 "not yet a skill game"). Released
 *  2026-12-28, vs the computer (v6 stays frozen for matches started on it). From v7:
 *  1. a match YOUR SWAP makes in a colour neither of your monsters uses gives +1 to your emptier monster (no dead boards);
 *  2. pieces from chains (anything after the swap's own match) charge 2/3, rounded down (less luck);
 *  3. the side that moves SECOND gets 3 moves on its first turn (the first mover won 58%);
 *  4. carry-over is half a bar (not a whole one), and a bomb's pieces fill at most one bar (no two attacks before you move). */
const v7 = (s) => (s.rv || 1) >= 7;
export const CHAIN_SHARE = 2 / 3;
export const BOMB_RATE_V6 = BOMB_RATE_V4 / 2;
export const SHOP_COST = 2;
export const SHOP_N = 5;
export const PICK_BERRIES = 2;
/** Quadrants for aiming: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right. The middle row and column belong to both halves. */
export const Q_ROWS = [[0, 1, 2], [2, 3, 4]];
export const Q_COLS = [[0, 1, 2, 3], [3, 4, 5, 6]];
export const quadRows = (q) => Q_ROWS[q >= 2 ? 1 : 0];
export const quadCols = (q) => Q_COLS[q % 2];
export const quadCells = (q) => { const out = []; for (const r of quadRows(q)) for (const c of quadCols(q)) out.push(r * 7 + c); return out; };
/** Is this special a board attack (aimed from v6)? */
export const isBoardSpecial = (sp) => !!(sp && (sp.rows || sp.col || sp.block || sp.convert));
const MAX_LOOPS = 40;            // cascade / special safety valve (never reached in the soak)
/** After each side's 20th turn, heals stop ("Sudden death"): two healing teams could otherwise
 *  out-heal each other for ever (the soak found one still going at 3000 moves). Our rule. */
export const SUDDEN_DEATH = 20;
/** A match of 5 or more tiles (a straight 5, or an L / T of two crossing lines) heals the mover's
 *  team and always gives an extra move (seen in the reference: "MAX HP" + "EXTRA MOVE!" on an L of 5,
 *  and a second extra move the same turn). The heal amount is a reasoned guess (5). */
export const FIVE_HEAL = 5;

export const idx = (r, c) => r * COLS + c;
export const rowOf = (i) => Math.floor(i / COLS);
export const colOf = (i) => i % COLS;
export const isGem = (t) => !!t && ELEMENTS.includes(t.k);
/** Gems and berries line up; bombs never do. */
export const canMatch = (t) => !!t && (t.k === 'berry' || ELEMENTS.includes(t.k));
export function adjacent(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= N || b >= N) return false;
  const dr = Math.abs(rowOf(a) - rowOf(b)), dc = Math.abs(colOf(a) - colOf(b));
  return dr + dc === 1;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

// --- seeded RNG (mulberry32), its state stored in the match ---------------------------------------
function rand(s) {
  let t = (s.rng = (s.rng + 0x6D2B79F5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (s, arr) => arr[Math.floor(rand(s) * arr.length)];

function newTile(s, kind) {
  const t = { id: s.nextId++, k: kind };
  if (kind === 'bomb' && !v6(s)) t.n = 5 + (rand(s) < 0.5 ? 0 : 1);
  return t;
}
const countKind = (board, k) => board.reduce((n, t) => n + (t && t.k === k ? 1 : 0), 0);
const bombCount = (board) => countKind(board, 'bomb');

/** A falling-in tile: ~10% Berry, ~2.5% Bomb (at most MAX_BOMBS on the board), the rest gems evenly. */
function spawnTile(s, bombsNow, berriesNow) {
  const r = rand(s);
  if (r < BERRY_RATE) return berriesNow < MAX_BERRIES ? newTile(s, 'berry') : newTile(s, pick(s, ELEMENTS));
  const rate = v6(s) ? BOMB_RATE_V6 : v4(s) ? BOMB_RATE_V4 : BOMB_RATE, max = v4(s) ? MAX_BOMBS_V4 : MAX_BOMBS;
  if (r < BERRY_RATE + rate && bombsNow < max) return newTile(s, 'bomb');
  return newTile(s, pick(s, ELEMENTS));
}

// --- matching ----------------------------------------------------------------------------------
/** Every line of 3+ alike tiles (gems or berries): [{ cells, len, k }]. Bombs never match. */
export function findRuns(board) {
  const runs = [];
  const scan = (cellAt, outer, inner) => {
    for (let o = 0; o < outer; o++) {
      let start = 0;
      for (let i = 1; i <= inner; i++) {
        const a = board[cellAt(o, start)], b = i < inner ? board[cellAt(o, i)] : null;
        if (i < inner && canMatch(a) && canMatch(b) && a.k === b.k) continue;
        if (i - start >= 3 && canMatch(a)) {
          const cells = [];
          for (let j = start; j < i; j++) cells.push(cellAt(o, j));
          runs.push({ cells, len: cells.length, k: a.k });
        }
        start = i;
      }
    }
  };
  scan((r, c) => idx(r, c), ROWS, COLS);
  scan((c, r) => idx(r, c), COLS, ROWS);
  return runs;
}

/** Runs of one kind that share a tile are ONE match (an L or a T): [{ cells:Set, k, runs:[...] }]. */
export function matchGroups(runs) {
  const groups = [];
  for (const r of runs) {
    const hit = groups.filter((g) => g.k === r.k && r.cells.some((c) => g.cells.has(c)));
    const g = { k: r.k, cells: new Set(r.cells), runs: [r] };
    for (const h of hit) { for (const c of h.cells) g.cells.add(c); g.runs.push(...h.runs); groups.splice(groups.indexOf(h), 1); }
    groups.push(g);
  }
  return groups;
}

function swapCells(board, a, b) { const t = board[a]; board[a] = board[b]; board[b] = t; }

/** Every legal swap [{ a, b }] (right and down neighbours, so each pair once). */
export function legalMoves(state) {
  const board = state.board.slice();
  const out = [];
  for (let i = 0; i < N; i++) {
    for (const j of [colOf(i) < COLS - 1 ? i + 1 : -1, rowOf(i) < ROWS - 1 ? i + COLS : -1]) {
      if (j < 0) continue;
      const x = board[i], y = board[j];
      if (x.k === y.k) continue;              // swapping two alike changes nothing
      swapCells(board, i, j);
      if (findRuns(board).length) out.push({ a: i, b: j });
      swapCells(board, i, j);
    }
  }
  return out;
}

/** The cells a set of matched cells takes with it: a bomb orthogonally NEXT TO any matched tile
 *  goes off ("matching tiles can trigger bomb explosions", the reference's stage rule), then every
 *  bomb's whole row and column (chaining into other bombs). `runs` null = no neighbours (a
 *  special, a bomb on its own). */
function expand(board, seed, runs) {
  const set = new Set(seed);
  if (runs) {
    for (const i of seed) {
      for (const j of [i - COLS, i + COLS, colOf(i) > 0 ? i - 1 : -1, colOf(i) < COLS - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < N && board[j] && board[j].k === 'bomb') set.add(j);
      }
    }
  }
  const blasts = [];
  const queue = [...set].filter((i) => board[i] && board[i].k === 'bomb');
  const done = new Set();
  while (queue.length) {
    const b = queue.shift();
    if (done.has(b)) continue;
    done.add(b);
    const cells = [];
    for (let c = 0; c < COLS; c++) cells.push(idx(rowOf(b), c));
    for (let r = 0; r < ROWS; r++) if (r !== rowOf(b)) cells.push(idx(r, colOf(b)));
    blasts.push({ at: b, cells });
    for (const j of cells) {
      set.add(j);
      if (board[j] && board[j].k === 'bomb' && !done.has(j)) queue.push(j);
    }
  }
  return { set, blasts };
}

/** The cells a special's board clear takes. Before v4 a bomb inside it went off (its row and column too); from v4 the
 *  bomb is left where it is (Matt, 2026-11-15: bombs went off too easily). */
function specialArea(s, cells) {
  if (!v4(s)) return expand(s.board, cells, null);
  return { set: new Set(cells.filter((i) => !(s.board[i] && s.board[i].k === 'bomb'))), blasts: [] };
}

/** What a swap would clear on its FIRST step (no refill, no cascade): for the computer's eye.
 *  null if the swap is not legal. */
export function previewSwap(state, a, b) {
  if (!adjacent(a, b)) return null;
  const board = state.board.slice();
  swapCells(board, a, b);
  const runs = findRuns(board);
  if (!runs.length) return null;
  const seed = new Set();
  for (const r of runs) for (const i of r.cells) seed.add(i);
  const { set, blasts } = expand(board, seed, runs);
  const counts = {};
  let berries = 0;
  const bombs = [];
  for (const i of set) {
    const t = board[i];
    if (isGem(t)) counts[t.k] = (counts[t.k] || 0) + 1;
    else if (t.k === 'berry') berries++;
    else if (t.k === 'bomb') bombs.push(t.n);
  }
  return { counts, berries, bombs, blasts: blasts.length, maxRun: Math.max(...runs.map((r) => r.len)), size: set.size };
}

// --- a new match ---------------------------------------------------------------------------------
/** teams: [[idA, idB], [idC, idD]] (side 0 = the player, side 1 = the computer / opponent).
 *  first: which side moves first. seed: any 32-bit integer. */
export function newMatch({ seed = 1, teams, first = 0, arena = 'boiler', rv = 1 }) {
  const s = {
    v: 1, arena, rng: (seed >>> 0) || 1, nextId: 1,
    board: [], turn: first === 1 ? 1 : 0, first: first === 1 ? 1 : 0,
    movesLeft: MOVES_PER_TURN, extraUsed: false, turnNo: 1, moveNo: 0,
    pendingEvolve: null, winner: null,   // pendingEvolve: no longer used (kept for old saves)
    ...(rv > 1 ? { rv } : {}),            // the rules version (monsters.js); absent = 1, as every match before 2026-11-14
    sides: teams.map((ids) => {
      const mons = ids.map((id) => ({ id, evo: false, energy: 0, part: 0 }));
      return { mons, hp: TEAM_HP, maxHp: TEAM_HP, shield: 0, berries: 0, curse: { tick: 0, left: 0 }, frozen: false, turns: 0 };
    }),
  };
  s.sides[s.turn].turns = 1;
  fillFresh(s);
  return s;
}

/** A board of gems and berries with no line already on it and at least one legal move. */
function fillFresh(s) {
  for (let tries = 0; tries < 100; tries++) {
    s.board = [];
    for (let i = 0; i < N; i++) {
      const r = rowOf(i), c = colOf(i);
      let k;
      for (let g = 0; g < 20; g++) {
        k = rand(s) < BERRY_RATE && countKind(s.board, 'berry') < MAX_BERRIES ? 'berry' : pick(s, ELEMENTS);
        const left = c >= 2 && s.board[i - 1].k === k && s.board[i - 2].k === k;
        const up = r >= 2 && s.board[i - COLS].k === k && s.board[i - 2 * COLS].k === k;
        if (!left && !up) break;
      }
      s.board.push(newTile(s, k));
    }
    if (!findRuns(s.board).length && legalMoves(s).length) return;
  }
}

// --- the moving parts ----------------------------------------------------------------------------
function damage(s, ev, target, n, cause) {
  if (n <= 0 || s.winner != null) return;
  const side = s.sides[target];
  const absorbed = Math.min(side.shield, n);
  side.shield -= absorbed;
  // A FAIR START (Matt, 2026-10-28: a first-turn knockout "should never be possible", nor starting
  // your first turn on 1 HP; "Yes do both"). A side that has not had a turn yet (`turns` 0), or that a
  // curse bites as its first turn starts, cannot be taken below HALF its HP (OPENING_FLOOR, 40).
  // Pure state, no new field. No stored online match or open room existed when this went in.
  const unplayed = side.turns === 0 || (cause === 'curse' && side.turns === 1);
  const floor = unplayed ? Math.min(side.hp, OPENING_FLOOR) : 0;
  const floored = unplayed && n - absorbed > side.hp - floor;
  const hit = floored ? side.hp - floor : n - absorbed;
  side.hp = Math.max(0, side.hp - hit);
  ev.push({ t: 'damage', side: target, n: hit, absorbed, hp: side.hp, shield: side.shield, cause, ...(floored ? { floored: true } : {}) });
  if (side.hp <= 0) {
    s.winner = 1 - target;
    ev.push({ t: 'win', side: s.winner });
  }
}

function heal(s, ev, target, n, cause = 'special') {
  const side = s.sides[target];
  const before = side.hp;
  const blocked = s.turnNo > 2 * SUDDEN_DEATH;
  if (!blocked) side.hp = Math.min(side.maxHp, side.hp + n);
  ev.push({ t: 'heal', side: target, n: side.hp - before, capped: !blocked && side.hp - before < n, blocked, hp: side.hp, cause });
}

function addEnergy(s, ev, side, mi, n, k) {
  const m = s.sides[side].mons[mi];
  const cost = costOf(m.id, s.rv || 1);
  const before = m.energy;
  m.energy = Math.min(v7(s) ? cost + Math.floor(cost / 2) : v6(s) ? 2 * cost : cost, m.energy + n);   // v6: one more full bar is kept; v7: half a bar
  if (n > 0) ev.push({ t: 'energy', side, mon: mi, n, k, energy: m.energy, gained: m.energy - before });
}

/** Cleared element gems charge the mover's monsters of that element; Rainbit (ALL) charges 1
 *  per 2 gems of any element, carrying the odd one. */
function charge(s, ev, side, counts, only = null) {
  s.sides[side].mons.forEach((m, mi) => {
    if (only != null && mi !== only) return;   // v6: a board attack charges only the partner
    const el = BY_ID[m.id].el;
    if (el === 'all') {
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      if (!total) return;
      m.part += total;
      const gain = Math.floor(m.part / 2);
      m.part %= 2;
      if (gain) addEnergy(s, ev, side, mi, gain, 'all');
    } else if (counts[el] && !((s.rv || 1) >= 3 && sameEl(s, side, el))) {
      addEnergy(s, ev, side, mi, counts[el], el);
    }
  });
  // Rules version 3 (2026-11-14, Matt: "it's insane that you're letting that count as 6! It can't be +3 for both of them"):
  // two monsters of ONE element SHARE the gems. They fill the one closer to its special first (ties: seat order), and what
  // its full bar cannot hold spills to the other. Before v3 each got every gem.
  if ((s.rv || 1) >= 3) {
    for (const el of Object.keys(counts)) {
      if (only != null || !sameEl(s, side, el)) continue;
      const mons = s.sides[side].mons.map((m, mi) => ({ m, mi })).filter((x) => BY_ID[x.m.id].el === el);
      const fill = (x) => x.m.energy / costOf(x.m.id, s.rv);
      mons.sort((a, b) => fill(b) - fill(a) || a.mi - b.mi);
      let left = counts[el];
      for (const x of mons) {
        if (left <= 0) break;
        const room = Math.max(0, costOf(x.m.id, s.rv) - x.m.energy);
        const give = Math.min(left, room);
        if (give > 0) { addEnergy(s, ev, side, x.mi, give, el); left -= give; }
      }
    }
  }
}
/** Does `side` have two or more monsters of element `el`? */
function sameEl(s, side, el) {
  return s.sides[side].mons.filter((m) => BY_ID[m.id].el === el).length > 1;
}

/** Remove a set of cells. `side` null = nobody is charged (a bomb going off on its own). */
function collect(s, ev, side, set, cause, only = null, chain = false) {
  const cells = [...set].filter((i) => s.board[i]).sort((a, b) => a - b);
  if (!cells.length) return;
  const counts = {};
  let berries = 0;
  for (const i of cells) {
    const t = s.board[i];
    if (isGem(t)) counts[t.k] = (counts[t.k] || 0) + 1;
    else if (t.k === 'berry') berries++;
  }
  ev.push({ t: 'clear', cells, ids: cells.map((i) => s.board[i].id), cause });
  for (const i of cells) s.board[i] = null;
  if (side == null) return;
  if (v7(s)) {
    if (chain) for (const k of Object.keys(counts)) counts[k] = Math.floor(counts[k] * CHAIN_SHARE);   // v7: chains charge less
    else if (cause === 'match') {
      // v7: a colour the team does not use still gives +1 to the emptier monster (once per colour per clear).
      const mons = s.sides[side].mons;
      const used = new Set(mons.map((m) => BY_ID[m.id].el));
      const off = used.has('all') ? 0 : Object.keys(counts).filter((k) => !used.has(k)).length;
      if (off) {
        const fill = (m) => m.energy / costOf(m.id, s.rv || 1);
        let mi = only != null ? only : (fill(mons[0]) <= fill(mons[1] || mons[0]) ? 0 : 1);
        if (mons[mi]) { const el = BY_ID[mons[mi].id].el; addEnergy(s, ev, side, mi, off, el); }
      }
    }
  }
  charge(s, ev, side, counts, only);
  const sd = s.sides[side];
  if (berries && (v6(s) || sd.mons.some((m) => !m.evo))) {   // v6: berries also buy from the shop
    // Each monster evolves once; when both have, berries do nothing.
    sd.berries = Math.min(BERRIES_TO_EVOLVE, sd.berries + berries);
    ev.push({ t: 'berry', side, n: berries, berries: sd.berries });
  }
}

/** Tiles fall into the gaps; new ones fall in from above. */
function gravity(s, ev, calm = false) {
  const moves = [], spawns = [];
  let bombs = bombCount(s.board);
  let berries = countKind(s.board, 'berry');
  for (let c = 0; c < COLS; c++) {
    let write = ROWS - 1;
    for (let r = ROWS - 1; r >= 0; r--) {
      const t = s.board[idx(r, c)];
      if (!t) continue;
      if (write !== r) {
        s.board[idx(write, c)] = t;
        s.board[idx(r, c)] = null;
        moves.push({ id: t.id, from: idx(r, c), to: idx(write, c) });
      }
      write--;
    }
    const empty = write + 1;
    for (let r = write; r >= 0; r--) {
      const t = spawnTile(s, bombs, berries);
      if (t.k === 'bomb') bombs++;
      if (t.k === 'berry') berries++;
      s.board[idx(r, c)] = t;
      spawns.push({ id: t.id, k: t.k, n: t.n, to: idx(r, c), fromRow: r - empty });
    }
  }
  if (calm) {
    // v6, after a bomb: a piece falling in never completes a line (it is dealt again, from the match's RNG).
    const fresh = new Set(spawns.map((x) => x.to));
    for (let k = 0; k < 60; k++) {
      const runs = findRuns(s.board);
      if (!runs.length) break;
      // A fresh piece in the line is dealt again; a line of pieces that only slid down has one of them re-dealt.
      const cells = runs[0].cells.filter((i) => isGem(s.board[i]) || s.board[i].k === 'berry');
      const i = cells.find((x) => fresh.has(x)) ?? cells[Math.floor(cells.length / 2)];
      const others = ELEMENTS.filter((e) => e !== s.board[i].k);
      s.board[i] = { id: s.board[i].id, k: pick(s, others) };
    }
    for (const x of spawns) x.k = s.board[x.to].k;   // (the event's board below carries any re-dealt piece)
  }
  if (moves.length || spawns.length) ev.push({ t: 'fall', moves, spawns, board: s.board.map((t) => ({ ...t })) });
}

/** Clear lines until the board is still. `side` is charged (null: nobody). */
function settle(s, ev, side, direct = false, only = null) {
  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const runs = findRuns(s.board);
    if (!runs.length) return;
    const seed = new Set();
    for (const r of runs) for (const i of r.cells) seed.add(i);
    // Extra moves (the mover only): a match of 4 or more tiles (a straight 4/5, or an L / T) gives one,
    // ONE PER TURN (Matt, 2026-10-28: "limit extra turns to 1"; it was every 4+, no cap, from
    // 2026-10-24, and a lucky chain could knock out a whole team in one turn). `extraUsed` marks it;
    // endTurn clears it. A 5+ still heals every time.
    let fives = 0;
    if (side != null && side === s.turn) {
      const groups = matchGroups(runs);
      fives = groups.filter((g) => g.cells.size >= 5).length;
      for (const g of groups) {
        if (g.cells.size < 4 || s.extraUsed) continue;
        s.extraUsed = true;
        s.movesLeft += 1;
        ev.push({ t: 'extra', side, moves: s.movesLeft, five: g.cells.size >= 5 });
      }
    }
    // v4: only the swap's own match (the first clear of a move) sets off a bomb next to it; a cascade never does.
    const { set, blasts } = expand(s.board, seed, !v4(s) || (direct && loop === 0) ? runs : null);
    for (const b of blasts) ev.push({ t: 'bomb', at: b.at, cells: b.cells });
    if (v6(s) && blasts.length) {
      // v6: the match charges as always; the blasted pieces go into the POT (the setter decides, `pick`), and nothing after
      // the blast charges anyone (the pieces falling in are dealt so they do not line up).
      const blasted = [...set].filter((i) => !seed.has(i));
      let gems = 0;
      for (const i of blasted) if (isGem(s.board[i])) gems++;
      collect(s, ev, side, seed, 'match', only, !(direct && loop === 0));
      collect(s, ev, null, new Set(blasted), 'blast');
      if (side != null && gems) { s.pot = { side, n: (s.pot ? s.pot.n : 0) + gems }; ev.push({ t: 'pot', side, n: s.pot.n }); }
      for (let n = 0; n < fives && s.winner == null; n++) heal(s, ev, side, FIVE_HEAL, 'five');
      gravity(s, ev, true);
      side = null;
      continue;
    }
    collect(s, ev, side, set, 'match', only, !(direct && loop === 0));
    for (let n = 0; n < fives && s.winner == null; n++) heal(s, ev, side, FIVE_HEAL, 'five');
    gravity(s, ev);
  }
}

/** Rows with the most Fire gems (ties: the lower row), for Scorch Row. */
function scorchRows(s, n) {
  const score = [];
  for (let r = 0; r < ROWS; r++) {
    let f = 0;
    for (let c = 0; c < COLS; c++) if (s.board[idx(r, c)].k === 'fire') f++;
    score.push({ r, f });
  }
  score.sort((a, b) => b.f - a.f || b.r - a.r);
  return score.slice(0, n).map((x) => x.r);
}

function fireSpecial(s, ev, side, mi) {
  const m = s.sides[side].mons[mi];
  const sp = specialOf(m.id, m.evo, s.rv || 1);
  const foe = 1 - side;
  m.energy = v6(s) ? Math.max(0, m.energy - costOf(m.id, s.rv || 1)) : 0;   // v6: what is past a full bar stays
  if (v4(s)) m.went = true;            // v4: once per turn (cleared by endTurn)
  ev.push({ t: 'special', side, mon: mi, id: m.id, evo: m.evo });
  let dmg = sp.dmg || 0;
  if (dmg && v6(s) && s.sides[side].chill) {
    // v6 Chill: this team's next attack does half damage.
    dmg = Math.ceil(dmg / 2);
    s.sides[side].chill = false;
    ev.push({ t: 'chilled', side, n: dmg });
  }
  if (dmg) damage(s, ev, foe, dmg, 'special');
  if (s.winner != null) return;
  if (sp.heal) heal(s, ev, side, sp.heal);
  if (sp.shield) {
    s.sides[side].shield += sp.shield;
    ev.push({ t: 'shield', side, n: sp.shield, shield: s.sides[side].shield });
  }
  if (sp.drain) {
    s.sides[foe].mons.forEach((fm, fi) => {
      const took = Math.min(fm.energy, sp.drain);
      fm.energy -= took;
      ev.push({ t: 'drain', side: foe, mon: fi, n: took, energy: fm.energy });
    });
  }
  if (sp.chill) {
    s.sides[foe].chill = true;
    ev.push({ t: 'chill', side: foe });
  }
  if (v6(s) && isBoardSpecial(sp)) {
    // v6: the player aims it (by quadrant) before it lands.
    s.wait = { t: 'aim', side, mon: mi };
    ev.push({ t: 'aimWait', side, mon: mi });
    return;
  }
  if (sp.freeze) {
    s.sides[foe].frozen = true;
    ev.push({ t: 'freeze', side: foe });
  }
  if (sp.curse) {
    const c = s.sides[foe].curse;
    c.tick = sp.curse.tick;
    c.left = Math.max(c.left, sp.curse.turns);
    ev.push({ t: 'curse', side: foe, left: c.left, tick: c.tick });
  }
  if (sp.chain) {
    const other = 1 - mi;
    if (s.sides[side].mons[other]) addEnergy(s, ev, side, other, sp.chain, BY_ID[s.sides[side].mons[other].id].el);
  }
  if (sp.rows) {
    const rows = scorchRows(s, sp.rows);
    const cells = [];
    for (const r of rows) for (let c = 0; c < COLS; c++) cells.push(idx(r, c));
    const { set, blasts } = specialArea(s, cells);
    ev.push({ t: 'rows', side, rows });
    for (const b of blasts) ev.push({ t: 'bomb', at: b.at, cells: b.cells });
    collect(s, ev, side, set, 'special');
    gravity(s, ev);
  }
  if (sp.col) {
    // Clear the column(s) with the most gems of the caster's element (ties: the leftmost).
    const el = BY_ID[m.id].el;
    const score = [];
    for (let c = 0; c < COLS; c++) { let f = 0; for (let r = 0; r < ROWS; r++) if (s.board[idx(r, c)].k === el) f++; score.push({ c, f }); }
    score.sort((a, b) => b.f - a.f || a.c - b.c);
    const cols = score.slice(0, sp.col).map((x) => x.c);
    const cells = [];
    for (const c of cols) for (let r = 0; r < ROWS; r++) cells.push(idx(r, c));
    const { set, blasts } = specialArea(s, cells);
    ev.push({ t: 'cols', side, cols });
    for (const b of blasts) ev.push({ t: 'bomb', at: b.at, cells: b.cells });
    collect(s, ev, side, set, 'special');
    gravity(s, ev);
  }
  if (sp.block) {
    // Blast the n x n block holding the most gems of the caster's element (ties: top-left first).
    const el = BY_ID[m.id].el, n = sp.block;
    let best = null;
    for (let r = 0; r + n <= ROWS; r++) for (let c = 0; c + n <= COLS; c++) {
      let f = 0;
      for (let dr = 0; dr < n; dr++) for (let dc = 0; dc < n; dc++) if (s.board[idx(r + dr, c + dc)].k === el) f++;
      if (!best || f > best.f) best = { r, c, f };
    }
    const cells = [];
    for (let dr = 0; dr < n; dr++) for (let dc = 0; dc < n; dc++) cells.push(idx(best.r + dr, best.c + dc));
    const { set, blasts } = specialArea(s, cells);
    ev.push({ t: 'block', side, cells });
    for (const b of blasts) ev.push({ t: 'bomb', at: b.at, cells: b.cells });
    collect(s, ev, side, set, 'special');
    gravity(s, ev);
  }
  if (sp.convert) {
    const cand = [];
    for (let i = 0; i < N; i++) if (isGem(s.board[i]) && s.board[i].k !== 'leaf') cand.push(i);
    const cells = [];
    for (let n = 0; n < sp.convert && cand.length; n++) {
      const j = Math.floor(rand(s) * cand.length);
      cells.push(cand.splice(j, 1)[0]);
    }
    for (const i of cells) s.board[i] = { id: s.board[i].id, k: 'leaf' };
    ev.push({ t: 'convert', side, cells, k: 'leaf', board: s.board.map((t) => ({ ...t })) });
  }
}

/** v6: a board attack lands in quadrant `q` (the exact spot inside it is the match's RNG). What it clears, and the chain
 *  after it, charges ONLY the partner. */
function aimEffect(s, ev, side, mi, q) {
  const m = s.sides[side].mons[mi];
  const sp = specialOf(m.id, m.evo, s.rv || 1);
  const partner = 1 - mi;
  const pm = s.sides[side].mons[partner];
  const pel = pm ? BY_ID[pm.id].el : 'leaf';
  const choose = (arr, n) => { const a = arr.slice(), out = []; while (out.length < n && a.length) out.push(a.splice(Math.floor(rand(s) * a.length), 1)[0]); return out; };
  const land = (cells, extra) => {
    const { set } = specialArea(s, cells);
    ev.push({ side, q, ...extra });
    collect(s, ev, side, set, 'special', partner);
    gravity(s, ev);
    settle(s, ev, side, false, partner);
  };
  if (sp.rows) {
    const rows = choose(quadRows(q), sp.rows).sort((a, b) => a - b);
    const cells = []; for (const r of rows) for (let c = 0; c < COLS; c++) cells.push(idx(r, c));
    land(cells, { t: 'rows', rows });
  } else if (sp.col) {
    const cols = choose(quadCols(q), sp.col).sort((a, b) => a - b);
    const cells = []; for (const c of cols) for (let r = 0; r < ROWS; r++) cells.push(idx(r, c));
    land(cells, { t: 'cols', cols });
  } else if (sp.block) {
    const n = sp.block, rs = quadRows(q), cs = quadCols(q);
    const r0 = rs[0] + Math.floor(rand(s) * Math.max(1, rs.length - n + 1));
    const c0 = cs[0] + Math.floor(rand(s) * Math.max(1, cs.length - n + 1));
    const cells = [];
    for (let dr = 0; dr < n; dr++) for (let dc = 0; dc < n; dc++) if (r0 + dr < ROWS && c0 + dc < COLS) cells.push(idx(r0 + dr, c0 + dc));
    land(cells, { t: 'block', cells });
  } else if (sp.convert) {
    const k = pel === 'all' ? 'leaf' : pel;
    const ok = (i) => isGem(s.board[i]) && s.board[i].k !== k;
    let cells = choose(quadCells(q).filter(ok), sp.convert);
    if (cells.length < sp.convert) {
      const rest = []; for (let i = 0; i < N; i++) if (ok(i) && !cells.includes(i)) rest.push(i);
      cells = cells.concat(choose(rest, sp.convert - cells.length));
    }
    for (const i of cells) s.board[i] = { id: s.board[i].id, k };
    ev.push({ t: 'convert', side, q, cells, k, board: s.board.map((t) => ({ ...t })) });
    settle(s, ev, side, false, partner);
  }
}

/** v6: after a move (or a decision), fire what is full, then ask for what must be decided, then end the move. */
function proceed(s, ev, side) {
  if (s.winner != null) { delete s.wait; delete s.pot; return; }
  for (let loop = 0; loop < MAX_LOOPS && s.winner == null && !s.wait; loop++) {
    let fired = false;
    const mons = s.sides[side].mons;
    for (let mi = 0; mi < mons.length; mi++) {
      const m = mons[mi];
      if (m.energy >= costOf(m.id, s.rv || 1) && !m.went) {
        fireSpecial(s, ev, side, mi);
        fired = true;
        break;
      }
    }
    if (!fired) break;
  }
  if (s.winner != null) { delete s.wait; delete s.pot; return; }
  if (s.wait) return;
  if (s.pot && s.pot.side === side) {
    s.wait = { t: 'pick', side, n: s.pot.n };
    ev.push({ t: 'pickWait', side, n: s.pot.n });
    return;
  }
  delete s.pot;
  afterMove(s, ev, side);
}

/** Full bars fire (in seat order), the board settles, repeat until nothing more fires. */
function firePending(s, ev, side) {
  for (let loop = 0; loop < MAX_LOOPS && s.winner == null; loop++) {
    let fired = false;
    s.sides[side].mons.forEach((m, mi) => {
      if (s.winner != null) return;
      if (m.energy >= costOf(m.id, s.rv || 1) && !(v4(s) && m.went)) {
        fireSpecial(s, ev, side, mi);
        fired = true;
        if (s.winner == null) settle(s, ev, side);
      }
    });
    if (!fired) return;
  }
}

function evolve(s, ev, side, mi) {
  const sd = s.sides[side];
  sd.mons[mi].evo = true;
  sd.berries = 0;
  ev.push({ t: 'evolve', side, mon: mi, id: sd.mons[mi].id, hp: sd.hp, maxHp: sd.maxHp });
}

/** Four berries: the mover MAY now evolve one monster, as a move (the reference: tap the monster;
 *  it costs a move, and with no move left it waits for their next turn). Nothing is automatic. */
function checkBerries(s, ev, side) {
  const sd = s.sides[side];
  if (sd.berries < BERRIES_TO_EVOLVE) sd.ready = false;
  if (sd.berries >= BERRIES_TO_EVOLVE && sd.mons.some((m) => !m.evo) && !sd.ready) {
    sd.ready = true;
    ev.push({ t: 'evolveReady', side });
  }
}

/** Who may evolve right now: [mon index] (the mover, 4 berries, a move left, not yet evolved). */
export function evolveOptions(state) {
  const sd = state.sides[state.turn];
  if (state.winner != null || state.wait || state.movesLeft <= 0 || sd.berries < BERRIES_TO_EVOLVE) return [];
  return sd.mons.map((m, i) => (m.evo ? -1 : i)).filter((i) => i >= 0);
}

/** No legal move left: the tiles are reshuffled (same tiles, new places) until there is one. */
function ensureMove(s, ev) {
  if (legalMoves(s).length) return;
  for (let tries = 0; tries < 60; tries++) {
    const tiles = s.board.slice();
    for (let i = tiles.length - 1; i > 0; i--) {
      const j = Math.floor(rand(s) * (i + 1));
      const t = tiles[i]; tiles[i] = tiles[j]; tiles[j] = t;
    }
    s.board = tiles;
    if (!findRuns(s.board).length && legalMoves(s).length) {
      ev.push({ t: 'shuffle', board: s.board.map((t) => ({ ...t })) });
      return;
    }
  }
  // Practically unreachable: a fresh gem board.
  fillFresh(s);
  ev.push({ t: 'shuffle', board: s.board.map((t) => ({ ...t })) });
}

/** The end of a turn: bombs tick; one at 0 blows its row and column and hurts the side whose
 *  turn just ended. Then the other side's turn starts (a curse bites, a freeze takes a move). */
function endTurn(s, ev) {
  const ended = s.turn;
  const ticks = [];
  for (let i = 0; i < N; i++) {
    const t = s.board[i];
    if (t && t.k === 'bomb' && !v6(s)) { t.n -= 1; ticks.push({ id: t.id, at: i, n: t.n }); }   // v6: no timer
  }
  if (ticks.length) ev.push({ t: 'tick', bombs: ticks });
  const zero = ticks.filter((x) => x.n <= 0).map((x) => x.at);
  if (zero.length) {
    const { set, blasts } = expand(s.board, zero, null);
    for (const b of blasts) ev.push({ t: 'bomb', at: b.at, cells: b.cells, boom: zero.includes(b.at) });
    for (let k = 0; k < zero.length; k++) damage(s, ev, ended, BOMB_DAMAGE, 'bomb');
    collect(s, ev, null, set, 'boom');
    gravity(s, ev);
    settle(s, ev, null);
    if (s.winner != null) return;
  }
  for (const m of s.sides[ended].mons) delete m.went;
  const next = 1 - ended;
  const sd = s.sides[next];
  s.turn = next;
  s.movesLeft = sd.frozen ? 1 : MOVES_PER_TURN;
  if (v7(s) && next !== s.first && sd.turns === 0) s.movesLeft += 1;   // v7: the second side's first turn has 3 moves
  const frozen = sd.frozen;
  sd.frozen = false;
  s.extraUsed = false;
  s.turnNo += 1;
  if (s.turnNo === 2 * SUDDEN_DEATH + 1) ev.push({ t: 'suddenDeath' });
  sd.turns += 1;
  ev.push({ t: 'turn', side: next, moves: s.movesLeft, frozen });
  if (sd.curse.left > 0) {
    sd.curse.left -= 1;
    ev.push({ t: 'curseTick', side: next, left: sd.curse.left });
    damage(s, ev, next, sd.curse.tick, 'curse');
  }
  // v6 (2026-12-03, Matt: "Stored attacks - the ones that don't attack because that monster already attacked that turn - should
  // activate as soon as it's your turn. not wait until after you've made a move"): a bar still full from last turn fires now.
  if (v6(s) && s.winner == null) {
    for (let mi = 0; mi < sd.mons.length && s.winner == null && !s.wait; mi++) {
      const m = sd.mons[mi];
      if (m.energy >= costOf(m.id, s.rv || 1) && !m.went) fireSpecial(s, ev, next, mi);
    }
  }
}

function afterMove(s, ev, side) {
  if (s.winner != null) return;
  checkBerries(s, ev, side);
  ensureMove(s, ev);
  if (s.movesLeft <= 0) {
    endTurn(s, ev);
    if (s.winner == null) ensureMove(s, ev);
  }
}

// --- the one entry point ---------------------------------------------------------------------------
export function apply(state, move) {
  const refuse = (error) => ({ ok: false, error, state, events: [] });
  if (!state || !move) return refuse('bad-move');
  if (state.winner != null) return refuse('over');
  if (move.side != null && move.side !== state.turn) return refuse('not-your-turn');
  const s = clone(state);
  const ev = [];
  const side = s.turn;

  // v6: a decision is owed before anything else.
  if (s.wait) {
    const w = s.wait;
    if (move.type !== w.t) return refuse('waiting');
    if (w.t === 'aim') {
      const q = move.q | 0;
      if (!(q >= 0 && q <= 3)) return refuse('bad-move');
      delete s.wait;
      aimEffect(s, ev, side, w.mon, q);
    } else {
      const to = move.to;
      const sd = s.sides[side];
      if (!(to === 'b' || (to === 0 || to === 1) && sd.mons[to])) return refuse('bad-move');
      delete s.wait;
      const n0 = s.pot ? s.pot.n : w.n;
      delete s.pot;
      ev.push({ t: 'pick', side, to, n: n0 });
      if (to === 'b') {
        sd.berries = Math.min(BERRIES_TO_EVOLVE, sd.berries + PICK_BERRIES);
        ev.push({ t: 'berry', side, n: PICK_BERRIES, berries: sd.berries });
      } else {
        const m = sd.mons[to], el = BY_ID[m.id].el;
        const room = v7(s) ? costOf(m.id, s.rv || 1) : Infinity;   // v7: a bomb fills one bar at most
        const n = Math.min(n0, el === 'all' ? room * 2 : room);
        if (el === 'all') { m.part += n; const g = Math.floor(m.part / 2); m.part %= 2; if (g) addEnergy(s, ev, side, to, g, 'all'); }
        else addEnergy(s, ev, side, to, n, el);
      }
    }
    proceed(s, ev, side);
    return { ok: true, state: s, events: ev };
  }

  if (move.type === 'buy') {
    // v6 berry shop: 2 berries = a 5 shield or a 5 heal. Costs no move.
    const sd = s.sides[side];
    if (!v6(s) || sd.berries < SHOP_COST || !['shield', 'heal'].includes(move.item)) return refuse('no-buy');
    sd.berries -= SHOP_COST;
    ev.push({ t: 'buy', side, item: move.item, berries: sd.berries });
    if (move.item === 'shield') { sd.shield += SHOP_N; ev.push({ t: 'shield', side, n: SHOP_N, shield: sd.shield }); }
    else heal(s, ev, side, SHOP_N, 'shop');
    if (sd.berries < BERRIES_TO_EVOLVE) sd.ready = false;
    return { ok: true, state: s, events: ev };
  }

  if (move.type === 'evolve') {
    // Evolving is a MOVE: it spends one (the reference: no swap, a move gone, berries back to 0).
    const mi = move.mon;
    if (!evolveOptions(s).includes(mi)) return refuse('no-evolve');
    s.movesLeft -= 1;
    s.moveNo += 1;
    s.sides[side].ready = false;
    evolve(s, ev, side, mi);
    afterMove(s, ev, side);
    return { ok: true, state: s, events: ev };
  }

  if (move.type === 'pass') {
    // The turn timer ran out: the moves left are lost. A pending evolution takes the first
    // monster still to evolve (the player never chose, so nothing is lost by choosing for them).
    ev.push({ t: 'pass', side });
    endTurn(s, ev);
    if (s.winner == null) ensureMove(s, ev);
    return { ok: true, state: s, events: ev };
  }

  if (move.type !== 'swap') return refuse('bad-move');
  const { a, b } = move;
  if (!adjacent(a, b)) return refuse('not-adjacent');
  swapCells(s.board, a, b);
  // ANY adjacent swap is a move, a line or not (the reference allows it; Matt, 2026-10-24): the
  // tiles stay swapped and the move is spent.
  s.movesLeft -= 1;
  s.moveNo += 1;
  ev.push({ t: 'swap', side, a, b, ids: [s.board[b].id, s.board[a].id] });
  settle(s, ev, side, true);
  if (v6(s)) { proceed(s, ev, side); return { ok: true, state: s, events: ev }; }
  firePending(s, ev, side);
  afterMove(s, ev, side);
  return { ok: true, state: s, events: ev };
}

// EVENTS (in order of appearance; every one is plain JSON):
//   swap {side,a,b,ids}  clear {cells,ids,cause}  bomb {at,cells,boom?}  energy {side,mon,n,k,energy}
//   berry {side,n,berries}  extra {side,moves}  fall {moves,spawns,board}  special {side,mon,id,evo}
//   damage {side,n,absorbed,hp,shield,cause}  heal {side,n,capped,hp}  shield {side,n,shield}
//   drain {side,mon,n,energy}  freeze {side}  curse {side,left,tick}  rows {side,rows}
//   convert {side,cells,k,board}  cols {side,cols}  block {side,cells}  evolveReady {side}  evolve {side,mon,id,hp,maxHp}
//   tick {bombs:[{id,at,n}]}  turn {side,moves,frozen}  curseTick {side,left}  shuffle {board}
//   pass {side}  win {side}
// v4 state: a monster that fired this turn carries `went: true` until its side's turn ends.
