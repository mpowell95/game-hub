// golf/js/render.js - the top-down course view: the tilemap, the ball and its shadow, the aim
// ladder, and the camera. Canvas only; every readout is DOM (see ui.js).
//
// THE MAP IS PAINTED ONCE, not per frame. buildMap() rasterises the whole hole into an offscreen
// canvas at MAP_PPY pixels per yard; each frame blits the visible rectangle of it. That is what
// makes a course of arbitrary polygon complexity cost the same as one drawImage, and it is why
// point-in-polygon per shot (holes.js) is affordable - it happens once per stroke, never per frame.
//
// The chunky 16-bit look is free from the same decision: the map is rasterised at a LOW resolution
// and blitted with smoothing off, so every course pixel is several screen pixels and nothing
// tweens smoothly (golf-reference-spec.md §15.2, "everything animates in whole pixels").

import { polyOf, treesOf, greenBox, bboxOf, mulberry32, holeToWorld } from './holes.js';
// The cup's DRAWN size comes from the physics constant, never a copy of it: the whole point of the
// fix below is that the hole you see and the hole that captures are the same hole.
import { CUP_CAPTURE_YD, CUP_DRAW_YD, PUTT_GAMMA } from './shot.js';

/** The cup as DRAWN, yards across its radius: `shot.js` owns the number now (2026-12-04), because a
 *  short putt's catch is sized from it (`GIMME_CATCH_YD`). */
export { CUP_DRAW_YD };

/** Course pixels per yard in the offscreen map. Low on purpose: this IS the pixel size. */
export const MAP_PPY = 2.4;

/** How wide a slice of the hole the player sees, in yards.
 *
 *  95 (Matt, 2026-09-04: "make the default view a little more zoomed out"). It was 70, which
 *  framed the fairway and its rough and almost nothing else - measured on Pine Valley 1 at
 *  393 x 852, the view was 152 yds deep, so a driver's landing area was off the top of the screen
 *  and two of the five aim dots had nowhere to be drawn. At 95 the view is 206 yds deep, the tree
 *  belts and the water down the left are both visible from the tee, and the map is still upscaled
 *  1.7x on screen (MAP_PPY is 2.4 px/yd) so the pixel-art look is untouched. Past about 164 the
 *  map would be DOWNscaled and start to shimmer; that is the real ceiling, not taste. */
/** The mow stripes, MEASURED off s1-tee frame 30: a 48 device px period at ~12.7 px/yd, split
 *  16 px dark to 32 px light. See PALETTE's fairway block for the colour half of the measurement. */
export const MOW_PERIOD_YD = 3.8;
/** Tree shadows, MEASURED off the same frame - see the block above the shadow pass in `buildMap`
 *  for the canopy/patch pairs these come from. The offset is a multiple of the tree's own HEIGHT;
 *  the radii are multiples of its canopy. */
export const SHADOW_LEN = 0.92;      // [MEASURED] yards left, per yard of tree height
export const SHADOW_DROP = 0.16;     // [MEASURED] yards down the hole, per yard of height
// The measured patches (180-241 x 102-123 px against a ~155 px crown) are each one or two trees'
// shadows already MERGED. Drawing every tree at the merged size and then merging them again turns
// a belt's shade into one flat haze across the fairway, which is not what the frame shows: the
// reference's band is a row of separate lumps with clean fairway between them. So the per-tree
// ellipse is a shade UNDER the crown, and the merge does the rest.
export const SHADOW_RX = 1.02;
export const SHADOW_RY = 0.62;
export const SHADOW_ALPHA = 0.15;    // [MEASURED] (124,151,63) / (155,177,92) = 0.85x
/** How solid a crown is drawn while the ball is on the green (see buildMap's tree layer). */
export const TREE_SEE_THROUGH_ALPHA = 0.38;

export const MOW_DARK_SHARE = 1 / 3;

export const VIEW_W_YDS = 95;

/** ...and how wide the view is ON THE GREEN.
 *
 *  A putt is measured in FEET. Reading a 6 ft putt across 95 yards of screen is reading it across
 *  2 % of the frame, and the break - one cup width over 20 ft - is then sub-pixel. The view has
 *  never tightened for putting; zooming the full-shot view out without this would have made every
 *  putt harder to read in exchange for a better tee shot. */
export const VIEW_W_GREEN_YDS = 34;

// Measured off a native reference frame (§15.1) where the source says so; the rest are ours,
// chosen to sit in the same 16-bit family.
export const PALETTE = {
  // WATER, MEASURED DOWN A COLUMN THROUGH A SHORELINE (2026-09-05, s1-tee frame 30, x=560). It is
  // not one blue and it does not meet the grass directly:
  //   the grass lip     (158,179,73) -> (175,177,103)   ~6 device px of pale grass
  //   the DIRT BANK     (117,58,56) -> (153,82,100)     ~12 px of red-brown
  //   the mud line      (56,42,33) -> (51,46,72)        ~6 px, nearly black
  //   then the water    (14,77,119) deep, (25,144,231) bright, (17,109,188) mid, in BANDS
  water: '#1990e7',            // [MEASURED] the bright ripple band
  waterBand: '#116cbc',        // [MEASURED] the mid band between ripples
  waterEdge: '#0e4d77',        // [MEASURED] the deep water hugging the shore
  bank: '#6b3330',             // [MEASURED] the red-brown dirt shoreline, a shade off the raw
                               // (117,58,56): at our scale the measured value reads hot against blue
  bankMud: '#38291f',          // [MEASURED] the near-black mud line at the water's lip
  // THE MOW STRIPES, RE-MEASURED 2026-09-05 off s1-tee frame 30 at 1:1, because Matt's read was
  // "too wide and too contrasty" and both halves of that measured true.
  //   the pair            (155,177,92) light / (148,171,83) dark - SEVEN levels apart, ~4 %
  //   the period          48 device px: 16 px of dark against 32 px of light
  // An earlier pass recorded #b0cb46/#a0bd3c as measured and then WIDENED the darker stripe on
  // purpose, reasoning that the real pair "reads as flat at this pixel size". It does not read as
  // flat, it reads as mown - and the widened pair was 16 levels apart on a 14 yd period, which is
  // 2.3x the contrast on 3.7x the width. Where the two readings disagree this one wins: it comes
  // off the same frame as the fairway geometry, the water column and the seam, so the whole course
  // is now sampled from one image rather than from three.
  fairwayA: '#9bb15c',         // [MEASURED] (155,177,92)
  fairwayB: '#94ab53',         // [MEASURED] (148,171,83) - the mow stripe
  lightRough: '#8aa348',       // [MEASURED] (138,163,72), the step outside the seam
  heavyRough: '#6e812c',       // [MEASURED] (110,129,44) deep shadow green
  green: '#a8d95e',
  greenEdge: '#93c74e',
  fringe: '#96c04a',
  tee: '#bcd76a',
  sand: '#f0e4c8',             // [OBSERVED]
  sandDot: '#e2d2ae',
  treeCanopy: '#2c4718',
  treeRim: '#1d3110',
  path: '#6b7a63',
  // THE DOTS ARE WHITE (2026-12-04, Matt: "fix"): red dots read as the red flag, and Matt is red/green
  // colourblind. White squares with a near-black edge; the line still turns red past 100 %.
  aim: '#ffffff',
  aimEdge: '#111111',
  aimLine: '#2f6fe0',          // the line is BLUE up to the 100 % dot (Matt, 2026-09-04)
  aimRisk: '#e02424',          // ...and RED past it. Every DOT is white, whatever the line is doing.
  ball: '#ffffff',
  shadow: '#3b4a2a',
  pin: '#e01b1b',
  pinPole: '#f4f4f4',
  // The two ends of the setup screen's backdrop. It is chrome rather than course, but it belongs
  // to the theme: a desert course behind a forest-green wash reads as the wrong game.
  // THE SETUP SCREEN'S GROUND (2026-09-09). Matt: "I don't like the color scheme at all either. it
  // doesn't look golf like at all." It was a khaki olive under traffic-cone orange tiles; this is
  // cut grass, which is what the screen is standing on. The tiles themselves went ivory in
  // golf.css - a cream scorecard on a fairway is what golf looks like from above.
  setupA: '#1d4423',
  setupB: '#326d33',
  // SWAMP (2026-09-22): "it is not water" - no penalty, no drop prompt, the ball just plugs. Dark
  // olive-brown so it never reads as a lake at a glance; `swampEdge` is the mottled reed tone laid
  // over it in the map painter, not a separate band the way water's shoreline is.
  swamp: '#3d5a3a',
  swampEdge: '#5c7a4a',
};

/** THE COURSE THEME. `PALETTE` above is Pine Valley's, and it stays the module's default so
 *  nothing that only wants `PALETTE.pin` has to know a theme exists.
 *
 *  A theme is a PALETTE OVERLAY and nothing else - no new surface kinds, no new lie rows, no
 *  second renderer. That is deliberate and it is what makes a second course cheap: Red Mesa's
 *  desert is the same nine surfaces Pine Valley uses, painted in sun-bleached tan and terracotta
 *  with the base surface reading as desert floor rather than as deep rough. A theme that needed
 *  its own surface kind would need its own row in the lie table, its own validator entry and its
 *  own line in every test - for a colour.
 *
 *  `treeFill` is keyed by the TREE TYPE'S NAME, which is why the type tables name their species.
 *  An unknown name falls back to the theme's default canopy, so adding a specimen is a data
 *  change, not a renderer change. */
export const THEMES = {
  pine: PALETTE,
  desert: {
    ...PALETTE,
    water: '#2ba3dc',
    waterEdge: '#63c1ea',
    fairwayA: '#a3bd57',         // irrigated turf, yellower than parkland grass
    fairwayB: '#95b04b',
    lightRough: '#87954a',
    heavyRough: '#b06a35',       // THE DESERT FLOOR. This is `base` on every hole out here.
    green: '#a6d861',
    greenEdge: '#8fc44e',
    fringe: '#93bd50',
    tee: '#bcd76a',
    sand: '#f7efdc',             // whiter than the desert, so a bunker still reads as a bunker
    sandDot: '#e8dcc0',
    treeCanopy: '#3f6b34',
    treeRim: '#26431f',
    path: '#8a7a63',
    treesFloor: '#a4642f',       // scrub: the desert floor, a shade deeper
    waterBand: '#1a86bc',
    bank: '#8a4a24',             // the arroyo's own banks are the desert floor, cut
    bankMud: '#4a3020',
    setupA: '#7a3f1e',
    setupB: '#a35f2d',
    swamp: '#4f6b3a',
    swampEdge: '#6f8a4a',
  },
  // LINKS (2026-09-22): a coastal course. Fescue rather than parkland rye - the fairway yellower
  // and flatter, the rough a straw-tan, the base a dune-grass olive - with pot-bunker sand a shade
  // darker than the desert's, and a grey North Sea for water with a sandy bank.
  links: {
    ...PALETTE,
    fairwayA: '#a9b465',
    fairwayB: '#a1ab5c',
    lightRough: '#a39f5c',
    heavyRough: '#8c8a4a',
    treesFloor: '#7d7a40',
    green: '#9fcf5f',
    greenEdge: '#8bbd4f',
    fringe: '#95b955',
    tee: '#b5cf6c',
    sand: '#e8dcb5',
    sandDot: '#d4c69c',
    water: '#3f86a8',
    waterBand: '#336f8e',
    waterEdge: '#274f66',
    bank: '#8a7a5a',
    bankMud: '#4a4030',
    treeCanopy: '#4f6a2a',
    treeRim: '#2f4418',
    path: '#8f8a78',
    setupA: '#3e4a2a',
    setupB: '#6b7240',
    swamp: '#4f5f3a',
    swampEdge: '#707a4a',
  },
  // TROPICAL (2026-09-22): lush and saturated - jungle for the base, white beach sand, and a
  // turquoise lagoon whose bank is beach rather than dirt.
  tropical: {
    ...PALETTE,
    fairwayA: '#7fc04e',
    fairwayB: '#76b645',
    lightRough: '#63a23a',
    heavyRough: '#37752a',
    treesFloor: '#1c4416',       // dark jungle floor: palm fronds vanished on anything lighter
    green: '#9be35a',
    greenEdge: '#86d04a',
    fringe: '#8acb4c',
    tee: '#a9dc62',
    sand: '#fbf3de',
    sandDot: '#efe3c4',
    water: '#27c3d6',
    waterBand: '#1aa9c0',
    waterEdge: '#0f7f9a',
    bank: '#e8dcb8',
    bankMud: '#c9b78a',
    treeCanopy: '#2f7a34',
    treeRim: '#1a4a20',
    path: '#b8a888',
    setupA: '#0f5a4a',
    setupB: '#1f8a6a',
    swamp: '#3a6a44',
    swampEdge: '#5a8a54',
  },
  // MOUNTAIN (2026-09-22): cool alpine greens, a dark needle floor under spruce, grey granite
  // sand, glacial blue water with a stone bank.
  mountain: {
    ...PALETTE,
    fairwayA: '#8fb05a',
    fairwayB: '#87a852',
    lightRough: '#7a9848',
    heavyRough: '#4f6a36',
    treesFloor: '#34422a',
    green: '#9ccf62',
    greenEdge: '#88bb52',
    fringe: '#90bf55',
    tee: '#b0d06a',
    sand: '#e6e0d0',
    sandDot: '#cfc8b4',
    water: '#5aa0c8',
    waterBand: '#4a8ab0',
    waterEdge: '#2e6a8e',
    bank: '#6e6a62',
    bankMud: '#3e3a34',
    treeCanopy: '#2a4a30',
    treeRim: '#18301c',
    path: '#7a7468',
    setupA: '#23352a',
    setupB: '#3f5a44',
    swamp: '#3d5a3a',
    swampEdge: '#5c7a4a',
  },
  // SWAMP (2026-09-22): a bayou course. Murky green water with a mud bank, olive turf, a dark
  // floor under weeping willows, damp tan sand. Swamp ground itself (the surface) keeps its own tone.
  swamp: {
    ...PALETTE,
    fairwayA: '#94a85a',
    fairwayB: '#8ca052',
    lightRough: '#7a8c46',
    heavyRough: '#4e5e30',
    treesFloor: '#3a5234',       // FLOODED woods: the swamp-water tone, so the belts read as bayou
    green: '#a0cc62',
    greenEdge: '#8cb852',
    fringe: '#92b650',
    tee: '#b4cc6a',
    sand: '#e0d6b4',
    sandDot: '#cbbf98',
    water: '#4f7a5e',
    waterBand: '#436a52',
    waterEdge: '#2f4e3c',
    bank: '#5a4a32',
    bankMud: '#33291c',
    treeCanopy: '#3a5a2c',
    treeRim: '#223a1a',
    path: '#7a6e58',
    setupA: '#2a3320',
    setupB: '#4a5a34',
    swamp: '#35492e',
    swampEdge: '#56704a',
  },
};

/** The fill/rim pair for every OBSTACLE CATALOGUE name (`golf/js/obstacles.js`), plus the three
 *  desert specimens that predate the catalogue. Keyed by NAME, never by `shape` - shape decides
 *  the silhouette (`treeShapes` below), name decides the colour, exactly as the course themes
 *  above decide the colour of a surface kind. An unrecognised name falls back to the theme's own
 *  `treeCanopy`/`treeRim` (see every call site below), which is what lets Oasis Sands' bespoke
 *  `tall palm` / `scrub palm` keep working with no entry here at all. */
export const TREE_FILL = {
  pine: ['#1f4a26', '#12301a'],
  oak: ['#4a7a2e', '#2c4c1c'],
  sentinel: ['#193d20', '#0f2814'],
  maple: ['#7a9a3a', '#4a621f'],
  birch: ['#8fae55', '#5a7530'],
  willow: ['#7ea852', '#4c6b30'],
  cypress: ['#25502c', '#16321b'],
  deadtree: ['#7a6a55', '#4a3f30'],    // NO green - see treeShapes' `dead` row
  bush: ['#5fae3a', '#3a7522'],
  shrub: ['#3f6024', '#1f3313'],   // the real courses' bushes (2026-12-03, grass-types mockup)
  palm: ['#4f9a4a', '#2e6b2c'],
  saguaro: ['#3f7a3a', '#22421f'],
  paloverde: ['#7f9a3f', '#4c6224'],
  joshua: ['#8a7a5a', '#544a36'],      // also `dead` shape - a desert species, still no green
  boulder: ['#8b7f72', '#4d453d'],
  smallrock: ['#9a9086', '#5e564c'],
  rockpile: ['#8f8578', '#544c42'],
  log: ['#8a6a42', '#5c4529'],
  // POLE (2026-09-22, docs/HANDOFF-GOLF-POWER-LINES.md section 4): a plain grey disc with a dark
  // crossarm - not green at all, since a utility pole carries no canopy.
  pole: ['#9a9a92', '#4f4f48'],
  gorse: ['#4a6a2c', '#2c421a'],
  spruce: ['#2c5a4c', '#183a30'],    // blue-green: tells it from the pine at a glance     // dark, dense; the yellow flowers are treeAccent's
  // THE WIDE VARIETY (2026-09-23, obstacles.js). A third entry is an ACCENT: blossom on a flowering
  // tree, berries or bells on a shrub, the brown head of a cattail, the red tip of an ocotillo.
  // Matt is red/green colourblind: no accent here relies on red-vs-green alone to be seen (pinks,
  // whites, purples, yellows and oranges on green, all a clear step lighter).
  elm: ['#4f7f34', '#2e4d1e'],
  beech: ['#5d8a3a', '#355223'],
  chestnut: ['#3f6f2c', '#24421a'],
  cherry: ['#6f9a52', '#41602f', '#f7b3cc'],
  magnolia: ['#5f8f44', '#385a28', '#fff4f2'],
  dogwood: ['#6a9650', '#3f5f2e', '#fbe3ec'],
  jacaranda: ['#5f8f4a', '#385a2c', '#b69be6'],
  acacia: ['#7f9a44', '#4c6226'],
  olive: ['#8a9a6a', '#55613f'],
  ocotillo: ['#6f7a4a', '#454d2c', '#ff8a5c'],
  pricklypear: ['#6f9a52', '#41602f', '#ffd35c'],
  barrel: ['#5f8a4a', '#35532a', '#ffcf4a'],
  agave: ['#7fa38f', '#4c6a5a'],
  yucca: ['#7f9a5a', '#4c6236', '#fff4d8'],
  tumbleweed: ['#b59a6a', '#7a6442'],
  hawthorn: ['#5a7a3a', '#344a22'],
  heather: ['#6a7a4a', '#3f4a2c', '#c9a0dc'],
  marram: ['#b8b27a', '#7a764a'],
  buckthorn: ['#7a8a5a', '#4a5636', '#ffa04a'],
  coconut: ['#4f9a4a', '#2e6b2c'],
  fanpalm: ['#5a9a5f', '#336b39'],
  banana: ['#6fb04a', '#3f7a2a'],
  bamboo: ['#8fb84a', '#5a7a2a'],
  banyan: ['#3f7a38', '#224a1f'],
  frangipani: ['#5f944a', '#385c2c', '#fff0b8'],
  birdofparadise: ['#4f8a5a', '#2c5a36', '#ff9a3c'],
  aspen: ['#d8b83a', '#8a7422'],      // autumn gold: yellow, not red, so it reads for Matt
  larch: ['#b8a04a', '#76662c'],
  redwood: ['#2f5a36', '#1a3a20'],
  juniper: ['#4f7a6a', '#2c4a40'],
  douglasfir: ['#2a5236', '#173320'],
  mangrove: ['#3f7040', '#244425'],
  mossoak: ['#7a8a6a', '#4a5640'],
  cattails: ['#6f8a4a', '#445630', '#7a5230'],
  reeds: ['#8a9a5a', '#56623a'],
  // New England (2026-12-23); how they are drawn is TREE_LOOKS.
  whitepine: ['#2a6052', '#163a30'],
  pitchpine: ['#47542a', '#262e14'],
  hemlock: ['#1b3a28', '#0b1c12'],
  cedar: ['#24463a', '#10241c'],
};

/** TREE LOOKS (2026-12-23, Matt: "Are we using different styles of trees for different courses? To match the
 *  real landscape?"). A tree type may carry `looks: [['oak', 5], ['maple', 3]]`: each tree then takes ONE of
 *  them, by weight, from a hash of its own place on the map (`treeLook`), and a tree's own `look` wins. Only
 *  the PAINT changes: trunk, canopy, and height (what stops the ball) are the type's. A look is told apart by
 *  SHAPE and LIGHTNESS, never hue alone (Matt is red/green colourblind). This table is used ONLY through
 *  `looks` / `look` (or a type named for one of the four new species), so a designed course's `oak` or `maple`
 *  is drawn exactly as before. */
export const TREE_LOOKS = {
  oak: { shape: 'oakcrown', fill: '#4f7f2a', rim: '#2c4c18' },        // broad, lumpy, mid-dark
  maple: { shape: 'maplecrown', fill: '#6f9e40', rim: '#41601f' },    // round and lighter
  beech: { shape: 'beechcrown', fill: '#5a8a58', rim: '#345236' },    // smooth, oval, grey-green
  birch: { shape: 'birchcrown', fill: '#9dbc66', rim: '#5c7634' },    // lightest, small clumps, white bark
  willow: { shape: 'willow', fill: '#8fb258', rim: '#546e2e' },       // drooping, light
  whitepine: { shape: 'startuft', fill: '#2a6052', rim: '#163a30' },  // blue-green feathery star
  pitchpine: { shape: 'ragged', fill: '#47542a', rim: '#262e14' },    // dark, ragged
  hemlock: { shape: 'tiers', fill: '#1b3a28', rim: '#0b1c12' },       // very dark, layered
  cedar: { shape: 'spire', fill: '#24463a', rim: '#10241c' },         // narrow, dark
  spruce: { shape: 'spikes', fill: '#336454', rim: '#183a30' },       // many short points
  pine: { shape: 'fir', fill: '#27582e', rim: '#12301a' },
};
/** The four looks that are also new species names (a type or a hand-placed tree may simply BE one). */
const NEW_SPECIES = ['whitepine', 'pitchpine', 'hemlock', 'cedar'];
const CONIFERS = new Set(['pine', 'whitepine', 'pitchpine', 'hemlock', 'cedar', 'spruce']);

