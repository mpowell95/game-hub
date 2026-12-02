// js/page-watch.js - WHAT ELSE IS RUNNING IN THE PAGE (2026-12-02, Matt: "Is there anything we can add or do to get
// more insight into how exactly he's cheating?" ... "build whichever combination of tests you believe will be
// successful"). A report only: it never blocks, changes or slows a game, and nothing reads it back on the phone.
//
// Two halves:
//  1. The page (startPageWatch, from js/hub.js): compared with a clean copy of the browser's own built-ins (a blank
//     frame made for a moment), it lists built-in functions that were replaced, names added to the built-in
//     prototypes or to window, every <script> in the page, scripts and frames added after it loaded, and files
//     fetched from any other site. Sent as one play-log entry { g: 'hub', e: 'page', x } (js/play-log-queue.js,
//     admins and the reader key only) when what it finds differs from the last one this browser sent.
//  2. The games (watchNote / stackHere / protoSnap / protoDiff): a game whose numbers may change only by its own
//     code notes any other change, with WHERE it came from (the call stack: the file and line that made it), and
//     any of its methods swapped out. Ball Run (ball-run/js/sim.js) and Snake (snake/js/game.js) carry it in the
//     run's private log; the server reads it there.
// THE LAW: nothing here writes player data; a phone with no player code logs nothing.
import { appendPlayLog, onAppend } from './play-log-queue.js';

const SENT_KEY = 'gamehub.pageWatch.v1';
const MAX_LIST = 40;
const HOME = (() => { try { return location.origin; } catch { return ''; } })();
const OK_HOSTS = /(^|\.)(googleapis\.com|gstatic\.com|firebaseio\.com|firebasedatabase\.app|cloudfunctions\.net|firebaseapp\.com|github\.io)$/;
const PROTOS = ['Object', 'Array', 'Function', 'EventTarget', 'Node', 'Element', 'HTMLElement', 'Document', 'Event', 'Touch',
  'TouchEvent', 'PointerEvent', 'MouseEvent', 'KeyboardEvent', 'HTMLCanvasElement', 'CanvasRenderingContext2D',
  'WebGLRenderingContext', 'WebGL2RenderingContext', 'Performance', 'Storage', 'Promise', 'Map', 'Set', 'Number', 'Math',
  'JSON', 'Date', 'Reflect', 'Window'];
const WIN_FNS = ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'fetch', 'queueMicrotask', 'addEventListener', 'dispatchEvent', 'matchMedia', 'getComputedStyle'];

