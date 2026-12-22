// sw.js â€” shared service worker for the Game Hub. Precaches the app shell and [docs/SW-NOTES.md #1]
// IMPORTANT UPDATES (2026-10-22, Matt: "push this update to everyone. make sure they all download it",
// then "flag important ones"). A phone whose page loaded a build OLDER than this number takes the new
// build at its next visit to the launcher (never mid-game), instead of waiting for a fresh open
// (js/hub.js, "FEWER UPDATES FOR PLAYERS"). Raise it to the new CACHE number on a deploy that every
// phone should get now; leave it alone for small fixes.
const IMPORTANT_SINCE = 1782;
const CACHE = 'game-hub-v1794';

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/hub.css',
  './css/name-gate.css',
  // The shared UI layer (2026-08-01). Injected by whichever surface opts in, not linked from
  // index.html, so it needs listing here in its own right to survive offline.
  './css/ui.css',
  './js/hub.js',
  './js/new-dock-log.js',
  './js/name-gate.js',
  './js/signin-ask.js',
  './js/claim-repair.js',
  './js/signin-rules.js',
  './js/name-gate-auto.js',
  './js/no-zoom.js',
  './js/sideways.js',
  './js/a2hs.js',
  './js/favorites.js',
  './js/launcher-sort.js',
  './js/new-badge.js',
  './js/i18n.js',
  './js/theme.js',
  './js/layout.js',
  './js/back-stack.js',
  './js/lb-rules.js',
  './js/lb-points.js',
  './js/lb-points-sheet.js',
  './js/lb-rank-sheet.js',
  './js/puzzle-points.js',
  './js/points-toast.js',
  './js/lb2-lost.js',
  './js/tabbar-fix.js',
  './js/desk-preview.js',
  './js/viewport.js',
  './js/strings.js',
  './js/profile-store.js',
  // Emoji picker (2026-08-25). emoji.js is validation only (~2 KB) and emoji-data.js is the
  // browsable set (~13 KB), both small enough to be shell. The two search-keyword files are ~65 KB
  // EACH and are deliberately kept OUT of the atomic shell - see isShellAsset below.
  './js/emoji.js',
  './js/emoji-data.js',
  './js/emoji-search-en.js',
  './js/emoji-search-es.js',
  './js/firebase-config.js',
  './js/game-stats.js',
  './js/arcade-scores.js',
  './js/game-stats-global.js',
  './js/game-stats-ui.js',
  './js/stats-net.js',
  './js/tips-log.js',
  './js/firebase-boot.js',
  './js/device-report.js',
  // Report a bug (2026-08-11) + the launcher announcement that introduces it. All five are she... [docs/SW-NOTES.md #2]
  './js/error-log.js',
  './js/bug-report.js',
  './js/bug-report-ui.js',
  './js/announce.js',
  './js/alert-seed.js',
  './js/repair-1109.js',
  './js/announce-ui.js',
  // Player-to-player messages (2026-08-31). SHELL for the same reason the bug report is: messages.js
  // is imported by the launcher on every load (the profile pill's badge, and the outbox drain), and
  // a message written offline has to be able to queue itself on the device that is offline.
  './js/messages.js',
  './js/device-key.js',
  './js/live-read.js',
  './js/messages-ui.js',
  './js/hub-messages.js',
  './js/challenges.js',
  './js/challenges-ui.js',
  './js/challenge-life.js',
  './js/challenges-strings.js',
  './js/mp-records.js',
  './js/push.js',
  // Baseball's career sync (BB-0-phase-0-handoff.md step 9). SHELL for the same reason: it must be
  // reachable offline the moment a career-mode game imports it, on the same device that just
  // played offline.
  './js/career-store.js',
  // The admin control page and the app-wide config it reads. admin-config.js is SHELL because every
  // device reads it on every launcher render (it decides which game cards exist); admin-ui.js sits
  // beside it because it is tiny and only Matt ever imports it.
  './js/admin-config.js',
  './js/admin-badge.js',
  './js/admin-now.js',
  './js/admin-ui.js',
  './js/play-log-queue.js',
  './js/play-log.js',
  './js/seams.js',
  './js/integrity-view.js',
  './js/name-history.js',
  './js/play-voids.js',
  './js/open-log.js',
  './js/page-watch.js',
  './js/contexto-history.js',
  './js/server-time.js',
  './js/challenge-clock.js',
  './js/live-leave.js',
  // The read-time correction layer. SHELL because the leaderboard, My Stats and Skeeball all apply
  // it while painting - a device without it would show scores the rest of the family no longer does.
  './js/stats-corrections.js',
  './js/bee-fairplay.js',
  './js/bee-board.js',
  // Shared by stats-net.js (mirrors it to players/<id>/device on every sync) and bug-report.js,
  // so it is genuinely app-shell: without it the hub cannot boot offline.
  './js/install-state.js',
  // The old announcements' pictures (img/where-*, layout-*, lb2-intro-board-*) left ASSETS 2026-11-11 (Matt:
  // "Fix 4"): every popup that shows them ended by 2026-11-09, so ~1 MB was warmed onto every new phone for
  // nothing. The files stay on the site (a phone with a wrong clock fetches one from the network). [docs/SW-NOTES.md #3]
  './js/players-agg.js',
  './js/game-art.js',
  './js/golf-aces.js',
  './js/hidden-players.js',
  './js/automation.js',
  './js/leaderboard-ui.js',
  './js/leaderboard2-ui.js',       // Leaderboard v2, admin preview (2026-10-31)
  './js/leaderboard2-boards.js',
  './js/leaderboard2-strings.js',
  './js/leaderboard-rank.js',
  './js/arrow-maze-time.js',
  './js/gridlock-points.js',
  './js/word-weaver-points.js',
  './js/word-ladder-points.js',
  './js/gridlock-v1map.js',
  './js/difficulty-tiers.js',
  './js/net.js',
  './js/online-gate.js',
  './js/mp-code-copy.js',
  './js/mp-reactions.js',
  './js/mp-reactions-ui.js',
  './js/match-chat.js',
  './js/match-chat-ui.js',
  './js/game-chat-history.js',
  // Profile page (profile project)
  './profile/',
  './profile/index.html',
  // Hidden challenge (M3b: retired, gift complete) - challenge-ui.js/unlock.js are now
  // unimported dead modules, kept precached only for reversibility; keepsake.js is the
  // one surviving read-only entry point (js/hub.js's Challenge button).
  './js/challenge/crypt.js',
  './js/challenge/secrets.js',
  './js/challenge/challenge-store.js',
  './js/challenge/hooks.js',
  './js/challenge/unlock.js',
  './js/challenge/reveal.js',
  './js/challenge/challenge-ui.js',
  './js/challenge/challenge-net.js',
  './js/challenge/keepsake.js',
  './css/challenge.css',
  // NOTE: the challenge celebration images (js/challenge/assets/*) are deliberately NOT [docs/SW-NOTES.md #4]
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/medal-gold.png',     // Contexto's board medals (js/leaderboard-ui.js CT_MEDAL_IMG, 2026-10-30)
  './icons/medal-silver.png',
  './icons/medal-bronze.png',
  './icons/medal-iron.png',
  // Connect Four module
  './connect-four/index.html',
  './connect-four/js/ui.js',
  './connect-four/js/worker.js',
  './connect-four/js/game.js',
  './connect-four/js/board.js',
  './connect-four/js/ai.js',
  './connect-four/js/strings.js',
  './connect-four/css/connect-four.css',
  // ChinchÃ³n module
  './chinchon/index.html',
  './chinchon/css/chinchon.css',
  './chinchon/js/deck.js',
  './chinchon/js/meld.js',
  './chinchon/js/cards.js',
  './chinchon/js/game.js',
  './chinchon/js/hash.js',
  './chinchon/js/ai.js',
  './chinchon/js/ui.js',
  './chinchon/js/mp.js',
  './chinchon/js/alert.js',
  './chinchon/js/ch-ui.js',
  './chinchon/js/strings.js',
  // ParchÃ­s (self-contained single file)
  './parchis/',
  './parchis/index.html',
  // Filler module
  './filler/',
  './filler/index.html',
  './filler/css/filler.css',
  './filler/js/ui.js',
  './filler/js/game.js',
  './filler/js/ai.js',
  './filler/js/hash.js',
  './filler/js/strings.js',
  // Escoba module (card faces come from the shared Anita deck, precached below)
  './escoba/index.html',
  './escoba/css/escoba.css',
  './escoba/js/deck.js',
  './escoba/js/cards.js',
  './escoba/js/game.js',
  './escoba/js/hash.js',
  './escoba/js/ai.js',
  './escoba/js/ui.js',
  './escoba/js/mp.js',
  './escoba/js/mp-ui.js',
  './escoba/js/alert.js',
  './escoba/js/strings.js',
  './escoba/img/broom-sprite.webp',
  // Mancala module
  './mancala/index.html',
  './mancala/css/mancala.css',
  './mancala/js/game.js',
  './mancala/js/ai.js',
  './mancala/js/howto.js',
  './mancala/js/ui.js',
  './mancala/js/hash.js',
  './mancala/js/strings.js',
  // Nuts & Bolts
  './nuts-bolts/',
  './nuts-bolts/index.html',
  './minesweeper/',
  './minesweeper/index.html',
  './minesweeper/css/minesweeper.css',
  './minesweeper/js/ui.js',
  './minesweeper/js/engine.js',
  './minesweeper/js/strings.js',
  './contexto/',
  './contexto/index.html',
  './contexto/css/contexto.css',
  './contexto/js/ui.js',
  './contexto/js/engine.js',
  './contexto/js/strings.js',
  './contexto/data/en.json',
  './contexto/data/en.bin',
  './contexto/data/es.json',
  './contexto/data/es.bin',
  './spelling-bee/',
  './spelling-bee/index.html',
  './spelling-bee/css/spelling-bee.css',
  './spelling-bee/js/ui.js',
  './spelling-bee/js/engine.js',
  './spelling-bee/js/strings.js',
  './spelling-bee/js/board.js',
  './spelling-bee/js/restore.js',
  './spelling-bee/js/log.js',
  './spelling-bee/data/bee.json',
  './spelling-bee/data/bee-es.json',
  './murdoku/',
  './murdoku/index.html',
  './murdoku/css/murdoku.css',
  './murdoku/js/ui.js',
  './murdoku/js/engine.js',
  './murdoku/js/strings.js',
  './way-out/',
  './way-out/index.html',
  './way-out/css/way-out.css',
  './way-out/js/ui.js',
  './way-out/js/engine.js',
  './way-out/js/strings.js',
  './way-out/js/boards8.js',
  './way-out/js/boards9.js',
  './way-out/js/boards10.js',
  './way-out/js/boards11.js',
  './way-out/js/boards12.js',
  './way-out/js/impossible-tests.js',
  './way-out/js/easymed-tests.js',
  './gridlock/',
  './gridlock/index.html',
  './gridlock/css/gridlock.css',
  './gridlock/js/ui.js',
  './gridlock/js/engine.js',
  './gridlock/js/art.js',
  './gridlock/js/levels.js',
  './gridlock/js/strings.js',
  // Word Weaver (released 2026-11-02). test.js / data-test*.js are node-only, never listed. Its level data is LAZY.
  './word-weaver/',
  './word-weaver/index.html',
  './word-weaver/css/word-weaver.css',
  './word-weaver/js/ui.js',
  './word-weaver/js/engine.js',
  './word-weaver/js/daily.js',
  './word-weaver/js/board.js',
  './word-weaver/js/strings.js',
  './word-weaver/data/index.json',
  './word-weaver/data/levels-0.json',
  './word-weaver/data/levels-1.json',
  './word-weaver/data/levels-2.json',
  './word-weaver/data/levels-3.json',
  './word-weaver/data/levels-4.json',
  './word-weaver/data/levels-5.json',
  './word-weaver/data/levels-6.json',
  './word-weaver/data/levels-7.json',
  './word-weaver/data/daily.json',
  './word-weaver/data/es/index.json',
  './word-weaver/data/es/levels-0.json',
  './word-weaver/data/es/levels-1.json',
  './word-weaver/data/es/levels-2.json',
  './word-weaver/data/es/levels-3.json',
  './word-weaver/data/es/levels-4.json',
  './word-weaver/data/es/levels-5.json',
  './word-weaver/data/es/levels-6.json',
  './word-weaver/data/es/levels-7.json',
  './word-weaver/data/es/daily.json',
  './word-ladder/',
  './word-ladder/index.html',
  './word-ladder/css/word-ladder.css',
  './word-ladder/js/ui.js',
  './word-ladder/js/engine.js',
  './word-ladder/js/strings.js',
  './word-ladder/data/en/words.json',
  './word-ladder/data/en/levels.json',
  './word-ladder/data/en/daily.json',
  './word-ladder/data/es/words.json',
  './word-ladder/data/es/levels.json',
  './word-ladder/data/es/daily.json',
  './flick-soccer/',
  './flick-soccer/index.html',
  './flick-soccer/css/flick-soccer.css',
  './flick-soccer/js/ui.js',
  './flick-soccer/js/engine.js',
  './flick-soccer/js/ai.js',
  './flick-soccer/js/render.js',
  './flick-soccer/js/strings.js',
  './flick-soccer/js/mp.js',
  './flick-soccer/js/mp-ui.js',
  './flick-soccer/js/alert.js',
  './archery/',
  './archery/index.html',
  './archery/css/archery.css',
  './archery/js/ui.js',
  './archery/js/engine.js',
  './archery/js/render.js',
  './archery/js/bow3d.js',
  './archery/js/strings.js',
  './archery/js/mp.js',
  './archery/js/mp-ui.js',
  './archery/js/alert.js',
  './archery/models/bow.bin',
  './eight-ball/',
  './eight-ball/index.html',
  './eight-ball/css/eight-ball.css',
  './eight-ball/js/ui.js',
  './eight-ball/js/engine.js',
  './eight-ball/js/ai.js',
  './eight-ball/js/render.js',
  './eight-ball/js/strings.js',
  './eight-ball/js/mp.js',
  './eight-ball/js/mp-ui.js',
  './eight-ball/js/alert.js',
  './battle-arena/',
  './battle-arena/index.html',
  './battle-arena/css/battle-arena.css',
  './battle-arena/js/ui.js',
  './battle-arena/js/engine.js',
  './battle-arena/js/monsters.js',
  './battle-arena/js/cpu.js',
  './battle-arena/js/art.js',
  './battle-arena/js/attacks.js',
  './battle-arena/js/strings.js',
  './battle-arena/js/online.js',
  './battle-arena/js/mp.js',
  './battle-arena/js/live.js',
  './battle-arena/js/online-ui.js',
  './battle-arena/js/alert.js',
  './darts/',
  './darts/index.html',
  './darts/css/darts.css',
  './darts/js/ui.js',
  './darts/js/engine.js',
  './darts/js/render.js',
  './darts/js/flight.js',
  './darts/js/strings.js',
  './darts/js/mp.js',
  './darts/js/mp-ui.js',
  './darts/js/alert.js',
  './sudoku/',
  './sudoku/index.html',
  './sudoku/css/sudoku.css',
  './sudoku/js/ui.js',
  './sudoku/js/game.js',
  './sudoku/js/generator.js',
  './sudoku/js/solver.js',
  './sudoku/js/strings.js',
  './nuts-bolts/css/nuts-bolts.css',
  './nuts-bolts/js/ui.js',
  './nuts-bolts/js/game.js',
  './nuts-bolts/js/generator.js',
  './nuts-bolts/js/strings.js',
  // Tic Tac Toe module
  './tic-tac-toe/',
  './tic-tac-toe/index.html',
  './tic-tac-toe/css/tic-tac-toe.css',
  './tic-tac-toe/js/ui.js',
  './tic-tac-toe/js/game.js',
  './tic-tac-toe/js/ai.js',
  './tic-tac-toe/js/hash.js',
  './tic-tac-toe/js/strings.js',
  './tower/',
  './tower/index.html',
  './tower/css/tower.css',
  './tower/js/ui.js',
  './tower/js/engine.js',
  './tower/js/art.js',
  './tower/js/strings.js',
  // Dots and Boxes module
  './dots-boxes/',
  './dots-boxes/index.html',
  './dots-boxes/css/dots-boxes.css',
  './dots-boxes/js/ui.js',
  './dots-boxes/js/game.js',
  './dots-boxes/js/ai.js',
  './dots-boxes/js/hash.js',
  './dots-boxes/js/strings.js',
  // Ball Run module
  './ball-run/index.html',
  './ball-run/css/ball-run.css',
  './ball-run/js/ui.js',
  './ball-run/js/config.js',
  './ball-run/js/track.js',
  './ball-run/js/sim.js',
  './ball-run/js/input.js',
  './ball-run/js/render.js',
  './ball-run/js/strings.js',
  './ball-run/vendor/three.module.min.js',
  // How to play pictures (2026-11-17, admin devices until release): LAZY, fetched only when the help opens.
  './ball-run/img/help/blocks-classic.jpg',
  './ball-run/img/help/blocks-orbital.jpg',
  './ball-run/img/help/droprise.jpg',
  './ball-run/img/help/edge-classic.jpg',
  './ball-run/img/help/edge-orbital.jpg',
  './ball-run/img/help/hole.jpg',
  './ball-run/img/help/jump.jpg',
  './ball-run/img/help/pickups.jpg',
  './ball-run/img/help/steer-classic.jpg',
  './ball-run/img/help/steer-orbital.jpg',
  './ball-run/img/help/tunnel-classic.jpg',
  './ball-run/img/help/tunnel-orbital.jpg',
  // Boggle module (data/words.txt is the ~1.6MB dictionary the solver and human
  // input validation both need -- it must be precached or the game is broken
  // offline, same as any code asset)
  './boggle/',
  './boggle/index.html',
  './boggle/css/boggle.css',
  './boggle/js/ui.js',
  './boggle/js/strings.js',
  './boggle/js/game.js',
  './boggle/js/dict.js',
  './boggle/js/solver.js',
  './boggle/js/ai.js',
  './boggle/js/mp-round.js',
  './boggle/data/words.txt',
  './boggle/data/words-es.txt',
  './snake/',
  './snake/index.html',
  './snake/css/snake.css',
  './snake/js/ui.js',
  './snake/js/game.js',
  './snake/js/strings.js',
  './brick-blitz/',
  './brick-blitz/index.html',
  './brick-blitz/css/brick-blitz.css',
  './brick-blitz/js/ui.js',
  './brick-blitz/js/run-save.js',
  './brick-blitz/js/game.js',
  './brick-blitz/js/strings.js',
  './air-hockey/',
  './air-hockey/index.html',
  './air-hockey/css/air-hockey.css',
  './air-hockey/js/ui.js',
  './air-hockey/js/physics.js',
  './air-hockey/js/ai.js',
  './air-hockey/js/render.js',
  './air-hockey/js/strings.js',
  './air-hockey/js/live.js',
  './air-hockey/js/net-test.js',
  './air-hockey/net-test.html',
  './holdem/',
  './holdem/index.html',
  './holdem/css/holdem.css',
  './holdem/js/ui.js',
  './holdem/js/engine.js',
  './holdem/js/ai.js',
  './holdem/js/table.js',
  './holdem/js/net-table.js',
  './holdem/js/strings.js',
  // Hill Climb (2026-08-02). Note test.js is deliberately NOT listed: it is a node-only engine
  // suite, never loaded by the page (same convention as every other game's test file).

  // pinball2: the new engine and its editor. Not a hub game yet (no GAMES entry) - step 2 of the
  // plan in docs/PINBALL2-PLAN.md, which is the bare box the ball feel is judged on.
  './pinball2/index.html',
  './pinball2/editor/index.html',
  './pinball2/editor/editor.js',
  './pinball2/machines/testbox/config.js',
  './pinball2/machines/testbox/physics.js',
  './pinball2/machines/testbox/table.js',
  './pinball2/machines/testbox/tables/boardwalk.js',
  './pinball2/machines/testbox/render.js',
  './pinball2/probes/checks.js',
  // PIER NINE: the first table in here that is a GAME rather than a physics test bed. Still not a
  // hub entry and still no stats id (pinball2/CLAUDE.md).
  './pinball2/machines/testbox/tables/piernine.js',
  './pinball2/piernine/index.html',
  './pinball2/piernine/game.js',
  './pinball2/piernine/rules.js',
  './pinball2/piernine/style.css',
  './hill-climb/',
  './hill-climb/index.html',
  './hill-climb/css/hill-climb.css',
  './hill-climb/js/ui.js',
  './hill-climb/js/physics.js',
  './hill-climb/js/terrain.js',
  './hill-climb/js/render.js',
  './hill-climb/js/catalog.js',
  './hill-climb/js/store.js',
  './hill-climb/js/strings.js',
  // Skeeball (2026-08-11). test.js is deliberately NOT listed: node-only engine suite, never
  // loaded by the page (same convention as every other game's test file).
  './skeeball/',
  './skeeball/index.html',
  './skeeball/flick-test.html',
  './skeeball/trajectory.html',
  './skeeball/trajectory-map.json',
  './skeeball/css/skeeball.css',
  './skeeball/js/ui.js',
  './skeeball/js/swipe.js',

  // Cup Pong. Like Hoops, it imports skeeball's vendored three.js and cannon-es.
  './cup-pong/index.html',
  './cup-pong/css/cup-pong.css',
  './cup-pong/js/ui.js',
  './cup-pong/js/geom.js',
  './cup-pong/js/rack.js',
  './cup-pong/js/physics.js',
  './cup-pong/js/render.js',
  './cup-pong/js/strings.js',
  './cup-pong/js/match.js',
  './cup-pong/js/mp.js',
  './cup-pong/js/mp-ui.js',
  './cup-pong/js/alert.js',
  './cup-pong/js/cpu.js',

  // Connect 4 Hoops. Its engine imports skeeball's vendored three.js and cannon-es rather than
  // carrying a second copy, so nothing new is added for those.
  './hoops4/index.html',
  './hoops4/css/hoops4.css',
  './hoops4/js/ui.js',
  './hoops4/js/boarddef.js',
  './hoops4/js/machine.js',
  './hoops4/js/physics.js',
  './hoops4/js/render.js',
  './hoops4/js/game.js',
  './hoops4/js/cpu.js',
  './hoops4/js/mp.js',
  './hoops4/js/replay.js',
  './hoops4/js/mp-ui.js',
  './hoops4/js/alert.js',
  './hoops4/js/strings.js',
  './skeeball/js/game.js',
  './skeeball/js/goals.js',
  './skeeball/js/challenge.js',
  './skeeball/js/challenge-ui.js',
  './skeeball/js/alert.js',
  './skeeball/js/boards.js',
  './skeeball/js/engines.js',
  './skeeball/js/picstore.js',
  './skeeball/js/machines/classic/physics.js',
  './skeeball/js/machines/classic/machine.js',
  './skeeball/js/machines/classic/render.js',
  './skeeball/js/machines/popongo/physics.js',
  './skeeball/js/machines/popongo/machine.js',
  './skeeball/js/machines/popongo/render.js',
  './skeeball/js/machines/basketball/physics.js',
  './skeeball/js/machines/basketball/machine.js',
  './skeeball/js/machines/basketball/render.js',
  './skeeball/js/machines/brickcity/physics.js',
  './skeeball/js/machines/brickcity/machine.js',
  './skeeball/js/machines/brickcity/render.js',
  './skeeball/js/machines/runaway/physics.js',
  './skeeball/js/machines/runaway/machine.js',
  './skeeball/js/machines/runaway/render.js',
  './skeeball/js/vendor/cannon-es.js',
  './skeeball/js/vendor/three.module.min.js',
  './skeeball/js/vendor/three.core.min.js',
  './skeeball/js/strings.js',
  // Golf. The 3D stack it used to carry - three.js, cannon-es and the nine modules around them... [docs/SW-NOTES.md #5]
  './golf/',
  './golf/index.html',
  './golf/css/golf.css',
  './golf/js/ui.js',
  './golf/js/strings.js',
  './golf/js/holes.js',
  './golf/js/world.js',
  './golf/js/obstacles.js',
  './golf/js/club-art.js',
  './golf/js/clubs.js',
  './golf/js/swing.js',
  './golf/js/shot.js',
  './golf/js/render.js',
  './golf/js/holegen.js',
  './golf/js/rounds.js',
  './golf/js/board.js',
  './golf/js/save.js',
  './golf/js/progress.js',
  './golf/js/tutorial.js',
  './golf/js/mp.js',
  './golf/js/mp-ui.js',
  './golf/js/alert.js',
  './golf/js/wind-fx.js',
  './golf/js/pic-store.js',
  './golf/courses/pinevalley.js',
  './golf/courses/bayclub.js',
  './golf/courses/bayclub-map.js',
  './golf/courses/bayclub-ground.js',
  './golf/courses/bayclub-card.js',
  './golf/courses/freshpond.js',
  './golf/courses/freshpond-map.js',
  './golf/courses/freshpond-ground.js',
  './golf/courses/freshpond-card.js',
  './golf/courses/worcester.js',
  './golf/courses/worcester-map.js',
  './golf/courses/worcester-ground.js',
  './golf/courses/worcester-card.js',
  './golf/courses/heritage.js',
  './golf/courses/heritage-map.js',
  './golf/courses/heritage-ground.js',
  './golf/courses/heritage-card.js',
  './golf/courses/tutorial.js',

  // Baseball, phase 0 (BB-0-phase-0-handoff.md): a devOnly placeholder tile, no game yet.
  './baseball/',
  './baseball/index.html',
  './baseball/css/baseball.css',
  './baseball/js/ui.js',
  './baseball/js/field.js',
  './baseball/js/ring.js',
  './baseball/js/strings.js',
  './baseball/js/rig.js',
  './baseball/js/actors.js',
  './baseball/js/poses.js',
  './baseball/js/vendor/three.core.min.js',
  './baseball/js/vendor/three.module.min.js',
  './baseball/js/vendor/GLTFLoader.js',
  './baseball/js/vendor/SkeletonUtils.js',
  './baseball/js/vendor/BufferGeometryUtils.js',
  // stage 4 (docs/BASEBALL-3D-BUILD.md section 3.6): the 3D model + its four team-skin texture... [docs/SW-NOTES.md #6]
  './baseball/models/player.glb',
  './baseball/models/skins/skaterMaleA.png',
  './baseball/models/skins/criminalMaleA.png',
  './baseball/models/skins/skaterFemaleA.png',
  './baseball/models/skins/cyborgFemaleA.png',
  './baseball/js/engine/rng.js',
  './baseball/js/engine/settings.js',
  './baseball/js/engine/pitch.js',
  './baseball/js/engine/swing.js',
  './baseball/js/engine/outcomes.js',
  './baseball/js/engine/liveplay.js',
  './baseball/js/engine/bases.js',
  './baseball/js/engine/game.js',
  './baseball/js/engine/agents.js',
  './baseball/js/engine/teams.js',
  './baseball/js/engine/zones.js',
  './baseball/js/engine/season.js',
  './baseball/js/engine/career.js',
  './baseball/js/career-io.js',
  './baseball/js/build.js',
  './dominoes/',
  './dominoes/index.html',
  './dominoes/css/dominoes.css',
  './dominoes/js/ui.js',
  './dominoes/js/game.js',
  './dominoes/js/board.js',
  './dominoes/js/ai.js',
  './dominoes/js/tiles.js',
  './dominoes/js/tutorial.js',
  './dominoes/js/strings.js',
  './uno/',
  './uno/index.html',
  './uno/css/uno.css',
  './uno/js/ui.js',
  './uno/js/game.js',
  './uno/js/ai.js',
  './uno/js/strings.js',
  // Yahtzee module
  './yahtzee/',
  './yahtzee/index.html',
  './yahtzee/css/yahtzee.css',
  './yahtzee/js/howto.js',
  './yahtzee/js/strings.js',
  './yahtzee/js/ui.js',
  './yahtzee/js/hash.js',
  // Battleship (2026-08-04). Note test.js is deliberately NOT listed: it is a node-only engine
  // suite, never loaded by the page (same convention as every other game's test file).
  './battleship/',
  './battleship/index.html',
  './battleship/css/battleship.css',
  './battleship/js/ui.js',
  './battleship/js/game.js',
  './battleship/js/fleet.js',
  './battleship/js/ai.js',
  './battleship/js/hash.js',
  './battleship/js/ship-art.js',
  './battleship/js/strings.js',
  './battleship/js/mp.js',
  './battleship/js/alert.js',
];

