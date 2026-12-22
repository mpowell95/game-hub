// hub.js — Game Hub shell: a launcher grid that mounts self-contained game
// modules into a single content area (no full page reload), using each
// module's standard contract:
//   init(container)  — mount the game
//   destroy()        — tear it down when the user goes back to the hub
//
// Adding a game = drop its folder under the hub and add an entry to GAMES.

import './page-watch.js';   // starts watching for added scripts from the first moment (2026-12-02; startPageWatch below)
import { setHubRef, exposeSeam } from './seams.js';
import { loadProfile, hasName } from './profile-store.js';
import { isChallengeActive, isAdmin, isDevProfile } from './challenge/hooks.js';
// stats-net.js and name-gate.js are imported LAZILY, at their call sites (2026-09-01).
//
// Both were static, and between them they put game-stats.js (91 KB), arcade-scores.js,
// firebase-boot.js, install-state.js and stats-net.js itself on the hub's critical path - on every
// launch - when nothing in them is needed to DRAW the launcher. syncMyStats() runs after the first
// render by design, and the name gate only opens for a device that has no name. `hasName()` moved
// to profile-store.js (already on the path, 4 KB) so this file can ask that question without the
// gate's whole graph coming with it.
//
// The first-run "choose a name" gate lives in name-gate.js (2026-07-31) so the hub and every
// standalone game page run the same one; the profile/code/username plumbing it used to do inline
// here moved with it.
import { getLang, setLang, makeT, myName } from './i18n.js';
import { getTheme, setTheme, resolvedTheme, onThemeChange } from './theme.js';
import { loadFavorites, toggleFavorite, moveFavorite } from './favorites.js';
import { isCompact, setLayout, onLayoutChange } from './layout.js';
import { deskPreviewActive, applyDeskViewport, setDeskPreview } from './desk-preview.js';
import { watchTabBar } from './tabbar-fix.js';
import { backStack } from './back-stack.js';
import { GAME_ART } from './game-art.js';
import { isNewGame, sortMsOf } from './new-badge.js';
import { noteShown as noteNewDockShown, noteAction as noteNewDockAction } from './new-dock-log.js';
import { loadSort, saveSort, sortGames } from './launcher-sort.js';
import { installErrorLog, noteError } from './error-log.js';
import { pendingAnnouncement, loadSeen, hasSeenStore, mergeSeen, markSeen, ANNOUNCEMENTS } from './announce.js';
import { startPointsToast } from './points-toast.js';
// "+X pts" over a result screen whenever a win is counted (2026-11-02, js/points-toast.js). Display only.
try { startPointsToast(); } catch (err) { console.warn('[hub] points toast off', err); }
import { isGameLive, isGameAllowed, gameLiveAt, refreshAdminConfig, onAdminConfig, refreshAdminDevice, isAdminDevice, isSigninAsk } from './admin-config.js';
import { setGameShownCheck } from './online-gate.js';
import STRINGS from './strings.js';
import { isAutomation } from './automation.js';

const t = makeT(STRINGS);
// js/strings.js is cache-first, so a key added with a feature can be missing for one visit.
const tf = (k, fb, p) => { const v = t(k, p); return v === k ? fb : v; };
// The new-games bubble (_paintNewDock): its per-device seen-list. Released games only, on every device: an unreleased
// game never gets the bubble, not even on an admin device (Matt, 2026-11-13: "it shouldnt be live. the game isn't live yet").
// v2 (2026-11-13, Matt: "i didn't get the popup notification for a new game"): v1 stamped a game seen on ANY launch,
// so Tower Stack's admin test plays marked it seen before its release. v2 keeps only v1 stamps made after Tower Stack's
// release was merged (NEW_DOCK_V1_TRUST), and a launch now stamps only a released game inside its New window.
// v1 is left in place, unread after the first copy (rule 5).
// v3 (same day, Matt: "fix this now"): starts EMPTY, carrying nothing from v1/v2, so every phone shows the bubble once
// whatever it opened before. v1 and v2 are left in place, unread (rule 5).
const NEW_DOCK_KEY = 'gamehub.newDock.v3';

// The compact layout's tab bar icons (js/layout.js). Outline, 24-unit grid, drawn by currentColor.
const TAB_ICON = {
  games: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  // Multiplayer (was Challenges' crossed swords until 2026-10-18): two people.
  challenges: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="16.5" cy="9" r="2.6"/><path d="M15.5 13.6A5 5 0 0 1 21 18.5"/>',
  messages: '<path d="M4 5h16v11H9l-5 4z"/>',
  leaderboard: '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M12 14v4M8 20h8"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  sort: '<path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
};
// The compact layout's bottom-bar tips (2026-10-17): one "your turn"-style bubble per tab, in order.
// English fallbacks for a visit where the cache-first js/strings.js is a build behind.
const TOUR_ID = 'compact-tour-2026-10-17';
const TOUR_FB = {
  games: ['GAMES', 'All your games'],
  challenges: ['MULTIPLAYER', 'Your turns and online games'],
  messages: ['MESSAGES', 'Chat with other players'],
  leaderboard: ['LEADERBOARDS', "See who's winning"],
  profile: ['PROFILE', 'Settings, stats and layout'],
};
// The live-room multiplayer games (hub ids), listed on the Multiplayer screen beside the challenge
// games. MUST match js/mp-records.js LIVE_GAMES' keys (tools/test-challenges.mjs checks); kept here
// so the launcher does not import players-agg just to draw a button.
// THE IN-GAME BUG BUTTON (Matt, 2026-11-02: "a way for users to report bugs in game or on the game
// setup screen", then "it should be in the same spot everywhere"). A round 🐞 in the top-right corner,
// level with "‹ Hub", for as long as one of these games is mounted (setup screen and play). It opens
// the same Report a bug form as the launcher, with this game preselected. Opt-in per game: add a hub
// id here once that game's top-right corner is checked clear on its setup AND play screens; anything of
// the game's own in that corner is moved by a `html.gh-gamebug` rule in css/hub.css (not the game's files).
const BUG_BTN_GAMES = new Set(['gridlock', 'tower', 'word-weaver', 'word-ladder', 'shove-off']);

const LIVE_MP_GAMES = new Set(['air-hockey', 'battle-arena', 'battleship', 'boggle', 'chinchon', 'dots-boxes', 'escoba',
  'filler', 'holdem', 'mancala', 'tic-tac-toe', 'yahtzee']);
const tabSvg = (k) => `<svg class="hub-tab-ico" viewBox="0 0 24 24" aria-hidden="true">${TAB_ICON[k]}</svg>`;
// THE DESKTOP LAUNCHER (2026-11-23, Matt: "build it" on docs/mockups/desktop/a.html; ADMIN DEVICES ONLY until he says
// "release it"). On a computer (wide window, a mouse) the launcher widens to 6 across, the tab bar floats with labels, and
// the games split into "Desktop friendly" and "Best on phone". `html.gh-desk` is the only switch (css/hub.css); games
// mount as before (every rule is :not(.gh-ingame)). PHONE_GAMES = hub ids played by flicking, aiming or tilting.
const DESK_MQ = '(min-width: 900px) and (hover: hover) and (pointer: fine)';
const PHONE_GAMES = new Set(['air-hockey', 'ball-run', 'brick-blitz', 'hoops4', 'cuppong', 'darts', 'flick-soccer', 'golf',
  'hill-climb', 'eight-ball', 'skeeball', 'snake', 'tower', 'archery', 'baseball', 'shove-off', 'space-pinball']);
function deskOn() {
  // Admin > gear > Desktop view (js/desk-preview.js): a phone lays the launcher out as a computer would.
  try { return isCompact() && (matchMedia(DESK_MQ).matches || (isAdminDevice() && deskPreviewActive())); } catch { return false; }
}

// Record uncaught errors from load, not from the Hub constructor: the most interesting throws
// happen while a game module is loading or mounting. Idempotent; see js/error-log.js.
installErrorLog();

/* WHAT THE APP WAS DOING, so the next mystery is a line in a bug report instead of a screen
 * recording (2026-09-01). Matt has had to film three of these in a day; two of them turned on
 * WHEN something happened relative to something else, which a screenshot cannot show.
 *
 * Rides js/error-log.js's existing ring buffer and its existing key - noteError is exported for
 * exactly this ("so a game can note something it caught itself"), Report a bug already sends the
 * buffer, and there is no new storage and no new UI. Measured cost with the ring at its full
 * 20-entry cap: 0.067 ms per breadcrumb, ~3 per app open, so about 0.2 ms - a fifth of one
 * percent of a frame. Nothing here is on the render path. */
const noteLifecycle = (msg) => { try { noteError('lifecycle', { msg }); } catch { /* never a second bug */ } };
/** Resolve a hub card blurb: {en,es} objects (in-scope games) or a plain string
 *  (Monopoly Deal, Parchís — deliberately untranslated, see HANDOFF-I18N-EXTRACTION.md). */
const blurbText = (b) => (b && typeof b === 'object') ? (b[getLang()] || b.en) : b;
/** Resolve a game title the same way (Matt, 2026-07-23: titles DO translate — Spain Spanish —
 *  reversing the i18n handoff's original titles-stay decision). Proper/brand names stay plain
 *  strings. The same six Spanish names live in js/strings.js's game_title_* keys (leaderboard +
 *  stats tabs) and in each game's own strings.js title — keep all three in step. */
const titleText = (g) => (g.title && typeof g.title === 'object') ? (g.title[getLang()] || g.title.en) : g.title;

