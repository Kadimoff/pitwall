import { DIRS } from './logic.js';

/**
 * İki oyun vəziyyəti arasındakı fərqdən renderer/UI hadisələri çıxarır.
 * Təmiz funksiyadır; `restart` hadisəsi diff-dən çıxmır.
 */
export function diffEvents(prev, next) {
  if (!prev || !next || prev === next) return [];

  const events = [];

  if (prev.status === 'ready' && next.status === 'playing') {
    events.push({ type: 'start' });
  } else if (prev.status === 'playing' && next.status === 'paused') {
    events.push({ type: 'pause' });
  } else if (prev.status === 'paused' && next.status === 'playing') {
    events.push({ type: 'resume' });
  }

  if (next.dir !== prev.dir) {
    events.push({ type: 'turn' });
  }

  if (next.score > prev.score) {
    events.push({
      type: 'eat',
      at: prev.food ? { x: prev.food.x, y: prev.food.y } : undefined,
      score: next.score,
    });
  }

  if (next.status === 'over' && prev.status !== 'over') {
    const head = prev.snake[0];
    const move = DIRS[next.dir];
    const at = { x: head.x + move.x, y: head.y + move.y };
    const isWall = at.x < 0 || at.y < 0 || at.x >= next.width || at.y >= next.height;
    events.push({
      type: 'die',
      at,
      cause: isWall ? 'wall' : 'self',
    });
  } else if (next.status === 'won' && prev.status !== 'won') {
    events.push({ type: 'win' });
  }

  return events;
}
