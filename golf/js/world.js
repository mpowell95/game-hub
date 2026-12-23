// golf/js/world.js - A COURSE ON ONE REAL MAP (2026-12-03, Bay Club).
//
// Matt: "can we make it like the real course? so you could even scroll over to different holes if
// you wanted? and some holes you start on the left or right or top of the screen?" ... "yes that
// looks awesome. We'll eventually build out the full course btw".
//
// A course file written this way holds every shape ONCE, in yards east (x) and north (y) of a fixed
// point, plus each hole's FRAME on that map: `{ e0, n0, phi }` = where its tee sits and the compass
// bearing it plays at (holes.js `holeToWorld` / `worldToHole`). `courseMap` turns the map into each
// hole's own frame at load (tee at [0, 5], +y toward the green), so EVERY rule in the engine runs
// exactly as on a designed hole: the lie, the trees, the slope, the run-out, the putt. Only three
// things are the course's: the picture (one map, painted once, north up), the camera (it scrolls
// over the whole map) and the ground (one height grid, read through the frame).
//
// A ball that lands on another hole is played from there: that hole's grass, sand and trees are in
// this hole's surfaces too. Another hole's green plays as fringe (it is not this hole's green).

import { treesOf, worldToHole, decodeTerrain, grassReader } from './holes.js';

/** Build a course's map and a hole factory.
 *  `M` = { bounds, greens: [{n, poly}], surfaces: [{kind, poly} | {kind, of}], decor, terrain, trees? }
 *  (`of` = an index into `greens`: a `fringe` is that green's collar, a `green` the green itself).
 *  Returns `{ map, hole(spec) }`; `map` is a hole-shaped object of the whole map (what render.js
 *  paints), `hole` makes one playable hole. */
export function courseMap(M, { treeTypes, belts, collar, slopeFrom }) {
  const greens = M.greens.map((g) => g.poly);
  const collars = M.greens.map((g) => (g.n ? collar(g.poly) : null));
  const surfaces0 = M.surfaces.map((s) => (s.of == null ? s
    : { kind: s.kind, poly: s.kind === 'fringe' ? collars[s.of] : greens[s.of], of: s.of }));
  // TEE BOXES ON TOP (2026-12-12, a bug report from play): the collar drawn round every green is the game's, not the
  // map's, and on Worcester 4 it covered 71 % of the tee box beside hole 3's green, so the ball started on "fringe".
  // Tees go last, as on a designed hole ("the tee polygon is painted LAST"): painted on top and they win the lie.
  const surfaces = surfaces0.filter((s) => s.kind !== 'tee').concat(surfaces0.filter((s) => s.kind === 'tee'));
  const terrain = decodeTerrain(M.terrain);
  const deepAt = deepReader(M.deep);
  // The grass types (2026-12-03): long rough, fescue and pine straw, as even-odd loops on the map.
  const grass = M.grass || null;
  const grassAt = grassReader(grass);
  const map = {
    n: 0, isMap: true, bigMap: true, base: 'trees', bounds: M.bounds, surfaces, greens: M.greens,
    treeTypes, trees: unpackTrees(M.trees, treeTypes), treeBelts: belts, decor: M.decor, terrain, deepAt, grass, grassAt,   // `trees`: hand-placed, on the map (Fresh Pond's rough)
  };
  let mapTrees = null;
  const allTrees = () => mapTrees || (mapTrees = treesOf(map));

  function hole({ n, par, cardYards, frame, route, pins, view, slope }) {
    const T = (p) => worldToHole(frame, p[0], p[1]);
    const TP = (poly) => poly.map(T);
    const gi = M.greens.findIndex((g) => g.n === n);
    if (gi < 0) throw new Error(`[golf] map has no green for hole ${n}`);
    const hs = surfaces.map((s) => {
      if (s.of === gi && s.kind === 'green') return { kind: 'green', poly: 'green' };
      if (s.kind === 'green') return { kind: 'fringe', poly: TP(s.poly) };   // another hole's green
      return { ...s, poly: TP(s.poly) };   // with a roof's colour, or that it is a parking lot
    });
    // The hole's box: the whole map, turned into this frame (the camera keeps to the map itself).
    const b = M.bounds;
    const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(T);
    const bounds = {
      minX: Math.floor(Math.min(...corners.map((p) => p[0]))), maxX: Math.ceil(Math.max(...corners.map((p) => p[0]))),
      minY: Math.floor(Math.min(...corners.map((p) => p[1]))), maxY: Math.ceil(Math.max(...corners.map((p) => p[1]))),
    };
    const h = {
      n, par, cardYards, route, tee: [0, 5], pin: [...pins[0]], pins, bounds, view, frame, map, bigMap: true,
      // The deep woods, read through this hole's frame (holes.js surfaceAt / treesOf, render.js).
      deepAt: deepAt ? (x, y) => { const s = Math.sin(frame.phi); const c = Math.cos(frame.phi); const yy = y - 5; return deepAt(frame.e0 + x * c + yy * s, frame.n0 - x * s + yy * c); } : null,
      grassAt: grassAt ? (x, y, under) => { const s = Math.sin(frame.phi); const c = Math.cos(frame.phi); const yy = y - 5; return grassAt(frame.e0 + x * c + yy * s, frame.n0 - x * s + yy * c, under); } : null,
      base: 'trees',
      surfaces: hs,
      green: { poly: TP(greens[gi]), slope: slopeFrom(slope) },
      treeTypes,
      treeBelts: [],
      decor: M.decor.map((d) => ({ kind: d.kind, poly: TP(d.poly) })),
      terrain: { ...terrain, f: frame },
    };
    // The grass loops in this frame, for a picture of the hole (render.js), made when first asked.
    let myGrass = null;
    Object.defineProperty(h, 'grass', {
      enumerable: false,
      get() { return grass && (myGrass || (myGrass = grass.map((g) => ({ ...g, loops: g.loops.map(TP) })))); },
    });
    // The map's trees, in this frame, made the first time anything asks (a few thousand of them).
    let mine = null;
    Object.defineProperty(h, 'trees', {
      enumerable: true,
      get() {
        if (!mine) mine = allTrees().map((t) => { const [x, y] = T([t.x, t.y]); return { ...t, x, y }; });
        return mine;
      },
    });
    /** Only the map's trees inside box `b` (this hole's yards) + `pad`, in this frame: for a picture
     *  of the hole (the setup screen's), without turning all of a course's trees for every hole. */
    Object.defineProperty(h, 'treesIn', {
      enumerable: false,
      value(b, pad = 0) {
        const s = Math.sin(frame.phi); const c = Math.cos(frame.phi);
        const out = [];
        for (const t of allTrees()) {
          const de = t.x - frame.e0; const dn = t.y - frame.n0;
          const x = de * c - dn * s; const y = de * s + dn * c + 5;
          if (x >= b.minX - pad && x <= b.maxX + pad && y >= b.minY - pad && y <= b.maxY + pad) out.push({ ...t, x, y });
        }
        return out;
      },
    });
    return h;
  }
  return { map, hole };
}