// `released: 'YYYY-MM-DD'` is the day the game went live, and the ONLY input to the launcher's
// New pill (js/new-badge.js: the tile wears it for NEW_DAYS days, then stops on its own — no
// follow-up commit, no stored state, nothing to clean up later). **Set it on every new entry**;
// an entry without one never shows the pill, which is the safe default.
//
// Only Dominoes and Hill Climb carry one today, deliberately: every other game was already live
// and being played when the badge shipped (2026-08-02), so backfilling them would announce games
// the family has had for weeks and drown out the two that are actually new. Git's first-commit date
// per folder is NOT a release date — most of this repo's early history lands on one import day
// (2026-07-25) and several games' folders predate their launch. If a pre-existing game ever
// wants the pill (a big relaunch, say), give it a real date by hand.
//
// `added: 'YYYY-MM-DD'` (2026-10-12, Matt: "Why does sorting by new not work for admin games?") is
// the day an ADMIN-ONLY game first went on the launcher, and is read by ONE thing: the launcher's
// Newest sort, as a fallback when a game has no release date. It never drives the New pill, so an
// admin game still announces itself on its real release day. Only admin-only games carry it (they
// are only on Matt's launcher), and its dates were taken from each game's own CLAUDE.md, not git
// (this repo's history is shallow). Keep it when a game is released: `released` wins anyway.
export const GAMES = [
  {
    id: 'connect-four',
    title: { en: 'Connect Four', es: 'Conecta 4' },
    blurb: { en: 'Drop discs, connect four. Four AI levels incl. a perfect endgame solver.',
      es: 'Encesta fichas y conecta cuatro. Cuatro niveles de IA, incluido un solucionador perfecto de finales.' },
    // Relative to this module (js/hub.js): up to root, then into the game folder.
    module: '../connect-four/js/ui.js',
    accent: '#1769d4',
    // Landscape (16:9) lets the REAL 7x6 board fit edge to edge for the first time;
    // the square frame could only ever show a 4x4 crop of it. Red's winning diagonal
    // runs c0r5 -> c3r2, and every filled cell is gravity-valid (nothing floats).
    art: GAME_ART["connect-four"],
  },
  {
    id: 'chinchon',
    title: 'Chinchón',
    blurb: { en: 'Spanish rummy vs. smart AI. Melds, cuts & chinchón. 2–4 players.',
      es: 'Rummy español contra una IA inteligente. Ligadas, cortes y chinchón. 2-4 jugadores.' },
    module: '../chinchon/js/ui.js',
    // Turn-by-turn challenges (2026-10-18): a new one, your turn, or a result you missed, on the
    // launcher. Live rooms are unchanged.
    alerts: () => import('../chinchon/js/alert.js'),
    accent: '#d4a017',
    // A held FAN of five cards is naturally wide, so it suits 16:9 far better than the
    // two-card stack the square frame forced. Centers arc up toward the middle card.
    art: GAME_ART["chinchon"],
  },
  {
    id: 'business-deal',
    title: 'Monopoly Deal',
    blurb: 'Cards, cash & schemes. Collect property sets to win vs. smart AI. 2–5 players.',
    // Monopoly Deal lives in this repo now (business-deal/) and launches out like
    // Parchís, rather than mounting as an in-hub module. It keeps its own global-JS
    // stack and service worker (nested under business-deal/); it is not an ES module.
    href: 'business-deal/',
    accent: '#6a4cff',
    // Five property cards fanned wide (one per set colour) with the cash coin in front:
    // the same "hand of cards" idea as before, but spread to fill 16:9 instead of stacked.
    art: GAME_ART["business-deal"],
  },
  {
    id: 'parchis',
    title: 'Parchís',
    blurb: 'Spanish Parchís vs. smart AI. One die, seguros, barreras & bonos. 2–4 players.',
    // Self-contained single-file game living in this repo; launches out like Monopoly Deal.
    href: 'parchis/',
    accent: '#c0632b',
    // SQUARE BOARD, deliberately not stretched or cropped: the cross is shown at full
    // height, and the flanks carry real game content (all four players' pieces on the
    // left, the die on the right) per option 1 of the handoff's square-board guidance.
    art: GAME_ART["parchis"],
  },
  {
    id: 'dominoes',
    released: '2026-08-01',
    title: { en: 'Dominoes', es: 'Dominó' },
    blurb: { en: 'All Fives vs. a bot. Score whenever the open ends add up to a five, race to 300.',
      es: 'All Fives contra un bot. Anota cuando los extremos abiertos sumen un múltiplo de cinco, carrera a 300.' },
    module: '../dominoes/js/ui.js',
    accent: '#0E5C77',
    art: GAME_ART["dominoes"],
  },
  {
    id: 'escoba',
    title: 'Escoba',
    blurb: { en: 'Spanish fishing card game. Capture cards that add up to 15. 2-3 players.',
      es: 'Juego de cartas español de pesca. Captura cartas que sumen 15. 2-3 jugadores.' },
    module: '../escoba/js/ui.js',
    // Turn-by-turn challenges (2026-10-18), beside its live rooms: a new one, your turn, or a
    // result you missed, on the launcher (escoba/CLAUDE.md, "Turn-by-turn challenges").
    alerts: () => import('../escoba/js/alert.js'),
    // Escoba's own screens (setup + game mat) already show its title and back
    // affordance; the hub's own header row is pure wasted vertical space for
    // this one. Opt-in only, so every other game's chrome is untouched.
    immersive: true,
    accent: '#1c7a4f',
    // Landscape lets the three elements sit side by side instead of stacked: the fanned
    // capture, the 15 coin, and the broom (escoba). The broom moved to the RIGHT so it
    // no longer sits under the bottom-left title label.
    art: GAME_ART["escoba"],
  },
  {
    id: 'filler',
    title: 'Filler',
    blurb: { en: 'Flood-fill duel vs. smart AI. Pick colors, grow your corner, capture the majority.',
      es: 'Duelo de relleno por inundación contra una IA inteligente. Elige colores, expande tu esquina y captura la mayoría.' },
    module: '../filler/js/ui.js',
    accent: '#c2557f',
    // 8x5 instead of 5x5: the flood-fill board is arbitrary-sized, so widening it is the
    // honest landscape reading rather than a stretch. Player corner markers moved to
    // top-left / bottom-right so neither sits under the title label.
    art: GAME_ART["filler"],
  },
  {
    id: 'mancala',
    title: 'Mancala',
    blurb: { en: 'Sow stones, chain extra turns, capture the most. Vs. AI or a friend.',
      es: 'Siembra piedras, encadena turnos extra y captura las más posibles. Contra la IA o un amigo.' },
    module: '../mancala/js/ui.js',
    // The board wants every vertical pixel it can get on a phone, and the game
    // shows its own title/avatars, so the hub's header row is wasted space here.
    immersive: true,
    accent: '#e08a3c',
    // The single biggest win from landscape: a real Mancala board IS a long tray, so
    // 16:9 finally shows the true layout (two rows of six pits, a store at each end)
    // instead of the 2x2 abstraction the square frame forced.
    art: GAME_ART["mancala"],
  },
  {
    // RELEASED 2026-09-22 (Matt: "I made it live in the admin settings but it didn't work. Please
    // make live."). `devOnly` is gone rather than left with a live override on top of it: an
    // override and a code default that disagree is one decision stored in two places, and only the
    // registry is visible to somebody reading this file.
    //
    // NOTE FOR A FUTURE RELEASE: an override BEATS this default in BOTH directions, so a stale
    // `games.minesweeper.live = false` in adminConfig/v1 would still hide it even now. Setting it
    // back to Live on the admin page writes `true` and they agree again.
    //
    // IMMERSIVE since 2026-10-15 (Matt: the plain hub title was "pretty lackluster"): the game draws
    // its own title row beside the floating Hub button. Cell sizes are measured, so the board just
    // gets the header's height back (minesweeper/CLAUDE.md, "Hub integration").
    id: 'minesweeper',
    immersive: true,
    title: { en: 'Minesweeper', es: 'Buscaminas' },
    blurb: { en: 'Open every square that is not a mine. Four sizes, best times, flags.',
      es: 'Abre cada casilla que no sea una mina. Cuatro tamanos, mejores tiempos, marcas.' },
    module: '../minesweeper/js/ui.js',
    accent: '#1f5fa8',
    art: GAME_ART['minesweeper'],
    released: '2026-09-22',
  },
  {
    id: 'sudoku',
    title: { en: 'Sudoku', es: 'Sudoku' },
    blurb: { en: 'Classic 9x9. Four difficulties, notes, hints, and a timer.',
      es: 'El clasico 9x9. Cuatro dificultades, notas, pistas y cronometro.' },
    module: '../sudoku/js/ui.js',
    accent: '#7a3b8f',
    released: '2026-09-12',
    art: GAME_ART['sudoku'],
  },
  {
    id: 'nuts-bolts',
    title: { en: 'Nuts & Bolts', es: 'Tuercas y Tornillos' },
    blurb: { en: 'Colour-sort puzzle. Stack matching nuts onto bolts.',
      es: 'Puzle de clasificar por colores. Apila tuercas iguales en los tornillos.' },
    module: '../nuts-bolts/js/ui.js',
    accent: '#607d8b',
    // Five bolts in a WIDE row rather than three stacked tall: the puzzle's real shape is
    // a workbench of bolts side by side, which is what 16:9 wants. Uneven stack heights
    // read as a puzzle mid-solve. The bench bar sits above the title label, not under it.
    art: GAME_ART["nuts-bolts"],
  },
  {
    id: 'tic-tac-toe',
    title: { en: 'Tic Tac Toe', es: 'Tres en Raya' },
    blurb: { en: 'Classic 3x3, or Ultimate: nine boards in one, where your move picks your opponent\'s board.',
      es: 'Clásico 3x3, o Definitivo: nueve tableros en uno, donde tu jugada elige el tablero de tu rival.' },
    module: '../tic-tac-toe/js/ui.js',
    accent: '#0e7c86',
    // SQUARE BOARD, deliberately not stretched: the 3x3 is shown at full height, and the
    // width is earned by the winning strike line running out past the board on both sides
    // (option 1 of the handoff's square-board guidance) rather than by distorting the grid.
    // The strike is white, so the win reads by LINE not by hue (colorblind-safe).
    art: GAME_ART["tic-tac-toe"],
  },
  {
    id: 'ball-run',
    title: { en: 'Ball Run', es: 'Carrera de Bolas' },
    blurb: { en: 'Steer a rolling ball down an endless neon runway. Dodge obstacles, chase speedpoints.',
      es: 'Guía una bola rodante por una pista de neón sin fin. Esquiva obstáculos y persigue puntos de velocidad.' },
    module: '../ball-run/js/ui.js',
    // Real-time full-bleed 3D canvas: the hub's own header row and the
    // hub-main side padding would both eat into the play area and show as
    // dead space / gutters around the game. Ball Run's own screens show
    // their own title and back affordance, same reasoning as escoba/mancala.
    immersive: true,
    accent: '#c22e8f',
    // A runway receding to a horizon is the one composition that WANTS 16:9, so this
    // gains the most from the wider frame: the track now runs off both bottom corners
    // and the perspective rungs compress toward the vanishing point.
    art: GAME_ART["ball-run"],
  },
  {
    id: 'dots-boxes',
    title: { en: 'Dots and Boxes', es: 'Puntos y Cajas' },
    blurb: { en: 'Draw lines, close boxes, chain your captures. Simple rules, deep endgame.',
      es: 'Dibuja líneas, cierra cajas y encadena tus capturas. Reglas simples, final de partida profundo.' },
    module: '../dots-boxes/js/ui.js',
    // Neutral dark backdrop on purpose, NOT a third saturated hue: with
    // --db-human/--db-ai already bright red/blue, a colorful accent behind
    // them (the old #7048a8 purple) fights the two-color art for attention.
    // #16243a is dots-boxes.css's own --db-ink, so this isn't an invented
    // color either, just the game's existing neutral pulled onto the tile.
    accent: '#16243a',
    // A 6x4 dot lattice (5x3 boxes) - wider than tall, which is what landscape wants and
    // what the real board looks like at Medium/Large. Red owns a chained PAIR of boxes,
    // the game's signature move; blue owns one. Lattice sits above the title label.
    art: GAME_ART["dots-boxes"],
  },
  {
    id: 'boggle',
    title: 'Boggle',
    blurb: {
      en: 'Shake the grid, race the clock. Link touching letters into as many words as you can.',
      es: 'Agita la cuadrícula, corre contra el reloj. Une letras contiguas en tantas palabras como puedas.',
    },
    module: '../boggle/js/ui.js',
    accent: '#1f3864',
    // A 4x4 letter grid is inherently square, so rather than stretch it (which
    // would misrepresent the board), the grid sits at FULL tile height on the
    // left and the traced word spills out of it to the right as loose,
    // slightly-rotated tiles -- the horizontal space carries the word leaving
    // the board, which is the one thing this game is actually about. Grid is
    // 16px tiles on a 3px gap (73x73, vertically centred); the gold path is
    // the same --bg-gold the game itself uses, and it takes a DIAGONAL step
    // (B->O) before running right, since diagonal adjacency is Boggle's
    // non-obvious rule. Reads B-O-G-G-L-E across the frame.
    art: GAME_ART["boggle"],
  },
  {
    id: 'snake',
    title: { en: 'Snake', es: 'Serpiente' },
    blurb: { en: 'The old phone classic. Eat, grow, and don’t hit the walls.',
      es: 'El clásico del teléfono de antes. Come, crece y no choques con las paredes.' },
    module: '../snake/js/ui.js',
    accent: '#3f7d2c',
    // The LCD look the game itself renders: pale green screen, a dark pixel snake winding across
    // the full landscape frame toward a hollow-circle food (shape, not hue, tells them apart —
    // same colorblind rule as the live board). Composed for 160x90, nothing cropped.
    art: GAME_ART["snake"],
  },
  {
    id: 'cuppong',
    added: '2026-09-28',            // sort-only (the launcher's Newest order); never the New pill
    title: 'Cup Pong',
    blurb: {
      en: 'Flick the ball down the table and sink it in the cups.',
      es: 'Lanza la pelota por la mesa y métela en los vasos.',
    },
    module: '../cup-pong/js/ui.js',
    // Challenges (2026-09-28): a new one, your turn, or a result you missed, on the launcher.
    alerts: () => import('../cup-pong/js/alert.js'),
    // Owns the whole viewport (a full-bleed three.js table under a thin HUD), like Hoops.
    immersive: true,
    accent: '#d4252b',
    art: GAME_ART['cuppong'],
    released: '2026-09-28',         // switched live on the admin page that day; released in code 2026-10-26
  },
  {
    // Darts (2026-10-01): a clone of GamePigeon's Darts. 301 down to exactly zero, three darts a
    // turn, flick the dart up to throw; vs the computer (Easy/Medium/Hard) or pass and play
    // (darts/CLAUDE.md). Owns the whole viewport: a wooden wall and a full-width board.
    id: 'darts',
    added: '2026-10-01',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Darts', es: 'Dardos' },
    blurb: { en: 'Flick the dart at the board. Count down from 301 and land exactly on zero.',
      es: 'Lanza el dardo a la diana. Cuenta atrás desde 301 y llega justo a cero.' },
    module: '../darts/js/ui.js',
    // Online challenges (2026-10-01): a new one, your turn, or a result you missed, on the launcher.
    alerts: () => import('../darts/js/alert.js'),
    immersive: true,
    accent: '#b8282d',
    art: GAME_ART['darts'],
    released: '2026-10-03',         // switched live on the admin page that day; released in code 2026-10-26
  },
  {
    // Flick Soccer (2026-10-11): table soccer with flicked discs (the Soccer Stars kind). Pull back
    // on one of your five discs and let go to hit the ball; first to the goal target wins. Vs the
    // computer (Easy/Medium/Hard) or two players on one phone (flick-soccer/CLAUDE.md). Hub id is
    // the folder; stats id is `flicksoccer`. Owns the whole viewport: a portrait pitch.
    id: 'flick-soccer',
    added: '2026-10-11',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Flick Soccer', es: 'Fútbol de Chapas' },
    blurb: { en: 'Flick your players into the ball and score. First to the goal target wins.',
      es: 'Lanza tus chapas contra el balón y marca. Gana quien llegue antes a los goles.' },
    module: '../flick-soccer/js/ui.js',
    // Online challenges (2026-10-11): a new one, your turn, or a result you missed, on the launcher.
    alerts: () => import('../flick-soccer/js/alert.js'),
    immersive: true,
    accent: '#1f7a3a',
    art: GAME_ART['flick-soccer'],
    // Released 2026-10-20 (Matt switched it live on the admin page; this is the release commit).
    released: '2026-10-20',
  },  {
    // Archery (2026-10-14): a clone of the archery game in Snapchat's Games (Matt's recording,
    // docs/ARCHERY-BRIEF.md). 3 rounds of 3 arrows; touch and hold to draw, drag to aim through
    // the sight, let go; the wind gets stronger each round. Vs the computer, two players on one
    // phone, or turn-by-turn challenges (archery/CLAUDE.md). Owns the whole viewport: a stadium.
    id: 'archery',
    added: '2026-10-14',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Archery', es: 'Tiro con arco' },
    blurb: { en: 'Hold to draw, aim through the sight and let fly. Mind the wind. Most points in three rounds wins.',
      es: 'Mantén para tensar, apunta con el visor y suelta. Ojo con el viento. Gana quien más puntos haga en tres rondas.' },
    module: '../archery/js/ui.js',
    // Online challenges: a new one, your turn, or a result you missed, on the launcher.
    alerts: () => import('../archery/js/alert.js'),
    immersive: true,
    accent: '#1f6fe5',
    art: GAME_ART['archery'],
    // ADMIN ONLY at first, like every new game here. No `released` date on purpose: it is the only
    // input to the launcher's New pill and must be the day Matt releases it from the admin page.
    devOnly: true,
  },
  {
    // Pool (2026-10-22): 8-ball, played like Flick Soccer (Matt: "Flick soccer is a great game.
    // Please make a Pool game that functions similarly"): pull back away from the cue ball and let
    // go. Vs the computer (Easy/Medium/Hard) or two players on one phone (eight-ball/CLAUDE.md).
    // NOT the archived Pool (archive/pool/): new folder, hub id `eight-ball`, stats id `eightball`,
    // so that game's ids and stored history are never reused (THE LAW rule 5).
    id: 'eight-ball',
    added: '2026-10-22',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Pool', es: 'Billar' },
    blurb: { en: 'Pull back on the cue ball and let go. Pot your group, then the 8.',
      es: 'Tira de la blanca hacia atrás y suelta. Mete tu grupo y luego la 8.' },
    module: '../eight-ball/js/ui.js',
    // Online challenges (Stage 2, 2026-10-22; two or three players): a new one, your turn, or a
    // result you missed, on the launcher.
    alerts: () => import('../eight-ball/js/alert.js'),
    immersive: true,
    accent: '#0F8A3C',
    art: GAME_ART['eight-ball'],
    released: '2026-10-23',         // switched live on the admin page that day; released in code 2026-10-26
  },

  {
    id: 'hoops4',
    added: '2026-09-21',            // sort-only (the launcher's Newest order); never the New pill
    title: 'Connect 4 Hoops',
    blurb: {
      en: 'Shoot a basketball at seven hoops. Sink one and your disc drops down that column. Four in a row wins.',
      es: 'Encesta en una de las siete canastas y tu ficha cae por esa columna. Cuatro en raya gana.',
    },
    module: '../hoops4/js/ui.js',
    // SOMEBODY MAY BE WAITING ON YOU, and the launcher is where that has to be said. A game may
    // declare an `alerts` module exporting check() / armCeremony(); the hub imports it lazily
    // AFTER the launcher has painted and draws a speech bubble on that game's tile. This is the
    // only per-game hook of its kind - see _checkGameAlerts below for why it is a registry entry
    // rather than js/hub.js knowing what a Connect 4 Hoops challenge is.
    alerts: () => import('../hoops4/js/alert.js'),
    // Owns the whole viewport (a fixed edge-to-edge canvas under a thin HUD), so the hub's header
    // collapses to the floating back button - the same call as Skeeball.
    immersive: true,
    accent: '#1f5fa8',
    art: GAME_ART['hoops4'],
    released: '2026-09-22',         // switched live on the admin page that day; released in code 2026-10-26
  },
  {
    // ADMIN ONLY AGAIN (Matt's ask, 2026-08-23), exactly like Baseball. It was released
    // 2026-08-22 and pulled back the next day: work done for POPONGO and HOT SHOT had been
    // landing in the shared engine and changing how THE CLASSIC plays (see skeeball/CLAUDE.md,
    // "work on one machine, change one machine"). `devOnly` keeps the card off the launcher for
    // everyone but Matt and the tester while that settles.
    //
    // Re-releasing is the same four edits, in reverse: drop `devOnly`, add a FRESH `released`
    // date (the only input to the New pill - the old 2026-08-22 date is deliberately gone so the
    // pill announces the real day), put the GAME_META row back in js/leaderboard-ui.js, and take
    // `skeeball` back out of players-agg.test.mjs's OFF_THE_BOARD. Miss the row and every
    // Skeeball win counts as ZERO while My Stats still shows it - that is how Yahtzee shipped.
    // Rebuilt from scratch 2026-08-13 (see skeeball/CLAUDE.md); the stats id and its history
    // predate the rebuild and are untouched.
    id: 'skeeball',
    title: 'Skeeball',
    blurb: { en: 'Roll it up the lane and lob it into the rings. Nine balls, five rings, two corner pockets worth 100.',
      es: 'Lanza la bola por la pista y encéstala en los anillos. Nueve bolas, cinco anillos y dos huecos de 100 en las esquinas.' },
    module: '../skeeball/js/ui.js',
    // CHALLENGES (2026-09-24): "beat my score". The same launcher hook as Connect 4 Hoops: a bubble on
    // the tile when somebody challenged you or answered one you sent. See skeeball/js/alert.js.
    alerts: () => import('../skeeball/js/alert.js'),
    // Owns the whole viewport (fixed edge-to-edge canvas under a marquee HUD), so the hub's
    // header collapses to the floating back button - same call as Hill Climb.
    immersive: true,
    accent: '#54301a',
    art: GAME_ART["skeeball"],
    // Re-released 2026-08-24 (Matt): Classic playable, the other two machines goal-unlocked. A
    // FRESH released date so the launcher's New pill announces the real day; the 2026-08-22 date
    // it briefly carried is gone on purpose.
    released: '2026-08-24',
  },
  {
    id: 'uno',
    title: 'Uno',
    blurb: { en: 'Match color or number, empty your hand first. 2-4 players vs AI.',
      es: 'Combina color o número, sé el primero en quedarte sin cartas. 2-4 jugadores contra la IA.' },
    module: '../uno/js/ui.js',
    // Its own full-bleed table since the 2026-10-23 overhaul (felt, pills, a ☰ menu), the
    // same call as Escoba.
    immersive: true,
    accent: '#E0532F',
    art: GAME_ART["uno"],
  },
  {
    id: 'hill-climb',
    released: '2026-08-02',
    title: 'Hill Climb',
    blurb: { en: 'Gas and brake, no steering. Balance over the hills, grab fuel, and see how far you get.',
      es: 'Gas y freno, sin volante. Mantén el equilibrio en las colinas, coge combustible y llega lo más lejos posible.' },
    module: '../hill-climb/js/ui.js',
    // Its own full-bleed chrome (a fixed, edge-to-edge canvas plus a pedal HUD), so the hub's
    // header collapses to the floating back button — same as Ball Run.
    immersive: true,
    accent: '#d8382b',
    art: GAME_ART["hill-climb"],
  },
  {
    id: 'battleship',
    released: '2026-08-04',
    title: { en: 'Battleship', es: 'Hundir la Flota' },
    blurb: { en: 'Place your fleet, then hunt the enemy\'s. Three AI tiers, or play a friend.',
      es: 'Coloca tu flota y luego caza la del rival. Tres niveles de IA, o juega con un amigo.' },
    module: '../battleship/js/ui.js',
    // Turn-by-turn challenges (2026-10-27): a new one, your turn, a result you missed, on the
    // launcher. Its live rooms (Host / Join) are unchanged.
    alerts: () => import('../battleship/js/alert.js'),
    // Its own full-bleed chrome (two boards plus the fleet roster and back affordance), same call
    // as Escoba, Mancala, Ball Run, Yahtzee and Hill Climb.
    immersive: true,
    accent: '#34506E',
    art: GAME_ART["battleship"],
  },
  {
    id: 'yahtzee',
    title: 'Yahtzee',
    blurb: { en: 'Roll, hold, and fill the card. 13 categories, upper bonus, and the joker rule.',
      es: 'Tira, retén y llena la tarjeta. 13 categorías, bono superior, y la regla del comodín.' },
    module: '../yahtzee/js/ui.js',
    immersive: true,
    accent: '#D53922',
    art: GAME_ART["yahtzee"],
  },
  {
    // A clone of "Neon Breakout" (HYPERBRICK): synthwave breakout with five hand-built stages,
    // an Endless mode and four power-ups. Owns the whole viewport (a fixed canvas under its own
    // HUD row, which shares the floating back button's row), so immersive like Hill Climb.
    id: 'brick-blitz',
    released: '2026-09-23',
    title: 'Brick Breaker',
    blurb: { en: 'Neon breakout. Smash the bricks, chain combos, grab multi-ball and lasers.',
      es: 'Rompeladrillos de neón. Rompe ladrillos, encadena combos y coge multibola y láseres.' },
    module: '../brick-blitz/js/ui.js',
    immersive: true,
    accent: '#ff2e97',
    art: GAME_ART['brick-blitz'],
    // RELEASED to everyone 2026-09-23 (Matt), after a few hours admin-only the same day.
  },
  {
    // Air Hockey (2026-09-27, docs/AIR-HOCKEY-BRIEF.md): top-down, first to 7, vs the computer
    // (online comes in a later stage). A fixed full-bleed table under its own score row, so
    // immersive like Brick Breaker. Hub id = the folder (the dev tools assume it); stats id
    // `airhockey`.
    id: 'air-hockey',
    added: '2026-09-27',            // sort-only (the launcher's Newest order); never the New pill
    title: 'Air Hockey',
    blurb: { en: 'Arcade air hockey. Slam the puck past the computer. First to 7 wins.',
      es: 'Hockey de aire de arcade. Mete el disco en la portería de la CPU. Gana quien llegue a 7.' },
    module: '../air-hockey/js/ui.js',
    immersive: true,
    accent: '#1f5fa8',
    art: GAME_ART['air-hockey'],
    released: '2026-09-28',         // switched live on the admin page that day; released in code 2026-10-26
  },
  {
    // Texas Hold'em (2026-09-27): no-limit tournament poker, vs up to 7 computers or at an online
    // table of up to 8 (host-authoritative: the host's device deals - see holdem/CLAUDE.md). Its
    // own full-bleed table, so immersive like Yahtzee.
    id: 'holdem',
    released: '2026-09-27',
    title: "Texas Hold'em",
    blurb: { en: 'No-limit poker. Beat up to 7 computers, or open a table for up to 8 friends online.',
      es: 'Póker sin límite. Vence a hasta 7 máquinas, o abre una mesa en línea para hasta 8 amigos.' },
    module: '../holdem/js/ui.js',
    immersive: true,
    accent: '#146b43',
    art: GAME_ART['holdem'],
  },
  {
    // BEING REBUILT (golf-reference-spec.md). The 3D game that shipped here is deleted; the 2D
    // top-down game replaces it. `module:` still points at golf/js/ui.js, which is a placeholder
    // screen for the duration, so the hub's mount path never carries a broken import.
    //
    // NOT devOnly. Shown by the adminConfig switch `games.golf.live`, which reads TRUE (live for
    // everyone since 2026-09-10; checked 2026-11-15). A config flip, undone with a tap. Do not add
    // devOnly on top - two switches for one decision is how a game ships hidden by accident.
    // `released` stays unset: the rebuilt game owns that date.
    id: 'golf',
    title: { en: 'Golf', es: 'Golf' },
    blurb: { en: 'Three holes. Aim, then time your swing.',
      es: 'Tres hoyos. Apunta y calcula el momento de tu golpe.' },
    module: '../golf/js/ui.js',
    // Turn-by-turn challenges (2026-11-10, golf/js/mp.js): the launcher's bubble and the Multiplayer screen.
    alerts: () => import('../golf/js/alert.js'),
    // Its own full-bleed chrome (the course view plus the floating HUD), so the hub's header
    // collapses to the floating back button - same call as Skeeball and Hill Climb.
    immersive: true,
    accent: '#2E7D4F',
    art: GAME_ART["golf"],
  },
  {
    // THE COURSE CREATOR (2026-09-24, Matt: *"Can we make it its own 'game'? ... select users who
    // can see it and it remains hidden for everyone else"*). The golf hole editor on a blank course,
    // launched out like Monopoly Deal (it is its own page, hole-editor/). devOnly keeps it off the
    // launcher; the admin page's Games section opens it to chosen players by code. It records no
    // stats, so it needs no GAME_META row. Its "Back to Game Hub" button returns here.
    id: 'course-creator',
    added: '2026-09-24',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Course Creator', es: 'Creador de campos' },
    blurb: { en: 'Design your own golf holes.', es: 'Diseña tus propios hoyos de golf.' },
    href: 'hole-editor/?course=new',
    accent: '#8f7bd6',
    art: GAME_ART['course-creator'],
    devOnly: true,
  },
  {
    // Phase 0 (BB-0-phase-0-handoff.md): stats plumbing and a placeholder screen only, no game.
    // devOnly, unlike Golf's admin-config gate - there is nothing behind this tile yet for the
    // admin config's "live/testing" distinction to be meaningful about. No `released` date: that
    // belongs to whichever phase actually ships the game.
    id: 'baseball',
    added: '2026-09-12',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Baseball', es: 'Béisbol' },
    blurb: { en: 'Coming soon.', es: 'Próximamente.' },
    module: '../baseball/js/ui.js',
    immersive: true,
    accent: '#4a8f3c',
    art: GAME_ART["baseball"],
    devOnly: true,
  },
  {
    // A Contexto clone. Not immersive - a word-guess grid with the standard hub header, the
    // Sudoku/Nuts & Bolts class (docs/BUILDING-A-GAME.md, "The module contract").
    id: 'contexto',
    title: { en: 'Contexto', es: 'Contexto' },
    blurb: { en: 'Guess the secret word. Every guess shows how close it is in meaning.',
      es: 'Adivina la palabra secreta. Cada intento muestra que tan cerca esta en significado.' },
    module: '../contexto/js/ui.js',
    accent: '#1769d4',
    released: '2026-09-28',
    art: GAME_ART['contexto'],
  },
  {
    // Spelling Bee (2026-10-23): a clone of the NYT game. One puzzle a day for everyone, seven
    // letters in a honeycomb, every word uses the centre letter (spelling-bee/CLAUDE.md). Hub id is
    // the folder; stats id is `spellingbee`.
    id: 'spelling-bee',
    added: '2026-10-23',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Spelling Bee', es: 'Spelling Bee' },
    blurb: { en: 'Make words from seven letters. Always use the center one.',
      es: 'Forma palabras con siete letras. Usa siempre la del centro.' },
    module: '../spelling-bee/js/ui.js',
    immersive: true,
    accent: '#f7da21',
    art: GAME_ART['spelling-bee'],
    released: '2026-10-26',         // Matt switched it live for Ana (2026-10-26); the New pill counts from here
  },
  {
    // Battle Arena (2026-10-24): a match-3 monster battle vs the computer. Draft two monsters,
    // swap gems to charge their specials, knock the other team's shared HP to 0 (Boiler Room
    // bombs, berries to evolve). Spec: docs/BATTLE-ARENA-SPEC.md; game: battle-arena/CLAUDE.md.
    // Hub id is the folder; stats id is `battlearena`.
    id: 'battle-arena',
    added: '2026-10-24',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Battle Arena', es: 'Arena de Batalla' },
    blurb: { en: 'Match gems to charge your monsters. Knock out the other team.',
      es: 'Junta gemas para cargar a tus monstruos. Derrota al otro equipo.' },
    module: '../battle-arena/js/ui.js',
    // Online (2026-10-24): turn-by-turn challenges (a new one, your turn, a result you missed, on the
    // launcher) and live rooms (battle-arena/js/live.js).
    alerts: () => import('../battle-arena/js/alert.js'),
    immersive: true,
    accent: '#E0532F',
    art: GAME_ART['battle-arena'],
    released: '2026-11-23',         // Matt: "if you're sure, then release it"; the New pill and the New games bubble count from here
  },
  {
    // Murdoku (2026-09-29): place every suspect on a floor plan, one per row and column, from
    // their clues; the one left alone with the victim did it. Every case is generated on the
    // device and proved to have exactly one answer (murdoku/CLAUDE.md). IMMERSIVE, unlike Sudoku:
    // an 8x8 board plus eight suspects' clues does not fit a small phone under the full hub header,
    // so the game's own HUD shares the floating back button's row (murdoku/CLAUDE.md, "Space").
    id: 'murdoku',
    title: { en: 'Murdoku', es: 'Murdoku' },
    blurb: { en: 'A murder mystery logic puzzle. Place every suspect from their clues and find who was alone with the victim.',
      es: 'Un misterio de lógica. Coloca a cada sospechosa según sus pistas y descubre quién estaba a solas con la víctima.' },
    module: '../murdoku/js/ui.js',
    immersive: true,
    accent: '#8a1c1c',
    art: GAME_ART['murdoku'],
    // Admin only from 2026-09-29; RELEASED to everyone 2026-09-30 (Matt: "make it live for
    // everyone"). The date feeds the launcher's New pill.
    released: '2026-09-30',
  },
  {
    // Arrow Maze (2026-10-11): a clone of "Pointers" (Offline Games) from Matt's two screen
    // recordings - tap an arrow and it slides off the board along its own path, unless another
    // arrow is in the way (way-out/CLAUDE.md). It shipped as "Way Out" and was renamed the same
    // day (Matt: "New name please"); the hub id `way-out` (the folder) and the stats id `wayout`
    // KEEP the first name on purpose - they key stored history and settings (THE LAW rule 5).
    // IMMERSIVE: the Hard and Expert boards want every pixel, and the game's own top bar shares
    // the floating back button's row.
    id: 'way-out',
    added: '2026-10-11',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Arrow Maze', es: 'Laberinto de flechas' },
    blurb: { en: 'Tap the arrows to send them off the board. Pick the right order: some block others.',
      es: 'Toca las flechas para sacarlas del tablero. Elige bien el orden: unas bloquean a otras.' },
    module: '../way-out/js/ui.js',
    immersive: true,
    accent: '#4471a3',
    art: GAME_ART['way-out'],
    released: '2026-10-13',         // switched live on the admin page that day; released in code 2026-10-27
    // King of Games (3VN33) was held back with `hideFrom` on 2026-10-13 and again 10-14 while the
    // bands were reworked; given back 2026-10-14 (Matt: "Let king of games see and play arrows").
  },
  {
    // Gridlock (2026-10-14): the sliding-block "traffic jam" puzzle (Unblock Me, Rush Hour): slide
    // the blocks out of the way so the red one can leave through the exit (gridlock/CLAUDE.md). One
    // numbered ladder like Arrow Maze's, a player-chosen look (wood blocks or cars), stars against
    // the fewest moves. IMMERSIVE: the board wants the width, and the top bar shares the floating
    // back button's row.
    id: 'gridlock',
    added: '2026-10-14',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Gridlock', es: 'Atasco' },
    blurb: { en: 'Slide the blocks out of the way and get the red one out. Fewest moves wins the stars.',
      es: 'Desliza los bloques y saca el rojo. Con los mínimos movimientos ganas las estrellas.' },
    module: '../gridlock/js/ui.js',
    immersive: true,
    accent: '#a5672e',
    art: GAME_ART['gridlock'],
    released: '2026-11-02',         // Matt: "if gridlock passes all your tests, release it"; the New pill counts from here
  },
  {
    // Word Weaver (2026-10-28): a Wordscapes-style crossword. Swipe across a wheel of letters to spell
    // the words in the grid (word-weaver/CLAUDE.md). One numbered ladder played in order, unlimited
    // hints (0 hints 3 stars, 1 hint 2, 2+ 1), extra words count for the star chip. IMMERSIVE: the grid
    // and the wheel want the whole screen. Hub id is the folder; stats id is `wordweaver`.
    id: 'word-weaver',
    added: '2026-10-28',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Word Weaver', es: 'Tejepalabras' },
    blurb: { en: 'Swipe across the letters to fill the crossword.',
      es: 'Desliza por las letras para llenar el crucigrama.' },
    module: '../word-weaver/js/ui.js',
    immersive: true,
    accent: '#c9795c',
    art: GAME_ART['word-weaver'],
    released: '2026-11-02',         // Matt: "release"; the New pill counts from here
  },
  {
    // Tower (2026-11-01): stack sliding blocks as high as you can; the overhang is cut off, so the
    // next block is only as wide as what landed (tower/CLAUDE.md). Four difficulties, four looks.
    // IMMERSIVE: the tower wants the whole screen. Hub id = stats id = folder = `tower`.
    id: 'tower',
    added: '2026-11-01',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Tower Stack', es: 'Torre' },   // 'Tower Stack': Matt, 2026-11-12
    blurb: { en: 'Stack the blocks as high as you can.',
      es: 'Apila los bloques lo más alto que puedas.' },
    module: '../tower/js/ui.js',
    immersive: true,
    accent: '#4a5aa8',
    art: GAME_ART['tower'],
    released: '2026-11-13',         // Matt: "release it"; the New pill and the New games bubble count from here
  },
  {
    // Word Ladder (2026-11-13, Matt: "start a new session to build Word Ladder"): change one letter at a time from a
    // start word to a target word (word-ladder/CLAUDE.md). A level ladder and a daily ladder, English and Spanish.
    // Hub id = folder `word-ladder`; stats id `wordladder`.
    id: 'word-ladder',
    added: '2026-11-13',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Word Ladder', es: 'Escalera de palabras' },
    blurb: { en: 'Change one letter at a time to reach the target word.',
      es: 'Cambia una letra cada vez hasta llegar a la palabra meta.' },
    module: '../word-ladder/js/ui.js',
    immersive: true,
    accent: '#24406f',
    art: GAME_ART['word-ladder'],
    released: '2026-11-20',
  },
  {
    // Shove Off (2026-11-18, Matt on GamePigeon's Knockout: "I want our own version of this"): both players aim
    // their four pieces in secret, everything slides at once, the platform shrinks. Online challenges + vs the computer
    // (shove-off/CLAUDE.md). Hub id = folder `shove-off`; stats id `shoveoff`.
    id: 'shove-off',
    added: '2026-11-18',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Knockout', es: 'K.O.' },
    blurb: { en: 'Aim in secret, then everything slides. Last one on the platform wins.',
      es: 'Apunta en secreto y todo se desliza. Gana el último en la plataforma.' },
    module: '../shove-off/js/ui.js',
    // Turn-by-turn challenges: the launcher's bubble and the Multiplayer screen.
    alerts: () => import('../shove-off/js/alert.js'),
    immersive: true,
    accent: '#2a1712',
    art: GAME_ART['shove-off'],
    // ADMIN ONLY until Matt says "release it": no `released` date.
    devOnly: true,
  },
  {
    // Pinball (2026-12-15, Matt: "Create a fully functional, professional looking pinball game ... Admin only"): the
    // NEBULA table, a physics pinball with a dot-matrix display (space-pinball/CLAUDE.md). Hub id = folder
    // `space-pinball`; stats id `spacepinball`. NOT the archived Pinball (`pinball`, `pinball2` keep their ids and data).
    id: 'space-pinball',
    added: '2026-12-15',            // sort-only (the launcher's Newest order); never the New pill
    title: { en: 'Pinball', es: 'Pinball' },
    blurb: { en: 'Flip, orbit, and lock balls for multiball.',
      es: 'Golpea, orbita y atrapa bolas para la multibola.' },
    module: '../space-pinball/js/ui.js',
    immersive: true,
    accent: '#140f45',
    art: GAME_ART['space-pinball'],
    // ADMIN ONLY until Matt says "release it": no `released` date.
    devOnly: true,
  },
];

/** A game held back from this player's code (a `GAMES` entry's `hideFrom`, 2026-10-13). Never for
 *  Matt's devices or a dev profile. Pure, so the launcher and launch() cannot disagree. */
function hiddenFromPlayer(g, code, dev) {
  if (dev || !g || !Array.isArray(g.hideFrom) || !code) return false;
  if (isAdminDevice()) return false;
  return g.hideFrom.includes(String(code).toUpperCase());
}

/** Is this game on THAT player's launcher (a dev profile aside)? The launcher's own rule, handed to
 *  js/online-gate.js so a challenge in an admin-only game is never sent to someone who cannot see it. */
const shownToCode = (id, code) => {
  const g = GAMES.find((x) => x.id === id);
  if (!g) return true;
  return (isGameLive(g.id, !g.devOnly) || isGameAllowed(g.id, code)) && !hiddenFromPlayer(g, code, false);
};
setGameShownCheck(shownToCode);

