// golf/js/holes.js - the hole-data geometry layer: containment, the lie lookup, deterministic
// tree-belt expansion, slope sampling, and validateHole().
//
// PURE and DOM-free, so golf/js/test.js can exercise all of it headless. The format itself is
// documented in golf/CLAUDE.md, "The hole-data format" - read that before changing anything here,
// because the renderer, the lie lookup, the tree collision test and the putting break all read
// these same objects and a change here moves all four.
//
// Units: YARDS everywhere, including tree and ball height. x runs across the hole (right
// positive), y runs up it away from the tee.

/** Every surface kind, and the only ones a hole may name. Each is a row in LIES (clubs.js). */
export const SURFACE_KINDS = new Set([
  'tee', 'fairway', 'fringe', 'lightRough', 'heavyRough',
  'fairwayBunker', 'greensideBunker', 'trees', 'green', 'water',
  // SWAMP IS NOT WATER (2026-09-22, docs/HANDOFF-GOLF-OBJECTS.md section 2). No penalty stroke and
  // no drop prompt: the ball simply stops dead where it lands and comes out at 55 % power. It is
  // the hazard that costs you the shot rather than a stroke, and it is the only surface added
  // since Stage B, so the closed set really is closed - a `kind` not on this list is an error.
  'swamp',
  // TALL GRASS (2026-09-23): long uncut grass you play out of (clubs.js LIES.tallGrass). Laid at
  // the water layer like a swamp, as `kind: 'tallGrass'` on a water/cross entry.
  'tallGrass',
  // OUT OF BOUNDS (2026-09-24): an area, marked by white stakes, where a ball may not come to rest
  // (shot.js: stroke and distance). Laid at the water layer as `kind: 'oob'` on a water entry.
  'oob',
  // THE GRASS TYPES (2026-12-03, Matt: "build the grass types mockup", docs/mockups/golf/grass-types.html):
  // long rough and fescue farther from the short grass, pine straw on the floor at the edge of the
  // woods, a sandy waste area. On a real course they come from the map's `grass` field (world.js),
  // and any hole may also name them as surfaces.
  'longRough', 'fescue', 'pineStraw', 'wasteArea',
]);

/** Ray-cast point-in-polygon. Winding order is irrelevant, which is why hole data never states
 *  one. `poly` is [[x,y], ...]; a point exactly on an edge may land either way, and nothing here
 *  depends on which (a lie one yard either side plays the same). */