// NOTE: the Add-to-Home-Screen sheet's iOS step screenshots (icons/a2hs/*.png, [docs/SW-NOTES.md #7]

// ChinchÃ³n decks. [docs/SW-NOTES.md #8]
for (const s of ['oros', 'copas', 'espadas', 'bastos'])
  for (let r = 1; r <= 12; r++) ASSETS.push(`./chinchon/decks/baraja-libre/${s}-${r}.webp`);
ASSETS.push('./chinchon/decks/baraja-libre/back.webp');
for (const s of ['oros', 'copas', 'espadas', 'bastos'])
  for (let r = 1; r <= 9; r++) ASSETS.push(`./chinchon/decks/anita/${s}-${r}.webp`);
// Illustrated court cards done so far (add each as its art lands).
for (const s of ['oros', 'copas', 'espadas', 'bastos']) for (const r of [10, 11, 12]) ASSETS.push(`./chinchon/decks/anita/${s}-${r}.webp`);
ASSETS.push('./chinchon/decks/anita/back.webp');
// Anita end-of-match "Betty reaction" art (win/loss screens).
ASSETS.push('./chinchon/decks/anita/betty-win.webp', './chinchon/decks/anita/betty-loss.webp');

// --- two-tier precache --------------------------------------------------------------------... [docs/SW-NOTES.md #9]
const NON_SHELL_JS = /^\.\/js\/emoji-search-[a-z]{2}\.js$/;