const safe = (fn, d = null) => { try { const v = fn(); return v === undefined ? d : v; } catch { return d; } };
const hash = (s) => { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
const short = (s, n = 160) => String(s == null ? '' : s).replace(/\s+/g, ' ').slice(0, n);
const where = (u) => { const s = String(u || ''); return HOME && s.startsWith(HOME) ? s.slice(HOME.length) : s; };

// ---- added scripts and frames, from the moment this module runs --------------------------------------------------
const added = [];
function nodeInfo(n) {
  const tag = String(n.tagName || '').toLowerCase();
  const src = n.src || n.getAttribute && n.getAttribute('src') || '';
  const body = tag === 'script' && !src ? String(n.textContent || '') : '';
  return { tag, at: Date.now(), ...(src ? { src: short(where(src), 200) } : {}), ...(body ? { len: body.length, h: hash(body), head: short(body, 200) } : {}), ...(n.id ? { id: short(n.id, 40) } : {}) };
}
try {
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    new MutationObserver((recs) => {
      for (const r of recs) for (const n of r.addedNodes || []) {
        const tag = String(n && n.tagName || '');
        if ((tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'EMBED' || tag === 'OBJECT') && !(n.dataset && n.dataset.pw)) {
          if (added.length < MAX_LIST) added.push(nodeInfo(n));
          kick('added');
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
} catch { /* no DOM */ }

// ---- notes from games ---------------------------------------------------------------------------------------------
const notes = [];   // { g, what, n, at, stack } across this page's life (the newest MAX_LIST kinds)
/** Where the caller was called from: the stack, our own site's address shortened. Cheap enough for a rare event. */
export function stackHere() {
  const s = safe(() => String(new Error().stack || ''), '');
  return s.split('\n').filter((l) => !/page-watch\.js|^Error$/.test(l.trim())).slice(0, 14)
    .map((l) => (HOME ? l.split(HOME).join('') : l).trim()).filter(Boolean).join(' | ').slice(0, 1400);
}
/** A game's number changed by something other than the game: counted, and the first few of each kind keep a stack.
 *  Returns the note (the game keeps its own copy for its run log). Never throws. */
export function watchNote(g, what, list) {
  try {
    const key = `${g}:${what}`;
    let e = notes.find((q) => q.key === key);
    if (!e) { e = { key, g, what, n: 0, at: Date.now(), stacks: [] }; if (notes.length < MAX_LIST) notes.push(e); }
    e.n++;
    let stack = null;
    if (e.stacks.length < 3) { stack = stackHere(); if (!e.stacks.includes(stack)) e.stacks.push(stack); }
    if (Array.isArray(list)) {
      let m = list.find((q) => q.what === what);
      if (!m) { m = { what, n: 0, stacks: [] }; if (list.length < 12) list.push(m); }
      m.n++;
      if (stack && m.stacks.length < 3 && !m.stacks.includes(stack)) m.stacks.push(stack);
    }
    if (e.n === 1) kick('note');
  } catch { /* a report never stops a game */ }
}
/** Every method and accessor a class's prototype has now, to compare later (protoDiff). */
export function protoSnap(cls) {
  const out = {};
  try { for (const k of Object.getOwnPropertyNames(cls.prototype)) { const d = Object.getOwnPropertyDescriptor(cls.prototype, k); out[k] = d.value || d.get || d.set || null; } } catch { /* none */ }
  return { cls, out };
}
/** The prototype's names that were replaced, removed or added since protoSnap. */
export function protoDiff(snap) {
  const res = [];
  try {
    const p = snap.cls.prototype, now = Object.getOwnPropertyNames(p);
    for (const k of now) { const d = Object.getOwnPropertyDescriptor(p, k); const v = d.value || d.get || d.set || null; if (!(k in snap.out)) res.push(`+${k}`); else if (v !== snap.out[k]) res.push(`~${k}`); }
    for (const k of Object.keys(snap.out)) if (!now.includes(k)) res.push(`-${k}`);
  } catch { /* none */ }
  return res.slice(0, 20);
}
/** One object's own copy of a method (set on the instance, hiding the class's). */
export function ownMethods(obj, names) {
  const res = [];
  try { for (const k of names) if (Object.prototype.hasOwnProperty.call(obj, k)) res.push(k); } catch { /* none */ }
  return res;
}

// ---- the page, against a clean copy of the browser's built-ins ----------------------------------------------------
function cleanRealm() {
  const f = document.createElement('iframe');
  f.dataset.pw = '1';
  f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'display:none';
  (document.body || document.documentElement).appendChild(f);
  return f;
}
export function pageFindings() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  let f = null;
  try {
    f = cleanRealm();
    const W = f.contentWindow;
    const toStr = W.Function.prototype.toString;
    const isNative = (fn) => { try { return /\[native code\]\s*\}\s*$/.test(toStr.call(fn)); } catch { return false; } };
    const replaced = [], extra = [];
    const look = (label, mine, ref) => {
      if (!mine || !ref) return;
      const refNames = new Set(safe(() => Object.getOwnPropertyNames(ref), []));
      for (const k of safe(() => Object.getOwnPropertyNames(mine), [])) {
        const d = safe(() => Object.getOwnPropertyDescriptor(mine, k));
        if (!d) continue;
        if (!refNames.has(k)) { if (extra.length < MAX_LIST) extra.push(`${label}.${k}${d.get || d.set ? ' (get/set)' : ''}`); continue; }
        for (const fn of [d.value, d.get, d.set]) if (typeof fn === 'function' && !isNative(fn)) { if (replaced.length < MAX_LIST) replaced.push(`${label}.${k}: ${short(safe(() => toStr.call(fn), ''), 120)}`); break; }
      }
    };
    for (const n of PROTOS) {
      look(`${n}.prototype`, safe(() => window[n] && window[n].prototype), safe(() => W[n] && W[n].prototype));
      if (['Object', 'Math', 'JSON', 'Date', 'Reflect', 'Function'].includes(n)) look(n, safe(() => window[n]), safe(() => W[n]));
    }
    look('performance', safe(() => Object.getPrototypeOf(window.performance)), safe(() => Object.getPrototypeOf(W.performance)));
    for (const k of WIN_FNS) { const fn = safe(() => window[k]); if (typeof fn === 'function' && !isNative(fn) && replaced.length < MAX_LIST) replaced.push(`window.${k}: ${short(safe(() => toStr.call(fn), ''), 120)}`); }
    // names on window the browser itself does not have (ours are in this list too; a new one stands out)
    const refWin = new Set(safe(() => Object.getOwnPropertyNames(W), []));
    const globals = safe(() => Object.getOwnPropertyNames(window), []).filter((k) => !refWin.has(k) && !/^\d+$/.test(k)).sort().slice(0, 120);
    const scripts = [...document.scripts].filter((s) => !(s.dataset && s.dataset.pw)).map((s) => s.src
      ? (where(s.src).startsWith('/') ? null : short(where(s.src), 200))
      : `inline ${String(s.textContent || '').length} ${hash(s.textContent || '')}`).filter(Boolean).slice(0, MAX_LIST);
    const files = [];
    for (const r of safe(() => performance.getEntriesByType('resource'), [])) {
      let u = null; try { u = new URL(r.name); } catch { continue; }
      if (u.origin === HOME || u.protocol === 'data:' || u.protocol === 'blob:' || OK_HOSTS.test(u.hostname)) continue;
      const s = short(u.origin + u.pathname, 200);
      if (!files.includes(s) && files.length < MAX_LIST) files.push(s);
    }
    const frames = safe(() => window.frames.length, 0) - 1;   // minus the clean copy made just now
    return { replaced, extra, globals, scripts, added: added.slice(), files, frames,
      notes: notes.map(({ g, what, n, at, stacks }) => ({ g, what, n, at, stacks })) };
  } catch (err) {
    return { err: short(err && err.message, 120) };
  } finally {
    try { f && f.remove(); } catch { /* gone */ }
  }
}

function code() {
  try { const p = JSON.parse(localStorage.getItem('gamehub.profile') || 'null'); return String((p && p.playerId) || '').trim().toUpperCase(); } catch { return ''; }
}
let started = false, timer = 0, lastFp = null;
/** Check the page now and log it if what it finds is not what this browser last sent. */
export function checkPage(why = 'check') {
  try {
    const c = code();
    if (!c) return false;
    const x = pageFindings();
    if (!x) return false;
    // `notes` counts and times change every run; the fingerprint keeps only what was found, so a repeat sends nothing
    const fp = hash(JSON.stringify({ ...x, added: x.added.map((a) => [a.tag, a.src, a.h]), notes: x.notes.map((q) => [q.g, q.what, q.stacks]) }));
    if (lastFp == null) lastFp = safe(() => JSON.parse(localStorage.getItem(SENT_KEY) || 'null'), null)?.fp || '';
    if (fp === lastFp) return false;
    lastFp = fp;
    try { localStorage.setItem(SENT_KEY, JSON.stringify({ fp, at: Date.now() })); } catch { /* still sent */ }
    appendPlayLog(c, { g: 'hub', e: 'page', x: JSON.stringify({ why, ...x }).slice(0, 19000) });
    return true;
  } catch { return false; }
}
function kick(why) {
  if (!started) return;
  clearTimeout(timer);
  timer = setTimeout(() => checkPage(why), 1500);
}
/** From the hub, once: a first look after the page settles, then again after every result and anything added. */
export function startPageWatch() {
  if (started || typeof document === 'undefined') return;
  started = true;
  setTimeout(() => checkPage('open'), 3000);
  try { onAppend((e) => { if (e && e.f) kick('result'); }); } catch { /* none */ }
}

export default { startPageWatch, checkPage, pageFindings, watchNote, stackHere, protoSnap, protoDiff, ownMethods };
