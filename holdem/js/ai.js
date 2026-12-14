// ai.js - computer players. Pure; reads only what a real player at the table could see: its own
// two cards, the board, the pot, the bets and how many opponents are still in. It never looks at
// anyone else's hole cards or the deck (the state object has them, the bot does not read them).
//
// Strength is a Monte Carlo equity: deal the unseen cards at random a few hundred times and count
// how often this hand wins against that many random hands. Skill sets how many samples, how much
// noise sits on the estimate, how tight the calls are and how often it bluffs.

import { evaluate, legal, potTotal } from './engine.js';

// `commit` is the extra equity a bot wants before calling off most of its stack. It used to be
// 0.12 x skill, so Hard demanded ~90% equity to call an all-in and folded nearly everything to one:
// "all in every hand" beat one Hard computer 91% of the time (2026-10-10, King of Games ran a
// $25,000 bankroll to $50M that way). Now a better bot is LESS scared of a shove, as it should be,
// and Hard calls a shove on the price alone, a little looser than break-even (Matt: "over correct
// it"). holdem/js/test.js fails if shoving every hand beats a Hard computer again.
// 4 = Brutal: only ever used against a rigged player (see `peek` in decide()).
const SKILL = {
  1: { sims: 90, noise: 0.22, callMargin: -0.08, betRel: 1.55, raiseRel: 2.1, bluff: 0.03, looseCall: 0.22, commit: 0.08 },
  2: { sims: 220, noise: 0.08, callMargin: -0.02, betRel: 1.35, raiseRel: 1.8, bluff: 0.07, looseCall: 0.06, commit: 0.02 },
  3: { sims: 420, noise: 0.03, callMargin: -0.05, betRel: 1.25, raiseRel: 1.6, bluff: 0.12, looseCall: 0.0, commit: 0 },
  4: { sims: 500, noise: 0, callMargin: -0.08, betRel: 1.15, raiseRel: 1.45, bluff: 0.15, looseCall: 0.0, commit: 0 },
};

/** Share of the pot this hand wins against `nOpp` random hands, 0..1 (ties split). `known` is a
 *  list of opponents' actual hole cards, played as they are instead of at random (the rig). */
export function equity(hole, board, nOpp, sims, rand = Math.random, known = []) {
  const used = new Set([...hole, ...board, ...known.flat()]);
  const rest = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  const needBoard = 5 - board.length;
  let won = 0;
  for (let s = 0; s < sims; s++) {
    // partial Fisher-Yates: only as many cards as this sample needs
    const need = needBoard + nOpp * 2;
    for (let k = 0; k < need; k++) {
      const j = k + Math.floor(rand() * (rest.length - k));
      const t = rest[k]; rest[k] = rest[j]; rest[j] = t;
    }
    const full = board.concat(rest.slice(0, needBoard));
    const mine = evaluate(hole.concat(full));
    let best = true, ties = 1;
    for (const k of known) {
      const theirs = evaluate([k[0], k[1], ...full]);
      if (theirs > mine) { best = false; break; }
      if (theirs === mine) ties++;
    }
    for (let o = 0; best && o < nOpp; o++) {
      const b = needBoard + o * 2;
      const theirs = evaluate([rest[b], rest[b + 1], ...full]);
      if (theirs > mine) { best = false; break; }
      if (theirs === mine) ties++;
    }
    if (best) won += 1 / ties;
  }
  return won / sims;
}

// ---------------------------------------------------------------------------------------------
// READING BETS (2026-12-07, Matt: "we addressed this a month ago and you claimed to have fixed it").
// Until today every computer judged its hand against RANDOM cards, whatever the others had done: a
// river all-in was "an average hand", so a patient player who called along and shoved only with a
// strong hand was paid off again and again (King of Games: 8 wins in 15 games at the $10M table).
// Now Medium and Hard computers read each player's bets and calls this hand as a RANGE of hands
// (a big bet = a strong hand, a call = something worth calling with), and remember, per seat, how
// often that player bets big. Someone who shoves every hand gets called wide (their range is wide);
// someone who rarely bets big is believed. holdem/js/test.js and the private
// tools/test-holdem-strategies.mjs (many strategies, thousands of games) pin it.
// ---------------------------------------------------------------------------------------------

