// THE WIND YOU CAN SEE (2026-12-09, Matt: "Is there any way we could add wind graphics/animations to the
// game?"; "build it" on docs/mockups/golf/wind-v3.html: "it goes from 0mph with no streaks and no leaves to
// slightly more things with every mph increase up to 20 where there's ton of stuff ... like 1 leaf at 5 mph.
// Then like 2-5 to 10mph").
//
// White streaks and tumbling leaves drift across the play screen the way the HUD's arrow points, more of
// them, brighter, longer, and faster with every mph. Drawn in SCREEN space on the game canvas after the
// course (so under every HUD box and button, which are DOM), never on a putt (the game puts no wind on a
// putt) and never at 0 mph. Display only: nothing here reads or changes a shot. The ball's own flight
// already bends with the wind (shot.js flightPoint's side term).

/** How many streaks are on screen at a wind of `mph` (0 at 0; 1 mph 1, 5 mph 7, 10 mph 17, 15 mph 29, 20 mph 44). */
export function streakCount(mph) {
  if (!(mph > 0)) return 0;
  return Math.max(1, Math.round(1.2 * mph + 0.05 * mph * mph));
}

/** How many leaves (none under 5 mph; 5 mph 1, 10 mph 3, 15 mph 8, 20 mph 14). */
export function leafCount(mph) {
  if (!(mph > 0)) return 0;
  return Math.floor(0.035 * mph * mph + 0.15);
}

/** The mockup was drawn on a 402 x 874 phone; bigger screens get proportionally more. */
const REF_AREA = 402 * 874;
// Fill, then the darker vein and stem of the same leaf (autumn yellow, green, orange, red-brown).
const LEAF_COLS = [['#e0c44e', '#8a7420'], ['#8fbf3f', '#4d7a1c'], ['#d98a32', '#8a4d12'], ['#c75a2e', '#7a2f12']];

/** ONE LEAF, LOOKING LIKE A LEAF (2026-12-10, Matt: "the leaves blowing in heavy wind need to look a bit more like
 *  leaves"; they were plain ovals). A pointed blade (two curves meeting at a tip), a notch-free round base, a stem
 *  sticking out of the base, and a centre vein with two side veins. Drawn about the origin, tip along +x, `sz` = half
 *  its length; the caller has already moved, turned, and flattened the canvas. */
export function leafPath(ctx, sz) {
  const w = sz * 0.58;
  ctx.beginPath();
  ctx.moveTo(sz, 0);                                             // the tip
  ctx.bezierCurveTo(sz * 0.35, -w, -sz * 0.55, -w, -sz * 0.8, 0);  // one edge, back to the base
  ctx.bezierCurveTo(-sz * 0.55, w, sz * 0.35, w, sz, 0);           // the other edge, out to the tip
  ctx.closePath();
}
function drawLeaf(ctx, sz, fill, vein) {
  ctx.fillStyle = fill; leafPath(ctx, sz); ctx.fill();
  ctx.strokeStyle = vein; ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, sz * 0.16);
  ctx.beginPath(); ctx.moveTo(-sz * 1.35, 0); ctx.lineTo(sz * 0.7, 0); ctx.stroke();   // stem and centre vein
  ctx.lineWidth = Math.max(0.8, sz * 0.1);
  ctx.beginPath();
  ctx.moveTo(-sz * 0.25, 0); ctx.lineTo(sz * 0.1, -sz * 0.3); ctx.moveTo(-sz * 0.25, 0); ctx.lineTo(sz * 0.1, sz * 0.3);
  ctx.moveTo(sz * 0.2, 0); ctx.lineTo(sz * 0.48, -sz * 0.2); ctx.moveTo(sz * 0.2, 0); ctx.lineTo(sz * 0.48, sz * 0.2);
  ctx.stroke();
}

/** One wind layer per play screen. `draw(ctx, viewW, viewH, mph, dirRad, dt)`: dirRad is the SCREEN
 *  direction the wind blows, clockwise from straight up (the HUD arrow's own angle). `reduced` thins it. */
