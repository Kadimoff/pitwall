// İlan — Canvas 2D renderer («Gecə bağı» estetikası).
// DOM-dan yalnız verilmiş canvas, getComputedStyle və matchMedia işlədir.

import {
  clamp,
  lerp,
  easeOutCubic,
  easeOutBack,
  parseHexRgb,
  createParticlePool,
  createFloatingTextPool,
  createShake,
} from './fx.js';

const DIR_ANGLE = {
  right: 0,
  down: Math.PI * 0.5,
  left: Math.PI,
  up: -Math.PI * 0.5,
};

const COLOR_LUT_SIZE = 64;
const MAX_BULGES = 8;
const DIE_DURATION_MS = 700;
const DIE_DURATION_REDUCED_MS = 450;
const WIN_DURATION_MS = 1400;
const WIN_DURATION_REDUCED_MS = 600;

function readCssVar(name, fallback) {
  if (typeof document === 'undefined' || !document.documentElement) return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

function normalizeAngleDiff(target, current) {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export function createRenderer(canvas, options = {}) {
  const cols = options.cols ?? 20;
  const rows = options.rows ?? 20;
  const reducedMotion =
    typeof options.reducedMotion === 'boolean'
      ? options.reducedMotion
      : (typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
        false;

  const ctx = canvas.getContext('2d');
  const bgCanvas = document.createElement('canvas');
  const bgCtx = bgCanvas.getContext('2d');

  let width = 400;
  let height = 400;
  let dpr = 1;
  let cell = 20;

  // Rənglər və LUT
  const colors = {
    bg: '#060d0a',
    line: '#1d3328',
    accent: '#a3e635',
    head: '#bef264',
    tail: '#0d9488',
    food: '#fbbf24',
    danger: '#f43f5e',
    text: '#e7f5ec',
  };
  const rgbHead = [190, 242, 100];
  const rgbTail = [13, 148, 136];
  const rgbFood = [251, 191, 36];
  const rgbAccent = [163, 230, 53];
  const rgbDanger = [244, 63, 94];
  const rgbText = [231, 245, 236];
  const confettiPalette = [rgbAccent, rgbFood, rgbHead, rgbTail, rgbText];
  const snakeColorLut = new Array(COLOR_LUT_SIZE);

  // Kadrda sıfır obyekt ayrılması üçün əvvəlcədən ayrılmış buferlər
  const maxPoints = cols * rows + 4;
  const points = new Array(maxPoints);
  const segRadii = new Float32Array(maxPoints);
  for (let i = 0; i < maxPoints; i++) {
    points[i] = { x: 0, y: 0 };
  }

  const bulges = new Array(MAX_BULGES);
  for (let i = 0; i < MAX_BULGES; i++) {
    bulges[i] = { active: false, startTime: 0, duration: 550 };
  }

  const particles = createParticlePool(300);
  const texts = createFloatingTextPool();
  const shake = createShake();
  const shakeOffset = { x: 0, y: 0 };

  // Animasiya vəziyyəti
  let lastFrameNow = 0;
  let lastDir = 'right';
  let headAngle = 0;
  let tiltOffset = 0;
  let tiltUntil = 0;

  // Göz qırpma və dil çıxarma
  let nextBlinkAt = 0;
  let blinkEndAt = 0;
  let nextTongueAt = 0;
  let tongueEndAt = 0;

  // Yem doğulması (overshoot)
  let lastFoodX = -1;
  let lastFoodY = -1;
  let foodSpawnAt = -1000;

  // Ölüm / qələbə
  let dieStart = -1;
  let winStart = -1;
  let flashStart = -1;
  let lastStateRef = null;

  function loadTokens() {
    colors.bg = readCssVar('--c-bg', '#060d0a');
    colors.line = readCssVar('--c-line', '#1d3328');
    colors.accent = readCssVar('--c-accent', '#a3e635');
    colors.head = readCssVar('--c-snake-head', '#bef264');
    colors.tail = readCssVar('--c-snake-tail', '#0d9488');
    colors.food = readCssVar('--c-food', '#fbbf24');
    colors.danger = readCssVar('--c-danger', '#f43f5e');
    colors.text = readCssVar('--c-text', '#e7f5ec');

    parseHexRgb(colors.head, rgbHead);
    parseHexRgb(colors.tail, rgbTail);
    parseHexRgb(colors.food, rgbFood);
    parseHexRgb(colors.accent, rgbAccent);
    parseHexRgb(colors.danger, rgbDanger);
    parseHexRgb(colors.text, rgbText);

    for (let i = 0; i < COLOR_LUT_SIZE; i++) {
      const t = i / (COLOR_LUT_SIZE - 1);
      const r = Math.round(lerp(rgbHead[0], rgbTail[0], t));
      const g = Math.round(lerp(rgbHead[1], rgbTail[1], t));
      const b = Math.round(lerp(rgbHead[2], rgbTail[2], t));
      snakeColorLut[i] = `rgb(${r},${g},${b})`;
    }
  }

  function rebuildBackground() {
    bgCanvas.width = Math.max(1, Math.round(width * dpr));
    bgCanvas.height = Math.max(1, Math.round(height * dpr));
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    bgCtx.fillStyle = colors.bg;
    bgCtx.fillRect(0, 0, width, height);

    // Sakit ızgara
    bgCtx.strokeStyle = colors.line;
    bgCtx.globalAlpha = 0.35;
    bgCtx.lineWidth = 1;
    bgCtx.beginPath();
    for (let i = 1; i < cols; i++) {
      const x = Math.round(i * cell) + 0.5;
      bgCtx.moveTo(x, 0);
      bgCtx.lineTo(x, height);
    }
    for (let j = 1; j < rows; j++) {
      const y = Math.round(j * cell) + 0.5;
      bgCtx.moveTo(0, y);
      bgCtx.lineTo(width, y);
    }
    bgCtx.stroke();
    bgCtx.globalAlpha = 1;

    // Kənarlarda yüngül vinyet
    const cx = width * 0.5;
    const cy = height * 0.5;
    const outerR = Math.hypot(cx, cy);
    const vig = bgCtx.createRadialGradient(cx, cy, outerR * 0.45, cx, cy, outerR);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.42)');
    bgCtx.fillStyle = vig;
    bgCtx.fillRect(0, 0, width, height);
  }

  function resize() {
    loadTokens();
    const rect = canvas.getBoundingClientRect();
    const w = rect.width > 0 ? rect.width : canvas.clientWidth || 400;
    const h = rect.height > 0 ? rect.height : canvas.clientHeight || w;
    dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    width = w;
    height = h;
    cell = Math.min(width / cols, height / rows);

    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rebuildBackground();
  }

  function resetEffects() {
    particles.clear();
    texts.clear();
    shake.reset();
    dieStart = -1;
    winStart = -1;
    flashStart = -1;
    for (let i = 0; i < MAX_BULGES; i++) bulges[i].active = false;
  }

  function spawnBulge(now) {
    for (let i = 0; i < MAX_BULGES; i++) {
      if (!bulges[i].active) {
        bulges[i].active = true;
        bulges[i].startTime = now;
        bulges[i].duration = 560;
        return;
      }
    }
    bulges[0].active = true;
    bulges[0].startTime = now;
  }

  function emit(event) {
    if (!event || !event.type) return;
    const now = lastFrameNow > 0 ? lastFrameNow : performance.now();

    switch (event.type) {
      case 'start':
      case 'restart':
        resetEffects();
        break;

      case 'turn':
        if (!reducedMotion) {
          tiltUntil = now + 170;
          if (tiltOffset === 0) tiltOffset = 0.24;
        }
        break;

      case 'eat': {
        if (reducedMotion) break;
        const ax = event.at ? (event.at.x + 0.5) * cell : width * 0.5;
        const ay = event.at ? (event.at.y + 0.5) * cell : height * 0.5;
        particles.spawnBurst(ax, ay, 18, rgbFood, {
          speedMin: 40,
          speedMax: 150,
          sizeMin: 2,
          sizeMax: 4.5,
          lifeMin: 0.3,
          lifeMax: 0.6,
          gravity: 70,
        });
        particles.spawnBurst(ax, ay, 6, rgbText, {
          speedMin: 20,
          speedMax: 85,
          sizeMin: 1.5,
          sizeMax: 3,
          lifeMin: 0.2,
          lifeMax: 0.45,
          gravity: 30,
        });
        texts.spawn(ax, ay - cell * 0.25, '+1', rgbFood, 0.72);
        spawnBulge(now);
        break;
      }

      case 'die': {
        dieStart = now;
        winStart = -1;
        if (!reducedMotion) {
          flashStart = now;
          shake.trigger(Math.max(5, cell * 0.32), 380, now);
          const ax = event.at ? (event.at.x + 0.5) * cell : width * 0.5;
          const ay = event.at ? (event.at.y + 0.5) * cell : height * 0.5;
          particles.spawnBurst(
            clamp(ax, 0, width),
            clamp(ay, 0, height),
            24,
            rgbDanger,
            {
              speedMin: 45,
              speedMax: 180,
              sizeMin: 2,
              sizeMax: 5,
              lifeMin: 0.35,
              lifeMax: 0.7,
              gravity: 120,
            }
          );
        }
        break;
      }

      case 'win': {
        winStart = now;
        dieStart = -1;
        if (!reducedMotion) {
          particles.spawnConfetti(width * 0.5, height * 0.35, 85, confettiPalette, width * 0.75);
        }
        break;
      }

      case 'pause':
      case 'resume':
      default:
        break;
    }
  }

  function busy() {
    const now = lastFrameNow > 0 ? lastFrameNow : performance.now();
    if (dieStart >= 0) {
      const dur = reducedMotion ? DIE_DURATION_REDUCED_MS : DIE_DURATION_MS;
      if (now - dieStart < dur) return true;
    }
    if (winStart >= 0) {
      const dur = reducedMotion ? WIN_DURATION_REDUCED_MS : WIN_DURATION_MS;
      if (now - winStart < dur) return true;
    }
    return false;
  }

  function buildSnakePoints(prev, curr, alpha) {
    const cSnake = curr.snake;
    const cLen = cSnake.length;
    if (cLen === 0) return 0;

    const pSnake = prev && prev.snake && prev.snake.length > 0 ? prev.snake : cSnake;
    const pLen = pSnake.length;
    const canInterpolate =
      prev &&
      prev !== curr &&
      curr.status !== 'over' &&
      curr.status !== 'ready' &&
      cLen >= pLen &&
      cLen <= pLen + 1 &&
      (cSnake[0].x !== pSnake[0].x || cSnake[0].y !== pSnake[0].y);

    if (!canInterpolate) {
      for (let i = 0; i < cLen; i++) {
        points[i].x = (cSnake[i].x + 0.5) * cell;
        points[i].y = (cSnake[i].y + 0.5) * cell;
      }
      return cLen;
    }

    const a = clamp(alpha, 0, 1);
    const ate = cLen > pLen;

    // Baş: prev[0] -> curr[0]
    points[0].x = (lerp(pSnake[0].x, cSnake[0].x, a) + 0.5) * cell;
    points[0].y = (lerp(pSnake[0].y, cSnake[0].y, a) + 0.5) * cell;

    if (ate) {
      // Yedikdə quyruq çəkilmir, bütün köhnə seqmentlər yerində qalır
      for (let i = 1; i < cLen; i++) {
        points[i].x = (cSnake[i].x + 0.5) * cell;
        points[i].y = (cSnake[i].y + 0.5) * cell;
      }
      return cLen;
    }

    // Normal hərəkət: ara döngələr pSnake[0..pLen-2] yerindədir, quyruq pLen-1 -> pLen-2 yığılır
    for (let i = 1; i < cLen; i++) {
      points[i].x = (cSnake[i].x + 0.5) * cell;
      points[i].y = (cSnake[i].y + 0.5) * cell;
    }
    const tailIdx = cLen;
    // Quyruq pSnake[pLen-1]-dən cSnake[cLen-1]-ə (yəni pSnake[pLen-2]) çəkilir
    points[tailIdx].x = (lerp(pSnake[pLen - 1].x, cSnake[cLen - 1].x, a) + 0.5) * cell;
    points[tailIdx].y = (lerp(pSnake[pLen - 1].y, cSnake[cLen - 1].y, a) + 0.5) * cell;
    return cLen + 1;
  }

  function drawFood(food, now) {
    if (!food) return;
    const fx = (food.x + 0.5) * cell;
    const fy = (food.y + 0.5) * cell;

    if (food.x !== lastFoodX || food.y !== lastFoodY) {
      lastFoodX = food.x;
      lastFoodY = food.y;
      foodSpawnAt = now;
    }

    let spawnScale = 1;
    if (!reducedMotion && foodSpawnAt >= 0) {
      const elapsed = now - foodSpawnAt;
      if (elapsed < 360) {
        spawnScale = Math.max(0, easeOutBack(elapsed / 360));
      }
    }

    const pulse = reducedMotion ? 1 : 1 + 0.08 * Math.sin(now * 0.0055);
    const baseR = cell * 0.34 * spawnScale * pulse;
    if (baseR <= 0.2) return;

    // Parıltı haləsi (shadowBlur-suz, sürətli radial gradient)
    const glowR = baseR * 2.2;
    const glow = ctx.createRadialGradient(fx, fy, baseR * 0.2, fx, fy, glowR);
    glow.addColorStop(0, `rgba(${rgbFood[0]},${rgbFood[1]},${rgbFood[2]},0.42)`);
    glow.addColorStop(1, `rgba(${rgbFood[0]},${rgbFood[1]},${rgbFood[2]},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(fx, fy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Kəhrəba meyvə
    ctx.fillStyle = colors.food;
    ctx.beginPath();
    ctx.arc(fx, fy, baseR, 0, Math.PI * 2);
    ctx.fill();

    // Parıltı nöqtəsi
    ctx.fillStyle = 'rgba(255, 250, 220, 0.72)';
    ctx.beginPath();
    ctx.arc(fx - baseR * 0.28, fy - baseR * 0.28, baseR * 0.26, 0, Math.PI * 2);
    ctx.fill();
  }

  function updateTimersAndHead(curr, now, dtSec) {
    if (curr.dir !== lastDir) {
      const prevAngle = DIR_ANGLE[lastDir] ?? 0;
      const nextAngle = DIR_ANGLE[curr.dir] ?? 0;
      const diff = normalizeAngleDiff(nextAngle, prevAngle);
      if (!reducedMotion && Math.abs(diff) > 0.1) {
        tiltOffset = diff > 0 ? 0.28 : -0.28;
        tiltUntil = now + 180;
      }
      lastDir = curr.dir;
    }

    const targetAngle = DIR_ANGLE[curr.dir] ?? 0;
    const angleDiff = normalizeAngleDiff(targetAngle, headAngle);
    headAngle += angleDiff * Math.min(1, dtSec * 22);

    if (now >= tiltUntil) {
      tiltOffset *= Math.pow(0.85, dtSec * 60);
      if (Math.abs(tiltOffset) < 0.005) tiltOffset = 0;
    }

    if (nextBlinkAt === 0) {
      nextBlinkAt = now + 3000 + Math.random() * 3000;
      nextTongueAt = now + 1500 + Math.random() * 2200;
    }
    if (now >= nextBlinkAt) {
      blinkEndAt = now + 140;
      nextBlinkAt = now + 3000 + Math.random() * 3000;
    }
    if (now >= nextTongueAt) {
      tongueEndAt = now + 260;
      nextTongueAt = now + 1800 + Math.random() * 2400;
    }
  }

  function drawHeadDetails(hx, hy, headR, now, alphaFade) {
    if (alphaFade <= 0.05) return;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(headAngle + tiltOffset);
    ctx.globalAlpha = alphaFade;

    // Dil (vaxtaşırı çıxıb gedir)
    if (!reducedMotion && now < tongueEndAt) {
      const t = 1 - (tongueEndAt - now) / 260;
      const extend = Math.sin(t * Math.PI) * headR * 0.95;
      if (extend > 1) {
        ctx.strokeStyle = colors.danger;
        ctx.lineWidth = Math.max(1.2, headR * 0.14);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(headR * 0.75, 0);
        ctx.lineTo(headR * 0.75 + extend, 0);
        ctx.lineTo(headR * 0.75 + extend + headR * 0.24, -headR * 0.22);
        ctx.moveTo(headR * 0.75 + extend, 0);
        ctx.lineTo(headR * 0.75 + extend + headR * 0.24, headR * 0.22);
        ctx.stroke();
      }
    }

    // Gözlər
    const eyeX = headR * 0.34;
    const eyeY = headR * 0.44;
    const eyeR = Math.max(1.6, headR * 0.24);
    const isBlinking = !reducedMotion && now < blinkEndAt;

    ctx.fillStyle = colors.bg;
    if (isBlinking) {
      ctx.lineWidth = Math.max(1.3, eyeR * 0.5);
      ctx.strokeStyle = colors.bg;
      ctx.beginPath();
      ctx.moveTo(eyeX - eyeR * 0.7, -eyeY);
      ctx.lineTo(eyeX + eyeR * 0.7, -eyeY);
      ctx.moveTo(eyeX - eyeR * 0.7, eyeY);
      ctx.lineTo(eyeX + eyeR * 0.7, eyeY);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(eyeX, -eyeY, eyeR, 0, Math.PI * 2);
      ctx.arc(eyeX, eyeY, eyeR, 0, Math.PI * 2);
      ctx.fill();

      // Göz bəbəyi parıltısı
      ctx.fillStyle = colors.text;
      const glintR = Math.max(0.7, eyeR * 0.34);
      ctx.beginPath();
      ctx.arc(eyeX + eyeR * 0.28, -eyeY - eyeR * 0.24, glintR, 0, Math.PI * 2);
      ctx.arc(eyeX + eyeR * 0.28, eyeY - eyeR * 0.24, glintR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawSnake(count, now) {
    if (count < 2) return;

    const headR = cell * 0.42;
    const tailR = cell * 0.19;

    const isDying = dieStart >= 0;
    const dieDur = reducedMotion ? DIE_DURATION_REDUCED_MS : DIE_DURATION_MS;
    const dieProgress = isDying ? clamp((now - dieStart) / dieDur, 0, 1) : 0;

    const isWinning = winStart >= 0;
    const winDur = reducedMotion ? WIN_DURATION_REDUCED_MS : WIN_DURATION_MS;
    const winProgress = isWinning ? clamp((now - winStart) / winDur, 0, 1) : 0;

    // Hər nöqtə üçün radius (incəlmə + şişkinlik dalğası)
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      let r = lerp(headR, tailR, Math.pow(t, 0.85));

      if (!reducedMotion) {
        for (let b = 0; b < MAX_BULGES; b++) {
          const bulge = bulges[b];
          if (!bulge.active) continue;
          const bt = (now - bulge.startTime) / bulge.duration;
          if (bt >= 1) {
            bulge.active = false;
            continue;
          }
          const dist = Math.abs(t - bt);
          if (dist < 0.16) {
            const bump = Math.cos((dist / 0.16) * Math.PI * 0.5);
            r += cell * 0.15 * bump * (1 - bt * 0.35);
          }
        }
      }
      segRadii[i] = r;
    }

    // Quyruqdan başa doğru kəsilməz alt-hissələrlə çəkim (pilləsiz en və rəng keçidi)
    const SUBDIV = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    let prevAlpha = 1;
    let prevStroke = '';

    for (let i = count - 2; i >= 0; i--) {
      const p0x = points[i].x;
      const p0y = points[i].y;
      const p1x = points[i + 1].x;
      const p1y = points[i + 1].y;
      const r0 = segRadii[i];
      const r1 = segRadii[i + 1];
      const t0 = i / (count - 1);
      const t1 = (i + 1) / (count - 1);
      const scatterAng = (i * 2.39996) % (Math.PI * 2);
      const cosAng = Math.cos(scatterAng);
      const sinAng = Math.sin(scatterAng);

      for (let s = SUBDIV - 1; s >= 0; s--) {
        const uA = s / SUBDIV;
        const uB = (s + 1) / SUBDIV;
        const uMid = (uA + uB) * 0.5;

        let ax = lerp(p0x, p1x, uA);
        let ay = lerp(p0y, p1y, uA);
        let bx = lerp(p0x, p1x, uB);
        let by = lerp(p0y, p1y, uB);
        let rSub = lerp(r0, r1, uMid);
        const tSub = lerp(t0, t1, uMid);
        let segAlpha = 1;

        if (isDying) {
          if (reducedMotion) {
            segAlpha = 1 - dieProgress;
          } else {
            const stagger = tSub * 0.45;
            const localP = clamp((dieProgress - stagger) / 0.55, 0, 1);
            if (localP >= 1) continue;
            const scatter = easeOutCubic(localP) * cell * 0.7;
            const dx = cosAng * scatter;
            const dy = sinAng * scatter;
            ax += dx;
            ay += dy;
            bx += dx;
            by += dy;
            rSub *= 1 - localP * 0.7;
            segAlpha = 1 - localP;
          }
        }

        if (segAlpha <= 0.01 || rSub <= 0.2) continue;

        let strokeColor;
        if (isWinning && !reducedMotion) {
          const wavePos = ((winProgress * 2.4) % 1.4) - 0.2;
          const dWave = Math.abs(tSub - wavePos);
          if (dWave < 0.18) {
            const blend = 1 - dWave / 0.18;
            const rr = Math.round(lerp(rgbHead[0], rgbFood[0], blend));
            const gg = Math.round(lerp(rgbHead[1], rgbFood[1], blend));
            const bb = Math.round(lerp(rgbHead[2], rgbFood[2], blend));
            strokeColor = `rgb(${rr},${gg},${bb})`;
          } else {
            const lutIdx = Math.min(COLOR_LUT_SIZE - 1, Math.floor(tSub * (COLOR_LUT_SIZE - 1)));
            strokeColor = snakeColorLut[lutIdx];
          }
        } else {
          const lutIdx = Math.min(COLOR_LUT_SIZE - 1, Math.floor(tSub * (COLOR_LUT_SIZE - 1)));
          strokeColor = snakeColorLut[lutIdx];
        }

        if (segAlpha !== prevAlpha) {
          ctx.globalAlpha = segAlpha;
          prevAlpha = segAlpha;
        }
        if (strokeColor !== prevStroke) {
          ctx.strokeStyle = strokeColor;
          prevStroke = strokeColor;
        }
        ctx.lineWidth = rSub * 2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;

    // Başın ətrafında yüngül işıq və gözlər/dil
    let headAlpha = 1;
    let hx = points[0].x;
    let hy = points[0].y;
    if (isDying) {
      if (reducedMotion) {
        headAlpha = 1 - dieProgress;
      } else {
        const localP = clamp(dieProgress / 0.55, 0, 1);
        headAlpha = 1 - localP;
        const scatter = easeOutCubic(localP) * cell * 0.7;
        hx += scatter;
      }
    }
    drawHeadDetails(hx, hy, segRadii[0], now, headAlpha);
  }

  function frame(prev, curr, alpha, now) {
    const tNow = typeof now === 'number' ? now : performance.now();
    const dtSec = lastFrameNow > 0 ? clamp((tNow - lastFrameNow) / 1000, 0, 0.05) : 1 / 60;
    lastFrameNow = tNow;

    if (curr && curr !== lastStateRef) {
      if (curr.status === 'ready' && lastStateRef && lastStateRef.status !== 'ready') {
        resetEffects();
      }
      lastStateRef = curr;
    }

    // Silkələnmə
    if (!reducedMotion) {
      shake.sample(tNow, shakeOffset);
    } else {
      shakeOffset.x = 0;
      shakeOffset.y = 0;
    }

    ctx.save();
    ctx.drawImage(bgCanvas, 0, 0, width, height);

    if (shakeOffset.x !== 0 || shakeOffset.y !== 0) {
      ctx.translate(shakeOffset.x, shakeOffset.y);
    }

    if (curr) {
      updateTimersAndHead(curr, tNow, dtSec);
      drawFood(curr.food, tNow);
      const count = buildSnakePoints(prev, curr, alpha);
      drawSnake(count, tNow);
    }

    if (!reducedMotion) {
      particles.updateAndDraw(ctx, dtSec);
      texts.updateAndDraw(ctx, dtSec, Math.max(12, Math.round(cell * 0.62)));
    }

    ctx.restore();

    // Ölüm qırmızı işığı
    if (!reducedMotion && flashStart >= 0) {
      const elapsed = tNow - flashStart;
      if (elapsed < 380) {
        const flashAlpha = 0.28 * (1 - elapsed / 380);
        ctx.fillStyle = `rgba(${rgbDanger[0]},${rgbDanger[1]},${rgbDanger[2]},${flashAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);
      } else {
        flashStart = -1;
      }
    }
  }

  resize();

  return {
    resize,
    frame,
    emit,
    busy,
  };
}
