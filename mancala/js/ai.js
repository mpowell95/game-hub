// ai.js - Mancala bot. Minimax with alpha-beta over the pure engine.
//
// Levels map to the hub's shared tiers:
//   1 Beginner     shallow and noisy: mostly greedy, sometimes random (seeded, see seededRand)
//   2 Intermediate fixed depth 5 search
//   3 Pro          iterative deepening under a NODE budget
//
// Extra turns keep the same player to move, so the search flips maximizer only
// when the turn actually passes. Extra-turn chains do not consume depth, which
// would explode a fixed-depth search; the Pro tier instead deepens iteratively
// and stops at its node budget, keeping the last depth it finished.
//
// DETERMINISTIC (2026-10-29, second pass, docs/INTEGRITY-CHECKS-SPEC.md): both searches used to stop
// on the WALL CLOCK (Pro 380 ms, Intermediate 150 ms), so the same position could get a different
// move on a second try: quit before the computer's move was saved, resume, and it might play
// something else. A node budget searches exactly the same tree every time, on every phone. PRO_NODES
// is what Pro reached in 380 ms on a fast machine (median ~630k), so it is not weaker; on a slow
// phone a move simply takes longer (measured in mancala/CLAUDE.md, "The computer is deterministic").

import { applyMove, legalMoves, storeOf, P1 } from './game.js';

const PRO_NODES = 640000;          // the Pro search's budget (was PRO_MS = 380 of wall time)
const INTERMEDIATE_NODES = 400000; // depth 5 always finishes inside it (max seen ~60k): a safety net only
const INTERMEDIATE_DEPTH = 5;
const ABORT = Symbol('abort');

/** Store difference from `me`'s point of view, plus a small in-hand bonus. */
function evaluate(state, me) {
  const opp = me === P1 ? 1 : 0;
  const myPits = me === P1 ? [0, 1, 2, 3, 4, 5] : [7, 8, 9, 10, 11, 12];
  const opPits = me === P1 ? [7, 8, 9, 10, 11, 12] : [0, 1, 2, 3, 4, 5];
  let side = 0;
  for (const p of myPits) side += state.pits[p];
  for (const p of opPits) side -= state.pits[p];
  return (state.pits[storeOf(me)] - state.pits[storeOf(opp)]) * 4 + side;
}

/** Try likely-strong moves first so alpha-beta prunes more. */
function orderMoves(state) {
  const moves = legalMoves(state);
  const myStore = storeOf(state.turn);
  return moves.slice().sort((a, b) => {
    const exactA = state.pits[a] === myStore - a ? 1 : 0;   // lands in own store
    const exactB = state.pits[b] === myStore - b ? 1 : 0;
    if (exactA !== exactB) return exactB - exactA;
    return state.pits[b] - state.pits[a];
  });
}

/** Alpha-beta. `ctx.budget` (nodes) aborts the whole subtree via ABORT once spent. */
function search(state, depth, alpha, beta, me, ctx) {
  if (ctx.budget) {
    ctx.nodes = (ctx.nodes + 1) | 0;
    if (ctx.nodes > ctx.budget) return ABORT;
  }
  if (state.over) {
    const opp = me === P1 ? 1 : 0;
    return (state.pits[storeOf(me)] - state.pits[storeOf(opp)]) * 1000;
  }
  if (depth <= 0) return evaluate(state, me);

  const moves = orderMoves(state);
  const maximizing = state.turn === me;
  let best = maximizing ? -Infinity : Infinity;
  for (const m of moves) {
    const r = applyMove(state, m);
    if (!r) continue;
    const d = r.state.turn === state.turn ? depth : depth - 1;
    const v = search(r.state, d, alpha, beta, me, ctx);
    if (v === ABORT) return ABORT;
    if (maximizing) {
      if (v > best) best = v;
      if (best > alpha) alpha = best;
    } else {
      if (v < best) best = v;
      if (best < beta) beta = best;
    }
    if (alpha >= beta) break;
  }
  return best === -Infinity || best === Infinity ? evaluate(state, me) : best;
}

