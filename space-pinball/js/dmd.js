// space-pinball/js/dmd.js - the dot-matrix display above the table: 128 x 32 amber dots, its own
// 5 x 7 pixel font (drawn at x1, x2 or x3). Shows the score, the ball and the bonus multiplier, the
// table's call-outs (JACKPOT, MULTIBALL...) and the end-of-ball bonus count. It redraws only when its
// dots change.

import { MISSIONS, BONUS_LINE } from './game.js';

const COLS = 128, ROWS = 32;
const F = {
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 17, 31, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  ' ': [0, 0, 0, 0, 0, 0, 0], ',': [0, 0, 0, 0, 0, 2, 4], '.': [0, 0, 0, 0, 0, 0, 4], '!': [4, 4, 4, 4, 4, 0, 4],
  '-': [0, 0, 0, 31, 0, 0, 0], '/': [1, 1, 2, 4, 8, 16, 16], ':': [0, 4, 4, 0, 4, 4, 0], '?': [14, 17, 1, 2, 4, 0, 4],
  '+': [0, 4, 4, 31, 4, 4, 0], "'": [4, 4, 8, 0, 0, 0, 0], '=': [0, 0, 31, 0, 31, 0, 0],
};
// narrow glyphs (their used columns): punctuation takes less room so a big score fits
const NARROW = { ',': [2, 3], '.': [2, 3], '!': [2, 3], ':': [2, 3], "'": [2, 4], ' ': [0, 2] };