export function pointInPoly(pt, poly) {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Does this closed polygon cross itself? Returns `[i, j]` - the two edge indices that cross -
 *  or null. O(n^2) over the edges, which is fine for the 10-80 point outlines a hole carries.
 *
 *  Written for the hole editor (Matt, 2026-09-16: the validator's concern is *"self intersecting
 *  polygons and the like"*). Until then nothing checked this: the generator's backward-point
 *  guard in holegen.js is the only thing that PREVENTS a bow tie, and a hand-edited outline has no
 *  such guard. A self-intersecting polygon makes the ray-cast lie lookup report "outside" for a
 *  ball plainly standing on the fairway, and nothing at runtime would say why.
 *
 *  Adjacent edges share a vertex and are skipped; only a proper crossing counts (touching at an
 *  endpoint, or collinear overlap, is left alone - a traced outline that kisses itself is not the
 *  bug this exists to catch, and all 728 polygons shipped on 2026-09-16 pass). */
export function polySelfIntersects(poly) {
  const n = poly.length;
  if (n < 4) return null;
  const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  for (let i = 0; i < n; i++) {
    const a = poly[i]; const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;              // the closing edge is adjacent to the first
      const c = poly[j]; const d = poly[(j + 1) % n];
      const o1 = orient(a, b, c); const o2 = orient(a, b, d);
      const o3 = orient(c, d, a); const o4 = orient(c, d, b);
      if (o1 && o2 && o3 && o4 && o1 !== o2 && o3 !== o4) return [i, j];
    }
  }
  return null;
}

/** Remove the SMALL loops a smoothed or offset outline can fold into (2026-09-16): where two
 *  edges cross and the arc between them is at most `maxLoop` vertices, that arc is cut out and
 *  the outline runs straight through the crossing. Anything bigger is left for validateHole to
 *  report - a shape whose two halves cross is a drawing to look at, not a kink to tidy. Found on
 *  the first real editor export: a traced bunker's last three points doubled back on themselves,
 *  and a drawn green's fringe (its outline pushed out 6 yd) folded over inside a notch. */
export function dropLoops(poly, maxLoop = 8) {
  let pts = poly.slice();
  for (let guard = 0; guard < 64; guard++) {
    const x = polySelfIntersects(pts);
    if (!x) return pts;
    const [i, j] = x;
    if (j - i > maxLoop || pts.length - (j - i) < 3) return pts;
    pts = [...pts.slice(0, i + 1), ...pts.slice(j + 1)];   // vertices i+1..j are the loop
  }
  return pts;
}

export function bboxOf(poly) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** The green's outline is written ONCE, in `hole.green.poly`, and referenced from `surfaces` by
 *  the string 'green'. Two copies of that outline would drift, and a green whose lie boundary
 *  differs from its drawn edge is the yards/feet readout flickering along the fringe. */
export function polyOf(surface, hole) {
  return surface.poly === 'green' ? hole.green.poly : surface.poly;
}

/** IS THIS POINT ON A CART PATH? (2026-12-10, Matt: "Just be a much bigger bounce anytime the ball hits a cart
 *  path"). The paths are `decor` shapes of kind 'path' (drawn, and until now read by nothing at play time); a real
 *  course carries a few hundred, so each hole keeps their boxes and a point tests only the ones it is inside. */
const PATHS = new WeakMap();
export function pathAt(hole, x, y) {
  if (!hole || !Array.isArray(hole.decor)) return false;
  let ps = PATHS.get(hole);
  if (!ps) {
    ps = [];
    for (const d of hole.decor) if (d && (d.kind === 'path' || d.kind === 'road') && Array.isArray(d.poly) && d.poly.length >= 3) ps.push({ poly: d.poly, box: bboxOf(d.poly) });
    PATHS.set(hole, ps);
  }
  for (const p of ps) {
    const b = p.box;
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
    if (pointInPoly([x, y], p.poly)) return true;
  }
  return false;
}

/** What is the ball lying on? The LAST surface polygon containing the point wins, so the same
 *  ordering drives the paint and the lie - what the player sees is what they are standing on.
 *  Anything no polygon covers is `hole.base`. */
export function surfaceAt(hole, x, y) {
  const k = surfaceAt0(hole, x, y);
  return hole.grassAt ? hole.grassAt(x, y, k) || k : k;
}
function surfaceAt0(hole, x, y) {
  // A real course (Bay Club, 2026-12-03) carries every shape on the map, several hundred of them, and
  // almost none are anywhere near the ball: a grid of 40 yd cells lists, per cell, the shapes whose box
  // touches it (highest paint order first), so a lookup tests a handful. Only on such a map
  // (`bigMap`): its shapes are fixed at load, while the hole editor moves a designed hole's points in
  // place, which a cached index would not see.
  if (hole.bigMap) {
    const G = surfaceGrid(hole);
    const cell = G.cells.get(`${Math.floor(x / 40)},${Math.floor(y / 40)}`);
    if (cell) {
      for (const i of cell) {
        const s = hole.surfaces[i]; const bb = G.boxes[i];
        if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) continue;
        // A `trees` shape = the real edge of the woods (Heritage CC, 2026-12-23): the deep woods inside it are out.
        if (pointInPoly([x, y], polyOf(s, hole))) { if (s.kind === 'trees') break; return s.kind; }
      }
    }
    if (hole.deepAt && hole.deepAt(x, y)) return 'oob';
    return hole.base;
  }
  for (let i = hole.surfaces.length - 1; i >= 0; i--) {
    const s = hole.surfaces[i];
    const poly = polyOf(s, hole);
    if (pointInPoly([x, y], poly)) return s.kind;
  }
  // THE DEEP WOODS (2026-12-03, a real course's map; world.js `deepReader`): out of bounds.
  if (hole.deepAt && hole.deepAt(x, y)) return 'oob';
  return hole.base;
}
const GRIDS = new WeakMap();
function surfaceGrid(hole) {
  let G = GRIDS.get(hole.surfaces);
  if (G) return G;
  G = { cells: new Map(), boxes: [] };
  for (let i = hole.surfaces.length - 1; i >= 0; i--) {
    const bb = bboxOf(polyOf(hole.surfaces[i], hole));
    G.boxes[i] = bb;
    for (let cx = Math.floor(bb.minX / 40); cx <= Math.floor(bb.maxX / 40); cx++) {
      for (let cy = Math.floor(bb.minY / 40); cy <= Math.floor(bb.maxY / 40); cy++) {
        const k = `${cx},${cy}`; let a = G.cells.get(k); if (!a) G.cells.set(k, a = []); a.push(i);
      }
    }
  }
  GRIDS.set(hole.surfaces, G);
  return G;
}

/** THE GRASS FIELD (2026-12-03, Matt: "build the grass types mockup"): `grass` = [{kind, within,
 *  loops}], lowest first. Each entry turns the ground `within` (lightRough, or the woods floor
 *  `trees`) into `kind` inside its loops, read even-odd (a loop inside a loop is a hole), which is
 *  exactly how render.js fills them: what is painted is what the ball lies on.
 *  Returns `grassAt(x, y, under)` -> a kind, or null. */
export function grassReader(grass) {
  if (!grass || !grass.length) return null;
  const G = grass.map((g) => ({ kind: g.kind, within: g.within, loops: g.loops.map((l) => ({ l, bb: bboxOf(l) })) }));
  return (x, y, under) => {
    for (let i = G.length - 1; i >= 0; i--) {
      const g = G[i];
      if (g.within !== under) continue;
      let inside = false;
      for (const { l, bb } of g.loops) {
        if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) continue;
        if (pointInPoly([x, y], l)) inside = !inside;
      }
      if (inside) return g.kind;
    }
    return null;
  };
}

// --- A HOLE ON A REAL MAP (2026-12-03, Bay Club) -------------------------------------------------
//
// Matt: "can we make it like the real course? so you could even scroll over to different holes ...
// some holes you start on the left or right or top of the screen". A hole may carry `frame`
// = { e0, n0, phi }: where it sits on its course's map (yards east and north). The hole's own
// point [0, 5] (the tee) is map point (e0, n0), and its +y runs at compass bearing `phi` (radians,
// clockwise from north). Play stays in the hole's own frame; only the map, the camera and the
// shared ground are the course's.
export function holeToWorld(f, x, y) {
  const s = Math.sin(f.phi); const c = Math.cos(f.phi); const yy = y - 5;
  return [f.e0 + x * c + yy * s, f.n0 - x * s + yy * c];
}
export function worldToHole(f, e, n) {
  const s = Math.sin(f.phi); const c = Math.cos(f.phi); const de = e - f.e0; const dn = n - f.n0;
  return [de * c - dn * s, de * s + dn * c + 5];
}