/** How often a foregrounded app may ask for a new build. Long enough that switching apps back
 *  and forth costs nothing; short enough that a phone kept alive all day still catches the day's
 *  deploys. See `_checkForNewBuild`. */
const UPDATE_ASK_MS = 5 * 60 * 1000;
// FEWER UPDATES FOR PLAYERS (2026-10-22). Matt: Ana and Moonis see "an update every time they go
// back to the hub" (~4 builds a day reached every phone, each one reloading the launcher). The
// service worker still takes a new build at once, exactly as before; what changed is THIS PAGE. On a
// phone that is not an admin device it reloads onto the new build only at a FRESH OPEN: the first
// FRESH_MS of an app launch (a new session) or of a return after AWAY_MS away. Otherwise it keeps
// running the build it loaded until the next launch, a tap on the version pill, or a game that
// fails to load against the newer files (launch()). Admin devices and dev profiles reload as before.
const SESSION_KEY = 'hub.session';   // sessionStorage, not a gamehub.* key
const FRESH_MS = 30 * 1000;
const AWAY_MS = 30 * 60 * 1000;
// A tapped notification, kept across a reload (_queuePushOpen). sessionStorage, not a gamehub.* key.
const PUSH_OPEN_KEY = 'hub.pushOpen';
const PUSH_OPEN_MS = 2 * 60 * 1000;
// The profile page's copy of the compact tab bar (2026-11-01, Matt: "The bottom navigation bar
// shouldn't disappear"). It is a separate page, so a tap there writes the tab here and comes back;
// the launcher opens it (`_takeTabRequest`). It also reads which tabs and counts to draw (TABS_KEY).
// sessionStorage / plain keys, not gamehub.* data.
/** Admin devices: the last Admin > Now count (js/admin-badge.js's cache), for the first paint. */
function cachedAdminN() { try { return isAdminDevice() ? (Number(localStorage.getItem('gamehub.adminNow.v1')) | 0) : 0; } catch { return 0; } }
const OPEN_TAB_KEY = 'hub.openTab';
const OPEN_TAB_MS = 60 * 1000;
// A leaderboard's place, parked while a launch-out game (its own page) is open: sessionStorage, a note that
// is read once and removed, never gamehub.* data. Honoured only on a real back, within the window.
const LB_RETURN_KEY = 'hub.lbReturn';
const LB_RETURN_MS = 6 * 60 * 60 * 1000;
const TABS_KEY = 'hub.tabs';
const PUSH_GRACE_MS = 1200;

