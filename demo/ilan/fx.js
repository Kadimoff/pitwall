// Effektlər və köməkçilər: hissəcik hovuzu (pool), uçan mətn, silkələnmə, easing.
// DOM-a toxunmur, kadr başına sıfır obyekt ayrılması (zero-GC) üçün sabit hovuzlar işlədir.

export const MAX_PARTICLES = 300;
const MAX_TEXTS = 16;

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function easeOutCubic(t) {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

/** Yaylı (overshoot) çıxış: yeni yemin böyüyərək görünməsi üçün. */
export function easeOutBack(t) {
  const x = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = x - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

export function easeInOutQuad(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) ** 2) / 2;
}

/**
 * Hex rəngi (#rgb və ya #rrggbb) [r, g, b] massivinə çevirir.
 * @param {string} hex
 * @param {number[]} [out]
 * @returns {number[]}
 */
export function parseHexRgb(hex, out = [0, 0, 0]) {
  const clean = hex.trim();
  if (clean[0] === '#') {
    if (clean.length === 4) {
      out[0] = parseInt(clean[1] + clean[1], 16) || 0;
      out[1] = parseInt(clean[2] + clean[2], 16) || 0;
      out[2] = parseInt(clean[3] + clean[3], 16) || 0;
      return out;
    }
    if (clean.length >= 7) {
      out[0] = parseInt(clean.slice(1, 3), 16) || 0;
      out[1] = parseInt(clean.slice(3, 5), 16) || 0;
      out[2] = parseInt(clean.slice(5, 7), 16) || 0;
      return out;
    }
  }
  const m = clean.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
  if (m) {
    out[0] = Number(m[1]) || 0;
    out[1] = Number(m[2]) || 0;
    out[2] = Number(m[3]) || 0;
  }
  return out;
}

