// İlan oyununun məntiqi: DOM-suz, təmiz ES modul. Brauzerdə də, Node-da da işləyir.
//
// Vəziyyət sadə obyektdir və heç bir funksiya onu dəyişmir, yenisini qaytarır:
//   state = step(state)
//
//   { width, height,
//     snake: [{x, y}, …]   baş birinci
//     dir: 'right'         ilanın indi getdiyi istiqamət
//     queue: ['up', …]     hələ tətbiq olunmamış dönüşlər, ən çox 2
//     food: {x, y} | null
//     score: 0
//     status: 'ready' | 'playing' | 'paused' | 'over' | 'won' }
//
// API:
//   DIRS                       istiqamət → {x, y} addımı
//   createGame({ width, height, rng })
//   turn(state, dir)           dönüşü növbəyə qoyur; 'ready'-də oyunu başladır
//   step(state, rng)           bir addım, yalnız 'playing'-də
//   togglePause(state)         'playing' ↔ 'paused'
//   placeFood(snake, width, height, rng) → boş xana və ya null
//   tickMs(score)              addımlar arası millisaniyə

export const DIRS = Object.freeze({
  up: Object.freeze({ x: 0, y: -1 }),
  down: Object.freeze({ x: 0, y: 1 }),
  left: Object.freeze({ x: -1, y: 0 }),
  right: Object.freeze({ x: 1, y: 0 }),
});

const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };
const MAX_QUEUE = 2;

/** Boş xanalardan birini seçir; boş xana yoxdursa `null`. */
export function placeFood(snake, width, height, rng = Math.random) {
  const taken = new Set(snake.map(({ x, y }) => y * width + x));
  const free = [];
  for (let i = 0; i < width * height; i++) {
    if (!taken.has(i)) free.push(i);
  }
  if (free.length === 0) return null;
  // rng() 1 qaytarsa belə massivdən çıxmasın.
  const pick = free[Math.min(free.length - 1, Math.floor(rng() * free.length))];
  return { x: pick % width, y: Math.floor(pick / width) };
}

/** Yeni oyun: uzunluğu 3 olan ilan sahənin ortasında sağa baxır. */
export function createGame({ width = 20, height = 20, rng = Math.random } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 1) {
    throw new RangeError(`sahə ən az 3×1 olmalıdır, verilən: ${width}×${height}`);
  }
  const cx = Math.max(2, Math.floor(width / 2));
  const cy = Math.floor(height / 2);
  const snake = [
    { x: cx, y: cy },
    { x: cx - 1, y: cy },
    { x: cx - 2, y: cy },
  ];
  return {
    width,
    height,
    snake,
    dir: 'right',
    queue: [],
    food: placeFood(snake, width, height, rng),
    score: 0,
    status: 'ready',
  };
}

/**
 * Dönüşü növbəyə qoyur. Əks istiqamət və eyni istiqamət nəzərə alınmır:
 * müqayisə növbədəki sonuncu dönüşlə, növbə boşdursa cari istiqamətlədir.
 * 'ready'-də istənilən istiqamət düyməsi oyunu başladır.
 */
export function turn(state, dir) {
  if (!Object.hasOwn(DIRS, dir)) return state;
  if (state.status !== 'ready' && state.status !== 'playing') return state;

  const status = 'playing';
  const last = state.queue.length > 0 ? state.queue[state.queue.length - 1] : state.dir;
  const ignored = dir === last || dir === OPPOSITE[last] || state.queue.length >= MAX_QUEUE;
  if (ignored) {
    return state.status === status ? state : { ...state, status };
  }
  return { ...state, status, queue: [...state.queue, dir] };
}

/** Bir addım irəli. Yalnız 'playing'-də işləyir, başqa statusda vəziyyəti olduğu kimi qaytarır. */
export function step(state, rng = Math.random) {
  if (state.status !== 'playing') return state;

  const [next, ...queue] = state.queue;
  const dir = next ?? state.dir;
  const head = state.snake[0];
  const move = DIRS[dir];
  const nx = head.x + move.x;
  const ny = head.y + move.y;

  if (nx < 0 || ny < 0 || nx >= state.width || ny >= state.height) {
    return { ...state, dir, queue, status: 'over' };
  }

  const eats = state.food !== null && state.food.x === nx && state.food.y === ny;
  // Yemədikdə quyruq bu addımda çəkilir, ona görə quyruğun xanasına girmək olar.
  const body = eats ? state.snake : state.snake.slice(0, -1);
  if (body.some((part) => part.x === nx && part.y === ny)) {
    return { ...state, dir, queue, status: 'over' };
  }

  const snake = [{ x: nx, y: ny }, ...body];
  if (!eats) {
    return { ...state, snake, dir, queue };
  }

  const food = placeFood(snake, state.width, state.height, rng);
  return {
    ...state,
    snake,
    dir,
    queue,
    food,
    score: state.score + 1,
    status: food === null ? 'won' : 'playing',
  };
}

/** 'playing' ↔ 'paused'. Başqa statusda vəziyyət dəyişmir. */
export function togglePause(state) {
  if (state.status === 'playing') return { ...state, status: 'paused' };
  if (state.status === 'paused') return { ...state, status: 'playing' };
  return state;
}

/** Addımlar arası millisaniyə: hər yem oyunu 4 ms sürətləndirir, 60 ms-dən aşağı düşmür. */
export function tickMs(score) {
  return Math.max(60, 150 - score * 4);
}