// --- tree belts ---------------------------------------------------------------------------------
//
// A belt is a polygon filled with trees at a spacing, expanded at load into ordinary tree objects.
// The belts lining a hole are hundreds of trees and must not be hundreds of hand-written entries,
// but there must still be exactly ONE collision path - so this produces the same objects the
// `trees` list holds, and everything downstream sees one flat array.
//
// mulberry32, seeded per belt: the same belt is the same trees on every device and in every test
// run. A belt that reshuffled per load would make a hole play differently each visit and make any
// reachability measurement meaningless.
export function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How far apart belt trees stand, as a multiple of their canopy RADIUS, when the authored spacing
 *  would leave them apart. [MEASURED] the reference's belt runs ~87 px between crowns against a
 *  ~155 px crown - a pitch of 0.56 diameters, so 1.12 radii. */
export const BELT_PITCH = 1.15;

/** A single tree's SIZE, as a multiple of its type's `canopy` and `trunk` (2026-09-06).
 *
 *  Matt: *"Make some trees bigger. Like their diameter and circumference. But keep them spread out
 *  and stuff."* Every tree in a belt was drawn at exactly its type's canopy, so a wood was one
 *  crown stamped a few hundred times - which is most of what makes a belt read as wallpaper rather
 *  than as woodland, and it is why the mottling and the seeded clumps were added to the RENDERER
 *  and still were not enough. Real woods are mature specimens with younger trees between them.
 *
 *  THE SCALE IS NOT COSMETIC AND MUST NOT BE APPLIED IN THE RENDERER ALONE. `shot.js`'s `treeHit`
 *  reads the same multiple, because this renderer's whole contract is that what is painted is what
 *  stops the ball - a crown drawn half again as wide that a ball flew through would be a worse bug
 *  than the uniformity being fixed.
 *
 *  THE DISTRIBUTION IS ROUGHLY CANOPY-AREA-NEUTRAL, which is the "keep them spread out" half.
 *  Coverage goes as the SQUARE of this, so a mix that merely averaged 1.0 would close a wood back
 *  up by about a fifth and undo the feather pass. Mean s^2 here is 1.09 - a touch more cover than
 *  before, and `BELT_SPREAD` below takes that back out of the step so the wood stays as open as it
 *  was measured to be.
 *
 *  Heights are deliberately NOT scaled. A canopy's height is the fly-over gate the whole
 *  punch-low-or-loft-over decision runs on, and it is tuned against the bag's measured apexes; a
 *  wood of randomly unflyable trees would be a gameplay change wearing an art change's clothes. */
export function treeScale(rnd) {
  const u = rnd();
  if (u < 0.12) return 1.30 + rnd() * 0.50;          // 12 % mature specimens
  if (u < 0.40) return 1.02 + rnd() * 0.26;          // 28 % a size up
  if (u < 0.78) return 0.82 + rnd() * 0.18;          // 38 % ordinary
  return 0.62 + rnd() * 0.18;                        // 22 % young
}

/** Taken back out of the belt step so the size mix does not close the wood up again. sqrt(1.09). */
const BELT_SPREAD = 1.044;

/** Distance from a point to a polygon's OUTLINE (not its interior) - the nearest point on any of
 *  its edges. Used by `expandBelt` to thin a wood out toward its own edge, which needs a distance
 *  rather than the in/out answer `pointInPoly` gives. */
export function distToPolyEdge(pt, poly) {
  const [px, py] = pt;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]; const [xj, yj] = poly[j];
    const dx = xj - xi; const dy = yj - yi;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - xi) * dx + (py - yi) * dy) / l2));
    const ex = xi + dx * t - px; const ey = yi + dy * t - py;
    const d = ex * ex + ey * ey;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/** How far INSIDE the belt a tree has to be before the wood is fully closed up - CAPPED AT A THIRD
 *  OF THE BELT'S OWN DEPTH. A flat 13 yds was measured against a 24 yd belt and left it with no
 *  core at all (the deepest point in a 24 yd band is 12 yds from an edge), so hole 12's whole left
 *  wall came out as 29 trees. A feather has to be a fraction of the thing it is feathering. */
export const BELT_FEATHER_YD = 9;
/** How far OUTSIDE it strays are still scattered, thinning to nothing. */
export const BELT_BLEED_YD = 15;
/** The keep-rate exactly ON the edge - the value both sides of the boundary meet at. */
const EDGE_KEEP = 0.68;