/** A real course's REAL TREES (2026-12-23, Heritage CC, from the laser scan; tools/build-heritage.mjs packs them):
 *  `{ x0, y0, u, p }`, 7 characters a tree: x (2), y (2) in `u` yards, crown radius (1) in 0.2 yd, height (1) in
 *  0.75 yd, type (1). Unpacked to the game's tree: `s` scales the type's crown and trunk, `h` is its own height.
 *  A plain list (the other courses) is handed back as it is. */
export function unpackTrees(T, treeTypes) {
  if (!T || !T.p) return T || [];
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const at = {}; for (let i = 0; i < 64; i++) at[A[i]] = i;
  const out = [];
  for (let i = 0; i + 7 <= T.p.length; i += 7) {
    const c = (k) => at[T.p[i + k]];
    const type = +T.p[i + 6];
    out.push({ x: T.x0 + (c(0) * 64 + c(1)) * T.u, y: T.y0 + (c(2) * 64 + c(3)) * T.u, type,
      s: (c(4) * 0.2) / treeTypes[type].canopy, h: c(5) * 0.75 });
  }
  return out;
}

/** THE DEEP WOODS (2026-12-03): `{x0, y0, step, cols, rows, runs}` from the course file (rows of
 *  run lengths, base 36, first run open) -> `deepAt(e, n)`, true where the map is solid forest (no
 *  single trees, drawn as one wood, a ball at rest there is out of bounds). Null when absent. */
export function deepReader(D) {
  if (!D || !D.runs) return null;
  const bits = new Uint8Array(D.cols * D.rows);
  D.runs.split(',').forEach((row, r) => {
    let c = 0; let on = false;
    for (const t of row.split('.')) { const n = parseInt(t, 36); if (on) bits.fill(1, r * D.cols + c, r * D.cols + c + n); c += n; on = !on; }
  });
  return (e, n) => {
    const c = Math.round((e - D.x0) / D.step); const r = Math.round((n - D.y0) / D.step);
    return c >= 0 && r >= 0 && c < D.cols && r < D.rows && bits[r * D.cols + c] === 1;
  };
}
