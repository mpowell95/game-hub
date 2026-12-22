// game-stats-global.js - IN-SCOPE COPY for Monopoly Deal's own nested service worker
// (business-deal/sw.js). MUST stay byte-identical to the canonical ../js/game-stats-global.js.
//
// Why a copy instead of the original path: BD's page is controlled exclusively by its own nested
// SW (the more specific of the two scopes), so ALL of its fetches - including this script's, at
// `../js/game-stats-global.js` - are served through BD's OWN cache/fetch handler, not the root
// hub's. The original file lived outside BD's own ASSETS list, so a device that only ever
// installed /business-deal/ and later went offline would 404 this script, leaving
// window.__ghStats undefined for the rest of that session (ARCH-REVIEW.md S4-1). Copying it into
// BD's own directory and adding it to business-deal/sw.js's ASSETS makes it precache-able within
// BD's own scope - the "in-scope copy" fix from S5-1, without restructuring the double-SW setup.
//
// ---- everything below is the canonical file, verbatim ----
//
// game-stats-global.js - a CLASSIC (non-module) port of game-stats.js's recorder, for the
// launch-out games that are not ES modules (Monopoly Deal, Parchis). It writes the SAME
// localStorage['gamehub.stats'] shape with the SAME per-game `_leg` legacy-fold guard, so it
// interoperates cleanly with the ES-module game-stats.js used by the hub, Connect Four, and
// Chinchon (whoever runs first folds a legacy store; the flag makes the other skip). Exposes
// window.__ghStats.record(gameId, difficulty, won). Fully guarded: never throws, never blocks a game.
// record(gameId, difficulty, won, drained, mode, detail, log): `log` and __ghStats.logPlayData(gameId,
// what, data, {mode, diff, key}) are PRIVATE (2026-11-16): the play log's `x` only, never the stats store.