export function makeWindFx() {
  const streaks = [];
  const leaves = [];
  let lastDir = null;
  const rnd = Math.random;

  // Positions live in the wind's own frame: u along the wind, v across it, over a box that covers the
  // screen whichever way it blows (its diagonal), so a turn of the camera never leaves a bare corner.
  const spawn = (s, span, fresh) => {
    s.u = fresh ? (rnd() - 0.5) * span : -span / 2 - rnd() * 40;
    s.v = (rnd() - 0.5) * span;
  };

  return {
    clear() { streaks.length = 0; leaves.length = 0; },
    draw(ctx, viewW, viewH, mph, dirRad, dt, reduced = false) {
      if (!(mph > 0) || !(viewW > 0) || !(viewH > 0)) { streaks.length = 0; leaves.length = 0; return; }
      if (lastDir !== null && Math.abs(dirRad - lastDir) > 1e-6) { streaks.length = 0; leaves.length = 0; }
      lastDir = dirRad;
      dt = Math.min(0.05, Math.max(0, dt || 0));
      const area = Math.max(0.6, Math.min(2.5, (viewW * viewH) / REF_AREA));
      const thin = reduced ? 0.5 : 1;
      const nS = Math.round(streakCount(mph) * area * thin);
      const nL = Math.round(leafCount(mph) * area * thin);
      const span = Math.hypot(viewW, viewH) + 80;
      const L0 = 25 + mph * 3;
      while (streaks.length < nS) { const s = { life: rnd() * 1.4, len: L0 + rnd() * L0, ph: rnd() * 6 }; spawn(s, span, true); streaks.push(s); }
      streaks.length = nS;
      while (leaves.length < nL) {
        const l = { r: rnd() * 6, vr: 2 + rnd() * 5, c: LEAF_COLS[Math.floor(rnd() * 4)], ph: rnd() * 6, sz: 8 + rnd() * 4 };
        spawn(l, span, true); leaves.push(l);
      }
      leaves.length = nL;

      // Screen: up is -y, the angle runs clockwise. ex/ey = along the wind, nx/ny = across it.
      const ex = Math.sin(dirRad); const ey = -Math.cos(dirRad);
      const nx = -ey; const ny = ex;
      const cx = viewW / 2; const cy = viewH / 2;
      const at = (u, v) => [cx + ex * u + nx * v, cy + ey * u + ny * v];

      ctx.save();
      ctx.lineCap = 'round';
      const vS = 40 + mph * 9;
      const alpha = Math.min(0.9, 0.35 + mph * 0.024);
      ctx.lineWidth = 3;
      for (const s of streaks) {
        s.life += dt; s.u += vS * dt;
        if (s.life > 1.4 || s.u > span / 2 + s.len) { spawn(s, span, true); s.life = 0; s.len = L0 + rnd() * L0; }
        const a = Math.sin(Math.min(1, s.life / 1.4) * Math.PI) * alpha;
        if (a <= 0.01) continue;
        const wob = Math.sin(s.life * 3 + s.ph) * 4;
        const [x0, y0] = at(s.u, s.v + wob);
        const [xm, ym] = at(s.u - s.len * 0.5, s.v + wob - 3);
        const [x1, y1] = at(s.u - s.len, s.v + wob);
        ctx.strokeStyle = `rgba(255,255,255,${a.toFixed(3)})`;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(xm, ym, x1, y1); ctx.stroke();
      }
      const vL = 40 + mph * 10;
      for (const l of leaves) {
        l.ph += dt; l.r += l.vr * dt;
        l.u += vL * dt * (0.7 + 0.3 * Math.sin(l.ph * 2));
        l.v += Math.sin(l.ph * 3) * 20 * dt;
        if (l.u > span / 2 + 20) spawn(l, span, false);
        const [x, y] = at(l.u, l.v);
        if (x < -20 || y < -20 || x > viewW + 20 || y > viewH + 20) continue;
        ctx.save(); ctx.translate(x, y); ctx.rotate(l.r); ctx.scale(1, Math.abs(Math.cos(l.r * 1.7)) * 0.8 + 0.2);
        ctx.save(); ctx.translate(2, 5); ctx.fillStyle = 'rgba(0,0,0,0.25)'; leafPath(ctx, l.sz); ctx.fill(); ctx.restore();
        drawLeaf(ctx, l.sz, l.c[0], l.c[1]);
        ctx.restore();
      }
      ctx.restore();
    },
  };
}
