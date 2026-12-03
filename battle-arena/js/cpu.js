// battle-arena/js/cpu.js - the computer. Pure: (state, level, rand) -> move. No DOM, no clock.
//   easy   any legal swap
//   medium the best single swap by what it clears at once: energy to its monsters (more as a bar
//          nears full, a lot for one that fills), berries, a 4-match's extra move, bombs defused
//   hard   plans its whole turn (evolving included) on many GUESSED falls, scores where each plan
//          leaves both teams, and marks down what the other side could do next (2026-11-22)
// `rand` is the caller's (the UI's Math.random, the soak's seeded one); the match's own RNG is
// never touched, so the computer cannot change the board it is thinking about.
import { apply, legalMoves, previewSwap, evolveOptions, quadCells, SHOP_COST } from './engine.js';
import { BY_ID, specialOf, costOf, BERRIES_TO_EVOLVE } from './monsters.js';

export const LEVELS = ['easy', 'medium', 'hard'];
/** Hard's search (2026-11-22, Matt: "So fix the difficulty"; it beat Medium only 59%). The falls are guessed, so the size of
 *  the guess sample matters most: 2 guesses beat Medium 59%, 6 72%, 12 77%. Measured over 400 matches each (Medium both
 *  sides swapped): GUESSES 12, FIRST 5, SECOND 2, REPLY 2 = 77% at ~76 ms a move on a laptop. */
const HARD_GUESSES = 12, HARD_FIRST = 5, HARD_SECOND = 2, HARD_REPLY = 2;
/** How much of the other side's best next move Hard counts against a plan (0 = ignore it: 65% instead of 77%). */
const HARD_REPLY_WEIGHT = 0.8;
/** On the screen Hard thinks at most ~HARD_BUDGET_MS (then finishes the round it is in), but never fewer than HARD_MIN_ROUNDS
 *  guesses (2026-11-23: a phone 4-6x slower than a laptop froze 1.5-3 s on the full 12). */
export const HARD_BUDGET_MS = 300;
const HARD_MIN_ROUNDS = 3;

/** What a special is worth, roughly in HP. */
function specialValue(id, evo, rv) {
  const sp = specialOf(id, evo, rv || 1);
  return (sp.dmg || 0) + (sp.heal || 0) * 0.7 + (sp.shield || 0) * 0.7 + (sp.drain || 0) * 2
    + (sp.freeze ? 6 : 0) + (sp.chill ? 6 : 0) + (sp.chain || 0) * 2 + (sp.curse ? sp.curse.tick * sp.curse.turns : 0)
    + (sp.rows ? 4 * sp.rows : 0) + (sp.convert ? sp.convert : 0);
}

/** What each of `side`'s monsters would gain from cleared `counts` (the engine's charge rule, per rules version: from v3 two
 *  monsters of one element SHARE the gems, the fuller one first). Rainbit gains 1 per 2 gems of any element. */
function gainsFor(state, side, counts, total) {
  const mons = state.sides[side].mons, rv = state.rv || 1;
  const gains = mons.map((m) => { const el = BY_ID[m.id].el; return el === 'all' ? Math.floor((m.part + total) / 2) : (counts[el] || 0); });
  if (rv >= 3) {
    for (const el of Object.keys(counts)) {
      const same = mons.map((m, mi) => ({ m, mi })).filter((x) => BY_ID[x.m.id].el === el);
      if (same.length < 2) continue;
      same.sort((a, b) => b.m.energy / costOf(b.m.id, rv) - a.m.energy / costOf(a.m.id, rv) || a.mi - b.mi);
      let left = counts[el];
      for (const x of same) { const g = Math.min(left, Math.max(0, costOf(x.m.id, rv) - x.m.energy)); gains[x.mi] = g; left -= g; }
    }
  }
  return gains;
}

