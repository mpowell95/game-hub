// space-pinball/js/dmd.js - the dot-matrix display above the table: 128 x 32 amber dots, its own
// 5 x 7 pixel font (drawn at x1, x2 or x3). Shows the score, the ball and the bonus multiplier, the
// table's call-outs (JACKPOT, MULTIBALL...) and the end-of-ball bonus count. It redraws only when its
// dots change.

import { MISSIONS, BONUS_COUNT } from './game.js';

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
  // a real comma: a 2x2 dot and a tail that drops below the line (2026-12-21: the thousands read as a dot)
  ' ': [0, 0, 0, 0, 0, 0, 0], ',': [0, 0, 0, 0, 0, 6, 6, 2, 4], '.': [0, 0, 0, 0, 0, 6, 6], '!': [4, 4, 4, 4, 4, 0, 4],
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
  // the score counts up to the real one (2026-12-23): a big shot rolls the digits for a moment
  let shown = 0;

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
      for (let r = 0; r < rows.length; r++) {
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
  // The score stays on the display during call-outs (2026-12-21: it vanished for up to 4 s): a call-out takes the top
  // rows and the score sits small on the bottom row.
  const GOAL_T = 1.6;   // seconds each goal line shows
  function scoreScreen(G, tr) {
    const mc = G.missions && G.missions.cur;
    if (mc) {
      // a mission running: its name, how many of its goal are made, and the seconds left
      const def = MISSIONS[mc.i];
      const line = tr(def.name) + ' ' + Math.min(mc.n, def.goal) + '/' + def.goal + ' ' + Math.max(0, Math.ceil(mc.t));
      center(line, 1, 1, Math.ceil(mc.t) <= 5 && Math.floor(attractT * 4) % 2 ? 1 : 2);
    } else if (G.nova) center('SUPERNOVA', 1, 1, Math.floor(attractT * 6) % 2 ? 1 : 2);
    else {
      // the top row cycles: the ball (with the ball save's seconds), then what to shoot next (game.js goals)
      const goals = G.saveT > 0 || !G.goals ? [] : G.goals();
      const slot = Math.floor(attractT / GOAL_T) % (goals.length + 1);
      if (slot === 0) {
        text(tr('dmd_ball') + ' ' + G.ball, 1, 1, 1, 1);
        if (G.saveT > 0) center(tr('dmd_save') + ' ' + Math.ceil(G.saveT), 1, 1, 2);
        if (G.mult > 1) { const s = G.mult + 'X'; text(s, COLS - 1 - textWidth(s), 1, 1, 1); }
      } else center(tr(goals[slot - 1]), 1, 1, 2);
    }
    const sc = fmt(shownScore(G));
    const k = fitK(sc, 3);
    center(sc, k === 3 ? 9 : k === 2 ? 13 : 17, k, 2);
  }
  function shownScore(G) { return G.score - shown < 10 ? G.score : Math.floor(shown / 10) * 10; }
  /** The score, small, on the bottom row (under a call-out). */
  function scoreLine(G) { center(fmt(shownScore(G)), 24, 1, 1); }
  function messageScreen(m, tr, G) {
    const tt = m.t;
    const big = String(tr(m.text)).toUpperCase();
    const sub = m.sub ? String(tr(m.sub)).toUpperCase() : '';
    const blink = m.flash && Math.floor(tt * 8) % 2 === 1;
    const words = big.split(' ');
    if (sub) {
      // one of the two lines big (x2) when it fits, the other small; the score's row stays clear
      const kb = fitK(big, 2), ks = kb === 2 ? 1 : fitK(sub, 2);
      center(big, kb === 2 ? 1 : 0, kb, blink ? 1 : 2);
      center(sub, kb === 2 ? 16 : ks === 2 ? 9 : 11, ks, 2);
    } else if (fitK(big, 3) >= 2 || words.length === 1) {
      const k = Math.min(2, fitK(big, 3));
      center(big, k === 2 ? 4 : 8, k, blink ? 1 : 2);
    } else {
      const mid = Math.ceil(words.length / 2);
      center(words.slice(0, mid).join(' '), 2, 1, blink ? 1 : 2); center(words.slice(mid).join(' '), 11, 1, blink ? 1 : 2);
    }
    if (m.big) for (let x = 0; x < COLS; x++) if ((x + Math.floor(tt * 40)) % 8 === 0) dot(x, 0, 1);
    if (m.big && tt < 0.5) {
      // a burst of dots out from the middle behind the words (2026-12-23)
      const r = tt * 150;
      for (let a = 0; a < 48; a++) { const th = a * Math.PI / 24; dot(Math.round(64 + Math.cos(th) * r), Math.round(15 + Math.sin(th) * r * 0.35), 1); }
    }
    if (G) scoreLine(G);
  }
  /** The end-of-ball bonus, one screen (2026-12-21): a mission the drain ended first, then the bonus counting up. */
  function bonusScreen(B, tr) {
    const t = B.t;
    if (B.tilt) { if (Math.floor(t * 4) % 2 === 0 || t > 0.8) center('TILT', 6, 3, 2); return; }
    if (B.lost && t < B.t0) {
      center(tr(B.lost), 4, fitK(tr(B.lost), 2), 2);
      center(tr('OVER'), 19, 1, 2);
      return;
    }
    const k = Math.max(0, Math.min(1, (t - (B.t0 || 0)) / BONUS_COUNT));
    center(tr('dmd_bonus') + (B.mult > 1 ? ' X' + B.mult : ''), 1, 1, 2);
    const s = fmt(k >= 1 ? B.total : Math.round(B.total * k / 100) * 100);
    center(s, 11, fitK(s, 2), 2);
  }
  // ---- Strike Lanes (2026-12-25): the frame, the roll, and its clock on the top row; the ten frames' marks (X, /, -,
  // numbers) in a row of boxes; the bowling score big underneath. Call-outs (STRIKE!, SPARE!, 7 PINS) as Nebula's.
  /** The ten frame boxes at row y: frames 1-9 eleven dots wide, the tenth nineteen (three marks). `cur` = this frame. */
  function frameRow(G, y, cur) {
    const sc = G.bowl ? G.bowl() : { frames: [] };
    for (let i = 0; i < 10; i++) {
      const x0 = i * 12, w = i < 9 ? 11 : 20;
      const on = i + 1 === cur;
      const v = on ? (Math.floor(attractT * 3) % 2 ? 2 : 1) : 1;
      for (let x = x0; x < x0 + w; x++) { dot(x, y - 1, v); dot(x, y + 7, v); }
      if (i > 0) for (let yy = y - 1; yy <= y + 7; yy++) dot(x0 - 1, yy, 1);
      const f = sc.frames[i];
      if (!f) continue;
      const m = f.marks;
      if (m.length === 1 && m[0] === 'X' && i < 9) text('X', x0 + 3, y, 1, 2);
      else m.forEach((c, j) => text(c, x0 + j * 6, y, 1, 2));
    }
  }
  function lanesScreen(G, tr) {
    let head = tr('dmd_frame') + ' ' + G.frame + '  ' + tr('dmd_roll') + ' ' + G.roll;
    const secs = Math.max(0, Math.ceil(G.rollT));
    const clock = '0:' + String(secs).padStart(2, '0');
    if (textWidth(head) + textWidth(clock) + 4 > COLS) head = tr('dmd_f') + G.frame + ' ' + tr('dmd_r') + G.roll;
    text(head, 0, 0, 1, 2);
    if (G.rollActive) text(clock, COLS - textWidth(clock), 0, 1, secs <= 5 && Math.floor(attractT * 4) % 2 ? 1 : 2);
    else if (G.saveT > 0) text(tr('dmd_save'), COLS - textWidth(tr('dmd_save')), 0, 1, 1);
    frameRow(G, 10, G.frame);
    const s = String(G.score);
    center(s, 19, 2, 2);
  }
  function lanesOver(G, tr) {
    if (Math.floor(attractT / 2.5) % 2 === 0) { center(tr('dmd_game_over'), 1, 1, 2); center(String(G.score), 11, 3, 2); return; }
    frameRow(G, 2, 0);
    center(String(G.score), 14, 2, 2);
  }
  function attractScreen(tr, best, lanes) {
    if (lanes) {
      const phase = Math.floor(attractT / 3) % 3;
      if (phase === 0) center('PINBALL', 4, 3, 2);
      else if (phase === 1) { center(tr('dmd_best'), 2, 2, 2); center(String(best || 0), 18, 2, 2); }
      else { const n = tr('dmd_lanes_name'); center(n, 8, fitK(n, 2), 2); }
      for (let x = 0; x < COLS; x++) if ((x + Math.floor(attractT * 30)) % 12 < 2) { dot(x, 0, 1); dot(COLS - 1 - x, ROWS - 1, 1); }
      return;
    }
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
      if (m.roll) { if (queue.length > 2) queue.shift(); queue.push({ roll: m.roll, t: 0, dur: 1.0 }); return; }
      const item = { ...m, t: 0, dur: m.long ? 2.2 : m.big ? 1.7 : 1.1 };
      if (m.big) { queue.length = 0; cur = item; return; }
      if (queue.length > 2) queue.shift();
      queue.push(item);
    },
    update(dt, G, tr, best) {
      clear();
      attractT += dt;
      if (G.demo || G.phase === 'over' || G.score < shown) shown = G.score;
      else shown = G.score - (G.score - shown) * Math.exp(-dt * 6);
      if (cur) { cur.t += dt; if (cur.t >= cur.dur) cur = null; }
      if (!cur && queue.length) cur = queue.shift();
      const lanes = G.table === 'lanes';
      if (G.demo) attractScreen(tr, best, lanes);
      else if (lanes && G.phase === 'over') lanesOver(G, tr);
      else if (lanes && cur && cur.roll) { center(tr('dmd_frame') + ' ' + cur.roll.frame, 1, 2, 2); center(tr('dmd_roll') + ' ' + cur.roll.roll, 18, 1, 2); center(String(G.score), 25, 1, 1); }
      else if (lanes && cur) messageScreen(cur, tr, null);
      else if (lanes) lanesScreen(G, tr);
      else if (G.phase === 'over') {
        if (Math.floor(attractT / 2) % 2 === 0) center(tr('dmd_game_over'), 9, 2, 2);
        else { const sc = fmt(G.score); center(sc, 9, fitK(sc, 2), 2); }
      }
      else if (G.phase === 'bonus' && G.bonus) bonusScreen(G.bonus, tr);
      else if (cur && cur.ball) { center(tr('dmd_ball') + ' ' + cur.ball, 4, 2, 2); scoreLine(G); }
      else if (cur) messageScreen(cur, tr, G);
      else scoreScreen(G, tr);
      paint();
    },
    reset() { queue.length = 0; cur = null; },
  };
}

function fmt(n) { return (Math.max(0, Math.floor(n))).toLocaleString('en-US'); }
