import { createGame, turn, step, togglePause, DIRS } from './logic.js';
import { createRenderer } from './render.js';

const GRID = 20;
const DIR_NAMES = ['up', 'right', 'down', 'left'];
const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

const canvas = document.getElementById('lab-canvas');
const scoreEl = document.getElementById('lab-score');
const statusEl = document.getElementById('lab-status');
const busyEl = document.getElementById('lab-busy');
const speedSlider = document.getElementById('speed-slider');
const speedLabel = document.getElementById('speed-label');
const reducedToggle = document.getElementById('reduced-motion');
const btnEat = document.getElementById('btn-eat');
const btnTurn = document.getElementById('btn-turn');
const btnDieWall = document.getElementById('btn-die-wall');
const btnDieSelf = document.getElementById('btn-die-self');
const btnWin = document.getElementById('btn-win');
const btnPause = document.getElementById('btn-pause');

let stepMs = Number(speedSlider.value) || 130;
let renderer = createRenderer(canvas, {
  cols: GRID,
  rows: GRID,
  reducedMotion: reducedToggle.checked,
});

let prevState = null;
let currState = null;
let lastStepAt = performance.now();
let waitingToRestart = false;

function initGame() {
  const fresh = createGame({ width: GRID, height: GRID });
  currState = turn(fresh, fresh.dir);
  prevState = currState;
  lastStepAt = performance.now();
  waitingToRestart = false;
  renderer.emit({ type: 'start' });
}

function isSafeCell(state, x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return false;
  const body = state.snake;
  for (let i = 0; i < body.length - 1; i++) {
    if (body[i].x === x && body[i].y === y) return false;
  }
  return true;
}

function pickAutoTurn(state) {
  if (state.status !== 'playing' || state.queue.length > 0) return state;
  const head = state.snake[0];
  const food = state.food;
  let bestDir = null;
  let bestScore = Infinity;

  for (const dir of DIR_NAMES) {
    if (dir === OPPOSITE[state.dir]) continue;
    const d = DIRS[dir];
    const nx = head.x + d.x;
    const ny = head.y + d.y;
    if (!isSafeCell(state, nx, ny)) continue;

    let dist = food ? Math.abs(nx - food.x) + Math.abs(ny - food.y) : 0;
    if (dir !== state.dir) dist += 0.15;
    if (dist < bestScore) {
      bestScore = dist;
      bestDir = dir;
    }
  }

  if (bestDir && bestDir !== state.dir) {
    renderer.emit({ type: 'turn' });
    return turn(state, bestDir);
  }
  return state;
}

function advanceStep(now) {
  if (currState.status !== 'playing') return;

  const prepared = pickAutoTurn(currState);
  const next = step(prepared);
  prevState = prepared;
  currState = next;
  lastStepAt = now;

  if (next.status === 'over') {
    const move = DIRS[next.dir];
    const head = next.snake[0];
    const hitX = head.x + move.x;
    const hitY = head.y + move.y;
    const isWall = hitX < 0 || hitY < 0 || hitX >= next.width || hitY >= next.height;
    renderer.emit({
      type: 'die',
      at: { x: hitX, y: hitY },
      cause: isWall ? 'wall' : 'self',
    });
    waitingToRestart = true;
  } else if (next.status === 'won') {
    renderer.emit({ type: 'win' });
    waitingToRestart = true;
  } else if (next.score > prevState.score) {
    renderer.emit({
      type: 'eat',
      at: prevState.food ?? next.snake[0],
      score: next.score,
    });
  }
}

function syncMeta() {
  scoreEl.textContent = String(currState.score);
  statusEl.textContent = currState.status;
  busyEl.textContent = String(renderer.busy());
  btnPause.textContent = currState.status === 'paused' ? 'Davam' : 'Fasilə';
}

function tick(now) {
  if (waitingToRestart && !renderer.busy()) {
    initGame();
  }

  if (currState.status === 'playing' && now - lastStepAt >= stepMs) {
    advanceStep(now);
  }

  const alpha =
    currState.status === 'playing'
      ? Math.min(1, Math.max(0, (now - lastStepAt) / stepMs))
      : 1;

  renderer.frame(prevState, currState, alpha, now);
  syncMeta();
  requestAnimationFrame(tick);
}

// Düymələr və nəzarətlər
btnEat.addEventListener('click', () => {
  if (currState.status !== 'playing') initGame();
  const head = currState.snake[0];
  const d = DIRS[currState.dir];
  const target = {
    x: Math.max(0, Math.min(GRID - 1, head.x + d.x)),
    y: Math.max(0, Math.min(GRID - 1, head.y + d.y)),
  };
  const forced = { ...currState, food: target };
  const next = step(forced);
  if (next.score > currState.score) {
    prevState = forced;
    currState = next;
    lastStepAt = performance.now();
    renderer.emit({ type: 'eat', at: target, score: next.score });
  } else {
    renderer.emit({ type: 'eat', at: currState.food ?? head, score: currState.score + 1 });
  }
});

btnTurn.addEventListener('click', () => {
  if (currState.status !== 'playing') return;
  const perp = currState.dir === 'left' || currState.dir === 'right' ? ['up', 'down'] : ['left', 'right'];
  const head = currState.snake[0];
  const chosen =
    perp.find((dir) => isSafeCell(currState, head.x + DIRS[dir].x, head.y + DIRS[dir].y)) ?? perp[0];
  currState = turn(currState, chosen);
  renderer.emit({ type: 'turn' });
});

btnDieWall.addEventListener('click', () => {
  const head = currState.snake[0];
  currState = { ...currState, status: 'over' };
  prevState = currState;
  waitingToRestart = true;
  renderer.emit({
    type: 'die',
    at: { x: currState.width, y: head.y },
    cause: 'wall',
  });
});

btnDieSelf.addEventListener('click', () => {
  const head = currState.snake[0];
  currState = { ...currState, status: 'over' };
  prevState = currState;
  waitingToRestart = true;
  renderer.emit({
    type: 'die',
    at: { x: head.x, y: head.y },
    cause: 'self',
  });
});

btnWin.addEventListener('click', () => {
  currState = { ...currState, status: 'won' };
  prevState = currState;
  waitingToRestart = true;
  renderer.emit({ type: 'win' });
});

btnPause.addEventListener('click', () => {
  const next = togglePause(currState);
  if (next !== currState) {
    currState = next;
    if (currState.status === 'paused') {
      renderer.emit({ type: 'pause' });
    } else {
      lastStepAt = performance.now();
      renderer.emit({ type: 'resume' });
    }
  }
});

speedSlider.addEventListener('input', () => {
  stepMs = Number(speedSlider.value) || 130;
  speedLabel.textContent = `${stepMs} ms`;
});

reducedToggle.addEventListener('change', () => {
  renderer = createRenderer(canvas, {
    cols: GRID,
    rows: GRID,
    reducedMotion: reducedToggle.checked,
  });
  renderer.resize();
});

window.addEventListener('resize', () => renderer.resize());

initGame();
renderer.resize();
requestAnimationFrame(tick);