(function () {
  'use strict';
  var STATS_KEY = 'gamehub.stats';
  var OWNER_KEY = 'gamehub.stats.owner.v1';
  var CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
  var GAMES = ['connect4', 'chinchon', 'business', 'parchis'];

  function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function bucket() { return { played: 0, won: 0, lost: 0 }; }

  // WHOSE stats these are. Mirrors game-stats.js's resolveStore(), minus the ownership CLAIM: this
  // is a secondary writer, so it only ever READS who the owner is and never records one. When no
  // owner has been recorded yet it uses the device-wide store, which is precisely what the ES-module
  // recorder does at the moment it claims - so the two agree either way. Keep in step with
  // game-stats.js; test-recorder-contract.mjs pins the shared surface.
  function activeCode() {
    try {
      var p = JSON.parse(localStorage.getItem('gamehub.profile') || 'null');
      var c = (p && typeof p.playerId === 'string' ? p.playerId : '').replace(/^\s+|\s+$/g, '').toUpperCase();
      return CODE_RE.test(c) ? c : null;
    } catch (e) { return null; }
  }
  function activeStatsKey() {
    var code = activeCode();
    if (!code) return STATS_KEY;
    var o = readJSON(OWNER_KEY);
    if (!o || !o.code || o.code === code) return STATS_KEY;
    return 'gamehub.stats.p.' + code;
  }

  // The device-wide legacy stores belong to whoever owned the original store here; folding them into
  // a second player's forked store would hand them the first player's history. Latch the fold-once
  // guards instead, exactly as game-stats.js's latchLegacyGuards does.
  function latchLegacyGuards(st) {
    for (var i = 0; i < 2; i++) st.games[['chinchon', 'business'][i]]._leg = true;
  }

  function normalize(raw) {
    var st = (raw && typeof raw === 'object') ? raw : {};
    st.version = st.version || 1;
    if (!st.games || typeof st.games !== 'object') st.games = {};
    for (var i = 0; i < GAMES.length; i++) {
      var g = st.games[GAMES[i]] || (st.games[GAMES[i]] = {});
      if (!g.total) g.total = bucket();
      if (!g.byDiff || typeof g.byDiff !== 'object') g.byDiff = {};
    }
    return st;
  }

  function foldLegacy(st, gameId, legacyKey, map) {
    var g = st.games[gameId];
    if (g._leg) return;
    var L = readJSON(legacyKey);
    if (L) {
      var t = map(L);
      if ((t.played | 0) > 0) {
        g.total.played += t.played | 0; g.total.won += t.won | 0; g.total.lost += t.lost | 0;
        g.byDiff.legacy = { played: t.played | 0, won: t.won | 0, lost: t.lost | 0 };
      }
    }
    g._leg = true;
  }

  // THE RATE GATE (2026-10-29): the same 30 results per game per minute as game-stats.js's
  // tooFast(), on the same `gamehub.rate.v1` record, refused BEFORE the store is read, each refusal
  // counted in `blocked` (it rides the stats mirror as `rate`). Keep in step with tooFast().
  var RATE_KEY = 'gamehub.rate.v1';
  var RATE_WINDOW_MS = 60000;
  var RATE_MAX = 30;
  function tooFast(gameId, now) {
    var rec = readJSON(RATE_KEY);
    if (!rec || typeof rec !== 'object') rec = { seen: {}, blocked: {} };
    if (!rec.seen || typeof rec.seen !== 'object') rec.seen = {};
    if (!rec.blocked || typeof rec.blocked !== 'object') rec.blocked = {};
    var stamps = Array.isArray(rec.seen[gameId]) ? rec.seen[gameId] : [];
    var recent = [];
    for (var i = 0; i < stamps.length; i++) if (isFinite(stamps[i]) && now - stamps[i] < RATE_WINDOW_MS) recent.push(stamps[i]);
    if (recent.length >= RATE_MAX) {
      var b = rec.blocked[gameId] || { n: 0, firstAt: now };
      b.n = (b.n | 0) + 1; b.lastAt = now; b.firstAt = b.firstAt || now;
      rec.blocked[gameId] = b;
      rec.seen[gameId] = recent;
      try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch (e) { /* nothing to do */ }
      console.warn('[game-stats-global] "' + gameId + '" result REFUSED: ' + RATE_MAX + '+ results in ' + (RATE_WINDOW_MS / 1000) + 's is faster than anyone can play. Nothing was recorded.');
      return true;
    }
    recent.push(now);
    rec.seen[gameId] = recent;
    try { localStorage.setItem(RATE_KEY, JSON.stringify(rec)); } catch (e) { /* a full disk must not block a real play */ }
    return false;
  }

  // THE PLAY LOG (2026-10-29): every accepted result, queued exactly as js/play-log-queue.js's
  // appendPlayLog does (`gamehub.playlog.v1`, newest 3,000 kept), for js/play-log.js to send from the
  // next hub page. Evidence only, never read back. Keep in step with appendPlayLog().
  // EVERY TOUCH AND KEY (2026-11-24, Matt: "EVERY thing like this in EVERY game MUST be logged"): the same
  // input report `i` and input log as js/play-log-queue.js (keep in step): counts on every entry; the full log
  // of a result's touches and keys queued in INPUT_KEY for js/play-log.js to send to playInput/<CODE>/<id>.
  var INPUT_KEY = 'gamehub.playinput.v1', INPUT_MAX = 200, N_MAX = 12000, MOVE_MS = 50;
  var inC = { t: 0, p: 0, u: 0, c: 0 }, inLog = null, inLastMove = 0, inLastReal = 0;
  // Kept from load (2026-11-25): a script that later replaces these on Event.prototype does not switch the block off.
  var inStop = (function () { try { return Event.prototype.stopImmediatePropagation; } catch (e) { return null; } })();
  var inPrev = (function () { try { return Event.prototype.preventDefault; } catch (e) { return null; } })();
  var inLive = (function () { try { return !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname); } catch (e) { return false; } })();
  var inPointer = (function () { try { return 'PointerEvent' in window; } catch (e) { return false; } })();
  function inTok(kind, data, fake, isMove) {
    var now = Date.now();
    if (!inLog) inLog = { t0: now, last: now, pt: '', toks: [], len: 0, cut: 0 };
    var tk = (now - inLog.last) + (fake ? '!' : '') + kind + data;
    if (inLog.len + tk.length + 1 > N_MAX - 300) {   // room for the labels: the whole text must fit N_MAX (2026-11-26)
      if (isMove) { inLog.mcut = (inLog.mcut | 0) + 1; return; }   // cut = presses lost, mcut = moves lost (2026-11-25)
      var drop = -1;
      for (var q = 0; q < inLog.toks.length; q++) if (/^\d+!?m/.test(inLog.toks[q])) { drop = q; break; }
      if (drop < 0) { inLog.cut++; return; }
      inLog.len -= inLog.toks[drop].length + 1; inLog.toks.splice(drop, 1); inLog.mcut = (inLog.mcut | 0) + 1;
    }
    inLog.toks.push(tk); inLog.len += tk.length + 1; inLog.last = now;
  }
  (function watchInput() {
    try {
      if (typeof window === 'undefined' || !window.addEventListener) return;
      var types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'mousedown', 'mousemove', 'keydown'];
      var on = function (e) {
        var real = e.isTrusted, ty = e.type;
        if (real && ty === 'keydown' && e.repeat) return;          // a held key is not a press (2026-11-25)
        if (ty === 'click') {                                     // a made-up .click() outside a real tap: counted, never blocked
          if (!real && Date.now() - inLastReal > 1000) { inC.c++; try { inTok('l', '', true, false); } catch (err) { /* counted */ } }
          return;
        }
        if (real) inLastReal = Date.now();
        if (real) { inC.t++; if (/down|start/.test(ty)) inC.p++; } else inC.u++;
        try {
          var logIt = !real || ty === 'touchmove' || (inPointer ? (ty.indexOf('pointer') === 0 || ty === 'keydown') : true);
          if (logIt) {
            if (ty === 'keydown') {
              var tg = e.target, ed = tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable);
              inTok('k', ed ? 'T' : String(e.key || '?').slice(0, 12).replace(/\s/g, '_'), !real, false);
            } else {
              var pt = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
              var xy = Math.round(pt.clientX || 0) + ',' + Math.round(pt.clientY || 0);
              if (/down|start/.test(ty)) { inTok('d', xy, !real, false); if (inLog && !inLog.pt) inLog.pt = e.pointerType || (ty.indexOf('touch') === 0 ? 'touch' : 'mouse'); }
              else if (/up|end/.test(ty)) inTok('u', xy, !real, false);
              else if (ty === 'pointercancel') inTok('c', xy, !real, false);
              else if (((e.buttons | 0) > 0 || e.pointerType === 'touch' || ty === 'touchmove') && Date.now() - inLastMove >= MOVE_MS) { inLastMove = Date.now(); inTok('m', xy, !real, true); }
            }
          }
        } catch (err) { /* the count above still stands */ }
        if (!real && inLive) { try { (inStop || e.stopImmediatePropagation).call(e); (inPrev || e.preventDefault).call(e); } catch (err) { /* still counted */ } }
      };
      for (var k = 0; k < types.length; k++) window.addEventListener(types[k], on, { capture: true, passive: false });
      window.addEventListener('click', on, { capture: true, passive: true });
    } catch (e) { console.error('[game-stats-global] input report not started', e); }
  })();
  function takeInput(isResult) {
    var ic = { t: inC.t, p: inC.p, u: inC.u }; if (inC.c) ic.c = inC.c;
    var out = { i: JSON.stringify(ic), n: null };
    if (isResult) {
      if (inLog && inLog.toks.length) {
        var o = { v: 1, t0: inLog.t0, w: Math.round(window.innerWidth || 0), h: Math.round(window.innerHeight || 0), pt: inLog.pt || '' };
        if (inLog.cut) o.cut = inLog.cut;
        if (inLog.mcut) o.mcut = inLog.mcut;
        o.ev = inLog.toks.join(' ');
        out.n = JSON.stringify(o);
        // Never over N_MAX (the database refuses it, and it held back every touch log after it): oldest moves go first.
        while (out.n.length > N_MAX && inLog.toks.length) {
          var mi = -1; for (var q = 0; q < inLog.toks.length; q++) if (/^\d+!?m/.test(inLog.toks[q])) { mi = q; break; }
          if (mi >= 0) { inLog.toks.splice(mi, 1); o.mcut = (o.mcut | 0) + 1; } else { inLog.toks.shift(); o.cut = (o.cut | 0) + 1; }
          o.ev = inLog.toks.join(' '); out.n = JSON.stringify(o);
        }
      }
      inC = { t: 0, p: 0, u: 0, c: 0 }; inLog = null;
    }
    return out;
  }
  function queueInput(code, id, t, n) {
    try {
      var iq = readJSON(INPUT_KEY); if (!Array.isArray(iq)) iq = [];
      iq.push({ c: code, id: id, t: t, n: n });
      var keep = iq.slice(-INPUT_MAX);
      for (var tries = 0; tries < 4; tries++) {
        try { localStorage.setItem(INPUT_KEY, JSON.stringify(keep)); return; }
        catch (e) { console.error('[game-stats-global] input log not saved; keeping fewer', keep.length, e); keep = keep.slice(-Math.max(1, keep.length >> 1)); }
      }
    } catch (e) { console.error('[game-stats-global] input log not queued', e); }
  }

  var PLAYLOG_KEY = 'gamehub.playlog.v1';
  var PLAYLOG_MAX = 3000;
  var playSeq = 0;
  function notePlay(gameId, fn, args, m, d, x) {
    try {
      var code = activeCode();
      if (!code) return;
      var q = readJSON(PLAYLOG_KEY);
      if (!Array.isArray(q)) q = [];
      var t = Date.now();
      var a = [];
      for (var i = 0; i < args.length; i++) a.push(args[i] === undefined ? null : args[i]);
      q.push({ c: code, id: t + '-' + (playSeq++ % 10000), t: t, g: String(gameId).slice(0, 24), f: String(fn).slice(0, 40), a: JSON.stringify(a).slice(0, 1600) });
      if (m) q[q.length - 1].m = String(m).slice(0, 150);
      if (d) q[q.length - 1].d = String(d).slice(0, 400);
      if (x) q[q.length - 1].x = String(x).slice(0, X_MAX);
      var inp = takeInput(fn !== 'quitLoss');   // the quit marker leaves the taps to its loss (2026-11-26)
      q[q.length - 1].i = inp.i;
      localStorage.setItem(PLAYLOG_KEY, JSON.stringify(q.slice(-PLAYLOG_MAX)));
      if (inp.n) queueInput(code, q[q.length - 1].id, t, inp.n);
    } catch (e) { console.error('[game-stats-global] play not logged', e); }
  }

  // PRIVATE PLAY DATA (2026-11-16, Matt: "ALL data from ALL games played should be recorded ... somewhere
  // that only I can see"): the same play log `x` as js/game-stats.js privateLog/logPlayData (keep in step).
  // ANY data (lists, boards, every move) as JSON, at most X_MAX characters (a longer one keeps its first
  // part and says `_cut`). It goes ONLY to the admin play log, never into the stats store.
  var X_MAX = 20000;
  function privateLog(log) {
    var v = log;
    if (typeof v === 'function') v = v();
    if (v == null) return null;
    var o = {};
    if (typeof v === 'object' && !Array.isArray(v)) { for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = v[k]; }
    else o.data = v;
    if (!Object.keys(o).length) return null;
    var j = JSON.stringify(o);
    return j.length <= X_MAX ? j : JSON.stringify({ _cut: j.length, part: j.slice(0, X_MAX - 60) });
  }
  /** A play that counts for nothing (a game with no computer, abandoned) or a play's own extra lines:
   *  `{ g, e: what (<= 12 chars), k: key (<= 40), m: mode, x: JSON }` in the play log only. Never a
   *  stat, never read back, never throws. Returns the entry's id or null. */
  function logPlayData(gameId, what, data, opts) {
    try {
      opts = opts || {};
      var code = activeCode();
      if (!code || !gameId) return null;
      var x = privateLog(data);
      var mk = '';
      try { mk = modeKey(opts.mode); } catch (e) { mk = ''; }
      var t = Date.now();
      var en = { c: code, id: t + '-' + (playSeq++ % 10000), t: t, g: String(gameId).slice(0, 24), e: String(what || 'data').slice(0, 12) };
      if (opts.key != null) en.k = String(opts.key).slice(0, 40);
      if (mk) en.m = (mk + '@' + (String(opts.diff == null ? '' : opts.diff).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || '-')).slice(0, 150);
      if (x) en.x = String(x).slice(0, X_MAX);
      var q = readJSON(PLAYLOG_KEY);
      if (!Array.isArray(q)) q = [];
      q.push(en);
      localStorage.setItem(PLAYLOG_KEY, JSON.stringify(q.slice(-PLAYLOG_MAX)));
      return en.id;
    } catch (e) { console.error('[game-stats-global] private play data not logged', gameId, what, e); return null; }
  }

  // WHICH MODE the game was (2026-10-30): the same `byMode` and key as js/game-stats.js withMode/modeKey
  // (keep in step). `mode` is a flat object of the options that define the game; the bucket is the
  // difficulty as given. Additive; a game called without `mode` records exactly as before.
  function modeKey(mode) {
    if (!mode || typeof mode !== 'object') return '';
    var ks = Object.keys(mode).sort(), parts = [];
    for (var i = 0; i < ks.length; i++) {
      var v = mode[ks[i]];
      if (v == null || v === '' || typeof v === 'object' || typeof v === 'function') continue;
      var kk = String(ks[i]).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16);
      var vv = String(v).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
      if (kk && vv) parts.push(kk + '=' + vv);
    }
    return parts.join('|').slice(0, 120);
  }
  function noteMode(g, mk, d, won) {
    try {
      if (!g.byMode || typeof g.byMode !== 'object' || Array.isArray(g.byMode)) g.byMode = {};
      var m = g.byMode[mk] && typeof g.byMode[mk] === 'object' ? g.byMode[mk] : (g.byMode[mk] = {});
      var dk = String(d).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || '-';
      var b = m[dk] && typeof m[dk] === 'object' ? m[dk] : (m[dk] = bucket());
      b.played = (b.played | 0) + 1;
      if (won === true) b.won = (b.won | 0) + 1;
      else if (won === false) b.lost = (b.lost | 0) + 1;
    } catch (e) { console.error('[game-stats-global] mode not noted', e); }
  }

  // PER-MATCH DETAIL (2026-11-16, Matt: "save all data"): the same `g.dt` as js/game-stats.js
  // cleanDetail/noteDetail (keep in step): numbers/booleans ADD into dt.<key>, strings count
  // dt.<key>.<value>, dt._n = results with detail. `detail` is a flat object or a function returning one.
  var DT_RE = /[^A-Za-z0-9_-]/g;
  function cleanDetail(detail) {
    try { if (typeof detail === 'function') detail = detail(); } catch (e) { console.error('[game-stats-global] the DETAIL threw; recorded without it', e); return null; }
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
    var c = {}, f = {}, n = 0, ks = Object.keys(detail);
    for (var i = 0; i < ks.length && n < 24; i++) {
      var k = String(ks[i]).replace(DT_RE, '').slice(0, 16);
      if (!k || k === '_n') continue;
      var v = detail[ks[i]];
      if (typeof v === 'boolean') { c[k] = v ? 1 : 0; n++; }
      else if (typeof v === 'number') { if (isFinite(v) && v >= 0 && v <= 1e9) { c[k] = Math.floor(v); n++; } }
      else if (typeof v === 'string') { var sv = v.replace(DT_RE, '').slice(0, 24); if (sv) { f[k] = sv; n++; } }
    }
    return n ? { c: c, f: f } : null;
  }
  function noteDetail(g, dt) {
    try {
      if (!g.dt || typeof g.dt !== 'object' || Array.isArray(g.dt)) g.dt = {};
      var t = g.dt, k;
      t._n = Math.max(0, +t._n || 0) + 1;
      for (k in dt.c) { if (t[k] != null && typeof t[k] !== 'number') continue; t[k] = Math.max(0, +t[k] || 0) + dt.c[k]; }
      for (k in dt.f) {
        if (t[k] != null && (typeof t[k] !== 'object' || Array.isArray(t[k]))) continue;
        var m = t[k] || (t[k] = {});
        m[dt.f[k]] = Math.max(0, +m[dt.f[k]] || 0) + 1;
      }
    } catch (e) { console.error('[game-stats-global] detail not noted', e); }
  }

  function pageGame(gameId) {
    try {
      if (typeof location === 'undefined') return true;   // no page (the node tests): nothing to tell apart
      var p = String(location.pathname || '');
      if (/\/business-deal\//.test(p)) return gameId === 'business';
      if (/\/parchis\//i.test(p) || /\/parch%C3%ADs\//i.test(p)) return gameId === 'parchis';
      return false;
    } catch (e) { return false; }
  }
  function record(gameId, difficulty, won, drained, mode, detail, log) {
    try {
      if (GAMES.indexOf(gameId) < 0) return true;   // nothing that could ever be counted
      // ONE GAME PER PAGE (2026-11-25, the red-team review): window.__ghStats is reachable from any console on these
      // pages, and it used to record Connect Four or Chinchón wins too, with no play log behind them. Only the page's own
      // game records here now (Monopoly Deal's page: 'business'; Parchís's: 'parchis').
      if (!pageGame(gameId)) { console.error('[game-stats-global] "' + gameId + '" is not this page\'s game; not recorded'); return false; }
      // A queued backlog (drainPending) is not a burst of play: it skips the gate, like
      // game-stats.js's drainPendingResults, and is logged as 'record(queued)'.
      if (!drained && tooFast(gameId, Date.now())) return true;   // refused, and counted as refused
      var mk = '';
      try { mk = modeKey(mode); } catch (e) { mk = ''; }
      var dt = null;
      try { dt = cleanDetail(detail); } catch (e) { dt = null; }
      var dLog = null;
      try { if (dt) { var o = {}, kk; for (kk in dt.c) o[kk] = dt.c[kk]; for (kk in dt.f) o[kk] = dt.f[kk]; dLog = JSON.stringify(o).slice(0, 400); } } catch (e) { dLog = null; }
      // `log` (2026-11-16): the play's private data, ONLY to the play log's `x` (privateLog above).
      var xLog = null;
      try { xLog = privateLog(log); } catch (e) { console.error('[game-stats-global] the LOG could not be read; recorded without it', e); xLog = null; }
      notePlay(gameId, drained ? 'record(queued)' : 'record', [gameId, difficulty, won], mk ? mk + '@' + String(difficulty) : '', dLog, xLog);
      var key = activeStatsKey();
      // Stats that cannot be read are never written over (2026-12-22, game-stats.js readStore): the result waits instead.
      if (!storeReadable(key)) return queueResult(key, gameId, difficulty, won, mk, dt);
      var st = normalize(readJSON(key));
      if (key !== STATS_KEY) latchLegacyGuards(st);
      else {
        foldLegacy(st, 'chinchon', 'chinchon-stats', function (c) { return { played: c.games | 0, won: c.wins | 0, lost: c.losses | 0 }; });
        foldLegacy(st, 'business', 'bd-stats', function (b) { return { played: b.played | 0, won: b.won | 0, lost: b.lost | 0 }; });
      }
      var g = st.games[gameId];
      var d = String(difficulty == null ? '' : difficulty).toLowerCase().replace(/^\s+|\s+$/g, '') || 'unknown';
      var b = g.byDiff[d] || (g.byDiff[d] = bucket());
      g.total.played += 1; b.played += 1;
      if (won === true) { g.total.won += 1; b.won += 1; }
      else if (won === false) { g.total.lost += 1; b.lost += 1; }
      if (mk) noteMode(g, mk, difficulty, won);
      if (dt) noteDetail(g, dt);
      st.updatedAt = new Date().toISOString();
      try { localStorage.setItem(key, JSON.stringify(st)); }
      catch (e) { console.error('[game-stats-global] the stats write failed; the result is queued', e); return queueResult(key, gameId, difficulty, won, mk, dt); }
      noteActivity(key, gameId, Date.now());
      return true;
    } catch (e) { console.error('[game-stats-global] result not recorded', e); return false; }
  }
  // A RESULT THAT COULD NOT BE SAVED (2026-12-22) waits in game-stats.js's own queue, in the PLAIN shape its drainQueued()
  // applies on the next hub or game load. True once it is safely queued. Keep in step with queueResult() there.
  function queueResult(key, gameId, difficulty, won, mk, dt) {
    try {
      var q = readJSON('gamehub.pendingResults.v1');
      if (!Array.isArray(q)) q = [];
      var en = { at: Date.now(), id: Math.random().toString(36).slice(2, 10), k: key, game: gameId, diff: difficulty, won: won };
      if (mk) en.m = { key: mk, diff: String(difficulty == null ? '' : difficulty).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || '-', dt: dt || null };
      q.push(en);
      localStorage.setItem('gamehub.pendingResults.v1', JSON.stringify(q));
      return true;
    } catch (e) { console.error('[game-stats-global] the result could not be saved OR queued; it is lost. Free some storage.', gameId, e); return false; }
  }
  /** False for a store game-stats.js readStore() calls 'blocked', 'damaged', or 'missing'. Keep in step. */
  function storeReadable(key) {
    var text;
    try { text = localStorage.getItem(key); } catch (e) { return false; }
    if (text != null) {
      try { var o = JSON.parse(text); return !!o && typeof o === 'object' && !Array.isArray(o); } catch (e) { return false; }
    }
    var sig = readJSON('gamehub.syncSig.v1');
    if (!sig || !((+sig.n || 0) > 0)) return true;
    var id = null;
    try { id = localStorage.getItem('gamehub.deviceId'); } catch (e) { return false; }
    return sig.id !== (key === STATS_KEY ? id : id + '-' + activeCode());
  }

  // WHEN this game was played: the same `gamehub.activity.v1` stamp as game-stats.js's
  // stampActivity()/activityWeek() (2026-10-11). Keep in step with it.
  function noteActivity(key, gameId, now) {
    try {
      var all = readJSON('gamehub.activity.v1');
      if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
      var a = all[key] && typeof all[key] === 'object' ? all[key] : (all[key] = {});
      var g = a[gameId] && typeof a[gameId] === 'object' ? a[gameId] : (a[gameId] = {});
      if (!g.w || typeof g.w !== 'object' || Array.isArray(g.w)) g.w = {};
      var d = new Date(now);
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
      var wk = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
      g.w[wk] = (g.w[wk] | 0) + 1;
      if (!(+g.first > 0) || now < +g.first) g.first = now;
      if (!(+g.last > 0) || now > +g.last) g.last = now;
      localStorage.setItem('gamehub.activity.v1', JSON.stringify(all));
    } catch (e) { /* never break the game */ }
  }

  // F1 (durability, ARCH-REVIEW.md S4-1/S5-1): drain any Monopoly Deal plays that were queued
  // (business-deal/js/ui.js's _recordResult) because __ghStats wasn't available at game-end. This
  // runs once, right here, the moment this script itself loads successfully - i.e. exactly the
  // "next BD load where __ghStats works" case. Through the SAME `record()` above, so it's the
  // proper recorder, not a bespoke write path.
  var PENDING_STATS_KEY = 'gamehub.bd.pendingStats.v1';
  function drainPending() {
    try {
      var q = readJSON(PENDING_STATS_KEY);
      if (!Array.isArray(q) || !q.length) return;
      // Each leaves the queue only once it is stored or safely queued (2026-12-22; it used to go whatever happened).
      var left = [];
      for (var i = 0; i < q.length; i++) {
        var e = q[i];
        if (e && !record(e.game, e.diff, e.won, true, e.mode, e.dt || null, e.x || null)) left.push(e);
      }
      if (left.length) localStorage.setItem(PENDING_STATS_KEY, JSON.stringify(left)); else localStorage.removeItem(PENDING_STATS_KEY);
      console.warn('[game-stats-global] drained ' + (q.length - left.length) + ' pending Monopoly Deal stat(s) that were queued while __ghStats was unavailable');
    } catch (e) { /* never break the game */ }
  }

  // QUITTING A GAME AGAINST THE COMPUTER (2026-10-29): a game with no resume (Monopoly Deal) ARMS its
  // loss once the player has moved, in the same `gamehub.quitLoss.v1` marker game-stats.js uses
  // (armQuitLoss): { f: 'recordResult', a: [gameId, difficulty, false], c, k, t }. The real result
  // DROPS it; a quit TAKES it (records the loss once); a page that died mid-game leaves it for the
  // next load of the game, or the hub after 30 minutes (js/game-stats.js settleQuitLosses).
  var QUIT_KEY = 'gamehub.quitLoss.v1';
  function readQuit() { var q = readJSON(QUIT_KEY); return q && typeof q === 'object' && !Array.isArray(q) ? q : {}; }
  function writeQuit(q) { try { localStorage.setItem(QUIT_KEY, JSON.stringify(q)); } catch (e) { console.error('[game-stats-global] quit-loss marker not saved', e); } }
  // KEPT FRESH WHILE PLAYED (2026-10-29, second pass): the hub settles a marker 30+ minutes old, so a
  // long game open in another window could be settled as a loss and later record its real result
  // too. A marker this page armed is refreshed every minute (and by `touchQuit` on every turn), and
  // `quitLost` tells the game when its marker was taken anyway (a page frozen that long), so it
  // records nothing more: that game already counted.
  var armedHere = {};
  var tick = null;
  function quitTick() {
    var ids = Object.keys(armedHere);
    if (!ids.length) { if (tick) { clearInterval(tick); tick = null; } return; }
    var q = readQuit(), changed = false;
    for (var i = 0; i < ids.length; i++) if (q[ids[i]]) { q[ids[i]].t = Date.now(); changed = true; }
    if (changed) writeQuit(q);
  }
  function keepFresh(gameId) {
    armedHere[gameId] = true;
    if (!tick && typeof setInterval === 'function') {
      tick = setInterval(quitTick, 60 * 1000);
      if (tick && typeof tick.unref === 'function') tick.unref();
    }
  }
  function armQuit(gameId, difficulty, mode) {
    if (GAMES.indexOf(gameId) < 0) return;
    var q = readQuit();
    q[gameId] = { f: 'recordResult', a: [gameId, difficulty, false], c: activeCode(), k: activeStatsKey(), t: Date.now() };
    // The mode rides with the marker in game-stats.js modeTag's shape, so the hub settles it the same way.
    if (modeKey(mode)) q[gameId].m = { m: mode, d: difficulty == null ? '' : String(difficulty), s: null };
    writeQuit(q);
    keepFresh(gameId);
  }
  /** The game is still being played: refresh its marker's time. */
  function touchQuit(gameId) {
    var q = readQuit();
    if (!q[gameId]) return false;
    q[gameId].t = Date.now();
    writeQuit(q);
    keepFresh(gameId);
    return true;
  }
  /** This page armed `gameId`'s loss and someone else has since recorded it. */
  function quitLost(gameId) { return !!armedHere[gameId] && !readQuit()[gameId]; }
  function dropQuit(gameId) {
    delete armedHere[gameId];
    var q = readQuit();
    if (!q[gameId]) return;
    delete q[gameId];
    writeQuit(q);
  }
  function quitArmed(gameId) { return !!readQuit()[gameId]; }
  /** Record the armed loss once. True when it was recorded (the marker is dropped first). */
  function takeQuit(gameId) {
    var q = readQuit();
    var m = q[gameId];
    if (!m || (m.k && m.k !== activeStatsKey())) return false;
    delete armedHere[gameId];
    delete q[gameId];
    writeQuit(q);
    notePlay(gameId, 'quitLoss', ['recordResult', m.t]);
    var a = Array.isArray(m.a) ? m.a : [];
    record(gameId, a[1], false, false, m.m && typeof m.m === 'object' ? m.m.m : null);
    return true;
  }

  (typeof self !== 'undefined' ? self : this).__ghStats = { record: record, armQuit: armQuit, dropQuit: dropQuit, quitArmed: quitArmed, takeQuit: takeQuit, touchQuit: touchQuit, quitLost: quitLost, logPlayData: logPlayData };
  drainPending();
})();
