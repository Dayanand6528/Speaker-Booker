// Full-screen 3-second "Speaker Booker" particle implosion & explosion intro.
// Runs on every page load and refresh without skipping, then removes itself cleanly.
(function runSpeakerBookerIntro() {
  const overlay = document.getElementById('sb-intro-overlay');
  if (!overlay) return;

  const canvas = document.getElementById('sb-intro-canvas');
  if (!canvas || !canvas.getContext) {
    overlay.remove();
    return;
  }

  const ctx = canvas.getContext('2d', { alpha: true });
  const DURATION = 3000; // exact 3-second choreography
  const HOLD_END = 950;
  const CONVERGE_END = 1900;
  const CHARGE_END = 2200;
  const FADE_START = 2320;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let cx = 0;
  let cy = 0;
  let fontSize = 72;
  let particles = [];
  let textCanvas = null;
  let rafId = 0;
  let done = false;

  const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeOutQuart = (t) => 1 - Math.pow(1 - t, 4);
  const easeInExpo = (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10));
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  const prevHtmlOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';

  function buildScene() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = document.documentElement.clientWidth || window.innerWidth;
    height = window.innerHeight;
    cx = width / 2;
    cy = height / 2;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Responsive font size so "Speaker Booker" fits comfortably on every device (320px iPhone to 4K desktop)
    fontSize = Math.max(24, Math.min(118, Math.round(width * 0.105)));
    let fontSpec = `800 ${fontSize}px "Inter", "Segoe UI", system-ui, -apple-system, sans-serif`;

    // Offscreen canvas for crisp word rendering & pixel sampling
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(width));
    off.height = Math.max(1, Math.round(height));
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.clearRect(0, 0, width, height);
    octx.font = fontSpec;
    octx.textBaseline = 'middle';
    octx.textAlign = 'left';

    const word1 = 'Speaker';
    let gap = fontSize * 0.28;
    const word2 = 'Booker';
    let w1 = octx.measureText(word1).width;
    let w2 = octx.measureText(word2).width;
    let totalW = w1 + gap + w2;
    const maxSafeW = width * 0.88;
    if (totalW > maxSafeW && totalW > 0) {
      fontSize = Math.max(20, Math.floor(fontSize * (maxSafeW / totalW)));
      fontSpec = `800 ${fontSize}px "Inter", "Segoe UI", system-ui, -apple-system, sans-serif`;
      octx.font = fontSpec;
      gap = fontSize * 0.28;
      w1 = octx.measureText(word1).width;
      w2 = octx.measureText(word2).width;
      totalW = w1 + gap + w2;
    }
    const startX = cx - totalW / 2;

    // Contrasting vibrant colors: "Speaker" electric cyan->indigo, "Booker" glowing amber->orange
    const grad1 = octx.createLinearGradient(startX, cy - fontSize * 0.5, startX + w1, cy + fontSize * 0.5);
    grad1.addColorStop(0, '#38bdf8');
    grad1.addColorStop(0.55, '#60a5fa');
    grad1.addColorStop(1, '#a78bfa');

    const grad2 = octx.createLinearGradient(startX + w1 + gap, cy - fontSize * 0.5, startX + totalW, cy + fontSize * 0.5);
    grad2.addColorStop(0, '#fbbf24');
    grad2.addColorStop(0.5, '#ff7b1c');
    grad2.addColorStop(1, '#f43f5e');

    octx.fillStyle = grad1;
    octx.fillText(word1, startX, cy);
    octx.fillStyle = grad2;
    octx.fillText(word2, startX + w1 + gap, cy);

    textCanvas = off;

    // Sample text pixels into smooth GPU-friendly particles (capped for consistent 60fps)
    const img = octx.getImageData(0, 0, off.width, off.height).data;
    const baseStep = Math.max(4, Math.min(7, Math.round(Math.sqrt((width * height) / 42000))));
    const sampled = [];

    for (let y = Math.max(0, Math.floor(cy - fontSize)); y < Math.min(off.height, Math.ceil(cy + fontSize)); y += baseStep) {
      for (let x = Math.max(0, Math.floor(startX - 10)); x < Math.min(off.width, Math.ceil(startX + totalW + 10)); x += baseStep) {
        const idx = (y * off.width + x) * 4;
        const alpha = img[idx + 3];
        if (alpha > 130) {
          const r = img[idx];
          const g = img[idx + 1];
          const b = img[idx + 2];
          const dx = x - cx;
          const dy = y - cy;
          const dist = Math.hypot(dx, dy) || 1;
          const angle = Math.atan2(dy, dx);
          const orbR = Math.pow(Math.random(), 0.55) * Math.min(width, height) * 0.055;
          const orbAngle = Math.random() * Math.PI * 2;
          const burstSpeed = 0.55 + Math.random() * 1.45;
          const maxBlast = Math.hypot(width, height) * 0.72 * burstSpeed;
          const burstAngle = orbAngle + (Math.random() - 0.5) * 0.25;

          sampled.push({
            sx: x,
            sy: y,
            ox: Math.cos(orbAngle) * orbR,
            oy: Math.sin(orbAngle) * orbR,
            angle,
            dist,
            spinDir: Math.random() < 0.5 ? 1 : -1,
            swirl: (0.45 + Math.random() * 0.85) * (0.6 + dist / (totalW || 1)),
            bx: Math.cos(burstAngle) * maxBlast,
            by: Math.sin(burstAngle) * maxBlast,
            size: Math.max(1.5, baseStep * (0.42 + Math.random() * 0.28)),
            color: `rgb(${r},${g},${b})`,
            r,
            g,
            b,
            delay: Math.random() * 0.14,
          });
        }
      }
    }

    // Add extra spark embers for a dramatic explosion
    const sparkCount = width < 640 ? 48 : 90;
    for (let i = 0; i < sparkCount; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const isWarm = i % 2 === 0;
      const blast = Math.hypot(width, height) * (0.35 + Math.random() * 0.65);
      sampled.push({
        isSpark: true,
        sx: cx,
        sy: cy,
        ox: 0,
        oy: 0,
        bx: Math.cos(a) * blast,
        by: Math.sin(a) * blast,
        size: 1.6 + Math.random() * 2.6,
        color: isWarm ? 'rgb(255,180,70)' : 'rgb(96,200,255)',
      });
    }

    particles = sampled;
  }

  function finish() {
    if (done) return;
    done = true;
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    document.documentElement.style.overflow = prevHtmlOverflow;
    overlay.remove();
  }

  function onResize() {
    buildScene();
  }

  buildScene();
  window.addEventListener('resize', onResize);

  const startTime = performance.now();
  const safetyTimer = setTimeout(finish, DURATION + 700);

  function frame(now) {
    if (done) return;
    const elapsed = now - startTime;

    if (elapsed >= DURATION) {
      clearTimeout(safetyTimer);
      finish();
      return;
    }

    // Fade out backdrop smoothly after explosion begins
    if (elapsed >= FADE_START) {
      const fadeP = clamp01((elapsed - FADE_START) / (DURATION - FADE_START));
      overlay.style.opacity = String(1 - easeInOutCubic(fadeP));
      overlay.style.pointerEvents = 'none';
    } else {
      overlay.style.opacity = '1';
    }

    // Clear frame with deep obsidian backdrop + subtle chromatic ambient glow
    ctx.clearRect(0, 0, width, height);

    if (elapsed < HOLD_END) {
      // Phase 1: Crisp "Speaker Booker" hold with soft breathing aura
      const p = clamp01(elapsed / HOLD_END);
      const settle = 1 + 0.04 * (1 - easeOutCubic(Math.min(1, p * 2.2)));
      const auraR = Math.max(width, height) * (0.28 + 0.03 * Math.sin(p * Math.PI * 2));

      const aura = ctx.createRadialGradient(cx, cy, 10, cx, cy, auraR);
      aura.addColorStop(0, 'rgba(96, 165, 250, 0.22)');
      aura.addColorStop(0.5, 'rgba(255, 123, 28, 0.14)');
      aura.addColorStop(1, 'rgba(9, 10, 18, 0)');
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(settle, settle);
      ctx.globalAlpha = clamp01(p * 4.5);
      ctx.shadowColor = 'rgba(255, 140, 40, 0.35)';
      ctx.shadowBlur = 28;
      ctx.drawImage(textCanvas, -cx, -cy, width, height);
      ctx.restore();
    } else if (elapsed < CONVERGE_END) {
      // Phase 2: Letters dissolve into particles swirling inward into a glowing ball
      const rawP = clamp01((elapsed - HOLD_END) / (CONVERGE_END - HOLD_END));

      // Fade crisp text quickly as particles take over
      if (rawP < 0.26) {
        ctx.save();
        ctx.globalAlpha = 1 - rawP / 0.26;
        ctx.drawImage(textCanvas, 0, 0, width, height);
        ctx.restore();
      }

      // Soft central core builds up as particles collide
      const coreAlpha = easeInExpo(rawP) * 0.9;
      const coreRadius = Math.min(width, height) * (0.04 + 0.045 * rawP);
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius * 3.8);
      glow.addColorStop(0, `rgba(255, 245, 225, ${coreAlpha})`);
      glow.addColorStop(0.32, `rgba(255, 125, 30, ${coreAlpha * 0.72})`);
      glow.addColorStop(0.65, `rgba(96, 165, 250, ${coreAlpha * 0.4})`);
      glow.addColorStop(1, 'rgba(9, 10, 18, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      const spinAngle = rawP * Math.PI * 1.45;
      for (let i = 0; i < particles.length; i += 1) {
        const pt = particles[i];
        if (pt.isSpark) continue;
        const localP = clamp01((rawP - pt.delay) / (1 - pt.delay));
        const e = easeInOutCubic(localP);

        const targetX = cx + pt.ox * Math.cos(spinAngle) - pt.oy * Math.sin(spinAngle);
        const targetY = cy + pt.ox * Math.sin(spinAngle) + pt.oy * Math.cos(spinAngle);

        // Curved orbital pull-in
        const curl = Math.sin(localP * Math.PI) * pt.swirl * 36 * pt.spinDir;
        const px = pt.sx + (targetX - pt.sx) * e + Math.cos(pt.angle + Math.PI / 2) * curl;
        const py = pt.sy + (targetY - pt.sy) * e + Math.sin(pt.angle + Math.PI / 2) * curl;

        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(px, py, pt.size * (1 - 0.15 * e), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (elapsed < CHARGE_END) {
      // Phase 3: High-energy glowing plasma ball compresses & pulses right before exploding
      const p = clamp01((elapsed - CONVERGE_END) / (CHARGE_END - CONVERGE_END));
      const baseR = Math.min(width, height) * 0.068;
      const pulse = 1 + 0.24 * Math.sin(p * Math.PI * 3) - 0.3 * Math.pow(p, 2);
      const r = Math.max(12, baseR * pulse);

      const halo = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r * 4.5);
      halo.addColorStop(0, 'rgba(255, 255, 255, 1)');
      halo.addColorStop(0.2, 'rgba(251, 191, 36, 0.92)');
      halo.addColorStop(0.45, 'rgba(255, 123, 28, 0.65)');
      halo.addColorStop(0.75, 'rgba(56, 189, 248, 0.28)');
      halo.addColorStop(1, 'rgba(9, 10, 18, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, width, height);

      // Orbiting particle ball
      const spin = p * Math.PI * 3.2;
      for (let i = 0; i < particles.length; i += 1) {
        const pt = particles[i];
        if (pt.isSpark) continue;
        const scale = 0.85 * pulse;
        const rx = (pt.ox * Math.cos(spin) - pt.oy * Math.sin(spin)) * scale;
        const ry = (pt.ox * Math.sin(spin) + pt.oy * Math.cos(spin)) * scale;
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(cx + rx, cy + ry, pt.size * 0.92, 0, Math.PI * 2);
        ctx.fill();
      }

      // Incandescent core sphere
      const core = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.22, r * 0.08, cx, cy, r);
      core.addColorStop(0, '#ffffff');
      core.addColorStop(0.55, '#fde68a');
      core.addColorStop(0.85, '#ff7b1c');
      core.addColorStop(1, 'rgba(167, 139, 250, 0.5)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Phase 4: Explosion shockwave + glowing particle burst revealing the website
      const p = clamp01((elapsed - CHARGE_END) / (DURATION - CHARGE_END));
      const e = easeOutQuart(p);
      const maxR = Math.hypot(width, height) * 0.65;

      // Central flash dissipating rapidly
      if (p < 0.45) {
        const flashA = (1 - p / 0.45) * 0.92;
        const flashR = Math.max(40, maxR * 0.45 * e);
        const flash = ctx.createRadialGradient(cx, cy, 0, cx, cy, flashR);
        flash.addColorStop(0, `rgba(255, 255, 255, ${flashA})`);
        flash.addColorStop(0.35, `rgba(255, 165, 60, ${flashA * 0.65})`);
        flash.addColorStop(0.7, `rgba(56, 189, 248, ${flashA * 0.35})`);
        flash.addColorStop(1, 'rgba(9, 10, 18, 0)');
        ctx.fillStyle = flash;
        ctx.fillRect(0, 0, width, height);
      }

      // Twin expanding shockwave rings
      ctx.save();
      ctx.globalAlpha = Math.max(0, (1 - p) * 0.78);
      ctx.lineWidth = Math.max(1.5, 10 * (1 - p));
      ctx.strokeStyle = 'rgba(255, 160, 60, 0.9)';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(8, maxR * e), 0, Math.PI * 2);
      ctx.stroke();

      ctx.lineWidth = Math.max(1, 5 * (1 - p));
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(4, maxR * easeOutCubic(p) * 0.72), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Outward exploding particles + spark trails
      const pAlpha = Math.max(0, 1 - Math.pow(p, 1.55));
      for (let i = 0; i < particles.length; i += 1) {
        const pt = particles[i];
        const px = cx + pt.ox + pt.bx * e;
        const py = cy + pt.oy + pt.by * e;
        if (px < -40 || px > width + 40 || py < -40 || py > height + 40) continue;

        ctx.globalAlpha = pAlpha;
        if (pt.isSpark) {
          const prevE = easeOutQuart(Math.max(0, p - 0.06));
          const tx = cx + pt.ox + pt.bx * prevE;
          const ty = cy + pt.oy + pt.by * prevE;
          ctx.strokeStyle = pt.color;
          ctx.lineWidth = pt.size * 0.85;
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(px, py);
          ctx.stroke();
        } else {
          ctx.fillStyle = pt.color;
          ctx.beginPath();
          ctx.arc(px, py, pt.size * (0.9 + 0.35 * (1 - p)), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
})();