function isShellAsset(p) {
  if (NON_SHELL_JS.test(p)) return false;
  return p === './' || p === './index.html' || p === './manifest.webmanifest'
    || p.startsWith('./css/') || p.startsWith('./js/')
    || p.startsWith('./icons/') || p.startsWith('./profile/');
}
const SHELL = ASSETS.filter(isShellAsset);
const REST = ASSETS.filter((p) => !isShellAsset(p));

// --- the LAZY tier: in ASSETS, but never downloaded until somebody opens the game (2026-09-... [docs/SW-NOTES.md #10]
const LAZY_REST = /^\.\/(boggle\/data\/words[a-z-]*\.txt|contexto\/data\/[a-z]+\.(json|bin)|spelling-bee\/data\/bee(-es)?\.json|word-weaver\/data\/(es\/)?[a-z0-9-]+\.json|word-ladder\/data\/(en|es)\/[a-z]+\.json|ball-run\/img\/help\/[a-z-]+\.jpg|golf\/courses\/(bayclub|freshpond|worcester|heritage)(-map|-ground)?\.js)$/;
const isLazyAsset = (p) => LAZY_REST.test(p);

const LAZY = REST.filter(isLazyAsset);
// What warmRest() actually downloads on a fresh install: REST minus the lazy tier.
const WARMED = REST.filter((p) => !isLazyAsset(p));

// --- HELD BACK: an admin-only game is warmed only onto phones that can see it (2026-10-14) -------
//
// Matt: "we have the users phone download everything... Should we change this?" About 4.8 MB of
// what every phone warmed was games only Matt could see (Baseball alone 2.7 MB) or no game at all
// (pinball2). HELD_BACK is GENERATED by validate-sw-assets.mjs (never hand-edit it): per `devOnly`
// hub id, the files in that game's folder that nothing outside a held-back folder imports. A
// challenge game's `alerts` module and everything it imports stay OUT of this list, because the
// hub loads them on every phone.
//
// warmRest() skips a held-back file unless this phone's hub has said it shows that game
// (`SHOWN_GAMES` message, stored at SHOWN_KEY and carried across a CACHE bump). So a game Matt
// releases from the admin page, with no commit, starts warming on each phone the next time its
// launcher paints. Like LAZY, the skip sits BELOW the carry-forward (a copy the phone already has
// is kept), the fetch handler still caches any of these on demand, and nothing is deleted.
// THE COST: a phone that cannot see a game cannot play it offline - which it could not open anyway.
//
// NO UPDATE FOR AN UNRELEASED GAME'S EDITS (Matt, same day: "can we make it so those version
// updates dont go to regular users?"). A held-back file has NO REST_MANIFEST hash and is served
// NETWORK-FIRST (DEV_FRESH_PATHS below), so editing one changes nothing in this file: no new worker,
// no CACHE bump, no reload on anyone's phone, while Matt (and anyone shown the game) still gets the
// new code on the next open. Only ADDING or REMOVING a file changes ASSETS, and so this file.
// The hub imports a challenge game's alerts module only for games on that phone's launcher, which
// is what lets those modules be held back too.
// __HELD_BACK_START__
const HELD_BACK = {
  'archery': [
    './archery/',
    './archery/index.html',
    './archery/css/archery.css',
    './archery/js/ui.js',
    './archery/js/render.js',
    './archery/js/bow3d.js',
    './archery/js/strings.js',
    './archery/js/mp-ui.js',
    './archery/js/alert.js',
    './archery/models/bow.bin',
  ],
  'baseball': [
    './baseball/',
    './baseball/index.html',
    './baseball/css/baseball.css',
    './baseball/js/ui.js',
    './baseball/js/field.js',
    './baseball/js/ring.js',
    './baseball/js/strings.js',
    './baseball/js/rig.js',
    './baseball/js/actors.js',
    './baseball/js/poses.js',
    './baseball/js/vendor/three.core.min.js',
    './baseball/js/vendor/three.module.min.js',
    './baseball/js/vendor/GLTFLoader.js',
    './baseball/js/vendor/SkeletonUtils.js',
    './baseball/js/vendor/BufferGeometryUtils.js',
    './baseball/models/player.glb',
    './baseball/models/skins/skaterMaleA.png',
    './baseball/models/skins/criminalMaleA.png',
    './baseball/models/skins/skaterFemaleA.png',
    './baseball/models/skins/cyborgFemaleA.png',
    './baseball/js/engine/rng.js',
    './baseball/js/engine/settings.js',
    './baseball/js/engine/pitch.js',
    './baseball/js/engine/swing.js',
    './baseball/js/engine/outcomes.js',
    './baseball/js/engine/liveplay.js',
    './baseball/js/engine/bases.js',
    './baseball/js/engine/game.js',
    './baseball/js/engine/agents.js',
    './baseball/js/engine/teams.js',
    './baseball/js/engine/zones.js',
    './baseball/js/engine/season.js',
    './baseball/js/engine/career.js',
    './baseball/js/career-io.js',
    './baseball/js/build.js',
  ],
  'pinball2': [
    './pinball2/index.html',
    './pinball2/editor/index.html',
    './pinball2/editor/editor.js',
    './pinball2/machines/testbox/config.js',
    './pinball2/machines/testbox/physics.js',
    './pinball2/machines/testbox/table.js',
    './pinball2/machines/testbox/tables/boardwalk.js',
    './pinball2/machines/testbox/render.js',
    './pinball2/probes/checks.js',
    './pinball2/machines/testbox/tables/piernine.js',
    './pinball2/piernine/index.html',
    './pinball2/piernine/game.js',
    './pinball2/piernine/rules.js',
    './pinball2/piernine/style.css',
  ],
};
// __HELD_BACK_END__
const HELD_BACK_OWNER = new Map();
for (const [id, paths] of Object.entries(HELD_BACK)) for (const p of paths) HELD_BACK_OWNER.set(p, id);
const SHOWN_KEY = './__shown-games__';
// HELD BACK BUT SWITCHED LIVE (2026-10-26). Matt: "me making the switch solves it instantly". A
// held-back game switched live on the admin page (js/hub.js `LIVE_HELD`) is served from the cache at
// once instead of network-first (Darts took ~4 s to open on his phone), and the hub's message on
// each page load refreshes ALL its files in the background, so the next open has the new code.
const LIVE_KEY = './__live-held__';

// --- the shell's own split: always-fresh vs cache-first (2026-09-01) ----------------------... [docs/SW-NOTES.md #11]
const NETWORK_FIRST = [
  // Documents. Also excluded by req.mode !== 'navigate' below; belt and braces.
  './', './index.html', './profile/', './profile/index.html',
];
const SHELL_CACHE_FIRST = SHELL.filter((p) => !NETWORK_FIRST.includes(p));