export function expandBelt(belt, type) {
  const rnd = mulberry32(belt.seed);
  const bb = bboxOf(belt.poly);
  // The sampling box reaches PAST the belt, because the wood has to bleed out of its own polygon.
  // A HAND-AUTHORED BELT GETS NEITHER, and that is deliberate. Holes 1 and 3 are the reference
  // clones: their belts are hand-drawn polygons with no `inner` edge and no matching INSET lie
  // surface (see holegen.js), so feathering them would expose the dark woodland ground the inset
  // exists to hide, and bleeding them would scatter strays across the fairway side. `inner` is the
  // marker for "this belt was generated and the surface under it has been inset to suit".
  const authored = !(belt.inner && belt.inner.length > 1);
  const bleed = belt.bleed != null ? belt.bleed : (authored ? 0 : BELT_BLEED_YD);
  const feather = belt.feather != null ? belt.feather
    : (authored ? 3 : Math.min(BELT_FEATHER_YD, Math.max(3, (belt.depth == null ? 22 : belt.depth) / 3)));
  const minX = bb.minX - bleed; const minY = bb.minY - bleed;
  const maxX = bb.maxX + bleed; const maxY = bb.maxY + bleed;
  const out = [];

  // A WOOD IS NOT A SLAB OF UNIFORM TREES THAT STOPS AT A LINE (2026-09-06).
  //
  // Matt, having played both courses: *"The fairway is lined by extremely dense forest that's
  // impossible to hit out of on every single hole. And the tree line abruptly just ends on every
  // hole."* Both halves were this function: it filled the belt polygon with a JITTERED UNIFORM
  // GRID, so the density was identical from the fairway edge to the back of the wood and from the
  // tee to the green, and it dropped to zero at the polygon boundary in the space of one step.
  //
  // Two things change, and they are one continuous function of SIGNED DISTANCE to the belt's edge
  // so there is no seam at the boundary itself:
  //
  //  - **The edge feathers, both ways.** Inside, the keep-rate ramps from EDGE_KEEP at the boundary
  //    to 1 at `feather` yards in, so the first few yards of wood are scattered trunks a ball can
  //    be played through and only the core is a wall. Outside, it decays from the same EDGE_KEEP to
  //    nothing over `bleed` yards, so the wood ENDS IN STRAYS rather than at a ruled line - at its
  //    sides and, which is the visible half, at the tee and green ends of every belt.
  //  - **The density breathes ALONG the hole.** Two harmonics, seeded per belt, so a wood has
  //    thick stretches and near-clearings instead of being the same wood for 400 yards. The
  //    wavelengths (about 34 and 89 yds) are long enough that a clearing is somewhere you can aim
  //    at, not a gap you find by luck.
  //
  // THE STRAYS ARE OUTSIDE THE `trees` LIE, and that is correct rather than an oversight: the belt
  // polygon is also the lie surface, so a ball among the strays is standing in ROUGH with trees
  // around it - which is what the edge of a wood is. `shot.js`'s escape rules already handle a ball
  // ringed by canopies whatever it is standing on (`near >= 3`), so this cannot wall anything in.
  const wphase = [rnd() * 6.283, rnd() * 6.283];
  // `y` is up the hole by the hole-format's own definition, so a wave in y is a wave ALONG the
  // hole for most belts; the small x term stops it degenerating into stripes on a belt that runs
  // sideways round a dogleg.
  // A GENTLE TEXTURE, NOT CLEARINGS. The first version of this ran 0.10 to 1.0, which really did
  // give a wood thick stretches and near-clearings - and a clearing SHOWS THE SLAB UNDERNEATH,
  // because the belt polygon is also the `trees` lie surface and it is painted as a dark ground.
  // Hollowing out the wood exposed a hard-edged dark rectangle on holes 12 and 16, which is a worse
  // version of the problem being fixed. Between-hole variety comes from the authored `spacing`
  // (which is a real dial again, see `step` below); this is only a bit of unevenness on top.
  const density = (x, y) => {
    const u = y + x * 0.35;
    const w = 0.90 + 0.11 * Math.sin(u / 34 + wphase[0]) + 0.07 * Math.sin(u / 89 + wphase[1]);
    return Math.max(0.76, Math.min(1, w));
  };
  // STRAYS NEVER BLEED TOWARD THE FAIRWAY. `belt.inner` is the belt's own fairway-facing edge, and
  // a tree outside the polygon is dropped if that is the edge it is nearest to. Without this the
  // bleed scattered specimens into the light rough on both sides of every hole and MADE THE GAME
  // HARDER - measured, Pine Valley's closing block went from +1.6 to +4.1 and four holes became
  // unfinishable, which is the exact opposite of the complaint being fixed. Past the ENDS of a belt
  // there is no inner edge nearby, so the strays that fix the abrupt tree line are unaffected.
  const innerEdge = belt.inner && belt.inner.length > 1 ? belt.inner : null;
  const keepAt = (x, y) => {
    const d = distToPolyEdge([x, y], belt.poly);
    const inside = pointInPoly([x, y], belt.poly);
    if (!inside) {
      if (d > bleed) return 0;
      if (innerEdge && distToPolyEdge([x, y], innerEdge) <= d + 0.01) return 0;
      return EDGE_KEEP * (1 - d / bleed) ** 2 * density(x, y);
    }
    return (EDGE_KEEP + (1 - EDGE_KEEP) * Math.min(1, d / feather)) * density(x, y);
  };
  // A BELT HAS TO CLOSE UP INTO A WALL. Measured on the reference (s1-tee frame 30): a single
  // canopy is ~155 device px across and the belt beside the fairway is one continuous mass 246 px
  // wide by 1040 tall - individual crowns are only readable as bumps along its edge. Ours were
  // authored at 7-11 yds against a 9 yd pine canopy, so they touched at best and left daylight at
  // worst, which is what made a belt read as a row of buttons.
  //
  // The authored `spacing` is kept as a CEILING rather than replaced, so a deliberately sparse
  // belt (Red Mesa's palo verdes at 15 yds against a 13 yd canopy) still thins out; it is only
  // clamped down when the trees would not otherwise meet. BELT_PITCH is off the reference's own
  // pitch-to-diameter ratio.
  //
  // THE FLOOR IS NOT OPTIONAL. A saguaro's "canopy" is 1.8 yds - it is a pillar, not a crown - so
  // a bare canopy*PITCH clamp turned Red Mesa 10's two belts of 13 yd spacing into 2,812 cacti at
  // 2 yd centres: an impassable thicket that softlocked the ball on the first run of the 36-hole
  // test, and a rendering cost to match. A belt may be closed up, never past 55 % of the spacing
  // its author chose - so a wood becomes a wall and a stand of cactus stays a stand of cactus.
  // THE AUTHORED `spacing` WAS VERY NEARLY INERT, and that is most of why every hole's wood looked
  // the same (2026-09-06). The old clamp was `max(spacing * 0.55, min(spacing, canopy * PITCH))`,
  // and for a pine (canopy 4.5) the second term is 5.17 - so authored spacings of 7, 8 AND 9 all
  // produced a step of 5.17, i.e. THE IDENTICAL WOOD. Those three values are what almost every belt
  // on both courses uses. An author turning the dial from 7 to 9 changed nothing at all, which is
  // exactly the "every single hole" Matt was describing.
  //
  // `canopy * BELT_PITCH` is now a FLOOR ON HOW TIGHT a belt may be closed - the thing it was
  // written for, keeping a wood a solid mass rather than a row of buttons - and the authored
  // spacing drives the step above it. A belt authored at 7 is the wall it always was; one at 13 is
  // genuinely open woodland you can see and play through. That range is the between-hole variety,
  // and it lives in the course data where a designer can see it.
  const step = Math.max((type && type.canopy ? type.canopy : belt.spacing) * BELT_PITCH,
    belt.spacing * 0.72) * BELT_SPREAD;
  for (let y = minY; y < maxY; y += step) {
    for (let x = minX; x < maxX; x += step) {
      const jx = x + (rnd() - 0.5) * step;
      const jy = y + (rnd() - 0.5) * step;
      // rnd() is drawn UNCONDITIONALLY, before the cheap bbox reject, so the sequence a belt walks
      // does not depend on which candidates survive - the same belt is the same wood on every
      // device, which is the whole reason this is seeded.
      const r = rnd();
      if (jx < minX || jx > maxX || jy < minY || jy > maxY) continue;
      if (r >= keepAt(jx, jy)) continue;
      // `stray` marks a tree OUTSIDE the belt polygon. `treesOf` uses it to keep the bleed off
      // ground that is being played over - see there.
      const t = { x: jx, y: jy, type: belt.type, s: treeScale(rnd) };
      if (!pointInPoly([jx, jy], belt.poly)) t.stray = true;
      out.push(t);
    }
  }
  return out;
}

