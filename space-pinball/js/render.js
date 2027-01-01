// space-pinball/js/render.js - draws the NEBULA table on a canvas. Two layers: a STATIC one (the
// playfield art, rails, plastics, posts, unlit inserts), painted once per size into an offscreen
// canvas, and the LIVE one each frame (lights, bumpers, targets, spinner, flippers, plunger, balls,
// sparks). Reads the game's state; never changes it. Glows are pre-rendered sprites drawn with
// 'lighter', never shadowBlur (too slow on a phone at 120 Hz).

import { TABLE as NEBULA, W, H, BALL_R } from './table.js';
import { MISSIONS, SKILL_BANDS } from './game.js';

const MISSION_IDS = MISSIONS.map((m) => m.id);

const COLORS = {
  amber: [255, 176, 32], red: [255, 54, 72], cyan: [40, 230, 255], green: [70, 255, 140],
  magenta: [255, 60, 220], gold: [255, 214, 60], yellow: [255, 236, 70], white: [255, 255, 255], violet: [170, 110, 255],
};
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const D2R = Math.PI / 180;

function glowSprite(c, size = 96) {
  const cv = makeCanvas(size, size);
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, rgba(c, 0.95));
  gr.addColorStop(0.25, rgba(c, 0.5));
  gr.addColorStop(0.6, rgba(c, 0.12));
  gr.addColorStop(1, rgba(c, 0));
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return cv;
}
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas === 'function') { try { return new OffscreenCanvas(w, h); } catch { /* fall through */ } }
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
/** A tiny seeded random, so the stars are the same every time. */
function seeded(s) { return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }

export function createRenderer(canvas, table) {
  const ctx = canvas.getContext('2d');
  // the table drawn: Nebula (table.js) or Strike Lanes (table-lanes.js, 2026-12-25); setTable() swaps it
  let T = table || NEBULA;
  let lanes = T.id === 'lanes';
  let scale = 1, dpr = 1, bg = null;
  const glow = {};
  for (const k of Object.keys(COLORS)) glow[k] = glowSprite(COLORS[k]);
  const sparks = [];
  const pops = [];
  const rings = [];
  // a ball's trail: a ring buffer of its last TRAIL places, made once per ball (no per-frame allocation)
  const TRAIL = 9;
  const trails = new Map();
  let flashT = 0, flashC = COLORS.white;
  let lastL = {};
  // the feel pass (2026-12-23): screen shake, the nudge's jolt (a damped spring), light shows, flipper hit flashes
  let shakeA = 0, shakeT = 0;
  const jolt = { x: 0, y: 0, vx: 0, vy: 0 };
  let show = null;                    // { kind, c, t, dur, x, y }
  const flipFlash = { L: 0, R: 0 };
  let reduceFx = false;
  let vignette = null;
  // every insert's place in the chase (its angle round the table's middle) and its distance from it, worked out once
  const insOrder = new Map();
  function orderInserts() {
    insOrder.clear();
    T.inserts.slice().sort((a, b) => Math.atan2(a.y - 700, a.x - 279) - Math.atan2(b.y - 700, b.x - 279)).forEach((ins, i) => insOrder.set(ins.id, i));
  }
  orderInserts();
  let cssW = 0, cssH = 0, lastRatio = 1;
  // Strike Lanes' pins as drawn: each one's fall (direction, time) and its stand-up pop (2026-12-25)
  const pinAnim = {};

  function resize(w, h, ratio) {
    cssW = w; cssH = h; lastRatio = ratio;
    dpr = Math.min(ratio || 1, 2.5);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    scale = canvas.width / W;
    bg = makeCanvas(canvas.width, canvas.height);
    paintStatic(bg.getContext('2d'));
    if (T.ramp) { rampLayer = makeCanvas(canvas.width, canvas.height); paintRamp(rampLayer.getContext('2d')); } else rampLayer = null;
    // the last chance's spotlight: the table dims round a clear circle over the flippers (made once per size)
    vignette = makeCanvas(canvas.width, canvas.height);
    const vg = vignette.getContext('2d');
    vg.setTransform(scale, 0, 0, scale, 0, 0);
    const gr = vg.createRadialGradient(279, 985, 90, 279, 985, 620);
    gr.addColorStop(0, 'rgba(2,2,12,0)'); gr.addColorStop(0.35, 'rgba(2,2,12,0.45)'); gr.addColorStop(1, 'rgba(2,2,12,0.82)');
    vg.fillStyle = gr; vg.fillRect(-20, -20, W + 40, H + 40);
  }
  let rampLayer = null;

  // ---- the wire ramp (2026-12-16): its own layer, drawn over the playfield balls and under a riding one
  function offsetLine(pts, d) {
    return pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
      return { x: p.x - dy / l * d, y: p.y + dx / l * d };
    });
  }
  function paintRamp(g) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, rampLayer.width, rampLayer.height);
    g.setTransform(scale, 0, 0, scale, 0, 0);
    const P = T.ramp.path;
    // the clear plastic floor, its shadow on the playfield first
    g.save(); g.translate(6, 9); strokeChain(g, P, 30, 'rgba(0,0,0,0.22)'); g.restore();
    strokeChain(g, P, 32, 'rgba(60,200,255,0.16)');
    strokeChain(g, P, 22, 'rgba(120,230,255,0.10)');
    // the two wire rails, and their ties
    const A = offsetLine(P, 15), B = offsetLine(P, -15);
    for (const side of [A, B]) {
      strokeChain(g, side, 4.5, 'rgba(0,0,0,0.45)');
      strokeChain(g, side, 3, '#c7d0e2');
      strokeChain(g, side, 1.1, 'rgba(255,255,255,0.9)');
    }
    let run = 0;
    for (let i = 1; i < P.length; i++) {
      run += Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y);
      if (run < 44) continue;
      run = 0;
      g.beginPath(); g.moveTo(A[i].x, A[i].y); g.lineTo(B[i].x, B[i].y);
      g.lineWidth = 2; g.strokeStyle = 'rgba(200,210,230,0.65)'; g.stroke();
    }
    // the entrance flap across the mouth
    const m = P[0];
    g.beginPath(); g.moveTo(m.x - 22, m.y + 4); g.lineTo(m.x + 22, m.y + 4);
    g.lineWidth = 3; g.strokeStyle = 'rgba(40,230,255,0.9)'; g.stroke();
  }
  function drawComet(G, t) {
    const c = G.world && G.world.comet;
    if (!c) return;
    const f = G.flash.comet || lastL._comet > 0.5 ? 1 : 0;
    const dir = Math.sign(c.vx) || 1;
    // gold, with a long flame-coloured tail, so it never reads as a second (silver) ball (2026-12-21)
    const tl = ctx.createLinearGradient(c.x, c.y, c.x - dir * 90, c.y);
    tl.addColorStop(0, 'rgba(255,200,80,0.85)'); tl.addColorStop(0.5, 'rgba(255,110,60,0.4)'); tl.addColorStop(1, 'rgba(255,80,60,0)');
    ctx.beginPath(); ctx.moveTo(c.x, c.y - c.r); ctx.quadraticCurveTo(c.x - dir * 46, c.y - 4, c.x - dir * 92, c.y + 1);
    ctx.quadraticCurveTo(c.x - dir * 46, c.y + 6, c.x, c.y + c.r); ctx.closePath();
    ctx.fillStyle = tl; ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    const gs = c.r * (f ? 9 : 6);
    ctx.globalAlpha = f ? 1 : 0.6 + 0.15 * Math.sin(t * 6);
    ctx.drawImage(glow.gold, c.x - gs / 2, c.y - gs / 2, gs, gs);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    // a four-point star of ice and fire
    const r = c.r * (f ? 1.25 : 1);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 + t * 1.5, rr = i % 2 ? r * 0.45 : r * 1.05; ctx.lineTo(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr); }
    ctx.closePath();
    const ng = ctx.createRadialGradient(c.x - 2, c.y - 3, 1, c.x, c.y, r);
    ng.addColorStop(0, '#ffffff'); ng.addColorStop(0.45, f ? '#fff7d0' : '#ffe27a'); ng.addColorStop(1, f ? '#ffd23c' : '#ff9a2e');
    ctx.fillStyle = ng; ctx.fill();
  }
  function playfieldPath(g) {
    g.beginPath();
    g.moveTo(20, 300);
    g.arc(300, 300, 280, Math.PI, 2 * Math.PI);
    g.lineTo(580, 1100); g.lineTo(20, 1100);
    g.closePath();
  }
  function strokeChain(g, pts, width, style) {
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
    g.lineWidth = width; g.strokeStyle = style; g.lineCap = 'round'; g.lineJoin = 'round';
    g.stroke();
  }
  function rail(g, pts, r, tone) {
    // a chrome rail: dark bed, steel, a highlight
    strokeChain(g, pts, r * 2 + 6, 'rgba(0,0,0,0.55)');
    strokeChain(g, pts, r * 2 + 2, tone || '#8d97ad');
    strokeChain(g, pts, Math.max(1.2, r * 0.7), 'rgba(235,242,255,0.85)');
  }
  function neonRail(g, pts, r, c) {
    strokeChain(g, pts, r * 2 + 10, rgba(c, 0.12));
    strokeChain(g, pts, r * 2 + 4, rgba(c, 0.35));
    strokeChain(g, pts, r * 2, rgba(c, 0.95));
    strokeChain(g, pts, Math.max(1.2, r * 0.6), 'rgba(255,255,255,0.8)');
  }
  function post(g, x, y, r, kind) {
    g.beginPath(); g.arc(x + 1.5, y + 2.5, r + 2, 0, 7); g.fillStyle = 'rgba(0,0,0,0.45)'; g.fill();
    if (kind === 'rubber') {
      g.beginPath(); g.arc(x, y, r + 1, 0, 7); g.fillStyle = '#f4f1ea'; g.fill();
      g.beginPath(); g.arc(x, y, r - 2.5, 0, 7); g.fillStyle = '#c9ccd6'; g.fill();
      g.beginPath(); g.arc(x - 1, y - 1, Math.max(1, r - 4.5), 0, 7); g.fillStyle = '#eef2f8'; g.fill();
    } else {
      const gr = g.createRadialGradient(x - r * 0.4, y - r * 0.4, 0, x, y, r + 1);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.5, '#b9c3d6'); gr.addColorStop(1, '#4b5468');
      g.beginPath(); g.arc(x, y, r + 1, 0, 7); g.fillStyle = gr; g.fill();
    }
  }
  function insertShape(g, ins, pad = 0) {
    const { x, y } = ins;
    g.beginPath();
    if (ins.kind === 'circle') g.arc(x, y, ins.r + pad, 0, 7);
    else if (ins.kind === 'oval') g.ellipse(x, y, ins.w / 2 + pad, ins.h / 2 + pad, 0, 0, 7);
    else if (ins.kind === 'arrow' || ins.kind === 'arrowUp') {
      const a = (ins.kind === 'arrowUp' ? -90 : ins.ang) * D2R, r = ins.r + pad;
      const ca = Math.cos(a), sa = Math.sin(a);
      const pt = (fx, fy) => [x + ca * fx - sa * fy, y + sa * fx + ca * fy];
      const ps = [pt(r, 0), pt(-r * 0.2, -r * 0.75), pt(-r * 0.05, -r * 0.28), pt(-r, -r * 0.28), pt(-r, r * 0.28), pt(-r * 0.05, r * 0.28), pt(-r * 0.2, r * 0.75)];
      g.moveTo(ps[0][0], ps[0][1]); for (const p of ps.slice(1)) g.lineTo(p[0], p[1]); g.closePath();
    } else if (ins.kind === 'tri') {
      const r = ins.r + pad; g.moveTo(x, y - r); g.lineTo(x + r, y + r * 0.8); g.lineTo(x - r, y + r * 0.8); g.closePath();
    } else if (ins.kind === 'star') {
      const r = ins.r + pad;
      for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.45 : r, a = (-90 + i * 36) * D2R; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
      g.closePath();
    } else if (ins.kind === 'diamond') {
      const r = ins.r + pad; g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
    } else if (ins.kind === 'planet') {
      g.arc(x, y, ins.r + pad, 0, 7);
    } else if (ins.kind === 'shield') {
      const r = ins.r + pad; g.moveTo(x, y - r); g.quadraticCurveTo(x + r, y - r, x + r, y - r * 0.2); g.quadraticCurveTo(x + r * 0.8, y + r * 0.7, x, y + r);
      g.quadraticCurveTo(x - r * 0.8, y + r * 0.7, x - r, y - r * 0.2); g.quadraticCurveTo(x - r, y - r, x, y - r); g.closePath();
    }
  }

  // ---- the static layer ----------------------------------------------------------------------------
  function paintStatic(g) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, bg.width, bg.height);
    g.setTransform(scale, 0, 0, scale, 0, 0);
    // cabinet wood/metal around the playfield
    const cab = g.createLinearGradient(0, 0, W, 0);
    cab.addColorStop(0, '#0d0f18'); cab.addColorStop(0.5, '#151826'); cab.addColorStop(1, '#0d0f18');
    g.fillStyle = cab; g.fillRect(0, 0, W, H);

    g.save();
    playfieldPath(g); g.clip();
    if (lanes) paintLanesArt(g);
    else {
    // deep space
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0d1446'); sky.addColorStop(0.45, '#130d3c'); sky.addColorStop(0.8, '#0c0a2a'); sky.addColorStop(1, '#07061a');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    const cloud = (x, y, r, c, a) => {
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, rgba(c, a)); gr.addColorStop(0.5, rgba(c, a * 0.4)); gr.addColorStop(1, rgba(c, 0));
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    };
    cloud(140, 230, 260, [210, 40, 190], 0.30);
    cloud(470, 380, 240, [40, 120, 255], 0.26);
    cloud(300, 700, 300, [120, 50, 230], 0.22);
    cloud(420, 880, 220, [0, 190, 220], 0.16);
    cloud(110, 820, 200, [255, 70, 140], 0.14);
    const rnd = seeded(7);
    for (let i = 0; i < 260; i++) {
      const x = rnd() * W, y = rnd() * H, r = rnd() < 0.08 ? 1.6 : 0.5 + rnd() * 0.8;
      g.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    // the ringed planet (playfield art)
    drawPlanet(g, 279, 668, 64);
    // lanes: the orbit lane and the plunger lane are darker tracks
    // the orbit lane's track follows the lane (down the wall, round its bend)
    g.beginPath(); g.moveTo(49, 300); g.lineTo(49, 520); g.quadraticCurveTo(52, 585, 95, 625);
    g.lineWidth = 44; g.lineCap = 'butt'; g.strokeStyle = 'rgba(0,0,0,0.26)'; g.stroke();
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(542, 300, 36, 800);
    // shooter lane chevrons
    for (let y = 980; y > 380; y -= 62) {
      g.beginPath(); g.moveTo(552, y); g.lineTo(560, y - 12); g.lineTo(568, y); g.lineWidth = 2.5; g.strokeStyle = 'rgba(255,214,60,0.22)'; g.stroke();
    }
    // centre "orbit" sweep painted on the field
    g.beginPath(); g.arc(300, 300, 245, Math.PI * 1.06, Math.PI * 1.94); g.lineWidth = 2; g.setLineDash([3, 9]); g.strokeStyle = 'rgba(120,220,255,0.35)'; g.stroke(); g.setLineDash([]);
    }
    // drop target slots
    for (const d of T.drops) { g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(d.a.x - 1, d.a.y - 5, d.b.x - d.a.x + 2, 10); }
    // scoop hole
    const sc = T.scoop;
    const hg = g.createRadialGradient(sc.x, sc.y, 2, sc.x, sc.y, sc.r + 6);
    hg.addColorStop(0, '#000'); hg.addColorStop(0.7, '#05050a'); hg.addColorStop(1, '#5b6277');
    g.beginPath(); g.arc(sc.x, sc.y, sc.r + 6, 0, 7); g.fillStyle = hg; g.fill();
    g.beginPath(); g.arc(sc.x, sc.y, sc.r + 6, 0, 7); g.lineWidth = 2.5; g.strokeStyle = lanes ? '#d9b25a' : '#aab3c7'; g.stroke();
    // the drain and the apron
    const dr = g.createLinearGradient(0, 1040, 0, 1100);
    dr.addColorStop(0, 'rgba(0,0,0,0)'); dr.addColorStop(1, 'rgba(0,0,0,0.85)');
    g.fillStyle = dr; g.fillRect(150, 1040, 258, 60);
    // unlit inserts
    for (const ins of T.inserts) {
      const c = COLORS[ins.color] || COLORS.white;
      insertShape(g, ins);
      g.fillStyle = rgba([c[0] * 0.25, c[1] * 0.25, c[2] * 0.25].map(Math.round), 0.9); g.fill();
      g.lineWidth = 1.4; g.strokeStyle = rgba(c, 0.45); g.stroke();
    }
    g.restore();

    // aprons (the plastic below the slants)
    apron(g, [[22, 936], [148, 1098], [148, 1100], [22, 1100]], 'L');
    apron(g, [[536, 936], [410, 1098], [410, 1100], [536, 1100]], 'R');
    // the plunger housing below the lane floor
    g.fillStyle = '#0b0c13'; g.fillRect(540, 1085, 40, 15);

    // rails and guides
    for (const ch of T.chains) {
      if (lanes && (ch.id === 'orbitInner' || ch.id.startsWith('laneGuide') || ch.id === 'rightSlant')) neonRail(g, ch.pts, 4, ch.id === 'orbitInner' ? COLORS.cyan : COLORS.gold);
      else if (ch.id === 'orbitInner') neonRail(g, ch.pts, 4, COLORS.magenta);
      else if (ch.id.startsWith('laneGuide')) neonRail(g, ch.pts, 4, COLORS.cyan);
      else if (ch.id === 'dropBack' || ch.id === 'scoopGuide') neonRail(g, ch.pts, 3.5, COLORS.violet);
      else if (ch.id === 'rightSlant') neonRail(g, ch.pts, 4, COLORS.cyan);
      else if (ch.kind === 'ramp') neonRail(g, ch.pts, 3.5, COLORS.cyan);
      else rail(g, ch.pts, ch.r);
    }
    for (const gt of T.gates) { strokeChain(g, [gt.a, gt.b], 3, 'rgba(210,220,240,0.7)'); }
    // slingshot plastics
    for (const s of T.slings) {
      g.beginPath(); g.moveTo(s.a.x, s.a.y); g.lineTo(s.b.x, s.b.y); g.lineTo(s.c.x, s.c.y); g.closePath();
      const lg = g.createLinearGradient(s.a.x, s.a.y, s.c.x, s.c.y);
      if (lanes) { lg.addColorStop(0, 'rgba(255,255,255,0.55)'); lg.addColorStop(1, 'rgba(230,40,50,0.6)'); } else { lg.addColorStop(0, 'rgba(40,230,255,0.55)'); lg.addColorStop(1, 'rgba(255,60,220,0.55)'); }
      g.fillStyle = lg; g.fill();
      g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.35)'; g.stroke();
      // the star on the plastic
      const cx = (s.a.x + s.b.x + s.c.x) / 3, cy = (s.a.y + s.b.y + s.c.y) / 3;
      insertShape(g, { kind: 'star', x: cx, y: cy, r: 9 }); g.fillStyle = 'rgba(255,255,255,0.75)'; g.fill();
      // rubber ring round the triangle
      strokeChain(g, [s.a, s.b, s.c, s.a], 7, '#f2efe6');
      strokeChain(g, [s.a, s.b, s.c, s.a], 2.5, '#c8ccd6');
    }
    for (const p of T.posts) post(g, p.x, p.y, p.r, p.kind);
    // standup bases
    for (const s of T.standups) { g.fillStyle = '#2b2f3d'; g.fillRect(s.a.x - 8, s.a.y - 1, 6, s.b.y - s.a.y + 2); }
    // bumper bases
    for (const b of T.bumpers) {
      g.beginPath(); g.arc(b.x + 3, b.y + 5, b.r + 4, 0, 7); g.fillStyle = 'rgba(0,0,0,0.5)'; g.fill();
    }
    // spinner bracket
    const sp = T.spinner;
    strokeChain(g, [{ x: sp.x0 - 2, y: sp.y }, { x: sp.x0 + 4, y: sp.y }], 4, '#c0c8d8');
    strokeChain(g, [{ x: sp.x1 - 4, y: sp.y }, { x: sp.x1 + 2, y: sp.y }], 4, '#c0c8d8');
    // the logo on the apron
    g.save();
    g.font = 'italic 900 26px "Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.restore();
  }
  /** Strike Lanes' playfield (2026-12-25): a maple bowling lane, its boards, the aiming arrows and dots, a darker pin
   *  deck under the pins, dark gutters (the loop lane and the plunger lane), and a bowling ball on the open right side. */
  function paintLanesArt(g) {
    const wood = g.createLinearGradient(0, 0, 0, H);
    wood.addColorStop(0, '#5a3516'); wood.addColorStop(0.3, '#7a4a1f'); wood.addColorStop(0.75, '#6b4019'); wood.addColorStop(1, '#3d2410');
    g.fillStyle = wood; g.fillRect(0, 0, W, H);
    // the boards: a lane is 39 boards; here a board every 14 units, each its own tone, and a thin seam
    const rnd = seeded(31);
    for (let x = 20, i = 0; x < 540; x += 14, i++) {
      g.fillStyle = `rgba(${rnd() < 0.5 ? '255,220,170' : '40,20,5'},${0.03 + rnd() * 0.05})`;
      g.fillRect(x, 0, 14, H);
      g.fillStyle = 'rgba(20,10,2,0.35)'; g.fillRect(x, 0, 1, H);
    }
    // a sheen down the middle (lane oil)
    const sh = g.createLinearGradient(80, 0, 520, 0);
    sh.addColorStop(0, 'rgba(255,240,210,0)'); sh.addColorStop(0.5, 'rgba(255,240,210,0.10)'); sh.addColorStop(1, 'rgba(255,240,210,0)');
    g.fillStyle = sh; g.fillRect(80, 0, 440, H);
    // the pin deck: a lighter triangle round the pins, with a dark edge
    const ps = T.pins;
    const top = Math.min(...ps.map((p) => p.y)) - 34, bot = Math.max(...ps.map((p) => p.y)) + 34;
    const cx = ps[0].x, half = (Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x))) / 2 + 40;
    g.beginPath(); g.moveTo(cx - half, top); g.lineTo(cx + half, top); g.lineTo(cx + 34, bot); g.lineTo(cx - 34, bot); g.closePath();
    g.fillStyle = 'rgba(255,236,200,0.14)'; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(30,15,5,0.55)'; g.stroke();
    // the foul line above the frames row, and the approach dots
    g.fillStyle = 'rgba(20,10,4,0.55)'; g.fillRect(150, 800, 260, 4);
    for (const x of [200, 240, 279, 318, 358]) { g.beginPath(); g.arc(x, 784, 3.5, 0, 7); g.fillStyle = 'rgba(25,12,4,0.7)'; g.fill(); }
    // the aiming arrows: a chevron of seven darts pointing up the lane
    for (let i = -3; i <= 3; i++) {
      const x = 279 + i * 34, y = 700 + Math.abs(i) * 16;
      g.beginPath(); g.moveTo(x, y - 14); g.lineTo(x + 7, y + 6); g.lineTo(x - 7, y + 6); g.closePath();
      g.fillStyle = 'rgba(25,12,4,0.72)'; g.fill();
    }
    // the gutters: the loop lane and the plunger lane
    g.beginPath(); g.moveTo(49, 300); g.lineTo(49, 520); g.quadraticCurveTo(52, 585, 95, 625);
    g.lineWidth = 44; g.lineCap = 'butt'; g.strokeStyle = 'rgba(10,6,3,0.55)'; g.stroke();
    g.fillStyle = 'rgba(10,6,3,0.6)'; g.fillRect(542, 300, 36, 800);
    for (let y = 980; y > 380; y -= 62) {
      g.beginPath(); g.moveTo(552, y); g.lineTo(560, y - 12); g.lineTo(568, y); g.lineWidth = 2.5; g.strokeStyle = 'rgba(255,214,60,0.25)'; g.stroke();
    }
    // the loop's path painted round the top
    g.beginPath(); g.arc(300, 300, 245, Math.PI * 1.06, Math.PI * 1.94); g.lineWidth = 2; g.setLineDash([3, 9]); g.strokeStyle = 'rgba(120,220,255,0.4)'; g.stroke(); g.setLineDash([]);
    // a bowling ball on the open right side (art)
    const bx = 468, by = 430, br = 46;
    g.beginPath(); g.arc(bx + 4, by + 6, br, 0, 7); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fill();
    const bg2 = g.createRadialGradient(bx - 16, by - 18, 4, bx, by, br);
    bg2.addColorStop(0, '#5a7fd0'); bg2.addColorStop(0.5, '#23408a'); bg2.addColorStop(1, '#0c1838');
    g.beginPath(); g.arc(bx, by, br, 0, 7); g.fillStyle = bg2; g.fill();
    for (const [hx, hy, hr] of [[-12, -14, 6.5], [6, -18, 6.5], [-2, 6, 8]]) { g.beginPath(); g.arc(bx + hx, by + hy, hr, 0, 7); g.fillStyle = '#060a18'; g.fill(); }
  }
  function apron(g, pts, side) {
    g.save();
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) g.lineTo(p[0], p[1]); g.closePath();
    const lg = g.createLinearGradient(0, 930, 0, 1100);
    if (lanes) { lg.addColorStop(0, '#6a1a1a'); lg.addColorStop(1, '#250707'); } else { lg.addColorStop(0, '#3a2a78'); lg.addColorStop(1, '#140d33'); }
    g.fillStyle = lg; g.fill();
    g.clip();
    // a few printed stripes on the plastic
    g.globalAlpha = 0.5;
    for (let i = 0; i < 4; i++) {
      const y = 990 + i * 26;
      g.beginPath(); g.moveTo(0, y); g.lineTo(600, y + (side === 'L' ? 40 : -40));
      g.lineWidth = 3; g.strokeStyle = lanes ? (i % 2 ? 'rgba(255,255,255,0.28)' : 'rgba(255,190,60,0.35)') : i % 2 ? 'rgba(40,230,255,0.35)' : 'rgba(255,60,220,0.35)'; g.stroke();
    }
    g.restore();
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); g.lineTo(pts[1][0], pts[1][1]);
    g.lineWidth = 2; g.strokeStyle = 'rgba(200,170,255,0.75)'; g.stroke();
  }
  function drawPlanet(g, x, y, r) {
    g.save();
    // back half of the ring
    g.beginPath(); g.ellipse(x, y, r * 1.9, r * 0.42, -0.28, Math.PI, 2 * Math.PI);
    g.lineWidth = 7; g.strokeStyle = 'rgba(255,190,120,0.35)'; g.stroke();
    const pg = g.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.1, x, y, r);
    pg.addColorStop(0, 'rgba(255,190,150,0.75)'); pg.addColorStop(0.5, 'rgba(220,90,150,0.6)'); pg.addColorStop(1, 'rgba(70,20,90,0.55)');
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = pg; g.fill();
    // bands
    g.save(); g.beginPath(); g.arc(x, y, r, 0, 7); g.clip();
    for (let i = -3; i <= 3; i++) {
      g.beginPath(); g.ellipse(x, y + i * r * 0.28, r * 1.2, r * 0.07, -0.28, 0, 7);
      g.fillStyle = i % 2 ? 'rgba(255,255,255,0.07)' : 'rgba(60,0,60,0.12)'; g.fill();
    }
    g.restore();
    // front half of the ring
    g.beginPath(); g.ellipse(x, y, r * 1.9, r * 0.42, -0.28, 0, Math.PI);
    g.lineWidth = 7; g.strokeStyle = 'rgba(255,200,140,0.55)'; g.stroke();
    g.beginPath(); g.ellipse(x, y, r * 1.7, r * 0.34, -0.28, 0, Math.PI);
    g.lineWidth = 2; g.strokeStyle = 'rgba(255,240,220,0.35)'; g.stroke();
    g.restore();
  }

  // ---- lights ------------------------------------------------------------------------------------
  function lightsOf(G, t) {
    const L = {};
    const blink = (hz) => (Math.floor(t * hz * 2) % 2 === 0 ? 1 : 0.18);
    if (G.demo) {
      // attract: a chase round the inserts
      T.inserts.forEach((ins, i) => { L[ins.id] = Math.max(0, Math.sin(t * 4 - i * 0.55)) > 0.6 ? 1 : 0; });
      return L;
    }
    L._c = {};
    if (G.tilted) return L;   // TILT: every light goes out
    if (lanes) return lanesLights(G, L, blink);
    for (const m of [2, 3, 4, 5, 6]) L['mult' + m] = G.mult >= m ? 1 : 0;
    L.shootAgain = G.shootAgain > 0 ? 1 : 0;
    L.save = G.saveT > 0 ? blink(G.saveT < 2 ? 5 : 1.5) : 0;
    L.kick = G.kickLit ? 1 : 0;
    L.orbitArrow = G.multiball ? blink(4) : G.comboT > 0 ? blink(3) : G.flash.orbitArrow ? 1 : 0;
    L.jackpot = G.multiball ? blink(4) : 0;
    const M = G.missions || { done: [], lit: false, cur: null };
    // the scoop's arrow shows WHAT it gives, by colour and by its blink (2026-12-21: it blinked the same for five
    // things): lock magenta, mission gold, extra ball red, supernova and super jackpot fast amber/gold
    const aw = G.award || null;
    if (aw) { L._c.scoopArrow = { lock: 'magenta', mission: 'gold', extra: 'red', nova: 'amber', super: 'gold' }[aw]; }
    L.scoopArrow = aw ? blink(aw === 'super' || aw === 'nova' ? 5 : aw === 'lock' ? 3 : 1.5) : G.flash.scoopArrow ? 1 : 0;
    L.mission = G.novaLit ? blink(6) : aw === 'mission' ? blink(1.5) : M.cur ? 1 : 0;
    const mid = M.cur ? MISSION_IDS[M.cur.i] : null;
    const rampRun = mid === 'ramp';
    L.rampArrow = rampRun ? blink(5) : G.rampComboT > 0 ? blink(3) : G.flash.rampArrow ? 1 : 0;
    for (let i = 0; i < 5; i++) {
      L['p' + i] = G.nova ? blink(8) : M.done[i] ? 1 : (M.cur && M.cur.i === i) ? blink(5) : 0;
    }
    if (mid === 'orbit') L.orbitArrow = blink(5);
    L.lock1 = G.locks >= 1 ? 1 : (G.lockLit && G.locks === 0 ? blink(3) : 0);
    L.lock2 = G.locks >= 2 ? 1 : (G.lockLit && G.locks === 1 ? blink(3) : 0);
    L.extraBall = G.extraLit ? blink(2) : 0;
    const ds = G.world ? G.world.dropState : {};
    // each mission lights its own shot (2026-12-21): Target Blast the targets still up, Bumper Storm the bumpers,
    // Comet Hunt the comet (drawBumpers / drawComet), Orbit Rush and Ramp Run their arrows (above)
    const tb = mid === 'target';
    const needLock = !G.lockLit && G.locks < 2 && !G.multiball;
    T.drops.forEach((d, i) => { L['dropL' + i] = ds[d.id] === false ? 1 : (tb ? blink(4) : needLock ? blink(0.8) * 0.6 : 0); });
    G.standups.forEach((on, i) => { L['standL' + i] = on ? 1 : (G.flash['stand' + i] ? 1 : tb ? blink(4) : 0); });
    L._bumpers = mid === 'bumper' ? blink(4) : 0;
    L._comet = mid === 'comet' ? blink(4) : 0;
    G.lanes.forEach((on, i) => { L['topL' + i] = on ? 1 : 0; });
    if (G.skillOn) L['topL' + G.skillLane] = blink(5);
    L.inLL = G.flash.inLL ? 1 : 0; L.inRL = G.flash.inRL ? 1 : 0; L.outRL = G.flash.outRL ? 1 : 0;
    if (show) lightShow(L);
    return L;
  }
  /** Strike Lanes' lights (2026-12-25): the frames row (played lit, this one blinking), the roll, the loop's arrow while
   *  a pin stands, the spare hole's arrow and word while it is lit, a diamond under every standing pin. */
  function lanesLights(G, L, blink) {
    const over = G.phase === 'over';
    for (let f = 1; f <= 10; f++) L['fr' + f] = f < G.frame || over ? 1 : f === G.frame ? blink(1.5) : 0;
    for (let r = 1; r <= 3; r++) L['roll' + r] = over ? 0 : G.roll === r ? 1 : 0;
    L.save = G.saveT > 0 ? blink(G.saveT < 1.5 ? 5 : 1.5) : 0;
    L.kick = G.kickLit ? 1 : 0;
    const ps = G.world ? G.world.pinState : {};
    const anyUp = Object.values(ps).some(Boolean);
    L.loopArrow = G.flash.loopArrow ? 1 : G.rollActive && anyUp ? blink(1.2) * 0.8 : 0;
    L.spareArrow = G.flash.spareArrow ? 1 : G.spareLit ? blink(3) : 0;
    L.spare = G.spareLit ? blink(3) : 0;
    for (const p of T.pins) L['spot' + p.n] = G.flash[p.id] ? 1 : ps[p.id] ? 0.4 : 0;
    G.lanes.forEach((on, i) => { L['topL' + i] = on ? 1 : 0; });
    L.inLL = G.flash.inLL ? 1 : 0; L.inRL = G.flash.inRL ? 1 : 0;
    if (show) lightShow(L);
    return L;
  }
  /** A light show over the inserts (2026-12-23): a chase round the table, a ring out from a point, a sweep up the
   *  table, or a strobe, in the show's colour. Reduced motion: a steady glow instead. */
  function lightShow(L) {
    const k = show.t / show.dur;
    for (const ins of T.inserts) {
      let v = 0;
      if (reduceFx) v = 0.7;
      else if (show.kind === 'chase') v = Math.sin(show.t * 16 - insOrder.get(ins.id) * 0.8) > 0.5 ? 1 : 0;
      else if (show.kind === 'radial') { const d = Math.hypot(ins.x - show.x, ins.y - show.y), f = (k * 2 % 1) * 900; v = Math.abs(d - f) < 80 ? 1 : 0; }
      else if (show.kind === 'sweep') { const f = H + 80 - k * (H + 160); v = Math.abs(ins.y - f) < 90 ? 1 : 0; }
      else if (show.kind === 'strobe') v = Math.floor(show.t * 12) % 2 ? 1 : 0.15;
      if (v > (L[ins.id] || 0) * 0.9) { L[ins.id] = v; if (v > 0) L._c[ins.id] = show.c; }
    }
  }

  // ---- the live layer -----------------------------------------------------------------------------
  function frame(G, t, dt) {
    if (!bg) return;
    // shake and jolt: the whole picture moves a few units (2026-12-23); never under reduced motion beyond a unit
    if (show) { show.t += dt; if (show.t >= show.dur) show = null; }
    let ox = 0, oy = 0;
    if (shakeT > 0) {
      shakeT -= dt;
      const a = shakeA * Math.max(0, shakeT) / 0.35;
      ox += Math.sin(t * 91) * a; oy += Math.cos(t * 73) * a * 0.8;
    }
    if (dt > 0) {
      // the jolt is a spring: pushed out by a nudge, it settles back in about a quarter of a second
      // (a long frame is split into steps of about 1/60 s: one over about 37 ms threw the table off the screen)
      const n = Math.max(1, Math.ceil(dt * 60 - 0.2)), h = dt / n;
      for (let i = 0; i < n; i++) {
        jolt.vx += (-jolt.x * 900 - jolt.vx * 34) * h; jolt.vy += (-jolt.y * 900 - jolt.vy * 34) * h;
        jolt.x += jolt.vx * h; jolt.y += jolt.vy * h;
      }
    }
    ox += jolt.x; oy += jolt.y;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (ox || oy) { ctx.fillStyle = '#05050d'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(bg, ox * scale, oy * scale);
    ctx.setTransform(scale, 0, 0, scale, ox * scale, oy * scale);
    const L = lightsOf(G, t);
    lastL = L;
    // a big moment's flash is drawn UNDER the ball and the flippers, and softer (2026-12-21: it greyed the whole
    // table, ball included, at the busiest moment)
    if (flashT > 0) {
      flashT -= dt;
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = rgba(flashC, Math.max(0, flashT) * 0.28);
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    // lit inserts
    for (const ins of T.inserts) {
      const v = L[ins.id] || 0;
      const cName = (L._c && L._c[ins.id]) || ins.color;
      const c = COLORS[cName] || COLORS.white;
      if (v > 0) {
        insertShape(ctx, ins);
        ctx.fillStyle = rgba(c, 0.55 + 0.45 * v); ctx.fill();
        insertShape(ctx, ins, -Math.max(2, (ins.r || ins.h / 2) * 0.35));
        ctx.fillStyle = `rgba(255,255,255,${0.55 * v})`; ctx.fill();
        const gs = (ins.r || ins.w / 2) * 4.2;
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.65 * v;
        ctx.drawImage(glow[cName] || glow.white, ins.x - gs / 2, ins.y - gs / 2, gs, gs);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
      if (ins.label) label(ins, v > 0);
    }
    drawSpinner(G);
    drawTargets(G);
    if (lanes) drawPins(G, t, dt);
    drawBumpers(G, t);
    drawSlingFlash(G);
    // TILT: the lights go out (the ball, the flippers, and the plunger stay bright)
    if (G.tilted) { ctx.fillStyle = 'rgba(0,0,8,0.55)'; ctx.fillRect(0, 0, W, H); }
    drawPlunger(G);
    const LC = G.lastChance;
    const lcOn = !G.demo && LC && (LC.on || LC.hop > 0);
    if (lcOn) {
      // the last chance: the table dims round the flippers (a spotlight), and chevrons below them climb: swipe up
      ctx.setTransform(1, 0, 0, 1, ox * scale, oy * scale);
      ctx.globalAlpha = LC.on ? 1 : Math.max(0, LC.hop / 0.45);
      ctx.drawImage(vignette, 0, 0);
      ctx.globalAlpha = 1;
      ctx.setTransform(scale, 0, 0, scale, ox * scale, oy * scale);
      if (LC.on) {
        const k = reduceFx ? 0.5 : (t * 2.4) % 1;
        for (let i = 0; i < 3; i++) {
          const y = 1090 - i * 14, a = reduceFx ? 0.85 : Math.max(0, Math.sin((k + i / 3) * Math.PI));
          for (const x of [200, 358]) {
            ctx.beginPath(); ctx.moveTo(x - 22, y + 6); ctx.lineTo(x, y - 6); ctx.lineTo(x + 22, y + 6);
            ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = `rgba(40,230,255,${0.3 + 0.7 * a})`; ctx.stroke();
          }
        }
      }
    }
    drawFlippers(G, dt);
    drawComet(G, t);
    drawBalls(G, dt, false);
    if (lcOn && LC.ball && G.world.balls.includes(LC.ball)) {
      // a glow round the ball in danger
      const b = LC.ball, gs = 110 + (reduceFx ? 0 : 20 * Math.sin(t * 14));
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.7;
      ctx.drawImage(glow.cyan, b.x - gs / 2, b.y - gs / 2, gs, gs);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    if (rampLayer) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(rampLayer, 0, 0); ctx.setTransform(scale, 0, 0, scale, 0, 0); }
    drawBalls(G, dt, true);
    if (G.nova) {
      // supernova: the whole table pulses warm
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255,140,40,${0.05 + 0.04 * Math.sin(t * 5)})`; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    drawSparks(dt);
    drawRings(dt);
    drawPops(dt);
  }
  function drawRings(dt) {
    if (!rings.length) return;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.t += dt;
      if (r.t >= r.life) { rings.splice(i, 1); continue; }
      const k = r.t / r.life, rad = r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k));
      ctx.beginPath(); ctx.arc(r.x, r.y, rad, 0, 7);
      ctx.lineWidth = r.w * (1 - k) + 1; ctx.strokeStyle = rgba(r.c, 0.85 * (1 - k)); ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  function label(ins, lit) {
    const small = ins.kind === 'oval';
    ctx.font = `800 ${small ? 8.5 : 9}px "Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = lit ? 'rgba(30,10,20,0.9)' : 'rgba(255,255,255,0.55)';
    ctx.fillText(ins.label, ins.x, ins.y + 0.5);
  }
  function drawSpinner(G) {
    const sp = T.spinner;
    const w = Math.abs(Math.cos(G.spin || 0));
    const cx = (sp.x0 + sp.x1) / 2, hw = (sp.x1 - sp.x0) / 2 - 4;
    ctx.save();
    ctx.translate(cx, sp.y);
    ctx.scale(1, Math.max(0.12, w));
    ctx.fillStyle = '#d8dee9'; ctx.fillRect(-hw, -6, hw * 2, 12);
    ctx.fillStyle = '#ff3fd0'; ctx.fillRect(-hw + 3, -3, hw * 2 - 6, 6);
    ctx.restore();
    ctx.fillStyle = '#9aa3b6'; ctx.fillRect(sp.x0, sp.y - 1, sp.x1 - sp.x0, 2);
  }
  function drawTargets(G) {
    const ds = G.world ? G.world.dropState : {};
    for (const d of T.drops) {
      if (ds[d.id] === false) continue;
      const x = d.a.x, y = d.a.y - 6, w = d.b.x - d.a.x, h = 12;
      const lg = ctx.createLinearGradient(0, y, 0, y + h);
      lg.addColorStop(0, '#fff6b0'); lg.addColorStop(0.45, '#ffd21f'); lg.addColorStop(1, '#a8740a');
      ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(x + 1, y + 3, w, h);
      ctx.fillStyle = lg; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillRect(x + 2, y + 1.5, w - 4, 2);
    }
    for (const s of T.standups) {
      const f = G.flash[s.id] ? 1 : 0;
      const x = s.a.x - 3, y = s.a.y, h = s.b.y - s.a.y;
      ctx.fillStyle = f ? '#ffffff' : '#ff8a1f'; ctx.fillRect(x, y, 6, h);
      ctx.fillStyle = f ? '#ffffff' : '#ffd29a'; ctx.fillRect(x + 1, y + 2, 2, h - 4);
    }
  }
  /** Strike Lanes' pins, seen from above: white with a red neck ring. A knocked pin slides along the ball's line, tips
   *  over, and fades; its empty spot is a dashed ring. Fresh pins pop up. Reduced motion: no slide, no pop. */
  function drawPins(G, t, dt) {
    const ps = G.world ? G.world.pinState : {};
    for (const p of T.pins) {
      const up = !!ps[p.id];
      let a = pinAnim[p.id];
      if (!a) a = pinAnim[p.id] = { up, t: 9, dx: 0, dy: -1, spin: 0 };
      if (up !== a.up) {
        a.up = up; a.t = 0;
        if (!up) { const d = (G.pinDir && G.pinDir[p.id]) || { x: 0, y: -1 }, l = Math.hypot(d.x, d.y) || 1; a.dx = d.x / l; a.dy = d.y / l; a.spin = Math.random() - 0.5; }
      }
      a.t += dt;
      const fl = G.flash[p.id] ? 1 : 0;
      if (up) {
        const k = reduceFx ? 1 : Math.min(1, a.t / 0.22);
        pinTop(p.x, p.y, p.r * (0.55 + 0.45 * k), fl);
        continue;
      }
      // the empty spot
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r - 1, 0, 7);
      ctx.setLineDash([3, 3]); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,245,230,0.45)'; ctx.stroke(); ctx.setLineDash([]);
      if (a.t < 0.7 && !reduceFx) {
        const k = a.t / 0.7, e = 1 - (1 - k) * (1 - k);
        const x = p.x + a.dx * 40 * e, y = p.y + a.dy * 40 * e;
        const ang = Math.atan2(a.dy, a.dx) + a.spin * 2 * e;
        ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.globalAlpha = 1 - k;
        // the pin lying down: a long white body, its red neck ring near the head
        const L = p.r * 1.6 * Math.min(1, 0.4 + e * 1.2), w = p.r * 0.85;
        ctx.beginPath(); ctx.ellipse(0, 0, L, w, 0, 0, 7); ctx.fillStyle = '#f6f2ea'; ctx.fill();
        ctx.fillStyle = '#e0272f'; ctx.fillRect(L * 0.35, -w * 0.8, L * 0.18, w * 1.6);
        ctx.beginPath(); ctx.arc(L * 0.75, 0, w * 0.75, 0, 7); ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.restore(); ctx.globalAlpha = 1;
      }
    }
    if (G.spareLit && T.scoop) {
      // the lit spare hole: a gold ring that pulses
      const sc = T.scoop, k = reduceFx ? 0.8 : 0.5 + 0.5 * Math.sin(t * 8);
      ctx.beginPath(); ctx.arc(sc.x, sc.y, sc.r + 7, 0, 7); ctx.lineWidth = 4; ctx.strokeStyle = `rgba(255,214,60,${0.4 + 0.6 * k})`; ctx.stroke();
    }
  }
  function pinTop(x, y, r, fl) {
    ctx.beginPath(); ctx.arc(x + 2, y + 3.5, r + 1, 0, 7); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
    const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.1, x, y, r);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#f1ece2'); g.addColorStop(1, '#b8b0a2');
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, r * 0.62, 0, 7); ctx.lineWidth = r * 0.22; ctx.strokeStyle = '#e0272f'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x - r * 0.12, y - r * 0.14, r * 0.34, 0, 7); ctx.fillStyle = '#ffffff'; ctx.fill();
    if (fl) {
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.7;
      ctx.drawImage(glow.white, x - r * 2.5, y - r * 2.5, r * 5, r * 5);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
  }
  function drawBumpers(G, t) {
    for (const b of T.bumpers) {
      const f = G.flash[b.id] ? Math.min(1, G.flash[b.id] / 0.16) : (lastL._bumpers > 0.5 ? 0.7 : 0);
      const ring = 1 - f * 0.12;
      // skirt
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 3, 0, 7); ctx.fillStyle = '#1c1f2c'; ctx.fill();
      // rubber ring (pulls in when it fires)
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r * ring, 0, 7); ctx.fillStyle = '#efece3'; ctx.fill();
      // the lit cap
      const cr = b.r * 0.78;
      const cg = ctx.createRadialGradient(b.x - cr * 0.35, b.y - cr * 0.4, cr * 0.1, b.x, b.y, cr);
      if (lanes) {
        if (f > 0) { cg.addColorStop(0, '#ffffff'); cg.addColorStop(0.6, '#e6f0ff'); cg.addColorStop(1, '#6aa6ff'); }
        else { cg.addColorStop(0, '#d6e6ff'); cg.addColorStop(0.55, '#3d7be0'); cg.addColorStop(1, '#0f2a66'); }
      } else if (f > 0) { cg.addColorStop(0, '#ffffff'); cg.addColorStop(0.6, '#ffe9ff'); cg.addColorStop(1, '#ff6ad8'); }
      else { cg.addColorStop(0, '#ffd0f4'); cg.addColorStop(0.55, '#e93dbb'); cg.addColorStop(1, '#6b0f63'); }
      ctx.beginPath(); ctx.arc(b.x, b.y, cr, 0, 7); ctx.fillStyle = cg; ctx.fill();
      insertShape(ctx, { kind: 'star', x: b.x, y: b.y, r: cr * 0.55 });
      ctx.fillStyle = f > 0 ? '#fff' : 'rgba(255,255,255,0.85)'; ctx.fill();
      ctx.beginPath(); ctx.arc(b.x, b.y, cr, 0, 7); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.stroke();
      const gs = b.r * (f > 0 ? 5.5 : 3.6);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = f > 0 ? 0.9 : 0.28 + 0.08 * Math.sin(t * 2 + b.x);
      ctx.drawImage(lanes ? glow.cyan : glow.magenta, b.x - gs / 2, b.y - gs / 2, gs, gs);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
  }
  function drawSlingFlash(G) {
    for (const s of T.slings) {
      const f = G.flash[s.id];
      if (!f) continue;
      const k = Math.min(1, f / 0.14);
      // the kicking rubber snaps outward
      const dx = s.c.x - s.a.x, dy = s.c.y - s.a.y, l = Math.hypot(dx, dy);
      let nx = -dy / l, ny = dx / l;
      if ((s.b.x - s.a.x) * nx + (s.b.y - s.a.y) * ny > 0) { nx = -nx; ny = -ny; }
      const mx = (s.a.x + s.c.x) / 2 + nx * 7 * k, my = (s.a.y + s.c.y) / 2 + ny * 7 * k;
      ctx.beginPath(); ctx.moveTo(s.a.x, s.a.y); ctx.quadraticCurveTo(mx, my, s.c.x, s.c.y);
      ctx.lineWidth = 7; ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.stroke();
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.8 * k;
      const gs = 150;
      ctx.drawImage(glow.cyan, mx - gs / 2, my - gs / 2, gs, gs);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
  }
  function drawPlunger(G) {
    const PL = T.plunger;
    const pull = G.world ? G.world.plunger.pull : 0;
    const top = PL.y + pull * PL.travel;
    // spring
    ctx.beginPath();
    const coils = 7, y0 = top + 10, y1 = 1096;
    for (let i = 0; i <= coils * 2; i++) {
      const y = y0 + (y1 - y0) * i / (coils * 2), x = PL.ballX + (i % 2 ? 9 : -9);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.lineWidth = 2; ctx.strokeStyle = '#8d97ad'; ctx.stroke();
    // rod and tip
    ctx.fillStyle = '#c9d1e0'; ctx.fillRect(PL.ballX - 3, top, 6, 1100 - top);
    const tg = ctx.createLinearGradient(PL.x0, 0, PL.x1, 0);
    tg.addColorStop(0, '#7a0f1b'); tg.addColorStop(0.5, '#ff4a5a'); tg.addColorStop(1, '#7a0f1b');
    ctx.fillStyle = tg;
    roundRect(ctx, PL.ballX - 14, top, 28, 9, 3); ctx.fill();
    // a ball waiting: chevrons pulse up the lane
    if (G.waitPlunge) {
      const k = (G.time * 2.2) % 1;
      for (let i = 0; i < 3; i++) {
        const y = top - 40 - i * 26, a = Math.max(0, Math.sin((k + i / 3) * Math.PI));
        ctx.beginPath(); ctx.moveTo(PL.ballX - 10, y + 8); ctx.lineTo(PL.ballX, y - 2); ctx.lineTo(PL.ballX + 10, y + 8);
        ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.strokeStyle = `rgba(255,214,60,${0.25 + 0.75 * a})`; ctx.stroke();
      }
    }
    // the pull meter IN the lane above the ball while pulling (2026-12-21: a 4px sliver on the wall): three bands,
    // one per top lane (soft = right lane, hard = left, game.js SKILL_BANDS); the blinking lane's band is lit
    if (G.pulling) {
      const h = 300, x0 = PL.x0 + 2, w = PL.x1 - PL.x0 - 4, yb = top - 30, ya = yb - h;
      const yOf = (p) => yb - h * p;
      ctx.fillStyle = 'rgba(4,6,20,0.85)'; roundRect(ctx, x0 - 2, ya - 4, w + 4, h + 8, 6); ctx.fill();
      for (const [from, to, lane] of SKILL_BANDS) {
        const on = G.skillOn && G.skillLane === lane;
        ctx.fillStyle = on ? 'rgba(40,230,255,0.55)' : 'rgba(255,255,255,0.10)';
        ctx.fillRect(x0, yOf(to) + 1, w, yOf(from) - yOf(to) - 2);
        // where the band sends the ball: a dot on the left, middle, or right
        ctx.fillStyle = on ? '#ffffff' : 'rgba(255,255,255,0.5)';
        const mx = x0 + 6 + lane * ((w - 12) / 2), my = (yOf(to) + yOf(from)) / 2;
        ctx.beginPath(); ctx.arc(mx, my, 3.5, 0, 7); ctx.fill();
      }
      const p = Math.min(1, G.pull);
      ctx.fillStyle = 'rgba(255,210,60,0.35)'; ctx.fillRect(x0 + w / 2 - 3, yOf(p), 6, yb - yOf(p));
      ctx.fillStyle = '#ffd23c'; ctx.fillRect(x0 - 2, yOf(p) - 3, w + 4, 6);
    }
  }
  function drawFlippers(G, dt = 0) {
    if (!G.world) return;
    for (const f of G.world.flippers) {
      const fl = flipFlash[f.id] > 0 ? flipFlash[f.id] / 0.14 : 0;
      if (flipFlash[f.id] > 0) flipFlash[f.id] -= dt;
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.ang);
      const L = f.len, r0 = f.r0, r1 = f.r1;
      const be = Math.asin((r0 - r1) / L);
      // shadow
      ctx.save(); ctx.translate(3, 5);
      flipperPath(L, r0 + 1, r1 + 1, be); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
      ctx.restore();
      // rubber
      flipperPath(L, r0, r1, be); ctx.fillStyle = '#e8243a'; ctx.fill();
      // body
      flipperPath(L, r0 - 2.6, r1 - 2.2, be);
      const lg = ctx.createLinearGradient(0, -r0, 0, r0);
      lg.addColorStop(0, '#ffffff'); lg.addColorStop(0.5, '#e4e7ef'); lg.addColorStop(1, '#a9b0c2');
      ctx.fillStyle = lg; ctx.fill();
      if (fl > 0) {
        // a hard flip lights the rubber (2026-12-23)
        flipperPath(L, r0 + 1.5, r1 + 1.5, be); ctx.lineWidth = 3; ctx.strokeStyle = `rgba(255,255,255,${0.9 * fl})`; ctx.stroke();
        ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.6 * fl;
        ctx.drawImage(glow.cyan, L * 0.5 - 70, -40, 140, 80);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
      // pivot cap
      const pg = ctx.createRadialGradient(-2, -2, 0, 0, 0, 6);
      pg.addColorStop(0, '#ffffff'); pg.addColorStop(1, '#6d768b');
      ctx.beginPath(); ctx.arc(0, 0, 5, 0, 7); ctx.fillStyle = pg; ctx.fill();
      ctx.restore();
    }
  }
  function flipperPath(L, r0, r1, be) {
    ctx.beginPath();
    ctx.arc(L, 0, r1, -Math.PI / 2 + be, Math.PI / 2 - be, false);
    ctx.arc(0, 0, r0, Math.PI / 2 - be, Math.PI * 1.5 + be, false);
    ctx.closePath();
  }
  /** The playfield's balls (raised = false), then, over the ramp's layer, the balls riding it. */
  function drawBalls(G, dt, raised) {
    if (!G.world) return;
    const seen = new Set();
    for (const b of G.world.balls) {
      seen.add(b.id);
      if (!!b.onRamp !== raised) continue;
      if (raised) {
        const k = 1.14;
        ctx.beginPath(); ctx.ellipse(b.x + 9, b.y + 13, BALL_R * k, BALL_R * 0.8 * k, 0, 0, 7); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
        ballBody(b.x, b.y, BALL_R * k);
        continue;
      }
      let tr = trails.get(b.id);
      if (!tr) { tr = { p: new Float32Array(TRAIL * 2), n: 0, i: 0 }; trails.set(b.id, tr); }
      if (dt > 0) { tr.p[tr.i * 2] = b.x; tr.p[tr.i * 2 + 1] = b.y; tr.i = (tr.i + 1) % TRAIL; tr.n = Math.min(TRAIL, tr.n + 1); }
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 1100 && !b.held && tr.n > 3) {
        // a glowing streak behind a fast ball (2026-12-23: brighter and longer, coloured in multiball and Supernova)
        const c = G.nova ? COLORS.amber : G.multiball ? COLORS.magenta : [150, 215, 255];
        const a = Math.min(1, (sp - 1100) / 1600);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (let pass = 0; pass < 2; pass++) {
          ctx.beginPath();
          for (let j = 0; j < tr.n; j++) {
            const k = (tr.i - tr.n + j + TRAIL * 2) % TRAIL;
            if (j === 0) ctx.moveTo(tr.p[k * 2], tr.p[k * 2 + 1]); else ctx.lineTo(tr.p[k * 2], tr.p[k * 2 + 1]);
          }
          ctx.lineTo(b.x, b.y);
          ctx.lineWidth = pass ? BALL_R * 0.5 : BALL_R * 1.3;
          ctx.strokeStyle = pass ? `rgba(240,248,255,${0.32 * a})` : rgba(c, 0.2 * a);
          ctx.stroke();
        }
      } else if (tr.n > 3 && sp < 700) tr.n = Math.min(tr.n, 2);
      if (b.held) continue;
      // shadow
      ctx.beginPath(); ctx.ellipse(b.x + 4, b.y + 6, BALL_R, BALL_R * 0.85, 0, 0, 7); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
      ballBody(b.x, b.y, BALL_R);
    }
    if (raised) for (const k of trails.keys()) if (!seen.has(k)) trails.delete(k);
  }
  function ballBody(x, y, r) {
    const k = r / BALL_R;
    const g = ctx.createRadialGradient(x - 4.5 * k, y - 5 * k, 0.5, x, y, r);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.2, '#eef2f8'); g.addColorStop(0.55, '#a3adbf'); g.addColorStop(0.85, '#4d5566'); g.addColorStop(1, '#262a35');
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = g; ctx.fill();
    // the playfield's colours reflected in the bottom of the ball
    ctx.beginPath(); ctx.arc(x, y, r - 1.5, 0.25 * Math.PI, 0.75 * Math.PI);
    ctx.lineWidth = 2.2; ctx.strokeStyle = 'rgba(255,90,220,0.45)'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 4 * k, y - 2 * k, 2.2 * k, 0, 7); ctx.fillStyle = 'rgba(120,230,255,0.5)'; ctx.fill();
    ctx.beginPath(); ctx.arc(x - 4.2 * k, y - 4.8 * k, 2.3 * k, 0, 7); ctx.fillStyle = '#ffffff'; ctx.fill();
  }
  function drawSparks(dt) {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.t -= dt;
      if (s.t <= 0) { sparks.splice(i, 1); continue; }
      s.x += s.vx * dt; s.y += s.vy * dt; s.vx *= 0.9; s.vy *= 0.9;
      const a = s.t / s.life;
      ctx.globalAlpha = a;
      const gs = s.r * 6;
      ctx.drawImage(glow[s.c] || glow.white, s.x - gs / 2, s.y - gs / 2, gs, gs);
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }
  function drawPops(dt) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      p.t -= dt;
      if (p.t <= 0) { pops.splice(i, 1); continue; }
      p.y -= 40 * dt;
      const a = Math.min(1, p.t / 0.4);
      ctx.font = `900 ${p.size}px "Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
      ctx.lineWidth = 4; ctx.strokeStyle = `rgba(0,0,0,${0.7 * a})`; ctx.strokeText(p.text, p.x, p.y);
      ctx.fillStyle = rgba(p.c, a); ctx.fillText(p.text, p.x, p.y);
    }
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  function setTable(tb) {
    if (!tb || tb === T) return;
    T = tb; lanes = T.id === 'lanes';
    orderInserts();
    for (const k of Object.keys(pinAnim)) delete pinAnim[k];
    show = null; rings.length = 0; sparks.length = 0; pops.length = 0;
    if (cssW) resize(cssW, cssH, lastRatio);
  }
  return {
    resize, frame, setTable,
    get scale() { return scale; },
    /** Sparks at a point (bumper, sling, target). */
    burst(x, y, c = 'cyan', n = 10, speed = 260, reduce = false) {
      const k = reduce ? Math.ceil(n / 3) : n;
      for (let i = 0; i < k; i++) {
        const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.8);
        sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.35 + Math.random() * 0.25, life: 0.6, r: 2 + Math.random() * 2, c });
      }
      if (sparks.length > 160) sparks.splice(0, sparks.length - 160);
    },
    pop(x, y, text, c = COLORS.white, size = 15) { pops.push({ x, y, text, c, size, t: 0.9 }); if (pops.length > 12) pops.shift(); },
    flash(color = 'white', s = 0.5) { flashT = s; flashC = COLORS[color] || COLORS.white; },
    /** Screen shake, `a` table units at its peak (reduced motion: none). */
    shake(a) { if (reduceFx) return; shakeA = Math.max(shakeA * Math.max(0, shakeT) / 0.35, a); shakeT = 0.35; },
    /** The nudge's jolt: the table art kicks `a` units in (dx, dy) and springs back (reduced motion: 1 unit). */
    jolt(dx, dy, a = 7) { const k = reduceFx ? 1 : a; jolt.vx += dx * k * 34; jolt.vy += dy * k * 34; },
    /** A light show over the inserts: kind chase | radial | sweep | strobe, colour name, seconds, (x, y) for radial. */
    show(kind, color, dur, x = 279, y = 640) { show = { kind, c: color, t: 0, dur: reduceFx ? dur * 0.6 : dur, x, y }; },
    /** An expanding ring at a big hit. */
    ring(x, y, color = 'white', r1 = 120, life = 0.5, w = 8) { rings.push({ x, y, r0: 14, r1, t: 0, life, c: COLORS[color] || COLORS.white, w }); if (rings.length > 10) rings.shift(); },
    flipHit(id) { flipFlash[id] = 0.14; },
    set reduce(v) { reduceFx = !!v; },
    COLORS,
  };
}