/** Pre-flop strength of two cards (the Chen formula, a standard rough ranking). Higher is better. */
export function chen(a, b) {
  const ra = a >> 2, rb = b >> 2;
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb);
  const pts = (r) => (r === 12 ? 10 : r === 11 ? 8 : r === 10 ? 7 : r === 9 ? 6 : (r + 2) / 2);
  if (hi === lo) return Math.max(5, pts(hi) * 2);
  let s = pts(hi);
  if ((a & 3) === (b & 3)) s += 2;
  const gap = hi - lo - 1;
  s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && hi < 10) s += 1;
  return s;
}

const B5 = 13 ** 5;
const DRAW = B5 + 6 * 13 ** 4;     // a flush or open-ended straight draw ranks like a middle pair

/** Post-flop strength of `two` on `board` (3-5 cards): the made hand, a draw counted as a pair. */
function strength(two, board) {
  const s = evaluate(two.concat(board));
  if (board.length >= 5 || s >= DRAW) return s;
  const all = two.concat(board);
  const sc = [0, 0, 0, 0];
  let mask = 0;
  for (const c of all) { sc[c & 3]++; mask |= 1 << (c >> 2); }
  for (let su = 0; su < 4; su++) if (sc[su] === 4 && ((two[0] & 3) === su || (two[1] & 3) === su)) return DRAW;
  const m = (mask << 1) | ((mask >> 12) & 1);            // bit 0 = the ace played low
  for (let lo = 0; lo <= 10; lo++) if (((m >> lo) & 0xf) === 0xf) return Math.max(s, DRAW - 1);
  return s;
}

/** What this table has seen of each seat (state.ai, saved with the game, never published): per
 *  seat, betting rounds played (`n`), rounds with a big bet or raise (`ag`), hands dealt (`h`) and
 *  hands where they put money in (`vp`). Updated each time a computer decides; the hand in progress
 *  is folded in when the next hand starts. */
const BIT = { preflop: 1, flop: 2, turn: 4, river: 8 };
const bits = (x) => (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
function seatMemory(state) {
  const h = state.hand;
  let M = state.ai;
  if (!M || typeof M !== 'object' || !M.s) M = state.ai = { h: -1, f: {}, s: {} };
  if (M.h !== state.handNo) {
    for (const [j, f] of Object.entries(M.f || {})) {
      const r = M.s[j] || (M.s[j] = { n: 0, ag: 0, h: 0, vp: 0 });
      r.n += bits(f.st || 0); r.ag += bits(f.ag || 0); r.h = (r.h || 0) + 1; if (f.vp) r.vp++;
    }
    M.h = state.handNo;
    M.f = {};
    for (const j of Object.keys(h.holes || {})) M.f[j] = { st: 0, ag: 0, vp: 0 };
  }
  return M;
}

/** Each live opponent's range this hand, as the share of all hands it could be (1 = any two cards). */
export function readRanges(state, me, skill) {
  const h = state.hand;
  const n = state.players.length;
  const f = new Array(n).fill(1);
  if (!h || !Array.isArray(h.log)) return f;
  const M = seatMemory(state);
  const rate = (j) => {
    const r = M.s[j] || { n: 0, ag: 0, h: 0, vp: 0 };
    return { ag: (r.ag + 1) / (r.n + 6), vp: (r.vp + 2) / ((r.h || 0) + 6) };
  };
  let street = 'preflop', cur = 0, pot = 0;
  let bets = new Array(n).fill(0);
  for (const e of h.log) {
    if (!e || !Number.isInteger(e.i)) continue;
    if (e.st && e.st !== street) { street = e.st; cur = 0; bets = new Array(n).fill(0); }
    const j = e.i;
    const flags = M.f[j] || (M.f[j] = { st: 0, ag: 0, vp: 0 });
    const b = BIT[street] || 0;
    if (e.amt == null) { if (e.a === 'check' || e.a === 'fold') flags.st |= b; continue; }
    const prev = bets[j] || 0;
    const add = Math.max(0, e.amt - prev);
    if (e.a === 'sb' || e.a === 'bb') {
      cur = Math.max(cur, e.amt);
    } else if (e.amt > cur) {
      const by = e.amt - cur;
      const size = by / Math.max(pot + (cur - prev), h.bb || 1);
      // A big bet from someone who rarely makes one narrows their range a lot; from someone who bets
      // every round, hardly at all.
      // A small bet says less than a big one; every bet counts towards how often this seat bets.
      const cut = Math.min(0.78, Math.max(0.12, 0.78 - 0.4 * size)), ag = rate(j).ag;
      if (j !== me) f[j] *= cut + (1 - cut) * Math.min(1, ag * 1.25);
      flags.ag |= b;
      flags.st |= b; flags.vp = 1;
      cur = e.amt;
    } else if (add > 0) {
      if (j !== me) f[j] *= Math.max(0.72, rate(j).vp);
      flags.st |= b; flags.vp = 1;
    } else {
      flags.st |= b;
    }
    pot += add;
    bets[j] = e.amt;
  }
  for (let j = 0; j < n; j++) {
    f[j] = Math.max(0.04, f[j]);
    if (skill === 2) f[j] = Math.sqrt(f[j]);          // Medium reads half as much into a bet
    if (skill < 2) f[j] = 1;
  }
  return f;
}

/** Equity of `hole` against opponents drawn from their ranges (`fr`: one share per opponent). A small
 *  part of every narrowed range is any two cards: people bluff. */
export function rangeEquity(hole, board, fr, sims, rand = Math.random) {
  const dead = new Uint8Array(52);
  for (const c of hole) dead[c] = 1;
  for (const c of board) dead[c] = 1;
  const rest = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) rest.push(c);
  let combos = null;
  if (fr.some((x) => x < 0.999)) {
    combos = [];
    for (let x = 0; x < rest.length; x++) for (let y = x + 1; y < rest.length; y++) {
      const two = [rest[x], rest[y]];
      combos.push({ two, s: board.length >= 3 ? strength(two, board) : chen(two[0], two[1]) + rand() * 1e-3 });
    }
    combos.sort((p, q) => q.s - p.s);
  }
  const needBoard = 5 - board.length;
  const used = new Uint8Array(52);
  let won = 0;
  for (let s = 0; s < sims; s++) {
    used.fill(0);
    const hands = [];
    for (const share of fr) {
      let got = null;
      if (combos && share < 0.999 && rand() >= 0.1) {
        const k = Math.max(3, Math.ceil(share * combos.length));
        for (let t = 0; t < 25 && !got; t++) {
          const c = combos[Math.floor(rand() * k)].two;
          if (!used[c[0]] && !used[c[1]]) got = c;
        }
      }
      if (!got) {
        for (let t = 0; t < 200 && !got; t++) {
          const a = rest[Math.floor(rand() * rest.length)], b = rest[Math.floor(rand() * rest.length)];
          if (a !== b && !used[a] && !used[b]) got = [a, b];
        }
      }
      if (!got) continue;
      used[got[0]] = used[got[1]] = 1;
      hands.push(got);
    }
    const full = board.slice();
    for (let t = 0; full.length < board.length + needBoard && t < 500; t++) {
      const c = rest[Math.floor(rand() * rest.length)];
      if (!used[c]) { used[c] = 1; full.push(c); }
    }
    const mine = evaluate(hole.concat(full));
    let best = true, ties = 1;
    for (const two of hands) {
      const theirs = evaluate([two[0], two[1], ...full]);
      if (theirs > mine) { best = false; break; }
      if (theirs === mine) ties++;
    }
    if (best) won += 1 / ties;
  }
  return won / sims;
}