/** Every tree on the hole, hand-placed and belt-expanded, as one flat array. Cached on the hole so
 *  a belt is expanded once per session rather than per frame. */
/** Ground a BELT-expanded tree may never land on. A wood thins out into rough, never onto mown
 *  grass or into a hazard - a pine standing in the middle of the fairway is not a soft edge, it is
 *  a bug, and one growing out of a bunker or a lake is worse.
 *
 *  IT APPLIES TO EVERY BELT TREE, not only to the strays outside the polygon. A hand-drawn belt can
 *  overlap the corridor or a hazard it was never checked against - hole 3's right belt has clipped
 *  the fairway bunker at y 166-186 since Stage B - and the fix is the same wherever the tree came
 *  from. HAND-PLACED `trees` ENTRIES ARE NEVER FILTERED: hole 3's signature oak stands ON THE
 *  FAIRWAY on purpose, and an author who writes a coordinate means it. */
const NO_BELT_TREE = new Set(['fairway', 'lightRough', 'green', 'fringe', 'tee', 'water',
  'fairwayBunker', 'greensideBunker', 'swamp', 'tallGrass', 'oob', 'longRough', 'fescue', 'wasteArea']);

export function treesOf(hole) {
  if (hole._trees) return hole._trees;
  const all = [...(hole.trees || [])];
  for (const belt of hole.treeBelts || []) {
    for (const t of expandBelt(belt, (hole.treeTypes || [])[belt.type])) {
      // No single trees in the deep woods (2026-12-03): that ground is one solid forest.
      if (hole.deepAt && hole.deepAt(t.x, t.y)) continue;
      // The belt's own `inner` edge keeps strays off the fairway side on a GENERATED hole, but
      // holes 1 and 3 are hand-authored and their belts carry no `inner` - so the bleed put a pine
      // out in hole 3's light rough, 47 yards up the shot line, and section 10's lob-wedge probe
      // went from clearing the oak to being stopped by it. The surface test covers both authoring
      // paths and says the rule directly rather than by proxy.
      // The MAPPED ground decides (surfaceAt0, before the grass field): the grass types change what
      // a ball lies on, never where the woods stand (2026-12-03).
      if (NO_BELT_TREE.has(surfaceAt0(hole, t.x, t.y))) continue;
      // NEVER OVER A GREEN (2026-12-22, the Heritage test-play: one big tree at the edge of a wood hid the front 8 % of
      // green 12, and would hide a ball there). Real courses (`greens`, the map's): a wood's tree whose branches would
      // reach a green is left out.
      if (hole.greens && hole.greens.some((g) => Math.abs(g.poly[0][0] - t.x) < 90 && Math.abs(g.poly[0][1] - t.y) < 90
        && distToPolyEdge([t.x, t.y], g.poly) < hole.treeTypes[t.type].canopy * (t.s || 1))) continue;
      all.push(t);
    }
  }
  Object.defineProperty(hole, '_trees', { value: all, enumerable: false });
  return all;
}