/** Medium's eye: the first step of a swap, scored for `side`. */
export function scorePreview(state, side, p) {
  if (!p) return -Infinity;
  const sd = state.sides[side];
  let score = 0;
  const total = Object.values(p.counts).reduce((a, b) => a + b, 0);
  const gains = gainsFor(state, side, p.counts, total);
  for (const [mi, m] of sd.mons.entries()) {
    const gain = gains[mi];
    if (!gain) continue;
    const cost = costOf(m.id, state.rv || 1);
    score += gain * (1 + 2 * (m.energy / cost));
    if (m.energy + gain >= cost && !m.went) score += 8 + specialValue(m.id, m.evo, state.rv);   // v4: once a turn
  }
  if (p.berries && sd.mons.some((m) => !m.evo)) {
    score += p.berries * (sd.berries + p.berries >= BERRIES_TO_EVOLVE ? 7 : 2.5);
  }
  if (p.maxRun >= 4) score += 7;
  for (const n of p.bombs) score += 2 + Math.max(0, 4 - n);
  score += p.size * 0.15;
  return score;
}

function bestPreview(state, side) {
  let best = -Infinity;
  for (const m of legalMoves(state)) {
    const v = scorePreview(state, side, previewSwap(state, m.a, m.b));
    if (v > best) best = v;
  }
  return best;
}

/** Which monster to evolve: the one closer to a full bar. */
export function chooseEvolve(state, side) {
  const mons = state.sides[side].mons;
  let best = -1, bestFill = -1;
  mons.forEach((m, i) => {
    if (m.evo) return;
    const f = m.energy / costOf(m.id, state.rv || 1);
    if (f > bestFill) { bestFill = f; best = i; }
  });
  return best;
}

/** v6: a decision the engine is waiting for (`state.wait`): where a board attack lands, or who gets a bomb's pieces. */
export function decideWait(state, level = 'medium', rand = Math.random) {
  const w = state.wait, sd = state.sides[w.side];
  if (w.t === 'aim') {
    if (level === 'easy') return { type: 'aim', q: Math.floor(rand() * 4) };
    const partner = sd.mons[1 - w.mon], pel = partner ? BY_ID[partner.id].el : null;
    const sp = specialOf(sd.mons[w.mon].id, sd.mons[w.mon].evo, state.rv || 1);
    let best = 0, bestV = -Infinity;
    for (let q = 0; q < 4; q++) {
      const cells = quadCells(q);
      // A convert wants pieces to turn (not already the partner's colour); a clear wants the partner's colour.
      const v = cells.filter((i) => state.board[i] && (sp.convert ? state.board[i].k !== pel : (pel === 'all' ? true : state.board[i].k === pel))).length + rand() * 0.5;
      if (v > bestV) { bestV = v; best = q; }
    }
    return { type: 'aim', q: best };
  }
  const n = w.n | 0;
  if (level === 'easy') { const r = rand(); return { type: 'pick', to: r < 0.34 ? 'b' : r < 0.67 ? 0 : 1 }; }
  let best = 'b';
  let bestV = sd.mons.some((m) => !m.evo) ? (sd.berries + 2 >= BERRIES_TO_EVOLVE ? 7 : 3.5) : 2.5;
  sd.mons.forEach((m, mi) => {
    const cost = costOf(m.id, state.rv || 1), room = Math.max(0, 2 * cost - m.energy);
    const gain = BY_ID[m.id].el === 'all' ? Math.floor(Math.min(n, room * 2) / 2) : Math.min(n, room);
    const v = gain * (1 + m.energy / cost) + (m.energy < cost && m.energy + gain >= cost ? 8 : 0) + rand() * 0.1;
    if (v > bestV) { bestV = v; best = mi; }
  });
  return { type: 'pick', to: best };
}

/** v6: apply a move, then settle every decision it asks for the quick way (the computer's look-ahead). */
function applyAuto(st, mv, rand) {
  let r = apply(st, mv);
  for (let k = 0; k < 8 && r.ok && r.state.wait && r.state.winner == null; k++) {
    const nx = apply(r.state, decideWait(r.state, 'medium', rand));
    if (!nx.ok) break;
    r = nx;
  }
  return r;
}