export function createParticlePool(capacity = MAX_PARTICLES) {
  const cap = Math.min(capacity, MAX_PARTICLES);
  const pool = new Array(cap);
  for (let i = 0; i < cap; i++) {
    pool[i] = {
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 1,
      size: 2,
      r: 255,
      g: 255,
      b: 255,
      gravity: 0,
      drag: 0.94,
      shape: 0, // 0: dairə, 1: konfetti düzbucaqlısı
      rot: 0,
      vrot: 0,
    };
  }

  let cursor = 0;

  function alloc() {
    for (let i = 0; i < cap; i++) {
      const idx = (cursor + i) % cap;
      if (!pool[idx].active) {
        cursor = (idx + 1) % cap;
        return pool[idx];
      }
    }
    // Hovuz doludursa ən köhnə/az ömürlü hissəciyi əvəz et ki, say həmişə <= cap qalsın.
    let bestIdx = 0;
    let minLife = pool[0].life;
    for (let i = 1; i < cap; i++) {
      if (pool[i].life < minLife) {
        minLife = pool[i].life;
        bestIdx = i;
      }
    }
    return pool[bestIdx];
  }

  function spawnBurst(x, y, count, rgb, opts = {}) {
    const speedMin = opts.speedMin ?? 35;
    const speedMax = opts.speedMax ?? 140;
    const sizeMin = opts.sizeMin ?? 2;
    const sizeMax = opts.sizeMax ?? 4.5;
    const lifeMin = opts.lifeMin ?? 0.32;
    const lifeMax = opts.lifeMax ?? 0.65;
    const gravity = opts.gravity ?? 80;
    const drag = opts.drag ?? 0.92;
    const shape = opts.shape ?? 0;

    for (let i = 0; i < count; i++) {
      const p = alloc();
      const angle = Math.random() * Math.PI * 2;
      const speed = lerp(speedMin, speedMax, Math.random());
      p.active = true;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.maxLife = lerp(lifeMin, lifeMax, Math.random());
      p.life = p.maxLife;
      p.size = lerp(sizeMin, sizeMax, Math.random());
      p.r = rgb[0];
      p.g = rgb[1];
      p.b = rgb[2];
      p.gravity = gravity;
      p.drag = drag;
      p.shape = shape;
      p.rot = Math.random() * Math.PI * 2;
      p.vrot = (Math.random() - 0.5) * 10;
    }
  }

  function spawnConfetti(x, y, count, palette, spreadX = 120) {
    for (let i = 0; i < count; i++) {
      const p = alloc();
      const rgb = palette[i % palette.length];
      p.active = true;
      p.x = x + (Math.random() - 0.5) * spreadX;
      p.y = y + (Math.random() - 0.5) * 20;
      p.vx = (Math.random() - 0.5) * 180;
      p.vy = -lerp(90, 240, Math.random());
      p.maxLife = lerp(0.9, 1.5, Math.random());
      p.life = p.maxLife;
      p.size = lerp(3.5, 6.5, Math.random());
      p.r = rgb[0];
      p.g = rgb[1];
      p.b = rgb[2];
      p.gravity = 240;
      p.drag = 0.97;
      p.shape = 1;
      p.rot = Math.random() * Math.PI * 2;
      p.vrot = (Math.random() - 0.5) * 12;
    }
  }

  function updateAndDraw(ctx, dtSec) {
    const dt = clamp(dtSec, 0, 0.05);
    const dragPow = dt * 60;
    for (let i = 0; i < cap; i++) {
      const p = pool[i];
      if (!p.active) continue;

      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        continue;
      }

      const factor = Math.pow(p.drag, dragPow);
      p.vx *= factor;
      p.vy = p.vy * factor + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;

      const t = clamp(p.life / p.maxLife, 0, 1);
      const alpha = t < 0.35 ? t / 0.35 : 1;

      ctx.fillStyle = `rgba(${p.r},${p.g},${p.b},${alpha.toFixed(3)})`;
      if (p.shape === 1) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        const w = p.size;
        const h = p.size * 0.55;
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.restore();
      } else {
        const radius = p.size * (0.4 + 0.6 * t);
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function activeCount() {
    let n = 0;
    for (let i = 0; i < cap; i++) {
      if (pool[i].active) n++;
    }
    return n;
  }

  function clear() {
    for (let i = 0; i < cap; i++) pool[i].active = false;
  }

  return { spawnBurst, spawnConfetti, updateAndDraw, activeCount, clear };
}

export function createFloatingTextPool() {
  const pool = new Array(MAX_TEXTS);
  for (let i = 0; i < MAX_TEXTS; i++) {
    pool[i] = {
      active: false,
      x: 0,
      y: 0,
      vy: -36,
      life: 0,
      maxLife: 0.75,
      text: '',
      r: 251,
      g: 191,
      b: 36,
    };
  }

  let cursor = 0;

  function spawn(x, y, text, rgb, maxLife = 0.75) {
    let slot = null;
    for (let i = 0; i < MAX_TEXTS; i++) {
      const idx = (cursor + i) % MAX_TEXTS;
      if (!pool[idx].active) {
        cursor = (idx + 1) % MAX_TEXTS;
        slot = pool[idx];
        break;
      }
    }
    if (!slot) slot = pool[cursor];
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.vy = -42;
    slot.life = maxLife;
    slot.maxLife = maxLife;
    slot.text = text;
    slot.r = rgb[0];
    slot.g = rgb[1];
    slot.b = rgb[2];
  }

  function updateAndDraw(ctx, dtSec, fontPx = 14) {
    const dt = clamp(dtSec, 0, 0.05);
    let styled = false;
    for (let i = 0; i < MAX_TEXTS; i++) {
      const item = pool[i];
      if (!item.active) continue;

      item.life -= dt;
      if (item.life <= 0) {
        item.active = false;
        continue;
      }

      item.y += item.vy * dt;
      item.vy *= 0.96;

      if (!styled) {
        ctx.font = `700 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        styled = true;
      }
      const alpha = easeOutCubic(item.life / item.maxLife);
      ctx.fillStyle = `rgba(${item.r},${item.g},${item.b},${alpha.toFixed(3)})`;
      ctx.fillText(item.text, item.x, item.y);
    }
  }

  function clear() {
    for (let i = 0; i < MAX_TEXTS; i++) pool[i].active = false;
  }

  return { spawn, updateAndDraw, clear };
}

export function createShake() {
  let startTime = 0;
  let duration = 0;
  let intensity = 0;

  function trigger(amount, durationMs, now) {
    intensity = amount;
    duration = durationMs;
    startTime = now;
  }

  function sample(now, out) {
    if (duration <= 0 || now - startTime >= duration) {
      out.x = 0;
      out.y = 0;
      return;
    }
    const elapsed = now - startTime;
    const progress = elapsed / duration;
    const decay = (1 - progress) * (1 - progress);
    const amp = intensity * decay;
    out.x = Math.sin(elapsed * 0.14) * amp + Math.cos(elapsed * 0.29) * amp * 0.45;
    out.y = Math.cos(elapsed * 0.19) * amp + Math.sin(elapsed * 0.37) * amp * 0.45;
  }

  function reset() {
    duration = 0;
    intensity = 0;
  }

  return { trigger, sample, reset };
}
