// snake/js/game.js — the classic phone Snake engine. Pure state machine: no DOM, no timers, no
// rendering — the UI owns the clock and calls step() per tick, which is what makes this file
// headless-testable (snake/js/test.js) the same way every other engine in this repo is.
//
// Classic rules (the old phone kind, deliberately):
//   - The arena is a walled COLS x ROWS grid. Hitting a wall ends the run. No wrap-around.
//   - Eating food grows the snake by one and scores one. Food never spawns on the snake.
//   - Running into your own body ends the run.
//   - A 180° reversal is impossible: a queued direction opposite to the current heading is
//     dropped (classic behavior — the snake can never eat its own neck).
//
// Difficulty is SPEED only (tick interval, owned by the UI via TICK_MS) — the rules never change.
// The engine exposes an input QUEUE (up to 2 pending turns) so two quick taps within one tick both
// land, one per tick, which is what makes tight corners playable at Hard's tick rate.

export const COLS = 15;
export const ROWS = 17;
export const START_LEN = 3;

/** Difficulty -> tick interval (ms). The UI's loop uses these; tests ignore them. */
export const TICK_MS = { easy: 170, medium: 120, hard: 85 };
export const DIFFS = ['easy', 'medium', 'hard'];

import { watchNote, protoSnap, protoDiff, ownMethods } from '../../js/page-watch.js';

// ONLY THE GAME TURNS THE SNAKE (2026-12-02, Matt: "get more insight into how exactly he's cheating"). The heading may
// change only inside the game's own tick, and a turn may be queued only by the game's own tap or key handler (ui.js,
// through asGame). Anything else, a tick run from outside, a turn pushed straight onto the queue, or a method swapped out,
// is noted with WHERE it came from (the call stack, js/page-watch.js) and goes in the private log (`fw`, `pm`);
// checks/trip-wires/snake.js reads it. A report only: the game plays exactly as before.
let own = 0;
/** Run fn as the game itself (ui.js's tick and steer). */
export function asGame(fn) { own++; try { return fn(); } finally { own--; } }
let GAME_SNAP = null;   // set right after the class below

const DIRS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