// --- REST content manifest (2026-08-23) --------------------------------------------------------
// GENERATED by validate-sw-assets.mjs from the actual bytes on disk - do not edit by hand; the
// validator rewrites this block and test-sw-strategy.mjs FAILS when it drifts from disk.
//
// Why it exists: CACHE is bumped on essentially every commit (~13 deploys/day at the time this
// landed), and every bump rolled the cache name over, so warmRest() re-downloaded the ENTIRE
// ~11 MB REST tier on nearly every open of the hub - measured at 347 requests / 12.6 MB per
// deploy, saturating a phone's connection for the whole session. HTTP validators cannot fix
// this: GitHub Pages re-stamps every file's mtime (and therefore its ETag) on every deploy, so a
// conditional request 200s the full body even for a file that has not changed in weeks. Only a
// content hash carried in the worker itself can tell "unchanged" - warmRest() compares this
// manifest against the one the PREVIOUS deploy stored in its cache and copies unchanged files
// across instead of re-fetching them. Measured effect: a no-REST-change deploy went from 12.6 MB
// re-downloaded to ~1 MB (the shell install plus this file's own churn).
//
// It holds the SHELL's hashes too (2026-10-22), for the install's carry-forward. Everything is
// cache-first now, so a STALE manifest (a session edited a file and deployed without running the
// validator) would keep a phone on the old copy until that file changes again:
// tools/test-sw-strategy.mjs fails on any stale entry, shell or rest.
// __REST_MANIFEST_START__
const REST_MANIFEST = {
  './manifest.webmanifest': 'cd3b726da1',
  './css/hub.css': '32f3ae02df',
  './css/name-gate.css': 'a642aae5ae',
  './css/ui.css': '967c4f25e3',
  './js/hub.js': 'ba46644a1a',
  './js/new-dock-log.js': '4d32e770a7',
  './js/name-gate.js': '4874f23df9',
  './js/signin-ask.js': '85f21e8a5d',
  './js/claim-repair.js': '9f3716576e',
  './js/signin-rules.js': 'fe9166aa6a',
  './js/name-gate-auto.js': '2c296ba493',
  './js/no-zoom.js': 'adf92fcd05',
  './js/sideways.js': '0bbe3b592a',
  './js/a2hs.js': '1eea7643e3',
  './js/favorites.js': '42997e1b0d',
  './js/launcher-sort.js': '5687e93cca',
  './js/new-badge.js': '1187dd132d',
  './js/i18n.js': '82070fcbe4',
  './js/theme.js': 'e8b40b1bc2',
  './js/layout.js': '1d8dc93ca3',
  './js/back-stack.js': 'e9ee5ac036',
  './js/lb-rules.js': '03aac399aa',
  './js/lb-points.js': '8873cc4c76',
  './js/lb-points-sheet.js': '5a850d3cd8',
  './js/lb-rank-sheet.js': 'df97c273ba',
  './js/puzzle-points.js': 'e955bbdaa4',
  './js/points-toast.js': '36d5459a36',
  './js/lb2-lost.js': '1c5e1679ff',
  './js/tabbar-fix.js': 'ee9e1bf920',
  './js/desk-preview.js': 'f5ca99f1f5',
  './js/viewport.js': '756ba19ed9',
  './js/strings.js': 'f63ddc805e',
  './js/profile-store.js': '33523b1fdd',
  './js/emoji.js': 'a60ec09c12',
  './js/emoji-data.js': '7506ef6d21',
  './js/firebase-config.js': '66cb4bbdb3',
  './js/game-stats.js': '9e88ccb2d2',
  './js/arcade-scores.js': 'a0497ce069',
  './js/game-stats-global.js': 'b7b6d199e9',
  './js/game-stats-ui.js': 'cfb3c27c90',
  './js/stats-net.js': 'cd8696004c',
  './js/tips-log.js': '7bc02856dd',
  './js/firebase-boot.js': '178e1a0fad',
  './js/device-report.js': '501f9753be',
  './js/error-log.js': '2ce0a7eaf3',
  './js/bug-report.js': 'b0be095a1f',
  './js/bug-report-ui.js': 'ffbecf9bda',
  './js/announce.js': '1dfddbba68',
  './js/alert-seed.js': '4c007d5c90',
  './js/repair-1109.js': '31ba667a96',
  './js/announce-ui.js': '0f18822fd6',
  './js/messages.js': '1fb794c9b9',
  './js/device-key.js': 'f046b91f29',
  './js/live-read.js': '0c8419185d',
  './js/messages-ui.js': 'd5fdac7dcc',
  './js/hub-messages.js': 'c91ce9936a',
  './js/challenges.js': '83208cb320',
  './js/challenges-ui.js': '80e62f9d85',
  './js/challenge-life.js': '1236d89bc4',
  './js/challenges-strings.js': '4fae13fbd4',
  './js/mp-records.js': '8c1ff025c7',
  './js/push.js': '3f1ced184d',
  './js/career-store.js': '02b2b69748',
  './js/admin-config.js': 'f3ddefcc89',
  './js/admin-badge.js': '2ecda28c48',
  './js/admin-now.js': 'ef9f17740d',
  './js/admin-ui.js': '7e91712369',
  './js/play-log-queue.js': '0598563eb1',
  './js/play-log.js': 'f304f3e524',
  './js/seams.js': '4c27ccaeae',
  './js/integrity-view.js': 'adb3e4c00f',
  './js/name-history.js': '5a5f607cdc',
  './js/play-voids.js': '665020c979',
  './js/open-log.js': 'e3fe2ad39c',
  './js/page-watch.js': '0f5dfe5980',
  './js/contexto-history.js': '343da78a44',
  './js/server-time.js': '3c47cee4a4',
  './js/challenge-clock.js': 'dea6da61f2',
  './js/live-leave.js': 'bf8180c9e6',
  './js/stats-corrections.js': 'dea44a7ef3',
  './js/bee-fairplay.js': 'ceeb60c335',
  './js/bee-board.js': '4f8c4124f7',
  './js/install-state.js': '697e4dc90b',
  './js/players-agg.js': '6efcb2ddd8',
  './js/game-art.js': '19e3106fd4',
  './js/golf-aces.js': '9c23176a1e',
  './js/hidden-players.js': '45e670d2b5',
  './js/automation.js': '788dc38547',
  './js/leaderboard-ui.js': 'c15c913e45',
  './js/leaderboard2-ui.js': '4964928a15',
  './js/leaderboard2-boards.js': 'e7f2bd4d7f',
  './js/leaderboard2-strings.js': '793e51c456',
  './js/leaderboard-rank.js': 'd08a2164f5',
  './js/arrow-maze-time.js': 'c9504dc236',
  './js/gridlock-points.js': '8a4fcce246',
  './js/word-weaver-points.js': 'e5f235fb00',
  './js/word-ladder-points.js': '440ae321a3',
  './js/gridlock-v1map.js': 'f83ca3500e',
  './js/difficulty-tiers.js': 'b238c3023b',
  './js/net.js': '1434efb7d3',
  './js/online-gate.js': '0825fc0a40',
  './js/mp-code-copy.js': '2acdbe0e22',
  './js/mp-reactions.js': 'ce1900931d',
  './js/mp-reactions-ui.js': 'dce07d73bf',
  './js/match-chat.js': 'e5479bdde8',
  './js/match-chat-ui.js': '9682acc2ba',
  './js/game-chat-history.js': '74b94ec7ff',
  './js/challenge/crypt.js': '8d4c5fe938',
  './js/challenge/secrets.js': '0ddf67616f',
  './js/challenge/challenge-store.js': '0b930c4f9e',
  './js/challenge/hooks.js': '171bc1fe63',
  './js/challenge/unlock.js': '7594e38568',
  './js/challenge/reveal.js': 'f9efec6466',
  './js/challenge/challenge-ui.js': '45978222ae',
  './js/challenge/challenge-net.js': '4b71e15945',
  './js/challenge/keepsake.js': '64c10179e7',
  './css/challenge.css': 'df2abacefe',
  './icons/icon.svg': '00cbd8397e',
  './icons/icon-192.png': 'ebd15e9db6',
  './icons/icon-512.png': 'a248f6c278',
  './icons/medal-gold.png': 'dbfa445e73',
  './icons/medal-silver.png': '086415af76',
  './icons/medal-bronze.png': 'bcfa821f14',
  './icons/medal-iron.png': '4fd0e8427f',
  './js/emoji-search-en.js': 'ee87f858cb',
  './js/emoji-search-es.js': '1594c6f049',
  './connect-four/index.html': 'ad8f943e0c',
  './connect-four/js/ui.js': '846be25db5',
  './connect-four/js/worker.js': '13ca1206b4',
  './connect-four/js/game.js': '2da8d12176',
  './connect-four/js/board.js': '9c92c88247',
  './connect-four/js/ai.js': 'dd120f8d0b',
  './connect-four/js/strings.js': 'ddce2fc7bc',
  './connect-four/css/connect-four.css': 'b782e9b8a3',
  './chinchon/index.html': 'ae79815c29',
  './chinchon/css/chinchon.css': 'd98a6c1090',
  './chinchon/js/deck.js': '2260c3f606',
  './chinchon/js/meld.js': '5166c4b913',
  './chinchon/js/cards.js': '8345ff44a9',
  './chinchon/js/game.js': '019a84b65d',
  './chinchon/js/hash.js': '9bbf5d8385',
  './chinchon/js/ai.js': 'd69864fbc2',
  './chinchon/js/ui.js': 'ebe3fcb5e5',
  './chinchon/js/mp.js': '878af248ef',
  './chinchon/js/alert.js': 'e8b5c16343',
  './chinchon/js/ch-ui.js': '73c627d2ca',
  './chinchon/js/strings.js': '014a9aa48a',
  './parchis/': 'e3a56db2cf',
  './parchis/index.html': 'e3a56db2cf',
  './filler/': '170e5c34a3',
  './filler/index.html': '170e5c34a3',
  './filler/css/filler.css': 'c5a0d231ca',
  './filler/js/ui.js': 'a631dc2db4',
  './filler/js/game.js': 'ff39960ecc',
  './filler/js/ai.js': '7696a3c895',
  './filler/js/hash.js': '3491931082',
  './filler/js/strings.js': '8b0bddbf6d',
  './escoba/index.html': 'ddb5846a66',
  './escoba/css/escoba.css': 'd036253333',
  './escoba/js/deck.js': '82f42af6d3',
  './escoba/js/cards.js': 'bff122678a',
  './escoba/js/game.js': 'd86364718a',
  './escoba/js/hash.js': '032dbfed1a',
  './escoba/js/ai.js': 'ffaa84657d',
  './escoba/js/ui.js': '4d3493b36f',
  './escoba/js/mp.js': '7cf125ffcb',
  './escoba/js/mp-ui.js': '3746b109a1',
  './escoba/js/alert.js': '01fc1af040',
  './escoba/js/strings.js': 'd563d89048',
  './escoba/img/broom-sprite.webp': 'c1a0f8a912',
  './mancala/index.html': '899927826f',
  './mancala/css/mancala.css': '8faacb907b',
  './mancala/js/game.js': 'd9dca9c8af',
  './mancala/js/ai.js': '46348c3eb6',
  './mancala/js/howto.js': '8dba5624b3',
  './mancala/js/ui.js': '6c1a7338da',
  './mancala/js/hash.js': 'b4463cdbea',
  './mancala/js/strings.js': '14d282bb0c',
  './nuts-bolts/': 'dce1845995',
  './nuts-bolts/index.html': 'dce1845995',
  './minesweeper/': 'd412515e77',
  './minesweeper/index.html': 'd412515e77',
  './minesweeper/css/minesweeper.css': '82dd857cda',
  './minesweeper/js/ui.js': 'e596f9046a',
  './minesweeper/js/engine.js': '764025ec21',
  './minesweeper/js/strings.js': '0bf022e3d8',
  './contexto/': 'f21845855b',
  './contexto/index.html': 'f21845855b',
  './contexto/css/contexto.css': 'abcf107a31',
  './contexto/js/ui.js': '9d169a9454',
  './contexto/js/engine.js': 'd0967c5ff0',
  './contexto/js/strings.js': '06e1cc3a1d',
  './contexto/data/en.json': 'f14db885ab',
  './contexto/data/en.bin': '7d18bc749f',
  './contexto/data/es.json': '394b94cef7',
  './contexto/data/es.bin': 'd2d1d276d5',
  './spelling-bee/': '747dba8977',
  './spelling-bee/index.html': '747dba8977',
  './spelling-bee/css/spelling-bee.css': 'f1506dbcd6',
  './spelling-bee/js/ui.js': 'f6c0ca82c9',
  './spelling-bee/js/engine.js': '59f6f80f6f',
  './spelling-bee/js/strings.js': 'e6e6993414',
  './spelling-bee/js/board.js': '339b6d7bf3',
  './spelling-bee/js/restore.js': 'ef539fc6ed',
  './spelling-bee/js/log.js': '9bec138dfb',
  './spelling-bee/data/bee.json': '5a103565cf',
  './spelling-bee/data/bee-es.json': '4e916690d3',
  './murdoku/': 'ba31d3c5e9',
  './murdoku/index.html': 'ba31d3c5e9',
  './murdoku/css/murdoku.css': 'ec84773045',
  './murdoku/js/ui.js': '5e150e9bb4',
  './murdoku/js/engine.js': '46518c0de8',
  './murdoku/js/strings.js': 'e744e28e32',
  './way-out/': '7a8fff9ad2',
  './way-out/index.html': '7a8fff9ad2',
  './way-out/css/way-out.css': '48873b9523',
  './way-out/js/ui.js': 'ffca7ffaef',
  './way-out/js/engine.js': '289418bac1',
  './way-out/js/strings.js': 'd5dc282381',
  './way-out/js/boards8.js': '56f9933468',
  './way-out/js/boards9.js': 'dfd4be284c',
  './way-out/js/boards10.js': '501d5ed451',
  './way-out/js/boards11.js': 'eced82f3bd',
  './way-out/js/boards12.js': 'c1ebe09ce8',
  './way-out/js/impossible-tests.js': '019128540e',
  './way-out/js/easymed-tests.js': '5f3f6da857',
  './gridlock/': 'd6777a9463',
  './gridlock/index.html': 'd6777a9463',
  './gridlock/css/gridlock.css': 'd066d67b97',
  './gridlock/js/ui.js': '298b85c8d3',
  './gridlock/js/engine.js': 'bc7b7b12e0',
  './gridlock/js/art.js': 'f6a160d680',
  './gridlock/js/levels.js': '68ee3200cb',
  './gridlock/js/strings.js': 'f15ede65c4',
  './word-weaver/': '80f9e5cc7f',
  './word-weaver/index.html': '80f9e5cc7f',
  './word-weaver/css/word-weaver.css': 'e2c7a6a969',
  './word-weaver/js/ui.js': 'df5cbbc3d4',
  './word-weaver/js/engine.js': '158d12840e',
  './word-weaver/js/daily.js': '4bc8b1e063',
  './word-weaver/js/board.js': 'd23a562192',
  './word-weaver/js/strings.js': 'e4ca382684',
  './word-weaver/data/index.json': 'b8a9e23ac2',
  './word-weaver/data/levels-0.json': 'e9d72f774c',
  './word-weaver/data/levels-1.json': 'd35dce34ac',
  './word-weaver/data/levels-2.json': '84892a0a5b',
  './word-weaver/data/levels-3.json': 'e99f473ad4',
  './word-weaver/data/levels-4.json': '36360f3bf4',
  './word-weaver/data/levels-5.json': '85d0c5653c',
  './word-weaver/data/levels-6.json': '2a81957e63',
  './word-weaver/data/levels-7.json': 'febdd008e5',
  './word-weaver/data/daily.json': 'ffdb275524',
  './word-weaver/data/es/index.json': 'b8a9e23ac2',
  './word-weaver/data/es/levels-0.json': 'ca0f2fc949',
  './word-weaver/data/es/levels-1.json': '5034b1684a',
  './word-weaver/data/es/levels-2.json': 'aebbd0e7a6',
  './word-weaver/data/es/levels-3.json': '1da9616636',
  './word-weaver/data/es/levels-4.json': '723a7fb83f',
  './word-weaver/data/es/levels-5.json': '7a6888b375',
  './word-weaver/data/es/levels-6.json': '50feb4362f',
  './word-weaver/data/es/levels-7.json': 'a412b67c60',
  './word-weaver/data/es/daily.json': 'd5f8928f0e',
  './word-ladder/': '638ecda624',
  './word-ladder/index.html': '638ecda624',
  './word-ladder/css/word-ladder.css': '8f9c827abd',
  './word-ladder/js/ui.js': '7c687969b4',
  './word-ladder/js/engine.js': '32b53ba553',
  './word-ladder/js/strings.js': '3d2cbbc8da',
  './word-ladder/data/en/words.json': 'ddef70e757',
  './word-ladder/data/en/levels.json': 'ce46661123',
  './word-ladder/data/en/daily.json': 'ab0ddca2b8',
  './word-ladder/data/es/words.json': 'b6a7dd0bef',
  './word-ladder/data/es/levels.json': 'd686881744',
  './word-ladder/data/es/daily.json': 'd5148a45f2',
  './flick-soccer/': '1e587a65ea',
  './flick-soccer/index.html': '1e587a65ea',
  './flick-soccer/css/flick-soccer.css': '617002d42b',
  './flick-soccer/js/ui.js': 'fecada35f5',
  './flick-soccer/js/engine.js': '1270a062f5',
  './flick-soccer/js/ai.js': 'ada469fb1f',
  './flick-soccer/js/render.js': 'ea9cf2297b',
  './flick-soccer/js/strings.js': 'b50e14ace8',
  './flick-soccer/js/mp.js': '6e17b30349',
  './flick-soccer/js/mp-ui.js': '1209afff96',
  './flick-soccer/js/alert.js': 'cb4f982e77',
  './archery/js/engine.js': '5e79749d6d',
  './archery/js/mp.js': 'f7c65c46fa',
  './eight-ball/': 'f55ef0ba0e',
  './eight-ball/index.html': 'f55ef0ba0e',
  './eight-ball/css/eight-ball.css': 'd3871f3a54',
  './eight-ball/js/ui.js': '3cbbacd302',
  './eight-ball/js/engine.js': '69d5b09271',
  './eight-ball/js/ai.js': '58865ccd2c',
  './eight-ball/js/render.js': '517a0ff153',
  './eight-ball/js/strings.js': '66c9304662',
  './eight-ball/js/mp.js': '2205b69e87',
  './eight-ball/js/mp-ui.js': '980bac34a6',
  './eight-ball/js/alert.js': 'c69860d012',
  './battle-arena/': '7ca18e3ee7',
  './battle-arena/index.html': '7ca18e3ee7',
  './battle-arena/css/battle-arena.css': '4e0f6e6ab5',
  './battle-arena/js/ui.js': '7fed0b9051',
  './battle-arena/js/engine.js': '52dad86159',
  './battle-arena/js/monsters.js': 'f2d02e8841',
  './battle-arena/js/cpu.js': '5b9555502c',
  './battle-arena/js/art.js': 'a8add19cd3',
  './battle-arena/js/attacks.js': '61c66b0cd5',
  './battle-arena/js/strings.js': '97e4bf1e42',
  './battle-arena/js/online.js': '19934f1bd1',
  './battle-arena/js/mp.js': '7a1586582e',
  './battle-arena/js/live.js': 'ec6cbf86b6',
  './battle-arena/js/online-ui.js': '89deb57cef',
  './battle-arena/js/alert.js': '1ce70ea5b1',
  './darts/': '52a5ff72da',
  './darts/index.html': '52a5ff72da',
  './darts/css/darts.css': '3d41315d2a',
  './darts/js/ui.js': '532949d55c',
  './darts/js/engine.js': 'dafb88a4a3',
  './darts/js/render.js': 'd05671e727',
  './darts/js/flight.js': '60b3524662',
  './darts/js/strings.js': '4b1f6ffb4c',
  './darts/js/mp.js': '0861d88b6d',
  './darts/js/mp-ui.js': '8b3a0d5626',
  './darts/js/alert.js': 'af058ae8e6',
  './sudoku/': '05215bc88a',
  './sudoku/index.html': '05215bc88a',
  './sudoku/css/sudoku.css': '6e3a958c3d',
  './sudoku/js/ui.js': 'b9246fba7e',
  './sudoku/js/game.js': '06e3c28434',
  './sudoku/js/generator.js': '2d3d2c92f1',
  './sudoku/js/solver.js': 'c12fe83ae8',
  './sudoku/js/strings.js': 'fa0bf09b42',
  './nuts-bolts/css/nuts-bolts.css': 'd8821f5676',
  './nuts-bolts/js/ui.js': '7000810006',
  './nuts-bolts/js/game.js': 'cee7ce96f4',
  './nuts-bolts/js/generator.js': '1ac4f71b79',
  './nuts-bolts/js/strings.js': '9c2da64b96',
  './tic-tac-toe/': '1f8a40362e',
  './tic-tac-toe/index.html': '1f8a40362e',
  './tic-tac-toe/css/tic-tac-toe.css': 'c4fa010c41',
  './tic-tac-toe/js/ui.js': '005acd985e',
  './tic-tac-toe/js/game.js': '5dd6dfd541',
  './tic-tac-toe/js/ai.js': '32360ab831',
  './tic-tac-toe/js/hash.js': 'fc3c1f6bac',
  './tic-tac-toe/js/strings.js': 'ffc38f2811',
  './tower/': '5662cc0f3a',
  './tower/index.html': '5662cc0f3a',
  './tower/css/tower.css': '8c9599f1d9',
  './tower/js/ui.js': '2c654a973f',
  './tower/js/engine.js': '0c67e6d1e0',
  './tower/js/art.js': '90a72590fc',
  './tower/js/strings.js': 'a8615ba14c',
  './dots-boxes/': 'abcc52ead9',
  './dots-boxes/index.html': 'abcc52ead9',
  './dots-boxes/css/dots-boxes.css': '9f72c28b77',
  './dots-boxes/js/ui.js': 'b6b025b7c5',
  './dots-boxes/js/game.js': 'cd0edd18d7',
  './dots-boxes/js/ai.js': '38876d9ca5',
  './dots-boxes/js/hash.js': '4efa5d47bf',
  './dots-boxes/js/strings.js': '3dbd1717e2',
  './ball-run/index.html': '5907192c6a',
  './ball-run/css/ball-run.css': '99e29fa753',
  './ball-run/js/ui.js': '7d1b245c72',
  './ball-run/js/config.js': '95ac0ebcda',
  './ball-run/js/track.js': '7e7c04a63d',
  './ball-run/js/sim.js': 'd0a7a30c9c',
  './ball-run/js/input.js': 'a6b2d0d7b0',
  './ball-run/js/render.js': '19d43a934b',
  './ball-run/js/strings.js': 'd722abd6d2',
  './ball-run/vendor/three.module.min.js': 'd719de9cf8',
  './ball-run/img/help/blocks-classic.jpg': '93cbf4e5ea',
  './ball-run/img/help/blocks-orbital.jpg': '15987c6703',
  './ball-run/img/help/droprise.jpg': 'b0685f0db3',
  './ball-run/img/help/edge-classic.jpg': '401f116370',
  './ball-run/img/help/edge-orbital.jpg': '4679563f60',
  './ball-run/img/help/hole.jpg': 'e49d534f37',
  './ball-run/img/help/jump.jpg': '15f3de8c9f',
  './ball-run/img/help/pickups.jpg': '5e77460e77',
  './ball-run/img/help/steer-classic.jpg': '6242818cda',
  './ball-run/img/help/steer-orbital.jpg': 'b9559466ce',
  './ball-run/img/help/tunnel-classic.jpg': '1e22c07ac7',
  './ball-run/img/help/tunnel-orbital.jpg': 'ab7d174f81',
  './boggle/': '2dd28572e9',
  './boggle/index.html': '2dd28572e9',
  './boggle/css/boggle.css': '493f33ddf8',
  './boggle/js/ui.js': '35cd38f221',
  './boggle/js/strings.js': '6194c617fc',
  './boggle/js/game.js': '663b06d7a8',
  './boggle/js/dict.js': '20433bac4e',
  './boggle/js/solver.js': '94e9421d2c',
  './boggle/js/ai.js': '6b8f040514',
  './boggle/js/mp-round.js': '11c622e835',
  './boggle/data/words.txt': '8df790b20b',
  './boggle/data/words-es.txt': 'b9f676768a',
  './snake/': 'cdc67fe34f',
  './snake/index.html': 'cdc67fe34f',
  './snake/css/snake.css': '749132f1a5',
  './snake/js/ui.js': '60cafd773a',
  './snake/js/game.js': 'e3608a9cb8',
  './snake/js/strings.js': '013bd7f61b',
  './brick-blitz/': 'e317493d38',
  './brick-blitz/index.html': 'e317493d38',
  './brick-blitz/css/brick-blitz.css': '3a1dde6732',
  './brick-blitz/js/ui.js': '4fc4f31c69',
  './brick-blitz/js/run-save.js': '77ec4ec60f',
  './brick-blitz/js/game.js': '3a1a3bfadf',
  './brick-blitz/js/strings.js': '536173a486',
  './air-hockey/': 'c56da75c19',
  './air-hockey/index.html': 'c56da75c19',
  './air-hockey/css/air-hockey.css': '799f36931b',
  './air-hockey/js/ui.js': 'effcc828e4',
  './air-hockey/js/physics.js': 'a8e3192cef',
  './air-hockey/js/ai.js': '0aaacc30e4',
  './air-hockey/js/render.js': 'b056ca690e',
  './air-hockey/js/strings.js': 'a5fb3b1909',
  './air-hockey/js/live.js': '94988ac956',
  './air-hockey/js/net-test.js': '7037b18203',
  './air-hockey/net-test.html': 'd82e2fca5b',
  './holdem/': '12bd65a437',
  './holdem/index.html': '12bd65a437',
  './holdem/css/holdem.css': 'a3b206436c',
  './holdem/js/ui.js': '7bad36e647',
  './holdem/js/engine.js': '41e68cec9f',
  './holdem/js/ai.js': '6550cc8631',
  './holdem/js/table.js': '1bd3d97111',
  './holdem/js/net-table.js': '287aa65964',
  './holdem/js/strings.js': '49085725b2',
  './hill-climb/': 'd18c5a70b7',
  './hill-climb/index.html': 'd18c5a70b7',
  './hill-climb/css/hill-climb.css': 'c8ceac2ef3',
  './hill-climb/js/ui.js': '41395a7af4',
  './hill-climb/js/physics.js': '739c164e7b',
  './hill-climb/js/terrain.js': '5bc901c361',
  './hill-climb/js/render.js': '623cbf7db4',
  './hill-climb/js/catalog.js': 'af37e0755a',
  './hill-climb/js/store.js': 'ca5b2f0466',
  './hill-climb/js/strings.js': '76de06a850',
  './skeeball/': '48ec46f246',
  './skeeball/index.html': '48ec46f246',
  './skeeball/flick-test.html': 'dbcbe26716',
  './skeeball/trajectory.html': '93e8edf9e5',
  './skeeball/trajectory-map.json': 'fd7c177d36',
  './skeeball/css/skeeball.css': '272c31a2fb',
  './skeeball/js/ui.js': 'ba32d2af9f',
  './skeeball/js/swipe.js': 'c596f565de',
  './cup-pong/index.html': 'ab902b5c0c',
  './cup-pong/css/cup-pong.css': 'f6b8445a3f',
  './cup-pong/js/ui.js': '487f15e31a',
  './cup-pong/js/geom.js': 'caf7948160',
  './cup-pong/js/rack.js': 'e71b12e980',
  './cup-pong/js/physics.js': 'e07c634547',
  './cup-pong/js/render.js': '905aee5064',
  './cup-pong/js/strings.js': '102a189c24',
  './cup-pong/js/match.js': '5ab3ad4992',
  './cup-pong/js/mp.js': 'bbb5860d04',
  './cup-pong/js/mp-ui.js': '26cf15ec6d',
  './cup-pong/js/alert.js': 'f8da086ab8',
  './cup-pong/js/cpu.js': '03725812df',
  './hoops4/index.html': '4b818524a3',
  './hoops4/css/hoops4.css': '2a9b25d5d0',
  './hoops4/js/ui.js': 'a96fe31c5b',
  './hoops4/js/boarddef.js': 'd1214c250c',
  './hoops4/js/machine.js': '657e6330a1',
  './hoops4/js/physics.js': 'a5793407ee',
  './hoops4/js/render.js': '267329ba3c',
  './hoops4/js/game.js': '2e0010da15',
  './hoops4/js/cpu.js': 'f1b8a3e68b',
  './hoops4/js/mp.js': '6e1dba560e',
  './hoops4/js/replay.js': 'a5a39bdf6d',
  './hoops4/js/mp-ui.js': '4c93592479',
  './hoops4/js/alert.js': '1b54866431',
  './hoops4/js/strings.js': 'ddf997ded5',
  './skeeball/js/game.js': '68b83eabb1',
  './skeeball/js/goals.js': '02bbd7fe9c',
  './skeeball/js/challenge.js': '80f7aaf8d5',
  './skeeball/js/challenge-ui.js': '03b1ee4f46',
  './skeeball/js/alert.js': '740d9f17e3',
  './skeeball/js/boards.js': 'd44936de3a',
  './skeeball/js/engines.js': '9d1dd1cf73',
  './skeeball/js/picstore.js': '59ba228dd4',
  './skeeball/js/machines/classic/physics.js': 'b912a8c325',
  './skeeball/js/machines/classic/machine.js': 'b54a000e56',
  './skeeball/js/machines/classic/render.js': '78407d2f5f',
  './skeeball/js/machines/popongo/physics.js': '94c33f8b00',
  './skeeball/js/machines/popongo/machine.js': '8d92102fe5',
  './skeeball/js/machines/popongo/render.js': 'fa6131bdd5',
  './skeeball/js/machines/basketball/physics.js': '0be92b613b',
  './skeeball/js/machines/basketball/machine.js': '3f7f45738b',
  './skeeball/js/machines/basketball/render.js': 'e4579e6a71',
  './skeeball/js/machines/brickcity/physics.js': 'dfe45fec67',
  './skeeball/js/machines/brickcity/machine.js': '37b4fc044e',
  './skeeball/js/machines/brickcity/render.js': '4c3caf4e38',
  './skeeball/js/machines/runaway/physics.js': '853802b205',
  './skeeball/js/machines/runaway/machine.js': '5eb9e60730',
  './skeeball/js/machines/runaway/render.js': '7ddf36efc6',
  './skeeball/js/vendor/cannon-es.js': 'f0700cbd3a',
  './skeeball/js/vendor/three.module.min.js': '86bcee248b',
  './skeeball/js/vendor/three.core.min.js': '05b2609338',
  './skeeball/js/strings.js': 'd1dfd2526f',
  './golf/': '0e376208dc',
  './golf/index.html': '0e376208dc',
  './golf/css/golf.css': 'e374f7d4b0',
  './golf/js/ui.js': 'ab86fbfc9d',
  './golf/js/strings.js': 'e9be0310be',
  './golf/js/holes.js': 'da707c46de',
  './golf/js/world.js': 'f964e66ea1',
  './golf/js/obstacles.js': '96c7fbf66c',
  './golf/js/club-art.js': 'b15853f243',
  './golf/js/clubs.js': 'c6c3327784',
  './golf/js/swing.js': 'a0f5f8d7e1',
  './golf/js/shot.js': '273e6d8868',
  './golf/js/render.js': 'e142aaa1fe',
  './golf/js/holegen.js': 'f5ad10ce1d',
  './golf/js/rounds.js': '6361b88ae5',
  './golf/js/board.js': 'b9cfc555ac',
  './golf/js/save.js': 'd4b95ba8d9',
  './golf/js/progress.js': '8be8adf096',
  './golf/js/tutorial.js': '93dd1f2456',
  './golf/js/mp.js': '8b3c88b97b',
  './golf/js/mp-ui.js': '24a6645a2b',
  './golf/js/alert.js': '266a8282ad',
  './golf/js/wind-fx.js': 'c03e4c59d3',
  './golf/js/pic-store.js': '5264c09568',
  './golf/courses/pinevalley.js': 'aabb5248b9',
  './golf/courses/bayclub.js': '856b024af9',
  './golf/courses/bayclub-map.js': 'e78b94219f',
  './golf/courses/bayclub-ground.js': '15e1d05cfe',
  './golf/courses/bayclub-card.js': 'ab57fe3ecf',
  './golf/courses/freshpond.js': '047bf996ad',
  './golf/courses/freshpond-map.js': '053af43656',
  './golf/courses/freshpond-ground.js': '39eaac6c2f',
  './golf/courses/freshpond-card.js': '9810a9c062',
  './golf/courses/worcester.js': '0fa1cd4eca',
  './golf/courses/worcester-map.js': 'bb4662c660',
  './golf/courses/worcester-ground.js': '84496e8a86',
  './golf/courses/worcester-card.js': '7949ab13c8',
  './golf/courses/heritage.js': 'e6b392d19d',
  './golf/courses/heritage-map.js': 'b6d08b4d0e',
  './golf/courses/heritage-ground.js': '766bb5aa1b',
  './golf/courses/heritage-card.js': 'a8429b33a3',
  './golf/courses/tutorial.js': '5f72833828',
  './dominoes/': '03cb6f73c0',
  './dominoes/index.html': '03cb6f73c0',
  './dominoes/css/dominoes.css': '48a7a1c317',
  './dominoes/js/ui.js': '2d4ba1732d',
  './dominoes/js/game.js': '62d9684305',
  './dominoes/js/board.js': 'bd0c13936b',
  './dominoes/js/ai.js': 'ddb3b3d4e7',
  './dominoes/js/tiles.js': '407c898f3a',
  './dominoes/js/tutorial.js': '50f99386a6',
  './dominoes/js/strings.js': '6e2f7b637c',
  './uno/': '522310f077',
  './uno/index.html': '522310f077',
  './uno/css/uno.css': '4a26c8d78b',
  './uno/js/ui.js': 'eed25c1f75',
  './uno/js/game.js': '4229712ee2',
  './uno/js/ai.js': '1d0fa2b7d5',
  './uno/js/strings.js': 'f0064e6bb9',
  './yahtzee/': 'c62ef17971',
  './yahtzee/index.html': 'c62ef17971',
  './yahtzee/css/yahtzee.css': 'b10fc540b8',
  './yahtzee/js/howto.js': '6b8bb92ca6',
  './yahtzee/js/strings.js': '5888e417db',
  './yahtzee/js/ui.js': '72b1ee2c8b',
  './yahtzee/js/hash.js': '14b905be65',
  './battleship/': 'ff95f20383',
  './battleship/index.html': 'ff95f20383',
  './battleship/css/battleship.css': 'fb42e0b502',
  './battleship/js/ui.js': '82bc57e655',
  './battleship/js/game.js': 'd60d57f119',
  './battleship/js/fleet.js': 'b2c03f8517',
  './battleship/js/ai.js': 'c31bd9837a',
  './battleship/js/hash.js': 'aed473aee9',
  './battleship/js/ship-art.js': 'a362e5ebb0',
  './battleship/js/strings.js': '1ac1d6ab1e',
  './battleship/js/mp.js': '846f121d89',
  './battleship/js/alert.js': '264753832d',
  './chinchon/decks/baraja-libre/oros-1.webp': '740f863677',
  './chinchon/decks/baraja-libre/oros-2.webp': '1de2771991',
  './chinchon/decks/baraja-libre/oros-3.webp': '2f904d4399',
  './chinchon/decks/baraja-libre/oros-4.webp': 'a0995668fa',
  './chinchon/decks/baraja-libre/oros-5.webp': '5da8188491',
  './chinchon/decks/baraja-libre/oros-6.webp': '8281401fef',
  './chinchon/decks/baraja-libre/oros-7.webp': '52c56bb058',
  './chinchon/decks/baraja-libre/oros-8.webp': '79d7c78da8',
  './chinchon/decks/baraja-libre/oros-9.webp': '879e7cc4ee',
  './chinchon/decks/baraja-libre/oros-10.webp': 'de4464b8ec',
  './chinchon/decks/baraja-libre/oros-11.webp': 'e049bfa4ad',
  './chinchon/decks/baraja-libre/oros-12.webp': '936d04d5f4',
  './chinchon/decks/baraja-libre/copas-1.webp': '6be7ed754e',
  './chinchon/decks/baraja-libre/copas-2.webp': '3bf38eaa4a',
  './chinchon/decks/baraja-libre/copas-3.webp': '41f95cc185',
  './chinchon/decks/baraja-libre/copas-4.webp': '4fceabb976',
  './chinchon/decks/baraja-libre/copas-5.webp': '9fbb2e30c2',
  './chinchon/decks/baraja-libre/copas-6.webp': 'c2d2def4b6',
  './chinchon/decks/baraja-libre/copas-7.webp': 'dfa5233464',
  './chinchon/decks/baraja-libre/copas-8.webp': '291465a429',
  './chinchon/decks/baraja-libre/copas-9.webp': 'f4320c894a',
  './chinchon/decks/baraja-libre/copas-10.webp': '9c3dd7883e',
  './chinchon/decks/baraja-libre/copas-11.webp': '834dba27a1',
  './chinchon/decks/baraja-libre/copas-12.webp': 'f9c0f78aea',
  './chinchon/decks/baraja-libre/espadas-1.webp': 'dd6f245d27',
  './chinchon/decks/baraja-libre/espadas-2.webp': 'e563c92882',
  './chinchon/decks/baraja-libre/espadas-3.webp': 'c16169c594',
  './chinchon/decks/baraja-libre/espadas-4.webp': 'd628f47236',
  './chinchon/decks/baraja-libre/espadas-5.webp': '398d30a363',
  './chinchon/decks/baraja-libre/espadas-6.webp': '25ce557681',
  './chinchon/decks/baraja-libre/espadas-7.webp': '8012695fa9',
  './chinchon/decks/baraja-libre/espadas-8.webp': '3631eb626e',
  './chinchon/decks/baraja-libre/espadas-9.webp': '93d78ef161',
  './chinchon/decks/baraja-libre/espadas-10.webp': '9ec59ef5c9',
  './chinchon/decks/baraja-libre/espadas-11.webp': 'a23f415b3c',
  './chinchon/decks/baraja-libre/espadas-12.webp': 'f5994cd273',
  './chinchon/decks/baraja-libre/bastos-1.webp': '468ccf0687',
  './chinchon/decks/baraja-libre/bastos-2.webp': 'f1f5bd80d6',
  './chinchon/decks/baraja-libre/bastos-3.webp': '8a3df90a27',
  './chinchon/decks/baraja-libre/bastos-4.webp': 'd9269c30b1',
  './chinchon/decks/baraja-libre/bastos-5.webp': '553cc4d93d',
  './chinchon/decks/baraja-libre/bastos-6.webp': '2affd17a6e',
  './chinchon/decks/baraja-libre/bastos-7.webp': 'd66a4fc231',
  './chinchon/decks/baraja-libre/bastos-8.webp': '1dba3ab928',
  './chinchon/decks/baraja-libre/bastos-9.webp': 'a3cfa10a0e',
  './chinchon/decks/baraja-libre/bastos-10.webp': '7d78b057ff',
  './chinchon/decks/baraja-libre/bastos-11.webp': '7209bb7702',
  './chinchon/decks/baraja-libre/bastos-12.webp': '8e762a3aa3',
  './chinchon/decks/baraja-libre/back.webp': '202501b5f5',
  './chinchon/decks/anita/oros-1.webp': '19f22f92d3',
  './chinchon/decks/anita/oros-2.webp': '0537c54360',
  './chinchon/decks/anita/oros-3.webp': '32cbd10f79',
  './chinchon/decks/anita/oros-4.webp': 'ac509d66b9',
  './chinchon/decks/anita/oros-5.webp': 'b7170b18d8',
  './chinchon/decks/anita/oros-6.webp': 'e0a2f2bc85',
  './chinchon/decks/anita/oros-7.webp': '18f92c4024',
  './chinchon/decks/anita/oros-8.webp': '27c611f069',
  './chinchon/decks/anita/oros-9.webp': 'abcf0ab660',
  './chinchon/decks/anita/copas-1.webp': '4becb74847',
  './chinchon/decks/anita/copas-2.webp': '6a3006c255',
  './chinchon/decks/anita/copas-3.webp': 'fe10e2db35',
  './chinchon/decks/anita/copas-4.webp': 'd6e6195199',
  './chinchon/decks/anita/copas-5.webp': '0b2aedac0c',
  './chinchon/decks/anita/copas-6.webp': '1b68020f56',
  './chinchon/decks/anita/copas-7.webp': '9d1111b6b6',
  './chinchon/decks/anita/copas-8.webp': '045e1ed5b5',
  './chinchon/decks/anita/copas-9.webp': 'dabff58a23',
  './chinchon/decks/anita/espadas-1.webp': 'a8dcdceb1a',
  './chinchon/decks/anita/espadas-2.webp': 'dfe65e9f44',
  './chinchon/decks/anita/espadas-3.webp': '0044630f41',
  './chinchon/decks/anita/espadas-4.webp': '2960514c83',
  './chinchon/decks/anita/espadas-5.webp': 'da0fa71966',
  './chinchon/decks/anita/espadas-6.webp': 'a0f338ed3e',
  './chinchon/decks/anita/espadas-7.webp': '93afba1c38',
  './chinchon/decks/anita/espadas-8.webp': '9690c2ec58',
  './chinchon/decks/anita/espadas-9.webp': '5562e71da1',
  './chinchon/decks/anita/bastos-1.webp': '65c6a798c6',
  './chinchon/decks/anita/bastos-2.webp': '06226ce243',
  './chinchon/decks/anita/bastos-3.webp': '169cef687e',
  './chinchon/decks/anita/bastos-4.webp': '780ab33b47',
  './chinchon/decks/anita/bastos-5.webp': '8a05d00395',
  './chinchon/decks/anita/bastos-6.webp': 'e41c34ecb2',
  './chinchon/decks/anita/bastos-7.webp': '34f572b2af',
  './chinchon/decks/anita/bastos-8.webp': 'ea53c30395',
  './chinchon/decks/anita/bastos-9.webp': '3ecee8c47d',
  './chinchon/decks/anita/oros-10.webp': '0d11116a99',
  './chinchon/decks/anita/oros-11.webp': '9c3d3611ee',
  './chinchon/decks/anita/oros-12.webp': '8380265f6c',
  './chinchon/decks/anita/copas-10.webp': '18174db502',
  './chinchon/decks/anita/copas-11.webp': 'b04f1b84e4',
  './chinchon/decks/anita/copas-12.webp': 'aab6149f8f',
  './chinchon/decks/anita/espadas-10.webp': 'f56666bf44',
  './chinchon/decks/anita/espadas-11.webp': '6c73f1e748',
  './chinchon/decks/anita/espadas-12.webp': '291489bd7a',
  './chinchon/decks/anita/bastos-10.webp': '859c246d69',
  './chinchon/decks/anita/bastos-11.webp': 'bbf462e682',
  './chinchon/decks/anita/bastos-12.webp': 'c0293b2dd6',
  './chinchon/decks/anita/back.webp': '1edf151aa8',
  './chinchon/decks/anita/betty-win.webp': '620c0e03d7',
  './chinchon/decks/anita/betty-loss.webp': '29bba37d11',
};
// __REST_MANIFEST_END__