function plain(s) {
  return String(s).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
/** Each letter and its accent (2026-12-21: Spanish read "MISION"): [base, mark], mark = 'acute' | 'tilde' | 'umlaut' | ''. */
function marked(s) {
  const out = [];
  for (const ch of String(s).toUpperCase().normalize('NFC')) {
    const d = ch.normalize('NFD');
    const mk = d.includes('́') ? 'acute' : d.includes('̃') ? 'tilde' : d.includes('̈') ? 'umlaut' : '';
    out.push([d.replace(/[̀-ͯ]/g, '')[0] || ch, mk]);
  }
  return out;
}
function glyphCols(ch) {
  const n = NARROW[ch];
  return n ? n : [0, 4];
}
export function textWidth(s, k = 1) {
  let w = 0;
  for (const ch of plain(s)) { const [a, b] = glyphCols(ch); w += (b - a + 1) * k + k; }
  return Math.max(0, w - k);
}

export function createDmd(canvas) {
  const ctx = canvas.getContext('2d');
  const buf = new Uint8Array(COLS * ROWS);
  let last = '';
  let off = null, pitch = 1, dpr = 1;
  const queue = [];
  let cur = null;
  let attractT = 0;

  function resize(cssW, cssH, ratio) {
    dpr = Math.min(ratio || 1, 2.5);
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
    pitch = canvas.width / COLS;
    off = document.createElement('canvas');
    off.width = canvas.width; off.height = canvas.height;
    const g = off.getContext('2d');
    g.fillStyle = '#0b0603'; g.fillRect(0, 0, off.width, off.height);
    g.fillStyle = 'rgba(255,120,20,0.09)';
    const r = pitch * 0.36;
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) { g.beginPath(); g.arc((x + 0.5) * pitch, (y + 0.5) * pitch, r, 0, 7); g.fill(); }
    last = '';
  }

  // ---- drawing into the dot buffer -----------------------------------------------------------------
  function clear() { buf.fill(0); }
  function dot(x, y, v = 2) { if (x >= 0 && x < COLS && y >= 0 && y < ROWS) buf[y * COLS + x] = Math.max(buf[y * COLS + x], v); }
  function text(s, x, y, k = 1, v = 2) {
    let cx = x;
    for (const [ch, mk] of marked(s)) {
      const rows = F[ch] || F['?'];
      const [a, b] = glyphCols(ch);
      for (let r = 0; r < 7; r++) {
        for (let c = a; c <= b; c++) {
          if (rows[r] & (1 << (4 - c))) for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) dot(cx + (c - a) * k + dx, y + r * k + dy, v);
        }
      }
      // the accent sits on the row above the letter
      const cols = mk === 'acute' ? [2, 3] : mk === 'tilde' ? [1, 2, 3] : mk === 'umlaut' ? [1, 3] : [];
      for (const c of cols) for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) dot(cx + (c - a) * k + dx, y - k + dy, v);
      cx += (b - a + 1) * k + k;
    }
    return cx;
  }
  function center(s, y, k, v) { text(s, Math.round((COLS - textWidth(s, k)) / 2), y, k, v); }
  /** The biggest size (3, 2, 1) at which `s` fits the width. */
  function fitK(s, max = 3, room = COLS - 2) { for (let k = max; k > 1; k--) if (textWidth(s, k) <= room) return k; return 1; }

  // ---- screens -------------------------------------------------------------------------------------
  function scoreScreen(G, tr) {
    const mc = G.missions && G.missions.cur;
    if (mc) {
      // a mission running: its name and the seconds left, in place of the ball and multiplier
      // its name, how many of its goal are made, and the seconds left (2026-12-21: the goal was never shown)
      const def = MISSIONS[mc.i];
      const line = tr(def.name) + ' ' + Math.min(mc.n, def.goal) + '/' + def.goal + ' ' + Math.max(0, Math.ceil(mc.t));
      center(line, 1, 1, Math.ceil(mc.t) <= 5 && Math.floor(attractT * 4) % 2 ? 1 : 2);
    } else if (G.nova) center('SUPERNOVA', 1, 1, Math.floor(attractT * 6) % 2 ? 1 : 2);
    else {
      const ballTxt = tr('dmd_ball') + ' ' + G.ball;
      text(ballTxt, 1, 1, 1, 1);
      if (G.mult > 1) { const s = G.mult + 'X'; text(s, COLS - 1 - textWidth(s), 1, 1, 1); }
      if (G.saveT > 0) center(tr('dmd_save'), 1, 1, 1);
    }
    const sc = fmt(G.score);
    const k = fitK(sc, 3);
    center(sc, k === 3 ? 10 : k === 2 ? 14 : 17, k, 2);
  }
  function messageScreen(m, tr) {
    const tt = m.t;
    const big = String(tr(m.text)).toUpperCase();
    const sub = m.sub ? String(tr(m.sub)).toUpperCase() : '';
    const blink = m.flash && Math.floor(tt * 8) % 2 === 1;
    // big words: one line if it fits at x2, else two lines
    const words = big.split(' ');
    if (sub) {
      const k = fitK(big, 2);
      center(big, 2, k, blink ? 1 : 2);
      const k2 = fitK(sub, 2);
      center(sub, k2 === 2 ? 17 : 21, k2, 2);
    } else if (fitK(big, 3) >= 2 || words.length === 1) {
      const k = fitK(big, 3);
      center(big, Math.round((ROWS - 7 * k) / 2), k, blink ? 1 : 2);
    } else {
      const mid = Math.ceil(words.length / 2);
      const l1 = words.slice(0, mid).join(' '), l2 = words.slice(mid).join(' ');
      const k = Math.min(fitK(l1, 2), fitK(l2, 2));
      center(l1, 1, k, blink ? 1 : 2); center(l2, 17, k, blink ? 1 : 2);
    }
    // a sweep of dots under a big moment
    if (m.big) for (let x = 0; x < COLS; x++) if ((x + Math.floor(tt * 40)) % 8 === 0) { dot(x, 0, 1); dot(COLS - 1 - x, ROWS - 1, 1); }
  }
  function bonusScreen(B, tr) {
    const t = B.t;
    const i = Math.min(B.lines.length, Math.floor(t / BONUS_LINE));
    if (i < B.lines.length) {
      const [name, v] = B.lines[i];
      center(tr('dmd_' + name.toLowerCase()), 2, 2, 2);
      center(fmt(v), 18, 2, 2);
    } else if (t < B.skip) {
      center(tr('dmd_bonus') + ' ' + fmt(B.base), 2, 1, 2);
      center('X ' + B.mult, 14, 2, 2);
    } else {
      center(tr('dmd_total'), 2, 1, 2);
      const s = fmt(B.total); center(s, 12, fitK(s, 2), 2);
    }
  }
  function attractScreen(tr, best) {
    const phase = Math.floor(attractT / 3) % 3;
    if (phase === 0) { center('PINBALL', 4, 3, 2); }
    else if (phase === 1) { center(tr('dmd_best'), 2, 2, 2); const s = fmt(best || 0); center(s, 18, fitK(s, 2), 2); }
    else { center('NEBULA', 4, 3, 2); }
    for (let x = 0; x < COLS; x++) if ((x + Math.floor(attractT * 30)) % 12 < 2) { dot(x, 0, 1); dot(COLS - 1 - x, ROWS - 1, 1); }
  }

  function paint() {
    const key = buf.join('');
    if (key === last) return;
    last = key;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (off) ctx.drawImage(off, 0, 0); else ctx.clearRect(0, 0, canvas.width, canvas.height);
    const r = pitch * 0.42;
    // halo pass, then the cores
    ctx.fillStyle = 'rgba(255,120,20,0.20)';
    for (let i = 0; i < buf.length; i++) if (buf[i] === 2) { const x = i % COLS, y = (i / COLS) | 0; ctx.beginPath(); ctx.arc((x + 0.5) * pitch, (y + 0.5) * pitch, r * 1.55, 0, 7); ctx.fill(); }
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i];
      if (!v) continue;
      const x = i % COLS, y = (i / COLS) | 0;
      ctx.fillStyle = v === 2 ? '#ffb347' : 'rgba(255,150,50,0.72)';
      ctx.beginPath(); ctx.arc((x + 0.5) * pitch, (y + 0.5) * pitch, r, 0, 7); ctx.fill();
    }
  }

  return {
    resize,
    /** Queue a call-out: { text, sub, big, flash, long }. A bonus or a new ball clears the queue. */
    show(m) {
      if (m.bonus) { queue.length = 0; cur = null; return; }
      if (m.ball) { queue.length = 0; cur = { text: 'dmd_ball_n', sub: null, ball: m.ball, t: 0, dur: 1.4 }; return; }
      const item = { ...m, t: 0, dur: m.long ? 2.6 : m.big ? 2.0 : 1.4 };
      if (m.big) { queue.length = 0; cur = item; return; }
      if (queue.length > 2) queue.shift();
      queue.push(item);
    },
    update(dt, G, tr, best) {
      clear();
      attractT += dt;
      if (cur) { cur.t += dt; if (cur.t >= cur.dur) cur = null; }
      if (!cur && queue.length) cur = queue.shift();
      if (G.demo) attractScreen(tr, best);
      else if (G.phase === 'over') {
        if (Math.floor(attractT / 2) % 2 === 0) center(tr('dmd_game_over'), 9, 2, 2);
        else { const sc = fmt(G.score); center(sc, 9, fitK(sc, 2), 2); }
      }
      else if (G.phase === 'bonus' && G.bonus) bonusScreen(G.bonus, tr);
      else if (cur && cur.ball) { center(tr('dmd_ball') + ' ' + cur.ball, 9, 2, 2); }
      else if (cur) messageScreen(cur, tr);
      else scoreScreen(G, tr);
      paint();
    },
    reset() { queue.length = 0; cur = null; },
  };
}

function fmt(n) { return (Math.max(0, Math.floor(n))).toLocaleString('en-US'); }