// --- the green's slope grid ---------------------------------------------------------------------

/** The downhill gradient under a point on the green, as [dx, dy] in -1..+1. Outside the green's
 *  bounding box it is flat.
 *
 *  The grid covers the AABB of `green.poly`, cells[0] is the front-left cell (lowest x, lowest y)
 *  and it is row-major. That anchoring is stated here and in golf/CLAUDE.md because getting it
 *  flipped puts every break backwards while looking entirely plausible on screen. */
export function slopeAt(hole, x, y) {
  const g = hole.green;
  const bb = greenBox(hole);
  if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) return hole.terrain ? terrainSlope(hole, x, y) : [0, 0];
  const { cols, rows, cells } = g.slope;
  const c = Math.min(cols - 1, Math.max(0, Math.floor(((x - bb.minX) / (bb.maxX - bb.minX)) * cols)));
  const r = Math.min(rows - 1, Math.max(0, Math.floor(((y - bb.minY) / (bb.maxY - bb.minY)) * rows)));
  return cells[r * cols + c] || [0, 0];
}

// --- REAL GROUND: a whole-hole height grid (2026-12-02, Bay Club) -------------------------------
//
// Matt: "the entire hole should have this information. The fairways should have breaks etc."
// An optional `hole.terrain` = { x0, y0, step, cols, rows, z } carries the ground's HEIGHT (yards)
// at every node of a square grid over the hole, from the USGS lidar map (tools/build-bayclub.mjs,
// private repo). Off the green's bounding box `slopeAt` reads it, so a run-out and a putt from off
// the green bend and speed up or slow down exactly as they do on a green; inside the box the green's
// own `cells` (built from the same map, finer) still rule. A hole without `terrain` is flat off the
// green, as every designed course always was.
//
// GRADE_TO_SLOPE turns a real grade (rise over run) into the game's -1..+1 slope units. 12 puts a
// typical real green (1-3 %) at 0.12-0.36, the range of the designed presets Matt already plays
// (`gentle` ~0.15-0.25, `spine` ~0.25-0.45), so a real green breaks like the greens he knows.
export const GRADE_TO_SLOPE = 12;
const T64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Unpack a course file's terrain: `h` is two characters per node (0..4095 hundredths of a yard
 *  above `base`), row 0 = lowest y, x fastest. Returns the object `slopeAt` reads. */
// `u` = yards per count (default 0.01, so 0..40.95 yd). Worcester CC (2026-12-09) rises ~85 yd across its
// map, past what 12 bits of centimetres hold, so it states a coarser unit; courses without `u` are unchanged.
export function decodeTerrain({ x0, y0, step, cols, rows, base, h, u = 0.01 }) {
  const z = new Float32Array(cols * rows);
  for (let i = 0; i < z.length; i++) z[i] = base + (T64.indexOf(h[2 * i]) * 64 + T64.indexOf(h[2 * i + 1])) * u;
  return { x0, y0, step, cols, rows, z };
}

/** The ground's height (yards) at a point, bilinear; null off the grid. */
export function terrainHeight(hole, x, y) {
  const t = hole.terrain;
  if (!t) return null;
  if (t.f) [x, y] = holeToWorld(t.f, x, y);      // the course's own map (2026-12-03)
  const fx = (x - t.x0) / t.step; const fy = (y - t.y0) / t.step;
  if (fx < 0 || fy < 0 || fx > t.cols - 1 || fy > t.rows - 1) return null;
  const c = Math.min(t.cols - 2, Math.floor(fx)); const r = Math.min(t.rows - 2, Math.floor(fy));
  const u = fx - c; const v = fy - r; const z = t.z; const i = r * t.cols + c;
  return (z[i] * (1 - u) + z[i + 1] * u) * (1 - v) + (z[i + t.cols] * (1 - u) + z[i + t.cols + 1] * u) * v;
}

/** The downhill slope under a point, in the game's units ([dx, dy], -1..+1), from `hole.terrain`. */
export function terrainSlope(hole, x, y) {
  const [gx, gy] = terrainGrade(hole, x, y);
  const k = -GRADE_TO_SLOPE;
  return [Math.max(-1, Math.min(1, gx * k)), Math.max(-1, Math.min(1, gy * k))];
}

/** The REAL grade, uphill, as a fraction (0.04 = a 4 % slope), unclamped: [along +x, along +y].
 *  Flat off the grid. The run-out physics on real ground reads this (shot.js `rollWatchingCup`). */