/** Root search at one depth. Returns { move, value, all: [[move, value]] } or null when aborted. */
function bestAtDepth(state, depth, ctx) {
  const me = state.turn;
  let best = null;
  let bestV = -Infinity;
  const all = [];
  for (const m of orderMoves(state)) {
    const r = applyMove(state, m);
    if (!r) continue;
    const d = r.state.turn === me ? depth : depth - 1;
    const v = search(r.state, d, -Infinity, Infinity, me, ctx);
    if (v === ABORT) return null;
    all.push([m, v]);
    if (best === null || v > bestV) { bestV = v; best = m; }
  }
  return best === null ? null : { move: best, value: bestV, all };
}

// VARIED PLAY (Matt, 2026-12-22): Intermediate and Pro always answered the same way, so one memorised 11-tap game beat
// Pro every time. Two changes, both only in the opening (fewer than OPENING stones in the two stores):
// 1. They pick among the moves about as good as the best (every root move is searched with a full window, so its value is
//    exact). `rand` is seeded by the game's own seed and the position: a resume gets the same move, a new game may not.
// 2. `avoid` ({ positionKey: [pits] }, kept by ui.js from the games this level LOST on this phone): a move that led to a
//    loss is not played again from that position while another one no worse than AVOID_COST is there.
// After the opening, and with neither argument, it is the single best move, as before.
export const OPENING = 16;
const NEAR_BEST = 4;     // evaluate() units: 4 = one stone in the store
const AVOID_COST = 16;
export const positionKey = (state, level) => `${level}|${state.turn}|${state.pits.join(',')}`;
export const inOpening = (state) => state.pits[6] + state.pits[13] < OPENING;
function varied(r, state, level, rand, avoid) {
  if (!inOpening(state)) return r.move;
  const lost = (avoid && avoid[positionKey(state, level)]) || [];
  let all = r.all.filter(([m, v]) => !lost.includes(m) && v >= r.value - AVOID_COST);
  if (!all.length) all = r.all;
  const top = Math.max(...all.map(([, v]) => v));
  const near = all.filter(([, v]) => v >= top - (rand ? NEAR_BEST : 0));
  return near[rand ? Math.floor(rand() * near.length) : 0][0];
}

/**
 * Pick a pit for the current player. `level` is 1..3.
 * `rand` (seeded, see seededRand) drives Beginner's wobble and the choice among near-equal moves above it;
 * `avoid` = opening moves this level already lost with.
 */
export function chooseMove(state, level, rand = null, avoid = null) {
  const moves = legalMoves(state);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];

  // Beginner: 40% of turns pick at random, otherwise a very shallow search.
  // `rand` is seeded by the UI (see `seededRand`), so a quit and resume on the same position
  // makes the SAME choice instead of re-rolling it (2026-10-29).
  if (level <= 1) {
    if (!rand) rand = Math.random;
    if (rand() < 0.4) return moves[Math.floor(rand() * moves.length)];
    const r = bestAtDepth(state, 2, {});
    return r ? r.move : moves[0];
  }

  if (level === 2) {
    const r = bestAtDepth(state, INTERMEDIATE_DEPTH, { budget: INTERMEDIATE_NODES, nodes: 0 });
    if (r) return varied(r, state, level, rand, avoid);
    const g = bestAtDepth(state, 2, {});
    return g ? g.move : moves[0];
  }

  // Pro: deepen until the node budget runs out; keep the last finished depth.
  const ctx = { budget: PRO_NODES, nodes: 0 };
  let pick = null;
  for (let depth = 3; depth <= 13; depth++) {
    const r = bestAtDepth(state, depth, ctx);
    if (!r) break;                 // budget spent mid-depth: discard partial result
    pick = r;
  }
  if (pick != null) return varied(pick, state, level, rand, avoid);
  const fallback = bestAtDepth(state, 3, {});
  return fallback ? fallback.move : moves[0];
}

/** A random source that is a pure function of (game seed, position): the same position in the same
 *  game always draws the same numbers, so killing the app before the computer moves and resuming
 *  cannot re-roll its choice. A NEW game has a new seed. */
export function seededRand(seed, state) {
  let h = 2166136261 ^ (Number(seed) >>> 0);
  const key = `${state.turn}|${state.pits.join(',')}`;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export default { chooseMove, seededRand, positionKey, inOpening };