/** `a` taken `k` of the way to `b`, as a hex colour. */
function mixHex(a, b, k) {
  const na = parseInt(a.slice(1), 16); const nb = parseInt(b.slice(1), 16);
  return '#' + [16, 8, 0].map((sh) => Math.round(((na >> sh) & 255) * (1 - k) + ((nb >> sh) & 255) * k).toString(16).padStart(2, '0')).join('');
}
/** A stable 0..1 from a place on the map (quarter-yard steps), never Math.random. */
function placeHash(x, y, salt = 0) {
  return mulberry32(((Math.round(x * 4) * 73856093) ^ (Math.round(y * 4) * 19349663) ^ (salt * 83492791)) >>> 0)();
}
function pickWeighted(looks, u) {
  let total = 0;
  for (const [, wgt] of looks) total += wgt;
  let left = u * total;
  for (const [name, wgt] of looks) { left -= wgt; if (left < 0) return name; }
  return looks[looks.length - 1][0];
}
/** The look of tree `t` of `type`, or null to draw it as its type always has. `wx, wy` are the tree's place
 *  on the MAP (a hole on a course map turns it back with `holeToWorld`), so every tile, the overview, and
 *  the thumbnails agree. */
export function treeLook(type, t, wx, wy) {
  if (t.look) return t.look;
  if (type.looks && type.looks.length) return pickWeighted(type.looks, placeHash(wx, wy));
  return NEW_SPECIES.includes(type.name) ? type.name : null;
}
function lookPaint(name, pal) {
  if (TREE_LOOKS[name]) return TREE_LOOKS[name];
  const [fill, rim] = TREE_FILL[name] || [pal.treeCanopy, pal.treeRim];
  return { shape: 'canopy', fill, rim };
}

/** The paint colour for every surface kind, in one theme. Exported since 2026-09-05: the HUD's
 *  lie tile paints the surface itself and must use the same colour the ground is drawn in. */
export function fillsFor(pal) {
  return {
    fairway: pal.fairwayA,
    fringe: pal.fringe,
    lightRough: pal.lightRough,
    heavyRough: pal.heavyRough,
    green: pal.green,
    tee: pal.tee,
    water: pal.water,
    swamp: pal.swamp || pal.water,
    // Tall grass (2026-09-23): the rough's own colour, a shade deeper and yellower, so it reads as
    // longer grass of the same field on every look rather than as a new material.
    tallGrass: pal.tallGrass || grassDeeper(pal.heavyRough),
    // The grass types (2026-12-03, docs/mockups/golf/grass-types.html): the mockup's colours.
    longRough: pal.longRough || '#5a6b22',
    fescue: pal.fescue || '#9d9a52',
    pineStraw: pal.pineStraw || '#9a6a3a',
    wasteArea: pal.wasteArea || '#d6c79c',
    // Out of bounds (2026-09-24): the light rough's own ground, washed paler; the stakes say the rest.
    oob: pal.oob || pal.lightRough,
    fairwayBunker: pal.sand,
    greensideBunker: pal.sand,
    trees: pal.treesFloor || '#4a6b28',   // the woods FLOOR; canopies are drawn on top of it
  };
}

/** The rough's colour mixed a third of the way toward dry straw: tall grass on any look - longer,
 *  paler and yellower than the rough around it, so it reads as uncut grass, not as a dark patch. */
function grassDeeper(hex) {
  const n = parseInt(hex.slice(1), 16);
  const straw = [196, 186, 104];
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v, i) => Math.round(v * 0.62 + straw[i] * 0.38));
  return '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}

/** Points every `step` yards along a closed outline: where out-of-bounds stakes stand. */
export function stakesAlong(poly, step) {
  const out = []; let carry = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]; const b = poly[(i + 1) % poly.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let d = carry ? step - carry : 0;
    for (; d <= L; d += step) out.push([a[0] + ((b[0] - a[0]) * d) / L, a[1] + ((b[1] - a[1]) * d) / L]);
    carry = (carry + L) % step;
  }
  return out;
}

/** HEDGES (2026-09-24), top-down: a clipped hedge along each span - its shadow, a dark body 1.4 yd
 *  thick and a lighter top. What is drawn is where `hedgeHit` stops the ball. */
function drawHedges(ctx, hole, toPx) {
  if (!Array.isArray(hole.hedges) || !hole.hedges.length) return;
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const path = (pts, dx = 0, dy = 0) => { ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = toPx(p[0], p[1]); if (i) ctx.lineTo(x + dx, y + dy); else ctx.moveTo(x + dx, y + dy); }); };
  for (const hg of hole.hedges) {
    const off = hg.h * SHADOW_LEN * MAP_PPY * 0.5;
    path(hg.pts, -off, off * 0.4); ctx.strokeStyle = 'rgba(0,0,0,.22)'; ctx.lineWidth = MAP_PPY * 1.6; ctx.stroke();
    path(hg.pts); ctx.strokeStyle = '#2f5a2c'; ctx.lineWidth = MAP_PPY * 1.5; ctx.stroke();
    path(hg.pts); ctx.strokeStyle = '#4f8a42'; ctx.lineWidth = MAP_PPY * 0.9; ctx.stroke();
    path(hg.pts, -MAP_PPY * 0.15, -MAP_PPY * 0.15); ctx.strokeStyle = 'rgba(160,210,120,.5)'; ctx.lineWidth = MAP_PPY * 0.3; ctx.stroke();
  }
  ctx.restore();
}

export function paletteFor(theme) { return THEMES[theme] || PALETTE; }

/** THE GRASS TYPES' TEXTURES (2026-12-03, Matt: "build the grass types mockup"; the mockup's
 *  drawing, in yards). Paints `kind`'s detail over box `bb` (yards) into an already clipped `ctx`.
 *  Seeded per 8 yd cell of the ground itself, so two map tiles that share an edge draw the same
 *  blades there. Strokes of one colour go in one path (a tile holds tens of thousands of them). */