class Hub {
  constructor(root) {
    this.root = root;
    this._destroyed = false;
    this.current = null;     // { module, id } of the mounted game
    // PLAY, THEN BACK, RETURNS TO THE LEADERBOARD (2026-11-03, Matt). Set only when a game was opened
    // from a leaderboard's Play button: { back: () => reopens that leaderboard exactly as it was left,
    // bs: the back-stack owner that keeps one history entry for the open game }. See _armReturn.
    this._ret = null;
    this._retGesture = false;   // the hub's entry was already consumed by the phone's back gesture
    this._onBack = () => this.requestLeave();
    this.render();
    // Family-wide stats sync: best-effort, guarded, no-op offline. On load, on tab-hide, on
    // returning to the launcher (a game may have just updated the stats), and on RECONNECT.
    // The reconnect hook matters: a device that played offline used to sit un-mirrored until its
    // next cold start, and because the sync failed silently nobody could tell. syncMyStats mirrors
    // the whole store every time, so this retry simply repairs whatever the offline period missed.
    this._onVis = () => {
      if (document.visibilityState === 'hidden') { this._syncStats(); return; }
      // ...AND ASK FOR A NEW BUILD WHEN THE APP COMES BACK (2026-09-09). Matt: *"how could her
      // phone POSSIBLY have an old build? it JUST went live"* - a fair challenge, and chasing it
      // found this.
      //
      // A browser checks for a new service worker ON NAVIGATION. An INSTALLED PWA that is resumed
      // from the app switcher rather than relaunched never navigates, so it never asks, and the
      // only thing in this app that called `reg.update()` was the manual "Check for update" button
      // in the admin page. A phone that is opened and closed all day without ever being killed can
      // therefore sit on a build from this morning indefinitely - which is exactly the shape of
      // Ana playing the pre-10am tutorial at six in the evening.
      //
      // Nothing else is needed: if a new worker does take over, `controllerchange` already runs
      // `_onNewBuildActive`, which reloads on the launcher and HOLDS while a game is open.
      this._checkForNewBuild();
    };
    document.addEventListener('visibilitychange', this._onVis);
    this._onOnline = () => this._syncStats();
    window.addEventListener('online', this._onOnline);
    // Theme toggle's icon reflects the RESOLVED theme, so it must repaint on a live OS
    // preference change while the stored mode is 'auto' (not only on an explicit tap) -
    // subscribed once here (not per render(), which rebinds the button itself).
    this._themeUnsub = onThemeChange(() => this._paintThemeToggle());
    // Comfortable <-> Compact (js/layout.js): repaint the launcher, never under a mounted game
    // (render() rewrites the game area too); the class on <html> is already stamped either way.
    this._layoutUnsub = onLayoutChange(() => { if (!this.current && this.root) { this.render(); this._paintReplyBadge(); } });
    // The desktop launcher (DESK_MQ): a window resized across the line repaints the launcher, never under a game.
    try {
      const mq = matchMedia(DESK_MQ);
      const onDesk = () => { if (!this.current && this.root && deskOn() !== !!this._desk) { this.render(); this._paintReplyBadge(); } };
      mq.addEventListener('change', onDesk);
      // Admin > gear > Desktop view switched: repaint now (the admin page sits over the launcher).
      const onPreview = () => { if (!this.current && this.root) { this.render(); this._paintReplyBadge(); } };
      window.addEventListener('gamehub:deskpreview', onPreview);
      this._deskUnsub = () => { mq.removeEventListener('change', onDesk); window.removeEventListener('gamehub:deskpreview', onPreview); };
    } catch { /* no matchMedia: the phone layout */ }
    // Compact's tab bar: repaired in place if iOS 26 places it halfway up the screen (js/tabbar-fix.js).
    this._tabBarUnsub = watchTabBar();
    // EVERYTHING BELOW WAITS FOR THE LAUNCHER TO PAINT (2026-09-01).
    //
    // These all fire dynamic imports, and firing them here - synchronously, immediately after
    // render() - put ~180 KB of fetches in a race with the very first frame. None of them draws
    // the launcher.
    //
    // DEFERRED, NEVER DROPPED. _drainBugReports/_drainMessages are THE LAW rule 6's retry paths:
    // a report or message written with no signal lives only on the device that had the trouble
    // until one of these runs. The `online` and showLauncher() retriggers below are untouched, so
    // the same three moments still apply - load, reconnect, back to the launcher - and "load" is
    // now a beat later rather than gone.
    this._afterPaint(() => {
      this._syncStats();
      // A report filed with no signal is kept on the device (js/bug-report.js's outbox) and retried
      // here, on the same three moments stats sync uses: load, reconnect, return to the launcher. A
      // report that only exists on the phone that was having trouble is no report.
      this._drainBugReports();
      this._drainMessages();
      this._paintReplyBadge();
    });
    this._onOnlineBugs = () => { this._drainBugReports(); this._drainMessages(); this._paintReplyBadge(); };
    window.addEventListener('online', this._onOnlineBugs);
    // Reading a message happens in an overlay on TOP of this page, so nothing here would otherwise
    // know the count had changed and the badge sat there, wrong, until the next reload. Matt: "The
    // new message badge doesn't go away after I've already read a message."
    this._onMessagesChanged = () => this._paintReplyBadge();
    window.addEventListener('gamehub:messages', this._onMessagesChanged);
    this._afterPaint(() => this._maybeAnnounce());
    // A tapped notification is taken STRAIGHT AFTER PAINT, not after the alert check (2026-10-14):
    // that check reads every challenge game's index over the network, and a Firebase read on a bad
    // connection never settles, so a cold start from a notification could sit on the launcher for
    // ever. Opening a named match needs nothing from it.
    this._afterPaint(() => { this._openFromUrl(); this._takeTabRequest(); this._takeLbReturn(); });
    // NOT idle time (2026-10-18): requestIdleCallback could hold the "your turn" check up to 2 s
    // behind the rest of startup (Matt: "3-5 seconds"). One frame, then straight away.
    this._rightAfterPaint(() => this._checkGameAlerts());
    // PUSH NOTIFICATIONS (2026-09-23, js/push.js): keep this device's stored address current, and
    // take a tapped notification to its game. Both lazy; neither can break the launcher.
    this._afterPaint(() => { import('./push.js').then((m) => m.refreshPush()).catch(() => {}); });
    // A Brick Breaker run cut off by the app closing (2026-12-22, brick-blitz/js/run-save.js): recorded now. Every other
    // phone loads nothing.
    this._afterPaint(() => {
      let left = false;
      try { left = Object.keys(localStorage).some((k) => k.startsWith('gamehub.brickblitz.run.v1.')); } catch { /* no storage */ }
      if (left) import('../brick-blitz/js/run-save.js').then((m) => m.recoverRuns()).catch((err) => console.error('[hub] an unfinished Brick Breaker run was not recorded yet', err));
    });
    // ALLOW / DENY SIGN IN (2026-11-15, js/signin-ask.js; NOT cleared for players): a phone whose code is in the
    // sign-in ask set watches that code's waiting requests and shows "New sign in" (Deny / Allow), over a game too
    // (which is told it is covered). Every other phone loads nothing past the check.
    this._afterPaint(() => this._startSigninWatch());
    // THE LOCK (2026-11-25): a phone the server did not recognise asks its other phone (js/claim-repair.js). Only on the
    // launcher, a few seconds after paint (the claim is asked for at load), never over a game.
    this._afterPaint(() => setTimeout(() => {
      if (this.current) return;
      import('./claim-repair.js').then((m) => m.maybeShowClaimRepair()).catch((err) => console.warn('[hub] claim repair failed to load', err));
    }, 6000));
    // ...and clear the notifications already showing, on open and every time the app comes back to
    // the front (Matt, 2026-09-24: "Can the notifications auto dismiss if i go to the game hub?").
    // ...and while the hub is on screen, tell the server so it does not notify THIS device at all
    // (Matt: "if i have the hub open i shouldn't get them either") - js/push.js markActive.
    this._clearPushes = () => {
      const on = document.visibilityState === 'visible';
      clearInterval(this._activeBeat);
      this._activeBeat = null;
      import('./push.js').then((m) => {
        m.markActive(on);
        if (!on) return;
        // What reached the phone since the last look, reported before the shown ones are cleared (2026-11-29).
        m.takePushReceipts().then((rep) => {
          if (rep) import('./open-log.js').then((o) => o.notePushReport(rep)).catch(() => {});
        }).catch(() => {}).finally(() => m.clearShownNotifications());
        this._activeBeat = setInterval(() => m.markActive(document.visibilityState === 'visible'), m.ACTIVE_BEAT_MS);
      }).catch(() => {});
    };
    this._afterPaint(this._clearPushes);
    document.addEventListener('visibilitychange', this._clearPushes);
    this._onSwMessage = (e) => {
      if (e && e.data && e.data.type === 'OPEN_GAME') {
        // Written down FIRST, so a reload that lands before the game is open (a new build applying
        // itself on resume) cannot swallow the tap: the next page load takes it (_openFromUrl).
        this._queuePushOpen(e.data.game, e.data);
        this._openPushedGame(e.data.game, e.data);
      }
    };
    try { navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', this._onSwMessage); } catch {}
    // Subscribe to the service worker's lifecycle so the version chip can never go stale again,
    // and so a new build applies itself while they are on the launcher (see _watchForUpdates).
    this._watchForUpdates();
    // The app-wide admin config (which games are live, which Skeeball machines are open). The
    // launcher has ALREADY painted from the cached copy - this refresh only re-renders when the
    // fetched value actually differs, so the common case costs one background read and no repaint.
    // ...AND THE ANNOUNCEMENT GETS ANOTHER GO (2026-09-09). Matt: *"ana said she's played golf. Why
    // does it still say she hasn't seen the popup?"* Because on the load where a game FIRST becomes
    // live for a device, the popup was skipped in silence. `_maybeAnnounce` runs from `_afterPaint`
    // above, and `isGameLive` is a synchronous read of the CACHED config - which on that load still
    // said golf was admin-only. The refresh landed a moment later, the tile appeared, she played
    // it, and nothing ever asked about the announcement again: it is once per PAGE LOAD, and its
    // one chance had already been spent before the answer arrived.
    //
    // So the very players a release notice is FOR - everyone whose device had not already cached
    // "golf is live" - were exactly the ones who could not be shown it. `_announced` is only set
    // when the popup actually shows, so re-asking here costs nothing and cannot double up.
    this._adminUnsub = onAdminConfig(() => {
      if (this.current) return;
      this.render();
      this._maybeAnnounce();
    });
    refreshAdminConfig();
    // Is THIS device on the admins allowlist? One read per load, cached, so the profile page and
    // the Messages screen can both gate synchronously. A console change lands on the next load.
    //
    // THE BADGE IS REPAINTED WHEN THAT ANSWER LANDS. `_paintReplyBadge` gates the bug-report half
    // of the count on the CACHED answer, which is right on every load after the first - but a
    // device that has just been added to the allowlist has no cached yes yet, and without this it
    // would show no inbox badge until the load after next.
    Promise.resolve(refreshAdminDevice())
      .then(() => { if (!this._destroyed) this._paintReplyBadge(); })
      .catch(() => { /* offline: the cached answer already painted whatever it knew */ });
  }

  /** Send anything in this device's bug-report outbox. Lazy import: only worth loading at all on
   *  a device that has something queued. */
  async _drainBugReports() {
    try {
      const m = await import('./bug-report.js');
      if (m.pendingCount() > 0) await m.drainPendingReports();
    } catch (err) { console.warn('[hub] could not retry queued bug reports', err); }
  }

  /** Same for a message written with no signal (js/messages.js's outbox), on the same beats. */
  async _drainMessages() {
    try {
      const m = await import('./messages.js');
      if (m.outboxCount() > 0) await m.drainOutbox();
    } catch (err) { console.warn('[hub] could not retry queued messages', err); }
  }

  /** The one-time launcher announcement, if this device still owes one. Once per page load, never
   *  over the name gate (a nameless device is mid-setup), never over a mounted game. */
  async _maybeAnnounce() {
    if (this._announced || this.current || !hasName()) return;
    // `adminDevice` entries (the new leaderboard's intro, 2026-11-03) are SKIPPED, not held, on every other phone:
    // they must never stand in front of the next announcement a player is owed.
    const owed = () => pendingAnnouncement(Date.now(), loadSeen(), ANNOUNCEMENTS.filter((x) => !x.adminDevice || isAdminDevice()));
    let a = owed();
    if (!a) return;
    // NO POPUP A PERSON ALREADY SAW (2026-11-09, Matt re-added the app and got three old popups:
    // "it should NOT show them the popups a second time"). Once per load, before the first popup:
    // add what this person dismissed on their other devices. A brand-new seen-list (a new or
    // re-added app) shows nothing on its first load, so a re-added app has time to link its code.
    if (!this._seenMerged) {
      this._seenMerged = true;
      this._announced = true;   // hold other callers while we read
      const fresh = !hasSeenStore();
      let ids = null;
      try {
        const m = await import('./stats-net.js');
        ids = await Promise.race([m.readMySeenAnnouncements(), new Promise((r) => setTimeout(() => r(null), 4000))]);
      } catch (err) { console.warn('[hub] could not read seen popups from other devices', err); }
      mergeSeen(ids || []);
      this._announced = false;
      if (fresh || this._destroyed) { this._announced = true; return; }
      if (this.current) return;
      a = owed();
      if (!a) return;
    }
    // `adminOnly` entries are Matt-only previews. Returning BEFORE showAnnouncement matters: it is
    // showAnnouncement that marks an entry seen, so a gated announcement leaves every other device
    // untouched and lands fresh for everyone the day the flag comes off.
    if (a.adminOnly) {
      const prof = loadProfile();
      if (!(prof && isAdmin(prof.name))) return;
    }
    // AN ANNOUNCEMENT ABOUT A GAME WAITS FOR THAT GAME TO BE LIVE. `requiresGame` is a hub id, and
    // the entry is held back until `isGameLive` says everyone can actually see the tile.
    //
    // It exists because the alternative is a trap: golf's announcement had to be written and
    // deployed while golf was still admin-only, and shipping it ungated would have told the whole
    // family about a game none of them could find. Gating it `adminOnly` instead would have worked
    // exactly once and then needed a SECOND deploy to un-gate on the right day - a thing to
    // remember, which is the kind of thing that gets forgotten (the bug-report entry needed
    // precisely that, and `test-bug-report.mjs` prints a NOTE on every run because of it).
    //
    // This way the popup turns itself on the moment Matt flips the game live on the admin page:
    // no deploy, no timing, and the same one-per-device guarantee. Returning BEFORE
    // showAnnouncement is what preserves it - that call is what marks an entry seen.
    if (a.requiresGame && !isGameLive(a.requiresGame, false)) return;
    this._announced = true;
    // Warm the report modules while the popup is being read. Someone shown "Please report bugs!"
    // is about to tap Try it, and that button pulls a whole import chain (bug-report-ui ->
    // bug-report -> device-report -> stats-net/firebase-boot) which on a weak connection is
    // seconds of nothing happening. Fire-and-forget: it either arrives before the tap or the tap
    // waits exactly as long as it used to.
    import('./bug-report-ui.js').catch(() => { /* the button still works, just cold */ });
    try {
      const { showAnnouncement } = await import('./announce-ui.js');
      await showAnnouncement(a, {
        onAction: (action) => {
          if (action === 'bug-report') this.openBugReport();
          // ...and a game announcement opens the game, so "Play" lands on it rather than leaving
          // the player to find the tile they were just told about.
          else if (action === 'play-golf') this.launch('golf');
          // "Try it" on the new-layout announcement switches this device to Compact; the
          // onLayoutChange listener repaints the launcher.
          else if (action === 'try-compact') setLayout('compact');
          // Leaderboard points (2026-11-02): "See it" opens the Leaderboard.
          else if (action === 'open-leaderboard') this.el.leaderboard.click();
        },
      });
    } catch (err) { console.warn('[hub] announcement could not be shown', err); }
  }
  /** Something now covers the mounted game (the Leave? dialog, the in-game bug sheet, the "Turn your phone upright"
   *  screen of a sideways phone): a game may stop its action under it through an optional `onCovered()` export
   *  (2026-11-12: Tower Stack, Snake, Brick Breaker, Ball Run, Hill Climb, Air Hockey vs the computer). Never throws. */
  _watchRotate() {
    if (this._rotateOn || typeof window === 'undefined') return;
    // js/sideways.js fires this from how the PHONE is held. Sideways: the game is covered (onCovered: games with a
    // pause screen pause) and told (onSideways(true): a clock that pauses when the app is hidden pauses); upright
    // again: onSideways(false) lets that clock run on. Rush-style "the clock never stops" games export neither.
    this._rotateOn = (e) => {
      const on = !!(e && e.detail);
      if (on) this._coverGame();
      const m = this.current && this.current.module;
      try { if (m && typeof m.onSideways === 'function') m.onSideways(on); } catch { /* the cover still shows */ }
    };
    window.addEventListener('gamehub:sideways', this._rotateOn);
  }
  _startSigninWatch() {
    if (this._signinStop) return;
    const p = loadProfile();
    const code = p && typeof p.playerId === 'string' ? p.playerId.trim().toUpperCase() : '';
    if (!code || !isSigninAsk(code)) {
      // Not in the ask set (every player today): nothing loads. Matt adding this code later starts it.
      if (!this._signinCfg) this._signinCfg = onAdminConfig(() => { if (isSigninAsk(code)) { this._signinCfg(); this._signinCfg = null; this._startSigninWatch(); } });
      return;
    }
    this._signinStop = () => {};
    import('./signin-ask.js').then((m) => {
      this._signinStop = m.startSigninWatch({ cover: (on) => { if (on) this._coverGame(); else this._uncoverGame(); } });
    }).catch((err) => { this._signinStop = null; console.warn('[hub] sign-in watch failed to load', err); });
  }
  _coverGame() {
    const m = this.current && this.current.module;
    try { if (m && typeof m.onCovered === 'function') m.onCovered(); } catch { /* the cover still shows */ }
  }
  /** "Keep playing" on the Leave? dialog: a game paused by the cover may carry straight on (optional `onUncovered()`). */
  _uncoverGame() {
    const m = this.current && this.current.module;
    try { if (m && typeof m.onUncovered === 'function') m.onUncovered(); } catch { /* stays paused */ }
  }

  /** The player's bug-report form, preloaded with whichever game they were last in. */
  async openBugReport() {
    try {
      const m = await import('./bug-report-ui.js');
      const game = this.games && this.games.find((g) => g.id === this._lastGameId);
      await m.openBugReport({ gameId: this._lastGameId || null, gameTitle: game ? titleText(game) : null });
    } catch (err) { console.error('[hub] bug report form failed to load', err); }
  }

  /** Matt's inbox, plus the unread count on its own button. Rendered for nobody else. */
  async openBugInbox() {
    try {
      const m = await import('./bug-report-ui.js');
      await m.openBugInbox();
      this._paintInboxCount();
    } catch (err) { console.error('[hub] bug inbox failed to load', err); }
  }

  /** The admin control page (js/admin-ui.js). Rendered for nobody else, and imported lazily so no
   *  other device ever downloads it. */
  async openAdmin() {
    try {
      const m = await import('./admin-ui.js');
      await m.openAdmin();
    } catch (err) { console.error('[hub] admin controls failed to load', err); }
  }

  async _paintInboxCount() {
    const el = this.el && this.el.bugInbox;
    if (!el) return;
    try {
      const m = await import('./bug-report-ui.js');
      const n = await m.adminUnreadCount();
      el.textContent = n > 0 ? t('bug_inbox_btn_new', { n }) : t('bug_inbox_btn');
      el.classList.toggle('has-new', n > 0);
    } catch { /* offline: the plain label is already correct */ }
  }

  /** A badge on the profile pill when something is waiting for this player: a reply to one of their
   *  bug reports, or a message from another player. The pill is the only route to either, so it has
   *  to advertise itself - a reply nobody notices is the same as never having replied.
   *
   *  ONE badge for both, summed, because the pill leads to one page that holds both. A second pill
   *  would compete with it for the same glance and the same top-bar width.
   *
   *  Silent on failure: no badge is the honest state when we cannot look. The two counts are read
   *  independently, so one failing (or one being unconfigured) still shows the other. */
  async _paintReplyBadge() {
    // ADMIN > NOW (2026-11-26, Matt: "put a notification badge on my profile thing ... then on Admin"): admin
    // devices only, one small watched number (js/admin-badge.js), added to the Profile badge, as Admin is reached
    // through Profile. Started FIRST, before the slower counts below (it was late, Matt 2026-11-26).
    if (isAdminDevice() && !this._adminWatch) {
      this._adminWatch = true;
      import('./admin-badge.js').then((m) => {
        if (this._destroyed) return;
        this._adminWatch = m.watchAdminNow((n) => { this._adminN = n | 0; this._paintProfileBadge(); });
      }).catch((err) => { this._adminWatch = null; console.error('[hub] admin badge failed to load', err); });
    }
    const count = async (path, fn) => {
      try { const m = await import(path); return (await m[fn]()) | 0; }
      catch { return 0; }
    };
    const badge = (el, n) => {
      if (!el) return;
      el.classList.toggle('hub-profile-mail', n > 0);
      if (n > 0) el.dataset.mail = String(n); else delete el.dataset.mail;
    };
    // TWO badges now, on the two buttons they each belong to. They were summed onto the profile
    // pill while that pill was the only route to either; Messages has its own button in the bar
    // since 2026-08-31, and a count on the pill that turned out to be about messages would send
    // people to the wrong place.
    //
    // AND A NEW BUG REPORT BADGES MESSAGES TOO, ON AN ADMIN DEVICE (2026-09-21). Matt, on a report
    // filed 9 September and read on the 21st: *"There was no notification/icon badge telling me
    // there was a new bug report. THAT's a bug."* He was right, and it had been true for three
    // weeks: the launcher used to carry a "Bug reports" button that wore its own count
    // (`_paintInboxCount`), and on 2026-09-01 that button moved INSIDE the Messages screen - the
    // count went with it, so the only way to find out a report had arrived was to open Messages
    // and look. A count nobody can see from the launcher is the same as no count.
    //
    // It belongs on THIS button by the same rule the paragraph above states: the badge goes where
    // the thing it is counting is reached, and the inbox is now reached through Messages. So the
    // two are SUMMED here, exactly as messages and replies once were on the pill, and Matt taps
    // through to a "Bug inbox (n)" button that says which of the two it was.
    //
    // Gated on the CACHED allowlist answer (`isAdminDevice`, never the profile name - see
    // js/admin-config.js), so no other device reads `bugReports/` at all, and the repaint above
    // covers the one load where that cache is still cold.
    const mine = await count('./messages-ui.js', 'myUnreadMessages');
    const inbox = isAdminDevice() ? await count('./bug-report-ui.js', 'adminUnreadCount') : 0;
    badge(this.el && this.el.messages, mine + inbox);
    const replies = await count('./bug-report-ui.js', 'myUnreadReplies');
    this._replies = replies;
    this._paintProfileBadge();
    // The same count on the compact layout's tab (a badge goes where the thing is reached).
    this._tabBadge('messages', mine + inbox);
  }

  /** The Profile button's count: bug-report replies + (admin devices) what Admin > Now has to look at. */
  _paintProfileBadge() {
    const n = (this._replies | 0) + (isAdminDevice() ? (this._adminN | 0) : 0);
    const el = this.el && this.el.profile;
    if (el) { el.classList.toggle('hub-profile-mail', n > 0); if (n > 0) el.dataset.mail = String(n); else delete el.dataset.mail; }
    this._tabBadge('profile', n);
  }

  /** Run `fn` once the launcher has had its chance to paint. Idle time if the browser offers it,
   *  the next task if not, and capped either way so a busy device cannot postpone a THE LAW rule 6
   *  retry indefinitely. */
  _afterPaint(fn) {
    const go = () => { if (!this._destroyed) { try { fn(); } catch (err) { console.error('[hub] deferred startup step failed', err); } } };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 });
    else setTimeout(go, 0);
  }

  /** Run `fn` straight after the launcher's next frame: still off the first paint, but never left
   *  waiting for idle time. For the one startup step the player is watching for. */
  _rightAfterPaint(fn) {
    const go = () => { if (!this._destroyed) { try { fn(); } catch (err) { console.error('[hub] deferred startup step failed', err); } } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(go, 0));
    else setTimeout(go, 0);
  }

  /** Best-effort family-wide stats sync (guarded; no-op offline or if Firebase is unconfigured).
   *  syncMyStats never throws and reports its own failures loudly (see stats-net.js's syncHealth) -
   *  this guard is only for a load-time fault, and must not re-swallow the result.
   *  Dynamically imported since 2026-09-01: it runs after the first render, so its 100+ KB graph
   *  has no business blocking that render. A failure to LOAD is now a rejection, not a throw. */
  _syncStats() {
    // A game against the computer that died with its page after the player's first move (app closed,
    // no destroy()) left its loss armed: record it before the sync carries the store up (2026-10-29,
    // js/game-stats.js armQuitLoss). 30 minutes old at least, so a game open in another tab keeps its own.
    if (!this._quitSettled) {
      this._quitSettled = true;
      import('./game-stats.js').then((m) => m.settleQuitLosses(30 * 60 * 1000)).catch(() => {});
    }
    // ONE-TIME REPAIR (2026-11-09, js/repair-1109.js): one phone only; it syncs first itself, then
    // reloads onto its old device id. Everyone else: resolves false at once, sync as always.
    // ONE-TIME REPAIR (2026-11-16, js/game-stats.js repairWayOutTry1116): Matt's Arrow Maze Hard 247,
    // before this sync so the fixed points go up with it. Everyone else: nothing.
    import('./game-stats.js')
      .then((m) => m.repairWayOutTry1116())
      .catch(() => 0)
      .then(() => import('./repair-1109.js'))
      .then((r) => r.repairReinstall1109())
      .catch(() => false)
      .then((moved) => {
        if (moved) { location.reload(); return null; }
        return import('./stats-net.js').then((m) => m.syncMyStats());
      })
      .catch((err) => console.error('[hub] stats sync could not start', err));
    // THE PLAY LOG (2026-10-28, js/play-log.js): sends what the games queued, then keeps sending.
    if (!this._playLogOn) {
      this._playLogOn = true;
      import('./play-log.js').then((m) => m.startPlayLog()).catch((err) => console.error('[hub] play log could not start', err));
      // Every app open and every return after 5+ minutes away, per device (2026-11-25, js/open-log.js).
      import('./open-log.js').then((m) => m.startOpenLog()).catch((err) => console.error('[hub] open log could not start', err));
      import('./page-watch.js').then((m) => m.startPageWatch()).catch((err) => console.error('[hub] page watch could not start', err));
    } else {
      import('./play-log.js').then((m) => m.flushPlayLog()).catch(() => {});
    }
    // Every Contexto puzzle in this phone's save (2026-10-30, js/contexto-history.js): changed ones only.
    import('./contexto-history.js').then((m) => {
      m.flushContextoHistory();
      // Contexto's "Fewest guesses" counts no-hint solves only (2026-11-02): fill it from this phone's save.
      try {
        const n = m.fewestNoHintFromSave(JSON.parse(localStorage.getItem('gamehub.contexto.save.v1') || 'null'));
        if (n > 0) import('./game-stats.js').then((gs) => gs.noteContextoFewestNoHint(n)).catch((err) => console.error('[hub] contexto fewest', err));
      } catch (err) { console.error('[hub] contexto fewest', err); }
    }).catch((err) => console.error('[hub] contexto history', err));
  }

  render() {
    if (this._endTour) this._endTour();   // the tabs it points at are about to be replaced
    // Gate the hidden challenge entry on a hashed name match (inert for everyone else).
    const prof = loadProfile();
    // M3b: the hidden challenge/gift is complete and retired. Task badges, the hidden
    // "Hidden Challenge"/"Challenge Control" hub card, and the first-activation unlock
    // announcement are gone for everyone, including the recipient and Matt. The only
    // surviving entry point is the keepsake button below, gated on the SAME identity
    // checks the challenge already used (recipient or tester name, or Matt).
    const active = !!(prof && isChallengeActive(prof.name));
    const admin = !!(prof && isAdmin(prof.name));
    this._chWins = null;
    const showKeepsake = active || admin;
    // In-development games (devOnly) render only for Matt and the tester. Everyone else,
    // including the challenge recipient, never sees the card at all.
    // Test automation sees every game, admin-only ones too (js/automation.js; it never writes anything).
    const dev = !!(prof && isDevProfile(prof.name)) || isAutomation();
    // Games are listed FAVORITES FIRST, in the player's own CUSTOM ORDER (batch 4,
    // 2026-07-23 - the stored `ids` array IS the display order now), then the "All games"
    // group ALPHABETICALLY by display title (project rule, now scoped to non-favorites only).
    // Sorting the rest at render time keeps it self-maintaining: a new GAMES entry lands in
    // the right place no matter where it is added to the array. localeCompare so accents
    // (Chinchón, Parchís) sort correctly. An id in storage that doesn't match a visible game
    // (retired/not-yet-unlocked) is simply never matched here - it stays in storage untouched
    // and starts showing again the moment the game reappears.
    // A game is live when the REMOTE ADMIN CONFIG says so, falling back to the registry's own
    // `devOnly` when Matt has set no override (js/admin-config.js). That is what lets "make this
    // admin-only for testing" and "make it live" happen from inside the app instead of from a
    // commit; the registry stays the default, and a device that has never reached the config (new,
    // offline) behaves exactly as it did before this existed. Dev profiles still see everything.
    // A hidden game can also be opened to named PLAYERS from the admin page (games/<id>/allow,
    // keyed by player code, 2026-09-24) - the Course Creator's "select who can see it".
    const myCode = (prof && prof.playerId) || '';
    const visible = GAMES.filter((g) => (isGameLive(g.id, !g.devOnly) || dev || isGameAllowed(g.id, myCode))
      && !hiddenFromPlayer(g, myCode, dev));
    this._tellWorkerShown(visible.map((g) => g.id));
    this._tellWorkerLive(GAMES.filter((g) => g.devOnly && isGameLive(g.id, false)).map((g) => g.id));
    const storedFavIds = loadFavorites();
    const favIdSet = new Set(storedFavIds);
    // FAVORITES ARE NEVER TOUCHED BY THE SORT. They stay above, in the player's own custom order
    // (the stored `ids` array IS that order); the control below orders the "All games" group only.
    const favGames = storedFavIds.map((id) => visible.find((g) => g.id === id)).filter(Boolean);
    const sort = loadSort();
    const restGames = sortGames(
      visible.filter((g) => !favIdSet.has(g.id)),
      sort,
      (g) => sortMsOf(g, gameLiveAt(g.id)),
      (g) => titleText(g),
    );
    this._sort = sort;
    this.games = [...favGames, ...restGames];
    this._favIds = favIdSet;
    this._favOrder = favGames.map((g) => g.id);
    // The reorder ghost button needs 2+ favorites to mean anything; if a reorder/removal
    // drops it below 2, fall out of edit mode gracefully rather than leaving a dangling toggle.
    const compact = isCompact();
    this._compact = compact;
    const desk = compact && deskOn();
    this._desk = desk;
    document.documentElement.classList.toggle('gh-desk', desk);
    // The other pages' desktop layouts (Multiplayer, Messages, Leaderboards, Profile, game setup screens;
    // docs/mockups/desktop/pages.html + setup.html): RELEASED to everyone 2026-11-24 (Matt: "Yes release it").
    document.documentElement.classList.toggle('gh-deskpg', desk);
    this._deskView();
    // Compact edit mode also REMOVES favorites, so one is enough there.
    if (favGames.length < (compact ? 1 : 2)) this._favEdit = false;
    // The divider only earns its place between two non-empty groups; with zero favorites
    // (the common first-run case) or with every visible game favorited, the grid is a plain
    // single list (custom-ordered) and no divider renders.
    const showDividerLabel = favGames.length > 0 && restGames.length > 0;
    const showReorder = favGames.length >= 2;
    let favHeaderHTML = showReorder
      ? `<div class="hub-fav-header"><button type="button" class="hub-fav-reorder" data-role="fav-reorder">${t(this._favEdit ? 'hub_fav_done' : 'hub_fav_reorder')}</button></div>`
      : '';
    // Compact: a FAVORITES label with one icon button (edit: move and remove), Matt's mockup C.
    if (compact) {
      favHeaderHTML = favGames.length
        ? `<div class="hub-listhead hub-favhead"><span class="hub-listhead-label">${tf('hub_fav_label', 'Favorites')}</span>`
          + `<button type="button" class="hub-fav-edit${this._favEdit ? ' is-on' : ''}" data-role="fav-reorder" aria-pressed="${!!this._favEdit}"`
          + ` aria-label="${tf('hub_fav_edit_aria', 'Edit favorites')}">${tabSvg(this._favEdit ? 'check' : 'sort')}</button></div>`
        : '';
    }
    const gridHTML = favHeaderHTML
      + favGames.map((g) => this.cardHTML(g, true)).join('')
      + (restGames.length
        ? `<div class="hub-listhead">`
          + (showDividerLabel ? `<span class="hub-listhead-label">${t('hub_all_games')}</span>` : '')
          + `<div class="hub-sort" role="group" aria-label="${t('hub_sort_aria')}">`
          + `<button type="button" class="hub-sortbtn" data-sort="alpha" aria-pressed="${sort === 'alpha'}">${t('hub_sort_alpha')}</button>`
          + `<button type="button" class="hub-sortbtn" data-sort="new" aria-pressed="${sort === 'new'}">${t('hub_sort_new')}</button>`
          + `</div></div>`
        : '')
      + (desk ? this._deskSectionsHTML(restGames) : restGames.map((g) => this.cardHTML(g, false)).join(''));
    const chGames = this._challengeGames();
    const hasMp = chGames.length > 0 || this._liveGames().length > 0;
    this.root.innerHTML = `
      <div class="hub">
        <header class="hub-top">
          <div class="hub-top-info">
            <button type="button" class="hub-back" data-role="back" hidden aria-label="${t('hub_back_aria')}">‹ Hub</button>
            <h1 class="hub-top-title" data-role="title">Matt's Game Hub</h1>
            <button type="button" class="hub-langtoggle" data-role="lang"></button>
            <button type="button" class="hub-themetoggle" data-role="theme"></button>
            <button type="button" class="hub-version" data-role="version" hidden></button>
          </div>
          <div class="hub-top-right">
            <!-- Messages took My Stats' place here (2026-08-31, Matt: "I don't think My Stats is
                 used by anyone... we could change it into a Messages button?"). Four buttons wrap
                 to a second row on a phone, so it was a swap or nothing. My Stats moved to the
                 profile page - one tap from the pill immediately to its right - and every screen it
                 shows is ALSO reachable at Leaderboards > your own row, which is what keeps a
                 player's full win/loss record visible (THE LAW rule 1). Nothing was removed. -->
            <button type="button" class="hub-statsbtn" data-role="messages" aria-label="${t('msg_title')}">${t('msg_bar_btn')}</button>
            <button type="button" class="hub-statsbtn" data-role="leaderboard" aria-label="${t('hub_leaderboard_aria')}">${t('hub_leaderboard_btn')}</button>
            <a class="hub-profile" data-role="profile" href="profile/">${t('hub_profile_btn')}</a>
          </div>
        </header>
        <button type="button" class="hub-gamebug" data-role="gamebug" hidden aria-label="${t('bug_btn_aria')}">🐞</button>
        <main class="hub-main">
          <!-- CHALLENGES (2026-10-05). Matt: "a button you can press where you can see all your live
               challenges". Its own row above the games, not a fourth top-bar button: four buttons
               wrap to a second row on a phone (measured, 2026-08-31). Shown only when a game the
               player can see has challenges (an alerts module in the registry). -->
          ${hasMp ? `<button type="button" class="hub-chbar" data-role="challenges">
            <svg class="hub-chbar-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
                 stroke-width="2.2" stroke-linecap="round">${TAB_ICON.challenges}</svg>
            <span class="hub-chbar-label">${t('hub_challenges_btn')}</span>
            <span class="hub-chbar-count" data-role="challenges-count" hidden></span>
            <span class="hub-chbar-chev" aria-hidden="true">›</span>
          </button>` : ''}
          <section class="hub-grid" data-role="grid" aria-label="${t('hub_games_aria')}">
            ${gridHTML}
          </section>
          <!-- Matt's two admin buttons USED TO BE HERE (2026-09-01). "Bug reports" moved into the
               Messages screen and "Admin" onto the profile page - his ask, and the right shape:
               both sat under the whole game grid, past every tile, which is exactly where he said
               he did not want them. The openAdmin()/openBugInbox() methods and the null-guards on
               their element lookups above are kept, and still work if a button is ever put back. -->
          <section class="hub-extra">
            <button type="button" class="hub-statsbtn hub-bug-btn" data-role="bug" aria-label="${t('bug_btn_aria')}">${t('bug_btn')}</button>
            ${showKeepsake ? `<button type="button" class="hub-statsbtn hub-keepsake-btn" data-role="keepsake">${t('hub_challenge_btn')}</button>` : ''}
          </section>
          <section class="hub-game" data-role="game" hidden></section>
        </main>
        ${compact ? this._tabsHTML(prof, hasMp) : ''}
        ${desk && deskPreviewActive() ? `<button type="button" class="hub-dvexit" data-role="dv-exit">${tf('hub_dv_exit', 'Phone view')}</button>` : ''}
        <div class="hub-confirm" data-role="confirm" hidden>
          <div class="hub-confirm-scrim" data-role="confirm-cancel"></div>
          <div class="hub-confirm-card" role="dialog" aria-modal="true" aria-label="${t('hub_confirm_dialog_aria')}">
            <p class="hub-confirm-msg">${t('hub_confirm_msg')}</p>
            <div class="hub-confirm-actions">
              <button type="button" class="hub-cbtn hub-cbtn-ghost" data-role="confirm-cancel">${t('hub_confirm_keep')}</button>
              <button type="button" class="hub-cbtn hub-cbtn-danger" data-role="confirm-leave">${t('hub_confirm_leave')}</button>
            </div>
          </div>
        </div>
      </div>`;

    this.el = {
      top: this.root.querySelector('.hub-top'),
      main: this.root.querySelector('.hub-main'),
      back: this.root.querySelector('[data-role="back"]'),
      gamebug: this.root.querySelector('[data-role="gamebug"]'),
      title: this.root.querySelector('[data-role="title"]'),
      grid: this.root.querySelector('[data-role="grid"]'),
      extra: this.root.querySelector('.hub-extra'),
      chbar: this.root.querySelector('[data-role="challenges"]'),
      game: this.root.querySelector('[data-role="game"]'),
      confirm: this.root.querySelector('[data-role="confirm"]'),
      profile: this.root.querySelector('[data-role="profile"]'),
      messages: this.root.querySelector('[data-role="messages"]'),
      leaderboard: this.root.querySelector('[data-role="leaderboard"]'),
      lang: this.root.querySelector('[data-role="lang"]'),
      theme: this.root.querySelector('[data-role="theme"]'),
      version: this.root.querySelector('[data-role="version"]'),
      topRight: this.root.querySelector('.hub-top-right'),
      keepsake: this.root.querySelector('[data-role="keepsake"]'),
      bug: this.root.querySelector('[data-role="bug"]'),
      bugInbox: this.root.querySelector('[data-role="buginbox"]'),
      admin: this.root.querySelector('[data-role="admin"]'),
    };

    // The profile pill reads "My Profile" (consistent with My Stats / Leaderboards); the accent
    // highlight still nudges setup when no profile exists yet.
    this.el.profile.textContent = t('hub_profile_btn');
    this.el.profile.classList.toggle('hub-profile-empty', !(prof && prof.name));

    this.el.back.addEventListener('click', this._onBack);
    const dvExit = this.root.querySelector('[data-role="dv-exit"]');
    if (dvExit) dvExit.addEventListener('click', () => setDeskPreview(false));   // Desktop view off (js/desk-preview.js)
    if (this.el.gamebug) this.el.gamebug.addEventListener('click', () => { this._coverGame(); this.openBugReport(); });
    this._watchRotate();
    this.root.querySelectorAll('[data-role="confirm-cancel"]').forEach((el) =>
      el.addEventListener('click', () => { this.el.confirm.hidden = true; this._rearmReturn(); this._uncoverGame(); }));
    // The game's back step label (see requestLeave): '‹ Back' while it steps back, '‹ Hub' otherwise.
    window.addEventListener('gamehub:backlabel', (e) => {
      if (this.el.back) this.el.back.textContent = e && e.detail ? '‹ ' + tf('hub_back_step', 'Back') : '‹ Hub';
    });
    this.root.querySelector('[data-role="confirm-leave"]').addEventListener('click', () => {
      this.el.confirm.hidden = true;
      // A LIVE ROOM left on purpose (2026-10-29, js/live-leave.js): the game resigns the match it is
      // in before it is unmounted (destroy() alone only detaches, so a closed app can still rejoin).
      const m = this.current && this.current.module;
      try { if (m && typeof m.leaveMatch === 'function') m.leaveMatch(); } catch (e) { console.warn('leaveMatch() failed', e); }
      this.showLauncher();
    });
    // Delegate from .hub-main so it catches the grid cards.
    this.el.grid.parentElement.addEventListener('click', (e) => {
      // The sort control. Persisted on selection (the same rule every game's setup screen follows),
      // so the launcher opens the way it was left.
      if (e.target.closest('[data-role="new-dock"]')) { e.preventDefault(); this._onNewDockTap(e); return; }   // desktop: in the sort row
      const sortBtn = e.target.closest('.hub-sortbtn');
      if (sortBtn) {
        saveSort(sortBtn.dataset.sort);
        this.render();
        return;
      }
      const reorderBtn = e.target.closest('[data-role="fav-reorder"]');
      if (reorderBtn) {
        this._favEdit = !this._favEdit;
        this.render();
        return;
      }
      const move = e.target.closest('.hub-fav-move');
      if (move) {
        moveFavorite(move.dataset.favId, move.dataset.dir === 'up' ? -1 : 1);
        this.render();
        return;
      }
      // .hub-fav is a SIBLING of .hub-card, not nested inside it (a button can't nest inside
      // a button/link), so this needs no stopPropagation - it just has to run first.
      const fav = e.target.closest('.hub-fav');
      if (fav) {
        toggleFavorite(fav.dataset.favId);
        this.render();   // full re-render: ordering logic stays in exactly one place
        return;
      }
      // The challenge bubble. The X puts it away; anywhere else on it opens the game with the
      // full-screen card armed. Checked BEFORE .hub-card because the bubble overlaps the tile.
      const dismiss = e.target.closest('[data-role="alert-dismiss"]');
      if (dismiss) {
        e.preventDefault(); e.stopPropagation();
        const b = dismiss.closest('.hub-alert');
        this._dismissGameAlert(b && b.dataset.game);
        return;
      }
      const bubble = e.target.closest('.hub-alert');
      if (bubble) { e.preventDefault(); e.stopPropagation(); this._openAlertGame(bubble.dataset.game); return; }
      const card = e.target.closest('.hub-card');
      if (!card) return;
      // Matt: "when you click into the game or click on the popup thing, it goes to a new, full
      // screen popup thing" - so the TILE arms the card too, not just the bubble.
      if (this._alertFor(card.dataset.id) && !this._favEdit) {
        e.preventDefault();
        this._openAlertGame(card.dataset.id);
        return;
      }
      // Edit mode replaces the favorite heart with move arrows and must not let a mis-tap
      // launch (or navigate away to) the game underneath - card.dataset.favGroup marks every
      // tile in the favorites group, button or <a> alike.
      if (this._favEdit && card.dataset.favGroup === 'true') {
        if (card.tagName === 'A') e.preventDefault();
        return;
      }
      if (card.tagName === 'A') return;            // launch-out: real link, native nav
      if (card.dataset.comingSoon === 'true') return;
      this.launch(card.dataset.id);                // in-hub module: mount in place
    });

    if (this.el.keepsake) this.el.keepsake.addEventListener('click', () => this.openKeepsake());
    if (this.el.bug) this.el.bug.addEventListener('click', () => this.openBugReport());
    if (this.el.admin) this.el.admin.addEventListener('click', () => this.openAdmin());
    if (this.el.bugInbox) {
      this.el.bugInbox.addEventListener('click', () => this.openBugInbox());
      this._paintInboxCount();
    }

    this.el.messages.addEventListener('click', () => {
      import('./messages-ui.js')
        .then((m) => m.openMessages())
        .catch((err) => console.error('[hub] messages failed to load', err));
    });

    if (this.el.chbar) this.el.chbar.addEventListener('click', () => this.openChallenges());

    // The compact layout's tab bar. Each tab is the SAME action as the comfortable layout's button,
    // so the two layouts can never drift apart in what they open.
    const tabs = this.root.querySelector('[data-role="tabs"]');
    if (tabs) {
      tabs.addEventListener('click', (e) => {
        if (e.target.closest('[data-role="alert-dock"]')) { e.preventDefault(); this._onDockTap(e); return; }
        if (e.target.closest('[data-role="new-dock"]')) { e.preventDefault(); this._onNewDockTap(e); return; }
        const tab = e.target.closest('[data-tab]');
        if (!tab) return;
        const k = tab.dataset.tab;
        // The Multiplayer screen sits UNDER the bar (2026-10-18), so another tab puts it away first.
        if (k !== 'challenges') this._closeMultiplayer();
        // Desktop layout: Messages sits under the bar too (html.gh-deskpg, js/messages-ui.js), so another tab puts it away.
        if (k !== 'messages' && document.documentElement.classList.contains('gh-deskpg')) {
          import('./messages-ui.js').then((m) => m.closeMessages()).catch(() => {});
        }
        if (k === 'games') { try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); } }
        else if (k === 'challenges') this.openChallenges();
        else if (k === 'messages') this.el.messages.click();
        else if (k === 'leaderboard') this.el.leaderboard.click();
        // 'profile' is a real link to profile/, like the comfortable layout's pill.
      });
    }

    this.el.leaderboard.addEventListener('click', () => this._openLeaderboard());

    this.el.version.addEventListener('click', () => this._forceUpdate());

    // Language toggle, between the title and the version pill: shows ONLY the CURRENT language
    // (Matt's design — a flag-knob pill, En/blue/US or Es/yellow/Spain); tapping switches to the
    // other one. Persists in gamehub.lang.v1 and dispatches gamehub:lang (js/i18n.js); the
    // launcher re-renders, and games pick the change up at their next render (the documented
    // convention, see js/CLAUDE.md "Language support").
    if (this.el.lang) {
      this._paintLangToggle();
      this.el.lang.addEventListener('click', () => {
        setLang(getLang() === 'en' ? 'es' : 'en');
        this.render();
      });
    }

    // Theme toggle, next to the language knob: cycles light -> dark -> auto -> light.
    // Icon shows the RESOLVED theme (sun/moon); a small "A" badge marks auto specifically,
    // since auto's icon alone can't distinguish "auto, currently resolving light" from
    // a plain manual "light". Hidden in-game/immersive like the lang toggle and version pill.
    if (this.el.theme) {
      this._paintThemeToggle();
      this.el.theme.addEventListener('click', () => {
        const cur = getTheme();
        setTheme(cur === 'light' ? 'dark' : cur === 'dark' ? 'auto' : 'light');
        this._paintThemeToggle();
      });
    }

    this.initFirstRun();
    this._initVersionPill();
    // render() rewrites the grid, so a bubble already decided has to be redrawn. The NETWORK
    // check is separate (_checkGameAlerts) and only runs on the launcher; this is pure DOM.
    this._paintGameAlert();
    this._paintChallengeCount();
    // Bottom-bar tips retired 2026-11-10 (Matt: "Remove"); `_maybeTour` kept, no longer called.
  }

  // --- a game saying somebody is waiting on you -------------------------------------------------
  /**
   * Ask every game that declares an `alerts` module whether it wants the launcher's attention.
   *
   * WHY THE HUB DOES NOT KNOW WHAT A CHALLENGE IS. Matt: "to see a challenge, you must go into
   * the hoops connect 4, click play a friend... There is no other notification anywhere." The
   * launcher is the right place to say it, but "a Connect 4 Hoops turn-by-turn match" is not
   * something js/hub.js should be able to name - so a registry entry hands over a module and the
   * hub only handles the shape it returns. Today hoops4 is the only registrant.
   *
   * LAZY AND AFTER THE PAINT, ALWAYS. This reaches Firebase; putting it on the critical path
   * would trade a launcher that appears in 6 requests for one that waits on a network read.
   * Everything is guarded: a game tile must never be able to break the launcher.
   */
  async _checkGameAlerts() {
    // EVERY GAME'S ALERT, not the first one (2026-09-24). Matt: "If someone has challenges waiting
    // on both games, can we switch to a smaller 'your turn' bubbles so you can see both? But so it
    // doesn't take up the entire screen?" One alert draws the big bubble; two or more draw a small
    // pill on each tile (_paintGameAlert).
    // Only games on THIS launcher (2026-10-14): a game the player cannot see has nothing to show,
    // and importing its alerts module would make an unreleased game's code part of every phone's
    // launcher (so every edit to it would update every phone; sw.js HELD_BACK).
    const onLauncher = new Set((this.games || []).map((g) => g.id));
    const list = GAMES.filter((g) => typeof g.alerts === 'function' && onLauncher.has(g.id));
    // ALL AT ONCE, NOT ONE AFTER ANOTHER (2026-10-18). Matt: "sometimes it takes 3-5 seconds for the
    // 'your turn' notifications to appear." Each check is a network read; in a row they added up.
    // A bubble found is drawn the moment its game answers; the full list (which also clears a
    // bubble that stopped being true) is assigned once every game has answered.
    const results = new Array(list.length).fill(null);
    // THE LIVE WATCH FIRST (2026-10-22): each game's list then downloads once, through the watch,
    // and check() reads it from there (js/live-read.js). It used to download twice on every open
    // (check, then watch) and again on every return to the launcher.
    this._watchGameAlerts();
    await Promise.all(list.map(async (g, i) => {
      try {
        const mod = await g.alerts();
        try { await Promise.race([(this._alertWatchReady || {})[g.id], new Promise((r) => setTimeout(r, 6000))]); } catch { /* check() reads on its own */ }
        const alert = await mod.check();
        (this._alertMods = this._alertMods || {})[g.id] = mod;
        if (!alert) return;
        results[i] = { game: g.id, alert, mod };
        const rest = (this._gameAlerts || []).filter((x) => x.game !== g.id);
        rest.push(results[i]);
        this._gameAlerts = GAMES.map((x) => rest.find((r) => r.game === x.id)).filter(Boolean);
        this._paintGameAlert();
        this._paintChallengeCount();
      } catch (err) {
        console.warn('[hub] alert check failed for', g.id, err);
      }
    }));
    const found = results.filter(Boolean);
    // ASSIGNED EVERY TIME, INCLUDING TO NULL. The first version only assigned when it FOUND
    // something and returned early, so an alert that had stopped being true was never cleared -
    // half of why Matt's bubble survived him playing the turn.
    this._gameAlerts = found;
    this._paintGameAlert();
    this._paintChallengeCount();
    this._watchGameAlerts();
    this._primeMultiplayer();
    this._primeScreens();
    // A tile the player cannot see is not "super obvious". Bring it into view ONCE per alert,
    // gently, and never fight a scroll they have already started.
    const first = found[0];
    if (first && this._alertScrolledFor !== first.alert.id) {
      this._alertScrolledFor = first.alert.id;
      const cell = this._cellFor(first.game);
      if (cell && cell.scrollIntoView) {
        try { cell.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
      }
    }
  }

  /**
   * AND KEEP LISTENING (2026-09-23). Matt: "If i'm in the hub and someone plays me back, will I
   * see? or would i have to leave and come back for it to fetch?" He had to come back: the check
   * above runs once per paint. A game whose `alerts` module offers `watch(cb)` gets ONE live,
   * read-only subscription for the life of the hub; each change repaints the bubble. While a game
   * is mounted the grid is hidden, so a repaint there is invisible and `showLauncher` re-checks
   * anyway. Subscribed once per game, never per paint, so it cannot stack listeners.
   */
  async _watchGameAlerts() {
    this._alertWatches = this._alertWatches || {};
    const onLauncher = new Set((this.games || []).map((g) => g.id));
    // ALL AT ONCE (2026-10-18), like the check above: one after another, the last game's live
    // updates waited on every earlier game's connection.
    const list = GAMES.filter((g) => typeof g.alerts === 'function' && !this._alertWatches[g.id] && onLauncher.has(g.id));
    this._alertWatchReady = this._alertWatchReady || {};
    await Promise.all(list.map(async (g) => {
      this._alertWatches[g.id] = 'pending';
      let ready = () => {};
      this._alertWatchReady[g.id] = new Promise((res) => { ready = res; });
      try {
        const mod = await g.alerts();
        if (typeof mod.watch !== 'function') { ready(); return; }
        (this._alertMods = this._alertMods || {})[g.id] = mod;
        const pending = mod.watch((alert) => {
          // The Challenges button's count moves with every change, bubble or not.
          this._paintChallengeCount();
          const list = this._gameAlerts || [];
          const had = list.some((x) => x.game === g.id);
          if (!alert && !had) return;
          const rest = list.filter((x) => x.game !== g.id);
          if (alert) rest.push({ game: g.id, alert, mod });
          // Keep the registry's order, so the pills never swap places.
          this._gameAlerts = GAMES.map((x) => rest.find((r) => r.game === x.id)).filter(Boolean);
          this._paintGameAlert();
        });
        // mod.watch has attached its listener once it resolves (after Firebase boots); the check
        // above waits for that, not for the data.
        this._alertWatches[g.id] = await pending;
        ready();
      } catch (err) {
        ready();
        console.warn('[hub] alert watch failed for', g.id, err);
      }
    }));
  }

  // --- the compact layout's tab bar (js/layout.js, 2026-10-17) --------------------------------------
  /** Games / Challenges / Messages / Leaderboards / Profile, icons only (Matt: "Most apps wouldn't
   *  have those words there"). The open tab is yellow AND underlined by a bar, never hue alone.
   *  Challenges only when this launcher has a challenge game, like the comfortable layout's bar. */
  /** Desktop view on a phone (js/desk-preview.js): the launcher laid out 1440 px wide, zoomed out; never under a game. */
  _deskView() {
    try { applyDeskViewport(!!this._desk && !this.current && deskPreviewActive() && !document.documentElement.classList.contains('gh-ingame')); }
    catch (err) { console.warn('[hub] desktop view', err); }
  }

  /** The desktop launcher's two groups (DESK_MQ): each keeps the chosen sort; an empty group is not drawn. */
  _deskSectionsHTML(games) {
    const ico = (d) => `<svg class="hub-sec-ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
    const groups = [
      ['desk', tf('hub_sec_desk', 'Desktop friendly'), ico('<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>'),
        games.filter((g) => !PHONE_GAMES.has(g.id))],
      ['phone', tf('hub_sec_phone', 'Best on phone'), ico('<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>'),
        games.filter((g) => PHONE_GAMES.has(g.id))],
    ];
    return groups.filter((x) => x[3].length).map(([k, label, icon, list]) =>
      `<h2 class="hub-sec" data-sec="${k}">${icon}<span>${label}</span><span class="hub-sec-n">${list.length}</span></h2>`
      + list.map((g) => this.cardHTML(g, false)).join('')).join('');
  }

  _tabsHTML(prof, hasChallenges) {
    const lbl = (s) => `<span class="hub-tab-lbl">${String(s).replace(/[<>&"]/g, '')}</span>`;
    // Drawn WITH the last count (2026-11-26): a redraw of the bar used to come back blank until the next count landed,
    // so the Profile badge could vanish for minutes (Matt: "I never saw one on the button with my emoji").
    const badge = (k) => { const n = (this._tabCounts && k in this._tabCounts ? this._tabCounts[k] : k === 'profile' ? cachedAdminN() : 0) | 0; return `<span class="hub-tab-badge" data-role="tab-badge-${k}"${n > 0 ? '' : ' hidden'}>${n > 9 ? '9+' : n > 0 ? n : ''}</span>`; };
    const emoji = prof && prof.emoji ? String(prof.emoji) : '';
    const face = emoji ? `<span class="hub-tab-av" aria-hidden="true">${emoji.replace(/[<>&"]/g, '')}</span>` : tabSvg('profile');
    try {
      const st = JSON.parse(sessionStorage.getItem(TABS_KEY) || '{}') || {};
      st.mp = !!hasChallenges;
      sessionStorage.setItem(TABS_KEY, JSON.stringify(st));
    } catch { /* the profile page then draws Multiplayer too */ }
    return `<nav class="hub-tabs" data-role="tabs" aria-label="${tf('hub_tabs_aria', 'Sections')}">
        <button type="button" class="hub-tab is-on" data-tab="games" aria-current="page" aria-label="${t('hub_games_aria')}">${tabSvg('games')}${lbl(tf('hub_tab_games', 'Games'))}</button>
        ${hasChallenges ? `<button type="button" class="hub-tab" data-tab="challenges" aria-label="${t('hub_challenges_btn')}">${tabSvg('challenges')}${lbl(t('hub_challenges_btn'))}${badge('challenges')}</button>` : ''}
        <button type="button" class="hub-tab" data-tab="messages" aria-label="${t('msg_title')}">${tabSvg('messages')}${lbl(t('msg_title'))}${badge('messages')}</button>
        <button type="button" class="hub-tab" data-tab="leaderboard" aria-label="${t('hub_leaderboard_aria')}">${tabSvg('leaderboard')}${lbl(t('hub_leaderboard_btn'))}</button>
        <a class="hub-tab" data-tab="profile" href="profile/" aria-label="${t('hub_profile_btn')}">${face}${lbl((prof && prof.name) || t('hub_profile_btn'))}${badge('profile')}</a>
      </nav>`;
  }

  /** The bottom-bar tips, once per device, the first time it shows Compact (Matt: "things to pop up
   *  that look like the 'your turn' things but for the bottom menu bar. And say what each thing is").
   *  Waits for any popup or overlay to close; never over a game. Tap anywhere = next, X = skip; the
   *  end (or a skip) records it in the announcement seen-list, which is what reports it to Admin. */
  _maybeTour() {
    if (this._touring || this._tourTimer) return;
    this._tourTimer = setTimeout(() => {
      this._tourTimer = 0;
      if (this._destroyed || this.current || !this._compact || !hasName()) return;
      if (document.querySelector('.ann-overlay, .gh-overlay')) return;   // asked again on the next paint
      if (loadSeen().includes(TOUR_ID)) return;
      const tabs = [...this.root.querySelectorAll('.hub-tabs [data-tab]')];
      if (tabs.length) this._runTour(tabs);
    }, 700);
  }

  _runTour(tabs) {
    this._touring = true;
    const html = document.documentElement;
    html.classList.add('gh-touring');
    const scrim = document.createElement('div');
    scrim.className = 'hub-tour';
    scrim.innerHTML = `<button type="button" class="hub-tour-skip" aria-label="${tf('hub_tip_skip', 'Skip tips')}">&times;</button>`
      + '<div class="hub-tip" role="status" aria-live="polite"></div>';
    document.body.appendChild(scrim);
    const tip = scrim.querySelector('.hub-tip');
    let i = 0;
    const onKey = (e) => { if (e.key === 'Escape') end(); };
    const end = () => {
      if (!this._touring) return;
      this._touring = false;
      this._endTour = null;
      markSeen(TOUR_ID);
      scrim.remove();
      html.classList.remove('gh-touring');
      tabs.forEach((el) => el.classList.remove('is-tip'));
      window.removeEventListener('keydown', onKey);
    };
    this._endTour = end;
    const show = () => {
      tabs.forEach((el, j) => el.classList.toggle('is-tip', j === i));
      const k = tabs[i].dataset.tab;
      const fb = TOUR_FB[k] || [k, ''];
      tip.innerHTML = `<span class="hub-tip-head">${tf('hub_tip_' + k, fb[0])}</span>`
        + `<span class="hub-tip-line">${tf('hub_tip_' + k + '_line', fb[1])}</span>`
        + `<span class="hub-tip-step">${i + 1}/${tabs.length} ›</span>`;
      // Above its tab, kept on screen, the tail pointing at the tab's centre.
      tip.classList.remove('is-in');
      tip.style.left = '0px';
      const r = tabs[i].getBoundingClientRect();
      const w = tip.offsetWidth;
      const vw = html.clientWidth;
      const cx = r.left + r.width / 2;
      const left = Math.max(12, Math.min(vw - 12 - w, cx - w / 2));
      tip.style.left = `${left}px`;
      tip.style.bottom = `${window.innerHeight - r.top + 14}px`;
      tip.style.setProperty('--tail', `${Math.round(cx - left - 10)}px`);
      void tip.offsetWidth;   // restart the pop-in for each step
      tip.classList.add('is-in');
    };
    scrim.addEventListener('click', (e) => {
      if (e.target.closest('.hub-tour-skip')) { end(); return; }
      i += 1;
      if (i >= tabs.length) end(); else show();
    });
    window.addEventListener('keydown', onKey);
    show();
  }

  /** A tab tapped on the profile page's copy of the bar: open that screen here, once, only on the
   *  launcher (never over a game). Games needs nothing: the launcher is the Games tab. */
  _takeTabRequest() {
    let q = null;
    try {
      q = JSON.parse(sessionStorage.getItem(OPEN_TAB_KEY) || 'null');
      sessionStorage.removeItem(OPEN_TAB_KEY);
    } catch { return; }
    if (!q || !q.k || Date.now() - (+q.at || 0) > OPEN_TAB_MS || this.current || !this.el) return;
    if (q.k === 'challenges') this.openChallenges();
    else if (q.k === 'messages' && this.el.messages) this.el.messages.click();
    else if (q.k === 'leaderboard' && this.el.leaderboard) this.el.leaderboard.click();
    else if (q.k === 'admin' && isAdminDevice()) this.openAdmin();   // the profile page's Admin row (2026-11-26)
  }

  /** A count on one tab; a number in a pill (never hue alone), "9+" past nine. */
  _tabBadge(k, n) {
    this._tabCounts = { ...(this._tabCounts || {}), [k]: n | 0 };
    // Remembered for the profile page's copy of the bar (TABS_KEY), which reads no counts itself.
    try {
      const st = JSON.parse(sessionStorage.getItem(TABS_KEY) || '{}') || {};
      st.badges = { ...(st.badges || {}), [k]: n | 0 };
      sessionStorage.setItem(TABS_KEY, JSON.stringify(st));
    } catch { /* the profile page just shows no count */ }
    const el = this.root && this.root.querySelector(`[data-role="tab-badge-${k}"]`);
    if (!el) return;
    el.hidden = !(n > 0);
    el.textContent = n > 9 ? '9+' : (n > 0 ? String(n) : '');
  }

  // --- the Challenges screen (2026-10-05, js/challenges-ui.js) -------------------------------------
  /** The games on THIS player's launcher that have challenges: every registry entry with an
   *  `alerts` module (Connect 4 Hoops, Skeeball, Cup Pong, Darts). In registry order, named. */
  _challengeGames() {
    const shown = new Set((this.games || []).map((g) => g.id));
    return GAMES.filter((g) => typeof g.alerts === 'function' && shown.has(g.id))
      .map((g) => ({ id: g.id, name: titleText(g), test: !isGameLive(g.id, !g.devOnly) }));
  }

  /** "2 your turn" on the Challenges button: summed from each game's alerts module, off the rows
   *  its own check()/watch() already read. No read of its own. */
  _paintChallengeCount() {
    let n = 0;
    for (const g of this._challengeGames()) {
      const mod = this._alertMods && this._alertMods[g.id];
      try { if (mod && typeof mod.myTurnCount === 'function') n += mod.myTurnCount() | 0; } catch { /* that game adds nothing */ }
    }
    const el = this.root && this.root.querySelector('[data-role="challenges-count"]');
    if (!el) { this._tabBadge('challenges', n); return; }
    el.hidden = n <= 0;
    el.textContent = n > 0 ? t('hub_challenges_turns', { n }) : '';
    this._tabBadge('challenges', n);
    if (this.el && this.el.chbar) this.el.chbar.classList.toggle('is-turn', n > 0);
  }

  /** The live-room multiplayer games on THIS launcher (js/mp-records.js LIVE_GAMES), named. They
   *  sit in the Multiplayer screen's games grid beside the challenge games and open the game. */
  _liveGames() {
    const shown = new Set((this.games || []).map((g) => g.id));
    return GAMES.filter((g) => LIVE_MP_GAMES.has(g.id) && shown.has(g.id) && typeof g.alerts !== 'function')
      .map((g) => ({ id: g.id, name: titleText(g), test: !isGameLive(g.id, !g.devOnly) }));
  }

  /** The Multiplayer screen (2026-10-18; the Challenges screen before). Full screen; in the compact
   *  layout it sits under the tab bar, whose Multiplayer tab is lit while it is open. */
  openChallenges() {
    if (this.current) return;
    this._mpTabOn(true);
    return import('./challenges-ui.js')
      .then((m) => {
        this._mpMod = m;
        return m.openChallenges({
          games: this._challengeGames(),
          live: this._liveGames(),
          // Anything opened FROM this screen comes back TO it (Matt, 2026-11-07, screen recording:
          // Multiplayer, Play vs Joe, played, Hub, and he landed on the Games page).
          onOpen: (game, id) => this.openChallengeMatch(game, id, true),
          onChallenge: (game, them) => this.challengeIn(game, them, true),
          onLaunch: (game) => { if (!this.current) this.launch(game, { back: this._mpBack() }); },
          onClose: () => this._mpTabOn(false),
        });
      })
      .catch((err) => { this._mpTabOn(false); console.error('[hub] multiplayer screen failed to load', err); });
  }

  /** Load the Multiplayer screen and read its lists BEFORE the tap (2026-10-18). Matt: "Sometimes it
   *  takes two taps to switch from the games tab to the multiplayer tab. And sometimes it takes a
   *  while to display the multiplayer screen". Its modules are network-first and its lists a
   *  network read, so a tap used to wait on both with nothing on screen. Never while a game runs. */
  _primeMultiplayer() {
    if (this.current || (!this._challengeGames().length && !this._liveGames().length)) return;
    const ids = this._challengeGames().map((g) => g.id);
    import('./challenges-ui.js').then((m) => { if (!this.current && typeof m.prime === 'function') return m.prime(ids); }).catch(() => {});
    // THE GAME'S CODE TOO, for every game where it is this player's turn (2026-10-27): Play then
    // mounts from memory instead of walking the game's imports one by one. Code only, no data.
    for (const g of GAMES) {
      const mod = this._alertMods && this._alertMods[g.id];
      let n = 0;
      try { n = mod && typeof mod.myTurnCount === 'function' ? mod.myTurnCount() | 0 : 0; } catch { /* none */ }
      if (n > 0 && g.module && !(this._codePrimed || (this._codePrimed = new Set())).has(g.id)) {
        this._codePrimed.add(g.id);
        import(g.module).catch(() => this._codePrimed.delete(g.id));
      }
    }
  }

  /** The Leaderboard and Messages screens' code, fetched ONCE per load ahead of the tap (2026-10-18),
   *  like the Multiplayer screen above. Both are network-first, so a tap used to wait on the network
   *  before anything showed. Their data is read when they open (Messages opens on the inbox the badge
   *  already read; the Leaderboard on the last players/ read, js/stats-net.js). */
  _primeScreens() {
    if (this._screensPrimed || this.current) return;
    this._screensPrimed = true;
    import('./messages-ui.js').catch(() => {});
    import('./leaderboard-ui.js').catch(() => {});
  }

  _closeMultiplayer() {
    try { if (this._mpMod) this._mpMod.closeChallenges(); } catch { /* already gone */ }
  }

  /** Light the Multiplayer tab (yellow AND the underline bar) or hand it back to Games. */
  _mpTabOn(on) {
    const tabs = this.root && this.root.querySelector('[data-role="tabs"]');
    if (!tabs) return;
    for (const el of tabs.querySelectorAll('[data-tab]')) {
      const lit = on ? el.dataset.tab === 'challenges' : el.dataset.tab === 'games';
      el.classList.toggle('is-on', lit);
      if (lit) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    }
  }

  /** Straight into one match: the game's alerts module arms it, the game opens it on mount (the same
   *  handoff a tapped notification uses). A bubble for that very match is answered by this. */
  /** The return path for a game opened from the Multiplayer screen: leaving the game reopens it. */
  _mpBack() { return () => { if (!this.current) return this.openChallenges(); }; }

  async openChallengeMatch(gameId, matchId, fromMp = false) {
    if (this.current) return;
    const g = GAMES.find((x) => x.id === gameId);
    if (!g || typeof g.alerts !== 'function') return;
    try {
      const mod = await g.alerts();
      if (typeof mod.armOpen === 'function') mod.armOpen(matchId);
      const st = this._alertFor(gameId);
      if (st && st.alert.id === matchId) {
        if (st.alert.kind === 'over') {
          // The game's own result card is what acknowledges a result; just take the bubble down.
          this._gameAlerts = (this._gameAlerts || []).filter((x) => x !== st);
          this._paintGameAlert();
        } else this._dismissGameAlert(gameId);
      }
    } catch (err) { console.warn('[hub] could not arm the challenge', err); }
    if (!this.current) this.launch(gameId, fromMp ? { back: this._mpBack() } : undefined);
  }

  /** A new challenge to `them` in `gameId`: the game opens on its own challenge screen with that
   *  person already picked, so every rule and option stays the game's. */
  async challengeIn(gameId, them, fromMp = false) {
    if (this.current) return;
    const g = GAMES.find((x) => x.id === gameId);
    if (!g || typeof g.alerts !== 'function') return;
    try {
      const mod = await g.alerts();
      if (typeof mod.armChallenge === 'function') mod.armChallenge(them);
    } catch (err) { console.warn('[hub] could not arm the new challenge', err); }
    if (!this.current) this.launch(gameId, fromMp ? { back: this._mpBack() } : undefined);
  }

  /** A notification tapped with no hub open arrives as `?open=<game>`: take it once, then drop the
   *  parameter so a reload does not re-open the game. A tap that arrived as a message just before
   *  this page reloaded (see _queuePushOpen) is taken here too. */
  _openFromUrl() {
    let id = null; let extra = {};
    try {
      const u = new URL(location.href);
      id = u.searchParams.get('open');
      extra = { with: u.searchParams.get('with') || '', match: u.searchParams.get('match') || '',
        fresh: u.searchParams.get('fresh') === '1' ? '1' : '' };
      if (id) {
        u.searchParams.delete('open'); u.searchParams.delete('with'); u.searchParams.delete('match');
        u.searchParams.delete('fresh');
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
        this._queuePushOpen(id, extra);
      }
    } catch { /* no URL to read */ }
    const q = this._peekPushOpen();
    if (q) this._openPushedGame(q.id, q.extra);
  }

  // --- A TAPPED NOTIFICATION SURVIVES A RELOAD (2026-10-14) ----------------------------------------
  // Matt: "lately when i click a notification that it's my turn in whatever challenge i'm playing,
  // it brings me to the hub, but doesn't necessarily open the challenge." Tapping a notification
  // brings the app back to the front, which is also the moment `_onResume` notices a new build and
  // reloads the launcher onto it (several deploys a day, so most taps). The OPEN_GAME message was
  // handled in memory, so the reload threw it away. Now the tap is written to sessionStorage (which a
  // reload keeps) before anything else, read again on the next load, and cleared only once the
  // game has actually been launched. A tap older than PUSH_OPEN_MS is ignored, so a stale one can
  // never open a game by surprise later. A one-tap convenience, never player data.
  _queuePushOpen(id, extra = {}) {
    try {
      sessionStorage.setItem(PUSH_OPEN_KEY, JSON.stringify({ id: String(id || ''), at: Date.now(),
        extra: { with: String(extra.with || ''), name: String(extra.name || ''), match: String(extra.match || ''),
          fresh: extra.fresh ? '1' : '' } }));
    } catch { /* no sessionStorage: the in-memory path still runs */ }
  }
  _peekPushOpen() {
    try {
      const q = JSON.parse(sessionStorage.getItem(PUSH_OPEN_KEY) || 'null');
      if (q && q.id && Date.now() - (+q.at || 0) < PUSH_OPEN_MS) return q;
      sessionStorage.removeItem(PUSH_OPEN_KEY);
    } catch { /* nothing queued */ }
    return null;
  }
  _clearPushOpen() { try { sessionStorage.removeItem(PUSH_OPEN_KEY); } catch { /* fine */ } }

  /**
   * A TAPPED NOTIFICATION, onto its game (2026-09-23). Only from the launcher: a player in the
   * middle of another game is never pulled out of it - the bubble is waiting when they come back.
   * With the game already open, its own live watch has the new turn on the board.
   */
  async _openPushedGame(id, extra = {}) {
    // One at a time: the same tap can arrive twice (the message, and its queued copy read after
    // paint), and two launches racing would mount the game twice.
    if (this._pushOpening) return;
    this._pushOpening = true;
    try { await this._openPushedGameNow(id, extra); } finally { this._pushOpening = false; }
  }

  async _openPushedGameNow(id, extra = {}) {
    // "New sign in for <name>" (2026-11-15): the watch shows the popup; a tap only has to make sure it runs.
    if (id === 'signin') { this._clearPushOpen(); this._startSigninWatch(); return; }
    if (this.current) {
      this._clearPushOpen();
      // THE SAME GAME IS ALREADY OPEN (2026-10-14): hand it the match instead of doing nothing,
      // if the game knows how (`openArmed`, Flick Soccer first). Another game is never interrupted.
      const m = /^[A-Za-z0-9_-]{4,40}$/.test(String(extra.match || '')) ? String(extra.match) : '';
      const g0 = GAMES.find((x) => x.id === id);
      const mod0 = this.current.module;
      if (m && g0 && this.current.id === id && typeof g0.alerts === 'function' && mod0 && typeof mod0.openArmed === 'function') {
        try {
          const al = await g0.alerts();
          if (typeof al.armOpen === 'function' && this.current && this.current.id === id) { al.armOpen(m); mod0.openArmed(); }
        } catch (err) { console.warn('[hub] could not hand the notified match to the open game', err); }
      }
      return;
    }
    // (2026-09-24) Not every notification is a game: a message opens that conversation, a bug
    // report opens Matt's inbox. Same rule - only from the launcher, never over a game.
    if (id === 'messages') {
      this._clearPushOpen();
      const to = /^[A-Z2-9]{5}$/.test(String(extra.with || '')) ? extra.with : '';
      import('./messages-ui.js')
        .then((m) => m.openMessages(to ? { to, toName: String(extra.name || '') } : {}))
        .catch((err) => console.error('[hub] messages failed to load', err));
      return;
    }
    if (id === 'bugs') { this._clearPushOpen(); this.openBugInbox(); return; }
    // An integrity alert (2026-10-28, functions/integrity.js) opens the admin page, on an admin device only.
    if (id === 'admin') { this._clearPushOpen(); if (isAdminDevice()) this.openAdmin(); return; }
    const g = GAMES.find((x) => x.id === id);
    if (!g) { this._clearPushOpen(); return; }
    // A game released from the admin page is only on the launcher once the config has landed, and
    // on a cold start (the notification opened the app) it may not have yet. Wait for it, briefly.
    if (!this.games.some((x) => x.id === id)) {
      await new Promise((resolve) => {
        const stop = onAdminConfig(() => { stop(); clearTimeout(tm); setTimeout(resolve, 0); });
        const tm = setTimeout(() => { stop(); resolve(); }, 6000);
      });
      if (this.current || !this.games.some((x) => x.id === id)) { this._clearPushOpen(); return; }
    }
    // A GAME HUB MESSAGE'S PLAY BUTTON, arriving by URL from the profile page or after the reload
    // onto a new build (openGameFresh). Newest build first, then the game's newest files.
    if (extra.fresh) {
      if (await this._ensureNewestBuild()) return;      // reloading; the queued open survives it
      await this._warmGame(id);
      if (this.current) { this._clearPushOpen(); return; }
    }
    // STRAIGHT INTO THE MATCH THE NOTIFICATION IS ABOUT (2026-09-24), when it names one and the
    // game's alerts module can open a match directly (hoops4 `armOpen`). Before this a tap only
    // reached the match when a launcher bubble happened to be up for it; otherwise it landed on the
    // game's setup screen. Matt: "It should take me directly to that game."
    const match = /^[A-Za-z0-9_-]{4,40}$/.test(String(extra.match || '')) ? String(extra.match) : '';
    if (match && typeof g.alerts === 'function') {
      try {
        const mod = await g.alerts();
        if (typeof mod.armOpen === 'function' && !this.current) {
          mod.armOpen(match);
          // Any bubble for this game is answered by opening it, so it goes, like a bubble tap.
          const st = this._alertFor(id);
          if (st && st.alert.kind !== 'over') this._dismissGameAlert(id);
          // Cleared only once the game is MOUNTED: a reload while it downloads must still find it.
          await this._launchOverMp(id);
          if (this.current && this.current.id === id) this._clearPushOpen();
          return;
        }
      } catch (err) { console.warn('[hub] could not open the notified match', err); }
      if (this.current) return;
    }
    await this._checkGameAlerts();
    if (this.current) { this._clearPushOpen(); return; }
    const overMp = typeof g.alerts === 'function' || LIVE_MP_GAMES.has(id);
    if (this._alertFor(id)) await this._openAlertGame(id, overMp);
    else if (overMp) await this._launchOverMp(id);
    else await this.launch(id);
    this._clearPushOpen();
  }

  /**
   * A TAPPED NOTIFICATION OPENS THE GAME WITH THE MULTIPLAYER SCREEN BEHIND IT (2026-11-07, Matt: "it
   * should continue bringing you to the game like it's supposed to now. But the backdrop should be the
   * multiplayer screen"). Multiplayer shows while the game downloads, the game opens over it, and
   * leaving the game (Hub button or the phone's back gesture) lands on Multiplayer, not the launcher
   * (the leaderboard's own return path, _armReturn).
   */
  async _launchOverMp(id) {
    const g = GAMES.find((x) => x.id === id);
    if (!g || this.current) return;
    const back = this._mpBack();
    if (!this._challengeGames().length && !this._liveGames().length) { await this.launch(id); return; }
    // The screen's module first, so it is MOUNTED (synchronously, once imported) before the game
    // replaces it; its lists keep loading behind and are simply dropped when it closes.
    try { await import('./challenges-ui.js'); } catch { await this.launch(id); return; }
    if (this.current) return;
    this.openChallenges();
    if (g.module) { try { await import(g.module); } catch { /* launch() reports it */ } }
    await new Promise((r) => setTimeout(r, 0));
    if (this.current) return;
    this._closeMultiplayer();
    await this.launch(id, { back });
  }

  /** The grid cell holding a game's tile. A favourited game is drawn twice; the first is the
   *  favourites copy at the top of the page, which is the one worth pointing at. */
  _cellFor(id) {
    if (!this.el || !this.el.grid) return null;
    const card = this.el.grid.querySelector(`.hub-card[data-id="${id}"]`);
    return card ? card.closest('.hub-cell') : null;
  }

  /** Draw (or redraw) the speech bubble. Pure DOM - the decision was made in _checkGameAlerts. */
  /** The alert a game currently has on the launcher, or null. */
  _alertFor(id) {
    return (this._gameAlerts || []).find((x) => x.game === id && x.alert) || null;
  }

  /** The launcher's bubbles: a game waiting on the player (_paintTurnAlert) first; with none, new games
   *  (_paintNewDock). Same spot on the tab bar, never both. */
  _paintGameAlert() {
    this._paintTurnAlert();
    try { this._paintNewDock(); } catch (err) { console.warn('[hub] new-game bubble failed', err); }
  }

  _paintTurnAlert() {
    if (this.root) {
      for (const prev of this.root.querySelectorAll('.hub-alert, .hub-dock, .hub-turnmark')) prev.remove();
      for (const c of this.root.querySelectorAll('.hub-cell.is-turnring')) c.classList.remove('is-turnring');
    }
    const list = (this._gameAlerts || []).filter((x) => x && x.alert && this._cellFor(x.game));
    if (!list.length) return;
    if (this._dockTab()) { this._paintDock(list); return; }
    // TWO OR MORE: a small pill on each tile instead of one big bubble, so every game waiting on
    // the player is visible at once without covering the launcher. The tile under it opens the
    // game exactly as the pill does, so the pill does not have to carry the tap target alone.
    if (list.length > 1) {
      for (const state of list) {
        const a = state.alert;
        const pill = document.createElement('div');
        pill.className = `hub-alert is-mini is-${a.kind}`;
        pill.dataset.game = state.game;
        pill.setAttribute('role', 'status');
        pill.setAttribute('aria-live', 'polite');
        pill.textContent = a.kind === 'over' ? t('hub_alert_over_short') : t('hub_alert_your_turn');
        this._cellFor(state.game).appendChild(pill);
      }
      return;
    }
    const state = list[0];
    const cell = this._cellFor(state.game);
    const a = state.alert;
    // CROSSED SWORDS, DRAWN RATHER THAN TYPED. Matt's mockup used the ⚔️ emoji and he was clear
    // it is the idea, not the asset: "it doesn't have to be that specific swords image. You can
    // recreate something." Drawing it removes the one real risk an emoji carried - it is a font
    // glyph, so a device without a colour emoji font renders a tofu box in the middle of the
    // headline (which is exactly what happened in the headless browser this was checked in).
    // currentColor, so it takes the bubble's own ink on either variant.
    const swords = `<svg class="hub-alert-swords" viewBox="0 0 24 24" aria-hidden="true"
        fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
        <path d="M5 4 L16 16"/><path d="M19 4 L8 16"/>
        <path d="M14 19 L19 14"/><path d="M5 14 L10 19"/></svg>`;
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    // (2026-09-24) 'over': a match that ended while the player was away - "GAME OVER / You lost
    // vs <name>". Matt: "It should have a Game Over popup that says You Lost".
    const head = a.kind === 'over' ? `<span>${t('hub_alert_over_head')}</span>`
      : `${swords}<span>${t('hub_alert_head')}</span>${swords}`;
    const line = a.kind === 'over'
      ? t(a.result === 'won' ? 'hub_alert_won_vs' : a.result === 'lost' ? 'hub_alert_lost_vs' : 'hub_alert_draw_vs',
        { who: esc(a.name || t('hub_alert_someone')), me: esc(myName()) })
      : a.kind === 'challenge'
      ? t('hub_alert_challenged', { me: esc(myName()), who: a.name ? String(a.name).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : t('hub_alert_someone') })
      : this._turnLine(a.names);
    const el = document.createElement('div');
    // role=status + aria-live: this appears without the player doing anything, so it has to be
    // announced rather than just drawn.
    // WHICH WAY IT GROWS, measured rather than assumed. The bubble is wider than a tile, so it
    // has to grow toward the middle of the grid; and on the top row there is nothing above it to
    // grow into, so it flips underneath. Both are read off the real layout - a two-column grid
    // today, but nothing here hard-codes two columns or a row height.
    const grid = this.el.grid;
    const mid = cell.offsetLeft + cell.offsetWidth / 2;
    const rightHalf = mid > grid.clientWidth / 2;
    // The compact layout's 3-across grid has a MIDDLE column: neither edge has room for a bubble
    // wider than the tile, so it centres over the tile instead (css/hub.css, is-col-mid).
    const middle = Math.abs(mid - grid.clientWidth / 2) < cell.offsetWidth / 2;
    const noRoomAbove = cell.offsetTop < 120;
    el.className = `hub-alert is-${a.kind} ${middle ? 'is-col-mid' : rightHalf ? 'is-col-right' : 'is-col-left'}`
      + (noRoomAbove ? ' is-below' : '');
    el.dataset.game = state.game;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = `
      <button type="button" class="hub-alert-x" data-role="alert-dismiss"
              aria-label="${t('hub_alert_dismiss')}">&times;</button>
      <span class="hub-alert-head">${head}</span>
      <span class="hub-alert-line">${line}</span>
      ${a.count > 1 && a.kind !== 'over' ? `<span class="hub-alert-count">${t('hub_alert_more', { n: a.count })}</span>` : ''}`;
    cell.appendChild(el);
  }

  /**
   * THE BUBBLE ON THE MULTIPLAYER TAB (2026-11-07; admin devices first, then everyone the same day:
   * Matt, "Build it. Both. The new notification screen too.").
   * Matt: the one-game bubble was "too big and the top can cut it off and it blocks most of the game
   * it's for", the many-game pills "too small and get cut off"; then, of a full list on the launcher,
   * "that's what we have on the multiplayer tab, isn't it? So why duplicate it?" He picked mockup D
   * (docs/mockups/turn-alerts.html): each waiting tile gets a yellow ring + crossed swords (shape, not
   * hue alone), and ONE short bubble sits on the compact tab bar pointing at Multiplayer. It never
   * covers a tile's top or the screen's top; the full list stays on the Multiplayer screen.
   * Only in the compact layout with a Multiplayer tab; everywhere else the old bubble/pills.
   */
  _dockTab() {
    if (!this._compact || !this.root) return null;
    return this.root.querySelector('[data-role="tabs"] [data-tab="challenges"]');
  }

  // --- NEW GAMES BUBBLE (2026-11-13, Matt: "yes i want that. Make sure it opens the new game and won't break
  // anything"; docs/mockups/new-games/bubble.html). The your-turn bubble's look on the tab bar, no pointer:
  // "New game / <name>" (or "N new games / A, B +n"), for games inside their New window (js/new-badge.js, 7 days)
  // that this device has not opened or put away. Tap = open the newest one (as its tile would); X = put them all
  // away. A your-turn bubble always wins the spot. Seen-list `gamehub.newDock.v1` (a preference, per device).
  _newDockSeen() {
    try {
      const v = JSON.parse(localStorage.getItem(NEW_DOCK_KEY) || 'null');
      return v && v.seen && typeof v.seen === 'object' ? v.seen : {};
    } catch { return {}; }
  }
  /** Is this game one the bubble would show (released, inside its New window)? */
  _isNewDockGame(g) { return !!g && !g.comingSoon && !g.devOnly && isNewGame(g, Date.now(), gameLiveAt(g.id)); }
  _markNewSeen(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
    if (!list.length) return;
    const seen = this._newDockSeen();
    let changed = false;
    for (const id of list) if (!seen[id]) { seen[id] = Date.now(); changed = true; }
    if (!changed) return;
    try { localStorage.setItem(NEW_DOCK_KEY, JSON.stringify({ version: 3, seen })); } catch { /* a preference */ }
  }
  _newDockGames() {
    const seen = this._newDockSeen();
    const now = Date.now();
    return (this.games || [])
      .filter((g) => !seen[g.id] && this._isNewDockGame(g))
      .map((g) => ({ g, ms: sortMsOf(g, gameLiveAt(g.id)) || now }))
      .sort((a, b) => b.ms - a.ms || titleText(a.g).localeCompare(titleText(b.g)))
      .map((x) => x.g);
  }
  _paintNewDock() {
    if (!this.root) return;
    for (const prev of this.root.querySelectorAll('[data-role="new-dock"]')) prev.remove();
    const tabs = this.root.querySelector('[data-role="tabs"]');
    if (!this._compact || !tabs || this.current) return;
    if (this.root.querySelector('.hub-alert')) return;
    if (!hasName()) return;   // a new phone: the name gate comes first; render() paints this once it closes
    const list = this._newDockGames();
    if (!list.length) return;
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const name = (g) => esc(titleText(g) || '');
    const many = list.length > 1;
    const n = list.length;
    const l1 = many
      ? (t('hub_newdock_many', { n }) !== 'hub_newdock_many' ? t('hub_newdock_many', { n }) : `${n} new games`)
      : tf('hub_newdock_one', 'New game');
    const l2 = many ? `${name(list[0])}, ${name(list[1])}${n > 2 ? ` <b>+${n - 2}</b>` : ''}` : name(list[0]);
    const thumbs = list.slice(0, 3).map((g) => `<span class="hub-dock-th">${g.art || ''}</span>`).join('');
    const el = document.createElement('div');
    el.className = 'hub-dock is-new' + (many ? ' is-many' : '');
    el.dataset.role = 'new-dock';
    el.dataset.game = list[0].id;
    el.setAttribute('role', 'status');
    el.innerHTML = `<span class="hub-dock-thumbs">${thumbs}</span>
      <span class="hub-dock-tx"><span class="hub-dock-l1">${l1}</span><span class="hub-dock-l2">${l2}</span></span>
      <button type="button" class="hub-dock-x" data-role="new-dock-x" aria-label="${t('hub_alert_dismiss')}">&times;</button>`;
    // A your-turn / game-over bubble already there: this one sits ABOVE it, so both are seen (2026-11-13: with a game
    // always waiting on Matt, "the turn bubble wins the spot" meant he never saw the new game).
    // The desktop launcher (DESK_MQ) puts it in the sort row instead, off the tiles (Matt's mockup A).
    const deskHost = this._desk && this.root.querySelector('.hub-grid .hub-listhead:not(.hub-favhead)');
    const turn = tabs.querySelector('[data-role="alert-dock"]');
    if (deskHost) { el.classList.add('is-row'); deskHost.appendChild(el); }
    else {
      if (turn) { el.classList.add('is-stacked'); el.style.setProperty('--below', `${(turn.offsetHeight || 64) + 10}px`); }
      tabs.appendChild(el);
    }
    // Who has SEEN it (js/new-dock-log.js, mirrored to players/<id>/newDock): only once it is really on screen, never
    // while hidden by the name gate, the add-to-home-screen sheet, an overlay, another tab or a hidden app (CSS hides
    // the bubble then). Checked now and every second while this bubble is on the page (2026-11-13: a new phone's bubble
    // sat behind "Choose a name" and would have counted as seen).
    // "On screen" = 2 seconds in a row: the add-to-home-screen sheet opens 1.5 s after the launcher, over the bubble.
    const ids = list.map((g) => g.id);
    const onScreen = () => { try { return el.isConnected && document.visibilityState === 'visible' && getComputedStyle(el).display !== 'none'; } catch { return false; } };
    clearInterval(this._newDockSeenT);
    let run = 0;
    this._newDockSeenT = setInterval(() => {
      if (!el.isConnected) { clearInterval(this._newDockSeenT); return; }
      run = onScreen() ? run + 1 : 0;
      if (run >= 4) { clearInterval(this._newDockSeenT); try { noteNewDockShown(ids); } catch { /* a report */ } }
    }, 500);
  }
  /** Tap on the new-games bubble: X puts every game in it away; anywhere else opens the newest one exactly as
   *  its tile does (a launch-out game follows its link), and only that one is marked seen. */
  _onNewDockTap(e) {
    const dock = e.target.closest('[data-role="new-dock"]');
    if (!dock) return;
    if (e.target.closest('[data-role="new-dock-x"]')) {
      try { noteNewDockAction('closed', this._newDockGames().map((g) => g.id)); } catch { /* a report */ }
      this._markNewSeen(this._newDockGames().map((g) => g.id));
      this._paintNewDock();
      return;
    }
    const id = dock.dataset.game;
    try { noteNewDockAction('tapped', id); } catch { /* a report */ }
    this._markNewSeen(id);
    dock.remove();
    const g = (this.games || []).find((x) => x.id === id);
    if (!g) return;
    if (g.href) { window.location.href = g.href; return; }   // a launch-out game: what its tile's link does
    const card = this.root.querySelector(`.hub-card[data-id="${CSS.escape(id)}"]`);
    if (card) card.click();   // the tile's own path (a waiting alert, edit mode, coming soon all honoured)
    else this.launch(id);
  }

  _paintDock(list) {
    const mpTab = this._dockTab();
    const tabs = mpTab && mpTab.closest('[data-role="tabs"]');
    if (!tabs) return;
    const swords = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6"
        stroke-linecap="round"><path d="M5 4 L16 16"/><path d="M19 4 L8 16"/><path d="M14 19 L19 14"/><path d="M5 14 L10 19"/></svg>`;
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    for (const st of list) {
      const cell = this._cellFor(st.game);
      cell.classList.add('is-turnring');
      const art = cell.querySelector('.hub-card-art') || cell.querySelector('.hub-card') || cell;
      const mark = document.createElement('span');
      mark.className = 'hub-turnmark';
      mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = swords;
      art.appendChild(mark);
    }
    const me = esc(myName());
    const gameOf = (id) => GAMES.find((g) => g.id === id);
    let l1, l2;
    if (list.length === 1) {
      const a = list[0].alert;
      const game = esc(titleText(gameOf(list[0].game)) || '');
      const who = esc((Array.isArray(a.names) && a.names.find(Boolean)) || a.name || t('hub_alert_someone'));
      if (a.kind === 'over') {
        l1 = t('hub_alert_over_short');
        l2 = t(a.result === 'won' ? 'hub_alert_won_vs' : a.result === 'lost' ? 'hub_alert_lost_vs' : 'hub_alert_draw_vs', { who, me });
      } else if (a.kind === 'challenge') {
        l1 = t('hub_alert_challenged', { who, me });
        l2 = game;
      } else {
        const more = (a.count | 0) - 1;
        l1 = t('hub_dock_turn', { me });
        l2 = t('hub_dock_vs', { game, who }) + (more > 0 ? ` <b>+${more}</b>` : '');
      }
    } else {
      l1 = list.some((x) => x.alert.kind !== 'over') ? t('hub_dock_turn', { me }) : t('hub_alert_over_short');
      l2 = t('hub_dock_games', { n: list.length });
    }
    const thumbs = list.slice(0, 3).map((x) => `<span class="hub-dock-th">${(gameOf(x.game) || {}).art || ''}</span>`).join('');
    const el = document.createElement('div');
    el.className = 'hub-dock' + (list.length > 1 ? ' is-many' : '');
    el.dataset.role = 'alert-dock';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    // The tail points at the Multiplayer tab, measured, as a share of the bar's width (the tabs are
    // equal columns, so it stays right through a rotate without re-measuring).
    const w = tabs.clientWidth || 1;
    el.style.setProperty('--tail', String(((mpTab.offsetLeft + mpTab.offsetWidth / 2) / w) * 100));
    el.innerHTML = `<span class="hub-dock-thumbs">${thumbs}</span>
      <span class="hub-dock-tx"><span class="hub-dock-l1">${l1}</span><span class="hub-dock-l2">${l2}</span></span>
      <button type="button" class="hub-dock-x" data-role="dock-x" aria-label="${t('hub_alert_dismiss')}">&times;</button>`;
    tabs.appendChild(el);
  }

  /** The bubble on the tab bar: X puts every alert away; anywhere else opens Multiplayer (a lone
   *  Game Over opens its game, whose popup is what acknowledges it). Turns are marked seen on the way. */
  _onDockTap(e) {
    const list = (this._gameAlerts || []).filter((x) => x && x.alert);
    if (e.target.closest('[data-role="dock-x"]')) {
      for (const st of list) this._dismissGameAlert(st.game);
      this._paintGameAlert();
      return;
    }
    if (list.length === 1 && list[0].alert.kind === 'over') { this._openAlertGame(list[0].game); return; }
    for (const st of list) if (st.alert.kind !== 'over') this._dismissGameAlert(st.game);
    this.openChallenges();
  }

  /** "Your turn vs A", "vs A and B", "vs A, B and 2 more" - WHO is waiting, not just that
   *  somebody is (Matt, 2026-09-23). Falls back to the plain line when no names came with it. */
  _turnLine(names) {
    // Other players' names, going into innerHTML: escaped.
    const e = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const n = Array.isArray(names) ? names.filter(Boolean).map(e) : [];
    if (!n.length) return t('hub_alert_your_turn', { me: e(myName()) });
    const who = n.length === 1 ? n[0]
      : n.length === 2 ? t('hub_and', { a: n[0], b: n[1] })
        : t('hub_and', { a: n.slice(0, 2).join(', '), b: t('hub_n_more', { n: n.length - 2 }) });
    return t('hub_alert_your_turn_vs', { who, me: e(myName()) });
  }

  /** Tapping the bubble (or the tile it points at) arms the full-screen card and opens the game. */
  _openAlertGame(id, overMp = false) {
    const state = id ? this._alertFor(id) : (this._gameAlerts || [])[0];
    if (!state) return;
    try { state.mod.armCeremony(state.alert); } catch {}
    // A GAME OVER bubble is NOT acknowledged by tapping it: the game's own Game Over popup is what
    // the tap is for, and it marks the result seen. Acknowledging here would leave it nothing to show.
    if (state.alert.kind === 'over') {
      this._gameAlerts = (this._gameAlerts || []).filter((x) => x !== state);
      this._paintGameAlert();
    } else this._dismissGameAlert(state.game);
    if (overMp) return this._launchOverMp(state.game);
    this.launch(state.game);
  }

  /**
   * Put the bubble away: acknowledge the match AND take the element out of the DOM.
   *
   * IT ALWAYS REPAINTS. It used to take a `paint = false` on the open-the-game path, on the
   * reasoning that mounting a game was about to replace the view anyway. It does not:
   * `launch()` only HIDES the grid, and `showLauncher()` only un-hides it - neither re-renders,
   * so the bubble element was still sitting in its cell and came back into view on return. Matt:
   * "once I've clicked on the new challenge popup and gone into the matchup and played and stuff,
   * it should go away. I just did that and it stayed there even though it's not my turn."
   */
  _dismissGameAlert(id) {
    const state = id ? this._alertFor(id) : (this._gameAlerts || [])[0];
    if (!state) return;
    try {
      if (state.alert.kind === 'over' && typeof state.mod.markResultSeen === 'function') {
        state.mod.markResultSeen(state.alert.id);
      } else {
        const row = state.mod.rowFor(state.alert.id);
        state.mod.markSeen(state.alert.id, row ? row.updated : Date.now());
      }
    } catch {}
    this._gameAlerts = (this._gameAlerts || []).filter((x) => x !== state);
    this._paintGameAlert();
  }

  /** The theme toggle's face: sun/moon for the RESOLVED theme, plus an "A" badge when the
   *  stored mode is 'auto' (the icon alone can't tell auto-resolved-light from manual light). */
  _paintThemeToggle() {
    if (!this.el.theme) return;
    const mode = getTheme();
    const dark = resolvedTheme(mode) === 'dark';
    const modeLabel = mode === 'auto' ? t('hub_theme_auto') : dark ? t('hub_theme_dark') : t('hub_theme_light');
    this.el.theme.innerHTML = `<span class="hub-theme-icon" aria-hidden="true">${dark ? '🌙' : '☀️'}</span>`
      + (mode === 'auto' ? `<span class="hub-theme-badge" aria-hidden="true">A</span>` : '');
    this.el.theme.setAttribute('aria-label', t('hub_theme_toggle_aria', { mode: modeLabel }));
  }

  /** M3b: the sole surviving entry point into the retired challenge — a read-only
   *  keepsake (codes, boarding pass, flight, selfie) for the recipient or Matt. */
  async openKeepsake() {
    try {
      const prof = loadProfile();
      const m = await import('./challenge/keepsake.js');
      m.showKeepsake((prof && prof.name) || '');
    } catch (e) { console.error('Keepsake failed to load', e); }
  }

  // --- version pill: shows the running build; tap = update check + reload ----

  /**
   * PLAY, FROM A GAME HUB MESSAGE (2026-10-14, js/hub-messages.js). Matt: "It should make sure the
   * newest code/data is loaded, then open it." Three steps, each best-effort and bounded, so a bad
   * connection still ends in the game (on whatever this phone has) rather than on a spinner:
   *   1. The newest BUILD: ask the worker for an update and wait for it to take over; if it does,
   *      or this page is older than the worker, reload. The open is queued first (_queuePushOpen,
   *      `fresh`), so the next page carries on from step 2.
   *   2. The game's newest FILES: a just-updated worker fills its new cache in the background
   *      (warmRest), and until it reaches a game, that game's changed files are still answered from
   *      the previous build's cache. WARM_GAME fetches that one game's missing files first.
   *   3. Open it: the same path a tapped notification takes (launcher only, never over a game).
   * `beforeOpen` runs just before step 3 (Messages closes there, so the Play button says Loading
   * for the whole wait instead of leaving a bare launcher on screen).
   */
  async openGameFresh(id, { beforeOpen } = {}) {
    if (this.current || !GAMES.some((x) => x.id === id)) return;
    this._queuePushOpen(id, { fresh: '1' });
    if (await this._ensureNewestBuild()) return;
    await this._warmGame(id);
    if (typeof beforeOpen === 'function') { try { beforeOpen(); } catch { /* still open the game */ } }
    await this._openPushedGame(id);
  }

  /** Get this page onto the newest deployed build. Resolves true when a reload is under way (the
   *  caller stops), false when this page is already newest or nothing more can be learned (offline,
   *  no worker, or a build that did not land within `ms`). */
  async _ensureNewestBuild(ms = 20000) {
    if (!('serviceWorker' in navigator) || this._destroyed) return false;
    if (this._reloaded) return true;
    const landed = this._awaitNewBuild(ms);     // armed BEFORE asking, as in _forceUpdate
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
    } catch { /* offline: the version check below decides */ }
    let [running, latest] = await Promise.all([this._runningVersion(), this._latestVersion()]);
    if (running && latest && latest !== running) {
      if (await landed) running = await this._runningVersion();
      else console.warn(`[hub] ${latest} did not take over in time; opening on ${running}`);
    }
    // The WORKER being newest is not enough; the page must be too (see _forceUpdate).
    if (running && this._loadedVersion && running !== this._loadedVersion) {
      noteLifecycle(`play: page on ${this._loadedVersion}, worker on ${running}; reloading first`);
      this._applyUpdate();
      return true;
    }
    return false;
  }

  /** Ask the worker to fetch one game's files into the current cache now (sw.js WARM_GAME).
   *  Resolves when done or after `ms`; never throws. A launch-out game has nothing to warm. */
  _warmGame(id, ms = 8000) {
    const g = GAMES.find((x) => x.id === id);
    const m = g && /^\.\.\/([a-z0-9-]+)\//.exec(String(g.module || ''));
    const ctrl = typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!m || !ctrl) return Promise.resolve(false);
    return new Promise((resolve) => {
      try {
        const ch = new MessageChannel();
        const t = setTimeout(() => resolve(false), ms);
        ch.port1.onmessage = (e) => {
          clearTimeout(t);
          const r = (e && e.data) || {};
          if (r.failed) console.warn(`[hub] ${r.failed} of ${id}'s files could not be refreshed (offline?)`);
          resolve(!!r.ok);
        };
        ctrl.postMessage({ type: 'WARM_GAME', dir: m[1] }, [ch.port2]);
      } catch { resolve(false); }
    });
  }

  /** THE APP UPDATES ITSELF, AND THE CHIP TELLS THE TRUTH ABOUT IT (2026-09-01).
   *
   *  THE BUG THIS FIXES. Matt filmed a chip reading "v551 -> v552" that never resolved; tapping it
   *  flashed "Checking..." and came straight back to the same arrow, and only force-quitting the
   *  app cleared it. Nothing was broken: the device had ALREADY updated itself to v552. Measured in
   *  a real browser against a real deploy - the controller swapped at t+8s, `controllerchange`
   *  fired, and the chip went on reading "v551 -> v552" for ever - because _initVersionPill ran
   *  once at load and NOTHING in this file subscribed to the service worker's lifecycle. The chip
   *  was reporting a moment that had passed.
   *
   *  Root CLAUDE.md's older diagnostic (a stuck arrow means the shell install failed) was ruled out
   *  before this was written: every one of the deployed SHELL entries answered 200.
   *
   *  So: subscribe. `controllerchange` is the browser telling us the new build is in charge, and it
   *  was already firing - we simply were not listening. */
  _watchForUpdates() {
    if (!('serviceWorker' in navigator)) return;
    // The version this PAGE is running. A reload is only ever worth doing when the worker actually
    // moves off it - see _onNewBuildActive.
    this._loadedVersion = null;
    this._runningVersion().then((v) => { this._loadedVersion = v; noteLifecycle(`load: ${v || 'no worker'}`); });
    this._freshUntil = this._isFreshOpen() ? Date.now() + FRESH_MS : 0;

    this._onController = () => this._onNewBuildActive();
    navigator.serviceWorker.addEventListener('controllerchange', this._onController);

    // AND RE-CHECK ON RESUME (2026-09-12). `controllerchange` only reaches a page that is RUNNING.
    // An installed app on iOS is suspended the moment it is backgrounded, so the swap to a new
    // build routinely happens with this listener asleep: the app comes back holding the old
    // modules, under the new worker, with no event left to tell it. That is how Matt's launcher
    // kept drawing the old golf tile while the chip honestly read v815. _onNewBuildActive carries
    // every guard this needs (page must have loaded under a worker, the version must actually have
    // MOVED, once per page, never over a mounted game), so resume just calls it again.
    this._onResume = (e) => {
      if (document.visibilityState !== 'visible') { this._noteHidden(); return; }
      this._noteBack();   // back after AWAY_MS: a fresh open (the visibility handler asks for a build)
      this._onNewBuildActive();
      this._takeTabRequest();   // back from the profile page's tab bar (a back-forward-cache restore)
      if (e && e.type === 'pageshow' && e.persisted) this._takeLbReturn(true);   // back from a launch-out game
    };
    document.addEventListener('visibilitychange', this._onResume);
    // pageshow fires for a back-forward-cache restore, which visibilitychange does not cover.
    window.addEventListener('pageshow', this._onResume);

    navigator.serviceWorker.getRegistration().then((reg) => {
      if (!reg || this._destroyed) return;
      this._reg = reg;
      // A new build is DOWNLOADING. Say "Updating..." rather than the old "v551 -> v552" arrow:
      // that arrow read as "you are stuck, do something", which was never true - skipWaiting()
      // means the app is already updating itself, unprompted, and will be done in seconds.
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w || this._destroyed) return;
        noteLifecycle('new build found, installing');
        if (!this._holdUpdates() || this._inFreshWindow() || this._mustTake()) this._paintUpdating();
        w.addEventListener('statechange', () => {
          if (w.state === 'redundant') { noteLifecycle('install FAILED (worker went redundant)'); this._initVersionPill(); }
        });
      });
    }).catch(() => { /* no registration is not an error worth surfacing */ });
  }

  /** Ask the service worker registration whether there is a newer build, at most every
   *  `UPDATE_ASK_MS`. Fire-and-forget: the answer arrives as `controllerchange`, which is already
   *  wired. Throttled because `visibilitychange` fires on every app switch, and a network request
   *  per switch is a cost with no benefit - a build is minutes old at worst either way. */
  _checkForNewBuild() {
    if (!('serviceWorker' in navigator) || this._destroyed) return;
    const now = Date.now();
    if (this._lastUpdateAsk && now - this._lastUpdateAsk < UPDATE_ASK_MS) return;
    this._lastUpdateAsk = now;
    navigator.serviceWorker.getRegistration()
      .then((reg) => { if (reg && !this._destroyed) return reg.update(); })
      .catch(() => { /* offline, or no registration: nothing to say */ });
  }

  /** The new build has taken control of this page. */
  async _onNewBuildActive() {
    if (this._destroyed) return;
    const running = await this._runningVersion();
    noteLifecycle(`update took over: ${running || 'unknown'}`);
    this._initVersionPill();          // the chip is now honest again, whatever we do next

    // GUARD 1: THE PAGE MUST HAVE LOADED UNDER A WORKER AT ALL. On a first-ever visit (or after
    // clearing site data) there is no controller, the very first worker installs and claims, and
    // controllerchange fires - but nothing about this page is stale, it came straight off the
    // network. Reloading there would give every new player a pointless flash on their first open.
    if (!this._loadedVersion) return;
    // GUARD 2: only ever act on a version that actually MOVED. Reloading because
    // `latest !== running` is what the old tap handler did, and it is wrong: that condition is
    // true precisely while the new worker is still installing, so the reload changed nothing and
    // came back to the same stale screen. A half-deployed state (version.json and the worker's
    // CACHE disagreeing) must be allowed to sit there looking stale rather than reload for ever.
    if (!running || running === this._loadedVersion) return;
    // GUARD 3: once per page. Belt and braces against any loop the above does not cover.
    if (this._reloaded) return;
    // GUARD 4 (2026-10-22): a player's phone keeps this page's build until a fresh open. The pill
    // shows "old → new" and a tap takes it (_forceUpdate).
    if (this._holdUpdates() && !this._inFreshWindow() && !this._mustTake()) {
      noteLifecycle(`new build ${running} ready; this page stays on ${this._loadedVersion} until a fresh open`);
      return;
    }

    // NEVER INTERRUPT A GAME (Matt's call, 2026-09-01: refresh silently, "but ONLY on the launcher,
    // never while a game is open or mid-rack"). `this.current` is the same gate _adminUnsub uses
    // for the same reason. The flag is picked up by showLauncher when they come back.
    if (this.current) { this._updateWaiting = true; noteLifecycle('holding the refresh: a game is open'); return; }
    this._applyUpdate();
  }

  /** True when this phone keeps its page's build until a fresh open (everyone but admin devices and
   *  dev profiles). `window.__GH_UPDATE_POLICY__` ('now' | 'hold') is for tools/test-sw-update.mjs. */
  _holdUpdates() {
    const forced = typeof window !== 'undefined' && window.__GH_UPDATE_POLICY__;
    if (forced) return forced === 'hold';
    if (isAdminDevice()) return false;
    try { const p = loadProfile(); if (p && isDevProfile(p.name)) return false; } catch { /* hold */ }
    return true;
  }

  _inFreshWindow() { return Date.now() <= (this._freshUntil || 0); }

  /** An IMPORTANT build (sw.js IMPORTANT_SINCE, 2026-10-22): this page loaded a build older than it,
   *  so the hold does not apply and the launcher takes the new build at its next visit. */
  _mustTake() {
    const num = (v) => Number((/v(\d+)/.exec(v || '') || [])[1] || 0);
    const since = this._importantSince || 0;
    return since > 0 && num(this._loadedVersion) > 0 && num(this._loadedVersion) < since;
  }

  /** True when the worker runs a newer build than the one this page loaded under. */
  async _pageBehind() {
    if (this._reloaded || !this._loadedVersion) return false;
    const running = await this._runningVersion();
    return !!(running && running !== this._loadedVersion);
  }

  /** Is this page load a fresh open of the app? Yes for a new session (sessionStorage is empty when
   *  the app is launched) or one hidden for AWAY_MS (a long launch-out game, say). A reload, or a trip
   *  to the profile page and back, is not. Without sessionStorage every load counts as fresh. */
  _isFreshOpen() {
    let fresh = true;
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      if (s) fresh = !!(s.hiddenAt && Date.now() - s.hiddenAt >= AWAY_MS);
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ at: Date.now() }));
    } catch { /* fresh */ }
    return fresh;
  }

  _noteHidden() {
    this._hiddenAt = Date.now();
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ at: this._hiddenAt, hiddenAt: this._hiddenAt })); } catch { /* memory only */ }
  }

  /** The app is visible again; after AWAY_MS away a fresh-open window starts. */
  _noteBack() {
    const away = !!(this._hiddenAt && Date.now() - this._hiddenAt >= AWAY_MS);
    this._hiddenAt = 0;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ at: Date.now() })); } catch { /* memory only */ }
    if (away) this._freshUntil = Date.now() + FRESH_MS;
  }

  /** Reload onto the new build. Only ever called with the new worker already in charge. */
  _applyUpdate() {
    if (this._destroyed || this._reloaded || this.current) return;
    this._reloaded = true;
    // A notification tap and a new build often arrive TOGETHER (both on resume). Give the tap a
    // moment to open its game first; if it did, the refresh waits for the launcher like any other
    // (showLauncher takes _updateWaiting). Either way the tap is also queued (_queuePushOpen), so a
    // reload that does go ahead hands it to the next page.
    setTimeout(() => {
      if (this._destroyed) return;
      if (this.current) { this._reloaded = false; this._updateWaiting = true; noteLifecycle('holding the refresh: a game opened'); return; }
      noteLifecycle('refreshing onto the new build');
      location.reload();
    }, PUSH_GRACE_MS);
  }

  /** 'game-hub-v108' -> 'v108' (null passes through). */
  _shortVersion(cache) {
    const m = /game-hub-(v\d+)/.exec(cache || '');
    return m ? m[1] : null;
  }

  /** Tell the service worker which games this launcher shows (2026-10-14). sw.js warms an
   *  admin-only game's files (its generated HELD_BACK list) only onto a phone whose launcher shows
   *  that game, so a release from the admin page warms on the phones it reaches with no commit.
   *  Sent only when the list changes; posted to the ACTIVE worker, so it works before this page is
   *  controlled (first install). Silent on failure: the cost is a game fetched on first open. */
  _tellWorkerShown(ids) {
    const key = ids.slice().sort().join(',');
    if (key === this._shownSent) return;
    this._shownSent = key;
    try {
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker.ready
        .then((reg) => { if (reg.active) reg.active.postMessage({ type: 'SHOWN_GAMES', ids }); })
        .catch(() => {});
    } catch { /* no worker: nothing is warmed anyway */ }
  }

  /** Tell the service worker which admin-only games are switched LIVE on the admin page (2026-10-26).
   *  sw.js serves those from its cache at once (they used to wait on the network on every open, ~4 s
   *  for Darts) and refreshes all their files behind, so the switch alone makes them fast. Sent on
   *  the first launcher paint of each page load (that is the refresh) and whenever the list changes. */
  _tellWorkerLive(ids) {
    const key = ids.slice().sort().join(',');
    if (key === this._liveSent) return;
    this._liveSent = key;
    try {
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker.ready
        .then((reg) => { if (reg.active) reg.active.postMessage({ type: 'LIVE_HELD', ids }); })
        .catch(() => {});
    } catch { /* no worker: nothing to tell */ }
  }

  /** Ask the ACTIVE service worker which cache version it runs. Null when unknown. */
  _runningVersion() {
    return new Promise((resolve) => {
      try {
        const ctrl = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (!ctrl) { resolve(null); return; }
        const ch = new MessageChannel();
        const t = setTimeout(() => resolve(null), 1500);
        ch.port1.onmessage = (e) => {
          clearTimeout(t);
          // The worker's IMPORTANT_SINCE rides along (sw.js): remembered for _mustTake.
          const imp = Number(e.data && e.data.important);
          if (Number.isFinite(imp) && imp > 0) this._importantSince = imp;
          resolve(this._shortVersion(e.data && e.data.cache));
        };
        ctrl.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
      } catch { resolve(null); }
    });
  }

  /** Read the DEPLOYED version from the network. Null offline.
   *
   *  Reads version.json, not sw.js (2026-09-01). This ran on every launch and pulled the whole
   *  52 KB worker to read one string out of it - on top of the browser's own update check of the
   *  same file - and then parsed all of it on the main thread. version.json is generated from
   *  CACHE by validate-sw-assets.mjs and is deliberately NOT in sw.js's ASSETS, so it can never be
   *  answered from the cache; a cached answer here would pin the pill on "up to date" for ever. */
  async _latestVersion() {
    try {
      const res = await fetch('version.json', { cache: 'no-store' });
      if (!res.ok) return null;
      const { cache } = await res.json();
      return this._shortVersion(cache || '');
    } catch { return null; }
  }

  /** Fill the pill: running version, plus "-> vN" styling when a newer build is deployed. */
  async _initVersionPill() {
    try {
      const el = this.el.version;
      if (!el) return;
      const [running, latest] = await Promise.all([this._runningVersion(), this._latestVersion()]);
      const cur = running || latest;
      if (!cur) return;   // no service worker and offline: nothing truthful to show
      el.hidden = false;
      // This PAGE may be older than the worker (a player's phone keeps its build until a fresh open).
      const page = this._loadedVersion;
      const newest = latest || running;
      if (page && newest && page !== newest) {
        el.textContent = `${page} → ${newest}`;
        el.classList.add('is-stale');
        el.setAttribute('aria-label', t('hub_version_update_aria', { latest: newest }));
      } else if (running && latest && latest !== running) {
        el.textContent = `${running} → ${latest}`;
        el.classList.add('is-stale');
        el.setAttribute('aria-label', t('hub_version_update_aria', { latest }));
      } else {
        el.textContent = cur;
        el.setAttribute('aria-label', t('hub_version_current_aria', { cur }));
      }
    } catch { /* never break the hub */ }
  }

  /** A new build is downloading right now. Quiet and honest: it will finish by itself. */
  _paintUpdating() {
    const el = this.el.version;
    // Leave a pill that _initVersionPill deliberately never showed (no worker AND offline) hidden -
    // it has nothing truthful to say, and this is not the moment to start.
    if (!el || el.disabled || el.hidden) return;
    el.classList.add('is-stale');
    el.textContent = t('hub_version_updating');
    el.setAttribute('aria-label', t('hub_version_updating'));
  }

  /** Wait for the new worker to actually TAKE OVER this page. Resolves true on controllerchange,
   *  false on timeout. This is the wait the old tap handler did not do - see _forceUpdate. */
  _awaitNewBuild(ms) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        navigator.serviceWorker.removeEventListener('controllerchange', on);
        clearTimeout(timer);
        resolve(v);
      };
      const on = () => finish(true);
      const timer = setTimeout(() => finish(false), ms);
      try { navigator.serviceWorker.addEventListener('controllerchange', on); }
      catch { finish(false); }
    });
  }

  /** Tap = check for an update, and WAIT for it rather than guessing (2026-09-01).
   *
   *  THE BUG THIS FIXES. This used to `await reg.update()` and then immediately read the running
   *  version. `reg.update()` resolves when the registration job completes - NOT when the new worker
   *  has installed, activated or claimed - so the read reliably still saw the OLD worker, concluded
   *  "stale", and called location.reload(). That is the one reload that cannot help: the new build
   *  is mid-install, so the page comes back and paints the same stale chip. On Matt's recording
   *  that round trip took 300 ms and he went to the app switcher.
   *
   *  Now the reload only ever happens AFTER the new worker is genuinely in charge, which is the
   *  only moment a reload does anything. If it has not landed inside the window we say so plainly
   *  and leave _watchForUpdates armed, so the silent path finishes the job on its own. */
  async _forceUpdate() {
    const el = this.el.version;
    if (!el || el.disabled) return;
    const prevText = el.textContent;
    const prevAria = el.getAttribute('aria-label') || '';
    const prevStale = el.classList.contains('is-stale');
    const restore = () => {
      el.textContent = prevText;
      el.setAttribute('aria-label', prevAria);
      el.classList.toggle('is-stale', prevStale);
      el.disabled = false;
    };
    el.disabled = true;
    el.textContent = t('hub_version_checking');
    el.setAttribute('aria-label', t('hub_version_checking'));

    // ARM THE WAIT BEFORE ASKING. A worker that installs fast can claim the page while update() is
    // still settling, and a listener added afterwards would miss the event and report a false
    // timeout on a device that had in fact just updated.
    const landed = this._awaitNewBuild(20000);
    let reg = null;
    try {
      reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
    } catch { /* fall through: the version check below is still worth doing */ }

    const [running, latest] = await Promise.all([this._runningVersion(), this._latestVersion()]);
    if (!running && !latest) { restore(); return; }   // offline: nothing truthful learned

    // Already on the newest build - which, since this bug, is usually the real answer.
    if (running && latest && running === latest) {
      // ...BUT THE WORKER BEING CURRENT DOES NOT MEAN THIS PAGE IS (2026-09-12). Matt, on the
      // launcher still drawing the OLD golf tile with the chip reading v815: "Tapping the pill is
      // already supposed to force the refetch from new cache. why isn't it working". It wasn't:
      // this branch reported "up to date" and returned, because it only ever compared the WORKER
      // against version.json. Neither of those is the page. A page loads its modules once, under
      // whatever worker was in charge AT THAT MOMENT, and keeps them for its whole life - so when
      // the swap happens after the load, the controller moves to the new build and the DOM stays
      // on the old one. _onNewBuildActive is what normally reloads in that window, but it fires on
      // a live `controllerchange` and an installed app on iOS is SUSPENDED while backgrounded, so
      // the event can land with nothing listening. Nothing then re-checked on resume, and the one
      // control a standalone PWA has - this pill - was the one thing that refused to look.
      //
      // _loadedVersion (set in _watchForUpdates) is the version THIS PAGE loaded under. If it has
      // moved, the page is stale however current the worker is, and the tap does what the person
      // tapping it means: get me the new build. This cannot reintroduce the 2026-09-01 reload loop
      // - that came from reading the controller mid-install and calling a still-installing worker
      // "stale"; this compares two settled facts and reloads at most once (_applyUpdate's own
      // _reloaded latch, plus the reload itself re-reads _loadedVersion from the new controller).
      if (this._loadedVersion && running !== this._loadedVersion) {
        noteLifecycle(`tap: worker ${running} is current but this page loaded on ${this._loadedVersion}`);
        el.textContent = t('hub_version_updating');
        el.setAttribute('aria-label', t('hub_version_updating'));
        el.disabled = false;
        this._applyUpdate();
        return;
      }
      el.classList.remove('is-stale');
      el.textContent = t('hub_version_up_to_date');
      el.setAttribute('aria-label', t('hub_version_up_to_date'));
      setTimeout(() => { if (!this._destroyed) this._initVersionPill(); el.disabled = false; }, 2000);
      return;
    }

    // A newer build exists. It is installing (or about to); wait for it to take over.
    el.textContent = t('hub_version_updating');
    el.setAttribute('aria-label', t('hub_version_updating'));
    if (await landed) {
      // _onNewBuildActive already repainted, and reloads unless a game is open. Reloading here as
      // well would be a second reload for one update.
      el.disabled = false;
      this._applyUpdate();
      return;
    }
    // Not yet. Say so instead of reloading into the same screen; the watcher above will finish it.
    noteLifecycle('tap: new build not active within 20s, leaving the watcher armed');
    el.textContent = t('hub_version_still_updating');
    el.setAttribute('aria-label', t('hub_version_still_updating'));
    el.disabled = false;
  }

  /** A device with no profile name cannot record plays under an identity, so gate it: pick a name,
   *  or link an existing player code. Nothing is lost either way - games already recorded on this
   *  device join that player the moment the name or code lands.
   *
   *  The gate itself moved to js/name-gate.js (2026-07-31) so the standalone game pages, which had
   *  no gate at all and are exactly where the leaderboard's "Unnamed player" rows came from, run the
   *  SAME one. This method is now just the hub's call site; `requireName()` is a no-op when a name
   *  already exists, and idempotent, so calling it from every render() is safe. */
  initFirstRun() {
    if (hasName()) return;
    // Only a device with no name ever loads the gate, which is why this import is here and not at
    // the top of the file - see the import block's note.
    import('./name-gate.js')
      .then((m) => m.requireName())
      .then(() => { this.render(); this._syncStats(); this._maybeAnnounce(); })
      .catch((err) => console.error('[hub] the name gate could not load', err));
  }

  /** The language toggle's face: ONE state at a time (the active language), Matt's flag-knob
   *  design (2026-07-23) rendered as inline SVG — no image asset, crisp at any DPI, precached
   *  for free inside hub.js. En = navy pill, US-flag knob left, "En" right; Es = golden pill,
   *  "Es" left, Spain-flag knob right. The aria-label names the ACTION in the language the
   *  switch leads to — the person who needs Spanish must be able to read the control. */
  _paintLangToggle() {
    if (!this.el.lang) return;
    const en = getLang() === 'en';
    this.el.lang.setAttribute('aria-label', en ? 'Cambiar a español' : 'Switch to English');
    this.el.lang.innerHTML = en
      ? `<svg viewBox="0 0 64 30" aria-hidden="true">
          <rect width="64" height="30" rx="15" fill="#23408e"/>
          <clipPath id="hub-lt-us"><circle cx="15" cy="15" r="12"/></clipPath>
          <g clip-path="url(#hub-lt-us)">
            <rect x="3" y="3" width="24" height="24" fill="#ffffff"/>
            <g fill="#bf1f30">
              <rect x="3" y="3" width="24" height="1.85"/><rect x="3" y="6.69" width="24" height="1.85"/>
              <rect x="3" y="10.38" width="24" height="1.85"/><rect x="3" y="14.08" width="24" height="1.85"/>
              <rect x="3" y="17.77" width="24" height="1.85"/><rect x="3" y="21.46" width="24" height="1.85"/>
              <rect x="3" y="25.15" width="24" height="1.85"/>
            </g>
            <rect x="3" y="3" width="10.6" height="9.95" fill="#26418f"/>
            <g fill="#ffffff">
              <circle cx="5.6" cy="5.4" r="0.7"/><circle cx="8.4" cy="5.4" r="0.7"/><circle cx="11.2" cy="5.4" r="0.7"/>
              <circle cx="7" cy="7.9" r="0.7"/><circle cx="9.8" cy="7.9" r="0.7"/>
              <circle cx="5.6" cy="10.4" r="0.7"/><circle cx="8.4" cy="10.4" r="0.7"/><circle cx="11.2" cy="10.4" r="0.7"/>
            </g>
          </g>
          <circle cx="15" cy="15" r="12" fill="none" stroke="rgba(0,0,0,0.25)" stroke-width="1"/>
          <text x="43" y="20.5" fill="#e9edf7" font-family="system-ui, sans-serif" font-weight="800" font-size="15" text-anchor="middle">En</text>
        </svg>`
      : `<svg viewBox="0 0 64 30" aria-hidden="true">
          <rect width="64" height="30" rx="15" fill="#f2c500"/>
          <text x="21" y="20.5" fill="#6f5d10" font-family="system-ui, sans-serif" font-weight="800" font-size="15" text-anchor="middle">Es</text>
          <clipPath id="hub-lt-es"><circle cx="49" cy="15" r="12"/></clipPath>
          <g clip-path="url(#hub-lt-es)">
            <rect x="37" y="3" width="24" height="6" fill="#c60b1e"/>
            <rect x="37" y="9" width="24" height="12" fill="#ffc400"/>
            <rect x="37" y="21" width="24" height="6" fill="#c60b1e"/>
            <rect x="42.5" y="11.4" width="3.6" height="7.2" rx="1" fill="#c60b1e"/>
            <rect x="43.6" y="13" width="1.4" height="2.4" fill="#ffc400"/>
          </g>
          <circle cx="49" cy="15" r="12" fill="none" stroke="rgba(0,0,0,0.25)" stroke-width="1"/>
        </svg>`;
  }

  cardHTML(g, favGroup) {
    // Landscape tile: full-bleed art with the title outlined directly over it (no scrim).
    // The blurb moves to the accessible label (it is no longer shown on the tile face).
    // Tags sit top-left in one flex row (.hub-tags) so a devOnly game that is ALSO inside its
    // New window shows both pills side by side instead of one landing on top of the other.
    // The second argument is what lets a game released from the ADMIN PAGE wear the pill: it has
    // no `released` date in the registry (there was no commit), so the config's own stamp stands
    // in for one. See releaseMsOf() in js/new-badge.js.
    const isNew = isNewGame(g, Date.now(), gameLiveAt(g.id));
    const tags = [];
    if (g.comingSoon) tags.push(`<span class="hub-soon-tag">${t('hub_soon_tag')}</span>`);
    // The Test pill follows the RESOLVED state, not the registry line: a game Matt has pulled back
    // from the admin page is in testing whatever js/hub.js says, and one he has released is not.
    else if (!isGameLive(g.id, !g.devOnly)) tags.push(`<span class="hub-soon-tag">${t('hub_test_tag')}</span>`);
    if (isNew) tags.push(`<span class="hub-new-tag">${t('hub_new_tag')}</span>`);
    const inner = `
        <span class="hub-card-art">${g.art}</span>
        <span class="hub-card-label">${titleText(g)}</span>
        ${tags.length ? `<span class="hub-tags" aria-hidden="true">${tags.join('')}</span>` : ''}`;
    const blurb = blurbText(g.blurb);
    // aria-label replaces the tile's contents for a screen reader, so the New pill has to be
    // said HERE or it isn't said at all - hence aria-hidden on the visual pill above.
    const aria = [isNew ? t('hub_new_aria') : '', titleText(g), blurb].filter(Boolean).join('. ');
    // Launch-out games are real links (new-tab / middle-click / a11y); in-hub
    // modules are buttons that mount into the content area. data-fav-group marks every tile
    // in the favorites group so the click delegate can suppress navigation during edit mode.
    const card = g.href
      ? `<a class="hub-card" href="${g.href}" data-fav-group="${!!favGroup}" style="--card-accent:${g.accent}" aria-label="${aria}">${inner}</a>`
      : `<button type="button" class="hub-card${g.comingSoon ? ' is-soon' : ''}"
              data-id="${g.id}" data-coming-soon="${!!g.comingSoon}" data-fav-group="${!!favGroup}"
              style="--card-accent:${g.accent}" aria-label="${aria}" ${g.comingSoon ? 'aria-disabled="true"' : ''}>${inner}</button>`;
    // A <button> can't nest inside a <button> or <a>, so the heart (or, in favorites edit
    // mode, the move arrows) is a SIBLING inside a positioned .hub-cell wrapper, not a child
    // of .hub-card - see .hub-cell/.hub-fav in hub.css.
    const favored = this._favIds.has(g.id);
    let overlay;
    if (favGroup && this._compact && this._favEdit) {
      // COMPACT edit mode: move left / move right and a filled heart (tap = remove). Outside edit
      // mode a compact favorite keeps its heart like everywhere else (Matt, 2026-10-26: "Put the
      // heart back on favorited games. I never wanted that to go away").
      {
        const idx = this._favOrder.indexOf(g.id);
        overlay = `
        <span class="hub-fav-tools">
          <button type="button" class="hub-fav-move" data-fav-id="${g.id}" data-dir="up" ${idx <= 0 ? 'disabled' : ''}
                  aria-label="${tf('hub_fav_move_left', `Move ${titleText(g)} left`, { title: titleText(g) })}">‹</button>
          <button type="button" class="hub-fav is-fav" data-fav-id="${g.id}" aria-pressed="true"
                  aria-label="${t('hub_fav_remove', { title: titleText(g) })}">♥</button>
          <button type="button" class="hub-fav-move" data-fav-id="${g.id}" data-dir="down" ${idx >= this._favOrder.length - 1 ? 'disabled' : ''}
                  aria-label="${tf('hub_fav_move_right', `Move ${titleText(g)} right`, { title: titleText(g) })}">›</button>
        </span>`;
      }
    } else if (favGroup && this._favEdit) {
      const idx = this._favOrder.indexOf(g.id);
      const upLabel = t('hub_fav_move_up', { title: titleText(g) });
      const downLabel = t('hub_fav_move_down', { title: titleText(g) });
      overlay = `
        <button type="button" class="hub-fav-move hub-fav-up" data-fav-id="${g.id}" data-dir="up"
                  ${idx <= 0 ? 'disabled' : ''} aria-label="${upLabel}">↑</button>
        <button type="button" class="hub-fav-move hub-fav-down" data-fav-id="${g.id}" data-dir="down"
                  ${idx >= this._favOrder.length - 1 ? 'disabled' : ''} aria-label="${downLabel}">↓</button>`;
    } else {
      const favLabel = t(favored ? 'hub_fav_remove' : 'hub_fav_add', { title: titleText(g) });
      overlay = `<button type="button" class="hub-fav${favored ? ' is-fav' : ''}" data-fav-id="${g.id}"
              aria-pressed="${favored}" aria-label="${favLabel}">${favored ? '♥' : '♡'}</button>`;
    }
    return `<div class="hub-cell">${card}${overlay}</div>`;
  }

  /** `opts.back` (2026-11-03): a function that reopens the leaderboard the game was started from. When
   *  given, every way out of the game (the Hub button, the phone's back gesture) goes back to it. */
  async launch(id, opts = {}) {
    const game = this.games.find((g) => g.id === id);
    if (!game || game.comingSoon) return;
    // A game held back from this player (`hideFrom`) cannot be opened by a deep link, a push or
    // the Challenges screen either, only the tile is not enough.
    {
      const prof = loadProfile();
      if (hiddenFromPlayer(game, prof && prof.playerId, !!(prof && isDevProfile(prof.name)))) return;
    }
    import('./open-log.js').then((m) => m.noteGameOpen(id)).catch(() => {});   // every game opened (2026-11-25)
    // Remembered for the report form's "Where did it happen?" picker, opened from the launcher
    // AFTER the player comes back out of the game they had trouble with. Set before the import so
    // a game that fails to LOAD is still the one preselected.
    this._lastGameId = id;
    // Opened = no "New game" bubble for it; only a released game in its New window (an admin's test plays of an
    // unreleased game must not use up its bubble, 2026-11-13).
    try { if (this._isNewDockGame(game)) { this._markNewSeen(id); noteNewDockAction('opened', id); } } catch { /* a preference */ }
    // A return left over from an earlier game is dropped here; this launch brings its own, if any.
    this._dropReturn();

    // Tear down any previously mounted game first.
    await this.unmount();

    // THE CHROME GOES UP BEFORE `init()` RUNS, AND THE IMPORT STAYS IN FRONT OF BOTH (2026-09-10).
    // Golf drew itself into a strip in the top half of the screen, with this page's background
    // below it, on two different phones. It could not be reproduced here at any viewport size,
    // scrolled or not, with the CPU slowed 4x and 8x - which fits, because what was wrong was the
    // ORDER, and this machine always won the race.
    //
    // `init()` used to be called while `.hub-game` was still `hidden`, so a game measuring the room
    // it has - every immersive game here does, and it is the documented way to fit one screen
    // (docs/BUILDING-A-GAME.md, Part 3) - took its first reading inside a `display: none` box,
    // where every rectangle is zero and the page's own height is the launcher's. Games compensate
    // by measuring again on the next frame, so on a fast device nobody ever sees the first answer.
    // A game that acts on the first reading before that frame arrives keeps it.
    //
    // The import stays FIRST so the launcher, not an empty frame, is what a player looks at while a
    // game downloads. Only the mount itself moved.
    let module;
    try {
      module = await import(game.module);
    } catch (e) {
      // THIS PAGE MAY BE BEHIND THE WORKER (2026-10-22, a player's phone keeps its build until a
      // fresh open): a game's newer files can need a newer shared module than the one loaded. Reload
      // onto the new build and open the game there (the open is queued, like a notification tap).
      if (await this._pageBehind()) {
        console.warn(`[hub] "${id}" did not load on this older page; reloading onto the new build`, e);
        this._queuePushOpen(id, {});
        this._applyUpdate();
        return;
      }
      console.error(`Failed to load game "${id}"`, e);
      this._enterGameChrome(game);
      this._armReturn(opts && opts.back);
      this.el.game.innerHTML = `<p class="hub-error">${t('hub_load_error', { title: titleText(game) })}</p>`;
      return;
    }

    this._enterGameChrome(game);
    this._armReturn(opts && opts.back);
    try {
      module.init(this.el.game);
      this.current = { module, id };
    } catch (e) {
      if (await this._pageBehind()) {
        console.warn(`[hub] "${id}" did not start on this older page; reloading onto the new build`, e);
        this._queuePushOpen(id, {});
        this._applyUpdate();
        return;
      }
      console.error(`Failed to start game "${id}"`, e);
      this.el.game.innerHTML = `<p class="hub-error">${t('hub_load_error', { title: titleText(game) })}</p>`;
    }
  }

  /** Put the shell into its in-game state: launcher away, game area shown and MEASURABLE, top bar
   *  in its in-game form. Called before a game's `init()` so the first thing it measures is real. */
  _enterGameChrome(game) {
    // NO GAMEPLAY SCREEN SCROLLS (Matt, 2026-10-15): while a game is mounted the PAGE behind it is
    // locked too (css/hub.css, `html.gh-ingame`), so a fast tap or flick can never pan or bounce it.
    document.documentElement.classList.add('gh-ingame');
    applyDeskViewport(false);   // a game always gets the phone's own viewport (js/desk-preview.js)
    this.el.title.textContent = titleText(game);
    this.el.back.hidden = false;
    // `html.gh-gamebug` lets css/hub.css move a game's own top-right control out of its way.
    const bug = BUG_BTN_GAMES.has(game.id);
    if (this.el.gamebug) this.el.gamebug.hidden = !bug;
    document.documentElement.classList.toggle('gh-gamebug', bug);
    this.el.grid.hidden = true;
    if (this.el.extra) this.el.extra.hidden = true;
    if (this.el.chbar) this.el.chbar.hidden = true;
    this.el.game.hidden = false;
    this.el.profile.hidden = true;
    if (this.el.topRight) this.el.topRight.hidden = true;
    if (this.el.top) this.el.top.classList.add('hub-top-ingame');
    this._setImmersive(!!game.immersive);
  }

  /** Toggle the floating-back-button chrome for immersive games (see hub.css). */
  _setImmersive(on) {
    if (this.el.top) this.el.top.classList.toggle('hub-top-immersive', on);
    if (this.el.main) this.el.main.classList.toggle('hub-main-immersive', on);
  }

  /** Back-to-hub intent: confirm first if the game reports it's mid-play. */
  requestLeave() {
    const m = this.current && this.current.module;
    // A game with screens of its own may take the hub's back one step back first (optional `back()` returning true;
    // Tower Stack's game over and Record towers, 2026-11-12: Matt left to the hub by accident). The button then reads
    // "‹ Back", set by the game through the `gamehub:backlabel` event.
    // A back GESTURE the game took itself spent the leaderboard-return history entry: put it back from outside the
    // popstate (js/back-stack.js), or the next swipe would leave the app (review 4).
    try {
      if (m && typeof m.back === 'function' && m.back() === true) {
        if (this._retGesture) { this._retGesture = false; setTimeout(() => this._rearmReturn(), 0); }
        return;
      }
    } catch (e) { console.warn('back() failed', e); }
    let inProgress = false;
    try { inProgress = !!(m && typeof m.isInProgress === 'function' && m.isInProgress()); } catch { /* ignore */ }
    if (inProgress) {
      // A game with no resume whose quit now counts as a loss says so (2026-10-29): `quitCostsLoss()`.
      let loss = false;
      try { loss = !!(m && typeof m.quitCostsLoss === 'function' && m.quitCostsLoss()); } catch { /* ignore */ }
      // A game whose leaving keeps what was played says so in its own words (optional `leaveText()`; Tower Stack
      // records the blocks, 2026-11-12: "Your current progress will be lost" was untrue there).
      let own = '';
      try { own = m && typeof m.leaveText === 'function' ? String(m.leaveText() || '') : ''; } catch { own = ''; }
      const msg = this.el.confirm.querySelector('.hub-confirm-msg');
      if (msg) msg.textContent = own || (loss ? tf('hub_confirm_loss', 'Leave? Counts as a loss.') : t('hub_confirm_msg'));
      this._coverGame();
      this.el.confirm.hidden = false;
      return;
    }
    this.showLauncher();
  }

  /** Open the leaderboard (v2 on an admin device, the old board for everyone else). `extra` is passed
   *  through, so a returning player's `restore` reaches the board that knows how to use it. */
  _openLeaderboard(extra = {}) {
    return import('./leaderboard-ui.js').then((m) => m.openLeaderboard({
      // Play on a game's board (2026-10-20): the same as tapping that game's tile.
      canPlay: (id) => this.games.some((g) => g.id === id && !g.comingSoon),
      // `back` (2026-11-03): reopens the leaderboard on the screen and scroll it was left on; a board
      // that does not pass one gets today's behaviour (back lands on the launcher).
      onPlay: (id, back) => {
        const g = this.games.find((x) => x.id === id);
        if (!g || this.current) return;
        if (g.href) this._leaveForPage(g.href, back);
        else this.launch(id, { back });
      },
      ...extra,
    })).catch(() => {});
  }

  // --- PLAY, THEN BACK, RETURNS TO THE LEADERBOARD (2026-11-03) --------------------------------------
  // Matt: "when I'm looking at stats in the leaderboard and I click the play button, it brings me
  // straight to that game. I want to be able to press back and go back to where I was on the stats page
  // instead of having to go back to the hub landing page."
  //
  // The leaderboard closes when Play is tapped (it is a full-screen overlay and the game mounts under
  // the hub chrome), so what is kept is a function that REOPENS it on the same screen and scroll
  // (`back`, built by the leaderboard from its own state at the moment of the tap). Every way out of the
  // game already runs through showLauncher(): the Hub button and the "leave?" dialog call it directly,
  // and the phone's back gesture is routed to the same requestLeave() by the one history entry the open
  // game holds (js/back-stack.js, the same machinery every overlay uses). So an in-progress game asks
  // its own "quit?" question on a gesture exactly as it does on the button.
  //
  // EVERY game holds that one entry, not only one opened from a leaderboard (2026-12-04, Matt's "fix all" on the golf
  // test agents' list): a game opened from the launcher had none, so the phone's back swipe left the app. `back` is
  // optional; with none, leaving lands on the launcher as before.
  _armReturn(back) {
    this._dropReturn();
    const ret = { back: typeof back === 'function' ? back : null, bs: null };
    ret.bs = backStack(() => { this._retGesture = true; this.requestLeave(); });
    ret.bs.sync(1);
    this._ret = ret;
  }

  /** Forget the return (unwinding its history entry). Returns it so a caller can still use `back`. */
  _dropReturn() {
    const ret = this._ret;
    this._ret = null;
    if (ret && ret.bs) { try { ret.bs.close(); } catch (e) { console.warn('[hub] return history unwind failed', e); } }
    return ret;
  }

  /** The "quit?" dialog was answered Cancel after a back gesture had spent the game's history entry:
   *  put it back, from this tap (never from inside the popstate that spent it, js/back-stack.js). */
  _rearmReturn() {
    this._retGesture = false;
    if (this._ret && this._ret.bs && this._ret.bs.level < 1) this._ret.bs.sync(1);
  }

  /** Reopen the leaderboard a game was started from. After a back GESTURE this waits a beat so the
   *  leaderboard's own history entries are pushed outside the popstate that started the leave. */
  _reopenFrom(ret, viaGesture) {
    const go = () => {
      if (this._destroyed || this.current) return;
      try {
        const p = ret.back();
        if (p && typeof p.catch === 'function') p.catch((err) => console.warn('[hub] could not reopen the leaderboard', err));
      } catch (err) { console.warn('[hub] could not reopen the leaderboard', err); }
    };
    if (viaGesture) setTimeout(go, 80); else go();
  }

  /** A launch-out game (Monopoly Deal, Parchís) is a page of its own, so the leaderboard cannot be kept
   *  in memory: its place is parked in sessionStorage and `_takeLbReturn` reopens it if the player comes
   *  BACK to the hub (browser back, the phone's gesture).
   *
   *  The navigation also waits for the leaderboard's history unwind. The leaderboard closes before this
   *  runs and unwinds its own entries with history.go(-n); a location change made in the same breath is
   *  CANCELLED by that traversal (measured in Chrome: Play on Monopoly Deal closed the board and went
   *  nowhere, on main as well). */
  _leaveForPage(href, back) {
    try {
      if (back && back.state) sessionStorage.setItem(LB_RETURN_KEY, JSON.stringify({ snap: back.state, at: Date.now() }));
    } catch { /* no storage: back lands on the launcher, as it always did */ }
    let gone = false;
    const go = () => {
      if (gone) return;
      gone = true;
      window.removeEventListener('popstate', onPop);
      window.location.href = href;
    };
    const onPop = () => setTimeout(go, 0);
    window.addEventListener('popstate', onPop);
    setTimeout(go, 1500);   // nothing to unwind, or the traversal never reported
  }

  /** The player came back from a launch-out game that was opened from a leaderboard's Play button:
   *  reopen that leaderboard where it was. `fromCache`: a back-forward-cache restore (only ever a back
   *  or forward). Otherwise only a real back navigation counts: the game's own "Quit to Game Hub" link
   *  and a fresh open land on the launcher, as they always did. The note is read once and always removed. */
  _takeLbReturn(fromCache = false) {
    let q = null;
    try {
      q = JSON.parse(sessionStorage.getItem(LB_RETURN_KEY) || 'null');
      sessionStorage.removeItem(LB_RETURN_KEY);
    } catch { return; }
    if (!q || !q.snap || Date.now() - (+q.at || 0) > LB_RETURN_MS || this.current || this._destroyed || !this.el) return;
    let back = fromCache;
    if (!back) { try { back = performance.getEntriesByType('navigation')[0].type === 'back_forward'; } catch { back = false; } }
    if (back) this._openLeaderboard({ restore: q.snap });
  }

  async unmount() {
    if (this.current && typeof this.current.module.destroy === 'function') {
      try { this.current.module.destroy(); } catch (e) { console.warn('destroy() failed', e); }
    }
    this.current = null;
    this.el.game.innerHTML = '';
  }

  async showLauncher() {
    // Taken before anything is awaited, so a second call (a double tap) cannot reopen it twice.
    const ret = this._dropReturn();
    const viaGesture = this._retGesture;
    this._retGesture = false;
    await this.unmount();
    import('./open-log.js').then((m) => m.noteGameLeave()).catch(() => {});   // and how long it was open (2026-11-25)
    document.documentElement.classList.remove('gh-ingame');
    this._deskView();
    this.el.game.hidden = true;
    this.el.grid.hidden = false;
    if (this.el.extra) this.el.extra.hidden = false;
    if (this.el.chbar) this.el.chbar.hidden = false;
    this.el.back.hidden = true;
    this.el.back.textContent = '‹ Hub';   // a game's '‹ Back' step label never outlives it
    if (this.el.gamebug) this.el.gamebug.hidden = true;
    document.documentElement.classList.remove('gh-gamebug');
    this.el.title.textContent = "Matt's Game Hub";
    this._setImmersive(false);
    if (this.el.top) this.el.top.classList.remove('hub-top-ingame');
    this.el.profile.hidden = false;
    if (this.el.topRight) this.el.topRight.hidden = false;
    this._syncStats();   // a game may have just updated the stats
    // Coming back from a game is the other moment a still-owed announcement can be shown. It is
    // the half that catches the player who opened the app, watched the new tile appear as the
    // config landed, and went straight into the game - see the note on `onAdminConfig` in _boot.
    this._maybeAnnounce();
    this._drainBugReports();   // and the connection may have come back while they played
    // AND ASK AGAIN WHETHER ANYBODY IS WAITING. Two directions, both real: the turn they just
    // took means their own bubble should be gone, and a match they are NOT looking at may have
    // come back round while they played. Same afterPaint-class work as the announcement above.
    this._checkGameAlerts();
    // A new build that landed WHILE they were playing was deliberately held (never interrupt a
    // game). They are on the launcher now, so it is safe to take it.
    if (this._updateWaiting) { this._updateWaiting = false; this._applyUpdate(); return; }
    // Started from a leaderboard's Play button: put that leaderboard back where it was (_armReturn).
    if (ret && ret.back) this._reopenFrom(ret, viaGesture);
  }

  destroy() {
    this._destroyed = true;   // _afterPaint's callbacks check this before firing into a dead hub
    if (typeof this._adminWatch === 'function') { try { this._adminWatch(); } catch { /* already stopped */ } }
    this._dropReturn();
    this.unmount();
    this.el.back.removeEventListener('click', this._onBack);
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    if (this._clearPushes) document.removeEventListener('visibilitychange', this._clearPushes);
    clearInterval(this._activeBeat);
    if (this._onOnline) window.removeEventListener('online', this._onOnline);
    if (this._onOnlineBugs) window.removeEventListener('online', this._onOnlineBugs);
    if (this._onSwMessage) { try { navigator.serviceWorker.removeEventListener('message', this._onSwMessage); } catch {} }
    if (this._onController) navigator.serviceWorker.removeEventListener('controllerchange', this._onController);
    if (this._onResume) {
      document.removeEventListener('visibilitychange', this._onResume);
      window.removeEventListener('pageshow', this._onResume);
    }
    if (this._themeUnsub) this._themeUnsub();
    if (this._layoutUnsub) this._layoutUnsub();
    if (this._deskUnsub) this._deskUnsub();
    if (this._tabBarUnsub) this._tabBarUnsub();
    if (this._endTour) this._endTour();
    clearTimeout(this._tourTimer);
    this.root.innerHTML = '';
  }
}

let hubInstance = null;

/** Mount the hub shell into `root`. */
export function initHub(root) {
  if (hubInstance) hubInstance.destroy();
  hubInstance = new Hub(root);
  // Read-only hook the headless visual harness uses to drive the LIVE hub instead of
  // constructing a second one — the games' own `window.__skTest`/`__yzTest` precedent. It
  // matters here specifically: re-calling initHub() destroys this instance but leaves its
  // in-flight async (afterPaint, admin-config refresh) to run against the shared root, which
  // clobbers whatever the new instance mounted. test-visual.mjs reuses this handle so there is
  // only ever one hub. Never used by the app itself.
  setHubRef(hubInstance); exposeSeam('__ghHub', hubInstance);
  return hubInstance;
}

export default { initHub };