// The warm records the manifest it stored under this synthetic cache key, so the NEXT deploy's
// warm can diff against what is actually in the cache it inherits. Never a real asset path.
const MANIFEST_KEY = './__rest-manifest__';

// Warm the non-shell tier. Best-effort by design, but never SILENTLY best-effort (THE LAW ru... [docs/SW-NOTES.md #12]
const WARM_CONCURRENCY = 6;
// ONE-TIME FORCED REFETCH (2026-09-01). The surgical counterpart to PURGE_ALL_CACHES below: ... [docs/SW-NOTES.md #13]
const FORCE_REFETCH = [
  './tic-tac-toe/css/tic-tac-toe.css',
];

async function warmRest() {
  const cache = await caches.open(CACHE);
  for (const p of FORCE_REFETCH) {
    try { await cache.delete(p, { ignoreSearch: true }); } catch { /* nothing to drop */ }
  }
  const oldCaches = [];
  for (const k of await caches.keys()) {
    if (k !== CACHE && k.startsWith('game-hub-')) oldCaches.push(await caches.open(k));
  }
  // The manifest the previous deploy's warm recorded. Checked in the new cache first (a completed
  // warm interrupted only before cleanup), then the caches it inherits. Absent on a fresh install
  // or the first deploy carrying this system - then everything simply fetches, as it always did.
  let stored = null;
  for (const c of [cache, ...oldCaches]) {
    try {
      const res = await c.match(MANIFEST_KEY);
      if (res) { stored = await res.json(); break; }
    } catch { /* unreadable marker: treat as absent */ }
  }
  // Which held-back games this phone's launcher shows (SHOWN_GAMES). Read from the old
  // generation too, so a CACHE bump keeps warming what the phone already plays.
  let shown = [];
  for (const c of [cache, ...oldCaches]) {
    try {
      const res = await c.match(SHOWN_KEY);
      if (res) {
        shown = await res.json();
        if (c !== cache) await cache.put(SHOWN_KEY, new Response(JSON.stringify(shown)));
        break;
      }
    } catch { /* unreadable: warm nothing held back, the launcher re-sends it */ }
  }
  const shownSet = new Set(Array.isArray(shown) ? shown : []);
  const queue = REST.slice();
  const failed = [];
  let carried = 0;
  const worker = async () => {
    for (;;) {
      const path = queue.shift();
      if (path === undefined) return;
      try {
        // Already in the NEW cache (cached on demand by the fetch handler, or by an earlier pass
        // of this warm): one lookup, no network, no copy.
        if (await cache.match(path, { ignoreSearch: true })) continue;
        // Unchanged since the previous deploy (content hash match): carry the previous cache's
        // copy across instead of re-downloading it. Byte-identical to what a fetch would return,
        // so the "coherent snapshot of one deploy" property holds exactly as before.
        if (stored && stored[path] && REST_MANIFEST[path] && stored[path] === REST_MANIFEST[path]) {
          let copied = false;
          for (const c of oldCaches) {
            const prev = await c.match(path, { ignoreSearch: true });
            if (prev) { await cache.put(path, prev); carried++; copied = true; break; }
          }
          if (copied) continue;
          // No old copy to carry (interrupted previous warm): fall through to a real fetch.
        }
        // A LAZY asset is never fetched by the warm - it is downloaded by the fetch handler the [docs/SW-NOTES.md #14]
        if (isLazyAsset(path)) continue;
        const owner = HELD_BACK_OWNER.get(path);
        if (owner) {
          // A held-back file has no hash, so it is carried forward as it is: it is served
          // network-first, so an older copy is only ever the offline fallback.
          let copied = false;
          for (const c of oldCaches) {
            const prev = await c.match(path, { ignoreSearch: true });
            if (prev) { await cache.put(path, prev); carried++; copied = true; break; }
          }
          // A game this phone cannot see is not fetched (BELOW the carry-forward, like LAZY).
          if (copied || !shownSet.has(owner)) continue;
        }
        const res = await fetch(new Request(path, { cache: 'reload' }));
        if (res && res.ok) await cache.put(path, res.clone());
        else failed.push(path);
      } catch { failed.push(path); }
    }
  };
  await Promise.all(Array.from({ length: WARM_CONCURRENCY }, worker));
  if (failed.length) {
    console.warn(`[sw] ${CACHE}: ${failed.length}/${WARMED.length} non-shell assets could not be precached`
      + ' (they will be cached on demand when first opened online):', failed);
  }
  // Record what this warm was built against, THEN retire every other cache. Order matters: the [docs/SW-NOTES.md #15]
  try { await cache.put(MANIFEST_KEY, new Response(JSON.stringify(REST_MANIFEST))); } catch { /* next deploy re-fetches */ }
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
}