export const GRASS_KINDS = new Set(['longRough', 'fescue', 'pineStraw', 'wasteArea']);
function grassTexture(ctx, kind, bb, toPx, coarse) {
  const C = 8;
  const P = MAP_PPY;
  const cells = [];
  for (let cy = Math.floor(bb.minY / C); cy <= Math.floor(bb.maxY / C); cy++) {
    for (let cx = Math.floor(bb.minX / C); cx <= Math.floor(bb.maxX / C); cx++) cells.push([cx, cy]);
  }
  const rndOf = (cx, cy, k) => mulberry32(((cx * 73856093) ^ (cy * 19349663) ^ (k * 83492791)) >>> 0);
  const blobs = (alphaA, alphaB, per, rmin, rmax) => {
    for (const [cx, cy] of cells) {
      const r = rndOf(cx, cy, 1);
      for (let i = 0; i < per; i++) {
        const [px, py] = toPx(cx * C + r() * C, cy * C + r() * C);
        ctx.fillStyle = r() < 0.5 ? alphaA : alphaB;
        ctx.beginPath(); ctx.ellipse(px, py, (rmin + r() * (rmax - rmin)) * P, (rmin + r() * (rmax - rmin)) * P * 0.75, r() * 3, 0, Math.PI * 2); ctx.fill();
      }
    }
  };
  const strokes = (cols, per, draw, lw) => {
    ctx.lineWidth = Math.max(1, P * lw); ctx.lineCap = 'round';
    const paths = cols.map(() => []);
    for (const [cx, cy] of cells) {
      const r = rndOf(cx, cy, 2);
      for (let i = 0; i < per; i++) { const k = (r() * cols.length) | 0; paths[k].push(draw(cx * C + r() * C, cy * C + r() * C, r)); }
    }
    cols.forEach((col, k) => {
      ctx.strokeStyle = col; ctx.beginPath();
      for (const seg of paths[k]) seg(ctx);
      ctx.stroke();
    });
  };
  if (kind === 'longRough') {
    blobs('rgba(40,52,14,.35)', 'rgba(120,140,50,.18)', 1, 3, 6);
    if (coarse) return;
    const V = (x, y, r, size) => { const [px, py] = toPx(x, y); const a = size * P; const l = (r() - 0.5) * 0.5;
      return (c) => { c.moveTo(px - a * 0.5 + l * a, py - a); c.lineTo(px, py); c.lineTo(px + a * 0.5 + l * a, py - a); }; };
    strokes(['#76893a'], 14, (x, y, r) => V(x, y, r, 1.0), 0.32);
    strokes(['#3f4c16'], 10, (x, y, r) => V(x, y, r, 0.9), 0.3);
  } else if (kind === 'fescue') {
    blobs('rgba(200,190,120,.25)', 'rgba(90,95,40,.25)', 1, 3, 6);
    if (coarse) return;
    // wispy blades in clumps, leaning with the wind, a few seed heads
    strokes(['#e0d592', '#cfc27a', '#7d7a3a', '#b9b067'], 40, (x, y, r) => {
      const [px, py] = toPx(x, y); const len = (0.9 + r() * 1.2) * P; const lean = -0.6 + r() * 0.5;
      return (c) => { c.moveTo(px, py); c.quadraticCurveTo(px + lean * len * 0.4, py - len * 0.6, px + lean * len, py - len); };
    }, 0.26);
    ctx.fillStyle = '#efe6b0';
    for (const [cx, cy] of cells) {
      const r = rndOf(cx, cy, 3);
      for (let i = 0; i < 5; i++) { const [px, py] = toPx(cx * C + r() * C, cy * C + r() * C); ctx.fillRect(px, py, Math.max(1.5, P * 0.6), Math.max(1.5, P * 0.6)); }
    }
  } else if (kind === 'pineStraw') {
    blobs('rgba(70,45,20,.25)', 'rgba(70,45,20,.18)', 1, 2, 5);
    if (coarse) return;
    strokes(['#c48c52', '#6e4a26', '#d9a467', '#8a5a2e'], 70, (x, y, r) => {
      const [px, py] = toPx(x, y); const a = r() * Math.PI; const l = (0.4 + r() * 0.6) * P;
      return (c) => { c.moveTo(px, py); c.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l); };
    }, 0.22);
  } else if (kind === 'wasteArea') {
    if (!coarse) {
      for (const [col, k] of [['#c2b183', 4], ['#e6dab6', 5]]) {
        ctx.fillStyle = col;
        for (const [cx, cy] of cells) {
          const r = rndOf(cx, cy, k);
          for (let i = 0; i < 70; i++) { const [px, py] = toPx(cx * C + r() * C, cy * C + r() * C); ctx.fillRect(px, py, Math.max(1, P * 0.4), Math.max(1, P * 0.4)); }
        }
      }
    }
    // scrub clumps and a few pebbles
    strokes(['#6e812c', '#8a9a40'], 3, (x, y, r) => {
      const segs = []; for (let k = 0; k < 9; k++) { const a = -Math.PI / 2 + (r() - 0.5) * 1.8; const l = (0.9 + r() * 1.1) * P; segs.push([a, l]); }
      const [px, py] = toPx(x, y);
      return (c) => { for (const [a, l] of segs) { c.moveTo(px, py); c.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l); } };
    }, 0.3);
    ctx.fillStyle = '#9b9a8e';
    for (const [cx, cy] of cells) {
      const r = rndOf(cx, cy, 6);
      if (r() < 0.6) continue;
      const [px, py] = toPx(cx * C + r() * C, cy * C + r() * C);
      ctx.beginPath(); ctx.ellipse(px, py, P * 0.6, P * 0.48, r() * 3, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function tracePoly(ctx, poly, toPx) {
  ctx.beginPath();
  poly.forEach((p, i) => {
    const [x, y] = toPx(p[0], p[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

/** THE DARK SEAM WHERE TWO SURFACES MEET.
 *
 *  MEASURED (2026-09-05) by scanning a row straight across a fairway edge on the reference
 *  (s1-tee frame 30, y=1150, left to right out of the rough):
 *
 *      x 230-250   (110,129,44)   heavy rough
 *      x 252-256   (98,119,41)    A DARKER LINE, about 5 device px - darker than BOTH sides
 *      x 258-274   (117,144,58)   a step lighter
 *      x 276-280   (134,161,72)   another step
 *      x 282+      (154,177,92)   fairway
 *
 *  The line measures about 0.87x the rough's own brightness, so it is a DARKENING rather than a
 *  colour: that is why it is drawn as translucent black and not as a fourth green. One rule then
 *  covers every pair - sand against grass, water against grass, green against its collar - and it
 *  cannot be a shade that disagrees with the surfaces either side of it, because it is made of
 *  them. */
const SEAM_ALPHA = 0.16;                    // 0.84x, against the measured 0.87x
const SEAM_PX = 0.7;                        // in MAP_PPY units, so ~1.7 map px

/** Scattered grass tufts, the rough's own texture.
 *
 *  MEASURED off the reference at 1:1: the rough is a flat mid-olive with small `V`/`Y` tuft glyphs
 *  in a LIGHTER tint scattered sparsely across it - roughly one every 3.4 yards, each about
 *  0.65 yd across. They are not noise dots; they read as grass.
 *
 *  Seeded per surface, so the same hole grows the same grass on every device and in every test run
 *  - the same reason `expandBelt` is seeded. A pattern that reshuffled per load would make the
 *  course look subtly different every visit for no gain at all. */
/** Open-sea swell for an ocean base: short, shallow arcs, sparse and jittered so they never read
 *  as a grid. The water counterpart of `scatterTufts`. */
function scatterWaves(ctx, bb, toPx, colour, seed) {
  const rnd = mulberry32(seed);
  const STEP = 7;
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1, MAP_PPY * 0.4);
  ctx.lineCap = 'round';
  for (let y = bb.minY; y < bb.maxY; y += STEP) {
    for (let x = bb.minX; x < bb.maxX; x += STEP) {
      if (rnd() < 0.45) continue;
      const [px, py] = toPx(x + (rnd() - 0.5) * STEP, y + (rnd() - 0.5) * STEP);
      const a = (1.6 + rnd() * 1.4) * MAP_PPY;
      ctx.beginPath();
      ctx.moveTo(px - a, py);
      ctx.quadraticCurveTo(px - a / 2, py - a * 0.45, px, py);
      ctx.quadraticCurveTo(px + a / 2, py - a * 0.45, px + a, py);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function scatterTufts(ctx, bb, toPx, colour, seed) {
  const rnd = mulberry32(seed);
  const STEP = 3.4;                          // yards between tufts, before jitter
  const SIZE = 0.65;                         // the glyph's width in yards
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1, MAP_PPY * 0.32);
  ctx.lineCap = 'butt';
  for (let y = bb.minY; y < bb.maxY; y += STEP) {
    for (let x = bb.minX; x < bb.maxX; x += STEP) {
      if (rnd() < 0.35) continue;            // not every cell, or it reads as a grid
      const jx = x + (rnd() - 0.5) * STEP;
      const jy = y + (rnd() - 0.5) * STEP;
      const [px, py] = toPx(jx, jy);
      const a = SIZE * MAP_PPY;
      // A `V`: two short strokes meeting at the bottom. Leaning a little, at random, so a field of
      // them does not read as a printed character.
      const lean = (rnd() - 0.5) * 0.5;
      ctx.beginPath();
      ctx.moveTo(px - a * 0.5 + lean * a, py - a);
      ctx.lineTo(px, py);
      ctx.lineTo(px + a * 0.5 + lean * a, py - a);
      ctx.stroke();
    }
  }
}

/** THE CANOPY'S SILHOUETTE: a union of circles, as [x, y, r] triples.
 *
 *  EVERY CIRCLE MUST FIT INSIDE `r` OF THE CENTRE for the default `canopy` shape (and every other
 *  shape but `log` - see its own row below). `shot.js`'s `treeHit` tests the ball against
 *  `type.canopy`/`type.trunk`, never against this function, so a bump that stuck out past `r`
 *  would be a tree that LOOKS bigger than what actually stops the ball - the whole contract this
 *  file has always kept. That is why this is an exported pure function with a test rather than
 *  literals inside a draw loop.
 *
 *  `shape` is the OBSTACLE CATALOGUE's own word (`golf/js/obstacles.js`, section 3 of
 *  `docs/HANDOFF-GOLF-OBJECTS.md`); an unrecognised shape (including `undefined`, for every course
 *  table that predates the catalogue) falls back to `canopy`, so an old course's tree table draws
 *  exactly as it always has. `true`/`false` still work for backward compatibility with existing
 *  callers and `golf/js/test.js`'s own probes: `true` is `'cactus'`, `false` is the default.
 *
 *  A cactus is one circle: it is a pillar, drawn at its trunk. Rock/rocks/log return a CIRCLE
 *  UNION baseline used for the wood painter's black-key and clump passes exactly like every other
 *  shape; the angular/elongated READ on top of that baseline is `treeAccent` below, not this
 *  function - keeping every shape here a plain union of circles is what lets one three-pass
 *  painter (buildMap) and one hit-test loop (`canvas.js`) serve all of them with no per-shape
 *  branch beyond the geometry itself. */
export function treeShapes(px, py, r, shape) {
  if (shape === true || shape === 'cactus') return [[px, py, r]];
  switch (shape) {
    case 'fir': {
      // A dense ring of small circles plus a centre: reads as a pointed conifer crown from above,
      // where "today's four-circle crown" reads as a broad deciduous canopy.
      const out = [[px, py, r * 0.55]];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        out.push([px + Math.cos(a) * r * 0.55, py + Math.sin(a) * r * 0.55, r * 0.36]);
      }
      return out;
    }
    case 'willow':
      // The crown itself is a touch smaller than `canopy`'s, leaving room at the rim for the
      // drooping strokes `treeAccent` draws past it.
      return [
        [px, py, r * 0.82],
        [px - r * 0.45, py + r * 0.32, r * 0.34],
        [px, py + r * 0.46, r * 0.36],
        [px + r * 0.45, py + r * 0.32, r * 0.34],
      ];
    case 'cypress':
      // A tall narrow stack, not a round crown - four circles centred on the same x, so the union
      // reads as one oval about `r * 0.55` wide rather than a disc.
      return [
        [px, py - r * 0.55, r * 0.42],
        [px, py - r * 0.18, r * 0.48],
        [px, py + r * 0.18, r * 0.48],
        [px, py + r * 0.52, r * 0.40],
      ];
    case 'dead':
    case 'joshua':
      // A bare trunk disc only - NO canopy circles, because a dead tree has no green to paint. The
      // radiating branches are `treeAccent`'s job.
      return [[px, py, r * 0.35]];
    case 'bush':
    case 'gorse':
      // Three small overlapping circles, brighter green (TREE_FILL carries the colour) - no
      // trunk, no rim key needed at this size to read as a shrub rather than a tree.
      return [
        [px - r * 0.35, py + r * 0.1, r * 0.55],
        [px + r * 0.32, py - r * 0.05, r * 0.5],
        [px, py - r * 0.35, r * 0.48],
      ];
    case 'palm':
      // A small trunk disc; the fronds are accent strokes reaching to the rim.
      return [[px, py, r * 0.28]];
    case 'rock':
      // One roughly round baseline for the key/clump passes; `treeAccent` draws the angular facets
      // on top.
      return [[px, py, r * 0.85]];
    case 'rocks':
      // Three rocks of different sizes, overlapping.
      return [
        [px - r * 0.38, py + r * 0.15, r * 0.55],
        [px + r * 0.32, py - r * 0.12, r * 0.42],
        [px + r * 0.05, py + r * 0.38, r * 0.32],
      ];
    case 'log': {
      // A chain of circles along the long axis reads as a rounded rectangle when filled solid.
      // DELIBERATELY LONGER THAN `r` (the table in docs/HANDOFF-GOLF-OBJECTS.md calls for
      // "2.4r long x 0.9r wide") - a log is drawn elongated on purpose, and `treeHit` never reads
      // this function, only `type.trunk`/`type.canopy`, so the wider silhouette costs nothing in
      // collision.
      const rr = r * 0.45;
      return [-0.85, -0.28, 0.28, 0.85].map((t) => [px + t * r, py, rr]);
    }
    case 'pole':
      // A UTILITY POLE (2026-09-22, section 4): a small solid disc for the base seen from
      // directly above - no canopy circles, same reason `dead` has none. The crossarm that
      // actually reads as "pole" rather than "rock" is `treeAccent`'s job, below.
      //
      // FLOORED, unlike every other shape here: the catalogue's own pole entry is `canopy: 0.3`
      // (a physically honest ~11" pole), which at `MAP_PPY` (2.4 px/yd) rasterises to a
      // SUB-PIXEL 0.36 px disc - invisible, not small. A pole is read at a glance, never measured
      // against a club's flight the way a tree's canopy is, so a floor costs nothing a player
      // could rely on.
      return [[px, py, Math.max(1.1, r * 0.5)]];
    // THE WIDE VARIETY (2026-09-23): the new shapes, seen from directly above. Kept inside `r` like
    // every other shape, since what is painted is what stops the ball.
    case 'acacia':
      // A flat umbrella: one broad disc and a ragged ring - wider-reading than a round crown.
      return [[px, py, r * 0.9], ...[0, 1, 2, 3, 4, 5].map((i) => { const a = i / 6 * Math.PI * 2; return [px + Math.cos(a) * r * 0.62, py + Math.sin(a) * r * 0.62, r * 0.36]; })];
    case 'windbent':
      // Blown one way: the crown leans off its trunk, downwind.
      return [[px + r * 0.25, py, r * 0.7], [px + r * 0.55, py + r * 0.2, r * 0.4], [px - r * 0.2, py + r * 0.15, r * 0.35]];
    case 'mangrove':
      return [[px, py, r * 0.72], [px - r * 0.4, py + r * 0.25, r * 0.36], [px + r * 0.4, py + r * 0.25, r * 0.36]];
    case 'pricklypear':
      // Paddles: a cluster of flat ovals, drawn as small overlapping discs.
      return [[px, py, r * 0.42], [px - r * 0.45, py - r * 0.2, r * 0.36], [px + r * 0.45, py - r * 0.25, r * 0.34], [px + r * 0.1, py + r * 0.45, r * 0.32]];
    case 'barrel':
    case 'tumbleweed':
      return [[px, py, r * 0.9]];
    case 'agave':
    case 'ocotillo':
    case 'banana':
      // A small centre; the leaves, spikes or whips are `treeAccent`'s.
      return [[px, py, r * 0.3]];
    case 'grass':
    case 'bamboo': {
      // A clump: a ring of small tufts round a centre.
      const out = [[px, py, r * 0.32]];
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; out.push([px + Math.cos(a) * r * 0.55, py + Math.sin(a) * r * 0.55, r * 0.26]); }
      return out;
    }
    // THE NEW ENGLAND LOOKS (2026-12-23, TREE_LOOKS). Every circle inside `r`.
    case 'oakcrown':
      // Broad and lumpy: a core and seven uneven lumps round it.
      return [[px, py, r * 0.68], ...[[0.1, 0.36], [1.0, 0.3], [1.9, 0.35], [2.75, 0.29], [3.6, 0.36], [4.5, 0.3], [5.45, 0.34]]
        .map(([a, k]) => [px + Math.cos(a) * r * (0.99 - k), py + Math.sin(a) * r * (0.99 - k), r * k])];
    case 'maplecrown':
      // Round: one disc, barely scalloped.
      return [[px, py, r * 0.92], ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => { const a = i / 10 * Math.PI * 2; return [px + Math.cos(a) * r * 0.76, py + Math.sin(a) * r * 0.76, r * 0.23]; })];
    case 'beechcrown':
      // A smooth oval lying across.
      return [[px - r * 0.2, py, r * 0.78], [px + r * 0.2, py, r * 0.78]];
    case 'birchcrown':
      // Small separate clumps with light between them.
      return [[px, py, r * 0.3], ...[[-1.9, 0.33], [-0.4, 0.29], [1.0, 0.34], [2.4, 0.3], [3.6, 0.27]]
        .map(([a, k]) => [px + Math.cos(a) * r * (0.98 - k), py + Math.sin(a) * r * (0.98 - k), r * k])];
    case 'startuft': {
      // A star of long feathery boughs.
      const out = [[px, py, r * 0.4]];
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 - Math.PI / 2; const c = Math.cos(a); const s = Math.sin(a);
        out.push([px + c * r * 0.5, py + s * r * 0.5, r * 0.22], [px + c * r * 0.76, py + s * r * 0.76, r * 0.15], [px + c * r * 0.91, py + s * r * 0.91, r * 0.08]);
      }
      return out;
    }
    case 'ragged':
      // Uneven tufts, none of them the middle of anything.
      return [[px - r * 0.12, py - r * 0.05, r * 0.46], [px + r * 0.42, py - r * 0.38, r * 0.27], [px - r * 0.55, py + r * 0.2, r * 0.3],
        [px + r * 0.3, py + r * 0.36, r * 0.34], [px - r * 0.3, py - r * 0.55, r * 0.21], [px + r * 0.66, py + r * 0.06, r * 0.2]];
    case 'tiers': {
      // A broad saw edge of small points: the fir's layers, painted by `treeAccent`.
      const out = [[px, py, r * 0.68]];
      for (let i = 0; i < 11; i++) { const a = (i / 11) * Math.PI * 2; out.push([px + Math.cos(a) * r * 0.66, py + Math.sin(a) * r * 0.66, r * 0.2], [px + Math.cos(a) * r * 0.87, py + Math.sin(a) * r * 0.87, r * 0.1]); }
      return out;
    }
    case 'spikes': {
      const out = [[px, py, r * 0.6]];
      for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2 - Math.PI / 2; out.push([px + Math.cos(a) * r * 0.62, py + Math.sin(a) * r * 0.62, r * 0.2], [px + Math.cos(a) * r * 0.84, py + Math.sin(a) * r * 0.84, r * 0.12]); }
      return out;
    }
    case 'spire':
      // Narrow, near round, pointed at the top.
      return [[px, py + r * 0.14, r * 0.66], [px, py - r * 0.32, r * 0.46], [px, py - r * 0.68, r * 0.25]];
    case 'blossom':
    case 'canopy':
    default:
      return [
        [px, py, r * 0.94],
        [px - r * 0.50, py + r * 0.32, r * 0.40],
        [px, py + r * 0.45, r * 0.42],
        [px + r * 0.50, py + r * 0.32, r * 0.40],
      ];
  }
}

/** The linework a plain circle union cannot carry: willow droop, a dead tree's bare branches,
 *  palm fronds, a log's ring lines, a rock's angular facets. Drawn AFTER the clump pass in
 *  `buildMap`'s wood painter (and mirrored, more simply, by nothing else - see `canvas.js`'s own
 *  simplified per-tree draw, which does not call this). `rnd` is the same per-tree seeded RNG the
 *  clump pass uses, so the accent is stable across reloads like everything else here. Everything
 *  else (`fir`, `willow`'s crown, `cypress`, `bush`, `canopy`, `cactus`) reads entirely from
 *  `treeShapes`'s geometry and needs no accent. */
export function treeAccent(ctx, shape, px, py, r, fill, rim, rnd, accent) {
  // A FLOWERING or BERRIED thing (TREE_FILL's third entry, 2026-09-23): dots of its accent over the
  // crown, whatever its shape. Blossom trees are the obvious case; heather and buckthorn are bushes
  // with one.
  if (accent && (shape === 'blossom' || shape === 'bush' || shape === 'pricklypear' || shape === 'barrel')) {
    ctx.fillStyle = accent;
    const dr = Math.max(0.6, r * (shape === 'blossom' ? 0.1 : 0.08));
    const n = shape === 'blossom' ? 16 : 8;
    for (let k = 0; k < n; k++) {
      const a = rnd() * Math.PI * 2; const d = Math.sqrt(rnd()) * r * 0.78;
      ctx.beginPath(); ctx.arc(px + Math.cos(a) * d, py + Math.sin(a) * d, dr, 0, Math.PI * 2); ctx.fill();
    }
  }
  switch (shape) {
    case 'agave': {
      // A rosette of pointed leaves; a yucca or bird of paradise shows its accent at the tips.
      ctx.fillStyle = fill;
      const n = 9;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd() * 0.2;
        const px2 = -Math.sin(a) * r * 0.12; const py2 = Math.cos(a) * r * 0.12;
        ctx.beginPath(); ctx.moveTo(px + px2, py + py2); ctx.lineTo(px + Math.cos(a) * r * 0.95, py + Math.sin(a) * r * 0.95); ctx.lineTo(px - px2, py - py2); ctx.closePath(); ctx.fill();
        if (accent && i % 3 === 0) { ctx.save(); ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(px + Math.cos(a) * r * 0.9, py + Math.sin(a) * r * 0.9, Math.max(0.7, r * 0.1), 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
      }
      break;
    }
    case 'ocotillo': {
      // Whips: long thin canes from one base, flame-coloured at the tips.
      ctx.strokeStyle = fill; ctx.lineWidth = Math.max(0.6, r * 0.07); ctx.lineCap = 'round';
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2 + rnd() * 0.3;
        const x1 = px + Math.cos(a) * r * 0.95; const y1 = py + Math.sin(a) * r * 0.95;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x1, y1); ctx.stroke();
        if (accent) { ctx.save(); ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(x1, y1, Math.max(0.6, r * 0.08), 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
      }
      break;
    }
    case 'banana': {
      // A few big broad leaves.
      ctx.fillStyle = fill;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + rnd() * 0.3;
        ctx.save(); ctx.translate(px, py); ctx.rotate(a);
        ctx.beginPath(); ctx.ellipse(r * 0.5, 0, r * 0.5, r * 0.2, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = tintOf(fill, 1.3); ctx.lineWidth = Math.max(0.5, r * 0.03);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(r * 0.95, 0); ctx.stroke();
        ctx.restore();
      }
      break;
    }
    case 'barrel': {
      // Ribs round a round cactus.
      ctx.strokeStyle = tintOf(fill, 0.75); ctx.lineWidth = Math.max(0.5, r * 0.06);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.cos(a) * r * 0.85, py + Math.sin(a) * r * 0.85); ctx.stroke(); }
      break;
    }
    case 'tumbleweed': {
      // A loose tangle of twigs.
      ctx.strokeStyle = tintOf(fill, 0.7); ctx.lineWidth = Math.max(0.5, r * 0.07);
      for (let i = 0; i < 7; i++) {
        const a = rnd() * Math.PI * 2; const b = a + 1.5 + rnd();
        ctx.beginPath(); ctx.arc(px, py, r * (0.3 + rnd() * 0.55), a, b); ctx.stroke();
      }
      break;
    }
    case 'grass':
    case 'bamboo': {
      // Blades (or canes) standing up out of the clump; a cattail's brown head at a few tips.
      ctx.strokeStyle = tintOf(fill, shape === 'bamboo' ? 1.15 : 0.8); ctx.lineWidth = Math.max(0.5, r * 0.06); ctx.lineCap = 'round';
      for (let i = 0; i < 14; i++) {
        const a = rnd() * Math.PI * 2; const d = rnd() * r * 0.7;
        const x0 = px + Math.cos(a) * d; const y0 = py + Math.sin(a) * d;
        const x1 = x0 + Math.cos(a) * r * 0.25; const y1 = y0 + Math.sin(a) * r * 0.25;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        if (accent && i % 3 === 0) { ctx.save(); ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(x1, y1, Math.max(0.6, r * 0.09), 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
      }
      break;
    }
    case 'mangrove': {
      // Arching roots showing past the crown's rim.
      ctx.strokeStyle = tintOf(rim, 1.4); ctx.lineWidth = Math.max(0.6, r * 0.06);
      for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2 + rnd() * 0.3; ctx.beginPath(); ctx.moveTo(px + Math.cos(a) * r * 0.6, py + Math.sin(a) * r * 0.6); ctx.lineTo(px + Math.cos(a) * r * 0.98, py + Math.sin(a) * r * 0.98); ctx.stroke(); }
      break;
    }
    case 'gorse': {
      // Gorse in flower: yellow dots scattered over the dark shrub. The flowers are what tell it
      // from a plain bush at tile size.
      ctx.fillStyle = '#f2c230';
      const dr = Math.max(0.6, r * 0.09);
      for (let k = 0; k < 11; k++) {
        const a = rnd() * Math.PI * 2; const d = Math.sqrt(rnd()) * r * 0.75;
        ctx.beginPath(); ctx.arc(px + Math.cos(a) * d, py + Math.sin(a) * d, dr, 0, Math.PI * 2); ctx.fill();
      }
      break;
    }
    case 'birchcrown': {
      // White bark showing through the middle: a few short pale flecks.
      ctx.strokeStyle = '#f4f2e6'; ctx.lineWidth = Math.max(0.7, r * 0.09); ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 4; i++) { const a = rnd() * Math.PI * 2; const d = rnd() * r * 0.26; const x = px + Math.cos(a) * d; const y = py + Math.sin(a) * d; ctx.moveTo(x, y); ctx.lineTo(x + r * 0.03, y - r * 0.13); }
      ctx.stroke();
      break;
    }
    case 'startuft': {
      // A pale rib down each bough, and needles off it.
      ctx.strokeStyle = tintOf(fill, 1.7); ctx.lineWidth = Math.max(0.6, r * 0.06); ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 - Math.PI / 2; const c = Math.cos(a); const sn = Math.sin(a);
        ctx.moveTo(px, py); ctx.lineTo(px + c * r * 0.84, py + sn * r * 0.84);
        for (const d of [0.42, 0.64]) for (const side of [-0.55, 0.55]) { ctx.moveTo(px + c * r * d, py + sn * r * d); ctx.lineTo(px + c * r * d + Math.cos(a + side) * r * 0.2, py + sn * r * d + Math.sin(a + side) * r * 0.2); }
      }
      ctx.stroke();
      break;
    }
    case 'ragged': {
      // Stiff dark needles sticking out past the tufts.
      ctx.strokeStyle = rim; ctx.lineWidth = Math.max(0.6, r * 0.07); ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2 + rnd() * 0.4; const d = r * (0.45 + rnd() * 0.25); ctx.moveTo(px + Math.cos(a) * d, py + Math.sin(a) * d); ctx.lineTo(px + Math.cos(a + 0.2) * r * 0.97, py + Math.sin(a + 0.2) * r * 0.97); }
      ctx.stroke();
      ctx.fillStyle = tintOf(fill, 1.45);
      for (let i = 0; i < 6; i++) { const a = rnd() * Math.PI * 2; const d = rnd() * r * 0.5; ctx.beginPath(); ctx.arc(px + Math.cos(a) * d, py + Math.sin(a) * d, r * 0.09, 0, Math.PI * 2); ctx.fill(); }
      break;
    }
    case 'tiers':
    case 'spikes':
    case 'spire': {
      // Layers: smaller star tiers, each lighter, climbing toward the light (upper left).
      const points = shape === 'spire' ? 7 : shape === 'tiers' ? 9 : 8;
      const tiers = shape === 'spire' ? [[0.42, 1.5]] : [[0.66, 1.35], [0.34, 1.7]];
      const turn = rnd() * 0.7;
      tiers.forEach(([k, light], n) => {
        const ox = px - r * 0.06 * (n + 1); const oy = py - r * (shape === 'spire' ? 0.3 : 0.06) * (n + 1);
        ctx.fillStyle = tintOf(fill, light); ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const a = (i / (points * 2)) * Math.PI * 2 + turn + n * 0.35; const d = r * k * (i % 2 ? 0.5 : 1);
          const x = ox + Math.cos(a) * d; const y = oy + Math.sin(a) * d;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.closePath(); ctx.fill();
      });
      break;
    }
    case 'willow': {
      ctx.strokeStyle = tintOf(fill, 1.15);
      ctx.lineWidth = Math.max(0.6, r * 0.05);
      const n = 8 + Math.round(rnd() * 2);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd() * 0.2;
        const x0 = px + Math.cos(a) * r * 0.3; const y0 = py + Math.sin(a) * r * 0.3;
        const x1 = px + Math.cos(a) * r * 1.08; const y1 = py + Math.sin(a) * r * 1.08 + r * 0.12;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      break;
    }
    case 'dead':
    case 'joshua': {
      ctx.strokeStyle = rim;
      ctx.lineWidth = Math.max(0.7, r * 0.09);
      ctx.lineCap = 'round';
      const n = 5 + Math.round(rnd());
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd() * 0.4;
        const x1 = px + Math.cos(a) * r * 0.95; const y1 = py + Math.sin(a) * r * 0.95;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x1, y1); ctx.stroke();
        if (shape === 'joshua') {
          // A spiky tuft at every branch tip: the one thing that tells a joshua tree from a dead
          // one seen from above (with only the branches, the two tiles were the same picture).
          ctx.save();
          ctx.strokeStyle = '#6f7d3c';
          ctx.lineWidth = Math.max(0.8, r * 0.1);
          for (let k = 0; k < 8; k++) {
            const b = (k / 8) * Math.PI * 2;
            ctx.beginPath(); ctx.moveTo(x1, y1);
            ctx.lineTo(x1 + Math.cos(b) * r * 0.3, y1 + Math.sin(b) * r * 0.3); ctx.stroke();
          }
          ctx.restore();
        }
      }
      break;
    }
    case 'palm': {
      ctx.fillStyle = fill;
      const n = 7 + Math.round(rnd());
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd() * 0.15;
        const tipx = px + Math.cos(a) * r * 0.98; const tipy = py + Math.sin(a) * r * 0.98;
        const perpx = -Math.sin(a); const perpy = Math.cos(a);
        const wob = r * 0.14;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(a) * r * 0.4 + perpx * wob, py + Math.sin(a) * r * 0.4 + perpy * wob);
        ctx.lineTo(tipx, tipy);
        ctx.lineTo(px + Math.cos(a) * r * 0.4 - perpx * wob, py + Math.sin(a) * r * 0.4 - perpy * wob);
        ctx.closePath(); ctx.fill();
      }
      break;
    }
    case 'log': {
      ctx.strokeStyle = tintOf(fill, 1.3);
      ctx.lineWidth = Math.max(0.7, r * 0.08);
      const ex = px + r * 0.78;
      for (const off of [-0.14, 0.06]) {
        ctx.beginPath();
        ctx.ellipse(ex + off * r, py, r * 0.14, r * 0.4, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      break;
    }
    case 'rock':
    case 'rocks': {
      // An angular facet: a jagged polygon lighter at the upper-left, plus a darker rim stroke -
      // "reads as angular" against the round baseline `treeShapes` gives the key/clump passes.
      const n = 6 + Math.round(rnd());
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd() * 0.3;
        const rad = r * (0.75 + rnd() * 0.2);
        pts.push([px + Math.cos(a) * rad, py + Math.sin(a) * rad]);
      }
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = tintOf(rim, 0.8);
      ctx.lineWidth = Math.max(0.7, r * 0.06);
      ctx.stroke();
      // A lighter top-left facet, roughly a third of the rock.
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1 % n][0], pts[1 % n][1]);
      ctx.closePath();
      ctx.fillStyle = tintOf(fill, 1.3);
      ctx.fill();
      break;
    }
    case 'pole': {
      // A short dark crossarm stroke across the disc - the one thing that separates a pole from a
      // rock at this pixel size, seen from directly above. Floored the same way `treeShapes`'s
      // disc is (the raw canopy-derived `r` here is 0.72 raster px at MAP_PPY, sub-pixel).
      ctx.strokeStyle = rim;
      ctx.lineWidth = Math.max(0.9, r * 0.22);
      ctx.lineCap = 'round';
      const arm = Math.max(2.2, r * 1.7);
      ctx.beginPath();
      ctx.moveTo(px - arm, py);
      ctx.lineTo(px + arm, py);
      ctx.stroke();
      break;
    }
    default:
      break;
  }
}

/** A lighter or darker version of a hex colour, as a fraction of its own brightness. */
function tintOf(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

/** WILDFLOWERS (2026-09-23). Matt, on the first flower beds (soil, a stone edge, confetti of
 *  colours): "those flower beds look really bad" ... "they'd be wild flowers". So a `flowerbed`
 *  decor is a loose MEADOW PATCH: an uneven edge of longer grass, flowers in natural DRIFTS of one
 *  colour each, a few loose singles, no soil and no edging. Looks only (holes.js never reads decor).
 *
 *  One generator in WORLD YARDS, seeded from the patch itself, so the game's top-down map and the
 *  editor's standing flowers are the same flowers in the same places. Colours: yellow, white,
 *  purple, cornflower blue and a little pink - none relies on red-vs-green (Matt is colourblind). */
const WILD = [['#ffd84a', 3], ['#fffaf0', 3], ['#a98be0', 2], ['#7fa8f0', 2], ['#f7a8c4', 1]];
function inPoly(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]; const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const _wild = new Map();
/** `d` is a decor entry: `{at, kind}` (a tapped patch, ~3 yd across) or `{poly, kind}` (drawn).
 *  Returns `{ edge, tufts: [[x,y]], flowers: [{x, y, c, h}] }`, cached per patch. */
export function wildflowers(d) {
  const key = JSON.stringify(d.poly || d.at);
  let w = _wild.get(key);
  if (w) return w;
  const seedPt = d.poly ? d.poly[0] : d.at;
  const rnd = mulberry32((Math.round(seedPt[0] * 131) ^ Math.round(seedPt[1] * 977)) >>> 0);
  let edge = d.poly;
  if (!edge) {
    const R = 6; const ph = rnd() * 6;
    edge = Array.from({ length: 20 }, (_, i) => {
      const a = (i / 20) * Math.PI * 2;
      const r = R * (0.82 + 0.14 * Math.sin(a * 3 + ph) + 0.08 * Math.sin(a * 5 + ph * 2));
      return [d.at[0] + Math.cos(a) * r, d.at[1] + Math.sin(a) * r];
    });
  }
  const bb = bboxOf(edge);
  const area = Math.max(4, (bb.maxX - bb.minX) * (bb.maxY - bb.minY) * 0.7);
  const inside = (x, y) => inPoly(x, y, edge);
  const pick = () => { let t = rnd() * 11; for (const [c, wgt] of WILD) { t -= wgt; if (t <= 0) return c; } return WILD[0][0]; };
  const flowers = []; const tufts = [];
  const nDrift = Math.max(3, Math.min(40, Math.round(area / 7)));
  for (let k = 0; k < nDrift; k++) {
    let cx = 0; let cy = 0; let ok = false;
    for (let tries = 0; tries < 12 && !ok; tries++) { cx = bb.minX + rnd() * (bb.maxX - bb.minX); cy = bb.minY + rnd() * (bb.maxY - bb.minY); ok = inside(cx, cy); }
    if (!ok) continue;
    const c = pick(); const spread = 0.5 + rnd() * 0.9; const n = 5 + Math.floor(rnd() * 7);
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2; const r = spread * Math.sqrt(rnd());
      const x = cx + Math.cos(a) * r; const y = cy + Math.sin(a) * r;
      if (inside(x, y)) flowers.push({ x, y, c, h: 0.3 + rnd() * 0.5 });
    }
  }
  const nSingle = Math.round(area / 4);
  for (let i = 0; i < nSingle; i++) {
    const x = bb.minX + rnd() * (bb.maxX - bb.minX); const y = bb.minY + rnd() * (bb.maxY - bb.minY);
    if (inside(x, y)) flowers.push({ x, y, c: rnd() < 0.5 ? '#fffaf0' : '#ffd84a', h: 0.25 + rnd() * 0.4 });
  }
  for (let y = bb.minY + 0.5; y < bb.maxY; y += 1.1) {
    for (let x = bb.minX + 0.5; x < bb.maxX; x += 1.1) {
      const jx = x + (rnd() - 0.5) * 0.8; const jy = y + (rnd() - 0.5) * 0.8;
      if (inside(jx, jy)) tufts.push([jx, jy]);
    }
  }
  w = { edge, tufts, flowers };
  _wild.set(key, w);
  return w;
}