export class Game {
  #dir = 'right';   // the heading (dir); private so only the accessor below can change it
  #q = 0;           // turns on the queue that the game's own handler put there
  get dir() { return this.#dir; }
  set dir(v) { if (!own) this._watch('dir'); this.#dir = v; }
  _watch(what) { watchNote('snake', what, this.watch); }
  /** What the private log carries about changes made from outside the game (empty = none). */
  watchReport() {
    const pm = [...(GAME_SNAP ? protoDiff(GAME_SNAP) : []).map((k) => `Game${k}`), ...ownMethods(this, ['step', 'setDirection', '_spawnFood']).map((k) => `game.${k}`)];
    return { ...(this.watch.length ? { fw: this.watch } : {}), ...(pm.length ? { pm } : {}) };
  }

  /** `rng` is injectable (tests pass a seeded one); defaults to Math.random.
   *  `wrap`: when true, walls don't kill — the head re-enters on the opposite side instead
   *  (self-collision still kills either way). */
  constructor(difficulty = 'medium', rng = Math.random, wrap = false) {
    this.difficulty = DIFFS.includes(difficulty) ? difficulty : 'medium';
    this.rng = rng;
    this.wrap = !!wrap;
    // Snake starts horizontal, centered, heading right; head is body[0].
    const cy = Math.floor(ROWS / 2);
    const cx = Math.floor(COLS / 2);
    this.body = [];
    for (let i = 0; i < START_LEN; i++) this.body.push({ x: cx - i, y: cy });
    this.watch = [];            // changes made from outside the game (_watch)
    // dir (#dir above) starts 'right'
    this.queue = [];            // pending direction changes, max 2
    this.food = null;
    this.score = 0;             // food eaten
    this.over = false;
    this.won = false;           // filled the whole grid (theoretical, but handle it)
    this.ticks = 0; this.turns = []; this.foods = []; this.cause = '';   // private play log only (2026-11-16)
    this.eats = [];             // private play log only (2026-11-25): the tick of each food eaten, in order
    this._spawnFood();
  }

  get length() { return this.body.length; }
  /** PRIVATE play data (admin play log only): turns as `<tick><u|d|l|r>`, food cells in order, the tick each was
   *  eaten (`eats`, 2026-11-25), cause of death. */
  privateLog() { return { ...this.watchReport(), ticks: this.ticks, turns: this.turns, foods: this.foods, eats: this.eats, cause: this.won ? 'won' : this.cause, wrap: this.wrap ? 1 : 0, len: this.body.length, head: this.body[0] ? this.body[0].x + ',' + this.body[0].y : null }; }

  /** Queue a turn. Ignored when it would reverse the LAST EFFECTIVE heading (current direction,
   *  or the newest queued turn if there is one) or repeat it. Queue caps at 2. */
  setDirection(dir) {
    if (!own) this._watch('turn');
    if (!DIRS[dir] || this.over) return false;
    const last = this.queue.length ? this.queue[this.queue.length - 1] : this.dir;
    if (dir === last || dir === OPPOSITE[last]) return false;
    if (this.queue.length >= 2) return false;
    this.queue.push(dir);
    this.#q++;
    return true;
  }

  /** Advance one tick. Returns { moved, ate, over, won } for the UI's per-tick effects. */
  step() {
    if (this.over) return { moved: false, ate: false, over: true, won: this.won };
    if (!own) this._watch('step');
    if (this.queue.length > this.#q) this._watch('queue');   // a turn put on the queue without setDirection
    this.#q = Math.min(this.#q, this.queue.length);
    this.ticks++;
    if (this.queue.length) { this.#q = Math.max(0, this.#q - 1); this.dir = this.queue.shift(); if (this.turns.length < 600) this.turns.push(this.ticks + this.dir[0]); }
    const d = DIRS[this.dir];
    let head = { x: this.body[0].x + d.x, y: this.body[0].y + d.y };

    if (head.x < 0 || head.x >= COLS || head.y < 0 || head.y >= ROWS) {
      if (this.wrap) {
        // Re-enter on the opposite side; self-collision below still applies normally.
        head = { x: (head.x + COLS) % COLS, y: (head.y + ROWS) % ROWS };
      } else {
        // Walls kill (classic phone rules).
        this.over = true; this.cause = 'wall';
        return { moved: false, ate: false, over: true, won: false };
      }
    }

    const ate = !!(this.food && head.x === this.food.x && head.y === this.food.y);
    // Self-collision: the tail cell is vacated THIS tick unless we grow, so stepping into the
    // current tail square is legal when not eating — the classic "chase your tail" move.
    const solid = ate ? this.body : this.body.slice(0, -1);
    if (solid.some((c) => c.x === head.x && c.y === head.y)) {
      this.over = true; this.cause = 'self';
      return { moved: false, ate: false, over: true, won: false };
    }

    this.body.unshift(head);
    if (ate) {
      this.score += 1;
      if (this.eats.length < 400) this.eats.push(this.ticks);
      this.food = null;
      if (this.body.length >= COLS * ROWS) { this.over = true; this.won = true; }
      else this._spawnFood();
    } else {
      this.body.pop();
    }
    return { moved: true, ate, over: this.over, won: this.won };
  }

  /** Place food on a uniformly random FREE cell (never on the snake). */
  _spawnFood() {
    const taken = new Set(this.body.map((c) => c.x + ',' + c.y));
    const free = [];
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      if (!taken.has(x + ',' + y)) free.push({ x, y });
    }
    this.food = free.length ? free[Math.floor(this.rng() * free.length) % free.length] : null;
    if (this.food && this.foods.length < 400) this.foods.push(this.food.x + ',' + this.food.y);
  }
}

export default { Game, COLS, ROWS, START_LEN, TICK_MS, DIFFS };
GAME_SNAP = protoSnap(Game);