export function terrainGrade(hole, x, y) {
  const t = hole.terrain;
  if (!t) return [0, 0];
  if (t.f) {
    // The map's grade (east, north), turned into the hole's own (across, up the hole).
    const [e, n] = holeToWorld(t.f, x, y);
    const [ge, gn] = gridGrade(t, e, n);
    const s = Math.sin(t.f.phi); const c = Math.cos(t.f.phi);
    return [ge * c - gn * s, ge * s + gn * c];
  }
  return gridGrade(t, x, y);
}
function gridGrade(t, x, y) {
  const fx = (x - t.x0) / t.step; const fy = (y - t.y0) / t.step;
  if (fx < 0 || fy < 0 || fx > t.cols - 1 || fy > t.rows - 1) return [0, 0];
  const c = Math.min(t.cols - 2, Math.floor(fx)); const r = Math.min(t.rows - 2, Math.floor(fy));
  const u = fx - c; const v = fy - r; const z = t.z; const i = r * t.cols + c;
  const a = z[i]; const b = z[i + 1]; const d = z[i + t.cols]; const e = z[i + t.cols + 1];
  return [((b - a) * (1 - v) + (e - d) * v) / t.step, ((d - a) * (1 - u) + (e - b) * u) / t.step];
}

export function greenBox(hole) {
  if (!hole._greenBox) {
    Object.defineProperty(hole, '_greenBox', { value: bboxOf(hole.green.poly), enumerable: false });
  }
  return hole._greenBox;
}

// --- validation ---------------------------------------------------------------------------------

/** Every check golf/CLAUDE.md's "What the validator asserts" promises. Returns an array of
 *  problem strings; empty means valid.
 *
 *  A hole that fails must fail LOUDLY at load. A malformed green silently flattens the break, and
 *  that gets diagnosed as "putting feels wrong" for a week rather than as a broken data file. */