/** v6 berry shop: Medium and Hard spend 2 berries when they would do nothing else (both evolved), or to stay alive. */
function shopMove(state, level) {
  if ((state.rv || 1) < 6 || level === 'easy' || state.wait) return null;
  const sd = state.sides[state.turn];
  if (sd.berries < SHOP_COST) return null;
  const allEvo = sd.mons.every((m) => m.evo);
  if (!allEvo && !(sd.hp <= 20 && sd.berries < BERRIES_TO_EVOLVE)) return null;
  const healOK = state.turnNo <= 40 && sd.hp <= sd.maxHp - 5;
  return { type: 'buy', item: healOK ? 'heal' : 'shield' };
}

export function chooseMove(state, level, rand = Math.random, opts = {}) {
  const side = state.turn;
  if (state.wait) return decideWait(state, level, rand);
  const buy = shopMove(state, level);
  if (buy) return buy;
  if (level === 'hard') {
    const mv = hardMove(state, side, rand, opts);
    if (mv) return mv;
  }
  // Evolving costs a move; Easy and Medium take it when they can (Easy only half the time). Hard weighs it like any move.
  const evo = evolveOptions(state);
  if (evo.length && (level !== 'easy' || rand() < 0.5)) return { type: 'evolve', mon: chooseEvolve(state, side) };
  const moves = legalMoves(state);
  if (!moves.length) return null;
  const swap = (m) => ({ type: 'swap', a: m.a, b: m.b });
  if (level === 'easy') return swap(moves[Math.floor(rand() * moves.length)]);

  let best = null, bestV = -Infinity;
  for (const m of moves) {
    let v = scorePreview(state, side, previewSwap(state, m.a, m.b));
    v += rand() * 0.5;          // break ties without always picking the top-left swap
    if (v > bestV) { bestV = v; best = m; }
  }
  return swap(best || moves[0]);
}

// --- HARD ---------------------------------------------------------------------------------------------------
// NO PEEKING (2026-11-14, Matt: "are you just calculating it so the robot gets luckier than me?"): every look ahead runs on
// GUESSED falls (a seed drawn from `rand`, never the match's own), so it sees the board exactly as the player does. It plays
// better FAIRLY (2026-11-22) by guessing many times and planning the whole turn: its best first moves (Medium's eye, plus
// evolving), each on HARD_GUESSES guessed boards, then its best follow-ups, scored by where the turn leaves both teams minus
// the other side's best reply.

/** Where `side` stands, roughly in HP: HP, shield, each bar's progress toward its special, an evolution, berries, a curse. */
function sideValue(st, side) {
  const sd = st.sides[side], rv = st.rv || 1;
  let v = sd.hp + sd.shield * 0.7;
  for (const m of sd.mons) {
    const cost = costOf(m.id, rv), f = Math.min(1, m.energy / cost), val = specialValue(m.id, m.evo, rv);
    v += val * (m.energy >= cost ? 0.85 : 0.6 * f * f + 0.1 * f);
    if (m.evo) v += 0.35 * (specialValue(m.id, true, rv) - specialValue(m.id, false, rv)) + 4;
  }
  if (sd.mons.some((m) => !m.evo)) v += Math.min(sd.berries, BERRIES_TO_EVOLVE) * (sd.berries >= BERRIES_TO_EVOLVE ? 3 : 1.8);
  v -= sd.curse.left * sd.curse.tick;
  if (sd.frozen) v -= 6;
  if (sd.chill) v -= 5;
  return v;
}

function evalFor(st, side) {
  if (st.winner != null) return st.winner === side ? 1000 : -1000;
  return sideValue(st, side) - sideValue(st, 1 - side);
}

/** The same match on a guessed future: only the seed that decides the falls is replaced. */
const guessOf = (st, rand) => ({ ...st, rng: (Math.floor(rand() * 4294967296) >>> 0) || 1 });

/** `side`'s best `k` swaps by Medium's eye, plus every evolve on offer. */
function candidates(st, side, k) {
  const out = legalMoves(st).map((m) => ({ mv: { type: 'swap', a: m.a, b: m.b }, p: scorePreview(st, side, previewSwap(st, m.a, m.b)) }))
    .sort((x, y) => y.p - x.p).slice(0, k);
  for (const mi of evolveOptions(st)) out.push({ mv: { type: 'evolve', mon: mi } });
  return out;
}

