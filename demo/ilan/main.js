import { createGame, turn, step, togglePause, tickMs } from './logic.js';
import { createUI } from './ui.js';
import { createRenderer } from './render.js';
import { diffEvents } from './events.js';

const GRID_SIZE = 20;
const BEST_KEY = 'ilan.best';

const canvas = document.getElementById('board');
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

let currState = createGame({ width: GRID_SIZE, height: GRID_SIZE });
let prevState = currState;
let best = loadBest();
let isNewBest = false;
let pendingEndOverlay = false;

let acc = 0;
let lastTime = null;

function loadBest() {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    const parsed = Number.parseInt(raw ?? '0', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveBest(value) {
  try {
    localStorage.setItem(BEST_KEY, String(value));
  } catch {
    // Yaddaş əlçatan deyilsə səssiz keç.
  }
}

const renderer = createRenderer(canvas, {
  cols: GRID_SIZE,
  rows: GRID_SIZE,
  reducedMotion,
});

const ui = createUI({
  reducedMotion,
  onTurn(dir) {
    const wasReady = currState.status === 'ready';
    const next = turn(currState, dir);
    if (next === currState) return;
    applyTransition(currState, next);
    if (wasReady) {
      prevState = currState;
      acc = 0;
      lastTime = null;
    }
    currState = next;
    if (wasReady) {
      ui.update(currState, { best, isNewBest });
    }
  },
  onPause() {
    const next = togglePause(currState);
    if (next === currState) return;
    applyTransition(currState, next);
    currState = next;
    lastTime = null;
    ui.update(currState, { best, isNewBest });
  },
  onRestart() {
    acc = 0;
    lastTime = null;
    isNewBest = false;
    pendingEndOverlay = false;
    currState = createGame({ width: GRID_SIZE, height: GRID_SIZE });
    prevState = currState;
    renderer.emit({ type: 'restart' });
    ui.update(currState, { best, isNewBest });
  },
});

function applyTransition(prev, next) {
  const events = diffEvents(prev, next);
  for (const ev of events) {
    renderer.emit(ev);
    if (ev.type === 'eat' || ev.type === 'die' || ev.type === 'win') {
      ui.pulse(ev.type);
    }
  }

  if (next.score > best) {
    best = next.score;
    saveBest(best);
    if (!isNewBest) {
      isNewBest = true;
      ui.pulse('newBest');
    }
  }

  if (prev.status !== next.status && (next.status === 'over' || next.status === 'won')) {
    pendingEndOverlay = true;
  }
}

function tick(now) {
  const dt = lastTime === null ? 0 : Math.min(now - lastTime, 100);
  lastTime = now;

  if (currState.status === 'playing') {
    acc += dt;
    while (currState.status === 'playing') {
      const stepDuration = tickMs(currState.score);
      if (acc < stepDuration) break;
      acc -= stepDuration;
      const next = step(currState);
      applyTransition(currState, next);
      prevState = currState;
      currState = next;
      if (currState.status !== 'over' && currState.status !== 'won') {
        ui.update(currState, { best, isNewBest });
      }
    }
  }

  if (pendingEndOverlay && !renderer.busy()) {
    pendingEndOverlay = false;
    ui.update(currState, { best, isNewBest });
  }

  const stepDuration = tickMs(currState.score);
  const alpha =
    currState.status === 'playing' || currState.status === 'paused'
      ? Math.min(1, acc / stepDuration)
      : 1;

  renderer.frame(prevState, currState, alpha, now);
  requestAnimationFrame(tick);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && currState.status === 'playing') {
    const next = togglePause(currState);
    if (next !== currState) {
      applyTransition(currState, next);
      currState = next;
      lastTime = null;
      ui.update(currState, { best, isNewBest });
    }
  }
});

if (typeof ResizeObserver !== 'undefined') {
  const observer = new ResizeObserver(() => renderer.resize());
  observer.observe(canvas);
} else {
  window.addEventListener('resize', () => renderer.resize());
}

ui.update(currState, { best, isNewBest });
requestAnimationFrame(tick);