export function validateHole(hole) {
  const errs = [];
  const at = (m) => errs.push(`hole ${hole && hole.n}: ${m}`);
  if (!hole || typeof hole !== 'object') return ['hole is not an object'];

  if (!Number.isInteger(hole.par) || hole.par < 3 || hole.par > 5) at(`par ${hole.par} is not 3-5`);
  if (!(hole.cardYards > 0)) at(`cardYards ${hole.cardYards} is not positive`);
  if (!SURFACE_KINDS.has(hole.base)) at(`base "${hole.base}" is not a surface kind`);

  const b = hole.bounds;
  if (!b || !(b.maxX > b.minX) || !(b.maxY > b.minY)) { at('bounds are missing or inside out'); return errs; }

  const checkPoly = (poly, what) => {
    if (!Array.isArray(poly) || poly.length < 3) { at(`${what} has fewer than 3 points`); return; }
    for (const p of poly) {
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        at(`${what} has a malformed point ${JSON.stringify(p)}`); return;
      }
      if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) {
        at(`${what} has a point outside bounds: ${JSON.stringify(p)}`);
      }
    }
    const x = polySelfIntersects(poly);
    if (x) at(`${what} crosses itself: edge ${x[0]} (${JSON.stringify(poly[x[0]])}) crosses edge ${x[1]} (${JSON.stringify(poly[x[1]])})`);
  };

  for (const [i, s] of (hole.surfaces || []).entries()) {
    if (!SURFACE_KINDS.has(s.kind)) at(`surfaces[${i}] kind "${s.kind}" is not a surface kind`);
    checkPoly(polyOf(s, hole), `surfaces[${i}] (${s.kind})`);
  }
  checkPoly(hole.green && hole.green.poly, 'green.poly');
  // Decor is art only and is consulted by NOTHING at play time, so the only thing worth asserting
  // is that it is drawable and on the map. Two forms since 2026-09-22: a polygon (a cart path) or
  // a SPRITE at a point (`{at: [x, y], kind, rot}` - a bench, a sign, a flagpole).
  for (const [i, d] of (hole.decor || []).entries()) {
    if (d && Array.isArray(d.at)) {
      const [dx, dy] = d.at;
      if (d.at.length !== 2 || !Number.isFinite(dx) || !Number.isFinite(dy)) at(`decor[${i}] has a malformed point ${JSON.stringify(d.at)}`);
      else if (dx < b.minX || dx > b.maxX || dy < b.minY || dy > b.maxY) at(`decor[${i}] sits outside bounds: ${JSON.stringify(d.at)}`);
    } else checkPoly(d && d.poly, `decor[${i}]`);
  }

  if (hole.terrain) {
    const t = hole.terrain;
    if (!(t.step > 0) || !(t.cols >= 2) || !(t.rows >= 2) || !t.z || t.z.length !== t.cols * t.rows || ![...t.z].every(Number.isFinite)) at('terrain is not a whole height grid');
    else {
      // A hole on a course map (world.js) reads the MAP's grid, so it must cover the map.
      const cb = t.f ? (hole.map && (hole.map.dataBounds || hole.map.bounds)) || {} : hole.bounds;
      if (t.x0 > cb.minX + 0.01 || t.y0 > cb.minY + 0.01 || t.x0 + (t.cols - 1) * t.step < cb.maxX - 0.01 || t.y0 + (t.rows - 1) * t.step < cb.maxY - 0.01) at('terrain does not cover bounds');
    }
  }
  const sl = hole.green && hole.green.slope;
  if (!sl || !Array.isArray(sl.cells)) at('green.slope.cells is missing');
  else {
    if (sl.cells.length !== sl.cols * sl.rows) {
      at(`green.slope has ${sl.cells.length} cells, expected ${sl.cols} x ${sl.rows} = ${sl.cols * sl.rows}`);
    }
    for (const [i, c] of sl.cells.entries()) {
      if (!Array.isArray(c) || c.length !== 2 || Math.abs(c[0]) > 1 || Math.abs(c[1]) > 1) {
        at(`green.slope.cells[${i}] is not a [dx,dy] pair within -1..+1`);
      }
    }
  }

  if (!hole.pin || !pointInPoly(hole.pin, (hole.green || {}).poly || [])) at('pin is not inside green.poly');
  // Alternative pin positions (2026-09-16): every one has to be a cup the green can hold.
  for (const [i, p] of (hole.pins || []).entries()) {
    if (!Array.isArray(p) || !pointInPoly(p, (hole.green || {}).poly || [])) at(`pins[${i}] ${JSON.stringify(p)} is not inside green.poly`);
  }

  // THE GREEN HAS TO BE IN `surfaces`, OR THE HOLE HAS NO PUTTING SURFACE AT ALL. `green.poly` on
  // its own is only read by the slope grid and the camera; the lie lookup and the renderer both
  // walk `surfaces`, so a hole that omits the green entry is painted in its collar's colour and
  // every putt on it is played from the FRINGE - 0.80 of the accuracy band and 1.55x the drag.
  // All nine Oasis Sands holes shipped that way (2026-09-07) and nothing here noticed, because
  // every OTHER check about the green reads `green.poly` directly.
  const greenSurf = (hole.surfaces || []).filter((s) => s.kind === 'green');
  if (!greenSurf.length) at('no `green` surface: the putting surface is never painted and every putt is a fringe lie');
  else if (!greenSurf.some((s) => pointInPoly(hole.pin, polyOf(s, hole)))) at('the `green` surface does not contain the pin');

  const teeSurf = (hole.surfaces || []).filter((s) => s.kind === 'tee');
  if (!teeSurf.some((s) => pointInPoly(hole.tee, polyOf(s, hole)))) at('tee is not inside a tee surface');

  const types = hole.treeTypes || [];
  for (const [i, t] of (hole.trees || []).entries()) {
    if (!types[t.type]) at(`trees[${i}] type ${t.type} does not exist`);
    if (t.s != null && !(t.s > 0)) at(`trees[${i}] size s ${t.s} must be positive`);
    if (t.h != null && !(t.h > 0)) at(`trees[${i}] height h ${t.h} must be positive`);
  }
  for (const [i, t] of (hole.treeBelts || []).entries()) {
    if (!types[t.type]) at(`treeBelts[${i}] type ${t.type} does not exist`);
    if (!(t.spacing > 0)) at(`treeBelts[${i}] spacing must be positive`);
    checkPoly(t.poly, `treeBelts[${i}]`);
  }
  // POWER LINES (2026-09-22): `lines[i] = {pts, lo, hi}`, built by holegen.js from the recipe's
  // `{pts, h}` with lo = h - 1.0 and hi = h + 0.6, so the recipe's `h` is `lo + 1`. The poles are
  // trees of the hole's own 'pole' type; without one the wire would hang from nothing.
  if (hole.lines != null) {
    if (!Array.isArray(hole.lines)) at('lines is not a list');
    else {
      if (hole.lines.length && !types.some((ty) => ty && ty.name === 'pole')) {
        at("lines needs a 'pole' entry in treeTypes (only a Course Creator course carries one)");
      }
      for (const [i, ln] of hole.lines.entries()) {
        const pts = ln && ln.pts;
        if (!Array.isArray(pts) || pts.length < 2) { at(`lines[${i}] needs at least 2 points`); continue; }
        for (const p of pts) {
          if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) { at(`lines[${i}] has a malformed point ${JSON.stringify(p)}`); continue; }
          if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) at(`lines[${i}] has a point outside bounds: ${JSON.stringify(p)}`);
        }
        const h = ln.lo + 1.0;
        if (!Number.isFinite(h) || !(ln.hi > ln.lo) || h < 4 - 1e-6 || h > 20 + 1e-6) at(`lines[${i}] wire height ${Number.isFinite(h) ? +h.toFixed(2) : h} is not 4..20`);
      }
    }
  }
  // HEDGES (2026-09-24): `hedges[i] = {pts, h}`, a wall from the ground up to h (0.8..4 yd).
  if (hole.hedges != null) {
    if (!Array.isArray(hole.hedges)) at('hedges is not a list');
    else {
      for (const [i, hg] of hole.hedges.entries()) {
        const pts = hg && hg.pts;
        if (!Array.isArray(pts) || pts.length < 2) { at(`hedges[${i}] needs at least 2 points`); continue; }
        for (const p of pts) {
          if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) { at(`hedges[${i}] has a malformed point ${JSON.stringify(p)}`); continue; }
          if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) at(`hedges[${i}] has a point outside bounds: ${JSON.stringify(p)}`);
        }
        if (!(hg.h >= 0.8 && hg.h <= 4)) at(`hedges[${i}] height ${hg.h} is not 0.8..4`);
      }
    }
  }
  for (const [i, t] of types.entries()) {
    if (!(t.trunk > 0) || !(t.canopy >= t.trunk) || !(t.height > 0)) {
      at(`treeTypes[${i}] (${t.name}) needs trunk > 0, canopy >= trunk, height > 0`);
    }
  }
  return errs;
}

/** Straight-line 2-D distance in yards. This - never `cardYards` - is what the HUD shows: a shot
 *  that finishes offline leaves more than "tee yardage minus shot distance" (the spec's own
 *  arithmetic: 360.7 - 251.6 is not 136.0). */
export function distYd(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }
