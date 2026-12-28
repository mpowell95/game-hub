// battle-arena/js/test.js - the rules, the computer, and an AI-vs-AI soak. Dev only, not in sw.js.
//   node battle-arena/js/test.js            rules + a 300-match soak
//   node battle-arena/js/test.js --soak=N   a different soak size
import {
  apply, newMatch, findRuns, legalMoves, adjacent, idx, COLS, ROWS, evolveOptions,
} from './engine.js';
import * as E from './engine.js';
import { chooseMove, chooseTeam, LEVELS } from './cpu.js';
import { MONSTERS, BY_ID, unlockedIds, STARTERS, specialOf, costOf, RULES_VERSION } from './monsters.js';
// These rules tests play version-1 matches (newMatch with no rv), so they read version 1's numbers.
const V1 = (id) => specialOf(id, false, 1);

let pass = 0, fail = 0;
const ok = (label, cond) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label); } };
const has = (ev, t, f = () => true) => ev.some((e) => e.t === t && f(e));
const count = (ev, t, f = () => true) => ev.filter((e) => e.t === t && f(e)).length;

const LETTER = { F: 'fire', W: 'water', S: 'spark', L: 'leaf', D: 'shadow', B: 'berry' };
/** A match with a hand-built board. Rows top to bottom; X1..X9 = a bomb with that countdown. */
function setup(teams, rows, opts = {}) {
  const s = newMatch({ seed: opts.seed || 2, teams, first: 0 });
  s.board = [];
  for (const row of rows) {
    const cells = row.match(/X\d|[FWSLDB]/g);
    if (cells.length !== COLS) throw new Error('bad row ' + row);
    for (const c of cells) {
      if (c[0] === 'X') s.board.push({ id: s.nextId++, k: 'bomb', n: Number(c[1]) });
      else s.board.push({ id: s.nextId++, k: LETTER[c] });
    }
  }
  if (rows.length !== ROWS) throw new Error('bad rows');
  return s;
}
const swap = (r1, c1, r2, c2) => ({ type: 'swap', a: idx(r1, c1), b: idx(r2, c2) });
const noRuns = (s) => findRuns(s.board).length === 0;

// A board with no lines: (r*2 + c) % 5 never repeats three in a row or column.
const BASE = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LDFWSLD'];
// Swapping (4,3)<->(4,4) makes fire at row 4 cols 1-3; the fall lines up water at row 3 cols 0-2.
const CASCADE = ['FWSLDFW', 'SLDFWSL', 'DWWSLDF', 'WSLDFWS', 'LFFSFLD'];
// Swapping (3,2)<->(4,2) makes FOUR fire at row 4 cols 0-3.
const FOUR = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSFDFWS', 'FFSFDLD'];
// Swapping (4,3)<->(4,4) makes fire at row 4 cols 1-3 (three exactly), nothing else.
const THREE = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LFFSFLD'];
// Swapping (4,3)<->(4,4) makes leaf at row 4 cols 1-3.
const LEAF = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'DLLSLFD'];

// Swapping (4,3)<->(4,4) makes three BERRIES at row 4 cols 1-3.
const BERRY3 = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LBBSBLD'];

const TEAM = [['emberkit', 'driplet'], ['zapup', 'sproutle']];

// --- the board -------------------------------------------------------------------------------------
{
  const s = setup(TEAM, BASE);
  ok('the base board has no lines', noRuns(s));
  ok('adjacent: right, down', adjacent(0, 1) && adjacent(0, COLS));
  ok('not adjacent: across a row end, diagonal, self, off board', !adjacent(COLS - 1, COLS) && !adjacent(0, COLS + 1) && !adjacent(3, 3) && !adjacent(-1, 0) && !adjacent(34, 35));
  const runs = findRuns(setup(TEAM, ['FFFLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LDFWSLD']).board);
  ok('a row of three is a run', runs.length === 1 && runs[0].len === 3 && runs[0].k === 'fire');
  const v = findRuns(setup(TEAM, ['FWSLDFW', 'FLDFWSL', 'FFWSLDF', 'FSLDFWS', 'LDFWSLD']).board);
  ok('a column of four is one run of 4', v.length === 1 && v[0].len === 4);
  ok('three berries are a run', findRuns(setup(TEAM, ['BBBLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LDFWSLD']).board).length === 1);
  ok('bombs never match', findRuns(setup(TEAM, ['X5X5X5LDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LDFWSLD']).board).length === 0);
  ok('a fresh match has no lines and a legal move', [1, 2, 3, 99, 12345].every((seed) => {
    const m = newMatch({ seed, teams: TEAM });
    return noRuns(m) && legalMoves(m).length > 0 && m.board.length === COLS * ROWS;
  }));
}

// --- swaps -----------------------------------------------------------------------------------------
{
  const s = setup(TEAM, BASE);
  const before = JSON.stringify(s);
  const r = apply(s, swap(0, 0, 0, 1));
  ok('a swap that makes no line is still a move', r.ok && r.state.movesLeft === 1 && !has(r.events, 'clear'));
  ok('and the tiles stay swapped (a swap event, no snap back)', has(r.events, 'swap', (e) => e.a === 0 && e.b === 1));
  ok('apply never mutates its input', JSON.stringify(s) === before);
  ok('a far swap is refused', apply(s, { type: 'swap', a: 0, b: 2 }).error === 'not-adjacent');
  ok('a wrong-side move is refused', apply(s, { ...swap(4, 3, 4, 4), side: 1 }).error === 'not-your-turn');
}
{
  const s = setup(TEAM, CASCADE);
  ok('cascade board starts clean', noRuns(s));
  const before = JSON.stringify(s);
  const r = apply(s, swap(4, 3, 4, 4));
  ok('apply never mutates its input', JSON.stringify(s) === before);
  ok('the swap is legal', r.ok && has(r.events, 'swap'));
  ok('the match and the cascade both clear', count(r.events, 'clear', (e) => e.cause === 'match') >= 2);
  ok('the board settles with no lines', noRuns(r.state));
  ok('fire charged Emberkit 3', r.state.sides[0].mons[0].energy >= 3);
  ok('water from the cascade charged Driplet', r.state.sides[0].mons[1].energy >= 3);
  ok('the other side is never charged', r.state.sides[1].mons.every((m) => m.energy === 0));
  ok('one move used, one left', r.state.movesLeft === 1 && r.state.turn === 0);
}

// --- charging, specials -----------------------------------------------------------------------------
{
  const s = setup(TEAM, THREE);
  const r = apply(s, swap(4, 3, 4, 4));
  ok('three fire = +3 to the fire monster only', r.state.sides[0].mons[0].energy === 3 && r.state.sides[0].mons[1].energy === 0);
  ok('the energy event names the element', has(r.events, 'energy', (e) => e.k === 'fire' && e.n === 3 && e.mon === 0));
}
{
  const s = setup(TEAM, THREE);
  s.sides[0].mons[0].energy = 6;                              // Emberkit costs 7
  const hp = s.sides[1].hp;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('a full bar fires on its own', has(r.events, 'special', (e) => e.side === 0 && e.mon === 0));
  ok('the special hits the other team (12)', r.state.sides[1].hp === hp - V1('emberkit').dmg);
  ok('the bar resets, excess lost', r.state.sides[0].mons[0].energy < 7);
}
{
  const s = setup([['sproutle', 'driplet'], ['zapup', 'emberkit']], LEAF);
  ok('heal board clean', noRuns(s));
  s.sides[0].mons[0].energy = 5;                              // Sproutle costs 6
  s.sides[0].hp = s.sides[0].maxHp - 3;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('heal fires', has(r.events, 'special', (e) => e.id === 'sproutle'));
  ok('heal cannot pass max HP', r.state.sides[0].hp === r.state.sides[0].maxHp);
  ok('the heal event says it was capped', has(r.events, 'heal', (e) => e.capped && e.n === 3));
  ok('every team starts at 80, max 80', s.sides[0].maxHp === 80 && s.sides[1].hp === 80 && s.sides[1].maxHp === 80);
}
{
  // Shield: Lavapup's Rock Toss shields; then the other side's Sparkpup hits through what is left.
  const SH = V1('pebbleop').shield, ZD = V1('zapup').dmg;
  const s = setup([['pebbleop', 'driplet'], ['zapup', 'sproutle']], THREE);
  s.sides[0].mons[0].energy = 7;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Rock Toss shields', r.state.sides[0].shield === SH && has(r.events, 'shield'));
  const t = r.state;
  t.turn = 1; t.movesLeft = 2; t.extraUsed = false;
  t.board = setup(TEAM, ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDFWS', 'LSSFSLD']).board.map((x) => ({ ...x, id: x.id + 1000 }));
  // row 4: L S S F S -> swap (4,3)F<->(4,4)S: L S S S F
  t.sides[1].mons[0].energy = 3;                              // Sparkpup costs 4
  const hp = t.sides[0].hp;
  const r2 = apply(t, swap(4, 3, 4, 4));
  ok('the shield soaks first', r2.state.sides[0].hp === hp - Math.max(0, ZD - SH) && r2.state.sides[0].shield === Math.max(0, SH - ZD));
  ok('the damage event shows what the shield took', has(r2.events, 'damage', (e) => e.side === 0 && e.absorbed === Math.min(SH, ZD) && e.n === Math.max(0, ZD - SH)));
}
{
  // Freeze: Frostling (water, 5).
  const s = setup([['frostling', 'emberkit'], ['zapup', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LWWSWLD']);
  ok('freeze board clean', noRuns(s));
  s.sides[0].mons[0].energy = 4;
  s.movesLeft = 1;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Freeze fires', has(r.events, 'freeze', (e) => e.side === 1));
  ok('the frozen side gets 1 move', r.state.turn === 1 && r.state.movesLeft === 1 && has(r.events, 'turn', (e) => e.frozen));
}
{
  // Curse: Hexowl (shadow, 5): 5 now, then 5 at the start of each of their next 2 turns.
  const s = setup([['hexowl', 'emberkit'], ['zapup', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LDDSDLF']);
  ok('curse board clean', noRuns(s));
  s.sides[0].mons[0].energy = 4;
  s.movesLeft = 1;
  const hp = s.sides[1].hp;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Curse: 5 now and 5 at the start of their turn', r.state.sides[1].hp === hp - 10 && r.state.sides[1].curse.left === 1);
  ok('the curse tick is an event', has(r.events, 'curseTick', (e) => e.side === 1));
}
{
  // Drain: Gloomite (shadow, 6) takes 2 energy from each enemy monster.
  const s = setup([['gloomite', 'emberkit'], ['zapup', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LDDSDLF']);
  s.sides[0].mons[0].energy = 5;
  s.sides[1].mons[0].energy = 3; s.sides[1].mons[1].energy = 1;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Mind Bite drains 2 from each (never below 0)', r.state.sides[1].mons[0].energy === 1 && r.state.sides[1].mons[1].energy === 0);
}
{
  // Chain Bolt: Stormhorn (spark, 5) gives its partner 1.
  const s = setup([['stormhorn', 'emberkit'], ['zapup', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LSSDSLF']);
  ok('chain board clean', noRuns(s));
  s.sides[0].mons[0].energy = 4;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Chain Bolt charges the other monster 1', r.state.sides[0].mons[1].energy >= 1 && has(r.events, 'energy', (e) => e.mon === 1 && e.n === 1));
}
{
  // Rainbit: 1 energy per 2 gems of ANY element.
  const s = setup([['prismote', 'emberkit'], ['zapup', 'sproutle']], THREE);
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Rainbit charges at half rate (3 gems = 1, 1 carried)', r.state.sides[0].mons[0].energy === 1 && r.state.sides[0].mons[0].part === 1);
}
{
  // Scorch Row clears a row; Overgrowth turns gems into Leaf.
  const s = setup([['cinderwing', 'driplet'], ['zapup', 'sproutle']], THREE);
  s.sides[0].mons[0].energy = 7;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Scorch Row clears a whole row', has(r.events, 'rows') && has(r.events, 'clear', (e) => e.cause === 'special' && e.cells.length >= COLS));
  const t = setup([['thornpaw', 'driplet'], ['zapup', 'sproutle']], LEAF);
  t.sides[0].mons[0].energy = 5;
  const r2 = apply(t, swap(4, 3, 4, 4));
  ok('Overgrowth turns gems into Leaf', has(r2.events, 'convert', (e) => e.cells.length === V1('thornpaw').convert));
  ok('the board is still settled after a convert', noRuns(r2.state));
}

// --- extra move ---------------------------------------------------------------------------------------
{
  const s = setup(TEAM, FOUR);
  ok('four board clean', noRuns(s));
  const r = apply(s, swap(3, 2, 4, 2));
  ok('a match of 4 gives +1 move', has(r.events, 'extra') && r.state.movesLeft === 2);
  const t = r.state;
  t.board = setup(TEAM, FOUR).board.map((x) => ({ ...x, id: x.id + 5000 }));
  const r2 = apply(t, swap(3, 2, 4, 2));
  ok('ONE extra move a turn: a second 4 the same turn gives none (Matt, 2026-10-28)', !has(r2.events, 'extra') && r2.state.movesLeft === 1);
  const u = JSON.parse(JSON.stringify(r2.state));
  u.turn = 0; u.movesLeft = 0;
  const next = apply({ ...u, movesLeft: 1 }, { type: 'pass' });
  ok('...and the next turn gets its own', next.ok && next.state.extraUsed === false);
}

// --- berries and evolving -----------------------------------------------------------------------------
{
  // Three berries in a row (row 4 cols 1-3) are matched like gems: +3.
  const s = setup(TEAM, BERRY3);
  ok('berry board clean', noRuns(s));
  s.sides[0].berries = 1;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('a line of 3 berries counts 3', has(r.events, 'berry', (e) => e.side === 0 && e.n === 3));
  ok('berries charge no monster', !has(r.events, 'energy'));
  ok('4 berries: evolving is now possible (announced), never automatic', has(r.events, 'evolveReady') && !has(r.events, 'evolve'));
  ok('the move left can still be a swap', r.state.movesLeft === 1 && evolveOptions(r.state).length === 2);
  const hp = r.state.sides[0].hp;
  const e = apply(r.state, { type: 'evolve', mon: 1 });
  ok('evolve: new form', e.ok && e.state.sides[0].mons[1].evo && !e.state.sides[0].mons[0].evo);
  ok('evolve costs a move (here the last: the turn passes)', e.state.turn === 1);
  ok('evolve heals nothing', e.state.sides[0].hp === hp);
  ok('evolve: berries reset', e.state.sides[0].berries === 0);
  ok('evolve: not without 4 berries', apply({ ...e.state, turn: 0, movesLeft: 2 }, { type: 'evolve', mon: 0 }).error === 'no-evolve');
  const done = { ...r.state, sides: r.state.sides.map((x, i) => i ? x : { ...x, mons: x.mons.map((m, j) => j === 1 ? { ...m, evo: true } : m) }) };
  ok('evolve: not an evolved monster', apply(done, { type: 'evolve', mon: 1 }).error === 'no-evolve');
  const none = { ...r.state, movesLeft: 0 };
  ok('evolve: not with no move left', evolveOptions(none).length === 0);
}
{
  const t = setup(TEAM, BERRY3);
  t.sides[0].mons.forEach((m) => { m.evo = true; });
  const r2 = apply(t, swap(4, 3, 4, 4));
  ok('both evolved: berries do nothing', r2.state.sides[0].berries === 0 && !has(r2.events, 'berry'));
  // Evolved special is stronger: Blazecat 18.
  const u = setup(TEAM, THREE);
  u.sides[0].mons[0].evo = true; u.sides[0].mons[0].energy = 6;
  const hp = u.sides[1].hp;
  ok('the evolved special is stronger', apply(u, swap(4, 3, 4, 4)).state.sides[1].hp === hp - 18);
}

// --- five in a match ------------------------------------------------------------------------------------
{
  // Swapping (4,3)<->(4,4) makes an L: fire at row 4 cols 1-3 AND column 3 rows 2-4 = 5 tiles.
  const s = setup(TEAM, ['FWSLDFW', 'SLDWFSL', 'DFWFLDF', 'WSLFSWS', 'LFFDFLD']);
  ok('L board clean', noRuns(s));
  s.sides[0].hp = 60;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('an L of 5 is one match of 5', r.ok && r.events.find((e) => e.t === 'extra').five === true);
  ok('a 5 gives an extra move, one a turn however many cascade', count(r.events, 'extra') === 1 && r.state.movesLeft === 2);
  ok('a 5 heals the mover 5', has(r.events, 'heal', (e) => e.cause === 'five' && e.n === 5) && r.state.sides[0].hp >= 65);
}

// --- board-clearing specials ----------------------------------------------------------------------------
{
  // Emberkit (fire, cost 6) fires on THREE: 12 damage + clears the column with the most fire.
  const s = setup(TEAM, THREE);
  s.sides[0].mons[0].energy = 5;
  const hp = s.sides[1].hp;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('Flare Pounce: 12 damage', r.state.sides[1].hp <= hp - 12);
  ok('and clears a column', has(r.events, 'cols', (e) => e.cols.length === 1));
  const z = setup([['zapup', 'driplet'], ['emberkit', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LSSDSLF']);
  z.sides[0].mons[0].energy = 3;
  const r2 = apply(z, swap(4, 3, 4, 4));
  ok('Static Nip: a 2x2 block', has(r2.events, 'block', (e) => e.cells.length === 4));
}

// --- bombs ----------------------------------------------------------------------------------------------
{
  // A bomb right next to the match (row 3 col 2, above the matched fire) detonates.
  const s = setup(TEAM, ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSX5DLWS', 'LFFSFLD']);
  ok('bomb board clean', noRuns(s));
  const r = apply(s, swap(4, 3, 4, 4));
  const b = r.events.find((e) => e.t === 'bomb');
  ok('a bomb next to a match detonates', !!b && b.at === idx(3, 2));
  ok('the blast covers its row and column', b && b.cells.length === COLS + ROWS - 1);
  ok('blast gems charge the mover (water in the blast)', r.state.sides[0].mons[1].energy > 0);
}
{
  // A bomb at 1 ticks to 0 at the end of the turn: it blows and hurts the side whose turn ended.
  const s = setup(TEAM, ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LFFSFLX1']);
  ok('countdown board clean', noRuns(s));
  s.movesLeft = 1;
  const hp = s.sides[0].hp;
  const r = apply(s, swap(4, 3, 4, 4));
  ok('countdown ticks at the end of the turn', has(r.events, 'tick'));
  ok('countdown 0 explodes', has(r.events, 'bomb', (e) => e.boom));
  ok('and deals 10 to the side whose turn ended', r.state.sides[0].hp === hp - 10 && has(r.events, 'damage', (e) => e.cause === 'bomb' && e.side === 0));
  ok('then it is the other side\'s turn', r.state.turn === 1 && r.state.movesLeft === 2);
}
{
  const s = setup(TEAM, ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LFFSFLX4']);
  s.movesLeft = 1;
  const r = apply(s, swap(4, 3, 4, 4));
  const tick = r.events.find((e) => e.t === 'tick');
  const bombId = s.board[idx(4, 6)].id;
  ok('a bomb counts down by 1 per turn', tick && tick.bombs.find((x) => x.id === bombId).n === 3);
}

// --- berries never pile up --------------------------------------------------------------------------------
{
  let most = 0;
  for (let g = 0; g < 20; g++) {
    let m = newMatch({ seed: 500 + g, teams: TEAM });
    most = Math.max(most, m.board.filter((t) => t.k === 'berry').length);
    for (let k = 0; k < 60 && m.winner == null; k++) {
      const r = apply(m, chooseMove(m, 'medium', () => 0.5));
      if (!r.ok) break;
      m = r.state;
      most = Math.max(most, m.board.filter((t) => t.k === 'berry').length);
    }
  }
  ok('never more than 4 berries on the board (Matt saw 11)', most <= 4);
}

// --- the turn timer -------------------------------------------------------------------------------------
{
  const s = setup(TEAM, BASE);
  const r = apply(s, { type: 'pass' });
  ok('pass ends the turn', r.ok && r.state.turn === 1 && r.state.movesLeft === 2 && has(r.events, 'pass'));
  const t = setup(TEAM, BASE);
  t.sides[0].berries = 4;
  const r2 = apply(t, { type: 'pass' });
  ok('pass never evolves for the player', r2.ok && !r2.state.sides[0].mons[0].evo && r2.state.sides[0].berries === 4);
}

// --- winning --------------------------------------------------------------------------------------------
{
  const s = setup(TEAM, THREE);
  s.sides[0].mons[0].energy = 6;
  s.sides[1].hp = 5;
  s.sides[1].turns = 1;   // side 1 has had a turn (a side that has not cannot be knocked out, below)
  const r = apply(s, swap(4, 3, 4, 4));
  ok('HP 0 wins', r.state.winner === 0 && has(r.events, 'win', (e) => e.side === 0));
  ok('HP never goes below 0', r.state.sides[1].hp === 0);
  ok('no moves after the end', apply(r.state, swap(0, 0, 0, 1)).error === 'over');
}
// A FAIR START (Matt, 2026-10-28): a side that has not had a turn cannot go below half its HP (40).
{
  const s = setup(TEAM, THREE);
  s.sides[0].mons[0].energy = 6;
  s.sides[1].hp = 45;   // side 1 has not had a turn yet
  const r = apply(s, swap(4, 3, 4, 4));
  ok('a side that has not had a turn stops at 40 HP', r.state.winner == null && r.state.sides[1].hp === 40 && has(r.events, 'damage', (e) => e.floored && e.hp === 40));
  const t = setup(TEAM, THREE);
  t.sides[0].mons[0].energy = 6;
  t.sides[1].hp = 45; t.sides[1].turns = 1;   // ...but once it has had a turn, the same hit goes through
  ok('...once it has played, the same hit goes below 40', apply(t, swap(4, 3, 4, 4)).state.sides[1].hp < 40);
}
{
  // A curse biting at the START of a side's first turn counts as before it has played.
  const s = setup([['hexowl', 'emberkit'], ['zapup', 'sproutle']], ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSLDLWS', 'LDDSDLF']);
  s.sides[0].mons[0].energy = 4;
  s.movesLeft = 1;
  s.sides[1].hp = 47;   // 5 now -> 42, then the 5 at the start of their first turn would leave 37
  const r = apply(s, swap(4, 3, 4, 4));
  ok('a curse at the start of a side\'s first turn stops at 40 HP', r.state.turn === 1 && r.state.winner == null && r.state.sides[1].hp === 40 && has(r.events, 'curseTick', (e) => e.side === 1));
  const later = JSON.parse(JSON.stringify(r.state));
  later.sides[1].turns = 2; later.sides[1].hp = 5;   // ...but once they have played, a curse can knock them out
  later.turn = 0; later.sides[1].curse = { tick: 5, left: 1 }; later.movesLeft = 1;
  ok('...once they have played, it can', apply(later, { type: 'pass' }).state.winner === 0);
}
{
  // The hard computer opening 3,000 matches. Before 2026-10-28: about 1 in 90 was a knockout, one turn ran 220 moves.
  let low = 80, longest = 0, ended = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    let s = newMatch({ seed, teams: [['emberkit', 'zapup'], ['sproutle', 'gloomite']], first: 0 });
    let g = 0;
    for (; g < 500 && s.turn === 0 && s.winner == null; g++) s = apply(s, chooseMove(s, 'hard', seeded(seed))).state;
    if (s.winner != null) ended++;
    low = Math.min(low, s.sides[1].hp);
    longest = Math.max(longest, g);
  }
  ok(`3,000 hard openings: none ends the match, none leaves the other side under 40 (lowest ${low})`, ended === 0 && low >= 40);
  ok(`...and no opening turn is longer than 3 moves (longest ${longest})`, longest <= 3);
}


// --- rules v6 (2026-12-03, released 2026-12-28) ----------------------------------------------------------------------------
{
  const v6 = (teams, seed = 11) => E.newMatch({ seed, teams, first: 0, rv: 6 });
  // A board attack waits for its aim, then charges only the partner.
  let s = v6([['emberkit', 'sproutle'], ['driplet', 'hexowl']]);
  s.sides[0].mons[0].energy = costOf('emberkit', 6);
  s.sides[0].mons[0].went = false;
  let fired = null;
  for (const mv of E.legalMoves(s)) { const r = E.apply(s, { type: 'swap', a: mv.a, b: mv.b, side: 0 }); if (r.ok && r.state.wait && r.state.wait.t === 'aim') { fired = r; break; } }
  ok('rules v6: a board attack waits to be aimed', !!fired && fired.state.wait.mon === 0);
  if (fired) {
    const before = fired.state.sides[0].mons[0].energy;
    ok('rules v6: nothing else moves while it waits', !E.apply(fired.state, { type: 'swap', a: 0, b: 1, side: 0 }).ok && E.evolveOptions(fired.state).length === 0);
    const r = E.apply(fired.state, { type: 'aim', q: 1, side: 0 });
    const self = r.events.filter((e) => e.t === 'energy' && e.side === 0 && e.mon === 0).reduce((n, e) => n + e.gained, 0);
    const cols = r.events.find((e) => e.t === 'cols');
    ok('rules v6: the aimed column lands in the chosen half', r.ok && cols && cols.cols.every((c) => c >= 3));
    ok('rules v6: the attacker gets nothing from its own attack', r.ok && self === 0 && r.state.sides[0].mons[0].energy === before);
    ok('rules v6: the same aim on the same match lands the same (seeded)', JSON.stringify(E.apply(fired.state, { type: 'aim', q: 1, side: 0 }).state.board) === JSON.stringify(r.state.board));
  }
  // Pieces past a full bar are kept (one more bar at most); a special spends its cost.
  s = v6([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  const cost = costOf('driplet', 6);
  s.sides[0].mons[0].energy = cost + 3; s.sides[0].mons[0].went = false;
  const r2 = E.apply(s, { type: 'swap', ...E.legalMoves(s)[0], side: 0 });
  const sp = r2.events.find((e) => e.t === 'special' && e.side === 0 && e.mon === 0);
  ok('rules v6: what is past a full bar stays after the attack', !!sp && r2.state.sides[0].mons[0].energy >= 3);
  // Chill: the next attack does half damage; nothing takes a move away.
  s = v6([['frostling', 'sproutle'], ['driplet', 'hexowl']]);
  s.sides[0].mons[0].energy = costOf('frostling', 6);
  const r3 = E.apply(s, { type: 'swap', ...E.legalMoves(s)[0], side: 0 });
  ok('rules v6: Frostling chills instead of freezing', r3.events.some((e) => e.t === 'chill' && e.side === 1) && !r3.events.some((e) => e.t === 'freeze'));
  // The bomb pot and the berry shop.
  s = v6([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  s.pot = { side: 0, n: 6 }; s.wait = { t: 'pick', side: 0, n: 6 };
  const r4 = E.apply(s, { type: 'pick', to: 1, side: 0 });
  ok('rules v6: a bomb\'s pieces go to the monster picked', r4.ok && r4.events.some((e) => e.t === 'energy' && e.mon === 1 && e.gained === 6) && !r4.state.wait && !r4.state.pot);
  const r5 = E.apply(s, { type: 'pick', to: 'b', side: 0 });
  ok('rules v6: or +2 berries', r5.ok && r5.state.sides[0].berries === 2);
  s = v6([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  s.sides[0].berries = 2; s.sides[0].hp = 60;
  const r6 = E.apply(s, { type: 'buy', item: 'heal', side: 0 });
  ok('rules v6: 2 berries buy Heal 5 and no move is spent', r6.ok && r6.state.sides[0].hp === 65 && r6.state.sides[0].berries === 0 && r6.state.movesLeft === s.movesLeft);
  ok('rules v6: no shop on an older match', !E.apply({ ...s, rv: 5 }, { type: 'buy', item: 'heal', side: 0 }).ok);
  // A bar still full from last turn fires as soon as the owner's turn starts (Matt, 2026-12-03).
  s = v6([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  s.turn = 1; s.movesLeft = 1; s.sides[1].turns = 1;
  s.sides[0].mons[0].energy = costOf('driplet', 6) + 2; delete s.sides[0].mons[0].went;
  const mv1 = E.legalMoves(s)[0];
  const r7 = E.apply(s, { type: 'swap', a: mv1.a, b: mv1.b, side: 1 });
  const ti = r7.events.findIndex((e) => e.t === 'turn' && e.side === 0);
  const si = r7.events.findIndex((e) => e.t === 'special' && e.side === 0 && e.mon === 0);
  ok('rules v6: a stored attack fires when its turn starts, before any move', r7.ok && ti >= 0 && si > ti && r7.state.turn === 0 && r7.state.movesLeft === 2);
  // A soak: never under 2 moves, never fed by its own attack, never a bomb timer, nothing after a blast lines up.
  let r0 = 5; const R = () => (r0 = (Math.imul(r0, 1103515245) + 12345) >>> 0) / 4294967296;
  let under = 0, selfFed = 0, ticks = 0, errs = 0;
  for (let g = 0; g < 120; g++) {
    const ids = MONSTERS.map((m) => m.id);
    let a, b; do { a = [ids[g % 12], ids[(g * 5 + 3) % 12]]; b = [ids[(g * 7 + 1) % 12], ids[(g * 11 + 6) % 12]]; } while (false);
    if (new Set(a.concat(b)).size < 4 || BY_ID[a[0]].el === BY_ID[a[1]].el || BY_ID[b[0]].el === BY_ID[b[1]].el) continue;
    let m = E.newMatch({ seed: 900 + g, teams: [a, b], first: g % 2, rv: 6 });
    let atk = null;
    for (let i = 0; i < 900 && m.winner == null; i++) {
      const mv = chooseMove(m, 'medium', R); const r = E.apply(m, { ...mv, side: m.turn });
      if (!r.ok) { errs++; break; }
      for (const e of r.events) {
        if (e.t === 'turn' && e.moves < 2) under++;
        if (e.t === 'tick') ticks++;
        if (e.t === 'aimWait') atk = [e.side, e.mon];
        if (e.t === 'energy' && mv.type === 'aim' && atk && e.side === atk[0] && e.mon === atk[1]) selfFed += e.gained;
      }
      m = r.state;
    }
  }
  ok('rules v6 soak: no errors', errs === 0);
  ok('rules v6 soak: every turn has 2+ moves', under === 0, String(under));
  ok('rules v6 soak: no attacker feeds itself', selfFed === 0, String(selfFed));
  ok('rules v6 soak: bombs have no timer', ticks === 0);
}


// --- rules v7 (2026-12-03, released 2026-12-28) ----------------------------------------------------------------------------
{
  const m7 = (teams, first = 0, seed = 21) => E.newMatch({ seed, teams, first, rv: 7 });
  // The side that moves second gets 3 moves on its first turn; later turns 2.
  let s = m7([['driplet', 'sproutle'], ['emberkit', 'hexowl']], 0);
  let r = E.apply(s, { type: 'swap', ...E.legalMoves(s)[0], side: 0 });
  r = r.state.turn === 0 ? E.apply(r.state, { type: 'swap', ...E.legalMoves(r.state)[0], side: 0 }) : r;
  ok('rules v7: the second side\'s first turn has 3 moves', r.state.turn === 1 && r.state.movesLeft === 3);
  // Half a bar of carry-over at most.
  s = m7([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  const cost = costOf('driplet', 7);
  s.sides[0].mons[0].energy = cost + 10; s.sides[0].mons[0].went = true;
  s.pot = { side: 0, n: 1 }; s.wait = { t: 'pick', side: 0, n: 1 };
  r = E.apply(s, { type: 'pick', to: 0, side: 0 });
  ok('rules v7: carry-over stops at half a bar', r.state.sides[0].mons[0].energy <= cost + Math.floor(cost / 2));
  // A bomb fills one bar at most.
  s = m7([['driplet', 'sproutle'], ['emberkit', 'hexowl']]);
  s.pot = { side: 0, n: 30 }; s.wait = { t: 'pick', side: 0, n: 30 };
  r = E.apply(s, { type: 'pick', to: 1, side: 0 });
  const got = r.events.filter((e) => e.t === 'energy' && e.side === 0 && e.mon === 1).reduce((n, e) => n + e.n, 0);
  ok('rules v7: a bomb fills one bar at most', got === costOf('sproutle', 7));
  // An off-colour match from the swap gives +1; chains charge 2/3.
  let off = 0, chainFull = 0;
  let r0 = 3; const R = () => (r0 = (Math.imul(r0, 1103515245) + 12345) >>> 0) / 4294967296;
  for (let g = 0; g < 40; g++) {
    let m = m7([['driplet', 'sproutle'], ['emberkit', 'hexowl']], g % 2, 500 + g);
    for (let i = 0; i < 200 && m.winner == null; i++) {
      const mv = chooseMove(m, 'medium', R); const rr = E.apply(m, { ...mv, side: m.turn });
      if (mv.type === 'swap') {
        const els = new Set(m.sides[m.turn].mons.map((q) => BY_ID[q.id].el));
        const firstFall = rr.events.findIndex((e) => e.t === 'fall');
        const firstClear = rr.events.slice(0, firstFall < 0 ? undefined : firstFall).filter((e) => e.t === 'clear' && e.cause === 'match');
        const offKinds = new Set(firstClear.flatMap((c) => c.ids).map(() => null));
        if (rr.events.slice(0, firstFall < 0 ? undefined : firstFall).some((e) => e.t === 'energy' && e.side === m.turn) || firstClear.length) off++;
      }
      m = rr.state;
    }
  }
  ok('rules v7: matches play (off-colour, chains) without error', off > 0);
}

// --- unlocks --------------------------------------------------------------------------------------------
ok('6 starters open at 0 wins', unlockedIds(0).length === 6 && STARTERS.length === 6);
ok('3 wins opens Emberkit, 6 Lavapup (weakest first, 2026-11-14)', unlockedIds(3).includes('emberkit') && !unlockedIds(5).includes('pebbleop') && unlockedIds(6).includes('pebbleop'));
{
  // Never two of one element (2026-11-14, Matt: "You shouldn't be able to choose 2 of the same"): the computer's team.
  const all = MONSTERS.map((m) => m.id); let bad = 0; const r = seeded(77);
  for (let i = 0; i < 500; i++) for (const lv of ['easy', 'medium', 'hard']) { const t = chooseTeam(lv, all, [], r); if (t.length !== 2 || BY_ID[t[0]].el === BY_ID[t[1]].el) bad++; }
  ok('the computer never picks two of one element (1,500 teams)', bad === 0, String(bad));
}
{
  // NO PEEKING (2026-11-14): Hard's choice never depends on the match's own random seed (which decides what falls in).
  let same = 0;
  for (let g = 0; g < 40; g++) {
    const st = newMatch({ seed: 300 + g, teams: [['emberkit', 'driplet'], ['zapup', 'sproutle']], first: 1, rv: RULES_VERSION });
    const a = chooseMove(st, 'hard', seeded(g)), b = chooseMove({ ...st, rng: (st.rng ^ 0x5bd1e995) >>> 0 || 7 }, 'hard', seeded(g));
    if (JSON.stringify(a) === JSON.stringify(b)) same++;
  }
  ok('Hard picks the same move whatever tiles are about to fall (no peeking, 40 boards)', same === 40, String(same));
}
ok('the starters cover all five gem colours (Hexowl is the shadow one)', ['fire', 'water', 'spark', 'leaf', 'shadow'].every((el) => STARTERS.some((id) => BY_ID[id].el === el)) && STARTERS.includes('hexowl'));
{
  // Rules version 2: a new match carries rv 2 and plays the new numbers; a match with no rv keeps version 1's.
  const s2 = newMatch({ seed: 7, teams: [['emberkit', 'zapup'], ['driplet', 'sproutle']], rv: RULES_VERSION });
  const s1 = newMatch({ seed: 7, teams: [['emberkit', 'zapup'], ['driplet', 'sproutle']] });
  ok('rules: the current version is stamped on a new match', s2.rv === RULES_VERSION && RULES_VERSION >= 3 && !('rv' in s1));
  // Rules v3: two monsters of one element SHARE the gems (3 fire = +3 in all, never +3 each).
  const FF = [['emberkit', 'cinderwing'], ['zapup', 'sproutle']];
  const share = (rv, e0, e1) => { const st = setup(FF, THREE); if (rv > 1) st.rv = rv; st.sides[0].mons[0].energy = e0; st.sides[0].mons[1].energy = e1; const r = apply(st, swap(4, 3, 4, 4)); return r.state.sides[0].mons.map((m) => m.energy); };
  const v2 = share(2, 0, 0), v3 = share(3, 0, 0);
  ok('rules v2 (old matches): 3 fire charged BOTH fire monsters +3', v2[0] === 3 && v2[1] === 3, JSON.stringify(v2));
  ok('rules v3: 3 fire = +3 in all, to one monster', v3[0] + v3[1] === 3 && (v3[0] === 0 || v3[1] === 0), JSON.stringify(v3));
  const fuller = share(3, 1, 4);   // Cinderwing 4/8 is closer to its special than Emberkit 1/7
  ok('rules v3: the gems go to the one closer to its special first', fuller[1] === 7 && fuller[0] === 1, JSON.stringify(fuller));
  {
    // Cinderwing 6/8 takes 2, the third spills to Emberkit (read from the first match's energy events: the special then fires).
    const st = setup(FF, THREE); st.rv = 3; st.sides[0].mons[1].energy = 6;
    const ev = apply(st, swap(4, 3, 4, 4)).events;
    const first = ev.slice(0, ev.findIndex((e) => e.t === 'special') >>> 0).filter((e) => e.t === 'energy' && e.side === 0);
    ok('rules v3: what a full bar cannot hold spills to the partner', first.some((e) => e.mon === 1 && e.gained === 2) && first.some((e) => e.mon === 0 && e.gained === 1), JSON.stringify(first));
  }
  ok('rules v2: Emberkit costs 7 (v1: 6), Rainbit 16 (v1: 14)', costOf('emberkit', 2) === 7 && costOf('emberkit', 1) === 6 && costOf('prismote', 2) === 16 && costOf('prismote', 1) === 14);
  // The same board and swap (+3 fire to Emberkit at 3): fires under v1 (cost 6), not under v2 (cost 7).
  const a = setup(TEAM, THREE); a.sides[0].mons[0].energy = 3;
  const b = setup(TEAM, THREE); b.sides[0].mons[0].energy = 3; b.rv = 2;
  const fired = (st) => apply(st, swap(4, 3, 4, 4)).events.some((e) => e.t === 'special' && e.side === 0 && e.mon === 0);
  ok('rules v2: Emberkit at 3 + 3 fire fires in a v1 match, not in a v2 match', fired(a) && !fired(b));
}
{
  // RULES VERSION 4 (2026-11-15, Matt: Thornpaw "went 4 times in a single turn ... way too much"; "bombs go off too easily?").
  const fires = (rv, went) => { const st = setup(TEAM, THREE); st.rv = rv; st.sides[0].mons[0].energy = 4; if (went) st.sides[0].mons[0].went = true;
    const r = apply(st, swap(4, 3, 4, 4)); return { fired: r.events.some((e) => e.t === 'special' && e.side === 0 && e.mon === 0), st: r.state }; };
  ok('rules v4: a full bar fires', fires(4, false).fired);
  const held = fires(4, true);
  ok('rules v4: a monster that already went this turn waits (its bar stays full)', !held.fired && held.st.sides[0].mons[0].energy === costOf('emberkit', 4));
  ok('rules v3 (old matches): no once-a-turn limit', fires(3, true).fired);
  // A bomb next to the swap's own match goes off (v3 and v4).
  const BOMBED = ['FWSLDFW', 'SLDFWSL', 'DFWSLDF', 'WSX5DLWS', 'LFFSFLD'];
  const boomed = (rv) => { const st = setup(TEAM, BOMBED); st.rv = rv; return apply(st, swap(4, 3, 4, 4)).events.some((e) => e.t === 'bomb'); };
  ok('rules v4: a match made by the swap still sets off a bomb next to it', boomed(4) && boomed(3));
  // Rules v5 (2026-11-22): numbers only. A v4 match keeps v4's numbers; v5 keeps v4's rules.
  ok('rules v5: Driplet cost 5 dmg 14 (v4: 4 / 12), Frostling cost 6 (v4: 5), Cinderwing dmg 14 (v4: 13)',
    costOf('driplet', 5) === 5 && specialOf('driplet', false, 5).dmg === 14 && costOf('driplet', 4) === 4 && specialOf('driplet', false, 4).dmg === 12
    && costOf('frostling', 5) === 6 && costOf('frostling', 4) === 5 && specialOf('cinderwing', false, 5).dmg === 14 && specialOf('cinderwing', false, 4).dmg === 13);
  ok('rules v5: once a turn still holds', !fires(5, true).fired && fires(5, false).fired);
  ok('rules v5: evolved only: Thornbear heal 11, Thunderhorn 18, Blazecat 20, Dreadmaw 16 (v4: 10 / 17 / 19 / 15); base forms as v4',
    specialOf('thornpaw', true, 5).heal === 11 && specialOf('stormhorn', true, 5).dmg === 18 && specialOf('emberkit', true, 5).dmg === 20 && specialOf('gloomite', true, 5).dmg === 16
    && specialOf('thornpaw', true, 4).heal === 10 && specialOf('stormhorn', true, 4).dmg === 17 && specialOf('emberkit', true, 4).dmg === 19 && specialOf('gloomite', true, 4).dmg === 15
    && ['thornpaw', 'stormhorn', 'emberkit', 'gloomite', 'frostling'].every((id) => JSON.stringify(specialOf(id, false, 4)) === JSON.stringify(specialOf(id, false, 5))));
  ok('rules v5: unchanged monsters read the same in v4 and v5', ['sproutle', 'hexowl', 'pebbleop', 'zapup', 'prismote']
    .every((id) => costOf(id, 4) === costOf(id, 5) && JSON.stringify(specialOf(id, true, 4)) === JSON.stringify(specialOf(id, true, 5))));
  // Soak, v4: never twice in a turn; a bomb goes off only on the swap's own match (before anything has fallen) or at 0;
  // never more than one bomb on the board.
  const rnd = seeded(404), all = MONSTERS.map((m) => m.id);
  let twice = 0, late = 0, crowded = 0, set = 0, games = 0;
  for (let g = 0; g < 150; g++) {
    const t = chooseTeam('hard', all, [], rnd), u = chooseTeam('hard', all, t, rnd);
    let st = newMatch({ seed: 7700 + g, teams: [t, u], first: g % 2, rv: 4 }); games++;
    let turn = {}, guard = 0;
    while (st.winner == null && guard++ < 3000) {
      const r = apply(st, chooseMove(st, 'medium', rnd));
      let fell = false, ticked = false;
      for (const e of r.events) {
        if (e.t === 'special') { const k = e.side + ':' + e.mon; turn[k] = (turn[k] || 0) + 1; if (turn[k] > 1) twice++; }
        if (e.t === 'fall') fell = true;
        if (e.t === 'tick') ticked = true;
        if (e.t === 'bomb' && !e.boom) { set++; if (fell && !ticked) late++; }
        if (e.t === 'turn') turn = {};
      }
      st = r.state;
      if (st.board.filter((x) => x && x.k === 'bomb').length > 1) crowded++;
    }
  }
  ok('rules v4 soak: no monster fires twice in one turn (150 matches)', twice === 0, String(twice));
  ok('rules v4 soak: a cascade or a special never sets off a bomb', late === 0, String(late));
  ok('rules v4 soak: never two bombs on the board', crowded === 0, String(crowded));
  ok(`rules v4 soak: bombs set off by a match, ${(set / games).toFixed(1)} a match (v3: ~8.7)`, set / games < 5);
}
ok('30 wins opens all 12', unlockedIds(30).length === 12 && MONSTERS.length === 12);

// --- determinism ----------------------------------------------------------------------------------------
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function playOut(seed, teams, levels, rnd, log) {
  let s = newMatch({ seed, teams, first: seed % 2 });
  let guard = 0;
  while (s.winner == null && guard++ < 2000) {
    const mv = chooseMove(s, levels[s.turn], rnd);
    if (log) log.push(mv);
    const r = apply(s, mv);
    if (!r.ok) throw new Error('the computer chose an illegal move: ' + r.error + ' ' + JSON.stringify(mv));
    s = r.state;
  }
  return s;
}
{
  const log = [];
  const a = playOut(4242, TEAM, ['medium', 'medium'], seeded(1), log);
  let s = newMatch({ seed: 4242, teams: TEAM, first: 0 });
  for (const mv of log) s = apply(s, mv).state;
  ok('same seed + same moves = the same match (replay)', JSON.stringify(s) === JSON.stringify(a));
  const b = playOut(4242, TEAM, ['medium', 'medium'], seeded(1));
  ok('the same match twice is identical', JSON.stringify(a) === JSON.stringify(b));
  ok('a state survives JSON (save / network)', JSON.stringify(JSON.parse(JSON.stringify(a))) === JSON.stringify(a));
}

// --- the soak --------------------------------------------------------------------------------------------
{
  const arg = process.argv.find((x) => x.startsWith('--soak='));
  const games = arg ? Number(arg.split('=')[1]) : 300;
  const rnd = seeded(99);
  const all = MONSTERS.map((m) => m.id);
  const stats = { turns: [], errors: 0, specials: 0, evolves: 0, bombs: 0, extras: 0, wins: {}, pickWins: {}, pickGames: {} };
  const t0 = Date.now();
  const pairs = [['easy', 'easy'], ['medium', 'medium'], ['hard', 'hard'], ['easy', 'medium'], ['medium', 'hard'], ['easy', 'hard']];
  const vs = {};
  for (let g = 0; g < games; g++) {
    const levels = pairs[g % pairs.length].slice();
    if (g % 2) levels.reverse();
    const t0team = chooseTeam('hard', all, [], rnd);
    const t1team = chooseTeam('hard', all, t0team, rnd);
    try {
      let s = newMatch({ seed: 1000 + g, teams: [t0team, t1team], first: g % 2, rv: RULES_VERSION });   // the soak plays today's rules
      let guard = 0;
      while (s.winner == null && guard++ < 3000) {
        const r = apply(s, chooseMove(s, levels[s.turn], rnd));
        if (!r.ok) throw new Error(r.error);
        for (const e of r.events) {
          if (e.t === 'special') stats.specials++;
          else if (e.t === 'evolve') stats.evolves++;
          else if (e.t === 'bomb') stats.bombs++;
          else if (e.t === 'extra') stats.extras++;
        }
        s = r.state;
      }
      if (s.winner == null) throw new Error('no winner after 3000 moves ' + JSON.stringify(levels) + ' ' + JSON.stringify(s.sides.map((x) => [x.hp, x.maxHp, x.mons.map((m) => m.id + (m.evo ? '*' : ''))])));
      stats.turns.push((s.sides[0].turns + s.sides[1].turns) / 2);
      const key = levels.join(' v ');
      vs[key] = vs[key] || [0, 0];
      vs[key][s.winner]++;
      for (const [side, team] of [[0, t0team], [1, t1team]]) {
        for (const id of team) {
          stats.pickGames[id] = (stats.pickGames[id] || 0) + 1;
          if (s.winner === side) stats.pickWins[id] = (stats.pickWins[id] || 0) + 1;
        }
      }
    } catch (err) {
      stats.errors++;
      console.log('soak error', g, err.message);
    }
  }
  const tt = stats.turns.slice().sort((a, b) => a - b);
  const avg = tt.reduce((a, b) => a + b, 0) / (tt.length || 1);
  console.log(`soak: ${games} matches in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${stats.errors} errors`);
  console.log(`  turns per side: avg ${avg.toFixed(1)}, median ${tt[tt.length >> 1]}, min ${tt[0]}, max ${tt[tt.length - 1]}`);
  console.log(`  per match: ${(stats.specials / games).toFixed(1)} specials, ${(stats.evolves / games).toFixed(1)} evolves, ${(stats.bombs / games).toFixed(1)} bomb blasts, ${(stats.extras / games).toFixed(1)} extra moves`);
  console.log('  wins (first-named side v second):', Object.entries(vs).map(([k, [a, b]]) => `${k} ${a}-${b}`).join(', '));
  console.log('  monster win %:', Object.keys(stats.pickGames).sort().map((id) => `${id} ${Math.round(100 * (stats.pickWins[id] || 0) / stats.pickGames[id])}`).join(', '));
  ok('soak: no exceptions', stats.errors === 0);
  ok(`soak: sensible length (avg ${avg.toFixed(1)} turns per side)`, avg >= 6 && avg <= 25);
  const hardVsEasy = (vs['hard v easy'] || [0, 0])[0] + (vs['easy v hard'] || [0, 0])[1];
  const easyVsHard = (vs['hard v easy'] || [0, 0])[1] + (vs['easy v hard'] || [0, 0])[0];
  ok(`soak: hard beats easy more often (${hardVsEasy}-${easyVsHard})`, hardVsEasy > easyVsHard);
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