/** Choose an action for the player to act. Returns { a, to? }.
 *  `opts.peek` (2026-10-10, Matt: "rig it against him"): the seat of a RIGGED player. While that
 *  player is still in the hand, this bot plays Brutal (skill 4) and reads that player's two cards
 *  as they really are. The one place a bot looks at another hand, and only for a seat ui.js names. */
export function decide(state, skill = 2, rand = Math.random, opts = {}) {
  const L = legal(state);
  if (!L) return { a: 'fold' };
  const h = state.hand;
  const i = L.i;
  const peek = opts && Number.isInteger(opts.peek) && opts.peek >= 0 && opts.peek !== i
    && !h.folded[opts.peek] && h.holes && h.holes[opts.peek] ? opts.peek : -1;
  const S = peek >= 0 ? SKILL[4] : (SKILL[skill] || SKILL[2]);
  const me = state.players[i];
  const opps = state.players.map((_, j) => j).filter((j) => j !== i && !h.folded[j]);
  const nOpp = Math.max(1, opps.length);
  const known = peek >= 0 ? [h.holes[peek]] : [];
  let eq;
  // OLD COMPUTERS (2026-12-14, Matt: "I want to be [able to] play the old way"): a tournament dealt with
  // cfg.ai 'old' (admin devices only, ui.js) plays the brain from before 2026-12-07: no bet reading.
  const classic = !!(state.cfg && state.cfg.ai === 'old');
  const reads = peek < 0 && skill >= 2 && !classic ? readRanges(state, i, skill) : null;
  if (reads && opps.some((j) => reads[j] < 0.999)) eq = rangeEquity(h.holes[i], h.board, opps.map((j) => reads[j]), S.sims, rand);
  else eq = equity(h.holes[i], h.board, Math.max(0, opps.length - known.length), S.sims, rand, known);
  eq = Math.min(1, Math.max(0, eq + (rand() * 2 - 1) * S.noise));
  const rel = eq * (nOpp + 1);          // 1.0 = an average hand in this field
  const pot = potTotal(h);
  const call = L.callAmt;
  const bb = h.bb;
  const unit = Math.max(1, h.sb);
  const round = (x) => Math.round(x / unit) * unit;
  const sizeTo = (frac) => {
    let to;
    if (h.street === 'preflop' && h.currentBet <= bb) to = h.currentBet + round(bb * (2 + frac * 2) + (pot - h.sb - bb) * 0.5);
    else to = h.currentBet + round(Math.max(h.minRaise, (pot + call) * frac));
    to = Math.max(L.minTo, Math.min(L.maxTo, to));
    if (to >= L.maxTo * 0.85) to = L.maxTo;       // this much of the stack: just shove
    return to;
  };
  const late = h.street !== 'preflop';
  // A bot that can see the rigged player's cards never bluffs into a hand that beats it.
  const bluffing = rand() < S.bluff && nOpp <= 3 && late && !(peek >= 0 && eq < 0.5);

  if (L.canCheck) {
    if (L.canRaise && (rel >= S.betRel || bluffing)) {
      const frac = rel > 2.2 ? 0.8 : (bluffing ? 0.5 : 0.6);
      return { a: 'raise', to: sizeTo(frac + rand() * 0.2) };
    }
    return { a: 'check' };
  }

  const potOdds = call / (pot + call);
  const stackShare = call / Math.max(1, me.chips);
  // Calling off most of a stack needs a real hand, not just the price.
  const commit = stackShare > 0.45 ? S.commit : 0;

  if (L.canRaise && rel >= S.raiseRel && eq > 0.3) {
    if (eq > 0.8 && rand() < 0.35) return { a: 'raise', to: L.maxTo };
    return { a: 'raise', to: sizeTo(0.7 + rand() * 0.3) };
  }
  if (eq >= potOdds + S.callMargin + commit) return { a: 'call' };
  if (call <= bb * 3 && rand() < S.looseCall) return { a: 'call' };
  return { a: 'fold' };
}

export default { decide, equity };