// ONE GAME'S FILES, NOW (2026-10-14). A Game Hub message's Play button (js/hub.js openGameFr... [docs/SW-NOTES.md #16]
async function warmGame(dir) {
  const d = String(dir || '');
  if (!/^[a-z0-9-]{2,40}$/.test(d)) return { ok: false, fetched: 0, carried: 0, failed: 0 };
  const prefix = `./${d}/`;
  const queue = REST.filter((p) => p.startsWith(prefix) && !isLazyAsset(p));
  const cache = await caches.open(CACHE);
  const oldCaches = [];
  for (const k of await caches.keys()) {
    if (k !== CACHE && k.startsWith('game-hub-')) oldCaches.push(await caches.open(k));
  }
  let stored = null;
  for (const c of [cache, ...oldCaches]) {
    try { const res = await c.match(MANIFEST_KEY); if (res) { stored = await res.json(); break; } } catch { /* absent */ }
  }
  let fetched = 0, carried = 0, failed = 0;
  const worker = async () => {
    for (;;) {
      const path = queue.shift();
      if (path === undefined) return;
      try {
        if (await cache.match(path, { ignoreSearch: true })) continue;
        if (stored && stored[path] && REST_MANIFEST[path] && stored[path] === REST_MANIFEST[path]) {
          let copied = false;
          for (const c of oldCaches) {
            const prev = await c.match(path, { ignoreSearch: true });
            if (prev) { await cache.put(path, prev); carried++; copied = true; break; }
          }
          if (copied) continue;
        }
        const res = await fetch(new Request(path, { cache: 'reload' }));
        if (res && res.ok) { await cache.put(path, res.clone()); fetched++; } else failed++;
      } catch { failed++; }
    }
  };
  await Promise.all(Array.from({ length: WARM_CONCURRENCY }, worker));
  return { ok: failed === 0, fetched, carried, failed };
}

