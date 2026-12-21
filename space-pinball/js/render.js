// space-pinball/js/render.js - draws the NEBULA table on a canvas. Two layers: a STATIC one (the
// playfield art, rails, plastics, posts, unlit inserts), painted once per size into an offscreen
// canvas, and the LIVE one each frame (lights, bumpers, targets, spinner, flippers, plunger, balls,
// sparks). Reads the game's state; never changes it. Glows are pre-rendered sprites drawn with
// 'lighter', never shadowBlur (too slow on a phone at 120 Hz).

import { TABLE as T, W, H, BALL_R } from './table.js';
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

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let scale = 1, dpr = 1, bg = null;
  const glow = {};
  for (const k of Object.keys(COLORS)) glow[k] = glowSprite(COLORS[k]);
  const sparks = [];
  const pops = [];
  const trails = new Map();
  let flashT = 0, flashC = COLORS.white;
  let lastL = {};

  function resize(cssW, cssH, ratio) {
    dpr = Math.min(ratio || 1, 2.5);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    scale = canvas.width / W;
    bg = makeCanvas(canvas.width, canvas.height);
    paintStatic(bg.getContext('2d'));
    rampLayer = makeCanvas(canvas.width, canvas.height);
    paintRamp(rampLayer.getContext('2d'));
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
    // drop target slots
    for (const d of T.drops) { g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(d.a.x - 1, d.a.y - 5, d.b.x - d.a.x + 2, 10); }
    // scoop hole
    const sc = T.scoop;
    const hg = g.createRadialGradient(sc.x, sc.y, 2, sc.x, sc.y, sc.r + 6);
    hg.addColorStop(0, '#000'); hg.addColorStop(0.7, '#05050a'); hg.addColorStop(1, '#5b6277');
    g.beginPath(); g.arc(sc.x, sc.y, sc.r + 6, 0, 7); g.fillStyle = hg; g.fill();
    g.beginPath(); g.arc(sc.x, sc.y, sc.r + 6, 0, 7); g.lineWidth = 2.5; g.strokeStyle = '#aab3c7'; g.stroke();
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
      if (ch.id === 'orbitInner') neonRail(g, ch.pts, 4, COLORS.magenta);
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
      lg.addColorStop(0, 'rgba(40,230,255,0.55)'); lg.addColorStop(1, 'rgba(255,60,220,0.55)');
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
  function apron(g, pts, side) {
    g.save();
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) g.lineTo(p[0], p[1]); g.closePath();
    const lg = g.createLinearGradient(0, 930, 0, 1100);
    lg.addColorStop(0, '#3a2a78'); lg.addColorStop(1, '#140d33');
    g.fillStyle = lg; g.fill();
    g.clip();
    // a few printed stripes on the plastic
    g.globalAlpha = 0.5;
    for (let i = 0; i < 4; i++) {
      const y = 990 + i * 26;
      g.beginPath(); g.moveTo(0, y); g.lineTo(600, y + (side === 'L' ? 40 : -40));
      g.lineWidth = 3; g.strokeStyle = i % 2 ? 'rgba(40,230,255,0.35)' : 'rgba(255,60,220,0.35)'; g.stroke();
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
    L._c = {};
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
    return L;
  }

  // ---- the live layer -----------------------------------------------------------------------------
  function frame(G, t, dt) {
    if (!bg) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bg, 0, 0);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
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
    drawBumpers(G, t);
    drawSlingFlash(G);
    drawPlunger(G);
    drawFlippers(G);
    drawComet(G, t);
    drawBalls(G, dt, false);
    if (rampLayer) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(rampLayer, 0, 0); ctx.setTransform(scale, 0, 0, scale, 0, 0); }
    drawBalls(G, dt, true);
    if (G.nova) {
      // supernova: the whole table pulses warm
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255,140,40,${0.05 + 0.04 * Math.sin(t * 5)})`; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    drawSparks(dt);
    drawPops(dt);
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
      if (f > 0) { cg.addColorStop(0, '#ffffff'); cg.addColorStop(0.6, '#ffe9ff'); cg.addColorStop(1, '#ff6ad8'); }
      else { cg.addColorStop(0, '#ffd0f4'); cg.addColorStop(0.55, '#e93dbb'); cg.addColorStop(1, '#6b0f63'); }
      ctx.beginPath(); ctx.arc(b.x, b.y, cr, 0, 7); ctx.fillStyle = cg; ctx.fill();
      insertShape(ctx, { kind: 'star', x: b.x, y: b.y, r: cr * 0.55 });
      ctx.fillStyle = f > 0 ? '#fff' : 'rgba(255,255,255,0.85)'; ctx.fill();
      ctx.beginPath(); ctx.arc(b.x, b.y, cr, 0, 7); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.stroke();
      const gs = b.r * (f > 0 ? 5.5 : 3.6);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = f > 0 ? 0.9 : 0.28 + 0.08 * Math.sin(t * 2 + b.x);
      ctx.drawImage(glow.magenta, b.x - gs / 2, b.y - gs / 2, gs, gs);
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
  function drawFlippers(G) {
    if (!G.world) return;
    for (const f of G.world.flippers) {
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
      if (!tr) { tr = []; trails.set(b.id, tr); }
      tr.push([b.x, b.y]); if (tr.length > 6) tr.shift();
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 1500 && !b.held && tr.length > 2) {
        // a short streak behind a fast ball
        ctx.beginPath(); ctx.moveTo(tr[0][0], tr[0][1]);
        for (let i = 1; i < tr.length; i++) ctx.lineTo(tr[i][0], tr[i][1]);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.lineWidth = BALL_R * 1.1; ctx.strokeStyle = 'rgba(150,215,255,0.10)'; ctx.stroke();
        ctx.lineWidth = BALL_R * 0.45; ctx.strokeStyle = 'rgba(220,240,255,0.16)'; ctx.stroke();
      }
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

  return {
    resize, frame,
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
    COLORS,
  };
}
