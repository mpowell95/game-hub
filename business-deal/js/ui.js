/* =============================================================================
 * ui.js — DOM rendering, human interaction, and game loop for Monopoly Deal
 * -----------------------------------------------------------------------------
 * Recreates the look of the reference "Business" app: bright blue table, AI
 * opponents across the top, authentic Monopoly-Deal card faces, tap-to-enlarge
 * card detail with Flip / Bank / Play / Pass, target selection for multi-player
 * actions, speech bubbles, and toast banners.
 *
 * Supports 2–5 players (you + 1–4 AI). The human plays through HumanAgent, whose
 * async decisions are resolved by taps; the AI uses AIAgent. Both satisfy the
 * same engine agent interface.
 *
 * Loaded after deck.js + game.js + ai.js. Exposes window.UI.
 * ===========================================================================*/
(function (root, factory) {
  root.UI = factory(root.Deck, root.Game, root.AI);
})(typeof self !== 'undefined' ? self : this, function (Deck, GameModule, AI) {
  'use strict';

  const Game = GameModule.Game || GameModule;
  const T = Deck.CARD_TYPES;
  const A = Deck.ACTIONS;
  const REQ = Deck.SET_REQUIREMENTS;
  const RENT = Deck.RENT_VALUES;
  const CM = Deck.COLOR_META;

  const delay = (ms) => new Promise(r => setTimeout(r, ms));
  const centred = (r, w, h) => ({ left: r.left + r.width / 2 - w / 2, top: r.top + r.height / 2 - h / 2, width: w, height: h });
  const elNew = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  // Bump alongside the sw.js cache name on every release so the visible stamp
  // and the cached build always match. They had drifted six builds apart by
  // 2026-09-01 (this said v26 while sw.js was serving v32), which made the
  // stamp on the setup screen - the whole point of which is telling you which
  // build you are on - a lie. Resynced to the cache number; keep them equal.
  const APP_VERSION = 'v54';

  // F1 (durability, ARCH-REVIEW.md S4-1/S5-1): _recordResult's write to window.__ghStats used to
  // be a silent no-op if that global wasn't loaded yet (its own nested SW's cache may not have had
  // it - see business-deal/sw.js). bd-stats still recorded the play locally, but since the
  // unified-store fold-in guard (_leg) is one-time, a play that missed __ghStats could never be
  // folded in later: a permanent, silent under-count on the shared leaderboard. Queueing it here
  // instead means the play is recovered the next time EITHER drain point runs: this device's own
  // game-stats-global.js (drains on its own next successful load) or the hub's game-stats.js,
  // which drains the same key on every hub visit regardless of whether __ghStats ever works on
  // this device.
  const PENDING_STATS_KEY = 'gamehub.bd.pendingStats.v1';
  function _queuePendingStat(game, diff, won, mode, dt, x) {
    try {
      const raw = JSON.parse(localStorage.getItem(PENDING_STATS_KEY) || '[]');
      const list = Array.isArray(raw) ? raw : [];
      list.push({ game: game, diff: diff, won: won, ts: Date.now(), mode: mode || null, dt: dt || null, x: x || null });
      localStorage.setItem(PENDING_STATS_KEY, JSON.stringify(list));
    } catch (e) { console.error('[business-deal] failed to queue pending stat, this play may be lost from the shared leaderboard', e); }
  }

  const LIGHT_BANDS = ['lightblue', 'yellow', 'utility']; // need dark text on band

  // Railroad & Utility are the two "sets" not identified by a vivid color block,
  // so they get an icon; every other set reads from its color. colorLabel()
  // prepends the icon where a color name is shown on a card/chip.
  const COLOR_EMOJI = { railroad: '🚂', utility: '💡' };
  const colorLabel = (color) => (COLOR_EMOJI[color] ? COLOR_EMOJI[color] + ' ' : '') + CM[color].label;

  // AI opponent flavor (names + avatar emoji + header tint).
  const AI_NAMES = ['NobleRep', 'Parker', 'JustVendor', 'Mogul Mae', 'Tycoon Tim', 'Baron Bo'];
  const AI_AVATARS = ['🧑‍💼', '👩‍💼', '🧔', '👨‍🦰', '👩‍🦱', '🧑'];
  const OPP_TINTS = ['#1f8a4c', '#1f5fc8', '#c0392b', '#7d3cc0', '#0e8f8f'];

  // --- Shared hub profile (read-only) ----------------------------------------
  // Monopoly Deal is a separate app that cannot import the hub's ES module, so the
  // read path of js/profile-store.js is inlined here. It reads the profile the hub
  // writes to localStorage["gamehub.profile"] (shared because both deploy under the
  // same origin) and returns { name, emoji, opponents:[{name,emoji,skill:1-3}] }, or
  // null when absent/malformed. Names are stripped of < > so they are safe wherever
  // the UI shows them. Keep in sync with the hub contract.
  const SKILL_TO_DIFF = { 1: 'easy', 2: 'normal', 3: 'hard' };

  // The DISPLAYED difficulty vocabulary. The stored ids stay 'easy'/'normal'/
  // 'hard' forever - they are the byDiff bucket keys inside every player's
  // gamehub.stats and inside players/<id> in Firebase (THE LAW rule 5, and
  // js/difficulty-tiers.js maps 'normal' -> tier 2 on the read path). This is a
  // label-only rename so the middle rung reads "Medium" here like it does on
  // every other game's setup screen and on the leaderboard.
  const DIFF_LABEL = { easy: 'Easy', normal: 'Medium', hard: 'Hard' };
  const DIFF_TIER = { easy: 1, normal: 2, hard: 3 };

  // Ski-slope difficulty shapes, inlined from js/difficulty-tiers.js's
  // diffShapeSVG()/TIER_COLOR the same way readHubProfile() inlines the profile
  // read path: Monopoly Deal is a classic-script app and cannot import the hub's
  // ES modules. Keep in step with that file. Colour is ALWAYS paired with a
  // shape here, never used alone - Matt is red/green colorblind, and these
  // buttons used to signal the selected difficulty by fill colour only.
  const TIER_COLOR = { 1: '#2e9e44', 2: '#1F5FA8', 3: '#1c2430' };
  function diffShapeSVG(tier) {
    const fill = TIER_COLOR[tier] || 'currentColor';
    if (tier === 1) return `<svg viewBox="0 0 20 20" class="bd-dshape" fill="${fill}" aria-hidden="true"><circle cx="10" cy="10" r="8"/></svg>`;
    if (tier === 2) return `<svg viewBox="0 0 20 20" class="bd-dshape" fill="${fill}" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="3"/></svg>`;
    if (tier === 3) return `<svg viewBox="0 0 20 20" class="bd-dshape" fill="${fill}" aria-hidden="true"><rect x="4.9" y="4.9" width="10.2" height="10.2" rx="1.6" transform="rotate(45 10 10)"/></svg>`;
    return '';
  }

  // Remembered setup choice. A one-tap preference, so it is exempt from THE LAW
  // rule 2 (additive writes) exactly as the hub's launcher favorites are - it
  // holds no earned history. Before this the choice lived only in memory, so
  // every fresh open of the app silently reset the difficulty.
  const SETUP_KEY = 'gamehub.bd.setup.v1';
  // The game in progress (2026-11-06, Matt: "yes build it"): written at every move choice,
  // removed once the result is recorded. Holds no earned history (results live in gamehub.stats).
  const SAVE_KEY = 'gamehub.bd.save.v1';
  function loadSave() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
      const ok = s && s.v === 1 && s.game && Array.isArray(s.game.players) && Array.isArray(s.names)
        && s.game.players.length === s.names.length && (s.numAI | 0) >= 1 && (s.numAI | 0) <= 4
        && s.game.players.length === (s.numAI | 0) + 1;
      return ok ? repairForcedDeal1109(s) : null;
    } catch (e) { return null; }
  }
  // ONE-TIME repair (Matt, 2026-11-09: "I'm not being penalized for the games error"). A game bug
  // (cards beyond a full set could not be stolen) left his Forced Deal banked. On his code only,
  // once: the Forced Deal goes from his bank back to his hand, and the play comes back if it is
  // still that turn. Stamped so it never runs again; the save is re-read to verify the write.
  const FIX1109_KEY = 'gamehub.bd.fix1109.v1';
  function repairForcedDeal1109(s) {
    try {
      if (localStorage.getItem(FIX1109_KEY)) return s;
      const prof = JSON.parse(localStorage.getItem('gamehub.profile') || 'null');
      if (!prof || String(prof.playerId || '').toUpperCase() !== 'QZCC4') return s;
      const g = s.game, me = g.players[0];
      const i = (me.bank || []).findIndex(c => c && c.type === T.ACTION && c.action === A.FORCED_DEAL);
      const logs = g.logs || [];
      const at = logs.map(String).lastIndexOf(`${me.name} banks Forced Deal ($3M).`);
      if (i === -1 || at === -1) return s;
      const card = me.bank.splice(i, 1)[0];
      me.hand.push(card);
      const sameTurn = !logs.slice(at + 1).some(l => /^-- Turn /.test(String(l)));
      if (sameTurn && g.currentPlayerIndex === 0) g.playsRemaining = Math.min(3, (g.playsRemaining | 0) + 1);
      localStorage.setItem(SAVE_KEY, JSON.stringify(s));
      const back = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
      if (back && back.game.players[0].hand.some(c => c.id === card.id)) {
        localStorage.setItem(FIX1109_KEY, String(Date.now()));
        console.log('[business-deal] Forced Deal returned to hand (2026-11-09 repair)');
      } else console.error('[business-deal] 2026-11-09 repair: save re-read did not match');
    } catch (e) { console.error('[business-deal] 2026-11-09 repair failed', e); }
    return s;
  }
  // Computer speed (2026-09-28, Matt: "Add a setting for fast computer moves. like we
  // just did for texas hold em"). Scales only the pauses that wait on a COMPUTER: its
  // "X's turn" beat, the pause after each of its plays, and the pause after its Just Say
  // No. Your own feedback, and the "You were attacked!" sheet you tap OK on, are the same
  // at every speed; so are the rules and every decision. Normal is the original pace.
  const PACES = ['slow', 'normal', 'fast'];
  const PACE_MULT = { slow: 1.6, normal: 1, fast: 0.3 };
  const PACE_LABEL = { slow: 'Slow', normal: 'Normal', fast: 'Fast' };
  function loadSetupPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(SETUP_KEY) || 'null');
      if (!p || typeof p !== 'object') return null;
      return {
        numAI: [1, 2, 3, 4].includes(p.numAI | 0) ? (p.numAI | 0) : null,
        difficulty: DIFF_LABEL[p.difficulty] ? p.difficulty : null,
        pace: PACES.includes(p.pace) ? p.pace : null,
      };
    } catch (e) { return null; }
  }
  /** Merge into the stored choice: each caller saves only the fields it owns, so
   *  starting a game never forgets the speed and changing the speed mid-game never
   *  forgets the opponents. `pace` is an additive field; absent reads as Normal. */
  function saveSetupPrefs(patch) {
    try {
      let cur = {};
      try { cur = JSON.parse(localStorage.getItem(SETUP_KEY) || '{}') || {}; } catch (e) { cur = {}; }
      localStorage.setItem(SETUP_KEY, JSON.stringify(Object.assign({}, cur, patch)));
    }
    catch (e) { /* a remembered preference is never worth breaking the game over */ }
  }
  function readHubProfile() {
    try {
      const raw = localStorage.getItem('gamehub.profile');
      if (!raw) return null;
      const p = JSON.parse(raw);
      if (!p || typeof p !== 'object') return null;
      const clean = (s, fb) => (((typeof s === 'string' ? s : '').replace(/[<>]/g, '').trim().slice(0, 20)) || fb);
      const glyph = (s) => ((typeof s === 'string' && s.trim()) ? s.trim() : null);
      const opps = Array.isArray(p.opponents) ? p.opponents.slice(0, 4) : [];
      return {
        name: clean(p.name, 'You'),
        emoji: glyph(p.emoji) || '🧑',
        opponents: opps.map((o, i) => ({
          name: clean(o && o.name, 'Computer ' + (i + 1)),
          emoji: glyph(o && o.emoji),
          skill: [1, 2, 3].includes(Math.round(Number(o && o.skill))) ? Math.round(Number(o.skill)) : 2,
        })),
      };
    } catch { return null; }
  }

  // The human's DISPLAY name (the hub profile's name). The engine still calls the human seat
  // 'You' (saves, logs and stats are keyed on it and never change); every line a player READS
  // uses the profile name instead (Matt: never "You"). Display only.
  function myName() { const p = readHubProfile(); return (p && p.name) || 'You'; }
  const nameize = (text) => String(text == null ? '' : text).replace(/\bYou's\b/g, myName() + "'s").replace(/\bYou\b/g, myName());

  // The money-card fan from js/game-art.js 'business-deal', without its purple background.
  const SETUP_ART = '<svg viewBox="8 12 146 64">' + [
    ['rotate(-24 26 50)', 14, 29, 42, '#e0607a', '#8f1f3c', '#fdeaf0', 41.5, 26, '1M'],
    ['rotate(-12 55 46)', 43, 25, 42, '#178a4f', '#0d5c31', '#e8f7ee', 37.5, 55, '2M'],
    ['', 68, 18, 46, '#178a99', '#0d4d55', '#e6f6f8', 30.5, 80, '3M'],
    ['rotate(12 105 46)', 93, 25, 42, '#e8b53a', '#8f6210', '#fdf6e3', 37.5, 105, '4M'],
    ['rotate(24 134 50)', 122, 29, 42, '#2f6fce', '#153c6e', '#e5f0ff', 41.5, 134, '5M'],
  ].map(([tr, x, y, h, fill, ink, pale, ty, tx, lbl]) =>
    `<g${tr ? ` transform="${tr}"` : ''}><rect x="${x}" y="${y}" width="24" height="${h}" rx="3" fill="${fill}" stroke="${ink}" stroke-width="1.2"/>` +
    `<rect x="${x + 3}" y="${y + 3}" width="18" height="12" rx="2" fill="${pale}" opacity="0.9"/>` +
    `<text x="${tx}" y="${ty}" font-size="8" font-weight="900" text-anchor="middle" fill="${ink}" font-family="system-ui, -apple-system, sans-serif">${lbl}</text></g>`).join('') + '</svg>';

  const ACTION_ICON = {
    deal_breaker: '💥', just_say_no: '🚫', pass_go: '➡️', forced_deal: '↔️',
    sly_deal: '🥷', debt_collector: '🧾', birthday: '🎂', double_rent: '×2',
    house: '🏠', hotel: '🏨',
  };
  // Emblem name rendered as [small pre-word(s)] + [BIG hero word] so the
  // crucial word is legible at a glance (e.g. GO on Pass Go). Single-word
  // actions just use `hero`.
  const ACTION_NAME = {
    deal_breaker: { pre: 'DEAL', hero: 'BREAKER' }, just_say_no: { pre: 'JUST SAY', hero: 'NO!' },
    pass_go: { pre: 'PASS', hero: 'GO' }, forced_deal: { pre: 'FORCED', hero: 'DEAL' },
    sly_deal: { pre: 'SLY', hero: 'DEAL' }, debt_collector: { pre: 'DEBT', hero: 'COLLECTOR' },
    birthday: { pre: "IT'S MY", hero: 'BIRTHDAY' }, double_rent: { pre: 'DOUBLE', hero: 'RENT' },
    house: { hero: 'HOUSE' }, hotel: { hero: 'HOTEL' },
  };
  const ACTION_LABEL = {
    deal_breaker: 'DEAL BREAKER', just_say_no: 'JUST SAY NO!', pass_go: 'PASS GO',
    forced_deal: 'FORCED DEAL', sly_deal: 'SLY DEAL', debt_collector: 'DEBT COLLECTOR',
    birthday: "IT'S MY BIRTHDAY", double_rent: 'DOUBLE RENT', house: 'HOUSE', hotel: 'HOTEL',
  };
  const ACTION_DESC = {
    deal_breaker: 'Steal a complete set', just_say_no: 'Cancel an action played against you',
    pass_go: 'Draw 2 extra cards', forced_deal: 'Swap a property with another player',
    sly_deal: 'Steal a property<small>not from a full set</small>', debt_collector: 'Make a player pay you 5M',
    birthday: 'All players give you 2M', double_rent: 'Play with a rent card to double it',
    house: 'Add to a full set: +3M rent', hotel: 'Add to a full set: +4M rent',
  };

  /* ==========================================================================
   * Card-face rendering (authentic Monopoly-Deal layout, em-scaled)
   * ========================================================================*/
  // Reference-style rent ladder: a "RENT" header (added by the caller) then one
  // row per set size — [count] … [rent], with the last row labelled FULL SET.
  function rentLadder(color) {
    const t = RENT[color];
    return t.map((v, i) => {
      const n = i === t.length - 1 ? 'FULL SET' : String(i + 1);
      return `<div class="pl-row"><span class="pl-n">${n}</span><span class="pl-v">${v}M</span></div>`;
    }).join('');
  }
  // Compact one-line rents for a single color (used on the split 2-color card).
  function rentLadderShort(color) { return RENT[color].map(v => `${v}M`).join(' · '); }

  // The universal value badge: a small white rounded pill, TOP-LEFT on every
  // card. Big number with a smaller, lowered "M" for clear separation.
  function valPillHTML(value) {
    return `<div class="v-pill"><span class="v-num">${value}</span><span class="v-m">M</span></div>`;
  }

  function rentWheelBg(colors) {
    if (colors.length >= 5) {
      return 'conic-gradient(#e23b9a 0 20%, #f08a1d 20% 40%, #f6cf2e 40% 60%, #2faa5d 60% 80%, #1f3a93 80% 100%)';
    }
    const a = `var(--c-${colors[0]})`, b = `var(--c-${colors[1] || colors[0]})`;
    return `conic-gradient(${a} 0 50%, ${b} 50% 100%)`;
  }

  /** Build a card-face element. opts.chosenColor highlights a wild's target. */
  function renderCardFace(card, opts) {
    opts = opts || {};
    const face = elNew('div', 'cardface');
    const PILL = valPillHTML(card.value);

    if (card.type === T.MONEY) {
      face.classList.add('money', 'm' + card.value);
      // Reference look: value pill top-left + a big centered coin showing "NM".
      face.innerHTML = PILL +
        `<div class="m-center"><div class="m-coin"><span class="m-num">${card.value}<small>M</small></span></div></div>`;
      return face;
    }

    if (card.type === T.PROPERTY) {
      face.classList.add('property');
      const dark = LIGHT_BANDS.indexOf(card.color) === -1;
      const nameStyle = dark ? '' : 'color:#1a1a1a;text-shadow:none';
      // Value pill sits on the white header area; the colored band below holds
      // a large, dominant color name; rents at the bottom.
      face.innerHTML = PILL +
        `<div class="p-band" style="background:var(--c-${card.color})">` +
          `<div class="p-name" style="${nameStyle}">${esc(colorLabel(card.color))}</div></div>` +
        `<div class="p-body"><div class="p-rent-hd">RENT</div>` +
          `<div class="p-ladder">${rentLadder(card.color)}</div></div>`;
      return face;
    }

    if (card.type === T.PROPERTY_WILD) {
      face.classList.add('wild');
      if (card.isMulti) {
        // Multi-color "any" wild: rainbow field with a clear ANY label. No value
        // pill — it has no cash value, and a "0" reads like a junk card.
        face.innerHTML =
          `<div class="wm-band"></div>` +
          `<div class="wm-body"><div class="wm-title">PROPERTY WILD</div>` +
          `<div class="wm-any">ANY<br>COLOR</div>` +
          `<div class="wm-note">no cash value</div></div>`;
        return face;
      }
      // Two-color wild: split into the two colors, each half labeled with its
      // name + rents. Rebuilt from scratch (was an unreadable stacked mess).
      const [c1, c2] = card.colors;
      const chosen = opts.chosenColor;
      const half = (color, pos) => {
        const dark = LIGHT_BANDS.indexOf(color) === -1;
        const st = dark ? '' : 'color:#1a1a1a;text-shadow:none';
        const on = chosen === color ? ' on' : (chosen ? ' off' : '');
        return `<div class="w-half ${pos}${on}" style="background:var(--c-${color})">` +
          `<div class="wh-name" style="${st}">${esc(colorLabel(color))}</div>` +
          `<div class="wh-rent" style="${st}">${rentLadderShort(color)}</div></div>`;
      };
      face.innerHTML = PILL +
        `<div class="w-split">${half(c1, 'top')}${half(c2, 'bot')}</div>` +
        `<div class="w-tag top">WILD</div><div class="w-tag bot">WILD</div>`;
      return face;
    }

    if (card.type === T.RENT) {
      face.classList.add('rent');
      // Header is a flex ROW: [value pill][RENT] — the pill can never overlap the
      // label. The functional info (color pair + who it hits) is the big content.
      const scope = card.isWild ? 'ONE' : 'ALL';
      const body = card.isWild
        ? `<div class="rent-any">ANY<br>COLOR</div>`
        : card.colors.map(c => {
            const dk = LIGHT_BANDS.indexOf(c) === -1;
            return `<div class="rent-bar" style="background:var(--c-${c})${dk ? '' : ';color:#1a1a1a;text-shadow:none'}">${esc(colorLabel(c))}</div>`;
          }).join('');
      face.innerHTML =
        `<div class="c-head">${PILL}<div class="c-head-label rent-word">RENT</div></div>` +
        `<div class="rent-scope scope-${scope.toLowerCase()}">Charge ${scope}</div>` +
        `<div class="rent-colors${card.isWild ? ' any' : ''}">${body}</div>`;
      return face;
    }

    // ACTION — header ROW [value pill][ACTION CARD] so the pill never covers the
    // label; icon in a circle; the NAME as a full-width band (hero word large).
    face.classList.add('action', 'act-' + card.action);
    const nm = ACTION_NAME[card.action] || { hero: esc(card.name) };
    const nameHTML = (nm.pre ? `<span class="pre">${esc(nm.pre)}</span>` : '') + `<span class="hero">${esc(nm.hero)}</span>`;
    face.innerHTML =
      `<div class="c-head">${PILL}<div class="c-head-label">ACTION CARD</div></div>` +
      `<div class="a-emblem"><div class="emblem-circle"><div class="icon">${ACTION_ICON[card.action] || '⭐'}</div></div></div>` +
      `<div class="a-name">${nameHTML}</div>` +
      `<div class="a-desc">${ACTION_DESC[card.action] || ''}</div>`;
    return face;
  }

  /** Hand / pile TILE (2026-12-21): the key facts of a card (value, set colour, name) at 15px+,
   *  for the hand grid and the discard pile. The full face (rent ladders and all) opens on tap. */
  const TILE_COLOR = (c) => `var(--c-${c})`;
  const SHORT_COLOR = { lightblue: 'Lt Blue', darkblue: 'Dk Blue' };
  const shortColor = (c) => SHORT_COLOR[c] || CM[c].label;
  function renderTile(card) {
    const t = elNew('div', 'cardface tile');
    const pill = (v) => `<span class="t-v">${v}M</span>`;
    const lines = (arr) => arr.map(x => `<span class="t-l">${esc(x)}</span>`).join('');
    if (card.type === T.MONEY) {
      t.classList.add('t-money', 'm' + card.value);
      t.innerHTML = `<span class="t-big">${card.value}M</span>`;
    } else if (card.type === T.PROPERTY) {
      t.classList.add('t-prop');
      const light = LIGHT_BANDS.indexOf(card.color) !== -1;
      t.style.background = TILE_COLOR(card.color);
      t.style.color = light ? '#161616' : '#fff';
      if (light) t.classList.add('t-dark');
      t.innerHTML = pill(card.value) + `<span class="t-name">${esc(colorLabel(card.color))}</span>`;
    } else if (card.type === T.PROPERTY_WILD) {
      t.classList.add('t-wild');
      if (card.isMulti) {
        t.classList.add('t-any');
        t.innerHTML = `<span class="t-name">Wild</span><span class="t-name">Any color</span>`;
      } else {
        const [a, b] = card.colors;
        t.style.background = `linear-gradient(160deg,${TILE_COLOR(a)} 0 50%,${TILE_COLOR(b)} 50% 100%)`;
        t.innerHTML = `<span class="t-row">${pill(card.value)}<span class="t-tag">Wild</span></span>` +
          `<span class="t-two"><b>${esc(shortColor(a))}</b><b>${esc(shortColor(b))}</b></span>`;
      }
    } else if (card.type === T.RENT) {
      t.classList.add('t-rent');
      if (card.isWild) t.classList.add('t-rentany');
      const cols = card.isWild ? ['Any color'] : card.colors.map(shortColor);
      t.innerHTML = `<span class="t-row">${pill(card.value)}<span class="t-tag">Rent</span></span>` +
        `<span class="t-two">${cols.map(x => `<b>${esc(x)}</b>`).join('')}</span>`;
      if (!card.isWild) t.style.background = `linear-gradient(160deg,${TILE_COLOR(card.colors[0])} 0 50%,${TILE_COLOR(card.colors[1] || card.colors[0])} 50% 100%)`;
    } else {
      t.classList.add('t-act', 'act-' + card.action);
      const nm = ACTION_NAME[card.action] || { hero: card.name };
      t.innerHTML = pill(card.value) + `<span class="t-name">${esc(((nm.pre ? nm.pre + ' ' : '') + nm.hero).toLowerCase().replace(/(^|\s)\S/g, m => m.toUpperCase()).replace("It's My", 'Birthday').replace('Birthday Birthday', 'Birthday'))}</span>`;
    }
    return t;
  }

  // Compact "mini" property card for the zones — a solid color block so the
  // set color is readable at a glance (Pink vs Red were indistinguishable as
  // thin top stripes). Wildcards keep the rainbow fill.
  function renderMini(card, color) {
    const m = elNew('div', 'mini' + (card.type === T.PROPERTY_WILD ? ' wild' : ''));
    const bar = elNew('div', 'mini-bar');
    if (card.type !== T.PROPERTY_WILD) bar.style.background = `var(--c-${color})`;
    m.append(bar);
    return m;
  }

  /* ==========================================================================
   * HumanAgent — delegates each decision to the UI.
   * ========================================================================*/
  class HumanAgent {
    constructor(ui) { this.ui = ui; this.name = 'You'; }
    chooseMove(view, legal) {
      // The player's own move: from now on, quitting this game counts as a loss (2026-10-29).
      return this.ui.promptMove(view, legal).then((m) => { this.ui._armQuitLoss(); return m; });
    }
    // MD-4: when the human is the one who'd pay (defender, and the action has a
    // known cash amount - rent/debt/birthday), show the normal pay screen with
    // Just Say No as an option there instead of a standalone yes/no prompt with
    // no context. Property-steal actions (no amount) and the "counter their
    // cancellation" attacker-side case keep the plain prompt - see promptJSN.
    respondToAction(view, ctx) {
      if (ctx.responderRole === 'defender' && ctx.amount != null) {
        return this.ui.promptPayment(view, ctx, { jsn: true }).then((res) => {
          // Only cache a REAL payment (>=1 card chosen). The "nothing to pay"
          // branch always resolves ids:[] and _charge()'s own required<=0 guard
          // returns before ever calling choosePayment for it - so nothing would
          // ever consume an empty cache entry, and it would sit there stale
          // until it wrongly matched some later, unrelated same-amount charge.
          if (!res.jsn && res.ids && res.ids.length) {
            this.ui._cachedPayment = { creditorId: ctx.creditorId, amount: ctx.amount, reason: ctx.reason, ids: res.ids };
          }
          return res.jsn;
        });
      }
      return this.ui.promptJSN(view, ctx);
    }
    // If respondToAction already collected a payment choice for this exact
    // charge (declined Just Say No from the merged screen above), reuse it
    // instead of asking again - _charge() always calls choosePayment right
    // after a proceeding respondToAction, so the cache is consumed same-tick.
    choosePayment(view, ctx) {
      const c = this.ui._cachedPayment;
      if (c && c.creditorId === ctx.creditorId && c.amount === ctx.amount && c.reason === ctx.reason) {
        this.ui._cachedPayment = null;
        return c.ids;
      }
      return this.ui.promptPayment(view, ctx);
    }
    // A human who tapped Pass over the hand limit already picked the discards on
    // the Pass sheet (with Back); reuse that pick instead of asking again.
    chooseDiscards(view, count) {
      const c = this.ui._cachedDiscards; this.ui._cachedDiscards = null;
      if (c && c.length === count) return c;
      return this.ui.promptDiscards(view, count);
    }
    assignWildColor(view, card, valid) { return this.ui.promptWildColor(view, card, valid); }
  }

  /* ==========================================================================
   * BusinessDealUI
   * ========================================================================*/
  class BusinessDealUI {
    constructor() {
      // Pace between AI moves — bumped so the AI's turn is readable, not a blur
      // (players asked to "slow it down a bit").
      this.aiDelay = 1400;
      this.pace = (loadSetupPrefs() || {}).pace || 'normal';
      this._pendingMove = null;
      this._bubbles = {};
      this.$ = (id) => document.getElementById(id);
      this.$('pass-btn').addEventListener('click', () => this._passClicked());
      this.$('quit-btn').addEventListener('click', () => this._quitDialog());
      this.$('settings-btn').addEventListener('click', () => this._openSettings());
      this.$('wild-btn').addEventListener('click', () => { const w = this._myWilds(this.game.players[0]); if (w.length) this._reassignFlow(w); });
      this._last = {};   // each computer's latest action, kept on its panel until its next turn
      // A toast never sits over an open sheet or the card being played.
      const hideToast = () => { if (this.$('overlay').classList.contains('show') || this.$('card-detail').classList.contains('show')) this.$('toast').classList.remove('show'); };
      try { const mo = new MutationObserver(hideToast); ['overlay', 'card-detail'].forEach(id => mo.observe(this.$(id), { attributes: true, attributeFilter: ['class'] })); } catch (e) {}
      // A game this page lost mid-play (closed, or left with no Quit) is that game's loss, once.
      try { if (window.__ghStats && window.__ghStats.takeQuit && window.__ghStats.takeQuit('business')) this._bumpBdStats(false); } catch (e) {}
    }

    /* ---- quitting is a loss (2026-10-29, docs/INTEGRITY-CHECKS-SPEC.md "Holes closed 2026-10-29:
     *  quitting and easier settings"). Since 2026-11-06 the game SAVES (SAVE_KEY), so leaving it
     *  (either Quit, the hub, closing the page) is not quitting and arms no marker. Only an explicit
     *  discard of a dealt game (Settings > New Game, or Start over a saved game) records ONE loss
     *  (`_resultRecorded`). The open-time takeQuit below still settles a marker an older build armed. */
    _quitCostsLoss() { return !!(this._qArmed && this.game && !this.game.winner && !this._resultRecorded); }
    _armQuitLoss() {
      if (this._resultRecorded || !this.game || this.game.winner) return;
      this._qArmed = true;   // dealt: a discard from here is a loss (no marker: the game saves)
    }
    _takeQuitLoss() {
      if (!this._quitCostsLoss()) return;
      this._resultRecorded = true;
      this._qArmed = false;
      try { if (window.__ghStats && window.__ghStats.dropQuit) window.__ghStats.dropQuit('business'); } catch (e) {}
      this._recordResult(false);
      this._clearSave();
    }

    /* ---- save / resume (2026-11-06) ------------------------------------- */
    _saveGame() {
      const g = this.game;
      if (!g || g.winner || this._resultRecorded) return;
      const data = { v: 1, at: Date.now(), numAI: this._lastNumAI | 0, difficulty: this.difficulty,
        names: g.players.map(p => p.name), meta: this.meta, game: g.saveState(), t0: this._t0 || null };
      try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); }
      catch (e) { console.error('[business-deal] game save FAILED', e); }
    }
    _clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch (e) {} }
    /** A dealt game is open on this page (not over, not counted). */
    _liveGame() { return !!(this.game && !this.game.winner && !this._resultRecorded && this._qArmed); }
    /** Start a new game over the one in progress: that one is ONE loss, counted once. */
    _discardAndStart(numAI, diff) {
      if (!this._liveGame()) {
        const sv = loadSave();
        if (sv) {   // saved on an earlier visit, not loaded here: record it from the save
          this.difficulty = sv.difficulty || 'normal'; this._lastNumAI = sv.numAI | 0;
          this._logFrom = sv;   // the private play log reads this save (not loaded on this page)
          this._recordResult(false);
          this._clearSave();
        }
      }
      this.newGame(numAI, diff);   // takes the in-page game's loss itself (_takeQuitLoss)
    }

    /** Return to the Game Hub launcher (root-relative — mirrors how the hub links
     *  out to /business-deal/). Available on setup + win screens (#11/#12). */
    _toHub() { window.location.href = '/game-hub/'; }

    /** Set and remember the computer speed; applies from the next computer pause. */
    _setPace(p) {
      if (!PACES.includes(p)) return;
      this.pace = p;
      saveSetupPrefs({ pace: p });
    }
    /** A pause that waits on a computer, scaled by the chosen speed. */
    _aiMs(ms) { return Math.round(ms * (PACE_MULT[this.pace] || 1)); }

    _menuItem(id, icon, title, sub) {
      return `<button class="menu-item" id="${id}" type="button">` +
        `<span class="mi-ic">${icon}</span>` +
        `<span class="mi-tx"><span class="mi-t">${esc(title)}</span>` +
        (sub ? `<span class="mi-s">${esc(sub)}</span>` : '') + '</span></button>';
    }

    _openSettings() {
      const sheet = this._sheet(
        '<h3>Settings</h3>' +
        '<div class="pace-row"><div class="pace-lbl">Computer speed</div><div class="count-row">' +
          PACES.map(k => `<button class="count-btn pace${k === this.pace ? ' sel' : ''}" data-p="${k}" type="button">${PACE_LABEL[k]}</button>`).join('') +
        '</div></div>' +
        '<div class="menu-list">' +
          this._menuItem('set-new', '🔄', 'New Game', this._quitCostsLoss() ? 'Counts as a loss' : '') +
          this._menuItem('set-stats', '📊', 'Stats', '') +
          this._menuItem('set-setup', '↩️', 'Setup', '') +
          this._menuItem('set-hub', '🏠', 'Game Hub', '') +
          this._menuItem('set-credits', '🎉', 'Credits', '') +
        '</div>' +
        '<button class="cta ghost-cta" id="set-close">Close</button>');
      sheet.querySelectorAll('.count-btn[data-p]').forEach(b => b.addEventListener('click', () => {
        this._setPace(b.dataset.p);
        sheet.querySelectorAll('.count-btn[data-p]').forEach(x => x.classList.toggle('sel', x === b));
      }));
      sheet.querySelector('#set-new').addEventListener('click', () => { this._takeQuitLoss(); this._restartGame(); });
      sheet.querySelector('#set-stats').addEventListener('click', () => this.showStats('settings'));
      sheet.querySelector('#set-setup').addEventListener('click', () => this.showSetup());
      sheet.querySelector('#set-hub').addEventListener('click', () => this._toHub());
      sheet.querySelector('#set-credits').addEventListener('click', () => this._showCredits());
      sheet.querySelector('#set-close').addEventListener('click', () => this._closeOverlay());
      this._scrimCloses();
    }

    _quitDialog() {
      const sheet = this._sheet(
        '<h3>Leave</h3>' +
        '<div class="menu-list">' +
          this._menuItem('q-setup', '↩️', 'Setup', '') +
          this._menuItem('q-hub', '🏠', 'Game Hub', '') +
        '</div>' +
        '<button class="cta ghost-cta" id="q-cancel">Keep playing</button>');
      sheet.querySelector('#q-setup').addEventListener('click', () => this.showSetup());
      sheet.querySelector('#q-hub').addEventListener('click', () => this._toHub());
      sheet.querySelector('#q-cancel').addEventListener('click', () => this._closeOverlay());
      this._scrimCloses();
    }

    _restartGame() { this.newGame(this._lastNumAI || 3, this._lastDiff || 'normal'); }

    _showCredits() {
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const screen = elNew('div', 'credits-screen');
      const COLORS = ['#ffd23f', '#ff5a52', '#36c06a', '#4aa3ff', '#e23b9a', '#f08a1d'];
      let bursts = '';
      for (let i = 0; i < 9; i++) {
        let sparks = '';
        for (let d = 0; d < 12; d++) sparks += `<i style="--a:${d * 30}deg;--c:${COLORS[(i + d) % COLORS.length]}"></i>`;
        bursts += `<div class="fw" style="--x:${6 + (i * 23) % 88}%;--y:${10 + (i * 31) % 70}%;--d:${(i * 0.28).toFixed(2)}s">${sparks}</div>`;
      }
      screen.innerHTML =
        `<div class="fw-layer">${bursts}</div>` +
        '<div class="credits-emoji">🎉 🎊 🥳 🎆 ✨</div>' +
        '<div class="credits-title">Matt is Awesome!</div>' +
        '<div class="credits-sub">…and he built this whole game</div>' +
        '<button class="cta" id="cr-close" type="button">Close</button>';
      root.append(screen);
      screen.querySelector('#cr-close').addEventListener('click', () => this._openSettings());
      root.querySelector('.scrim').addEventListener('click', () => this._openSettings());
      root.classList.add('show');
    }

    _scrimCloses() {
      const s = this.$('overlay').querySelector('.scrim');
      if (s) s.addEventListener('click', () => this._closeOverlay());
    }

    /* ---- setup chooser -------------------------------------------------- */
    showSetup() {
      // Dismiss the win overlay first — it shares the setup's z-index and sits
      // later in the DOM, so if left up it covers the sheet and swallows taps
      // (the "Play Again is a dead-end" bug).
      const win = this.$('winner'); win.classList.remove('show'); win.innerHTML = '';
      document.getElementById('app').classList.remove('game-over');
      this._closeDetail(); this._closeOverlay();

      // Prefill from the hub profile when there's no in-session last-used choice
      // (precedence: last-used > profile > built-in). Difficulty is one global
      // setting here, so it comes from the first opponent's tier.
      const prof = readHubProfile();
      // Precedence: this session's last-used choice > the choice remembered from
      // a previous visit > the hub profile > the built-in default.
      // MD-2: default 2 AI opponents (3 players total) when there's nothing to
      // prefill from.
      const saved = loadSetupPrefs() || {};
      let chosen = this._lastNumAI || saved.numAI
        || (prof && prof.opponents.length ? Math.min(prof.opponents.length, 4) : 2);
      let diff = this._lastDiff || saved.difficulty
        || (prof && prof.opponents[0] ? SKILL_TO_DIFF[prof.opponents[0].skill] : 'normal');
      let pace = this.pace;
      let confirming = false;
      const root = this.$('setup');
      // Hidden challenge: while unwon, force the qualifying config (2+ opponents at
      // Normal/Hard), gray out the choices, and show a "Begin challenge" bar. Once won,
      // normal play with a "completed, play anyways?" note.
      const bd = window.__bdChallenge;
      const live = !!(bd && bd.live && bd.live());
      const done = !!(bd && bd.active && bd.active() && bd.done && bd.done());
      let open = null;   // the one row whose choices are showing
      const render = () => {
        const inPage = this._liveGame();
        const saved = inPage ? null : loadSave();
        const hasGame = inPage || !!saved;
        if (confirming) {
          root.className = 'show confirm';
          root.innerHTML = '<div class="scrim"></div><div class="sheet"><h3>New game?</h3><p>Counts as a loss.</p>' +
            '<button class="cta" id="cf-yes">New Game</button><button class="cta ghost-cta" id="cf-no">Back</button></div>';
          root.querySelector('#cf-yes').addEventListener('click', () => {
            root.classList.remove('show');
            saveSetupPrefs({ numAI: chosen, difficulty: diff, pace });
            this._discardAndStart(chosen, diff);
          });
          root.querySelector('#cf-no').addEventListener('click', () => { confirming = false; render(); });
          return;
        }
        root.className = 'show';
        if (live) { if (chosen < 2) chosen = 3; if (diff === 'easy') diff = 'normal'; }
        const lock = live ? ' bd-locked' : '';
        // Uno's setup pattern (uno/js/ui.js _row/_seg): a list of rows, one open at a time.
        const seg = (attr, value, opts) => '<div class="bdsu-seg">' + opts.map(([v, lbl]) =>
          `<button type="button" class="bdsu-segbtn${String(v) === String(value) ? ' on' : ''}" data-${attr}="${v}">${lbl}</button>`).join('') + '</div>';
        const row = (key, label, val, content, extra) =>
          `<div class="bdsu-row${open === key ? ' open' : ''}${extra || ''}"><button type="button" class="bdsu-head" data-row="${key}">` +
          `<span>${label}</span><span class="bdsu-val">${val}</span></button>` +
          (open === key ? `<div class="bdsu-exp">${content}</div>` : '') + '</div>';
        const diffVal = (d) => diffShapeSVG(DIFF_TIER[d]) + DIFF_LABEL[d];
        const primary = (id, txt, extra) => `<button type="button" class="bdsu-btn go${extra || ''}" id="${id}">${txt}</button>`;
        root.innerHTML =
          '<div class="bdsu">' +
          '<button class="bdsu-back" id="setup-back-btn" type="button" aria-label="Back to Game Hub"><span>‹ Hub</span></button>' +
          '<div class="bdsu-in">' +
          `<div class="bdsu-art" aria-hidden="true">${SETUP_ART}</div>` +
          '<h1 class="bdsu-title">Monopoly Deal</h1>' +
          '<div class="bdsu-card">' +
          (done ? '<p class="bd-challenge-note">Monopoly Deal challenge completed. Play anyways?</p>' : '') +
          '<div class="bdsu-list">' +
          row('n', 'Opponents', String(chosen), seg('n', chosen, [1, 2, 3, 4].map(n => [n, String(n)])), lock) +
          row('d', 'Difficulty', diffVal(diff), seg('d', diff, ['easy', 'normal', 'hard'].map(d => [d, diffVal(d)])), lock) +
          row('p', 'Computer speed', PACE_LABEL[pace], seg('p', pace, PACES.map(k => [k, PACE_LABEL[k]]))) +
          '</div>' +
          (hasGame ? primary('continue-btn', 'Continue') : '') +
          (live ? primary('start-btn', 'Begin challenge', ' bd-cta-challenge')
            : hasGame ? '<button type="button" class="bdsu-btn sec" id="start-btn">New Game</button>'
            : primary('start-btn', 'Start')) +
          '<button type="button" class="bdsu-btn sec" id="setup-stats">Stats</button>' +
          '</div>' +
          `<div class="bdsu-ver">${APP_VERSION}</div></div></div>`;
        root.querySelectorAll('.bdsu-head').forEach(b => b.addEventListener('click', () => {
          if (live && b.dataset.row !== 'p') return;   // the challenge fixes opponents and difficulty
          open = open === b.dataset.row ? null : b.dataset.row; render();
        }));
        if (!live) {
          root.querySelectorAll('[data-n]').forEach(b =>
            b.addEventListener('click', () => { chosen = +b.dataset.n; render(); }));
          root.querySelectorAll('[data-d]').forEach(b =>
            b.addEventListener('click', () => { diff = b.dataset.d; render(); }));
        }
        // Speed is not part of the challenge's fixed config, so it stays live.
        root.querySelectorAll('[data-p]').forEach(b =>
          b.addEventListener('click', () => { pace = b.dataset.p; this._setPace(pace); render(); }));
        this.$('start-btn').addEventListener('click', () => {
          if (hasGame) { confirming = true; render(); return; }
          root.classList.remove('show');
          saveSetupPrefs({ numAI: chosen, difficulty: diff, pace });
          this.newGame(chosen, diff);
        });
        const cont = root.querySelector('#continue-btn');
        if (cont) cont.addEventListener('click', () => {
          root.classList.remove('show');
          if (!inPage) this.newGame(saved.numAI, saved.difficulty, saved);
        });
        this.$('setup-stats').addEventListener('click', () => this.showStats('setup'));
        this.$('setup-back-btn').addEventListener('click', () => this._toHub());
      };
      render();
      root.classList.add('show');
    }

    /* ---- lifecycle ----------------------------------------------------- */
    /** `save` (loadSave()) resumes that game instead of dealing a new one. */
    newGame(numAI, difficulty, save) {
      this._closeDetail(); this._closeOverlay();
      this.$('setup').classList.remove('show');
      this.$('winner').classList.remove('show');
      this._pendingMove = null; this._bubbles = {};
      // A new game starts from an empty board: the first render deals from the deck.
      this._owners = null; this._flights = null; this._landing = new Set();
      this._handEls = new Map(); this.$('hand').innerHTML = '';
      this.$('bd-flight').innerHTML = '';
      this._takeQuitLoss();           // any other route into a new game over a moved-in one: a loss
      this._resultRecorded = false;   // record this game's win/loss once
      this._qArmed = false;
      this.difficulty = difficulty || 'normal';
      this._lastNumAI = numAI; this._lastDiff = this.difficulty;   // for Play Again
      this._t0 = (save && save.t0) || Date.now(); this._resumed = !!save;   // private play log only
      this._hm = [];   // the player's moves on this page, [ms since _t0, move type] (2026-11-25, private play log only)

      // Opponent identity comes from the hub profile (roster order), falling back
      // to Monopoly Deal's built-in flavor. The human keeps the id-based "You" that
      // the UI uses throughout; only the human's avatar is profile-driven.
      const prof = readHubProfile();
      const aiName = (i) => (prof && prof.opponents[i] && prof.opponents[i].name) || AI_NAMES[i % AI_NAMES.length];
      const aiAvatar = (i) => (prof && prof.opponents[i] && prof.opponents[i].emoji) || AI_AVATARS[i % AI_AVATARS.length];
      const players = [{ name: 'You', agent: new HumanAgent(this) }];
      for (let i = 0; i < numAI; i++) {
        const nm = save ? save.names[i + 1] : aiName(i);
        const agent = new AI.AIAgent({ name: nm, difficulty: this.difficulty });
        // Display only: remember what the computer chose, so Just Say No can say what is at risk.
        const pick = agent.chooseMove.bind(agent);
        const note = (m) => { this._aiMove = m; return m; };
        agent.chooseMove = (v, l) => { const r = pick(v, l); return (r && typeof r.then === 'function') ? r.then(note) : note(r); };
        players.push({ name: nm, agent });
      }
      this.game = new Game({ verbose: false, players });
      // DEALT: quitting is a loss from here (2026-10-29, second pass, Matt). It waited for the
      // player's first move, so a bad hand could be re-dealt for free.
      this._armQuitLoss();
      this.meta = players.map((p, i) => ({
        avatar: i === 0 ? ((prof && prof.emoji) || '🧑') : ((save && save.meta && save.meta[i] && save.meta[i].avatar) || aiAvatar(i - 1)),
        tint: i === 0 ? '#0f59c8' : OPP_TINTS[(i - 1) % OPP_TINTS.length],
      }));

      this.game.onTurnStart = async (pl) => {
        this._armQuitLoss();   // refreshes the armed marker every turn (see _armQuitLoss)
        this._bubbles = {}; this._seenLogs = this.game.logs.length;
        delete this._last[pl.id];
        this.render();
        if (pl.id === 0) {
          const m = this._lastLog().match(/draws (\d+)/);
          this.toast(m ? `Your turn: drew ${m[1]}` : 'Your turn');
        } else {
          // A clear "AI's turn" beat so attacks don't land on you with no warning,
          // and a moment to review your board after your own turn ends.
          this.toast(`${pl.name}'s turn`);
          await delay(this._aiMs(1100));
        }
      };
      this.game.onAfterPlay = async (pl, mv) => {
        const fresh = this.game.logs.slice(this._seenLogs); this._seenLogs = this.game.logs.length;
        if (pl.id !== 0) {
          this._bubbles[pl.id] = this._narrate(mv);
          this._last[pl.id] = this._lastActionText(pl, fresh);
          this.render();
          await this._announceAIMove(pl, mv, fresh);   // clear beat for attacks; toast otherwise
        } else {
          // Hold meaningful feedback (collected rent, a steal, "nobody could
          // pay") on screen for a beat so it isn't instantly wiped by the next
          // turn's banner when it was your 3rd/last play.
          const msg = this._humanFeedback(mv, fresh);
          this.render();
          // Your own steals get a blocking "beat" showing WHAT you took + the card
          // (mirrors the "You were attacked!" modal) — Deal Breaker used to flash
          // by with no confirmation (#5).
          const act = mv.type === 'action' ? this._actionOfMove(mv) : null;
          const aggressive = act === A.DEAL_BREAKER || act === A.SLY_DEAL || act === A.FORCED_DEAL;
          if (msg && aggressive) {
            await this._flightsLanded();
            await this._beat(ACTION_LABEL[act] || 'Your move', msg, this._cardOfMove(mv));
          } else if (msg) {
            this.toast(msg); await delay(1100);
          }
        }
      };
      // Narrate every Just Say No so the player understands why their JSN did
      // (or didn't) stick — e.g. the AI silently countering with its own JSN.
      this.game.onJsnPlayed = async (info) => {
        const who = info.responder.id === 0 ? myName() : info.responder.name;
        this.toast(`${who} played Just Say No: ${info.actionCard.name} ${info.proceeds ? 'goes ahead' : 'is cancelled'}`);
        this.render();
        await delay(info.responder.id === 0 ? 1500 : Math.max(1200, this._aiMs(1500)));
      };
      this.game.onTurnEnd = () => this.render();
      this.game.onCheckpoint = () => this._saveGame();
      this.game.onResume = async (pl) => {
        this._bubbles = {}; this._seenLogs = this.game.logs.length; this.render();
        this.toast(pl.id === 0 ? 'Your turn' : `${pl.name}'s turn`);
        if (pl.id !== 0) await delay(this._aiMs(1100));
      };

      if (save) { this.game.loadState(save.game); this._owners = undefined; }   // no deal animation
      else this.game.setup();
      this._seenLogs = this.game.logs.length;
      const app = document.getElementById('app');
      app.classList.add('playing'); app.classList.remove('game-over'); // reveal the board
      this.render();
      this.runLoop();
    }

    async runLoop() {
      const g = this.game;
      while (!g.winner) { await g.playTurn(); this.render(); }
      // Let the winning move's feedback (e.g. "Took the Pink set") land before
      // the victory screen takes over.
      await delay(1300);
      this.showWinner();
    }

    /* ======================================================================
     * Rendering
     * ====================================================================*/
    render() {
      const g = this.game; if (!g) return;
      const me = g.players[0];
      const myTurn = g.currentPlayerIndex === 0 && !g.winner;
      // Where every card was on the LAST render vs where it is now. Anything that
      // changed place gets its starting point read off the screen BEFORE the redraw.
      // The piles go first: the deck is where a draw flies FROM, and on a new
      // game's first render it has not been drawn yet. (The discard is only ever
      // a landing place, so redrawing it before reading start points is safe.)
      this._renderTable();
      const owners = this._ownerMap();
      const moves = this._movedSince(this._owners, owners);
      this._owners = owners;

      this._renderOpponents();

      // me area
      this.$('me-area').classList.toggle('active', myTurn);
      this.$('me-avatar').textContent = this.meta[0].avatar;
      this.$('me-name').textContent = myName();
      this.$('me-stats').innerHTML =
        `<span><span class="coin">M</span> ${this._bank(me)}M</span>` +
        `<span>🂠×${me.hand.length}</span>`;
      this._renderZoneBank(this.$('me-bank'), me);
      this._renderZoneProps(this.$('me-props'), me);

      this._renderHand(me, myTurn);

      // pass button + play dots + explicit "plays left" label. Dots deplete
      // LEFT-TO-RIGHT: a used play dims the leftmost dot first (we read L→R).
      this.$('pass-btn').disabled = !this._pendingMove;
      const dots = this.$('play-dots'); dots.innerHTML = '';
      const left = myTurn ? g.playsRemaining : 0;
      const used = 3 - left;
      for (let i = 0; i < 3; i++) dots.append(elNew('div', 'dot' + (i >= used ? ' left' : '')));
      // At 0 plays the turn does NOT auto-end (#2) — prompt the explicit Pass.
      const outOfPlays = myTurn && left === 0 && !!this._pendingMove;
      this.$('plays-label').textContent = myTurn ? (left ? `Plays: ${left}` : 'Tap Pass') : '';
      this.$('wild-btn').hidden = !(this._pendingMove && this._myWilds(me).length);
      this.$('pass-btn').classList.toggle('hot', outOfPlays);

      if (moves.length) this._flyMoves(moves);
    }

    /* ======================================================================
     * Card travel (2026-09-28)
     *
     * Nothing on this board used to move: every change was an instant redraw, so
     * a Sly Deal, a Forced Deal or a Deal Breaker had no "this card went to you"
     * moment at all. Rather than special-case each action, render() compares
     * where every card was on the last render with where it is now, and anything
     * that changed place flies there: steals, swaps, whole sets, payments (bank
     * money AND properties), your plays to bank/properties/discard, a computer's
     * plays, and draws from the deck. The engine is not touched; this only reads
     * its state. A flight never blocks the game except where a hook asks for it
     * (the steal sheets wait for the card to land before covering the board).
     * ====================================================================*/

    /** card id -> where it is: 'h<i>' hand, 'b<i>' bank, 'p<i>:<color>' properties,
     *  'd' top of the discard. The deck is simply "not in the map". */
    _ownerMap() {
      const m = new Map();
      const cards = this._cardById = new Map();
      this.game.players.forEach((p, i) => {
        p.hand.forEach(c => { m.set(c.id, 'h' + i); cards.set(c.id, c); });
        p.bank.forEach(c => { m.set(c.id, 'b' + i); cards.set(c.id, c); });
        Object.keys(p.properties).forEach(color => p.properties[color].cards.forEach(c => {
          m.set(c.id, 'p' + i + ':' + color); cards.set(c.id, c);
        }));
      });
      const top = this.game.discard[this.game.discard.length - 1];
      if (top) { m.set(top.id, 'd'); cards.set(top.id, top); }
      return m;
    }

    /** Every card whose place changed, with its on-screen starting rect read NOW
     *  (before the redraw). A card that was nowhere (the deck) only counts if it
     *  landed in a hand: that is a draw. `prev === null` (a new game) makes the
     *  opening deal fly out of the deck. */
    _movedSince(prev, now) {
      if (prev === undefined) return [];
      const out = [];
      const deckEl = this.$('draw-pile').querySelector('.cardback');
      now.forEach((to, id) => {
        const from = prev ? prev.get(id) : undefined;
        if (from === to) return;
        if (from === undefined && to[0] !== 'h') return;
        const srcEl = from === undefined ? deckEl : this._placeEl(id, from);
        if (!srcEl || !srcEl.isConnected) return;
        const r = srcEl.getBoundingClientRect();
        if (!r.width) return;
        out.push({ id, from: from || 'deck', to, srcRect: r, srcClone: this._isCardEl(srcEl) ? srcEl.cloneNode(true) : null });
      });
      return out;
    }

    _isCardEl(el) { return !!el && el.matches && el.matches('.cardface, .mcard, .bank-chip, .cardback'); }

    /** The element that shows card `id` at place `z`: the card itself where the
     *  board draws one, otherwise the box it lives in (a computer's hand is only a
     *  count; a computer's bank is only a total). */
    _placeEl(id, z) {
      if (z === 'd') return this.$('discard-pile').querySelector('.cardface');
      const kind = z[0], pi = parseInt(z.slice(1), 10);
      const sel = `[data-cid="${id}"]`;
      if (pi === 0) {
        if (kind === 'h') return this.$('hand').querySelector(sel);
        const zone = this.$(kind === 'b' ? 'me-bank' : 'me-props');
        return zone.querySelector(sel) || zone;
      }
      const opp = this.$('opponents').querySelector(`.opp[data-pid="${pi}"]`);
      if (!opp) return null;
      if (kind === 'h') return opp.querySelector('.opp-hand') || opp;
      return opp.querySelector(sel) || opp.querySelector(kind === 'b' ? '.opp-bank' : '.opp-body') || opp;
    }

    _flyMoves(moves) {
      const layer = this.$('bd-flight');
      if (!layer || typeof Element.prototype.animate !== 'function') return;
      const box = layer.getBoundingClientRect();
      const isDeal = moves.length > 8;
      const gap = isDeal ? 45 : 70, dur = isDeal ? 360 : 440;
      const done = [];
      moves.forEach((mv, k) => {
        const dstEl = this._placeEl(mv.id, mv.to);
        if (!dstEl) return;
        const dstRect = dstEl.getBoundingClientRect();
        if (!dstRect.width) return;
        const dstIsCard = this._isCardEl(dstEl);
        // What flies. Into a computer's hand it is always a card BACK (never
        // reveal a hidden card); otherwise the card as it looked where it left,
        // else as it looks where it lands, else a small drawing of it.
        let vis;
        if (mv.to[0] === 'h' && mv.to !== 'h0') vis = elNew('div', 'cardback', '<span>MATT\'S</span><span>MONOPOLY</span>');
        else if (mv.srcClone) vis = mv.srcClone;
        else if (dstIsCard) vis = dstEl.cloneNode(true);
        else vis = this._flyDrawing(mv.id, mv.to);
        if (!vis) return;
        vis.removeAttribute('id');
        vis.style.visibility = '';
        layer.append(vis);
        // Start at the source's size; a source that is only a box (a computer's
        // hand count) starts as a small card centred on it. End at the landing
        // card's size, or the same size centred on a landing box.
        let w0, h0;
        if (mv.srcClone) { w0 = mv.srcRect.width; h0 = mv.srcRect.height; }
        else if (dstIsCard) { w0 = dstRect.width * 0.6; h0 = dstRect.height * 0.6; }
        else { w0 = vis.offsetWidth || 30; h0 = vis.offsetHeight || 40; }
        if (vis.classList.contains('cardback') && !mv.srcClone) { w0 = 28; h0 = 39; }
        const s0 = mv.srcClone ? mv.srcRect : centred(mv.srcRect, w0, h0);
        const toOppHand = mv.to[0] === 'h' && mv.to !== 'h0';
        const e = dstIsCard ? dstRect : toOppHand ? centred(dstRect, 28, 39) : centred(dstRect, s0.width, s0.height);
        Object.assign(vis.style, {
          left: (s0.left - box.left) + 'px', top: (s0.top - box.top) + 'px',
          width: s0.width + 'px', height: s0.height + 'px',
        });
        // The landing spot stays hidden until the copy arrives - including any
        // copy of it a later render draws in the meantime (the bank and property
        // zones are redrawn on every render), hence the id set, not the element.
        if (!this._landing) this._landing = new Set();
        if (dstIsCard) { dstEl.style.visibility = 'hidden'; this._landing.add(mv.id); }
        const reveal = () => {
          vis.remove();
          if (!dstIsCard) return;
          this._landing.delete(mv.id);
          dstEl.style.visibility = '';
          document.querySelectorAll(`#app [data-cid="${mv.id}"]`).forEach(x => { x.style.visibility = ''; });
        };
        let anim;
        try {
          anim = vis.animate([
            { transform: 'translate(0,0) scale(1,1)' },
            { transform: `translate(${e.left - s0.left}px,${e.top - s0.top}px) scale(${e.width / s0.width},${e.height / s0.height})` },
          ], { duration: dur, delay: k * gap, easing: 'cubic-bezier(.25,.8,.35,1)', fill: 'both' });
        } catch (err) { reveal(); return; }
        done.push(new Promise(res => {
          let fin = false;
          const end = () => { if (fin) return; fin = true; reveal(); res(); };
          anim.onfinish = end; anim.oncancel = end;
          setTimeout(end, dur + k * gap + 400);   // a backgrounded tab can drop the event
        }));
      });
      this._flights = Promise.all([this._flights, ...done]);
    }

    /** A small drawing of a card for a flight between two boxes (e.g. a computer
     *  banking money: its hand and its bank are both just numbers on screen). */
    _flyDrawing(id, to) {
      const c = this._cardById && this._cardById.get(id);
      if (!c) return null;
      if (to[0] === 'p') return this._miniCard(c, to.split(':')[1]);
      return elNew('div', 'bank-chip', `${c.value}M`);
    }

    /** Resolves once every card now in the air has landed. */
    _flightsLanded() { return this._flights || Promise.resolve(); }

    _bank(p) { return p.bank.reduce((s, c) => s + c.value, 0); }
    _lastLog() { const L = this.game.logs; return L.length ? L[L.length - 1] : ''; }

    /** What a computer just did, for its panel: the engine's own line for its play, without its name. */
    _lastActionText(pl, fresh) {
      const line = (fresh || []).map(l => String(l).trim()).find(l => l && !/^--/.test(l) && !/draws/.test(l));
      if (!line) return '';
      const t = nameize(line.replace(new RegExp('^' + pl.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+'), '')).replace(/\.$/, '');
      const short = t.replace(/ property into [^,]+$/, ' property').replace(/ Wildcard into .+$/, ' wildcard').replace(/ \(\$\d+M\)$/, '');
      return short.charAt(0).toUpperCase() + short.slice(1);
    }

    _renderOpponents() {
      const g = this.game;
      const box = this.$('opponents'); box.innerHTML = '';
      box.dataset.n = g.players.length - 1;
      for (let i = 1; i < g.players.length; i++) {
        const p = g.players[i];
        const active = g.currentPlayerIndex === i && !g.winner;
        const opp = elNew('div', 'opp' + (active ? ' active' : ''));
        opp.dataset.pid = i;
        opp.setAttribute('role', 'button');
        const head = elNew('div', 'opp-head');
        head.style.background = this.meta[i].tint;
        head.innerHTML =
          `<div class="opp-avatar">${this.meta[i].avatar}</div>` +
          `<div class="opp-name">${esc(p.name)}</div>`;
        opp.append(head);
        const done = this.game.completeColors(p).length;
        opp.append(elNew('div', 'opp-meta',
          `<span class="opp-bank"><span class="coin">M</span>${this._bank(p)}M</span>` +
          `<span class="opp-hand">🂠×${p.hand.length}</span>` +
          (done ? `<span class="opp-done">✓${done}</span>` : '')));
        const body = elNew('div', 'opp-body opp-sets');
        this._appendSets(body, p, { detail: true });
        if (!Object.keys(p.properties).length) body.append(elNew('div', 'opp-empty', 'no property'));
        opp.append(body);
        opp.append(elNew('div', 'opp-act', esc(this._last[i] || '')));
        opp.addEventListener('click', () => this._showOppBoard(i));
        box.append(opp);
      }
    }

    /** Tap an opponent's panel: their whole board, every card (nothing is ever clipped). */
    _showOppBoard(pid) {
      const p = this.game.players[pid]; if (!p) return;
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet props-large');
      sheet.append(elNew('h3', null, `${esc(p.name)}`));
      sheet.append(elNew('p', 'oppb-sum', `<span class="coin">M</span>${this._bank(p)}M &nbsp; 🂠×${p.hand.length}`));
      const body = elNew('div', 'plarge-body');
      let any = false;
      Deck.allPropertyColors().forEach(color => {
        const grp = p.properties[color]; if (!grp) return;
        any = true;
        const req = REQ[color];
        for (let i = 0; i < grp.cards.length; i += req) {
          const cards = grp.cards.slice(i, i + req);
          const complete = cards.length >= req;
          const setDiv = elNew('div', 'plarge-set' + (complete ? ' done' : ''));
          const bld = i === 0 ? (grp.house ? ' 🏠' : '') + (grp.hotel ? ' 🏨' : '') : '';
          setDiv.append(elNew('div', 'plarge-head', `${esc(colorLabel(color))} ${cards.length}/${req}${complete ? ' ✓' : ''}${bld}`));
          const rowEl = elNew('div', 'plarge-row oppb-row');
          cards.forEach(c => rowEl.append(renderTile(c)));
          setDiv.append(rowEl);
          body.append(setDiv);
        }
      });
      if (!any) body.append(elNew('div', 'plarge-empty', 'No property'));
      if (p.bank.length) {
        const bank = elNew('div', 'plarge-set');
        bank.append(elNew('div', 'plarge-head', 'Bank'));
        const rowEl = elNew('div', 'plarge-row oppb-row');
        p.bank.slice().sort((a, b) => b.value - a.value).forEach(c => rowEl.append(renderTile(c)));
        bank.append(rowEl); body.append(bank);
      }
      sheet.append(body);
      const close = elNew('button', 'cta', 'Close');
      close.addEventListener('click', () => this._closeOverlay());
      sheet.append(close);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    // Each owned set rendered as the reference does: a small stack of mini
    // cards (colored stripe + value), with a count / "✓" label. An over-full
    // color is shown as SEPARATE sets — you can't pile a 4th onto a complete
    // 3-set; the extras form the next set (#13). Wildcards show a split/rainbow
    // stripe so you can spot (and value) a dual-color wild to steal.
    _appendSets(container, player, opts) {
      Deck.allPropertyColors().forEach(color => {
        const grp = player.properties[color]; if (!grp) return;
        const req = REQ[color];
        const chunks = [];
        for (let i = 0; i < grp.cards.length; i += req) chunks.push(grp.cards.slice(i, i + req));
        const own = opts && opts.own;
        chunks.forEach((cards, ci) => {
          const complete = cards.length >= req;
          const light = LIGHT_BANDS.indexOf(color) !== -1;
          const bldg = ci === 0 ? (grp.house ? '🏠' : '') + (grp.hotel ? '🏨' : '') : '';
          const pset = elNew('div', 'pset' + (complete ? ' done' : '') + (own ? ' tappable' : '') + (light ? ' lite' : ''));
          pset.style.setProperty('--sc', `var(--c-${color})`);
          pset.dataset.color = color;
          // Cards a flight can fly from/to (carry the id, hidden pieces of the chip).
          pset.dataset.cid = cards[0].id;   // where a card of this set flies from / to (_placeEl)
          const txt = own ? `${shortColor(color)} ${cards.length}/${req}` : `${cards.length}`;
          pset.append(elNew('span', 'pset-t', esc(txt) + (complete ? ' ✓' : '') + bldg));
          if (own) pset.addEventListener('click', () => this._showSetRent(color));
          container.append(pset);
        });
      });
    }

    /** Tap one of your own property sets to review its rent ladder (#7) — the
     *  per-card-count rents, building bonuses, and what you're charging now. */
    _showSetRent(color) {
      const me = this.game.players[0];
      const g = me.properties[color] || { cards: [] };
      const owned = g.cards.length;
      const t = RENT[color];
      const nowIdx = owned ? Math.min(owned, t.length) - 1 : -1;
      const rows = t.map((v, i) => {
        const n = i === t.length - 1 ? 'Full set' : `${i + 1} card${i ? 's' : ''}`;
        return `<div class="rl-row${i === nowIdx ? ' now' : ''}"><span>${n}</span><span>${v}M</span></div>`;
      }).join('');
      const noBuild = Deck.NO_BUILDING_COLORS.indexOf(color) !== -1;
      const buildRows = noBuild ? '' :
        `<div class="rl-row"><span>+ House</span><span>+${Deck.HOUSE_RENT_BONUS}M</span></div>` +
        `<div class="rl-row"><span>+ Hotel</span><span>+${Deck.HOTEL_RENT_BONUS}M</span></div>`;
      const cur = setRentUI(me.properties, color);
      const sheet = this._sheet(
        `<h3>${esc(colorLabel(color))} rent</h3>` +
        `<p>You own ${owned}/${REQ[color]}${owned ? ` · charging ${cur}M now` : ''}</p>` +
        `<div class="rent-levels">${rows}${buildRows}</div>` +
        '<button class="cta" id="rl-close">Close</button>');
      sheet.querySelector('#rl-close').addEventListener('click', () => this._closeOverlay());
      const scrim = this.$('overlay').querySelector('.scrim');
      if (scrim) scrim.addEventListener('click', () => this._closeOverlay());
    }

    /** Tap the "Properties" header to view your sets ENLARGED (like the hand) —
     *  each set is a row of full card faces with a color/count header (#3). */
    _showPropertiesLarge() {
      const me = this.game.players[0];
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet props-large');
      sheet.append(elNew('h3', null, 'Your properties'));
      const body = elNew('div', 'plarge-body');
      let any = false;
      Deck.allPropertyColors().forEach(color => {
        const grp = me.properties[color]; if (!grp) return;
        any = true;
        const req = REQ[color];
        for (let i = 0; i < grp.cards.length; i += req) {
          const cards = grp.cards.slice(i, i + req);
          const complete = cards.length >= req;
          const setDiv = elNew('div', 'plarge-set' + (complete ? ' done' : ''));
          setDiv.append(elNew('div', 'plarge-head', `${esc(colorLabel(color))} · ${cards.length}/${req}${complete ? ' ✓' : ''}`));
          const rowEl = elNew('div', 'plarge-row');
          cards.forEach(c => {
            const f = renderCardFace(c);
            f.style.setProperty('--fs', '13px'); f.style.cursor = 'default';
            rowEl.append(f);
          });
          setDiv.append(rowEl);
          body.append(setDiv);
        }
      });
      if (!any) body.append(elNew('div', 'plarge-empty', 'No properties yet'));
      sheet.append(body);
      const close = elNew('button', 'cta', 'Close');
      close.addEventListener('click', () => this._closeOverlay());
      sheet.append(close);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    /** One small property card for the tableau: filled with its property color
     *  (split for a two-color wild, rainbow for a multi-wild) + a value chip. */
    _miniCard(c, color) {
      const isWild = c.type === T.PROPERTY_WILD;
      const m = elNew('div', 'mcard' + (isWild ? ' wild' : ''));
      m.dataset.cid = c.id;   // lets a card that changes hands fly from here (_flyMoves)
      if (this._landing && this._landing.has(c.id)) m.style.visibility = 'hidden';
      // Fill the WHOLE card with its property color so a set reads at a glance
      // (two greens now obviously look like two green cards); value is a small
      // chip. A two-color wild splits; a multi-wild is a rainbow with a "W".
      if (isWild && c.isMulti) m.classList.add('rainbow');
      else if (isWild) m.style.background = `linear-gradient(160deg,var(--c-${c.colors[0]}) 0 50%,var(--c-${c.colors[1]}) 50% 100%)`;
      else m.style.background = `var(--c-${color})`;
      if (isWild) m.append(elNew('div', 'mc-w', c.isMulti ? '✦' : 'W'));
      m.append(elNew('div', 'mc-v', String(c.value)));
      return m;
    }
    _appendBank(container, player) {
      player.bank.slice().sort((a, b) => b.value - a.value).forEach(c => {
        const chip = elNew('div', 'bank-chip', `${c.value}M`);
        chip.dataset.cid = c.id;
        if (this._landing && this._landing.has(c.id)) chip.style.visibility = 'hidden';
        container.append(chip);
      });
    }

    _renderZoneBank(zone, player) {
      zone.innerHTML = '<div class="zlabel">Bank</div>';
      if (!player.bank.length) return;
      this._appendBank(zone, player);
    }
    _renderZoneProps(zone, player) {
      zone.innerHTML = '';
      // Tap the "Properties" header to view your sets enlarged (like the hand).
      const lbl = elNew('div', 'zlabel zlabel-tap', 'Properties');
      lbl.addEventListener('click', () => this._showPropertiesLarge());
      zone.append(lbl);
      this._appendSets(zone, player, { detail: true, own: true });
      // Moving a placed wildcard (free, no play used) lives on the top bar's wildcard button.
    }

    /** Placed wildcards the human can still re-color (have >1 possible color). */
    _myWilds(player) {
      const out = [];
      Object.keys(player.properties).forEach(color => {
        player.properties[color].cards.forEach(c => {
          if (c.type === T.PROPERTY_WILD && Deck.placeableColors(c).length > 1) out.push({ card: c, color });
        });
      });
      return out;
    }
    _wildName(card) { return card.isMulti ? 'multi-color wild' : card.colors.map(c => CM[c].label).join('/') + ' wild'; }

    _reassignFlow(wilds) {
      if (wilds.length === 1) return this._reassignPickColor(wilds[0]);
      // Matt, 2026-11-02: pick the CARD by looking at it, not a sentence per card.
      this._cardPicker('Move which?', wilds.map(w => ({
        cards: [w.card], tag: colorLabel(w.color), tagColor: w.color,
        onPick: () => this._reassignPickColor(w),
      })));
    }
    _reassignPickColor(w) {
      const valid = Deck.placeableColors(w.card).filter(c => c !== w.color);
      const moves = valid.map(color => ({ type: 'reassign', cardId: w.card.id, color }));
      // Pass the source color so the WIN/completes badge accounts for the wild
      // LEAVING w.color (its current set) — not just joining the new one.
      this._showColorPicker(moves, 'Move to…', { sourceColor: w.color });
    }

    _renderTable() {
      const g = this.game;
      this.$('draw-pile').innerHTML =
        `<div class="cardback"><span class="dk">Deck</span><span class="dk dn">${g.deck.length}</span><span class="mm">MATT'S</span><span class="mm">MONOPOLY</span></div><div class="count mm">×${g.deck.length}</div>`;
      const disc = this.$('discard-pile');
      const top = g.discard[g.discard.length - 1];
      disc.innerHTML = '';
      if (top) {
        const f = renderTile(top); f.style.cursor = 'default';
        f.dataset.cid = top.id;
        if (this._landing && this._landing.has(top.id)) f.style.visibility = 'hidden';
        disc.append(f);
        disc.append(elNew('div', 'count', `×${g.discard.length}`));
      } else {
        disc.append(elNew('div', 'empty'));
        disc.append(elNew('div', 'count', 'Discard'));
      }
    }

    /** The hand is RECONCILED, never rebuilt (2026-09-28). It used to be emptied
     *  and every card face rebuilt from scratch on every render - and render runs
     *  many times a turn, the computers' turns included - so the hand flickered and
     *  cards jumped. Each card's face is now built once and kept (`_handEls`, by card
     *  id); a render only adds new cards, drops departed ones, re-orders, re-sizes,
     *  and slides the cards that moved (a FLIP on transform). The tap handler asks
     *  at tap time whether a move is wanted, so it never has to be re-bound. */
    _renderHand(me, interactive) {
      const handEl = this.$('hand');
      if (!this._handEls) this._handEls = new Map();
      const els = this._handEls;
      const n = me.hand.length;
      const before = new Map();
      els.forEach((el, id) => { if (el.isConnected) { const r = el.getBoundingClientRect(); before.set(id, [r.left, r.top]); } });
      const want = new Set(me.hand.map(c => c.id));
      els.forEach((el, id) => { if (!want.has(id)) { el.remove(); els.delete(id); } });
      Array.from(handEl.children).forEach(ch => { if (!ch.dataset.cid || !els.has(ch.dataset.cid)) ch.remove(); });
      const clickable = interactive && !!this._pendingMove;
      const cards = [];
      me.hand.forEach((card, i) => {
        let f = els.get(card.id);
        if (!f) {
          f = renderTile(card);
          f.dataset.cid = card.id;
          f.addEventListener('click', () => { if (this._pendingMove) this._openDetail(card.id); });
          els.set(card.id, f);
        }
        f.style.cursor = clickable ? '' : 'default';
        if (handEl.children[i] !== f) handEl.insertBefore(f, handEl.children[i] || null);
        cards.push(f);
      });
      if (!n) return;
      // A grid of tiles: every card's value, set and name are on screen, nothing overlaps, nothing
      // scrolls. Columns fit the width (tiles 72px and up); the row height shrinks to fit the
      // rows left under the board (never under 62px; 54px on a very short phone).
      const gap = 5, pad = 6;
      const W = (handEl.clientWidth || Math.min(window.innerWidth, 560)) - pad * 2;
      const cols = Math.max(2, Math.floor((W + gap) / (72 + gap)));
      const rows = Math.ceil(n / cols);
      const maxH = Math.max(112, Math.round(window.innerHeight * 0.27));
      const rowH = Math.max(window.innerHeight <= 600 ? 54 : 62, Math.min(66, Math.floor((maxH - pad * 2 - (rows - 1) * gap) / rows)));
      handEl.style.setProperty('--cols', cols);
      handEl.style.setProperty('--rowh', rowH + 'px');
      if (typeof Element.prototype.animate === 'function') {
        cards.forEach(f => {
          const was = before.get(f.dataset.cid);
          if (!was) return;
          const r = f.getBoundingClientRect();
          const dx = was[0] - r.left, dy = was[1] - r.top;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
          f.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }],
            { duration: 240, easing: 'cubic-bezier(.2,.8,.3,1)' });
        });
      }
    }

    _narrate(move) {
      if (move.type === 'bank') return 'Banked';
      if (move.type === 'property') return 'New property';
      if (move.type === 'rent') return 'Rent! Pay up';
      if (move.type === 'action') {
        return ({
          [A.DEAL_BREAKER]: 'Deal Breaker!', [A.SLY_DEAL]: 'Sly Deal!', [A.FORCED_DEAL]: 'Forced Deal!',
          [A.DEBT_COLLECTOR]: 'Pay 5M!', [A.BIRTHDAY]: "It's my birthday!", [A.PASS_GO]: 'Pass Go',
          [A.HOUSE]: 'House', [A.HOTEL]: 'Hotel',
        }[this._actionOfMove(move)] || 'Plays a card');
      }
      return '';
    }
    _actionOfMove(move) {
      // find the card in any hand/discard to know its action (best effort)
      for (const p of this.game.players) {
        const c = p.hand.find(x => x.id === move.cardId); if (c) return c.action;
      }
      const d = this.game.discard.find(x => x.id === move.cardId);
      return d ? d.action : null;
    }

    /** A short, friendly summary of the human's own resolved move, built from
     *  the deterministic engine logs produced during it. '' = no toast. */
    _humanFeedback(move, logs) {
      logs = logs || [];
      // Total money paid TO you across all targets this move.
      const collected = logs.reduce((s, l) => {
        const m = l.match(/pays You (\d+)M/); return s + (m ? +m[1] : 0);
      }, 0);
      const someoneOwed = logs.some(l => /(plays|charges|asking|demanding)/.test(l)) ||
                          /rent|action/.test(move.type);
      const nobodyPaid = collected === 0 && logs.some(l => /nothing to pay/.test(l));

      if (move.type === 'rent') {
        return collected > 0 ? `Collected ${collected}M in rent` : 'Rent: nobody could pay';
      }
      if (move.type === 'action') {
        switch (this._actionOfMove(move)) {
          case A.SLY_DEAL: {
            const m = logs.map(l => l.match(/steals (.+?) from (.+?)\./)).find(Boolean);
            return m ? `${myName()} took ${m[1]} from ${nameize(m[2])}` : `${myName()} took a property`;
          }
          case A.FORCED_DEAL: {
            const m = logs.map(l => l.match(/swaps with (.+?): takes (.+?), gives (.+?)\./)).find(Boolean);
            return m ? `${myName()} took ${m[2]} from ${nameize(m[1])} for ${m[3]}` : `${myName()} swapped a property`;
          }
          case A.DEAL_BREAKER: {
            const m = logs.map(l => l.match(/DEAL BREAKS (.+?)'s (.+?) set/)).find(Boolean);
            return m ? `${myName()} took ${nameize(m[1])}'s ${m[2]} set` : (move.targetColor ? `${myName()} took the ${CM[move.targetColor].label} set` : `${myName()} took a set`);
          }
          case A.DEBT_COLLECTOR: return collected > 0 ? `Collected ${collected}M` : 'Debt: nobody could pay';
          case A.BIRTHDAY: return collected > 0 ? `Birthday: collected ${collected}M` : 'Birthday: nobody could pay';
          case A.PASS_GO: return 'Pass Go: drew 2 cards';
          case A.HOUSE: return 'Added a House';
          case A.HOTEL: return 'Added a Hotel';
        }
      }
      return ''; // bank / property placements are self-evident on the board
    }

    /** Announce an AI move. Property-stealing actions against the human get a
     *  blocking "beat" (a clear OK modal) so you never lose a property between
     *  frames; everything else is a brief toast + the usual AI pause. */
    async _announceAIMove(pl, mv, fresh) {
      const atk = pl.name;
      let beat = null, m;
      for (const l of fresh) {
        if ((m = l.match(/steals (.+?) from You\b/))) beat = `${atk} took your ${m[1]}.`;
        else if ((m = l.match(/DEAL BREAKS You's (.+?) set/))) beat = `${atk} took your ${m[1]} set.`;
        else if ((m = l.match(/swaps with You: takes (.+?), gives (.+?)\./))) beat = `${atk} played Forced Deal: took your ${m[1]}, gave you ${m[2]}.`;
      }
      if (beat) { await this._flightsLanded(); return this._beat('You were attacked!', beat, this._cardOfMove(mv)); }
      // Charged you (rent/debt/birthday)? You already saw the payment screen.
      const paid = fresh.reduce((s, l) => { const x = l.match(/You pays .+? (\d+)M/); return s + (x ? +x[1] : 0); }, 0);
      const hold = Math.max(1200, this._aiMs(this.aiDelay));   // an action reads for 1.2 s at any speed
      if (paid > 0) { this.toast(`${myName()} paid ${paid}M to ${atk}`); return delay(hold); }
      // The plain play shows on that computer's own panel (kept there until its next turn); no toast
      // over the piles where the played card lands. The pause is still 1.2 s or more at any speed.
      return delay(hold);
    }

    /** The card an AI move played — now sitting on top of the discard pile. */
    _cardOfMove(move) {
      for (let i = this.game.discard.length - 1; i >= 0; i--) {
        if (this.game.discard[i].id === move.cardId) return this.game.discard[i];
      }
      return null;
    }

    /** A blocking acknowledgement modal — pauses the game until the user taps OK.
     *  Shows the offending card face when one is supplied (per-attack visual). */
    _beat(title, msg, card) {
      return new Promise(resolve => {
        const sheet = this._sheet(
          `<h3>${esc(title)}</h3><div class="beat-card"></div><p>${esc(msg)}</p>` +
          '<button class="cta" id="beat-ok">OK</button>');
        if (card) {
          const f = renderCardFace(card);
          f.style.setProperty('--fs', '12px'); f.style.cursor = 'default';
          sheet.querySelector('.beat-card').append(f);
        }
        sheet.querySelector('#beat-ok').addEventListener('click', () => { this._closeOverlay(); resolve(); });
      });
    }

    /* ======================================================================
     * Human move selection
     * ====================================================================*/
    promptMove(view, legal) {
      this._legal = legal; this._view = view;
      return new Promise(resolve => { this._pendingMove = { resolve }; this.render(); });
    }

    // Over the hand limit, Pass first opens the discard sheet WITH a Back button
    // (Matt, 2026-11-04: a mistaken Pass left no way back to play a card). Nothing
    // has happened yet: the engine is still waiting on this move, so Back simply
    // closes the sheet and the turn carries on.
    _passClicked() {
      if (!this._pendingMove) return;
      const view = this._view;
      const over = view && view.me ? view.me.hand.length - 7 : 0;
      if (over <= 0) { this._resolveMove({ type: 'pass' }); return; }
      this.promptDiscards(view, over, true).then(ids => {
        if (!ids || !this._pendingMove) return;
        this._cachedDiscards = ids;
        this._resolveMove({ type: 'pass' });
      });
    }

    _resolveMove(move) {
      const p = this._pendingMove; this._pendingMove = null;
      // PRIVATE PLAY DATA (2026-11-25): every move the player chose, with its time (js/trip-wires/business.js).
      try { if (p && this._hm && this._hm.length < 600) this._hm.push([Date.now() - (this._t0 || Date.now()), String((move && move.type) || '?')]); } catch (e) {}
      this._closeDetail(); this._closeOverlay();
      if (p) p.resolve(move);
    }

    _openDetail(cardId) {
      if (!this._pendingMove) return;
      const card = this._view.me.hand.find(c => c.id === cardId);
      if (!card) return;
      const moves = this._legal.filter(m => m.cardId === cardId);
      const bankMove = moves.find(m => m.type === 'bank');
      const playMoves = moves.filter(m => m.type !== 'bank');
      // Flip applies only to two-color wilds (toggle between their two colors).
      // Multi-color "any" wilds aren't flipped — Play opens a color picker.
      const isWild = card.type === T.PROPERTY_WILD && !card.isMulti && card.colors.length > 1;
      const colors = card.type === T.PROPERTY_WILD ? card.colors : (card.color ? [card.color] : []);
      this._detail = { cardId, colorIdx: 0, colors, bankMove, playMoves, isWild, isMulti: card.type === T.PROPERTY_WILD && card.isMulti };
      this._drawDetail();
    }

    _drawDetail() {
      const d = this._detail;
      const card = this._view.me.hand.find(c => c.id === d.cardId);
      const root = this.$('card-detail');
      root.innerHTML = '<div class="scrim"></div>';
      const wrap = elNew('div', 'detail-wrap');
      // No dimmed half — Flip is gone, so show both colors of a wild at full
      // brightness (the dimming made the inactive half hard to read).
      wrap.append(renderCardFace(card));

      const acts = elNew('div', 'actions');
      const mkBtn = (cls, icon, label, enabled, fn) => {
        const b = elNew('button', 'act-btn ' + cls, `<span class="ic">${icon}</span><span class="lbl">${label}</span>`);
        b.disabled = !enabled;
        if (enabled) b.addEventListener('click', fn);
        return b;
      };
      // No Flip button: every wild (two-color AND any-color) picks its color in
      // the color-swatch picker on Play — Flip was redundant with that and
      // implied state it didn't keep.
      acts.append(mkBtn('bank', '🏦', 'Bank', !!d.bankMove, () => this._resolveMove(d.bankMove)));
      acts.append(mkBtn('play', '✔', 'Play', d.playMoves.length > 0, () => this._playFromDetail()));
      // "Close" just dismisses this card (returns to the hand). Ending the turn
      // is the board's big Pass button — two different actions, two names.
      acts.append(mkBtn('close', '✕', 'Close', true, () => this._closeDetail()));
      wrap.append(acts);
      // Explain a greyed-out Play so it doesn't look like a bug (clear banner
      // above the card — not crammed under it).
      if (d.playMoves.length === 0) {
        const reason = this._playDisabledReason(card);
        if (reason) wrap.append(elNew('div', 'detail-note', esc(reason)));
      }
      root.append(wrap);
      root.querySelector('.scrim').addEventListener('click', () => this._closeDetail());
      root.classList.add('show');
    }

    _playDisabledReason(card) {
      if (card.type === T.MONEY) return 'Money is banked, not played';
      if (card.type === T.RENT) return 'You don’t own any of this card’s colors';
      if (card.type !== T.ACTION) return '';
      // Complete sets I own, and whether any can actually take a building.
      const props = this._view.me.properties;
      const complete = Object.keys(props).filter(c => props[c].cards.length >= REQ[c]);
      const buildable = complete.filter(c => Deck.NO_BUILDING_COLORS.indexOf(c) === -1);
      const onlyRailUtil = complete.length > 0 && buildable.length === 0;
      switch (card.action) {
        case A.JUST_SAY_NO: return 'Plays automatically when you’re attacked';
        case A.DOUBLE_RENT: return 'Play it together with a Rent card to double it';
        case A.HOUSE:
          return onlyRailUtil ? 'Houses can’t go on Railroad or Utility sets'
                              : 'Needs a complete set with no house';
        case A.HOTEL:
          return onlyRailUtil ? 'Hotels can’t go on Railroad or Utility sets'
                              : 'Needs a complete set that already has a house';
        case A.DEAL_BREAKER: return 'No opponent has a complete set to steal';
        case A.SLY_DEAL:
        case A.FORCED_DEAL: return 'No opponent has a stealable property';
        default: return 'Can’t be played right now';
      }
    }

    _playFromDetail() {
      const d = this._detail;
      const card = this._view.me.hand.find(c => c.id === d.cardId);
      if (card.type === T.PROPERTY) {
        const mv = d.playMoves.find(m => m.type === 'property' && m.color === card.color) || d.playMoves[0];
        return this._resolveMove(mv);
      }
      // Every wildcard (two-color AND multi-color) is placed via an explicit
      // color picker with completion hints — no silent auto-assignment.
      if (card.type === T.PROPERTY_WILD) {
        if (d.playMoves.length === 1) return this._resolveMove(d.playMoves[0]);
        this._closeDetail();
        return this._showColorPicker(d.playMoves, 'Place wildcard as…');
      }
      // Rent gets its own clear flow (pick color/target, then a plain
      // "Double the Rent?" yes/no) — not a cryptic "Choose a target" list.
      if (card.type === T.RENT) {
        this._closeDetail(); return this._rentFlow(d.playMoves);
      }
      // Swap/steal get guided pickers so the lists stay short and unambiguous.
      if (card.type === T.ACTION && card.action === A.FORCED_DEAL) {
        this._closeDetail(); return this._forcedDealFlow(d.playMoves);
      }
      if (card.type === T.ACTION && card.action === A.SLY_DEAL) {
        this._closeDetail(); return this._slyDealFlow(d.playMoves);
      }
      // Deal Breaker ALWAYS gets an explicit player→set picker (even with one
      // set on the board) so a steal never resolves silently (#5).
      if (card.type === T.ACTION && card.action === A.DEAL_BREAKER) {
        this._closeDetail(); return this._dealBreakerFlow(d.playMoves);
      }
      // Single legal play → do it; otherwise pick a target.
      if (d.playMoves.length === 1) return this._resolveMove(d.playMoves[0]);
      this._closeDetail();
      this._showTargets(d.playMoves);
    }

    /** Rent: pick color + who pays, then an explicit "Double the Rent?" step.
     *  Replaces the confusing "Choose a target → Rent Light Blue" list (#5,#10). */
    _rentFlow(moves) {
      const view = this._view, me = view.me;
      const bases = moves.filter(m => !(m.doubleCardIds && m.doubleCardIds.length));
      const doubleOf = (b) => moves.find(m => m.doubleCardIds && m.doubleCardIds.length &&
        m.color === b.color && m.targetPlayerId === b.targetPlayerId);

      const askDouble = (base, back) => {
        const dbl = doubleOf(base);
        const amt = setRentUI(me.properties, base.color);
        if (!dbl) return this._resolveMove(base);
        const rCard = me.hand.find(c => c.id === base.cardId);
        const dCard = me.hand.find(c => dbl.doubleCardIds.indexOf(c.id) !== -1);
        this._cardPicker('Double it?', [
          { cards: [rCard, dCard].filter(Boolean), tag: `Double: ${amt * 2}M`, tagColor: base.color, onPick: () => this._resolveMove(dbl) },
          { cards: [rCard].filter(Boolean), tag: `Single: ${amt}M`, tagColor: base.color, onPick: () => this._resolveMove(base) },
        ]);
      };

      // Wild rent charges ONE player: pick who pays (avatar+name tiles) before
      // the double step (#2/#4 — was an ugly text-row list).
      const pickWho = (color, list, back) => {
        const amt = setRentUI(me.properties, color);
        const entries = list.map(b => ({
          id: b.targetPlayerId, name: this._oppName(view, b.targetPlayerId),
          avatar: this.meta[b.targetPlayerId].avatar, tint: this.meta[b.targetPlayerId].tint,
          sub: `pays ${amt}M`, onPick: () => askDouble(b, back),
        }));
        this._pickPlayerTile('Who pays?', entries, { onBack: back, backLabel: 'Back' });
      };

      // Group the base moves by your color set.
      const byColor = new Map();
      bases.forEach(b => { if (!byColor.has(b.color)) byColor.set(b.color, []); byColor.get(b.color).push(b); });
      const colors = [...byColor.keys()];
      if (colors.length === 1 && byColor.get(colors[0]).length === 1) return askDouble(byColor.get(colors[0])[0]);

      const showGrid = () => {
        const items = colors.map(color => {
          const list = byColor.get(color);
          const amt = setRentUI(me.properties, color);
          return {
            cards: me.properties[color].cards.slice(0, REQ[color]),
            tag: (list.length > 1 ? `One pays ${amt}M` : `Everyone pays ${amt}M`), tagColor: color,
            onPick: () => (list.length > 1 ? pickWho(color, list, showGrid) : askDouble(list[0], showGrid)),
          };
        });
        this._cardPicker('Rent', items);
      };
      showGrid();
    }

    /** Vertical, scrollable list picker with a sticky header. Each option is
     *  {label, win?, onPick}. A Cancel row is always appended. */
    _pickList(title, options, opts) {
      opts = opts || {};
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet picker');
      sheet.append(elNew('h3', null, esc(title)));
      if (opts.subtitle) sheet.append(elNew('p', null, esc(opts.subtitle)));
      const list = elNew('div', 'pick-list');
      options.forEach(o => {
        const b = elNew('button', 'pick' + (o.win ? ' win' : ''), esc(o.label));
        // Color-code the row by the property color so the choices read visually,
        // not as an undifferentiated wall of white text.
        if (o.color) { b.classList.add('pick-color'); b.style.setProperty('--pick-c', `var(--c-${o.color})`); }
        b.addEventListener('click', o.onPick);
        list.append(b);
      });
      const cancel = elNew('button', 'pick ghost', 'Cancel');
      cancel.addEventListener('click', () => this._closeOverlay());
      list.append(cancel);
      sheet.append(list);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    _showTargets(moves, title) {
      const view = this._view, me = view.me;
      // House / Hotel: tap the set it goes on.
      if (moves.every(m => m.type === 'action' && m.color && m.targetPlayerId == null && me.properties[m.color])) {
        return this._cardPicker(title || 'Which set?', moves.map(m => ({
          cards: me.properties[m.color].cards.slice(0, REQ[m.color]), tag: colorLabel(m.color), tagColor: m.color,
          onPick: () => this._resolveMove(m),
        })));
      }
      // Debt Collector and the like: tap the person.
      if (moves.every(m => m.targetPlayerId != null && m.targetCardId == null && m.targetColor == null && !m.color)) {
        return this._pickPlayerTile(title || 'Who?', moves.map(m => ({
          id: m.targetPlayerId, name: this._oppName(view, m.targetPlayerId),
          avatar: this.meta[m.targetPlayerId].avatar, tint: this.meta[m.targetPlayerId].tint,
          onPick: () => this._resolveMove(m),
        })));
      }
      const seen = {};
      const options = moves.map(m => {
        const lbl = this._describeMove(this._view, m);
        // Distinguish any still-identical labels as a last resort.
        seen[lbl.text] = (seen[lbl.text] || 0) + 1;
        const label = seen[lbl.text] > 1 ? `${lbl.text} (${seen[lbl.text]})` : lbl.text;
        // Surface the useful choices first (winning, then completing a set),
        // so on a 10-color wild you don't scroll past junk to find them.
        const rank = lbl.win ? 0 : (/completes/.test(lbl.text) ? 1 : 2);
        return { label, win: lbl.win, rank, onPick: () => this._resolveMove(m) };
      });
      options.sort((a, b) => a.rank - b.rank);
      this._pickList(title || 'Choose a target', options);
    }

    /** Wildcard color picker — an actual grid of COLOR SWATCHES (not a text
     *  list), completing colors first, with a Cancel that's always reachable. */
    /** Distinct complete-color count for MY board AFTER applying {color:delta}
     *  changes. This is the ONLY correct way to score a win/complete badge —
     *  the old `me.completeSets + 1` lied on reassignment (moving a wild breaks
     *  its source set, so the net set count often doesn't change). Mirrors the
     *  engine's completeSetCount (a set is complete at cards.length >= REQ). */
    _completeColorsAfter(deltas) {
      const me = this._view.me, counts = {};
      Object.keys(me.properties).forEach(c => { counts[c] = me.properties[c].cards.length; });
      Object.keys(deltas || {}).forEach(c => { counts[c] = (counts[c] || 0) + deltas[c]; });
      return Object.keys(counts).filter(c => counts[c] >= REQ[c]).length;
    }

    _showColorPicker(moves, title, opts) {
      const me = this._view.me;
      const src = opts && opts.sourceColor;   // set only when MOVING a placed wild
      const scored = moves.map(m => {
        const before = countOf(me.properties, m.color);
        const completes = before < REQ[m.color] && before + 1 >= REQ[m.color];
        // Simulate the true net effect: on a reassign the source loses a card.
        const deltas = src ? { [src]: -1, [m.color]: 1 } : { [m.color]: 1 };
        const win = this._completeColorsAfter(deltas) >= 3;
        return { m, completes, win, rank: win ? 0 : completes ? 1 : 2 };
      }).sort((a, b) => a.rank - b.rank);

      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet swatch-sheet');
      sheet.append(elNew('h3', null, esc(title || 'Place wildcard as…')));
      const grid = elNew('div', 'swatch-grid');
      scored.forEach(({ m, completes, win }) => {
        const dark = LIGHT_BANDS.indexOf(m.color) === -1;
        const b = elNew('button', 'swatch' + (win ? ' win' : completes ? ' completes' : ''));
        b.style.background = `var(--c-${m.color})`;
        if (!dark) b.style.color = '#1a1a1a';
        b.innerHTML = `<span class="sw-name">${esc(colorLabel(m.color))}</span>` +
          (win ? '<span class="sw-tag">🏆 WINS</span>' : completes ? '<span class="sw-tag">✓ completes</span>' : '');
        b.addEventListener('click', () => this._resolveMove(m));
        grid.append(b);
      });
      sheet.append(grid);
      const cancel = elNew('button', 'cta swatch-cancel', 'Cancel');
      cancel.addEventListener('click', () => this._closeOverlay());
      sheet.append(cancel);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    /* ----------------------------------------------------------------------
     * Visual property-tile picker (#7/#8 redesign). Steal/swap/rent choices are
     * shown as tappable mini property-set cards — color band + name + progress +
     * a gold amount + a ✓completes/🏆wins flag — grouped by player where the
     * target is an opponent (player-first, with a BACK button to review each).
     * -------------------------------------------------------------------- */

    /** Colored band element for a tile: solid color, split two-color wild, or
     *  rainbow multi-wild. `spec` = {color, colors, isWild, isMulti}. */
    _tileBand(spec) {
      const band = elNew('div', 'pp-band');
      if (spec.isWild && spec.isMulti) band.classList.add('rainbow');
      else if (spec.isWild && spec.colors && spec.colors.length >= 2)
        band.style.background = `linear-gradient(90deg,var(--c-${spec.colors[0]}) 0 50%,var(--c-${spec.colors[1]}) 50% 100%)`;
      else band.style.background = `var(--c-${spec.color})`;
      return band;
    }

    /** Every "which card?" choice (Matt, 2026-11-02: "Why write a sentence when you
     *  can just have me select the card by looking at my cards?"). The real card
     *  faces, a set fanned together; a pill under each (the set it sits in, its
     *  count, or an amount) edged in that set's color; gold ring = wins, green =
     *  completes. items: {cards, tag, tagColor, flag, onPick}. opts: {onBack, backLabel}. */
    _cardPicker(title, items, opts) {
      opts = opts || {};
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet picker card-pick');
      sheet.append(elNew('h3', null, esc(title)));
      const row = elNew('div', 'cpick-row');
      items.forEach(it => {
        const b = elNew('button', 'cpick' + (it.flag === 'win' ? ' win' : it.flag === 'completes' ? ' completes' : ''));
        const fan = elNew('div', 'cpick-fan');
        it.cards.forEach(c => { const f = renderCardFace(c); f.style.setProperty('--fs', '10.4px'); fan.append(f); });
        b.append(fan);
        if (it.flag) b.append(elNew('div', 'cpick-flag', it.flag === 'win' ? '🏆' : '✓'));
        if (it.tag) {
          const t = elNew('div', 'cpick-tag', esc(it.tag));
          if (it.tagColor) t.style.setProperty('--pick-c', `var(--c-${it.tagColor})`);
          b.append(t);
        }
        b.addEventListener('click', it.onPick);
        row.append(b);
      });
      sheet.append(row);
      const foot = elNew('div', 'ppick-foot');
      if (opts.onBack) {
        const back = elNew('button', 'pick ghost', opts.backLabel || 'Back');
        back.addEventListener('click', opts.onBack);
        foot.append(back);
      }
      const cancel = elNew('button', 'pick ghost', 'Cancel');
      cancel.addEventListener('click', () => this._closeOverlay());
      foot.append(cancel);
      sheet.append(foot);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }
    /** {card, color, count} for a property card a player holds, by id. */
    _cardOf(pv, cardId) {
      for (const color of Object.keys(pv.properties)) {
        const g = pv.properties[color], card = g.cards.find(x => x.id === cardId);
        if (card) return { card, color, count: g.cards.length };
      }
      return null;
    }
    /** One card-picker item for a single property card a player holds. */
    _cardItem(pv, cardId, flag, onPick) {
      const f = this._cardOf(pv, cardId);
      if (!f) return { cards: [], tag: 'Property', flag, onPick };
      return { cards: [f.card], tag: `${colorLabel(f.color)} ${f.count}/${REQ[f.color]}`, tagColor: f.color, flag, onPick };
    }

    /** Grid of property tiles. items: {color/colors/isWild/isMulti, name, sub,
     *  amount, flag('win'|'completes'|null), onPick}. opts: {subtitle, onBack,
     *  backLabel}. Always appends Back (if onBack) + Cancel in a footer row. */
    _propTilePicker(title, items, opts) {
      opts = opts || {};
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet picker');
      sheet.append(elNew('h3', null, esc(title)));
      if (opts.subtitle) sheet.append(elNew('p', null, esc(opts.subtitle)));
      const grid = elNew('div', 'ppick-grid');
      items.forEach(it => {
        const b = elNew('button', 'ppick' + (it.flag === 'win' ? ' win' : it.flag === 'completes' ? ' completes' : ''));
        b.append(this._tileBand(it));
        const body = elNew('div', 'pp-body');
        body.innerHTML =
          `<div class="pp-name">${esc(it.name)}</div>` +
          (it.sub ? `<div class="pp-sub">${esc(it.sub)}</div>` : '') +
          (it.amount ? `<div class="pp-amt">${esc(it.amount)}</div>` : '') +
          (it.flag ? `<div class="pp-flag${it.flag === 'win' ? ' win' : ''}">${it.flag === 'win' ? '🏆 WINS' : '✓ completes'}</div>` : '');
        b.append(body);
        b.addEventListener('click', it.onPick);
        grid.append(b);
      });
      sheet.append(grid);
      const foot = elNew('div', 'ppick-foot');
      if (opts.onBack) {
        const back = elNew('button', 'pick ghost', opts.backLabel || 'Back');
        back.addEventListener('click', opts.onBack);
        foot.append(back);
      }
      const cancel = elNew('button', 'pick ghost', 'Cancel');
      cancel.addEventListener('click', () => this._closeOverlay());
      foot.append(cancel);
      sheet.append(foot);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    /** A grid of PLAYER tiles — avatar emoji + name (+ optional sub), tinted per
     *  player. Used for "who pays?" and steal player-select (#2/#4). entries:
     *  {id,name,avatar,tint,sub,onPick}. opts: {subtitle,onBack,backLabel}. */
    _pickPlayerTile(title, entries, opts) {
      opts = opts || {};
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet picker');
      sheet.append(elNew('h3', null, esc(title)));
      if (opts.subtitle) sheet.append(elNew('p', null, esc(opts.subtitle)));
      const grid = elNew('div', 'plr-grid');
      entries.forEach(e => {
        const b = elNew('button', 'plr');
        b.style.setProperty('--plr-tint', e.tint || '#1f5fc8');
        b.innerHTML =
          `<div class="plr-av">${e.avatar || '🧑'}</div>` +
          `<div class="plr-txt"><div class="plr-name">${esc(e.name)}</div>` +
          (e.sub ? `<div class="plr-sub">${esc(e.sub)}</div>` : '') + '</div>';
        b.addEventListener('click', e.onPick);
        grid.append(b);
      });
      sheet.append(grid);
      const foot = elNew('div', 'ppick-foot');
      if (opts.onBack) {
        const back = elNew('button', 'pick ghost', opts.backLabel || 'Back');
        back.addEventListener('click', opts.onBack);
        foot.append(back);
      }
      const cancel = elNew('button', 'pick ghost', 'Cancel');
      cancel.addEventListener('click', () => this._closeOverlay());
      foot.append(cancel);
      sheet.append(foot);
      root.append(sheet);
      root.querySelector('.scrim').addEventListener('click', () => this._closeOverlay());
      root.classList.add('show');
    }

    /** Step 1 of an opponent-targeted action: pick which player (avatar + name
     *  tiles). `render(list, opp, back)` then shows that player's tiles; `back`
     *  returns here. A single opponent skips straight to their cards. */
    _pickStealPlayer(title, moves, render) {
      const view = this._view;
      const byId = new Map();
      moves.forEach(m => { if (!byId.has(m.targetPlayerId)) byId.set(m.targetPlayerId, []); byId.get(m.targetPlayerId).push(m); });
      const ids = [...byId.keys()];
      const oppOf = (id) => view.opponents.find(o => o.id === id);
      if (ids.length === 1) return render(byId.get(ids[0]), oppOf(ids[0]), null);
      const back = () => this._pickStealPlayer(title, moves, render);
      const entries = ids.map(id => {
        const opp = oppOf(id);
        const n = new Set(byId.get(id).map(m => m.targetCardId != null ? m.targetCardId : m.targetColor)).size;
        return {
          id, name: opp.name, avatar: this.meta[id].avatar, tint: this.meta[id].tint,
          onPick: () => render(byId.get(id), opp, back),
        };
      });
      this._pickPlayerTile(title, entries);
    }

    /** Tile spec from a _propDesc, for a steal/give grid. */
    _tileFromDesc(pd, flag, onPick) {
      if (!pd) return { name: 'Property', color: 'brown', count: 0, req: 0, onPick, flag: null };
      const rentTop = pd.isMulti ? null : (RENT[pd.color] ? RENT[pd.color][RENT[pd.color].length - 1] : null);
      return {
        name: pd.name, color: pd.color, isWild: pd.isWild, isMulti: pd.isMulti, colors: pd.colors,
        sub: `${pd.count}/${pd.req} · ${pd.value}M`,
        amount: rentTop != null ? `full-set rent ${rentTop}M` : null,
        flag, onPick,
      };
    }

    /** Describe a property a player holds: color/name, $value, set progress. */
    _propDesc(playerView, cardId) {
      for (const color of Object.keys(playerView.properties)) {
        const g = playerView.properties[color];
        const c = g.cards.find(x => x.id === cardId);
        if (!c) continue;
        const isWild = c.type === T.PROPERTY_WILD;
        const name = isWild
          ? (c.isMulti ? 'Wild' : c.colors.map(k => CM[k].label).join('/'))
          : colorLabel(color);
        return { color, name, value: c.value, count: g.cards.length, req: REQ[color], isWild,
                 isMulti: !!c.isMulti, colors: isWild ? c.colors.slice() : [color] };
      }
      return null;
    }

    /** Two cards a player can't tell apart (same color, value, real/wild) are
     *  interchangeable for a steal/swap — keep only the first of each so the
     *  list isn't padded with indistinguishable "(2)" duplicates. */
    _dedupeMoves(moves, propOf) {
      const seen = new Set(), out = [];
      for (const m of moves) {
        const pd = propOf(m);
        const sig = pd ? `${pd.color}:${pd.value}:${pd.isWild ? 'w' : 'p'}` : Math.random();
        if (seen.has(sig)) continue;
        seen.add(sig); out.push(m);
      }
      return out;
    }

    /** Sly Deal: pick a player, then a tile from that player's stealable props. */
    _slyDealFlow(moves) {
      this._pickStealPlayer('Sly Deal', moves, (list, opp, back) => {
        const me = this._view.me;
        const unique = this._dedupeMoves(list, (m) => this._propDesc(opp, m.targetCardId));
        const items = unique.map(m => this._cardItem(opp, m.targetCardId,
          this._stealFlag(this._propDesc(opp, m.targetCardId)), () => this._resolveMove(m)));
        this._cardPicker(opp.name, items, { onBack: back, backLabel: 'Back' });
      });
    }

    /** Deal Breaker: pick a player, then which of their COMPLETE sets to take —
     *  always an explicit choice (even with one set) so it never "just happens". */
    _dealBreakerFlow(moves) {
      this._pickStealPlayer('Deal Breaker', moves, (list, opp, back) => {
        const items = list.map(m => {
          const g = opp.properties[m.targetColor];
          // Only ONE complete set is stolen; an over-full color's extras stay (_stealCompleteSet).
          const win = this._completeColorsAfter({ [m.targetColor]: REQ[m.targetColor] }) >= 3;
          const bld = g ? (g.house ? ' 🏠' : '') + (g.hotel ? ' 🏨' : '') : '';
          return {
            cards: g ? g.cards.slice(0, REQ[m.targetColor]) : [],
            tag: colorLabel(m.targetColor) + bld, tagColor: m.targetColor,
            flag: win ? 'win' : null,
            onPick: () => this._resolveMove(m),
          };
        });
        this._cardPicker(opp.name, items, { onBack: back, backLabel: 'Back' });
      });
    }

    /** Forced Deal: player → take (tile) → give one of yours (tile), Back at each. */
    _forcedDealFlow(moves) {
      this._pickStealPlayer('Forced Deal', moves, (list, opp, back) => {
        this._forcedDealTake(list, opp, back);
      });
    }
    _forcedDealTake(list, opp, back) {
      const takeMap = new Map();
      list.forEach(m => {
        const pd = this._propDesc(opp, m.targetCardId);
        const sig = pd ? `${pd.color}:${pd.value}:${pd.isWild ? 'w' : 'p'}` : 'x';
        if (!takeMap.has(sig)) takeMap.set(sig, []);
        takeMap.get(sig).push(m);
      });
      const items = [...takeMap.values()].map(group => {
        const pd = this._propDesc(opp, group[0].targetCardId);
        return this._cardItem(opp, group[0].targetCardId, this._stealFlag(pd, true), () =>
          this._forcedDealGive(group, () => this._forcedDealTake(list, opp, back)));
      });
      this._cardPicker(`Take from ${opp.name}`, items, { onBack: back, backLabel: 'Back' });
    }
    _forcedDealGive(moves, back) {
      const me = this._view.me;
      const unique = this._dedupeMoves(moves, (m) => this._propDesc(me, m.myCardId));
      const items = unique.map(m => this._cardItem(me, m.myCardId, null, () => this._resolveMove(m)));
      this._cardPicker('Give which?', items, { onBack: back, backLabel: 'Back' });
    }

    /** Would taking this property complete a set for me / win the game? */
    _stealFlag(pd, noWin) {
      if (!pd) return null;
      const me = this._view.me;
      const before = countOf(me.properties, pd.color);
      const completes = before < REQ[pd.color] && before + 1 >= REQ[pd.color];
      if (!completes) return null;
      return (!noWin && this._completeColorsAfter({ [pd.color]: 1 }) >= 3) ? 'win' : 'completes';
    }

    _closeDetail() { const r = this.$('card-detail'); r.classList.remove('show'); r.innerHTML = ''; }
    _closeOverlay() { const r = this.$('overlay'); r.classList.remove('show'); r.innerHTML = ''; }

    _oppName(view, id) {
      const o = view.opponents.find(x => x.id === id);
      return o ? o.name : 'opponent';
    }
    _findProp(props, cardId) {
      for (const color of Object.keys(props)) if (props[color].cards.some(c => c.id === cardId)) return { color };
      return null;
    }

    _describeMove(view, move) {
      const me = view.me;
      const card = me.hand.find(c => c.id === move.cardId);
      if (move.type === 'property') {
        const before = countOf(me.properties, move.color);
        const completes = before < REQ[move.color] && before + 1 >= REQ[move.color];
        const win = this._completeColorsAfter({ [move.color]: 1 }) >= 3;
        return { text: CM[move.color].label + (win ? ' 🏆 WINS!' : completes ? ' ✓ completes' : ''), win };
      }
      if (move.type === 'rent') {
        const base = setRentUI(me.properties, move.color);
        const mult = Math.pow(2, (move.doubleCardIds || []).length);
        const who = move.targetPlayerId != null ? this._oppName(view, move.targetPlayerId) : 'all';
        return { text: `Rent ${CM[move.color].label}${mult > 1 ? ' ×2' : ''} → ${who} pays ${base * mult}M` };
      }
      if (move.type === 'action') {
        const who = move.targetPlayerId != null ? this._oppName(view, move.targetPlayerId) : null;
        switch (card.action) {
          case A.DEBT_COLLECTOR: return { text: `${who}: pay 5M` };
          case A.HOUSE: return { text: 'House → ' + CM[move.color].label };
          case A.HOTEL: return { text: 'Hotel → ' + CM[move.color].label };
          case A.SLY_DEAL: {
            const opp = view.opponents.find(o => o.id === move.targetPlayerId);
            const f = opp && this._findProp(opp.properties, move.targetCardId);
            return { text: `Steal ${f ? CM[f.color].label : 'property'} from ${who}` };
          }
          case A.FORCED_DEAL: {
            const opp = view.opponents.find(o => o.id === move.targetPlayerId);
            const t = opp && this._findProp(opp.properties, move.targetCardId);
            const m = this._findProp(me.properties, move.myCardId);
            return { text: `Give ${m ? CM[m.color].label : '?'}, take ${t ? CM[t.color].label : '?'} (${who})` };
          }
          case A.DEAL_BREAKER: {
            const win = this._completeColorsAfter({ [move.targetColor]: REQ[move.targetColor] }) >= 3;
            return { text: `Deal Breaker: ${who}'s ${CM[move.targetColor].label}` + (win ? ' 🏆' : ''), win };
          }
        }
      }
      return { text: 'Play' };
    }

    /* ======================================================================
     * Reactive overlays
     * ====================================================================*/
    _sheet(html) {
      const root = this.$('overlay');
      root.innerHTML = '<div class="scrim"></div>';
      const sheet = elNew('div', 'sheet', html);
      root.append(sheet);
      root.classList.add('show');
      return sheet;
    }

    /** What the attack on you would take, from the computer's chosen move (display only):
     *  {text, cards}. Falls back to the card's name when the move is not known. */
    _atRisk(view, ctx) {
      const card = ctx.actionCard, m = this._aiMove, me = view.me;
      const atk = view.opponents.find(o => o.id === ctx.attackerId);
      if (!m || m.cardId !== card.id) return { text: '', cards: [] };
      if (card.action === A.DEAL_BREAKER && m.targetColor && me.properties[m.targetColor]) {
        return { text: `Your ${CM[m.targetColor].label} set`, cards: me.properties[m.targetColor].cards.slice(0, REQ[m.targetColor]) };
      }
      if (card.action === A.SLY_DEAL && m.targetCardId != null) {
        const f = this._cardOf(me, m.targetCardId);
        if (f) return { text: `Your ${f.card.type === T.PROPERTY_WILD ? 'wildcard' : colorLabel(f.color)}`, cards: [f.card] };
      }
      if (card.action === A.FORCED_DEAL && m.targetCardId != null) {
        const mine = this._cardOf(me, m.targetCardId), theirs = atk && m.myCardId != null ? this._cardOf(atk, m.myCardId) : null;
        if (mine) return { text: `Your ${mine.card.type === T.PROPERTY_WILD ? 'wildcard' : colorLabel(mine.color)}` + (theirs ? ` for their ${theirs.card.type === T.PROPERTY_WILD ? 'wildcard' : colorLabel(theirs.color)}` : ''), cards: theirs ? [mine.card, theirs.card] : [mine.card] };
      }
      return { text: '', cards: [] };
    }

    promptJSN(view, ctx) {
      const card = ctx.actionCard;
      const atkName = this._oppName(view, ctx.attackerId);
      const mine = ctx.responderRole === 'attacker';
      const risk = mine ? { text: '', cards: [] } : this._atRisk(view, ctx);
      return new Promise(resolve => {
        const sheet = this._sheet(
          `<h3>Just Say No?</h3><p>${mine
            ? esc(atkName) + ' cancelled your ' + esc(card.name)
            : esc(atkName) + ': ' + esc(card.name) + (risk.text ? '. ' + esc(risk.text) : '')}</p>` +
          '<div class="beat-card jsn-cards"></div>' +
          '<div class="row jsn-row"><button class="opt win" id="jsn-yes">Just Say No</button>' +
          '<button class="opt ghost" id="jsn-no">' + (mine ? 'Let it cancel' : 'Allow it') + '</button></div>');
        const cardsEl = sheet.querySelector('.jsn-cards');
        (risk.cards.length ? risk.cards : []).forEach(c => { const f = renderCardFace(c); f.style.setProperty('--fs', '10.4px'); f.style.cursor = 'default'; cardsEl.append(f); });
        if (!risk.cards.length) cardsEl.remove();
        sheet.querySelector('#jsn-yes').addEventListener('click', () => { this._closeOverlay(); resolve(true); });
        sheet.querySelector('#jsn-no').addEventListener('click', () => { this._closeOverlay(); resolve(false); });
      });
    }

    /** `opts.jsn` (MD-4): called when the human is defending against a rent/
     *  debt/birthday charge AND still holds a Just Say No card. Adds a Just Say
     *  No option right on this screen (bank/properties/amount already visible,
     *  answering "how can I decide without knowing what I'd pay") instead of a
     *  separate bare yes/no prompt. Resolves { jsn, ids } in that mode instead
     *  of the plain ids[] the normal choosePayment call expects - see
     *  HumanAgent.respondToAction/choosePayment for how the two calls hand off. */
    promptPayment(view, ctx, opts = {}) {
      const me = view.me;
      const completeColors = new Set(Object.keys(me.properties).filter(c => me.properties[c].cards.length >= REQ[c]));
      // Gather selectable assets, keeping the real card object so we can render
      // an authentic face for each (bank money, then property cards/buildings).
      const bankAssets = me.bank.filter(c => c.canPay !== false).map(c => ({ card: c, value: c.value }));
      const propAssets = [];
      Object.keys(me.properties).forEach(color => {
        const g = me.properties[color];
        const breaks = completeColors.has(color); // paying with this breaks a finished set
        g.cards.forEach(c => { if (c.canPay) propAssets.push({ card: c, value: c.value, breaks }); });
        if (g.house) propAssets.push({ card: g.house, value: g.house.value, breaks });
        if (g.hotel) propAssets.push({ card: g.hotel, value: g.hotel.value, breaks });
      });
      const all = bankAssets.concat(propAssets);
      const total = all.reduce((s, a) => s + a.value, 0);
      const required = Math.min(ctx.amount, total);
      const creditor = this._oppName(view, ctx.creditorId);
      const reasonWord = ctx.reason === 'birthday' ? 'Birthday' : ctx.reason === 'rent' ? 'Rent' : 'Debt';
      const jsnBtnHTML = opts.jsn ? '<button class="pay-jsn" id="pay-jsn">Just Say No</button>' : '';

      return new Promise(resolve => {
        const root = this.$('overlay');
        root.innerHTML = '';

        if (!all.length) {
          const sheet = this._sheet(`<h3>You owe ${ctx.amount}M to ${esc(creditor)}</h3>` +
            '<p>Nothing to pay</p>' +
            '<button class="cta" id="ok">OK</button>' + (opts.jsn ? '<button class="cta ghost-cta" id="ok-jsn">Just Say No instead</button>' : ''));
          sheet.querySelector('#ok').addEventListener('click', () => { this._closeOverlay(); resolve(opts.jsn ? { jsn: false, ids: [] } : []); });
          const jsnAlt = sheet.querySelector('#ok-jsn');
          if (jsnAlt) jsnAlt.addEventListener('click', () => { this._closeOverlay(); resolve({ jsn: true }); });
          return;
        }

        const selected = new Set();
        const screen = elNew('div', 'pay-screen');
        // Minimal copy: who + amount on top, a short "Tap to select" hint below.
        // In JSN mode, name the attacking card first so the decision has context
        // (mirrors the old standalone prompt's copy, just ahead of the numbers).
        const jsnContext = opts.jsn && ctx.actionCard
          ? `<div class="pay-jsn-context">${esc(this._oppName(view, ctx.attackerId))} played ${esc(ctx.actionCard.name)}</div>` : '';
        const banner = elNew('div', 'pay-banner', jsnContext +
          `<div class="main">Pay ${ctx.amount}M to ${esc(creditor)}</div>` +
          `<div class="sub" id="pay-sub">${esc(reasonWord)} · tap cards to select</div>`);

        // Scrollable middle: the charging card, then labelled bank + property rows.
        const scroll = elNew('div', 'pay-scroll');
        if (ctx.sourceCard) { const sc = renderCardFace(ctx.sourceCard); sc.classList.add('pay-source'); sc.style.cursor = 'default'; scroll.append(sc); }

        const refresh = () => {
          const s = all.filter(a => selected.has(a.card.id)).reduce((sum, a) => sum + a.value, 0);
          sel.textContent = `Selected ${s}M`;
          payBtn.disabled = s < required;
          // Minimal hint; still flags overpay (no change back).
          banner.querySelector('#pay-sub').textContent =
            s > required ? `Overpaying ${s - required}M · no change given`
          : s === required ? 'Tap Pay'
          : `Need ${required}M`;
        };
        const mkZone = (label, assets, emptyMsg) => {
          scroll.append(elNew('div', 'pay-zlabel', label));
          const zone = elNew('div', 'pay-zone');
          if (!assets.length) zone.append(elNew('div', 'zempty', emptyMsg));
          assets.forEach(a => {
            const wrap = elNew('div', 'pay-card' + (a.breaks ? ' breaks' : ''));
            wrap.append(renderCardFace(a.card));
            if (a.breaks) wrap.append(elNew('div', 'breaks-tag', '⚠ breaks set'));
            wrap.addEventListener('click', () => {
              if (selected.has(a.card.id)) { selected.delete(a.card.id); wrap.classList.remove('sel'); }
              else { selected.add(a.card.id); wrap.classList.add('sel'); }
              refresh();
            });
            zone.append(wrap);
          });
          scroll.append(zone);
        };
        mkZone('Bank', bankAssets, 'No bank cards');
        mkZone('Properties', propAssets, 'No properties');

        // Fixed footer so the controls never float over the board. Just Say No
        // (jsn mode only) sits alongside Pay/Clear - a third, equally-valid choice,
        // not a buried afterthought.
        const footer = elNew('div', 'pay-footer');
        const sel = elNew('div', 'pay-selected', 'Selected 0M');
        const payBtn = elNew('button', 'pay-go', 'Pay'); payBtn.disabled = true;
        const clearBtn = elNew('button', 'pay-clear', 'Clear');
        const btns = elNew('div', 'pay-actions'); btns.append(payBtn, clearBtn);
        if (jsnBtnHTML) btns.insertAdjacentHTML('beforeend', jsnBtnHTML);
        footer.append(sel, btns);

        payBtn.addEventListener('click', () => { this._closeOverlay(); resolve(opts.jsn ? { jsn: false, ids: [...selected] } : [...selected]); });
        clearBtn.addEventListener('click', () => {
          selected.clear();
          screen.querySelectorAll('.pay-card.sel').forEach(e => e.classList.remove('sel'));
          refresh();
        });
        const jsnBtn = footer.querySelector('#pay-jsn');
        if (jsnBtn) jsnBtn.addEventListener('click', () => { this._closeOverlay(); resolve({ jsn: true }); });

        screen.append(banner, scroll, footer);
        root.append(screen);
        root.classList.add('show');
        refresh();
      });
    }

    promptDiscards(view, count, canBack) {
      const hand = view.me.hand.slice();
      return new Promise(resolve => {
        const selected = new Set();
        const sheet = this._sheet(
          `<h3>Discard ${count}</h3>` +
          '<div class="cpick-row" id="d-row"></div><button class="cta" id="d-go" disabled>Discard</button>' +
          (canBack ? '<button class="cta ghost-cta" id="d-back">Back</button>' : ''));
        sheet.classList.add('picker');
        const back = sheet.querySelector('#d-back');
        if (back) back.addEventListener('click', () => { this._closeOverlay(); resolve(null); });
        const row = sheet.querySelector('#d-row');
        const go = sheet.querySelector('#d-go');
        const refresh = () => { go.disabled = selected.size !== count; };
        hand.forEach(c => {
          const b = elNew('button', 'cpick');
          b.type = 'button';
          b.append(renderTile(c));
          b.addEventListener('click', () => {
            if (selected.has(c.id)) selected.delete(c.id);
            else { if (selected.size >= count) return; selected.add(c.id); }
            b.classList.toggle('chosen', selected.has(c.id)); refresh();
          });
          row.append(b);
        });
        go.addEventListener('click', () => { this._closeOverlay(); resolve([...selected]); });
        refresh();
      });
    }

    promptWildColor(view, card, valid) {
      const me = view.me;
      const what = card.isMulti ? 'multi-color' : (card.colors || []).map(c => CM[c].label).join(' / ');
      return new Promise(resolve => {
        const root = this.$('overlay');
        root.innerHTML = '<div class="scrim"></div>';
        const sheet = elNew('div', 'sheet swatch-sheet');
        // Framed as an INCOMING card (this only fires when you acquire a wild via
        // payment / Sly Deal / Forced Deal) so it never looks like a stray bug.
        sheet.append(elNew('h3', null, 'You received a wildcard'));
        sheet.append(elNew('p', null, `Assign your new ${what} wildcard to a set:`));
        const grid = elNew('div', 'swatch-grid');
        const scored = valid.map(color => {
          const before = countOf(me.properties, color);
          const completes = before < REQ[color] && before + 1 >= REQ[color];
          // An acquired wild is a NEW card entering your board (no source set).
          const win = this._completeColorsAfter({ [color]: 1 }) >= 3;
          return { color, completes, win, rank: win ? 0 : completes ? 1 : 2 };
        }).sort((a, b) => a.rank - b.rank);
        scored.forEach(({ color, completes, win }) => {
          const dark = LIGHT_BANDS.indexOf(color) === -1;
          const b = elNew('button', 'swatch' + (win ? ' win' : completes ? ' completes' : ''));
          b.style.background = `var(--c-${color})`;
          if (!dark) b.style.color = '#1a1a1a';
          b.innerHTML = `<span class="sw-name">${esc(colorLabel(color))}</span>` +
            (win ? '<span class="sw-tag">🏆 WINS</span>' : completes ? '<span class="sw-tag">✓ completes</span>' : '');
          b.addEventListener('click', () => { this._closeOverlay(); resolve(color); });
          grid.append(b);
        });
        sheet.append(grid);
        root.append(sheet);
        root.classList.add('show');
      });
    }

    /* ---- toast + winner ------------------------------------------------ */
    toast(msg) {
      if (!msg) return;
      const t = this.$('toast');
      if (this.$('overlay').classList.contains('show') || this.$('card-detail').classList.contains('show')) return;   // never over a sheet
      t.innerHTML = `<div class="msg">${esc(msg)}</div>`;
      // Over the table strip (between the opponents and your own board), never over the hand.
      const tb = this.$('table').getBoundingClientRect();
      if (tb.width) { t.style.left = (tb.left + 8) + 'px'; t.style.width = (tb.width - 16) + 'px'; t.style.top = (tb.top + 2) + 'px'; }
      t.classList.add('show');
      clearTimeout(this._toastT);
      this._toastT = setTimeout(() => t.classList.remove('show'), 2600);
    }

    showWinner() {
      const w = this.game.winner;
      const root = this.$('winner');
      const sets = this.game.completeColors(w).map(c => CM[c].label).join(', ');
      if (!this._resultRecorded) {
        // A marker this page armed that was taken elsewhere (a page frozen 30+ minutes, the hub
        // settled it): this game already counted as a loss, so it records nothing more.
        let lost = false;
        try { lost = !!(this._qArmed && window.__ghStats && window.__ghStats.quitLost && window.__ghStats.quitLost('business')); } catch (e) {}
        try { if (window.__ghStats && window.__ghStats.dropQuit) window.__ghStats.dropQuit('business'); } catch (e) {}
        this._qArmed = false;
        if (!lost) this._recordResult(w.id === 0);
        this._resultRecorded = true;
        this._clearSave();
      }
      const s = this._loadStats();
      root.innerHTML =
        '<div class="scrim"></div><div class="win-card">' +
        '<button type="button" class="win-x" id="win-close" aria-label="Close">✕</button>' +
        `<h1>${w.id === 0 ? esc(myName()) + ' wins! 🎉' : esc(w.name) + ' wins'}</h1>` +
        `<p>Winning sets: ${esc(sets)}</p>` +
        `<p class="win-stats">Record: ${s.won}W – ${s.lost}L</p>` +
        '<button class="cta" id="again">' + (window.__bdChallenge && window.__bdChallenge.live() ? 'Retry Challenge' : 'Play Again') + '</button>' +
        '<button class="cta ghost-cta" id="win-stats">View Stats</button>' +
        '<button class="cta ghost-cta" id="win-hub">Game Hub</button></div>';
      root.querySelector('#again').addEventListener('click', () => this.showSetup());
      root.querySelector('#win-stats').addEventListener('click', () => this.showStats('win'));
      root.querySelector('#win-hub').addEventListener('click', () => this._toHub());
      // No "view board" equivalent exists here (the board is deliberately hidden
      // behind .game-over so its dead "New Game" can't be tapped through this
      // overlay - see below), so the X reuses the same "Game Hub" exit.
      root.querySelector('#win-close').addEventListener('click', () => this._toHub());
      root.classList.add('show');
      // The winner line is one line: shrink it to fit the card, never "wins" alone on row two.
      try { const h1 = root.querySelector('h1'); h1.style.whiteSpace = 'nowrap'; let fs = parseFloat(getComputedStyle(h1).fontSize);
        while (h1.scrollWidth > h1.clientWidth && fs > 15) { fs -= 1; h1.style.fontSize = fs + 'px'; } } catch (e) {}
      // The board's bottom "New Game" sits under this overlay (dead tap); hide it
      // so "Play Again" is the single, working restart.
      document.getElementById('app').classList.add('game-over');

      // Hidden challenge: on a qualifying human win (2+ AI at Normal or higher), record
      // it and reveal the code. Inert unless the profile name matches the trigger.
      try {
        if (window.__bdChallenge && window.__bdChallenge.live() && w.id === 0
            && (this._lastNumAI | 0) >= 2 && (this.difficulty === 'normal' || this.difficulty === 'hard')) {
          window.__bdChallenge.recordWinAndReveal();
        }
      } catch (e) { /* never break the game */ }
    }

    /* ---- stats (persisted wins/losses) --------------------------------- */
    _loadStats() {
      try { return Object.assign({ played: 0, won: 0, lost: 0 }, JSON.parse(localStorage.getItem('bd-stats') || '{}')); }
      catch (e) { return { played: 0, won: 0, lost: 0 }; }
    }
    /** The options that define this game, recorded with its result (2026-10-30). Pace is display only. */
    _statsMode() { return { ai: this._lastNumAI | 0 }; }
    /** Settings chosen that do not define the game (2026-11-16, Matt: "save all data"): the computers' speed. */
    _statsDetail() { return { pace: String(this.pace || 'normal') }; }
    /** PRIVATE play data (2026-11-16, Matt: "ALL data from ALL games played should be recorded"): the
     *  whole game for the admin play log's `x` only (never the stats store): every engine log line in
     *  order (each play, payment, Just Say No, draw and discard), each player's final hand, bank and
     *  properties, turns, who won, the end reason, time played. `sv` = a save not loaded on this page. */
    _privateLog(why, sv) {
      const card = (c) => { try { return Deck.describe(c); } catch (e) { return '?'; } };
      const g = sv ? sv.game : this.game;
      if (!g) return { why };
      const live = !sv && this.game;
      const pl = (g.players || []).map((p, i) => {
        const props = {};
        for (const col of Object.keys(p.properties || {})) {
          const grp = p.properties[col] || {};
          props[col] = [(grp.cards || []).map(card), grp.house ? 1 : 0, grp.hotel ? 1 : 0];
        }
        let sets = null;
        try { if (live) sets = this.game.completeColors(this.game.players[i]); } catch (e) {}
        return { n: sv ? (sv.names || [])[i] : p.name, ai: i > 0, hand: (p.hand || []).map(card),
          bank: (p.bank || []).map(card), bv: (p.bank || []).reduce((s, c) => s + ((c && c.value) || 0), 0),
          props, sets };
      });
      let logs = (g.logs || []).map(String);
      let cut = 0;
      while (logs.length > 1 && JSON.stringify(logs).length > 14000) { logs = logs.slice(1); cut++; }
      const w = live && this.game.winner;
      const t0 = sv ? sv.t0 : this._t0;
      return {
        why, diff: this.difficulty, ai: this._lastNumAI | 0, pace: String(this.pace || 'normal'),
        turn: g.turn | 0, cur: g.currentPlayerIndex | 0, win: w ? w.id : null, winName: w ? w.name : null,
        resumed: !!(sv || this._resumed), ms: t0 ? Date.now() - t0 : null, deck: (g.deck || []).length,
        disc: (g.discard || []).length, pl, logs, logsCut: cut || undefined,
        // (2026-11-25) t0 = the epoch ms each of the player's moves (hm: [ms, type], chosen on this page) counts from.
        t0: t0 || null, hm: sv ? undefined : (this._hm || []).slice(),
      };
    }
    _recordResult(humanWon) {
      // Unified Game Stats (per difficulty), recorded BEFORE the bd-stats increment so the
      // one-time bd-stats fold reads the pre-game value. bd-stats is still kept as-is below.
      // `log` = the private play data (a thunk; read inside the recorder's own try, never blocks).
      const sv = this._logFrom || null; this._logFrom = null;
      const log = () => this._privateLog(sv ? 'discard' : (this.game && this.game.winner ? 'end' : 'discard'), sv);
      try {
        if (window.__ghStats) {
          window.__ghStats.record('business', this.difficulty, humanWon, false, this._statsMode(), this._statsDetail(), log || null);
        } else {
          console.warn('[business-deal] __ghStats unavailable, queueing this result to sync into the shared leaderboard later', this.difficulty, humanWon);
          let x = null;
          try { x = typeof log === 'function' ? log() : (log || null); } catch (e) { x = null; }
          _queuePendingStat('business', this.difficulty, humanWon, this._statsMode(), this._statsDetail(), x);
        }
      } catch (e) {}
      this._bumpBdStats(humanWon);
    }
    _bumpBdStats(humanWon) {
      const s = this._loadStats();
      s.played++; if (humanWon) s.won++; else s.lost++;
      try { localStorage.setItem('bd-stats', JSON.stringify(s)); } catch (e) {}
    }
    // `origin` is the screen you came from ('win' or 'setup'); Back returns there
    // instead of leaving you to the phone Back button (which exits to the hub) (#10).
    showStats(origin) {
      // Hide the screen we came from so the stats sheet fully replaces it — the
      // win card shares #overlay's z-index and was showing THROUGH the stats
      // sheet (#11/#12). _statsBack re-shows the origin.
      if (origin === 'win') this.$('winner').classList.remove('show');
      else if (origin === 'setup') this.$('setup').classList.remove('show');
      const s = this._loadStats();
      const rate = s.played ? Math.round(100 * s.won / s.played) : 0;
      const cell = (n, l) => `<div class="stat"><div class="stat-n">${n}</div><div class="stat-l">${l}</div></div>`;
      const sheet = this._sheet(
        '<h3>Your Stats</h3><div class="stats-grid">' +
        cell(s.played, 'Played') + cell(s.won, 'Won') + cell(s.lost, 'Lost') + cell(rate + '%', 'Win rate') +
        '</div><button class="cta" id="stats-back">Back</button>');
      sheet.querySelector('#stats-back').addEventListener('click', () => this._statsBack(origin));
      // THERE IS NO "RESET STATS" BUTTON, and there must not be one again
      // (removed 2026-09-01). It called localStorage.removeItem('bd-stats') with
      // no confirmation, one tap from Back. Two ways that broke THE LAW:
      //   1. It wiped the played/won/lost this screen exists to show, with no
      //      undo - earned history, which rule 2 says is never destroyed.
      //   2. bd-stats is folded into the unified gamehub.stats ONCE, and that
      //      fold only ever runs inside game-stats-global.js's record(), i.e.
      //      only when a game FINISHES. On any device where business._leg had
      //      not latched yet, this deleted that player's entire pre-unified
      //      Monopoly Deal history before it could ever be carried forward -
      //      permanently, since foldLegacy would then find nothing (rules 1/5).
      // The app-wide clears that legitimately exist are node scripts with a
      // backup, a dry run and a verified re-read. A button is the wrong home.
    }
    /** Return from Stats to where it was opened from — showStats hid that screen,
     *  so re-show it now (rebuilds cleanly, no stacked overlays). */
    _statsBack(origin) {
      this._closeOverlay();
      if (origin === 'win' && this.game && this.game.winner) this.showWinner();
      else if (origin === 'settings') this._openSettings();
      else this.showSetup();
    }
  }

  /* ---- shared helpers --------------------------------------------------- */
  function countOf(props, color) { return props[color] ? props[color].cards.length : 0; }
  function shortName(card) {
    if (card.type === T.MONEY) return card.value + 'M';
    if (card.type === T.PROPERTY) return colorLabel(card.color);
    if (card.type === T.PROPERTY_WILD) return card.isMulti ? 'Wild (any)' : card.colors.map(c => CM[c].label).join('/');
    // Use the same label the card face shows (e.g. "DOUBLE RENT", not the deck's
    // "Double The Rent") so the discard list matches the card.
    return ACTION_LABEL[card.action] || card.name;
  }
  function setRentUI(props, color) {
    const g = props[color];
    if (!g || !g.cards.length) return 0;
    const t = RENT[color];
    let r = t[Math.min(g.cards.length, t.length) - 1];
    if (g.cards.length >= REQ[color] && Deck.NO_BUILDING_COLORS.indexOf(color) === -1) {
      if (g.house) r += Deck.HOUSE_RENT_BONUS;
      if (g.hotel) r += Deck.HOTEL_RENT_BONUS;
    }
    return r;
  }

  return { BusinessDealUI, HumanAgent, renderCardFace };
});