// ONE-TIME FULL PURGE (2026-08-04). Normally `activate` deletes only caches whose name DIFFE... [docs/SW-NOTES.md #17]
const PURGE_ALL_CACHES = false;

self.addEventListener('install', (event) => {
  // Only the shell blocks the install. The new build goes live as soon as the hub itself is sa... [docs/SW-NOTES.md #18]
  event.waitUntil(
    (async () => {
      if (PURGE_ALL_CACHES) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      const cache = await caches.open(CACHE);
      // ONLY THE CHANGED SHELL FILES ARE DOWNLOADED (2026-10-22). A shell file whose content hash [docs/SW-NOTES.md #19]
      const olds = [];
      for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('game-hub-')) olds.push(await caches.open(k));
      let stored = null;
      for (const c of olds) {
        try { const res = await c.match(MANIFEST_KEY); if (res) { stored = await res.json(); break; } } catch { /* absent */ }
      }
      const carry = [], fetchList = [];
      for (const p of SHELL) {
        if (stored && REST_MANIFEST[p] && stored[p] === REST_MANIFEST[p]) {
          let prev = null;
          for (const c of olds) { prev = await c.match(p, { ignoreSearch: true }); if (prev) break; }
          if (prev) { carry.push([p, prev]); continue; }
        }
        fetchList.push(p);
      }
      // Each body is read as it arrives: a response left unread holds its connection open, and
      // with ~60 at once the browser's per-host limit stalled the install for ever (found in a
      // real browser before this shipped). Held in memory (~1.6 MB at most) until all are in.
      const fetched = await Promise.all(fetchList.map(async (p) => {
        const res = await fetch(new Request(p, { cache: 'reload' }));
        if (!res || !res.ok) throw new Error(`[sw] shell install: ${p} answered ${res && res.status}`);
        const body = await res.blob();
        return [p, new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })];
      }));
      for (const [p, res] of carry.concat(fetched)) await cache.put(p, res);
      await self.skipWaiting();
    })()
  );
});

// The hub header's version pill asks the ACTIVE worker which build it runs. [docs/SW-NOTES.md #20]
let _warmChain = Promise.resolve();
function queueWarm() {
  _warmChain = _warmChain.then(() => warmRest()).catch((err) => console.warn('[sw] precache warm failed', err));
  return _warmChain;
}

// The hub says which held-back games this phone's launcher shows (js/hub.js, after each launcher
// paint, only when the list changes). Stored in the current cache; a newly shown game is warmed now.
async function noteShownGames(ids) {
  const want = [...new Set(ids.filter((id) => typeof id === 'string' && HELD_BACK[id]))].sort();
  const cache = await caches.open(CACHE);
  let had = [];
  try { const res = await cache.match(SHOWN_KEY); if (res) had = await res.json(); } catch { /* treat as none */ }
  if (JSON.stringify(had) === JSON.stringify(want)) return;
  await cache.put(SHOWN_KEY, new Response(JSON.stringify(want)));
  if (want.some((id) => !had.includes(id))) await queueWarm();
}

// The held-back games switched live (LIVE_HELD), read once per worker life from the cache.
let _liveHeld = null;
function liveHeld() {
  if (!_liveHeld) {
    _liveHeld = (async () => {
      for (const name of [CACHE, ...(await caches.keys())]) {
        try {
          const res = await (await caches.open(name)).match(LIVE_KEY);
          if (res) return new Set(await res.json());
        } catch { /* unreadable: try the next */ }
      }
      return new Set();
    })().catch(() => new Set());
  }
  return _liveHeld;
}
const _heldRefreshedAt = new Map();
const HELD_REFRESH_MS = 2 * 60 * 1000;
async function noteLiveHeld(ids) {
  const want = [...new Set(ids.filter((id) => typeof id === 'string' && HELD_BACK[id]))].sort();
  _liveHeld = Promise.resolve(new Set(want));
  const cache = await caches.open(CACHE);
  await cache.put(LIVE_KEY, new Response(JSON.stringify(want)));
  // Refresh each live game's files as a SET, so a cached copy never mixes two builds for long.
  const queue = [];
  for (const id of want) {
    if (Date.now() - (_heldRefreshedAt.get(id) || 0) < HELD_REFRESH_MS) continue;
    _heldRefreshedAt.set(id, Date.now());
    queue.push(...HELD_BACK[id]);
  }
  const worker = async () => {
    for (let path; (path = queue.shift()) !== undefined;) {
      try {
        const res = await fetch(new Request(path, { cache: 'no-cache' }));
        if (res && res.ok) await cache.put(path, res);
      } catch { /* offline: the cached copy stays */ }
    }
  };
  await Promise.all(Array.from({ length: WARM_CONCURRENCY }, worker));
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'GET_VERSION') {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ type: 'VERSION', cache: CACHE, important: IMPORTANT_SINCE });
  }
  if (event.data && event.data.type === 'LIVE_HELD' && Array.isArray(event.data.ids)) {
    event.waitUntil(noteLiveHeld(event.data.ids).catch((err) => console.warn('[sw] LIVE_HELD failed', err)));
  }
  if (event.data && event.data.type === 'SHOWN_GAMES' && Array.isArray(event.data.ids)) {
    event.waitUntil(noteShownGames(event.data.ids).catch((err) => console.warn('[sw] SHOWN_GAMES failed', err)));
  }
  if (event.data && event.data.type === 'WARM_GAME') {
    const port = event.ports && event.ports[0];
    const reply = (r) => { if (port) port.postMessage(Object.assign({ type: 'WARMED' }, r)); };
    event.waitUntil(warmGame(event.data.dir).then(reply, () => reply({ ok: false, failed: 1 })));
  }
});

