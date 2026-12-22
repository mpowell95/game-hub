// brick-blitz/js/run-save.js - a run that never got to end is never lost (Matt, 2026-12-22: "Never lose a players score").
// While a run is live, ui.js keeps its score here about once a second (and at once when the app is hidden or closed). If the
// app is killed or reloaded, the next hub start (js/hub.js) or the next visit to the game records it, once, and takes
// it off. One key per player and run: `gamehub.brickblitz.run.v1.<code>.<id>`, so another player on the phone never
// gets it. A run still being played in another tab holds a lock named after it and is left alone.
import { recordBrickBlitz, withMode, activeCode } from '../../js/game-stats.js';

export const RUN_PREFIX = 'gamehub.brickblitz.run.v1.';
const live = new Set();   // runs being played on this page
const mine = () => RUN_PREFIX + (activeCode() || '-') + '.';
const lockName = (key) => 'lock:' + key;

/** A new run: { key, keep(data), done() }. `keep` stores its latest state; `done` = recorded, or nothing to keep. */
export function openRun() {
  const key = mine() + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  live.add(key);
  let release = null;
  try {
    if (navigator.locks) navigator.locks.request(lockName(key), () => new Promise((r) => { if (live.has(key)) release = r; else r(); })).catch(() => {});
  } catch { /* no locks here: the `live` set still covers this page */ }
  const end = () => { live.delete(key); if (release) release(); };
  return {
    keep(data) {
      try { localStorage.setItem(key, JSON.stringify(data)); return true; }
      catch (err) { console.error('[brickblitz] the live run could not be kept', err); return false; }
    },
    done() { try { localStorage.removeItem(key); } catch (err) { console.error('[brickblitz] a recorded run was not taken off', err); } end(); },
    /** The recorder refused it: stay stored, so the next start tries again. */
    leave: end,
  };
}

/** Record one run (live or recovered). `d` = { mode, diff, score, extras, log }. The stats, or null when refused. */
export function recordRun(d) {
  const st = withMode(() => ({ m: d.mode }), d.diff, () => recordBrickBlitz(d.score, d.diff, d.extras), () => ({ hi: d.score, log: () => d.log }));
  if (!st) console.warn('[brickblitz] result not recorded (rate gate or store refused it)');
  return st;
}

function recoverOne(key) {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(key) || 'null'); } catch { d = null; }
  if (!d || !(d.score > 0) || !d.diff) return false;
  // Launches and paddle hits are left out: the trip wires match them to THIS page's touches, and those were another page's.
  const { go, ph, ...log } = d.log || {};   // eslint-disable-line no-unused-vars
  if (!recordRun({ ...d, log: { ...log, end: 'closed', at: d.at } })) return false;
  localStorage.removeItem(key);
  return true;
}
/** Record every run this player left unfinished. Resolves to how many were recorded. Never throws. */
export async function recoverRuns() {
  let n = 0;
  try {
    const pre = mine(), keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(pre) && !live.has(k)) keys.push(k); }
    for (const k of keys) {
      if (navigator.locks) await navigator.locks.request(lockName(k), { ifAvailable: true }, (l) => { if (l && recoverOne(k)) n++; });
      else if (recoverOne(k)) n++;
    }
  } catch (err) { console.error('[brickblitz] an unfinished run could not be recorded; it stays stored', err); }
  return n;
}