/** Paint a wildflower patch top-down. `toPx` maps world yards to raster px; `ppy` px per yard. */
export function paintWildflowers(ctx, d, toPx, ppy) {
  const w = wildflowers(d);
  ctx.save();
  ctx.beginPath();
  w.edge.forEach((p, i) => { const [x, y] = toPx(p[0], p[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.closePath();
  ctx.fillStyle = 'rgba(206,222,128,.38)';   // longer, paler meadow grass over whatever is under it
  ctx.fill();
  ctx.strokeStyle = 'rgba(96,120,52,.55)';
  ctx.lineWidth = Math.max(0.6, ppy * 0.12);
  for (const [tx, ty] of w.tufts) {
    const [x, y] = toPx(tx, ty); const l = ppy * 0.45;
    ctx.beginPath(); ctx.moveTo(x - l * 0.4, y + l * 0.3); ctx.lineTo(x - l * 0.1, y - l * 0.3); ctx.moveTo(x + l * 0.3, y + l * 0.3); ctx.lineTo(x + l * 0.1, y - l * 0.35); ctx.stroke();
  }
  const dr = Math.max(0.7, ppy * 0.2);
  for (const f of w.flowers) {
    const [x, y] = toPx(f.x, f.y);
    ctx.fillStyle = f.c; ctx.beginPath(); ctx.arc(x, y, dr, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

/** A decor SPRITE, top-down, 3-4 yds across (`docs/HANDOFF-GOLF-OBJECTS.md` section 4): bench (a
 *  brown slab with two legs), sign (a post with a small board) and flagpole (a pole with a
 *  triangular pennant). Cosmetic only - `holes.js` never consults `decor`, so an unrecognised
 *  `kind` simply draws nothing rather than crashing a course that outruns this renderer. `ppy` is
 *  pixels per yard (so the sprite scales with `MAP_PPY` here and with the editor's own zoom in
 *  `canvas.js`, if it ever draws one directly); `rot` is radians. */
export function drawDecorSprite(ctx, kind, px, py, ppy, rot, pal) {
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(rot || 0);
  if (kind === 'bench') {
    const w2 = 1.6 * ppy; const h2 = 0.5 * ppy;
    ctx.fillStyle = '#6b4a2f';
    ctx.fillRect(-w2, -h2, w2 * 2, h2 * 2);
    ctx.strokeStyle = '#4a3220';
    ctx.lineWidth = Math.max(0.6, ppy * 0.06);
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath(); ctx.moveTo(i * w2 * 0.36, -h2); ctx.lineTo(i * w2 * 0.36, h2); ctx.stroke();
    }
    ctx.fillStyle = '#3a2818';
    const legR = Math.max(1, ppy * 0.14);
    ctx.beginPath(); ctx.arc(-w2 * 0.75, 0, legR, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(w2 * 0.75, 0, legR, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'sign') {
    ctx.fillStyle = '#6b5a3f';
    const postR = Math.max(1, ppy * 0.16);
    ctx.beginPath(); ctx.arc(0, 0, postR, 0, Math.PI * 2); ctx.fill();
    const bw = 0.9 * ppy; const bh = 0.55 * ppy;
    ctx.fillStyle = '#e8dcc0';
    ctx.fillRect(postR * 0.5, -bh, bw, bh * 2);
    ctx.strokeStyle = '#6b5a3f';
    ctx.lineWidth = Math.max(0.6, ppy * 0.06);
    ctx.strokeRect(postR * 0.5, -bh, bw, bh * 2);
  } else if (kind === 'flowerbed') {
    // Wildflowers (see `wildflowers` above), painted around this point at this scale.
    paintWildflowers(ctx, { at: [0, 0], kind }, (x, y) => [x * ppy, -y * ppy], ppy);
  } else if (kind === 'flagpole') {
    ctx.fillStyle = '#d8d8d8';
    const postR = Math.max(1, ppy * 0.12);
    ctx.beginPath(); ctx.arc(0, 0, postR, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = (pal && pal.pin) || '#e01b1b';
    ctx.beginPath();
    ctx.moveTo(postR * 0.6, -0.05 * ppy);
    ctx.lineTo(postR * 0.6 + 0.9 * ppy, 0.12 * ppy);
    ctx.lineTo(postR * 0.6, 0.3 * ppy);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** THE WIRE (2026-09-22, `docs/HANDOFF-GOLF-POWER-LINES.md` section 4): two thin parallel dark
 *  strokes along each span of `hole.lines`, plus a shadow offset by the same SHADOW_LEN/
 *  SHADOW_DROP rule a tree uses - `h` (the wire's own height) standing in for a tree's `height`.
 *  Drawn AFTER the poles (which are ordinary TREE entries, from `hole.treeTypes`, and so are
 *  already composited by the tree pass above this call site) directly onto the MAP canvas rather
 *  than the translucent tree layer: a wire has no canopy to fade for a putt underneath it, so it
 *  stays solid at every zoom, the same as a green's edge or a bunker's rim.
 *
 *  Everything is worked out in RASTER (map-pixel) space, off points already run through `toPx`,
 *  so the perpendicular offset between the two strokes is exact regardless of the world/screen
 *  y-flip `toPx` carries. Every stroke is floored at 1 raster px, which is what keeps a wire
 *  legible at `MAP_PPY` (2.4 px/yd) - the same floor `swamp`'s reeds and a green's edge use.
 *
 *  Guarded on `hole.lines` being absent, which is every course except one built in the Course
 *  Creator: `buildMap` is called on every hole in this repo and must not assume the field exists. */
const WIRE_GAP_YD = 0.25;         // MEASURED against the spec's "about 0.25 yd apart"
const WIRE_STROKE_YD = 0.10;      // a thin cable, floored below to stay visible at MAP_PPY
const WIRE_COLOR = '#26261f';

function drawWire(ctx, hole, toPx) {
  if (!hole.lines || !hole.lines.length) return;
  for (const ln of hole.lines) {
    const pts = ln.pts;
    if (!pts || pts.length < 2) continue;
    // The BUILT hole's own shape is `{pts, lo, hi}` (holegen.js, docs/HANDOFF-GOLF-POWER-LINES.md
    // section 1) - the wire is drawn at the CENTRE of that band, `lo + 1`. `ln.h` is kept as a
    // fallback for a hand-built stand-in hole (a browser probe, or a palette sampler built before
    // the engine's holegen.js ran) that sets the height directly rather than the band.
    const h = ln.lo != null ? ln.lo + 1 : (ln.h == null ? 10 : ln.h);
    const raster = pts.map((p) => toPx(p[0], p[1]));

    // The shadow first, so the wire itself paints over it - the same offset-and-composite rule a
    // tree's crown shadow uses, just applied to a polyline instead of an ellipse per canopy.
    ctx.save();
    ctx.globalAlpha = SHADOW_ALPHA;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = Math.max(1, MAP_PPY * WIRE_STROKE_YD * 3);
    ctx.beginPath();
    raster.forEach(([x, y], i) => {
      const sxp = x - h * SHADOW_LEN * MAP_PPY;
      const syp = y + h * SHADOW_DROP * MAP_PPY;
      if (i === 0) ctx.moveTo(sxp, syp); else ctx.lineTo(sxp, syp);
    });
    ctx.stroke();
    ctx.restore();

    // Two parallel strokes, offset along each point's own normal (averaged from the segments
    // either side, so a bend in the span is followed rather than kinked at the vertex).
    const gapPx = Math.max(1, WIRE_GAP_YD * MAP_PPY);
    const lw = Math.max(1, MAP_PPY * WIRE_STROKE_YD);
    ctx.strokeStyle = WIRE_COLOR;
    ctx.lineWidth = lw;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      for (let i = 0; i < raster.length; i++) {
        const [x, y] = raster[i];
        let nx = 0; let ny = 0;
        if (i > 0) {
          const [px0, py0] = raster[i - 1];
          const dx = x - px0; const dy = y - py0;
          const len = Math.hypot(dx, dy) || 1;
          nx += -dy / len; ny += dx / len;
        }
        if (i < raster.length - 1) {
          const [px1, py1] = raster[i + 1];
          const dx = px1 - x; const dy = py1 - y;
          const len = Math.hypot(dx, dy) || 1;
          nx += -dy / len; ny += dx / len;
        }
        const nlen = Math.hypot(nx, ny) || 1;
        nx /= nlen; ny /= nlen;
        const ox = x + nx * side * gapPx / 2;
        const oy = y + ny * side * gapPx / 2;
        if (i === 0) ctx.moveTo(ox, oy); else ctx.lineTo(ox, oy);
      }
      ctx.stroke();
    }
  }
}

/** Hillshade strength: grades are exaggerated this many times before lighting, and a face lit
 *  square-on or turned fully away reaches this alpha. A 3 % fairway roll reads; a bank reads dark. */
export const TERRAIN_SHADE_EXAG = 7;
export const TERRAIN_SHADE_ALPHA = 0.26;

/** Light minus flat for one terrain node: > 0 faces the light (top left of the screen), < 0 away. */
export function terrainShadeAt(t, c, r) {
  const f = t.f ? t.f.phi : 0;                      // a turned map's grid is still north up: turn the light to it
  const z = t.z; const at = (cc, rr) => z[Math.max(0, Math.min(t.rows - 1, rr)) * t.cols + Math.max(0, Math.min(t.cols - 1, cc))];
  const gx = (at(c + 1, r) - at(c - 1, r)) / (2 * t.step) * TERRAIN_SHADE_EXAG;   // uphill grade, +x
  const gy = (at(c, r + 1) - at(c, r - 1)) / (2 * t.step) * TERRAIN_SHADE_EXAG;   // uphill grade, +y
  const n = Math.hypot(gx, gy, 1);
  const cf = Math.cos(f); const sf = Math.sin(f);
  const L = [-0.5 * cf + 0.5 * sf, 0.5 * sf + 0.5 * cf, 0.707];   // from up-left (screen), 45 deg high
  return (-gx * L[0] - gy * L[1] + L[2]) / n - L[2];
}

function paintTerrainShade(ctx, hole, toPx) {
  const t = hole.terrain;
  if (t.f && !hole.dataBounds) return;   // a hole on a course map: the MAP carries the shading (world.js)
  const cv = shadeOf(t);
  if (t.f) {
    // A map shown turned (world.js `turnedMap`): the same shade picture, laid down turned.
    const s = Math.sin(t.f.phi); const c = Math.cos(t.f.phi);
    const at = (e, n) => toPx(e * c - n * s, e * s + n * c);
    const e0 = t.x0 - t.step / 2; const n1 = t.y0 + (t.rows - 0.5) * t.step;
    const o = at(e0, n1); const u = at(e0 + t.step, n1); const v = at(e0, n1 - t.step);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.transform(u[0] - o[0], u[1] - o[1], v[0] - o[0], v[1] - o[1], o[0], o[1]);
    ctx.drawImage(cv, 0, 0);
    ctx.restore();
    return;
  }
  const [x0, y0] = toPx(t.x0 - t.step / 2, t.y0 + (t.rows - 0.5) * t.step);
  const [x1, y1] = toPx(t.x0 + (t.cols - 0.5) * t.step, t.y0 - t.step / 2);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cv, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

// One shade picture per height grid: a course map's tiles all scale the SAME one, so they meet.
const SHADES = new WeakMap();
function shadeOf(t) {
  if (SHADES.has(t)) return SHADES.get(t);
  const make = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
  const cv = make(t.cols, t.rows);
  const c2 = cv.getContext('2d');
  const img = c2.createImageData(t.cols, t.rows);
  for (let r = 0; r < t.rows; r++) {
    for (let c = 0; c < t.cols; c++) {
      const v = terrainShadeAt(t, c, r);
      const k = ((t.rows - 1 - r) * t.cols + c) * 4;  // canvas rows run DOWN the hole's y
      const a = Math.min(1, Math.abs(v) / 0.35) * TERRAIN_SHADE_ALPHA;
      const lum = v > 0 ? 255 : 0;
      img.data[k] = lum; img.data[k + 1] = lum; img.data[k + 2] = v > 0 ? 235 : 20;
      img.data[k + 3] = Math.round(a * 255);
    }
  }
  c2.putImageData(img, 0, 0);
  SHADES.set(t, cv);
  return cv;
}

/** BUILDINGS, PARKING LOTS, AND ROADS (2026-12-23, Matt: "I want it to be a true clone of the course"). All
 *  opt-in: an `oob` surface with `roof: '#rrggbb'` is a building, one with `lot: true` is a car park, and a
 *  `decor` piece of kind 'road' is asphalt. Without them nothing is drawn differently. */
const ASPHALT = '#85888a';
const ASPHALT_EDGE = '#a6a9aa';

/** The way a building lies: of its own edges' directions, the one whose box round it is smallest, turned
 *  to run along the box's LONG side. Returns { ux, uy, cx, cy } (unit ridge direction, box centre). */
export function roofAxis(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]; const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const ux = (b[0] - a[0]) / len; const uy = (b[1] - a[1]) / len;
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    for (const [x, y] of pts) {
      const u = x * ux + y * uy; const v = y * ux - x * uy;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area - 1e-6) continue;
    const um = (u0 + u1) / 2; const vm = (v0 + v1) / 2;
    const long = u1 - u0 >= v1 - v0;
    best = { area, cx: um * ux - vm * uy, cy: um * uy + vm * ux, ux: long ? ux : -uy, uy: long ? uy : ux };
  }
  return best;
}

/** One building from above: its shadow on the ground to the lower right (the trees' sun is upper left), a
 *  lighter and a darker half either side of the ridge, and a thin dark outline. */
function drawRoof(ctx, poly, roof, toPx) {
  const pts = poly.map((p) => toPx(p[0], p[1]));
  const trace = (dx = 0, dy = 0) => { ctx.beginPath(); pts.forEach(([x, y], i) => { if (i) ctx.lineTo(x + dx, y + dy); else ctx.moveTo(x + dx, y + dy); }); ctx.closePath(); };
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.11)';
  for (const d of [2.2, 1.6, 1]) { trace(d * MAP_PPY * 0.8, d * MAP_PPY); ctx.fill(); }   // three faint steps: soft
  trace(); ctx.fillStyle = tintOf(roof, 0.8); ctx.fill();
  const axis = roofAxis(pts);
  if (axis) {
    const { ux, uy, cx, cy } = axis;
    let nx = -uy; let ny = ux;
    if (nx + ny > 0) { nx = -nx; ny = -ny; }   // the lit half faces up and left
    const R = 4000;
    ctx.save(); ctx.clip();
    ctx.fillStyle = tintOf(roof, 1.18);
    ctx.beginPath();
    ctx.moveTo(cx - ux * R, cy - uy * R); ctx.lineTo(cx + ux * R, cy + uy * R);
    ctx.lineTo(cx + ux * R + nx * R, cy + uy * R + ny * R); ctx.lineTo(cx - ux * R + nx * R, cy - uy * R + ny * R);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = tintOf(roof, 1.45); ctx.lineWidth = Math.max(1, MAP_PPY * 0.45);
    ctx.beginPath(); ctx.moveTo(cx - ux * R, cy - uy * R); ctx.lineTo(cx + ux * R, cy + uy * R); ctx.stroke();
    ctx.restore();
  }
  trace(); ctx.strokeStyle = tintOf(roof, 0.4); ctx.lineWidth = Math.max(1, MAP_PPY * 0.45); ctx.stroke();
  ctx.restore();
}

/** Road pieces as ONE shape (every piece wound the same way, then filled and hair-stroked together), so
 *  the quads of a road meet with no seam and overlapping ones do not cancel. */
function drawRoads(ctx, pieces, toPx) {
  if (!pieces.length) return;
  ctx.save();
  ctx.beginPath();
  for (const poly of pieces) {
    let area = 0;
    for (let i = 0; i < poly.length; i++) { const a = poly[i]; const b = poly[(i + 1) % poly.length]; area += a[0] * b[1] - b[0] * a[1]; }
    const pts = area < 0 ? [...poly].reverse() : poly;
    pts.forEach((p, i) => { const [x, y] = toPx(p[0], p[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.closePath();
  }
  ctx.fillStyle = ASPHALT; ctx.fill();
  ctx.strokeStyle = ASPHALT; ctx.lineWidth = 1; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.restore();
}

/** Rasterise a whole hole. Returns { canvas, ppy, minX, minY, w, h }. */
const DECOR_BOX = new WeakMap();
export function buildMap(hole, theme, win = null) {
  const pal = paletteFor(theme);
  const FILL = fillsFor(pal);
  // `win` = one TILE of a course map (buildTiledMap, 2026-12-03): the picture covers only that box,
  // and the scattered textures (tufts, reeds, blades) are laid over its part of each patch only,
  // seeded from the box. On a big map (`bigMap`) only the trees near the box are drawn.
  const b = win || hole.bounds;
  const big = !!(win || hole.bigMap);
  const PAD = 30;   // yards: the widest tree crown, its shadow, and every edge stroke
  const near = (bb) => !big || (bb.maxX > b.minX - PAD && bb.minX < b.maxX + PAD && bb.maxY > b.minY - PAD && bb.minY < b.maxY + PAD);
  const inWin = (bb) => (win ? { minX: Math.max(bb.minX, b.minX - 2), maxX: Math.min(bb.maxX, b.maxX + 2), minY: Math.max(bb.minY, b.minY - 2), maxY: Math.min(bb.maxY, b.maxY + 2) } : bb);
  const winSeed = win ? Math.round(b.minX * 31 + b.minY * 17) : 0;
  // THE GRASS FIELD (2026-12-03, world.js / holes.js grassReader): over ground `under`, each entry's
  // loops filled EVEN-ODD with its kind, lowest first, clipped by the caller to that ground. The same
  // rule the lie reads, so what is painted is what the ball lies on.
  const grassOver = (ctx, under, bb) => {
    for (const g of hole.grass || []) {
      if (g.within !== under) continue;
      const loops = g.loops.filter((l) => { const lb = bboxOf(l); return lb.maxX > bb.minX && lb.minX < bb.maxX && lb.maxY > bb.minY && lb.minY < bb.maxY; });
      if (!loops.length) continue;
      ctx.save();
      ctx.beginPath();
      for (const l of loops) l.forEach((p, i) => { const [x, y] = toPx(p[0], p[1]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.clip('evenodd');
      ctx.fillStyle = FILL[g.kind];
      ctx.fillRect(0, 0, w, h);
      if (K > 0.6 || coarse) grassTexture(ctx, g.kind, bb, toPx, coarse || K <= 0.6);
      ctx.restore();
    }
  };
  const nearTrees = !big ? treesOf(hole)
    : treesOf(hole).filter((t) => t.x > b.minX - PAD && t.x < b.maxX + PAD && t.y > b.minY - PAD && t.y < b.maxY + PAD);
  const w = Math.ceil((b.maxX - b.minX) * MAP_PPY);
  const h = Math.ceil((b.maxY - b.minY) * MAP_PPY);
  // `picScale` (a setup-screen picture, 2026-12-03): drawn at the size it is shown, not at the map's
  // full detail; every layer is scaled the same, so the picture is the same one, smaller.
  const K = hole.picScale > 0 && hole.picScale < 1 ? hole.picScale : 1;
  // A COARSE picture (the course map view's overview, OVERVIEW_K): bigger crowns further apart, no tree
  // shadows, no clumps or accents on single trees. At a quarter of the detail they would not show.
  const coarse = K < 0.5;
  const cw = Math.max(1, Math.ceil(w * K)); const ch = Math.max(1, Math.ceil(h * K));
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  const ctx = cv.getContext('2d');
  if (K !== 1) ctx.scale(K, K);
  // World y runs UP the hole; canvas y runs down. The flip lives here and nowhere else.
  const toPx = (x, y) => [(x - b.minX) * MAP_PPY, (b.maxY - y) * MAP_PPY];

  ctx.fillStyle = FILL[hole.base] || pal.heavyRough;
  ctx.fillRect(0, 0, w, h);

  // The base's own texture, laid down before any surface is painted over it - which is what makes
  // this cheap: a tuft that lands where the fairway will be is simply covered up.
  if (hole.base === 'lightRough' || hole.base === 'heavyRough' || hole.base === 'trees') {
    if (K > 0.6) scatterTufts(ctx, b, toPx, tintOf(FILL[hole.base] || pal.heavyRough, 1.18), (hole.n | 0) * 733 + 11 + winSeed);
  }
  if (hole.grass) grassOver(ctx, hole.base, b);   // pine straw on the woods floor
  // AN OCEAN BASE (2026-09-29, Coral Keys): swell lines across the open water, and a band of pale
  // SHALLOWS round every island, drawn as a wide stroke of each land outline before the land is
  // painted over its inner half. Art only - the lie is still `water` everywhere no land covers.
  if (hole.base === 'water') {
    scatterWaves(ctx, b, toPx, tintOf(FILL.water, 0.86), (hole.n | 0) * 733 + 17);
    ctx.save();
    ctx.strokeStyle = tintOf(FILL.water, 1.22);
    ctx.lineWidth = 9 * MAP_PPY;
    ctx.lineJoin = 'round';
    for (const s of hole.surfaces) {
      if (s.kind === 'water' || s.poly === 'green') continue;
      tracePoly(ctx, polyOf(s, hole), toPx);
      ctx.stroke();
    }
    ctx.restore();
  }

  const buildings = [];
  for (const s of hole.surfaces) {
    const poly = polyOf(s, hole);
    if (big && !near(bboxOf(poly))) continue;
    if (s.kind === 'oob' && s.roof) { buildings.push([poly, s.roof]); continue; }   // painted below, over the ground
    if (s.kind === 'oob' && s.lot) {
      ctx.save();
      tracePoly(ctx, poly, toPx); ctx.fillStyle = ASPHALT; ctx.fill(); ctx.clip();
      tracePoly(ctx, poly, toPx); ctx.strokeStyle = ASPHALT_EDGE; ctx.lineWidth = MAP_PPY * 1.4; ctx.stroke();
      ctx.restore();
      continue;
    }
    ctx.save();
    tracePoly(ctx, poly, toPx);
    ctx.fillStyle = FILL[s.kind] || pal.heavyRough;
    ctx.fill();

    if (s.kind === 'fairway') {
      // Mown in vertical stripes of two alternating greens (§11). Clipped to the fairway so the
      // stripes end where the mower did.
      // MEASURED: a 48 device px period on the reference, 16 px dark against 32 px light. At its
      // 12.7 px/yd that is a 3.8 yd period - one narrow dark band every two and a half light ones,
      // not the even 7-on-7-off this used to draw.
      ctx.clip();
      const bb = bboxOf(poly);
      const period = MOW_PERIOD_YD * MAP_PPY;
      const dark = period * MOW_DARK_SHARE;
      ctx.fillStyle = pal.fairwayB;
      const [x0] = toPx(bb.minX, 0);
      const [x1] = toPx(bb.maxX, 0);
      for (let x = x0; x < x1; x += period) ctx.fillRect(x, 0, dark, h);
    } else if (s.kind === 'lightRough' || s.kind === 'heavyRough' || s.kind === 'trees') {
      ctx.clip();
      if (K > 0.6) scatterTufts(ctx, inWin(bboxOf(poly)), toPx, tintOf(FILL[s.kind] || pal.heavyRough, 1.18),
        (hole.n | 0) * 733 + s.kind.length * 97 + Math.round(bboxOf(poly).minX) + winSeed);
      if (hole.grass && s.kind === 'lightRough') grassOver(ctx, 'lightRough', inWin(bboxOf(poly)));
    } else if (GRASS_KINDS.has(s.kind)) {
      ctx.clip();
      grassTexture(ctx, s.kind, inWin(bboxOf(poly)), toPx, coarse || K <= 0.6);
    } else if (s.kind === 'water') {
      // WATER IS BANDED, AND IT DOES NOT MEET THE GRASS DIRECTLY. See PALETTE's water block for the
      // column that was measured. Painted from the outside in: the dirt bank first, wide, so the
      // fill covers its inner half and leaves a shoreline; then the mud line; then the ripples.
      ctx.restore();
      ctx.strokeStyle = pal.bank;
      ctx.lineWidth = MAP_PPY * 2.4;
      tracePoly(ctx, poly, toPx); ctx.stroke();
      ctx.save();
      tracePoly(ctx, poly, toPx);
      // The BODY of the water is the mid band; the bright one is the ripple laid over it. Doing it
      // the other way round - which the first attempt did - turns a pond into a barcode, because
      // the bright tone then covers most of the surface.
      ctx.fillStyle = pal.waterBand; ctx.fill();
      ctx.clip();
      ctx.strokeStyle = pal.bankMud;
      ctx.lineWidth = MAP_PPY * 1.0;
      tracePoly(ctx, poly, toPx); ctx.stroke();
      ctx.strokeStyle = pal.waterEdge;
      ctx.lineWidth = MAP_PPY * 1.4;
      tracePoly(ctx, poly, toPx); ctx.stroke();
      // The ripples: wide, soft horizontal bands. Horizontal on purpose - it is a top-down view,
      // and a band that followed the shoreline would read as a contour map.
      //
      // THEY ARE DELIBERATELY FAINT. The measured column (bright / mid / bright, 6-18 px each)
      // was taken in SHALLOW water right at the shore, where the contrast is at its highest; a
      // band drawn at that strength across a whole pond reads as a barcode, which is exactly what
      // the first attempt looked like. Half alpha over a 10 yd period is the same rhythm without
      // the shout.
      const wb = bboxOf(poly);
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = pal.water;
      for (let yy = wb.minY; yy < wb.maxY; yy += 10) {
        const [, py] = toPx(0, yy);
        ctx.fillRect(0, py - 3.4 * MAP_PPY, w, 3.4 * MAP_PPY);
      }
      ctx.globalAlpha = 1;
    } else if (s.kind === 'oob') {
      // OUT OF BOUNDS: pale diagonal hatching over the ground, and WHITE STAKES along the edge every
      // ~7 yd - the marker a golfer reads. White with a dark rim, so it reads on every look.
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.fill();
      const bb = bboxOf(poly);
      ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = Math.max(1, MAP_PPY * 0.4);
      const [hx0, hy0] = toPx(bb.minX, bb.maxY); const [hx1, hy1] = toPx(bb.maxX, bb.minY);
      for (let o = -(hy1 - hy0); o < hx1 - hx0; o += MAP_PPY * 4) { ctx.beginPath(); ctx.moveTo(hx0 + o, hy0); ctx.lineTo(hx0 + o + (hy1 - hy0), hy1); ctx.stroke(); }
      ctx.restore(); ctx.save();
      for (const [sx, sy] of coarse ? [] : stakesAlong(poly, 7)) {
        const [px, py] = toPx(sx, sy);
        ctx.fillStyle = '#2a2a2a'; ctx.beginPath(); ctx.arc(px, py, Math.max(1.6, MAP_PPY * 0.55), 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(px, py, Math.max(1.1, MAP_PPY * 0.38), 0, Math.PI * 2); ctx.fill();
      }
    } else if (s.kind === 'tallGrass') {
      // TALL GRASS: dense upright blades in two tones, seeded from the patch, and a soft darker rim.
      ctx.clip();
      const bb = inWin(bboxOf(poly));
      const rnd = mulberry32(Math.round(bb.minX * 613) ^ Math.round(bb.minY * 389));
      const base = FILL.tallGrass;
      ctx.lineWidth = Math.max(1, MAP_PPY * 0.35);
      ctx.lineCap = 'round';
      for (let yy = bb.minY; yy < (coarse ? bb.minY : bb.maxY); yy += 0.9) {
        for (let xx = bb.minX; xx < bb.maxX; xx += 0.9) {
          const jx = xx + (rnd() - 0.5) * 0.9; const jy = yy + (rnd() - 0.5) * 0.9;
          const [px, py] = toPx(jx, jy);
          const len = MAP_PPY * (1.0 + rnd() * 0.8); const lean = (rnd() - 0.5) * len * 0.6;
          ctx.strokeStyle = tintOf(base, rnd() < 0.5 ? 0.78 : 1.22);
          ctx.beginPath(); ctx.moveTo(px, py + len * 0.5); ctx.lineTo(px + lean, py - len * 0.5); ctx.stroke();
        }
      }
      ctx.restore(); ctx.save();
      tracePoly(ctx, poly, toPx);
      ctx.strokeStyle = tintOf(base, 0.8); ctx.lineWidth = MAP_PPY * 0.8; ctx.stroke();
    } else if (s.kind === 'swamp') {
      // NOT WATER: no bank, no mud line, no ripple bands - a swamp is dark olive-brown ground the
      // ball plugs into, not a body of water it drops out of. The "mottled" read comes from short
      // vertical reed dashes in a darker tone, seeded from the poly the same way the sand dots are
      // seeded from theirs, so the reeds are the same every load.
      ctx.clip();
      const bb = inWin(bboxOf(poly));
      const rnd = mulberry32(Math.round(bb.minX * 977) ^ Math.round(bb.minY * 733));
      ctx.strokeStyle = tintOf(FILL.swamp, 0.72);
      ctx.lineWidth = Math.max(1, MAP_PPY * 0.4);
      ctx.lineCap = 'butt';
      for (let yy = bb.minY; yy < (coarse ? bb.minY : bb.maxY); yy += 1.1) {
        for (let xx = bb.minX; xx < bb.maxX; xx += 1.1) {
          if (rnd() < 0.6) continue;
          const jx = xx + (rnd() - 0.5) * 1.1;
          const jy = yy + (rnd() - 0.5) * 1.1;
          const [px, py] = toPx(jx, jy);
          const len = MAP_PPY * (0.9 + rnd() * 0.6);
          ctx.beginPath();
          ctx.moveTo(px, py + len * 0.5);
          ctx.lineTo(px, py - len * 0.5);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = pal.swampEdge || pal.bank;
      ctx.lineWidth = MAP_PPY * 1.2;
      tracePoly(ctx, poly, toPx); ctx.stroke();
    } else if (s.kind === 'fairwayBunker' || s.kind === 'greensideBunker') {
      // Dithered speckle in the sand, and a BANK: the reference's bunkers have a stepped darker
      // rim a couple of art pixels wide inside their edge, which is what makes them read as a dish
      // rather than as a puddle of cream.
      ctx.clip();
      const bb = inWin(bboxOf(poly));
      ctx.fillStyle = pal.sandDot;
      for (let yy = bb.minY; yy < (coarse ? bb.minY : bb.maxY); yy += 1.4) {
        for (let xx = bb.minX; xx < bb.maxX; xx += 1.4) {
          if (((Math.round(xx) + Math.round(yy)) & 3) !== 0) continue;
          const [px, py] = toPx(xx, yy);
          ctx.fillRect(px, py, MAP_PPY, MAP_PPY);
        }
      }
      ctx.strokeStyle = tintOf(pal.sandDot, 0.9);
      ctx.lineWidth = MAP_PPY * 1.6;
      tracePoly(ctx, poly, toPx); ctx.stroke();
    } else if (s.kind === 'green') {
      ctx.strokeStyle = pal.greenEdge;
      ctx.lineWidth = MAP_PPY * 1.2;
      tracePoly(ctx, poly, toPx); ctx.stroke();
    }
    ctx.restore();

    // THE SEAM, outside the clip so it lands on BOTH surfaces (see SEAM_ALPHA above). Water paints
    // its own dirt bank and does not want a black line on top of it.
    if (s.kind !== 'water') {
      ctx.strokeStyle = `rgba(0,0,0,${SEAM_ALPHA})`;
      ctx.lineWidth = MAP_PPY * SEAM_PX;
      tracePoly(ctx, poly, toPx); ctx.stroke();
    }
  }

  // DECOR: a `{poly}` entry is art-only ground (a cart path, unchanged since 2026-09-16); a
  // `{at, kind, rot}` entry is a SPRITE (bench/sign/flagpole, 2026-09-22) - a few yards across,
  // drawn here so it sits on top of the ground and (below) under the trees, exactly like the real
  // world: a bench under a tree's shade reads wrong if the tree is painted first.
  const roads = (hole.decor || []).filter((d) => d.kind === 'road' && d.poly && (!big || near(bboxOf(d.poly))));
  drawRoads(ctx, roads.map((d) => d.poly), toPx);
  for (const d of hole.decor || []) {
    if (d.kind === 'road' && d.poly) continue;
    // On a big map only the paths near this picture (Bay Club has 1,500 path pieces).
    if (big && d.poly) { let bb = DECOR_BOX.get(d); if (!bb) DECOR_BOX.set(d, bb = bboxOf(d.poly)); if (!near(bb)) continue; }
    if (d.kind === 'flowerbed') { paintWildflowers(ctx, d, toPx, MAP_PPY); continue; }
    if (d.poly) {
      tracePoly(ctx, d.poly, toPx);
      ctx.fillStyle = pal.path;
      ctx.fill();
      continue;
    }
    if (!d.at) continue;
    const [px, py] = toPx(d.at[0], d.at[1]);
    drawDecorSprite(ctx, d.kind, px, py, MAP_PPY, ((d.rot || 0) * Math.PI) / 180, pal);
  }

  // THE REAL GROUND, SHADED (2026-12-02, Matt: "The fairways should have breaks etc."). A hole that
  // carries `terrain` (Bay Club, from the lidar map) gets a soft hillshade over the whole ground, lit
  // from the top left, so a slope the ball will feel is a slope the player can see. One pixel per
  // terrain node, scaled up smoothed; the wood is its own layer above it.
  if (hole.terrain) paintTerrainShade(ctx, hole, toPx);
  for (const [poly, roof] of buildings) drawRoof(ctx, poly, roof, toPx);   // a roof is flat colour: no hillshade on it

  // THE SLOPE READ IS NOT IN THE MAP ANY MORE. It is drawn per frame, at screen resolution, by
  // `drawSlope` below - see its header for why a raster at MAP_PPY could not carry it.

  // TREE SHADOWS, MEASURED 2026-09-05 off s1-tee frame 30 by pairing isolated canopies against the
  // dark patches lying on the fairway beside them:
  //
  //   canopy (909,1221) -> patch (668,1244)     -241 px across, +23 down
  //   canopy (912,1409) -> patch (705,1450)     -207 px,        +41
  //   canopy (877,1510) -> patch (680,1558)     -197 px,        +48
  //
  // So the sun is low and off to the RIGHT and the shadow is thrown LEFT and a little DOWN the
  // hole. The patches measure 180-241 px wide by 102-123 tall against a ~155 px canopy, and their
  // average colour is (124,151,63) against the fairway's (155,177,92): 0.85x its brightness, a
  // flat darkening rather than a colour of its own. Ours had none at all, which is most of why a
  // belt read as stickers laid on grass rather than as trees standing in it.
  //
  // THE OFFSET FOLLOWS THE TREE'S OWN HEIGHT, not a fixed number of yards. ~210 px at 12.7 px/yd
  // is 16.5 yds, which is 0.92 of a pine's 18 yd `height` - and a shadow whose length ignores the
  // thing casting it makes a belt of mixed specimens look pasted on. It needs no new field:
  // `height` is already there, doing the canopy-clearance job.
  //
  // IT IS COMPOSITED IN ONE PASS at SHADOW_ALPHA, not drawn per tree. Two overlapping shadows at
  // 0.15 each would stack to 0.28 and a wood would come out blotched with its own darker seams;
  // the measurement says a flat 15 %, so the ellipses are drawn opaque onto their own layer and
  // that layer is laid down once.
  if (!coarse) {
    const sh = document.createElement('canvas');
    sh.width = cw; sh.height = ch;
    const sc = sh.getContext('2d');
    if (K !== 1) sc.scale(K, K);
    sc.fillStyle = '#000';
    for (const t of nearTrees) {
      const type = hole.treeTypes[t.type];
      const shape = type.shape || (type.name === 'saguaro' ? 'cactus' : 'canopy');
      if (shape === 'log') continue;   // a log lies flat - it throws no shadow (section 3)
      const rr = (shape === 'cactus' ? Math.max(type.trunk * 1.5, 1.2) : type.canopy) * (t.s || 1) * MAP_PPY;
      const [tx, ty] = toPx(t.x, t.y);
      const th = t.h != null ? t.h : type.height;   // a hand-placed tree's own height, if it has one
      // A REAL tree (`crown`, Heritage CC) is ~27 yd tall: its full shadow lay 25 yd off as an oval of its own on the
      // fairway. Kept near enough to touch its crown.
      const near1 = type.crown ? Math.min(1, (type.canopy * (t.s || 1) * 1.7) / th) : 1;
      sc.beginPath();
      sc.ellipse(tx - th * SHADOW_LEN * near1 * MAP_PPY, ty + th * SHADOW_DROP * near1 * MAP_PPY,
        rr * SHADOW_RX, rr * SHADOW_RY, 0, 0, Math.PI * 2);
      sc.fill();
    }
    ctx.save();
    ctx.globalAlpha = SHADOW_ALPHA;
    ctx.drawImage(sh, 0, 0, w, h);
    ctx.restore();
  }

  // (see `treeShapes` above for the silhouette)
  // TREES LAST, drawn over whatever they stand on.
  //
  // REBUILT 2026-09-05 FROM A 1:1 CROP OF THE REFERENCE. Ours was a flat disc with a slightly
  // darker rim; the original's canopy is four things at once, and all four are what make a tree
  // belt read as woodland rather than as a row of buttons:
  //
  //   - a HARD BLACK OUTLINE, not a dark-green rim. That key line is what holds a canopy together
  //     against grass at this pixel size, and it is the same trick the swing meter needs.
  //   - a MOTTLED two-tone canopy: measured (104,105,22) as the body against (146,152,18)
  //     highlights, scattered in clumps rather than dithered.
  //   - a highlight biased to the UPPER LEFT, so the whole belt is lit from one direction.
  //   - a SCALLOPED underside - the bottom of the canopy is a row of bumps, not an arc.
  //
  // The clumps are seeded from the tree's own position, so a belt is the same wood every load (the
  // same reason `expandBelt` is seeded) and two trees standing side by side are not identical.
  //
  // THE WHOLE WOOD IS DRAWN IN THREE PASSES, not tree by tree. Once belts overlap - which they now
  // do, because the reference's belt is one continuous mass rather than a row of crowns - a
  // per-tree loop paints tree B's black key straight over tree A's finished canopy, and the
  // mushroom ring this file already warns about comes back at every seam. Keys first, then every
  // canopy over all of them, then the clumps: one wood, one outline.
  // THE WOOD IS PAINTED ON ITS OWN LAYER (2026-09-16), so `draw` can lay it down translucent while
  // the ball is on the green. Matt, on Red Mesa 7, whose stands crowd the putting surface: *"the
  // trees are blocking the view of the ball while putting."* A crown drawn over the cup is right
  // from above and useless when the shot is a putt underneath it. The ground alone is kept too.
  // A WHOLE COURSE'S MAP (world.js, 2026-12-03) is big - Bay Club's six holes are 3,700 x 2,200 px
  // a layer - so it keeps two layers, not three: the ground IS the first canvas, and the frame draws
  // the trees over it (`canvas` is null).
  // `lite` (a setup-screen picture): no separate ground copy, nobody reads it.
  const groundCv = hole.isMap || hole.lite ? cv : typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  if (!hole.isMap && !hole.lite) groundCv.getContext('2d').drawImage(cv, 0, 0);
  const treesCv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  const tctx = treesCv.getContext('2d');
  if (K !== 1) tctx.scale(K, K);
  tctx.imageSmoothingEnabled = false;
  // THE DEEP WOODS (2026-12-03; world.js `deepReader`): ground more than 25 yd from anything mapped is
  // one solid forest with no single trees in it. Drawn as overlapping crowns on a 5 yd grid, in the
  // same three passes as the trees (dark key, canopy, light clumps), seeded by the point itself so two
  // tiles that share an edge draw the same crowns there. A few thousand circles a tile, against the
  // tens of thousands of single trees it replaced.
  if (hole.deepAt) {
    const STEPD = coarse ? 12 : 5;
    const crowns = [];
    for (let y = Math.floor((b.minY - 10) / STEPD) * STEPD; y <= b.maxY + 10; y += STEPD) {
      for (let x = Math.floor((b.minX - 10) / STEPD) * STEPD; x <= b.maxX + 10; x += STEPD) {
        if (!hole.deepAt(x, y)) continue;
        const r = mulberry32(((x * 73856093) ^ (y * 19349663)) >>> 0);
        const [px, py] = toPx(x + (r() - 0.5) * 3.2, y + (r() - 0.5) * 3.2);
        crowns.push([px, py, (4.4 + r() * 1.8) * (coarse ? 2.2 : 1) * MAP_PPY, r(), r()]);
      }
    }
    // With `looks` on the first tree type the wood takes their colours, and a later type with a `deepShare`
    // (a pine) has that share of the crowns; without, every crown is the oak it always was.
    const [fill, rim] = TREE_FILL.oak || [pal.treeCanopy, pal.treeRim];
    const types = hole.treeTypes || [];
    const mix = types[0] && types[0].looks ? types : null;
    // In STANDS, not crown by crown: the kind is picked for a 32 yd patch (each crown's place nudged, so the
    // edges are ragged), and its colour only half taken, or the wood reads as confetti.
    const stands = new Map();
    const paintOf = (px, py, a, d) => {
      if (!mix) return null;
      const cx = Math.floor((px / MAP_PPY + b.minX + (a - 0.5) * 18) / 32); const cy = Math.floor((b.maxY - py / MAP_PPY + (d - 0.5) * 18) / 32);
      let u = placeHash(cx, cy, 1);
      let type = mix[0];
      for (let i = 1; i < mix.length; i++) { if (mix[i].deepShare > 0 && (u -= mix[i].deepShare) < 0) { type = mix[i]; break; } }
      const name = type.looks ? pickWeighted(type.looks, placeHash(cx, cy, 2)) : type.name;
      let v = stands.get(name);
      if (!v) { const q = lookPaint(name, pal); stands.set(name, v = { fill: mixHex(fill, q.fill, 0.55), rim: mixHex(rim, q.rim, 0.55) }); }
      return v;
    };
    const paints = crowns.map((c) => paintOf(c[0], c[1], c[3], c[4]));
    const key = Math.max(1.2, MAP_PPY * 0.75);
    const tints = new Map();
    const tint = (hex, f) => { const k = hex + f; let v = tints.get(k); if (!v) tints.set(k, v = tintOf(hex, f)); return v; };
    crowns.forEach(([px, py, rr], i) => { tctx.fillStyle = tint(paints[i] ? paints[i].rim : rim, 0.45); tctx.beginPath(); tctx.arc(px, py, rr + key, 0, Math.PI * 2); tctx.fill(); });
    crowns.forEach(([px, py, rr], i) => { tctx.fillStyle = paints[i] ? paints[i].fill : fill; tctx.beginPath(); tctx.arc(px, py, rr, 0, Math.PI * 2); tctx.fill(); });
    crowns.forEach(([px, py, rr, a, d], i) => {
      const body = paints[i] ? paints[i].fill : fill;
      tctx.fillStyle = a < 0.55 ? tint(body, mix ? 1.2 : 1.35) : tint(body, 0.82);
      tctx.beginPath(); tctx.arc(px - rr * 0.25 + (a - 0.5) * rr * 0.6, py - rr * 0.25 + (d - 0.5) * rr * 0.6, rr * (0.3 + d * 0.15), 0, Math.PI * 2); tctx.fill();
    });
  }
  // SHAPE resolution, per section 3: the catalogue's own `shape` field decides the silhouette; a
  // course table written before the catalogue existed (no `shape` at all) falls back to the same
  // rule the renderer always used - a saguaro is a cactus, everything else is a canopy - so no
  // existing course changes by one pixel.
  const stand = nearTrees.map((t) => {
    const type = hole.treeTypes[t.type];
    let shape = type.shape || (type.name === 'saguaro' ? 'cactus' : 'canopy');
    const cactus = shape === 'cactus';
    let [fill, rim, accent] = TREE_FILL[type.name] || [pal.treeCanopy, pal.treeRim];
    let lit = 1.35;   // how much lighter its sunlit clumps are
    if (!cactus) {
      const look = t.look || type.looks || NEW_SPECIES.includes(type.name)
        ? treeLook(type, t, ...(hole.frame ? holeToWorld(hole.frame, t.x, t.y) : [t.x, t.y])) : null;
      if (look) { ({ shape, fill, rim } = lookPaint(look, pal)); accent = undefined; lit = 1.2; }
    }
    const [px, py] = toPx(t.x, t.y);
    // `t.s` is the tree's own size (holes.js's `treeScale`), so a wood is mature specimens with
    // younger trees between them rather than one crown stamped three hundred times. `treeHit` reads
    // the SAME multiple - what is painted is what stops the ball.
    const r = (cactus ? Math.max(type.trunk * 1.5, 1.2) : type.canopy) * (t.s || 1) * MAP_PPY;
    return { t, type, shape, cactus, fill, rim, accent, lit, px, py, r, shapes: treeShapes(px, py, r, shape) };
  });
  // Shapes whose silhouette is already the whole read (a bare trunk, a chain of log circles, a
  // rock baseline `treeAccent` repaints entirely) skip the leafy clump pass - it would sprinkle
  // canopy-coloured spots onto a trunk or a stone, which is not what any of them are.
  const LEAFY = new Set(['canopy', 'fir', 'willow', 'cypress', 'bush', 'blossom', 'acacia', 'windbent', 'mangrove', 'pricklypear',
    'oakcrown', 'maplecrown', 'beechcrown', 'birchcrown', 'startuft', 'ragged', 'tiers', 'spikes', 'spire']);
  {
    const ctx = tctx;   // every tree pass below paints the tree layer, never the ground
    const key = Math.max(1.2, MAP_PPY * 0.75);
    for (const s of stand) {
      ctx.fillStyle = tintOf(s.rim, 0.45);
      for (const [cx, cy, cr] of s.shapes) { ctx.beginPath(); ctx.arc(cx, cy, cr + key, 0, Math.PI * 2); ctx.fill(); }
    }
    for (const s of stand) {
      ctx.fillStyle = s.fill;
      for (const [cx, cy, cr] of s.shapes) { ctx.beginPath(); ctx.arc(cx, cy, cr, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  for (const st of coarse ? [] : stand) {
    const ctx = tctx;
    const t = st.t;
    const shape = st.shape;
    const { fill, rim } = st;
    const px = st.px, py = st.py;
    // A saguaro is drawn at its TRUNK, not its canopy: it is a pillar, and a 1.8 yd disc is what
    // the ball actually has to miss. Everything else is drawn at the canopy it blocks with, so
    // what is painted is what stops the ball.
    const cactus = st.cactus;
    const r = st.r;
    const rnd = mulberry32(Math.round(t.x * 977) ^ Math.round(t.y * 31));

    // THE SILHOUETTE IS A UNION OF CIRCLES, and the black key is drawn UNDER it at a slightly
    // larger radius rather than stroked over it. Stroking a multi-arc path outlines every
    // sub-path, so the first attempt drew a black ring around each bump and the belt came out
    // looking like a row of mushrooms - visible in the very first screenshot of this pass.
    // The bumps stay INSIDE `r`, because what is painted has to be what stops the ball.
    const shapes = st.shapes;
    ctx.save();
    if (LEAFY.has(shape)) {
      // The clumps, clipped to the canopy so nothing spills onto the grass.
      ctx.beginPath();
      for (const [cx, cy, cr] of shapes) { ctx.moveTo(cx + cr, cy); ctx.arc(cx, cy, cr, 0, Math.PI * 2); }
      ctx.clip();
      const hi = tintOf(fill, st.lit);
      const lo = tintOf(fill, 0.82);
      for (let i = 0; i < 8; i++) {
        // Biased upper-left: the light comes from there, so the highlights cluster there.
        const a = rnd() * Math.PI * 2;
        const d = Math.sqrt(rnd()) * r * 0.8;
        const cx = px + Math.cos(a) * d - r * 0.1;
        const cy = py + Math.sin(a) * d - r * 0.1;
        ctx.fillStyle = (cx - px) + (cy - py) < 0 ? hi : lo;
        ctx.beginPath(); ctx.arc(cx, cy, r * (0.2 + rnd() * 0.16), 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();

    if (cactus) {                                        // two arms, so it reads as a cactus
      ctx.fillStyle = fill;
      ctx.fillRect(px - r * 2.1, py - r * 0.4, r * 1.3, r * 0.8);
      ctx.fillRect(px + r * 0.8, py - r * 1.4, r * 0.8, r * 1.3);
    }
    // The linework a circle union cannot carry (willow droop, dead branches, palm fronds, log
    // rings, angular rock facets) - see `treeAccent`'s own header.
    treeAccent(ctx, shape, px, py, r, fill, rim, rnd, st.accent);
  }

  if (!hole.isMap) ctx.drawImage(treesCv, 0, 0, w, h);

  // THE WIRE, after the trees (section 4): the poles themselves are ordinary tree entries and are
  // already part of `treesCv` above; only the cable spanning them is drawn here.
  drawWire(ctx, hole, toPx);
  drawHedges(ctx, hole, toPx);

  return { canvas: hole.isMap ? null : cv, ground: groundCv, trees: treesCv, ppy: MAP_PPY, minX: b.minX, minY: b.minY, maxY: b.maxY, w, h, pal, isMap: !!hole.isMap };
}

/** A WHOLE COURSE'S MAP IN TILES (2026-12-03, Matt: "being split into pieces makes sense. we should
 *  split it even further so the initial load time is faster. it should load the first hole alone,
 *  then it can load the rest in the background").
 *
 *  The map is cut into TILE_YD squares, each painted by `buildMap` on its own (ground + trees). A
 *  tile is painted when first asked for (`ensure`): ui.js asks for the first hole's tiles before it
 *  is shown, then `fillIn` paints the rest one at a time in the background, nearest first. No
 *  canvas is ever bigger than one tile, so no one picture passes the iPhone's size limit. (ALL the
 *  tiles of 18 holes together may still be more than a phone keeps for pictures: then far tiles will
 *  need dropping and repainting when needed. Not measured yet.) Textures are seeded per tile; the seams fall in random scatter and do not show. */
export const TILE_YD = 250;
// AT MOST THIS MANY TILES ARE KEPT PAINTED (2026-12-03, all 18 holes: 70 tiles, ~180 MB of pictures
// if every one were kept - more than an iPhone gives a page). 30 tiles x 600 x 600 px x 2 layers is
// about 86 MB. The tiles used longest ago go first, never one on screen; one scrolled back to is
// painted again (about 30 ms).
export const TILE_KEEP = 30;
// The background fill paints only around the hole being played: tiles within this many yards of it.
export const TILE_FILL_YD = 450;
export function buildTiledMap(map, theme) {
  const b = map.bounds;
  const cols = Math.ceil((b.maxX - b.minX) / TILE_YD);
  const rows = Math.ceil((b.maxY - b.minY) / TILE_YD);
  const tiles = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const win = {
        minX: b.minX + c * TILE_YD, maxX: Math.min(b.maxX, b.minX + (c + 1) * TILE_YD),
        minY: Math.max(b.minY, b.maxY - (r + 1) * TILE_YD), maxY: b.maxY - r * TILE_YD,
      };
      tiles.push({ win, x: Math.round((win.minX - b.minX) * MAP_PPY), y: Math.round((b.maxY - win.maxY) * MAP_PPY), m: null });
    }
  }
  const pal = paletteFor(theme);
  const T = {
    tiled: true, isMap: true, tiles, ppy: MAP_PPY, minX: b.minX, minY: b.minY, maxY: b.maxY,
    w: Math.ceil((b.maxX - b.minX) * MAP_PPY), h: Math.ceil((b.maxY - b.minY) * MAP_PPY), pal,
    canvas: null, ground: null, trees: null,
    frame: 0,
    /** Paint tile `i` now if it is not painted yet. */
    ensure(i) {
      const t = tiles[i];
      t.used = ++T.frame;
      if (!t.m) { t.m = buildMap(map, theme, t.win); T.trim(); }
      return t.m;
    },
    painted() { return tiles.reduce((n, t) => n + (t.m ? 1 : 0), 0); },
    /** Over TILE_KEEP painted: let go of the ones used longest ago (never one drawn this frame). */
    trim() {
      let n = T.painted();
      if (n <= TILE_KEEP) return;
      const old = tiles.filter((t) => t.m && !t.onScreen).sort((a, b) => a.used - b.used);
      for (const t of old) {
        if (n <= TILE_KEEP) break;
        // Shrinking a canvas to nothing hands its memory back at once (an iPhone keeps it otherwise).
        for (const k of ['ground', 'trees']) { try { t.m[k].width = 0; t.m[k].height = 0; } catch { /* gone */ } }
        t.m = null; n--;
      }
    },
    /** Paint every tile touching a box (map yards), now. */
    ensureBox(bx) {
      tiles.forEach((t, i) => {
        if (t.win.maxX > bx.minX && t.win.minX < bx.maxX && t.win.maxY > bx.minY && t.win.minY < bx.maxY) T.ensure(i);
      });
    },
    /** Is every tile within TILE_FILL_YD of `focus` (map yards) painted? */
    ready(focus) { return tiles.every((t) => t.m || (focus && T.dist(t, focus) > TILE_FILL_YD)); },
    dist(t, f) {
      const dx = Math.max(t.win.minX - f[0], 0, f[0] - t.win.maxX); const dy = Math.max(t.win.minY - f[1], 0, f[1] - t.win.maxY);
      return Math.hypot(dx, dy);
    },
    /** Paint the tiles around `focus` (map yards) in the background, one per pause, nearest first,
     *  up to TILE_FILL_YD away and never more than TILE_KEEP in all. A newer call takes over. */
    fillIn(focus) {
      const job = T._job = {};
      const order = tiles.map((t, i) => i).filter((i) => T.dist(tiles[i], focus) <= TILE_FILL_YD)
        .sort((i, j) => T.dist(tiles[i], focus) - T.dist(tiles[j], focus)).slice(0, TILE_KEEP - 4);
      const step = () => {
        if (T._job !== job) return;
        const i = order.find((k) => !tiles[k].m);
        if (i == null) return;
        T.ensure(i);
        setTimeout(step, 40);
      };
      setTimeout(step, 40);
    },
  };
  return T;
}

/** Lay a tiled map's view down: `srcX/srcY/srcW/srcH` in map px, onto the whole view. Each tile's
 *  edge is rounded to a whole screen pixel the SAME way on both sides, so tiles meet with no gap.
 *  A tile not painted yet is painted now (normally the background has done it already). */
export function drawTiles(ctx, map, srcX, srcY, srcW, srcH, viewW, viewH, treeAlpha = 1) {
  const kx = viewW / srcW; const ky = viewH / srcH;
  const hit = [];
  for (const t of map.tiles) t.onScreen = false;
  map.tiles.forEach((t, i) => {
    const tw = (t.win.maxX - t.win.minX) * MAP_PPY; const th = (t.win.maxY - t.win.minY) * MAP_PPY;
    const x0 = Math.max(srcX, t.x); const x1 = Math.min(srcX + srcW, t.x + tw);
    const y0 = Math.max(srcY, t.y); const y1 = Math.min(srcY + srcH, t.y + th);
    if (x1 <= x0 || y1 <= y0) return;
    t.onScreen = true;
    hit.push([i, t, x0, x1, y0, y1]);
  });
  for (const h of hit) h[0] = map.ensure(h[0]);   // every tile on screen marked first, so none is let go
  for (const layer of ['ground', 'trees']) {
    if (layer === 'trees' && treeAlpha < 1) { ctx.save(); ctx.globalAlpha = treeAlpha; }
    for (const [m, t, x0, x1, y0, y1] of hit) drawTilePart(ctx, m[layer], t, x0, x1, y0, y1, srcX, srcY, kx, ky);
    if (layer === 'trees' && treeAlpha < 1) ctx.restore();
  }
}

function drawTilePart(ctx, img, t, x0, x1, y0, y1, srcX, srcY, kx, ky) {
  const dx0 = Math.round((x0 - srcX) * kx); const dx1 = Math.round((x1 - srcX) * kx);
  const dy0 = Math.round((y0 - srcY) * ky); const dy1 = Math.round((y1 - srcY) * ky);
  if (dx1 <= dx0 || dy1 <= dy0) return;
  ctx.drawImage(img, x0 - t.x, y0 - t.y, x1 - x0, y1 - y0, dx0, dy0, dx1 - dx0, dy1 - dy0);
}

/** THE BALL UNDER A TREE (2026-12-23, Matt: "The ball never goes under trees ... if a branch or tree hangs
 *  over the fairway or rough, and the ball rolls to where it should be under the tree, it's still shown above
 *  or on the tree"). The trees are painted before the golfer and the ball, so when either stands under a
 *  crown the TREE LAYER ALONE is laid again at this alpha, CLIPPED TO THEIR OWN PIXELS: clearly under the
 *  leaves and still findable, with no patch and no edge anywhere else, and the aim line, dots, flag, and cup
 *  stay as they were. No extra canvas (a WebKit copy of a tile into one cost 7 ms a frame). */
export const UNDER_TREE_ALPHA = 0.55;
/** A ball higher than this (yards) is over the trees. */
export const UNDER_TREE_MAX_YD = 2;
/** Shapes that are not leaves: a rock, a log, or a pole never hides the ball. */
const NOT_LEAVES = new Set(['rock', 'rocks', 'log', 'pole']);
const CROWN_CELL = 12;
const CROWNS = new WeakMap();   // hole -> { cells: Map, reach }

/** Is the hole point (x, y) under a crown? The trees are bucketed once per hole. */
export function underCrown(hole, x, y) {
  if (hole.deepAt && hole.deepAt(x, y)) return true;   // the deep woods are one solid crown
  let g = CROWNS.get(hole);
  if (!g) {
    g = { cells: new Map(), reach: 0 };
    for (const t of treesOf(hole)) {
      const type = hole.treeTypes[t.type];
      if (NOT_LEAVES.has(type.shape)) continue;
      const r = (type.shape === 'cactus' || type.name === 'saguaro' ? Math.max(type.trunk * 1.5, 1.2) : type.canopy) * (t.s || 1);
      const k = `${Math.floor(t.x / CROWN_CELL)},${Math.floor(t.y / CROWN_CELL)}`;
      let c = g.cells.get(k);
      if (!c) g.cells.set(k, c = []);
      c.push(t.x, t.y, r);
      if (r > g.reach) g.reach = r;
    }
    CROWNS.set(hole, g);
  }
  const n = Math.ceil(g.reach / CROWN_CELL);
  const cx = Math.floor(x / CROWN_CELL); const cy = Math.floor(y / CROWN_CELL);
  for (let i = cx - n; i <= cx + n; i++) {
    for (let j = cy - n; j <= cy + n; j++) {
      const c = g.cells.get(`${i},${j}`);
      if (!c) continue;
      for (let k = 0; k < c.length; k += 3) if ((c[k] - x) ** 2 + (c[k + 1] - y) ** 2 < c[k + 2] ** 2) return true;
    }
  }
  return false;
}

/** Lay the tree layer again over `mask`: polygons in view px, all wound the same way. */
function drawLeavesOver(ctx, map, view, mask, alpha) {
  const { srcX, srcY, srcW, srcH, viewW, viewH } = view;
  ctx.save();
  ctx.beginPath();
  for (const p of mask) { ctx.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]); ctx.closePath(); }
  ctx.clip();
  ctx.globalAlpha = alpha;
  if (map.tiled) {
    const kx = viewW / srcW; const ky = viewH / srcH;
    for (const t of map.tiles) {
      if (!t.onScreen || !t.m) continue;
      const tw = (t.win.maxX - t.win.minX) * MAP_PPY; const th = (t.win.maxY - t.win.minY) * MAP_PPY;
      const x0 = Math.max(srcX, t.x); const x1 = Math.min(srcX + srcW, t.x + tw);
      const y0 = Math.max(srcY, t.y); const y1 = Math.min(srcY + srcH, t.y + th);
      if (x1 > x0 && y1 > y0) drawTilePart(ctx, t.m.trees, t, x0, x1, y0, y1, srcX, srcY, kx, ky);
    }
  } else ctx.drawImage(map.trees, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
  ctx.restore();
}

/** A box as a polygon for `drawLeavesOver`. */
const maskBox = (x, y, w, h) => [x, y, x + w, y, x + w, y + h, x, y + h];
/** The ball's own pixels (the rows `pixelDisc` fills). */
function maskDisc(mask, cx, cy, d) {
  const rows = pixelDiscRows(d); const top = Math.round(cy - rows.length / 2); const x0 = Math.round(cx);
  rows.forEach((w, i) => mask.push(maskBox(x0 - w / 2, top + i, w, 1)));
}

/** The camera: what world point sits at the centre of the view, and how many px a yard is.
 *
 *  It keeps the ELEMENT's pixel size so it can re-derive its own scale: `setWidth(yds)` is how the
 *  view tightens on the green and opens back up for a full shot, without ui.js having to know the
 *  arithmetic or re-measure the canvas. */
export function makeCamera(hole, viewW, viewH, widthYds = VIEW_W_YDS) {
  const b = hole.bounds;
  // A HOLE ON A COURSE MAP (world.js, 2026-12-03) is shown WITH HOLE 1 UP: the screen is the map, turned
  // from the hole's own frame by its bearing `phi`, and the camera keeps to the MAP's edges. Every
  // other hole has phi 0 and its own bounds, exactly as before.
  const phi = hole.frame ? hole.frame.phi : 0;
  const cs = Math.cos(phi); const sn = Math.sin(phi);
  const mapB = hole.frame && hole.map ? hole.map.bounds : null;
  const ppy = viewW / widthYds;
  const halfW = viewW / 2 / ppy;
  const halfH = viewH / 2 / ppy;
  return {
    viewW, viewH, widthYds,
    ppy, halfW, halfH, phi,
    x: hole.tee[0], y: hole.tee[1],
    setWidth(yds) {
      this.widthYds = yds;
      this.ppy = this.viewW / yds;
      this.halfW = this.viewW / 2 / this.ppy;
      this.halfH = this.viewH / 2 / this.ppy;
    },
    /** A hole point on screen (css px). */
    scr(x, y) {
      const dx = x - this.x; const dy = y - this.y;
      return [this.viewW / 2 + (dx * cs + dy * sn) * this.ppy, this.viewH / 2 - (-dx * sn + dy * cs) * this.ppy];
    },
    /** Screen right and screen up, as hole vectors (unit). */
    right() { return [cs, sn]; },
    up() { return [-sn, cs]; },
    /** From the centre to the edge of the view along a hole direction (unit), in yards. */
    reach(ux, uy) {
      const e = Math.abs(ux * cs + uy * sn); const n = Math.abs(-ux * sn + uy * cs);
      return Math.min(e > 1e-6 ? this.halfW / e : Infinity, n > 1e-6 ? this.halfH / n : Infinity);
    },
    // READS `this.halfW` / `this.halfH`, NOT THE CAPTURED LOCALS. It used to close over the
    // constructor's values, which was invisible while the camera's scale could never change -
    // and wrong the instant `setWidth` existed: tightening to 30 yds on the green left the clamp
    // still enforcing a 95-yd frame, so it dragged the view 30 yds off the ball and pinned the
    // pin off the top of the screen. Measured: cam.y clamped to 332 against a ball at 363.5.
    clamp() {
      if (mapB) { const c = clampOnMap(hole.frame, mapB, this.x, this.y, this.halfW, this.halfH); this.x = c[0]; this.y = c[1]; return; }
      const spanX = b.maxX - b.minX;
      this.x = spanX <= this.halfW * 2 ? (b.minX + b.maxX) / 2
        : Math.min(b.maxX - this.halfW, Math.max(b.minX + this.halfW, this.x));
      this.y = Math.min(b.maxY - this.halfH, Math.max(b.minY + this.halfH, this.y));
    },
  };
}

/** Keep a view centred at hole point (x, y), `halfW` x `halfH` yards on screen, inside the course
 *  map's box (the screen's axes ARE the map's). Returns the clamped hole point. */
export function clampOnMap(f, mb, x, y, halfW, halfH) {
  let [e, n] = holeToWorld(f, x, y);
  e = mb.maxX - mb.minX <= halfW * 2 ? (mb.minX + mb.maxX) / 2 : Math.min(mb.maxX - halfW, Math.max(mb.minX + halfW, e));
  n = mb.maxY - mb.minY <= halfH * 2 ? (mb.minY + mb.maxY) / 2 : Math.min(mb.maxY - halfH, Math.max(mb.minY + halfH, n));
  const s = Math.sin(f.phi); const c = Math.cos(f.phi); const de = e - f.e0; const dn = n - f.n0;
  return [de * c - dn * s, de * s + dn * c + 5];
}

/** Draw one frame. `st` is the whole view state; this function reads it and never writes it. */
export function drawFrame(ctx, map, hole, cam, st) {
  const pal = map.pal || PALETTE;
  const { width: W, height: H } = ctx.canvas;
  const dpr = st.dpr || 1;
  const viewW = W / dpr;
  const viewH = H / dpr;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.imageSmoothingEnabled = false;

  // World -> screen. One place, used by everything below. On a course map (world.js) the screen
  // is the map, so a hole point turns by the hole's bearing `phi` (0 everywhere else).
  const phi = cam.phi || 0;
  const cs = Math.cos(phi); const sn = Math.sin(phi);
  const P = (x, y) => {
    const dx = x - cam.x; const dy = y - cam.y;
    return [(dx * cs + dy * sn) * cam.ppy + viewW / 2, viewH / 2 - (-dx * sn + dy * cs) * cam.ppy];
  };
  const sx = (x) => (x - cam.x) * cam.ppy + viewW / 2;
  const sy = (y) => (cam.y - y) * cam.ppy + viewH / 2;

  // The map's own point under the centre of the view: the hole's, or the course map's.
  const [mcx, mcy] = map.isMap && hole.frame ? holeToWorld(hole.frame, cam.x, cam.y) : [cam.x, cam.y];
  const srcX = (mcx - cam.halfW - map.minX) * map.ppy;
  const srcY = (map.maxY - (mcy + cam.halfH)) * map.ppy;
  const srcW = cam.halfW * 2 * map.ppy;
  const srcH = cam.halfH * 2 * map.ppy;
  ctx.fillStyle = pal.heavyRough;
  ctx.fillRect(0, 0, viewW, viewH);
  if (map.tiled) {
    drawTiles(ctx, map, srcX, srcY, srcW, srcH, viewW, viewH, st.seeThroughTrees ? TREE_SEE_THROUGH_ALPHA : 1);
  } else if (st.seeThroughTrees && map.ground && map.trees) {
    // On the green the wood goes translucent: the ball, the cup and the break stay readable under
    // a crown that would otherwise hide all three. The crowns are still there, still where they
    // are - a putt is never blocked by one, so nothing about play is hidden by showing through.
    ctx.drawImage(map.ground, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
    ctx.save(); ctx.globalAlpha = TREE_SEE_THROUGH_ALPHA;
    ctx.drawImage(map.trees, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
    ctx.restore();
  } else if (map.canvas) {
    ctx.drawImage(map.canvas, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
  } else {
    ctx.drawImage(map.ground, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
    ctx.drawImage(map.trees, srcX, srcY, srcW, srcH, 0, 0, viewW, viewH);
  }


  // --- the aim ladder (§21.1) ------------------------------------------------
  // Dot N is where the ball LANDS at 25/50/75/100 % of the club's distance from this lie; dot 5
  // marks the over-swing risk band, and the line turns red past dot 4. Their spacing is the
  // label - nothing on screen names them.
  let ladderDots = null;
  if (!st.hideAim && ((st.aimDots && st.aimDots.length) || st.puttLine)) {
    const cos = Math.cos(st.aimRad);
    const sin = Math.sin(st.aimRad);
    const at = (d) => P(st.ball[0] + sin * d, st.ball[1] + cos * d);
    // On the green the ladder is the PUTTER's range, and like the reference's it runs straight
    // past the cup - the dots are what you gauge power against, so stopping them at the hole left
    // nothing to read.
    const dots = (st.aimDots && st.aimDots.length)
      ? st.aimDots
      // EVENLY SPACED ON THE GROUND: 15 / 30 / 45 / 60 ft, and the ARC'S TICKS move to the powers
      // that produce them (ui.js's `tickPow`). They used to sit at `f ** PUTT_GAMMA` - even POWER -
      // which put them at 11 / 33 / 63 / 100 % of the range, so the tick reading "50" pointed at a
      // third of the way to the hole and the putter was the one club whose ladder did not match its
      // own labels. Matt, 2026-09-06: *"the 25%, 50%, 75%, and 100% red dots and power in general on
      // the putter are all broken. none are correct."*
      //
      // The two have to move TOGETHER. Spacing the dots evenly while leaving the ticks on even power
      // would just move the same disagreement onto the arc.
      //
      // IT IS NOT CUT SHORT FOR A SHORT PUTT, and that was tried and REVERTED on 2026-09-06. The
      // ladder was clipped to twice the distance to the hole, which on a tap-in left a stub with no
      // dots on it at all. Matt: *"Change d. Back. We talked about [this] before."* The full ladder
      // running past the cup is the decision above, made deliberately, and a shorter one takes away
      // the only thing there is to gauge pace against on exactly the putt that needs it.
      : [0.25, 0.5, 0.75, 1.0].map((f) => ({ at: st.puttLine * f, risk: false }));
    const full = dots.find((d) => !d.risk && d.at === Math.max(...dots.filter((x) => !x.risk).map((x) => x.at)));
    const fullAt = full ? full.at : dots[dots.length - 1].at;
    const endAt = dots[dots.length - 1].at;

    // THE LINE IS BLUE UP TO THE 100 % DOT AND RED PAST IT. Matt's call, 2026-09-04.
    ctx.lineWidth = 2;
    ctx.strokeStyle = pal.aimLine;
    let [lx, ly] = at(0); ctx.beginPath(); ctx.moveTo(lx, ly);
    [lx, ly] = at(fullAt); ctx.lineTo(lx, ly); ctx.stroke();
    if (endAt > fullAt) {
      ctx.strokeStyle = pal.aimRisk;
      ctx.beginPath();
      [lx, ly] = at(fullAt); ctx.moveTo(lx, ly);
      [lx, ly] = at(endAt); ctx.lineTo(lx, ly); ctx.stroke();
    }
    // EVERY dot is white, on either side of 100 %. They are painted AFTER the cup (below), so a dot
    // that falls on the hole (a 15 ft putt's first dot) is seen on top of it, not hidden under it.
    ladderDots = () => {
      for (const d of dots) {
        const [dx, dy] = at(d.at);
        const sz = d.risk ? 5 : 7;
        ctx.fillStyle = pal.aimEdge || '#111111';
        ctx.fillRect(Math.round(dx) - sz / 2 - 1, Math.round(dy) - sz / 2 - 1, sz + 2, sz + 2);
        ctx.fillStyle = pal.aim;
        ctx.fillRect(Math.round(dx) - sz / 2, Math.round(dy) - sz / 2, sz, sz);
      }
    };
  }

  // --- the green's slope read -----------------------------------------------
  // THE LAST SHOT'S LINE (2026-12-03; ui.js `_traceOf`): faint, dashed, under the aim line's dots.
  if (st.trace && st.trace.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]); ctx.lineCap = 'round';
    ctx.beginPath();
    st.trace.forEach((q, i) => { const [x, y] = P(q[0], q[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke();
    ctx.restore();
  }
  drawSlope(ctx, hole, cam, sx, sy, pal, P, phi);

  // --- the pin ---------------------------------------------------------------
  const [px, py] = P(hole.pin[0], hole.pin[1]);
  if (!st.holed) drawFlagstick(ctx, px, py, 24, null, { cloth: pal.pin, pole: pal.pinPole });
  // THE CUP IS DRAWN AT THE RADIUS THAT ACTUALLY CAPTURES, so what you see is what goes in.
  //
  // Matt: "the ball rolls over the hole without going in - and leaves a 1-3 ft putt after", and
  // separately "the hole needs to be a little larger. it's a tiny tiny dot right now that does not
  // get bigger when you zoom into the green". Those are one bug. Measured at the green view
  // (34 yds across a 393 px screen, 11.6 px/yd):
  //
  //     cup drawn      radius 2.8 px   (0.24 yd, and floored at 2.5 px so it did not scale)
  //     ball sprite    radius 3.0 px
  //     capture        radius 3.5 px   (CUP_CAPTURE_YD = 0.30 yd)
  //
  // The ball was BIGGER THAN THE HOLE. Two sprites that size visibly overlap out to about 0.52 yd
  // of centre separation, but capture needs 0.30 - so between those two numbers the ball plainly
  // covers the hole on screen, does not drop, and finishes one to three feet away. Exactly the
  // report. Drawing the cup at CUP_CAPTURE_YD closes the gap from the honest side: the hole is
  // bigger, it scales with the zoom, and a ball that looks like it went in did.
  //
  // A rim, because a flat disc at this size reads as a dot rather than a hole.
  //
  // AND IT GROWS WITH THE ZOOM (2026-12-03, Matt: "the hole doesn't seem to resize when you zoom. it
  // stays a tiny dot. like it takes up the same number of pixels"). He was right: the 2.5 px floor
  // made the far view's cup TWICE its true size, so the camera's 2.8x zoom onto the green grew it
  // only 1.4x (2.5 -> 3.5 px), and it was drawn UNDER the aim line, the ladder squares and the
  // slope chevrons, whose sizes never change. Now: true size at every zoom (floor 1.2 px, only so a
  // far cup is not lost), one solid dark hole with a light lip, drawn on TOP of the aim line and the
  // chevrons (the pin and the cup are painted after them below), so it reads as a hole, not a dot
  // on a line.
  //
  // AND BIGGER THAN IT CATCHES (2026-12-03, Matt: "the hole still looks small. when zoomed out too";
  // asked to choose, "draw it bigger so it's easy to see at any zoom"): CUP_DRAW_YD across the radius (0.6 then, 0.36 since 2026-12-03),
  // never under 4 px. At the green view (11.8 px a yard) that is 7 px against the ball's 3, so a
  // ball sitting wholly inside the drawn hole is within ~4 px of its centre - about where it drops
  // (3.5 px). From the fairway it is a hole you can see; the catch is unchanged everywhere.
  const cupR = Math.max(4, CUP_DRAW_YD * cam.ppy);
  ctx.fillStyle = '#0b1006';
  ctx.beginPath(); ctx.arc(px, py, cupR, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = Math.max(0.75, Math.min(1.5, cupR * 0.25));
  ctx.beginPath(); ctx.arc(px, py, cupR, 0, Math.PI * 2); ctx.stroke();
  if (ladderDots) ladderDots();

  // What stands under a crown: the leaves are laid over these pixels after the ball, at the end.
  const leaves = [];
  const canCover = !!(map.tiled || map.trees) && !!hole.treeTypes;

  // --- the golfer -----------------------------------------------------------
  // A small pixel figure stands at the ball: white cap with a black outline, skin-tone face, grey
  // polo and trousers, a dark club down to its head. Measured off the reference at ~75x100 of a
  // 1206-wide frame, so about 6 % of the screen's width. It is hidden while the ball is away.
  if (st.golfer && !st.holed) {
    // `golferAt` is where the ball was AT ADDRESS, not where it is now. Drawing him at `st.ball`
    // made him slide down the fairway behind his own shot - see ui.js's _frame for the report.
    const anchor = st.golferAt || st.ball;
    const [ax, ay] = P(anchor[0], anchor[1]);
    const gx = Math.round(ax);
    const gy = Math.round(ay);
    // He stands UPRIGHT on a course map too: turned with the hole he read as lying on the ground.
    // REAL SIZE (2026-12-03, Matt: "look how massive my guy is when chipping near the green ... Make
    // him a realistic size on the hole"): a fixed 18-34 px on screen was 11 yd tall in the fairway
    // view and 4 yd by the green. Now GOLFER_YD tall at the camera's own scale (about 8 px from the
    // fairway, 22 px on the green), never under GOLFER_MIN_PX so he can still be found.
    // A RIGHT-HANDER, whichever way the shot goes (2026-12-03, Matt: "make sure the character is a righty.
    // he just putted a ball lefty for me on fresh pond"): he was always drawn LEFT of the ball facing
    // right, which is a right-hander only when the shot goes UP the screen; a north-up course map sends
    // shots every way. The aim's direction ON SCREEN goes in, and he stands where a right-hander stands.
    const aimA = st.aimRad || 0;
    const [tx, ty] = P(anchor[0] + Math.sin(aimA) * 10, anchor[1] + Math.cos(aimA) * 10);
    const fig = drawGolfer(ctx, gx, gy, Math.max(GOLFER_MIN_PX, GOLFER_YD * cam.ppy), st.swingPose || 0, [tx - ax, ty - ay], !!st.golferPutt);
    if (canCover && fig) {
      // His own feet's place on the hole (he stands beside the ball, not on it).
      const sxr = (fig.x - viewW / 2) / cam.ppy; const syu = (viewH / 2 - fig.y) / cam.ppy;
      if (underCrown(hole, cam.x + sxr * cs - syu * sn, cam.y + sxr * sn + syu * cs)) leaves.push(...fig.mask);
    }
  }

  // --- the ball, and its shadow ---------------------------------------------
  // ONE white pixel, with a separate dark pixel for its shadow offset below it. The GAP BETWEEN
  // THEM IS THE ENTIRE HEIGHT MODEL - there is no arc line, no trail, no dotted trajectory and no
  // height bar (§9.1). It is cheap, it reads perfectly, and it is the single most transferable
  // trick in the reference.
  // --- the splash ------------------------------------------------------------
  // THE BALL GOES IN. `st.splash` is `{ at: [x,y], p }` with `p` running 0..1 through the ripple,
  // and it is drawn where the ball ACTUALLY finished - which until 2026-09-12 was a point the
  // renderer was never told about, because `resolveShot` overwrote it with the drop spot.
  //
  // Three rings, staggered, each expanding and fading. Rings and not a particle burst: the whole
  // view is top-down and the water is already drawn as flat horizontal ripple bands (see the water
  // pass in `buildMap`), so concentric rings are the one shape that reads as "something went in
  // there" without inventing a third visual language for this one event.
  if (st.splash) {
    const [px, py] = P(st.splash.at[0], st.splash.at[1]);
    const sp = Math.max(0, Math.min(1, st.splash.p));
    ctx.save();
    // THE RINGS ARE SIZED IN YARDS, NOT PIXELS, so they are the same splash at every zoom - and
    // they are far bigger than the first draft's. That version topped out at a 4 yd radius, which
    // on a 95 yd frame is about 16 CSS px: it read as a target reticle sitting on the water rather
    // than as something going into it. A 10 yd ring is a splash you cannot miss from overhead,
    // which is the only view this game has.
    ctx.lineWidth = Math.max(2, cam.ppy * 0.5);
    for (let i = 0; i < 3; i++) {
      const q = sp * 1.6 - i * 0.3;             // staggered: ring 2 starts as ring 1 is widening
      if (q <= 0 || q >= 1) continue;
      ctx.globalAlpha = (1 - q) * 0.9;
      ctx.strokeStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px, py, cam.ppy * (1 + q * 9), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // `hideBall` is the water beat: the ball is gone from the moment it goes under until the camera
  // has reached the drop and put it back. Matt: *"It should not be visible until after the camera
  // moves to the drop zone."* It is a separate flag from `holed` because the two mean different
  // things to everything else that reads `holed` (the golfer, the aim line, the result card).
  if (!st.holed && !st.hideBall) {
    let [bx0, by0] = P(st.ball[0], st.ball[1]);
    // A BALL AT REST THAT DID NOT DROP IS NEVER DRAWN IN THE HOLE (2026-12-04, Matt: "wow, MUST fix").
    // Zoomed out the cup is floored at 4 px and the ball is 6 px, so a ball 2 ft away covered the
    // drawn hole. At rest it is drawn just clear of the cup's edge, on its own side; the camera then
    // comes down to the green's zoom, where it sits where it really is.
    if (st.ballRest) {
      const ox = bx0 - px; const oy = by0 - py; const od = Math.hypot(ox, oy);
      const clear = cupR + 3 + 1;
      if (od < clear) {
        const ux = od > 0.01 ? ox / od : 0; const uy = od > 0.01 ? oy / od : 1;
        bx0 = px + ux * clear; by0 = py + uy * clear;
      }
    }
    const bx = Math.round(bx0);
    const by = Math.round(by0);
    const lift = Math.round((st.height || 0) * cam.ppy * 0.55);
    if (lift > 1) {
      ctx.fillStyle = pal.shadow;
      pixelDisc(ctx, bx, by, 4);
    }
    // SINKING (2026-12-05, Matt: "It should sink in the water. But it's gotta show me that it actually went
    // in"): through `st.splash.sink` 0..1 the ball gets smaller and fades into the water, a dark ring at its rim.
    const sink = st.splash ? Math.max(0, Math.min(1, st.splash.sink || 0)) : 0;
    if (sink > 0) {
      const sz = Math.max(1, 6 * (1 - sink * 0.85));
      ctx.save();
      ctx.globalAlpha = 1 - sink;
      ctx.fillStyle = pal.ball;
      pixelDisc(ctx, bx, by, sz);
      ctx.restore();
    } else {
      // A DARK RIM IN FLIGHT (admin devices only, `st.ballRim`, 2026-12-15 test-play: the 6 px white ball was hard
      // to follow over light fairway and wind streaks). The same 6 px white ball, one dark pixel round it; no trail.
      if (st.ballRim && lift > 1) { ctx.fillStyle = 'rgba(11, 16, 6, 0.85)'; pixelDisc(ctx, bx, by - lift, BALL_PX + 2); }
      ctx.fillStyle = pal.ball;
      pixelDisc(ctx, bx, by - lift, BALL_PX);
    }
    // Low (rolling or at rest) and under a crown: the leaves go over the ball and its shadow.
    if (canCover && sink === 0 && (st.height || 0) < UNDER_TREE_MAX_YD && underCrown(hole, st.ball[0], st.ball[1])) {
      if (lift > 1) maskDisc(leaves, bx, by, 4);
      maskDisc(leaves, bx, by - lift, st.ballRim && lift > 1 ? BALL_PX + 2 : BALL_PX);
    }
  }

  if (leaves.length) {
    drawLeavesOver(ctx, map, { srcX, srcY, srcW, srcH, viewW, viewH }, leaves,
      UNDER_TREE_ALPHA * (st.seeThroughTrees ? TREE_SEE_THROUGH_ALPHA : 1));
  }

  ctx.restore();
}

/** THE BALL IS A PIXEL CIRCLE (2026-12-10, Matt: "make the ball a little circular. It's a perfect square right now. I
 *  want it to look pixelated to match the theme of the game, but I don't want it to be a perfect square"): `d` rows
 *  of whole pixels, each as wide as the circle at its middle (half-width floored after +0.25), so 6 px is rows
 *  2 / 4 / 6 / 6 / 4 / 2 and 4 px is 2 / 4 / 4 / 2: stepped corners, no square, no smooth arc. Same 6 px as before. */
export const BALL_PX = 6;
export function pixelDiscRows(d) {
  const n = Math.max(1, Math.round(d)); const r = n / 2; const rows = [];
  for (let i = 0; i < n; i++) {
    const y = i + 0.5 - r;
    rows.push(n <= 2 ? n : 2 * Math.max(1, Math.floor(Math.sqrt(Math.max(0, r * r - y * y)) + 0.25)));
  }
  return rows;
}
function pixelDisc(ctx, cx, cy, d) {
  const rows = pixelDiscRows(d); const top = Math.round(cy - rows.length / 2); const x0 = Math.round(cx);
  rows.forEach((w, i) => ctx.fillRect(x0 - w / 2, top + i, w, 1));
}

/** A darker shade of a colour, as a fraction of its own brightness. */
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

/** THE GREEN'S SLOPE READ: one fixed-size CHEVRON per slope cell, pointing DOWNHILL, in a darker
 *  tint of the putting surface.
 *
 *  Matt: "all of the greens you've created have dots all over them. I think you mistook the arrows
 *  indicating slope from the example game for decoration."
 *
 *  He was right, and it was two separate mistakes:
 *
 *  1. OURS DREW A LINE SEGMENT WHOSE LENGTH WAS THE SLOPE MAGNITUDE. On real hole data that is 1 to
 *     4 px, so it rendered as a field of dots with no readable direction. MEASURED off the
 *     reference's putt frame at 1:1: the glyph is a FIXED 18 x 18 device px on a 96 x 96 px grid -
 *     0.19 of the spacing - and the direction is the whole of what it encodes.
 *  2. IT WAS RASTERISED INTO THE MAP at MAP_PPY (2.4 px/yd), where a 3.5 yd slope cell is 8.4 px and
 *     a faithful 0.19 glyph would be 1.6 px. There is no drawing that survives that. It is a screen
 *     -space overlay now, so it grows with the zoom - which is also when it is USED, since the
 *     camera tightens to 34 yds for a putt.
 *
 *  MEASURED COLOUR: the chevron is (94,114,48) against a green of (174,199,82) - about 57 % of the
 *  surface's own brightness in every channel. So it is derived from the palette rather than being a
 *  fourth green somebody has to keep in step.
 *
 *  A cell with no meaningful gradient gets NO glyph. An arrow has to point somewhere, and "flat" is
 *  a real thing for the read to say. */
export const SLOPE_TINT = 0.57;
/** The glyph's full width as a fraction of the grid spacing. MEASURED at 18-30 device px on a
 *  96 px grid - 0.19 to 0.31 depending on which way the chevron is turned, since a V spans wider
 *  than an L. Ours is one size, at the top of that range. */
export const SLOPE_GLYPH_FRAC = 0.30;
const SLOPE_MIN_PX = 3.5;                 // below this a chevron is a smudge; draw nothing
const SLOPE_FLAT = 0.06;                  // gradients under this have no direction worth drawing

/** The screen angle a cell's chevron points, from its world gradient.
 *
 *  THE SCREEN Y AXIS IS FLIPPED (`sy` is `cam.y - y`), so the world gradient has to be flipped with
 *  it. Getting this wrong points every arrow UPHILL while looking entirely plausible, which is the
 *  exact failure `holes.js` warns about for the grid itself - and it is why this is a named pure
 *  function with a test rather than an expression inside a draw loop. */
export function slopeGlyphAngle(g) { return Math.atan2(-g[1], g[0]); }

export function drawSlope(ctx, hole, cam, sx, sy, pal, P = null, phi = 0) {
  // `P` (a hole point to screen) and `phi` are a course map's (world.js): the green is turned with it.
  const pt = P || ((x, y) => [sx(x), sy(y)]);
  const cs = Math.cos(phi); const sn = Math.sin(phi);
  const sl = hole.green && hole.green.slope;
  if (!sl || !sl.cells) return;
  const gb = greenBox(hole);
  const cellYd = Math.min((gb.maxX - gb.minX) / sl.cols, (gb.maxY - gb.minY) / sl.rows);
  const cellPx = cellYd * cam.ppy;
  const size = cellPx * SLOPE_GLYPH_FRAC;         // the glyph's full width, in screen px
  if (size < SLOPE_MIN_PX) return;

  ctx.save();
  ctx.beginPath();
  const poly = hole.green.poly;
  ctx.moveTo(...pt(poly[0][0], poly[0][1]));
  for (let i = 1; i < poly.length; i++) ctx.lineTo(...pt(poly[i][0], poly[i][1]));
  ctx.closePath();
  ctx.clip();

  ctx.strokeStyle = shade(pal.green, SLOPE_TINT);
  ctx.lineWidth = Math.max(1.5, size * 0.28);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  const cw = (gb.maxX - gb.minX) / sl.cols;
  const ch = (gb.maxY - gb.minY) / sl.rows;
  for (let r = 0; r < sl.rows; r++) {
    for (let c = 0; c < sl.cols; c++) {
      const g = sl.cells[r * sl.cols + c] || [0, 0];
      const mag = Math.hypot(g[0], g[1]);
      if (mag < SLOPE_FLAT) continue;
      // The chevron points DOWNHILL. `a` is the screen angle of the gradient; the two arms come
      // back from the point at +/- 135 deg, which is the V in the reference.
      const a = phi ? slopeGlyphAngle([g[0] * cs + g[1] * sn, -g[0] * sn + g[1] * cs]) : slopeGlyphAngle(g);
      // STEEPER IS DENSER (Matt, 2026-09-16: "the arrows should be more densely drawn the steeper
      // the hill"). A cell draws a 1x1, 2x2 or 3x3 grid of chevrons by its gradient's magnitude,
      // so the read is the same everywhere: more arrows, more break. `slopeChevronGrid` is the
      // one rule; the hole editor draws its own chevrons from the same function.
      const n = slopeChevronGrid(mag);
      const arm = (size * (n === 1 ? 1 : 0.8)) / 2;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const cxw = gb.minX + (c + (i + 0.5) / n) * cw;
          const cyw = gb.minY + (r + (j + 0.5) / n) * ch;
          const [px, py] = pt(cxw, cyw);
          const tipX = px + Math.cos(a) * arm * 0.55;
          const tipY = py + Math.sin(a) * arm * 0.55;
          ctx.beginPath();
          for (const d of [2.356, -2.356]) {
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(tipX + Math.cos(a + d) * arm, tipY + Math.sin(a + d) * arm);
          }
          ctx.stroke();
        }
      }
    }
  }
  ctx.restore();
}

/** How many chevrons ACROSS a slope cell draws (n x n in the cell) for a gradient magnitude:
 *  1 up to a third, 2 up to two thirds, 3 beyond. Exported so the hole editor reads the same
 *  rule and never draws a different green from the one the player gets. */
export function slopeChevronGrid(mag) { return mag < 0.34 ? 1 : mag < 0.67 ? 2 : 3; }

/** The golfer: how tall he stands, in yards (about 5 ft 9 in), and the least he is drawn, in px. */
export const GOLFER_YD = 2.2;   // 1.9 until v1714 (Matt: "a bit bigger ... just a tiny bit")
export const GOLFER_MIN_PX = 18;

/** The golfer (REDRAWN twice 2026-12-03; the second time Matt, with two pictures of the reference game:
 *  "make our guy look more like this guy. and make sure the character is a righty"). A chunky pixel
 *  figure seen from above and in front, like the reference's: a big white cap with its brim toward the
 *  ball, a strip of face and hair, a white polo, grey trousers, dark shoes, every block outlined in
 *  black, a silver club. `h` is his height in px (drawn on a 16-block grid), `(bx, by)` is the BALL.
 *
 *  A RIGHT-HANDER: `aim` is the shot's direction on screen. He faces the ball with the target on his
 *  LEFT, so he stands on the right of the aim line (looking down it), half his height from the ball,
 *  and the brim, hands and club are on the ball's side. The club runs from his hands to the ball at
 *  address and impact, away from the target at the top of the backswing, toward it at the finish.
 *  `pose` 0 address, 1 top of the backswing, 2 impact, 3 finish (ui.js's _frame drives it). */
export function drawGolfer(ctx, bx, by, h, pose, aim = [0, -1], putt = false) {
  const al = Math.hypot(aim[0], aim[1]) || 1;
  const dx = aim[0] / al; const dy = aim[1] / al;             // the target, on screen (y down)
  // Golfer -> ball, on screen: the aim turned a quarter clockwise on the ground. In screen pixels
  // (y down) that is (-dy, dx): target up (0,-1) puts the ball to his right, him left of it.
  const fx = -dy; const fy = dx;
  const u = h / 16;                                           // one block
  // His feet, half his height from the ball; further when the ball is UP the screen from him (it would
  // sit behind his body), so the ball is never hidden. 0.55 left his cap on the ball on a putt going
  // LEFT on screen (2026-12-04, the screen test-play agent, Bay Club 4): 0.8 clears it by a ball.
  const dist = h * (0.5 + Math.max(0, -fy) * 0.8);
  const gx = bx - fx * dist; const gy = by - fy * dist;
  const sx = fx >= 0 ? 1 : -1;                                // which way he faces: toward the ball
  const R = (x0, y0, w, hh) => [gx + (sx > 0 ? x0 : -x0 - w) * u, gy + y0 * u, w * u, hh * u];
  const px = (v) => Math.round(v);
  const mask = [];                                            // every pixel he covers, for the leaves over him
  const box = ([x, y, w, hh], fill) => {
    const r = [px(x), px(y), Math.max(1, px(x + w) - px(x)), Math.max(1, px(y + hh) - px(y))];
    ctx.fillStyle = fill; ctx.fillRect(...r); mask.push(maskBox(...r));
  };
  const o = Math.max(1, u * 0.9);                             // the black outline
  const ink = '#101410';
  // The blocks, in his own frame (facing right: +x toward the ball; y up from his feet, negative).
  const PARTS = [
    [[-3, -5, 2.5, 5], '#8e959c'], [[0.5, -5, 2.5, 5], '#9aa1a8'],        // trousers, two legs
    [[-3.4, -1.2, 3, 1.2], '#22262a'], [[0.2, -1.2, 3.2, 1.2], '#22262a'], // shoes
    [[-4, -9.6, 7.5, 4.8], '#e8eaed'],                                     // polo
    [[-4, -6.6, 7.5, 1.6], '#c6cacf'],                                     // its shaded lower half
    [[-3.6, -11.4, 7.2, 2], '#e2b56a'],                                    // face
    [[-3.6, -11.4, 2.6, 2], '#7b5636'],                                    // hair at the back
    [[-4.6, -16, 8.6, 4.8], '#f6f7f8'],                                    // cap
    [[-4.6, -16, 8.6, 1.3], '#ffffff'],                                    // its lit top
    [[-4.6, -12.4, 8.6, 1.2], '#c9cdd2'],                                  // its shadowed band
    [[3.4, -13.2, 3.4, 1.6], '#f6f7f8'],                                   // the brim, toward the ball
  ];
  ctx.save();
  // His shadow on the grass (the trees' sun, upper left: thrown right and down a little).
  ctx.fillStyle = 'rgba(0,0,0,0.24)';
  ctx.beginPath(); ctx.ellipse(gx + 1.2 * u, gy - 0.2 * u, 5 * u, 1.6 * u, 0, 0, Math.PI * 2); ctx.fill();
  // A CLUB IN HIS HANDS (2026-12-04, Matt: "it doesn't look like he's holding a golf club at all"):
  // until v1720 the club was a hairline silver line from a white square floating on his white polo,
  // with no arms, and a white head that looked like a second ball. Now an ARM from his shoulder (bare,
  // skin against the white polo) to skin-coloured HANDS, a black GRIP, a steel shaft with a black edge
  // thick enough to see at the green's 22 px, and a dark iron HEAD set just behind the ball (heel to
  // toe across the line, the face looking at the target), so the ball stays in view.
  // THE CLUB POINTS AWAY FROM THE TARGET AT THE TOP AND TOWARD IT AT THE FINISH, UP OR DOWN THE SCREEN
  // TOO (2026-12-04, the screen test-play agent): the head was always drawn ABOVE the hands in both,
  // so a shot straight up or down the screen showed the same picture twice. A PUTT is a short stroke
  // along the line at the ball (it finished in a full overhead swing).
  const hw = Math.max(5, 3 * u); const hh = Math.max(2.5, 1.4 * u);       // the head, its long side
  const address = [bx - dx * (4 + hh / 2), by - dy * (4 + hh / 2)];
  const sway = putt ? (pose === 1 ? -1 : pose === 3 ? 1 : 0) * Math.max(4, 3 * u) : 0;
  const hands = putt ? [gx + sx * 4.4 * u + dx * sway * 0.3, gy - 6 * u + dy * sway * 0.3]
    : pose === 1 ? [gx + (-dx * 2 - sx * 0.5) * u, gy - 12 * u - dy * 1.5 * u]
    : pose === 3 ? [gx + (dx * 2 + sx * 0.5) * u, gy - 12.5 * u + dy * 1.5 * u]
    : [gx + sx * 4.4 * u, gy - 6 * u];
  const head = putt ? [address[0] + dx * sway, address[1] + dy * sway]
    : pose === 1 ? [hands[0] - (dx * 7 + sx * 5 * Math.abs(dy)) * u, hands[1] - dy * 6 * u - 4 * u]   // out behind his back
    : pose === 3 ? [hands[0] + (dx * 6 + sx * 5 * Math.abs(dy)) * u, hands[1] + dy * 6 * u - 4 * u]   // out in front
    : address;
  const shoulder = [gx + sx * 0.6 * u, gy - 9.2 * u];
  const line = (a, b, w, col) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ox = (-(b[1] - a[1]) / len) * (w / 2); const oy = ((b[0] - a[0]) / len) * (w / 2);
    mask.push([a[0] - ox, a[1] - oy, b[0] - ox, b[1] - oy, b[0] + ox, b[1] + oy, a[0] + ox, a[1] + oy]);   // wound as maskBox
    ctx.strokeStyle = col; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const club = () => {
    ctx.lineCap = 'round';
    line(hands, head, Math.max(2.6, u * 1.5), ink);
    line(hands, head, Math.max(1.2, u * 0.75), '#c9ced4');
    line(hands, lerp(hands, head, 0.22), Math.max(1.4, u * 0.9), '#1d2126');   // the grip
    // The head: its long side across the line (along golfer -> ball) at address; flat when swung.
    const along = swung || Math.abs(fx) >= Math.abs(fy);
    const w = along ? hw : hh; const h2 = along ? hh : hw;
    box([head[0] - w / 2 - o, head[1] - h2 / 2 - o, w + 2 * o, h2 + 2 * o], ink);
    box([head[0] - w / 2, head[1] - h2 / 2, w, h2], '#4a5058');
    box([head[0] - w / 2, head[1] - h2 / 2, w, Math.max(1, h2 * 0.35)], '#aeb5bd');      // its lit top edge
  };
  const arm = () => {
    ctx.lineCap = 'round';
    const aw = Math.max(1.6, u * 1.8);
    line(shoulder, hands, aw + 2 * o, ink);
    line(shoulder, hands, aw, '#e2b56a');                     // a bare arm
  };
  const swung = !putt && (pose === 1 || pose === 3);
  if (swung) club();                                          // behind him at the top and the finish
  // The outline first (every block grown by `o`), then the colours.
  for (const [r] of PARTS) { const [x, y, w, hh2] = R(...r); box([x - o, y - o, w + 2 * o, hh2 + 2 * o], ink); }
  for (const [r, fill] of PARTS) box(R(...r), fill);
  arm();
  if (!swung) club();
  // Hands, gripping, last: skin, so they show against the white polo.
  const g = Math.max(2, 1.9 * u);
  box([hands[0] - g / 2 - o, hands[1] - g / 2 - o, g + 2 * o, g + 2 * o], ink);
  box([hands[0] - g / 2, hands[1] - g / 2, g, g], '#e2b56a');
  ctx.restore();
  return { x: gx, y: gy, mask };   // his feet on screen and his pixels, for the leaves over him
}

/** THE WHOLE COURSE, SEEN FROM ABOVE (2026-12-03, Matt: "we should add an option to just view the full
 *  course. not play, just move around the map ... you can't zoom in any farther than the normal game
 *  play view, but you can zoom out to see multiple holes at once"). A course map painted ONCE at
 *  OVERVIEW_K of the play detail (Bay Club: about 980 x 1430 px), for views wider than the tiles can
 *  cover within TILE_KEEP; closer in, the play tiles themselves. */
export const OVERVIEW_K = 0.25;
export function buildOverview(map, theme) {
  return buildMap({ ...map, isMap: false, lite: true, picScale: OVERVIEW_K, trees: treesOf(map), treeBelts: [] }, theme);
}

/** A FLAGSTICK THAT BELONGS ON THE GRASS (2026-12-03, Matt: "Make the flagstick fit into the
 *  scenery/aesthetic of the hole more ... you could put the hole number on the flag"): the cup, a
 *  white pole with a dark edge, its shadow on the ground (the trees' sun, upper left), and a cloth
 *  flag with a gentle wave. `label`, when given, is printed on the cloth (no screen passes one now: hole
 *  numbers are on the tees). `left` flies it the
 *  other way. Returns the cloth's box `[x, y, w, h]` (for taps and overlap). */
export function drawFlagstick(ctx, x, y, poleH, label = null, opts = {}) {
  x = Math.round(x); y = Math.round(y);
  const cloth = opts.cloth || '#e01b1b';
  const pole = opts.pole || '#f4f4f4';
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.30)'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + poleH * 0.5, y + poleH * 0.2); ctx.stroke();
  ctx.fillStyle = '#14160f';
  ctx.beginPath(); ctx.ellipse(x, y, 3, 1.8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'; ctx.fillRect(x - 1.5, y - poleH, 3, poleH);
  ctx.fillStyle = pole; ctx.fillRect(x - 1, y - poleH, 2, poleH);
  let fw; let fh;
  if (label != null) {
    ctx.font = '800 15px system-ui, -apple-system, sans-serif';
    fw = Math.max(22, Math.ceil(ctx.measureText(String(label)).width) + 12); fh = 19;
  } else { fw = Math.round(poleH * 0.55); fh = Math.round(poleH * 0.4); }
  const dir = opts.left ? -1 : 1;
  const x0 = x + dir; const x1 = x0 + dir * fw; const top = y - poleH + 1;
  ctx.fillStyle = cloth;
  ctx.beginPath();
  ctx.moveTo(x0, top);
  ctx.bezierCurveTo(x0 + dir * fw * 0.35, top - 2, x0 + dir * fw * 0.65, top + 2, x1, top);
  ctx.lineTo(x1, top + fh);
  ctx.bezierCurveTo(x0 + dir * fw * 0.65, top + fh + 2, x0 + dir * fw * 0.35, top + fh - 2, x0, top + fh);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)'; ctx.lineWidth = 1; ctx.stroke();
  if (label != null) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(label), (x0 + x1) / 2, top + fh / 2 + 1);
  }
  ctx.restore();
  return [Math.min(x0, x1), top, fw, fh];
}

/** Draw the course map view: `cam` = { x, y (map yards at the centre), ppy (px a yard) }, `marks` =
 *  [{ n, tee: [e, n], green: [e, n] }] (each hole's number at its tee, a plain flag on its green). */
export function drawMapView(ctx, tiled, overview, cam, viewW, viewH, marks, ball = null) {
  ctx.fillStyle = tiled.pal.heavyRough;
  ctx.fillRect(0, 0, viewW, viewH);
  const halfW = viewW / 2 / cam.ppy; const halfH = viewH / 2 / cam.ppy;
  const srcX = (cam.x - halfW - tiled.minX) * MAP_PPY;
  const srcY = (tiled.maxY - (cam.y + halfH)) * MAP_PPY;
  const srcW = halfW * 2 * MAP_PPY; const srcH = halfH * 2 * MAP_PPY;
  // Zoomed out with no overview yet: nothing but the ground colour ("Loading" is on screen). Never
  // the tiles: a whole course's worth would be every tile painted at once.
  if (!overview && cam.ppy < MAP_OVERVIEW_PPY) return;
  if (overview && cam.ppy < MAP_OVERVIEW_PPY) {
    const k = OVERVIEW_K;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(overview.canvas, srcX * k, srcY * k, srcW * k, srcH * k, 0, 0, viewW, viewH);
    ctx.imageSmoothingEnabled = false;
  } else {
    drawTiles(ctx, tiled, srcX, srcY, srcW, srcH, viewW, viewH);
  }
  const P = (e, n) => [viewW / 2 + (e - cam.x) * cam.ppy, viewH / 2 - (n - cam.y) * cam.ppy];
  // ONE NUMBER PER HOLE, ON ITS TEE BOX (2026-12-23, Matt: "I think you have the hole numbers on the green??
  // They should be on the tee boxes"). The green carries a plain flag. Returns where each was drawn, for taps:
  // [{ i, x, y, box }], the badges last (they are on top).
  const spots = [];
  const obstacles = [];
  ctx.save();
  (marks || []).forEach((m, i) => {
    const [gx, gy] = P(m.green[0], m.green[1]);
    const poleH = 24;
    const fw = Math.round(poleH * 0.55);
    // A flag that would run off the right edge flies left.
    const left = gx + 1 + fw > viewW - 2 && gx - 1 - fw >= 2;
    drawFlagstick(ctx, gx, gy, poleH, null, { left, cloth: tiled.pal.pin, pole: tiled.pal.pinPole });
    const box = [left ? gx - 1 - fw : gx - 3, gy - poleH, fw + 4, poleH + 3];
    obstacles.push(box);
    spots.push({ i, x: box[0] + box[2] / 2, y: box[1] + box[3] / 2, box });
  });
  // The ball, when the map was opened from a hole being played. A badge keeps off it too.
  const at = ball ? P(ball[0], ball[1]) : null;
  if (at) obstacles.push([at[0] - 7, at[1] - 7, 14, 14]);
  ctx.font = BADGE_FONT;
  const tees = [];
  (marks || []).forEach((m, i) => {
    const [x, y] = P(m.tee[0], m.tee[1]);
    if (x < 0 || y < 0 || x > viewW || y > viewH) return;   // its tee is not in view: no badge pinned to the edge
    tees.push({ i, n: String(m.n), tx: x, ty: y, w: Math.max(BADGE_H, Math.ceil(ctx.measureText(String(m.n)).width) + 10), h: BADGE_H });
  });
  const badges = placeBadges(tees, obstacles, viewW, viewH);
  // Stems and the exact tee spot first, so no stem crosses over a number.
  for (const q of badges) {
    if (Math.abs(q.tx - q.x) <= q.w / 2 - 2 && Math.abs(q.ty - q.y) <= q.h / 2 - 2) continue;
    ctx.lineCap = 'round';
    for (const [col, lw] of [['#10140c', 4], ['#ffffff', 2]]) { ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(q.tx, q.ty); ctx.lineTo(q.x, q.y); ctx.stroke(); }
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#10140c'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(q.tx, q.ty, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = BADGE_FONT;
  for (const q of badges) {
    const x = Math.round(q.x - q.w / 2); const y = Math.round(q.y - q.h / 2);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, q.w, q.h, 6); else ctx.rect(x, y, q.w, q.h);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = '#10140c'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#10140c'; ctx.fillText(q.n, x + q.w / 2, y + q.h / 2 + 1);
    spots.push({ i: q.i, x: q.x, y: q.y, box: [x, y, q.w, q.h] });
  }
  if (at) {
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#0b1006'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(at[0], at[1], 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
  return spots;
}
const BADGE_FONT = '800 15px system-ui, -apple-system, sans-serif';
const BADGE_H = 21;

/** Where the hole-number badges go: each starts on its tee; overlapping badges push each other apart (and
 *  off the flags) along the shorter way out, and every one stays inside the view. A pure function of its
 *  input, with no memory between frames, so the same view always lays out the same way (no jitter). */
export function placeBadges(tees, obstacles, viewW, viewH) {
  const out = tees.map((t) => ({ ...t, x: t.tx, y: t.ty }));
  const GAP = 2;
  const inView = (q) => {
    q.x = Math.min(viewW - q.w / 2 - 2, Math.max(q.w / 2 + 2, q.x));
    q.y = Math.min(viewH - q.h / 2 - 2, Math.max(q.h / 2 + 2, q.y));
  };
  out.forEach(inView);
  for (let pass = 0; pass < 120; pass++) {
    let moved = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      for (let j = i + 1; j < out.length; j++) {
        const b = out[j];
        const ox = (a.w + b.w) / 2 + GAP - Math.abs(a.x - b.x); const oy = (a.h + b.h) / 2 + GAP - Math.abs(a.y - b.y);
        if (ox <= 0.01 || oy <= 0.01) continue;
        moved = true;
        // Apart the way their tees already lie (the lower number left or up when they share a spot).
        if (ox / (a.w + b.w) < oy / (a.h + b.h)) {
          const dir = a.tx <= b.tx ? 1 : -1; a.x -= (dir * ox) / 2; b.x += (dir * ox) / 2;
        } else {
          const dir = a.ty <= b.ty ? 1 : -1; a.y -= (dir * oy) / 2; b.y += (dir * oy) / 2;
        }
        inView(a); inView(b);
      }
      for (const [rx, ry, rw, rh] of obstacles) {
        const cx = rx + rw / 2; const cy = ry + rh / 2;
        const ox = (a.w + rw) / 2 - Math.abs(a.x - cx); const oy = (a.h + rh) / 2 - Math.abs(a.y - cy);
        if (ox <= 0.01 || oy <= 0.01) continue;
        moved = true;
        if (ox < oy) a.x += a.x >= cx ? ox : -ox; else a.y += a.y >= cy ? oy : -oy;
        inView(a);
      }
    }
    if (!moved) return out;
  }
  // STUCK (2026-12-23, Worcester's tees 10, 11, and 16 among three flags): the pushes can go round for ever. Each badge
  // still on another badge goes to the free spot nearest its own tee.
  const on = (q, r, x = q.x, y = q.y) => Math.abs(x - r.x) < (q.w + r.w) / 2 + 1 && Math.abs(y - r.y) < (q.h + r.h) / 2 + 1;
  const flags = obstacles.map(([x, y, w, h]) => ({ x: x + w / 2, y: y + h / 2, w, h }));
  for (const q of out) {
    if (!out.some((r) => r !== q && on(q, r))) continue;
    let best = null;
    for (let d = 0; d <= 60 && !best; d += 3) for (let k = 0; k < 24 && !best; k++) {
      const x = q.tx + Math.cos(k * Math.PI / 12) * d; const y = q.ty + Math.sin(k * Math.PI / 12) * d;
      if (x < q.w / 2 + 2 || x > viewW - q.w / 2 - 2 || y < q.h / 2 + 2 || y > viewH - q.h / 2 - 2) continue;
      if (!out.some((r) => r !== q && on(q, r, x, y)) && !flags.some((r) => on(q, r, x, y))) best = [x, y];
    }
    if (best) [q.x, q.y] = best;
  }
  return out;
}

/** Below this many px a yard the course map view draws the overview, not the tiles. */
export const MAP_OVERVIEW_PPY = 1.3;