// --- PUSH NOTIFICATIONS (2026-09-23) ------------------------------------------------------... [docs/SW-NOTES.md #21]
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : '' }; }
  const title = String(d.title || 'Game Hub');
  const opts = {
    body: String(d.body || ''),
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    // One notification per match: a second turn in the same game replaces the first.
    tag: String(d.tag || 'game-hub'),
    renotify: true,
    data: { url: String(d.url || './'), game: String(d.game || ''), with: String(d.with || ''), name: String(d.name || ''), match: String(d.match || '') },
  };
  // RECEIPT (2026-11-29, Matt: "I didn't get either of these"): Apple took both (201) and nothing showed whether
  // the phone did. Each push this worker gets is noted in IndexedDB (gh-push), shown or not; the hub reports and
  // clears the list on its next open (js/push.js takePushReceipts, js/open-log.js 'push').
  event.waitUntil(self.registration.showNotification(title, opts).then(
    () => { syncBadge(); return notePushReceipt({ t: Date.now(), tag: opts.tag, ok: 1 }); },
    (err) => notePushReceipt({ t: Date.now(), tag: opts.tag, ok: 0, err: String(err).slice(0, 120) }).then(() => { throw err; })));
});

function notePushReceipt(rec) {
  return new Promise((resolve) => {
    try {
      const q = indexedDB.open('gh-push', 1);
      q.onupgradeneeded = () => { try { q.result.createObjectStore('r', { autoIncrement: true }); } catch { /* exists */ } };
      q.onerror = () => resolve();
      q.onsuccess = () => {
        const db = q.result;
        try {
          const tx = db.transaction('r', 'readwrite');
          tx.objectStore('r').add(rec);
          tx.oncomplete = tx.onerror = tx.onabort = () => { db.close(); resolve(); };
        } catch { db.close(); resolve(); }
      };
    } catch { resolve(); }
  });
}

// TAP: bring the hub forward, onto the game the notification is about. An open window is told by
// message (it may be mid-game; js/hub.js decides what is safe); otherwise a fresh one opens on
// `?open=<game>`, which js/hub.js reads once after the launcher paints.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  syncBadge();
  const data = event.notification.data || {};
  // WHICH MATCH (2026-09-24). Matt: "when i click on the connect 4 hoops notification, it take... [docs/SW-NOTES.md #22]
  const tag = String(event.notification.tag || '');
  // Cup Pong's payload names its match outright (`match`, 2026-09-28) and tags it `cuppong-<id>`.
  // Every challenge game's tag is `<node>-<matchId>` (2026-10-14: Darts, Flick Soccer and the rest
  // too, as a fallback should a payload ever arrive without `match`).
  const tagged = /^(?:hoops|cuppong|darts|flicksoccer|archery|chinchon|escoba|skee)-([A-Za-z0-9_-]{4,40})$/.exec(tag);
  const match = String(data.match || (tagged ? tagged[1] : ''));
  const u0 = new URL(data.url || './', self.registration.scope);
  if (match) u0.searchParams.set('match', match);
  const url = u0.href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const scope = self.registration.scope;
    const bare = (u) => u.split(/[?#]/)[0];
    // The hub itself is told by message. Any other page of ours (the profile page, a standalone
    // game) is sent to the hub's URL instead, since only the hub knows how to open a game.
    const hub = wins.find((w) => bare(w.url) === scope || bare(w.url) === scope + 'index.html');
    if (hub) {
      try { await hub.focus(); } catch { /* iOS may refuse; the message still lands */ }
      hub.postMessage({ type: 'OPEN_GAME', game: data.game || '', with: data.with || '', name: data.name || '', match });
      return;
    }
    const ours = wins.find((w) => w.url.startsWith(scope));
    if (ours && typeof ours.navigate === 'function') {
      try { await ours.focus(); await ours.navigate(url); return; } catch { /* fall through to a new window */ }
    }
    await self.clients.openWindow(url);
  })());
});

// APP ICON BADGE (2026-10-14). Matt: "Can we get badge notifications on the app icon when th... [docs/SW-NOTES.md #23]
async function syncBadge() {
  try {
    const nav = self.navigator;
    if (!nav || typeof nav.setAppBadge !== 'function') return;
    const shown = await self.registration.getNotifications().catch(() => null);
    // An unknown count (no getNotifications) after a push still badges: 1, never nothing.
    const n = shown ? shown.length : 1;
    if (n > 0) await nav.setAppBadge(n);
    else if (typeof nav.clearAppBadge === 'function') await nav.clearAppBadge();
  } catch { /* a badge is a nicety; the notification already showed */ }
}

self.addEventListener('activate', (event) => {
  // Old caches are NOT deleted here any more (2026-08-23). They are warmRest()'s copy source f... [docs/SW-NOTES.md #24]
  event.waitUntil(
    self.clients.claim()
      // Warm the heavy tier only once the worker is claimed and serving. Deliberately NOT awaited [docs/SW-NOTES.md #25]
      .then(() => { queueWarm(); })
  );
});

// Immutable static assets (images, fonts) â€” served cache-first so re-created [docs/SW-NOTES.md #26]
const STATIC_RE = /\.(webp|png|jpe?g|gif|svg|woff2?|ttf)$/i;

// The REST tier's own paths, for the cache-first branch below. [docs/SW-NOTES.md #27]
// Held-back file pathname -> its hub id (the LIVE_HELD check in the fetch handler).
const HELD_PATH_OWNER = new Map([...HELD_BACK_OWNER].map(([p, id]) => [new URL(p, self.location.href).pathname, id]));
const DEV_FRESH_PATHS = new Set([...HELD_BACK_OWNER.keys()].map((p) => new URL(p, self.location.href).pathname));
// A file from an OLDER cache is used only if that cache recorded the SAME content hash for it: every
// listed file since 2026-12-21, LAZY ones since 2026-12-03. Until the warm reaches a changed file, the
// older copy is the previous build's, and a new module beside an old one it imports fails to load
// (Battleship, Ana's iPhone, v1272). A changed file is fetched instead. [docs/SW-NOTES.md #35]
const ASSET_KEYS = new Map([...REST, ...SHELL].map((p) => [new URL(p, self.location.href).pathname, p]));
const _olderManifests = new Map();   // cache name -> its manifest, read once per worker life
async function olderManifest(name, cache) {
  if (_olderManifests.has(name)) return _olderManifests.get(name);
  const m = await cache.match(MANIFEST_KEY);
  const man = m ? await m.json() : null;
  if (man) _olderManifests.set(name, man);
  return man;
}
async function olderSame(req, pathname) {
  const key = ASSET_KEYS.get(pathname);
  if (!key) return caches.match(req, { ignoreSearch: true });   // not a listed file: no hash to compare
  const want = REST_MANIFEST[key];
  if (!want) return null;
  for (const k of await caches.keys()) {
    if (k === CACHE || !k.startsWith('game-hub-')) continue;
    try {
      const c = await caches.open(k);
      const res = await c.match(req, { ignoreSearch: true });
      if (!res) continue;
      const man = await olderManifest(k, c);
      if (man && man[key] === want) return res;
    } catch { /* unreadable: not trusted */ }
  }
  return null;
}
const CACHE_FIRST_PATHS = new Set(
  [...REST, ...SHELL_CACHE_FIRST]
    .filter((p) => !HELD_BACK_OWNER.has(p))
    .map((p) => new URL(p, self.location.href).pathname));
// A NEW FILE IN AN UNRELEASED GAME NEEDS NO ASSETS ENTRY (2026-10-22): adding one to ASSETS ... [docs/SW-NOTES.md #28]
const HELD_DIRS = [...new Set([...HELD_BACK_OWNER.keys()].map((p) => p.replace(/^\.\//, '').split('/')[0]))]
  .map((d) => new URL(`./${d}/`, self.location.href).pathname);
const isDevFresh = (path) => DEV_FRESH_PATHS.has(path)
  || (!CACHE_FIRST_PATHS.has(path) && HELD_DIRS.some((d) => path.startsWith(d)));

// How long a code/markup request waits on the network before the cached copy is served instead.
// Long enough that a merely-average connection still wins the race (and the player keeps getting
// the freshest build), short enough that a bad one never makes the hub feel broken.
const NET_TIMEOUT_MS = 2500;
const TIMED_OUT = Symbol('timed-out');
function deadline(ms) {
  return new Promise((resolve) => setTimeout(() => resolve(TIMED_OUT), ms));
}

// "The network is bad right now" latch. [docs/SW-NOTES.md #29]
const SLOW_LATCH_MS = 10000;
let _slowUntil = 0;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // THE HOLE EDITOR IS NOT PART OF THE APP (2026-09-23). It lives under this worker's scope, s... [docs/SW-NOTES.md #30]
  if (sameOrigin && (url.pathname.includes('/hole-editor/') || (req.referrer && new URL(req.referrer).pathname.includes('/hole-editor/')))) return;

  // Cache-first for immutable same-origin assets: images and fonts (which are versioned by the [docs/SW-NOTES.md #31]
  if (sameOrigin && req.mode !== 'navigate' && !isDevFresh(url.pathname)
      && (STATIC_RE.test(url.pathname) || CACHE_FIRST_PATHS.has(url.pathname))) {
    event.respondWith((async () => {
      const cur = await caches.open(CACHE);
      const cached = (await cur.match(req, { ignoreSearch: true }))
        || (await olderSame(req, url.pathname));
      if (cached) return cached;
      try {
        // `cache: 'reload'` is LOAD-BEARING, for the same reason it is on the network-first path [docs/SW-NOTES.md #32]
        const res = await fetch(new Request(req, { cache: 'reload' }));
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; }
        // An error page (a deploy being swapped in) is worse than an older copy, as is no network at all.
        return (await caches.match(req, { ignoreSearch: true })) || res;
      } catch (err) {
        const fallback = await caches.match(req, { ignoreSearch: true });
        if (fallback) return fallback;
        throw err;
      }
    })());
    return;
  }

  event.respondWith((async () => {
    // Network-first WITH A DEADLINE, falling back to the cached copy. [docs/SW-NOTES.md #33]
    const net = fetch(new Request(req, { cache: 'reload' })).then((res) => {
      if (res && res.ok && new URL(req.url).origin === self.location.origin) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => { /* cache full/evicted */ });
      }
      return res;
    });
    // A rejection is handled at both await sites below, but on the deadline path neither of them is
    // still listening; without this the failure would surface as an unhandled rejection in the SW.
    net.catch(() => { /* handled below, or deliberately ignored on the deadline path */ });

    // Current cache first, then any older generation still alive mid-warm (same creation-order
    // reasoning as the cache-first branch above).
    const cur = await caches.open(CACHE);
    const cached = (await cur.match(req, { ignoreSearch: true }))
      || (await caches.match(req, { ignoreSearch: true }));

    // A held-back game switched live: the cached copy at once; `net` refreshes it behind.
    const heldOwner = cached && sameOrigin ? HELD_PATH_OWNER.get(url.pathname) : null;
    if (heldOwner && (await liveHeld()).has(heldOwner)) return cached;

    if (!cached) {
      try {
        return await net;
      } catch (err) {
        // Offline (or fetch failed) with nothing cached: the hub shell is the last resort, and
        // only for a navigation.
        if (req.mode === 'navigate') {
          const shell = await caches.match('./');
          if (shell) return shell;
        }
        throw err;
      }
    }

    // A recent request already proved this connection is slower than the deadline: don't make this
    // one re-prove it. Serve the cached copy now; `net` is already in flight and refreshes the cache.
    if (Date.now() < _slowUntil) return cached;

    try {
      const res = await Promise.race([net, deadline(NET_TIMEOUT_MS)]);
      if (res === TIMED_OUT) {
        // The network lost the race: serve the cached copy now, and latch so the rest of this page
        // load skips straight to cache instead of stalling once per module in the graph.
        _slowUntil = Date.now() + SLOW_LATCH_MS;
        return cached;
      }
      // A 404/503 IS NOT AN ANSWER when we are holding a good copy (2026-08-11). [docs/SW-NOTES.md #34]
      if (!res || !res.ok) return cached;
      return res;
    } catch {
      return cached;   // offline, or the request failed outright
    }
  })());
});