/** What the side now on turn gains with its best move (its few best picks, each played on one guess). */
function replyGain(st, rand) {
  const opp = st.turn, base = evalFor(st, opp);
  let best = 0;
  for (const { mv } of candidates(st, opp, HARD_REPLY)) {
    const r = applyAuto(guessOf(st, rand), mv, rand);
    if (r.ok) best = Math.max(best, evalFor(r.state, opp) - base);
  }
  return best;
}

/** A position's worth to `side`: its turn over = the score minus the reply; still its turn = its best follow-up. */
function planValue(st, side, rand, depth) {
  if (st.winner != null) return evalFor(st, side);
  if (st.turn !== side) return evalFor(st, side) - HARD_REPLY_WEIGHT * replyGain(st, rand);
  if (depth >= 3) return evalFor(st, side);
  let best = -Infinity;
  for (const { mv } of candidates(st, side, HARD_SECOND)) {
    const r = applyAuto(guessOf(st, rand), mv, rand);
    if (r.ok) best = Math.max(best, planValue(r.state, side, rand, depth + 1));
  }
  return best === -Infinity ? evalFor(st, side) : best;
}

function hardMove(state, side, rand, opts = {}) {
  // Round by round (each round = one more guess for EVERY first move), so a cut leaves them all with the same number of guesses.
  // `opts.now` + `opts.until` = a time limit (the screen's: a slow phone must not freeze); without them (tests, the soak) it
  // always plays all HARD_GUESSES rounds, so the search stays pure. At least HARD_MIN_ROUNDS rounds run whatever the clock says.
  const cands = candidates(state, side, HARD_FIRST);
  const sum = cands.map(() => 0), n = cands.map(() => 0);
  for (let k = 0; k < HARD_GUESSES; k++) {
    cands.forEach(({ mv }, i) => {
      const r = applyAuto(guessOf(state, rand), mv, rand);
      if (r.ok) { sum[i] += planValue(r.state, side, rand, 1); n[i]++; }
    });
    if (k + 1 >= HARD_MIN_ROUNDS && opts.now && opts.until && opts.now() >= opts.until) break;
  }
  let best = null, bestV = -Infinity;
  cands.forEach(({ mv }, i) => {
    if (!n[i]) return;
    const v = sum[i] / n[i] + rand() * 0.01;   // ties: not always the first
    if (v > bestV) { bestV = v; best = mv; }
  });
  return best;
}

/** v6 team pick, one at a time (Matt, 2026-12-03: "Player locks in 1 monster, then the computer picks 1 monster, then the player,
 *  then the computer. you cannot choose a monster that's already been chosen."): ONE monster for the computer, not already picked
 *  and not of its first pick's element. Easy and Medium stick to the starters; Hard picks from everything the player has unlocked. */
/** Rules v7: each legal team's win % (Medium vs Medium against random teams, 300 games a team, sides and first mover swapped;
 *  2026-12-03). Hard picks its team from this (the playtest: "Hard picks its monsters at random"). +/- about 3 points of noise. */
export const PAIR_V7 = { 'cinderwing+frostling': 49.3, 'cinderwing+gloomite': 54, 'cinderwing+hexowl': 45, 'cinderwing+prismote': 55.7, 'cinderwing+stormhorn': 50, 'cinderwing+zapup': 50.3, 'driplet+cinderwing': 51.3, 'driplet+emberkit': 49.7, 'driplet+gloomite': 50.7, 'driplet+hexowl': 60, 'driplet+pebbleop': 54.3, 'driplet+prismote': 47, 'driplet+stormhorn': 53.3, 'driplet+zapup': 50.3, 'emberkit+frostling': 52, 'emberkit+gloomite': 51.3, 'emberkit+prismote': 50.7, 'emberkit+zapup': 50.7, 'frostling+gloomite': 47.3, 'frostling+prismote': 49.7, 'frostling+zapup': 44.7, 'gloomite+prismote': 40.3, 'gloomite+zapup': 50.3, 'hexowl+emberkit': 50.7, 'hexowl+frostling': 48, 'hexowl+pebbleop': 54, 'hexowl+prismote': 47, 'hexowl+stormhorn': 53.3, 'hexowl+zapup': 48.3, 'pebbleop+frostling': 48.7, 'pebbleop+gloomite': 49.7, 'pebbleop+prismote': 41.7, 'pebbleop+zapup': 47.7, 'sproutle+cinderwing': 51, 'sproutle+driplet': 47.3, 'sproutle+emberkit': 54, 'sproutle+frostling': 47.3, 'sproutle+gloomite': 48.3, 'sproutle+hexowl': 53.7, 'sproutle+pebbleop': 53.3, 'sproutle+prismote': 44.7, 'sproutle+stormhorn': 52.3, 'sproutle+zapup': 53, 'stormhorn+emberkit': 54.7, 'stormhorn+frostling': 52.7, 'stormhorn+gloomite': 48.7, 'stormhorn+pebbleop': 49.7, 'stormhorn+prismote': 40.7, 'thornpaw+cinderwing': 47.3, 'thornpaw+driplet': 53, 'thornpaw+emberkit': 50.7, 'thornpaw+frostling': 54.7, 'thornpaw+gloomite': 53.7, 'thornpaw+hexowl': 48, 'thornpaw+pebbleop': 48.7, 'thornpaw+prismote': 46.7, 'thornpaw+stormhorn': 42.3, 'thornpaw+zapup': 43, 'zapup+prismote': 51.7 };
const pairRate = (a, b) => PAIR_V7[a + '+' + b] ?? PAIR_V7[b + '+' + a] ?? 50;
export function chooseOne(level, unlocked, taken, mine = [], rand = Math.random, rv = 1) {
  const starters = unlocked.filter((id) => !BY_ID[id].unlock);
  const okEl = (id) => !mine.some((x) => BY_ID[x].el === BY_ID[id].el);
  let pool = (level === 'hard' ? unlocked : starters).filter((id) => !taken.includes(id) && okEl(id));
  if (!pool.length) pool = unlocked.filter((id) => !taken.includes(id) && okEl(id));
  if (!pool.length) pool = Object.keys(BY_ID).filter((id) => !taken.includes(id) && okEl(id));
  if (level === 'hard' && rv >= 7 && pool.length) {
    // v7: the best team it can still make. First pick: the monster with the best partner still on the board (not picked, not
    // its element); second pick: the best partner for its first. Ties broken at random.
    const free = (id, by) => !taken.includes(id) && id !== by && BY_ID[id].el !== BY_ID[by].el;
    const score = (id) => (mine.length ? pairRate(mine[0], id)
      : Math.max(0, ...pool.filter((p) => free(p, id)).map((p) => pairRate(id, p))));
    let best = null, bestV = -1;
    for (const id of pool) { const v = score(id) + rand() * 0.5; if (v > bestV) { bestV = v; best = id; } }
    return best;
  }
  return pool[Math.floor(rand() * pool.length)] || null;
}

/** The computer's draft: two different monsters, not the ones the player took. Easy and Medium
 *  stick to the starters; Hard drafts from everything the player has unlocked. */
export function chooseTeam(level, unlocked, taken, rand = Math.random) {
  const starters = unlocked.filter((id) => !BY_ID[id].unlock);
  let pool = (level === 'hard' ? unlocked : starters).filter((id) => !taken.includes(id));
  if (pool.length < 2) pool = unlocked.filter((id) => !taken.includes(id));
  if (pool.length < 2) pool = unlocked.slice();
  const out = [];
  while (out.length < 2 && pool.length) {
    const i = Math.floor(rand() * pool.length);
    const id = pool.splice(i, 1)[0];
    // Never two of one element (2026-11-14), unless nothing else is left.
    if (out.length && BY_ID[out[0]].el === BY_ID[id].el && pool.some((x) => BY_ID[x].el !== BY_ID[out[0]].el)) continue;
    out.push(id);
  }
  return out;
}
