import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DIRS, createGame, turn, step, togglePause, placeFood, tickMs } from './logic.js';

/** Vəziyyəti dərindən dondurur: funksiya onu dəyişsə, ES modulda TypeError atılır. */
function frozen(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

/** Hazır vəziyyət: 10×10, sağa gedən ilan, yem uzaqda. */
function playing(overrides = {}) {
  return frozen({
    width: 10,
    height: 10,
    snake: [{ x: 5, y: 5 }, { x: 4, y: 5 }, { x: 3, y: 5 }],
    dir: 'right',
    queue: [],
    food: { x: 0, y: 0 },
    score: 0,
    status: 'playing',
    ...overrides,
  });
}

const first = () => 0;

test('createGame: 3 xanalıq ilan ortada sağa baxır, yem ilanın üstündə deyil', () => {
  const g = createGame({ width: 20, height: 20, rng: first });
  assert.equal(g.width, 20);
  assert.equal(g.height, 20);
  assert.deepEqual(g.snake, [{ x: 10, y: 10 }, { x: 9, y: 10 }, { x: 8, y: 10 }]);
  assert.equal(g.dir, 'right');
  assert.deepEqual(g.queue, []);
  assert.equal(g.score, 0);
  assert.equal(g.status, 'ready');
  assert.deepEqual(g.food, { x: 0, y: 0 });
});

test('createGame: default sahə 20×20, çox kiçik sahə rədd olunur', () => {
  const g = createGame();
  assert.equal(g.width, 20);
  assert.equal(g.height, 20);
  assert.throws(() => createGame({ width: 2, height: 5 }), RangeError);
});

test('DIRS dörd istiqaməti verir', () => {
  assert.deepEqual(Object.keys(DIRS).sort(), ['down', 'left', 'right', 'up']);
  assert.deepEqual(DIRS.up, { x: 0, y: -1 });
  assert.deepEqual(DIRS.right, { x: 1, y: 0 });
});

test('turn: ready-də oyunu başladır, əks istiqamət olsa belə', () => {
  const ready = frozen(createGame({ rng: first }));
  const up = turn(ready, 'up');
  assert.equal(up.status, 'playing');
  assert.deepEqual(up.queue, ['up']);

  const back = turn(ready, 'left');
  assert.equal(back.status, 'playing');
  assert.deepEqual(back.queue, []);
});

test('turn: əks və təkrar istiqamət nəzərə alınmır', () => {
  const s = playing();
  assert.equal(turn(s, 'left'), s);
  assert.equal(turn(s, 'right'), s);
  // Növbədəki sonuncu ilə müqayisə: up-dan sonra down əksdir.
  const up = turn(s, 'up');
  assert.deepEqual(turn(up, 'down').queue, ['up']);
  assert.deepEqual(turn(up, 'left').queue, ['up', 'left']);
});

test('turn: növbədə ən çox 2 dönüş, naməlum istiqamət və bitmiş oyun nəzərə alınmır', () => {
  const two = turn(turn(playing(), 'up'), 'left');
  assert.deepEqual(two.queue, ['up', 'left']);
  assert.equal(turn(two, 'down'), two);

  const s = playing();
  assert.equal(turn(s, 'sideways'), s);
  for (const status of ['paused', 'over', 'won']) {
    const done = playing({ status });
    assert.equal(turn(done, 'up'), done);
  }
});

test('step: bir xana irəliləyir, quyruq çəkilir, növbədən bir dönüş götürür', () => {
  const s = turn(turn(playing(), 'up'), 'left');
  const a = step(s);
  assert.deepEqual(a.snake, [{ x: 5, y: 4 }, { x: 5, y: 5 }, { x: 4, y: 5 }]);
  assert.equal(a.dir, 'up');
  assert.deepEqual(a.queue, ['left']);
  const b = step(a);
  assert.deepEqual(b.snake[0], { x: 4, y: 4 });
  assert.equal(b.dir, 'left');
  assert.deepEqual(b.queue, []);
});

test('step: sürətli iki dönüş ilanı öz boynuna çevirmir', () => {
  // Sağa gedərkən up + left: əvvəl yuxarı, sonra sola, ölüm yoxdur.
  let s = turn(turn(playing(), 'up'), 'left');
  s = step(step(s));
  assert.equal(s.status, 'playing');
});

test('step: yalnız playing-də hərəkət edir', () => {
  for (const status of ['ready', 'paused', 'over', 'won']) {
    const s = playing({ status });
    assert.equal(step(s), s);
  }
});

test('step: divara dəymək oyunu bitirir', () => {
  const s = playing({ snake: [{ x: 9, y: 5 }, { x: 8, y: 5 }, { x: 7, y: 5 }] });
  const over = step(s);
  assert.equal(over.status, 'over');
  assert.deepEqual(over.snake, s.snake);

  const top = step(turn(playing({ snake: [{ x: 5, y: 0 }, { x: 4, y: 0 }, { x: 3, y: 0 }] }), 'up'));
  assert.equal(top.status, 'over');
});

test('step: özünə dəymək oyunu bitirir', () => {
  // Baş (5,5), sola gedir, aşağıdakı xana (5,6) bədəndir.
  const s = playing({
    dir: 'left',
    snake: [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }, { x: 5, y: 6 }, { x: 4, y: 6 }],
  });
  assert.equal(step(turn(s, 'down')).status, 'over');
});

test('step: quyruğun indiki xanasına girmək olar (quyruq çəkilir)', () => {
  // 2×2 dairə: baş (5,5) → aşağı (5,6), quyruq (5,6)-dadır və çəkilir.
  const s = playing({
    dir: 'left',
    snake: [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }, { x: 5, y: 6 }],
  });
  const next = step(turn(s, 'down'));
  assert.equal(next.status, 'playing');
  assert.deepEqual(next.snake[0], { x: 5, y: 6 });
});

test('step: yem yeyəndə ilan uzanır, xal artır, yeni yem boş xanaya düşür', () => {
  const s = playing({ food: { x: 6, y: 5 } });
  const ate = step(s, first);
  assert.equal(ate.snake.length, 4);
  assert.deepEqual(ate.snake[0], { x: 6, y: 5 });
  assert.deepEqual(ate.snake.at(-1), { x: 3, y: 5 });
  assert.equal(ate.score, 1);
  assert.equal(ate.status, 'playing');
  assert.deepEqual(ate.food, { x: 0, y: 0 });
  assert.ok(!ate.snake.some((p) => p.x === ate.food.x && p.y === ate.food.y));
});

test('step: son boş xananı yeyəndə qalib gəlir', () => {
  // 4×1: ilan 3 xananı tutur, yem sonuncudadır.
  const s = frozen({ ...createGame({ width: 4, height: 1, rng: first }), status: 'playing' });
  assert.deepEqual(s.food, { x: 3, y: 0 });
  const won = step(s);
  assert.equal(won.status, 'won');
  assert.equal(won.food, null);
  assert.equal(won.score, 1);
  assert.equal(won.snake.length, 4);
});

test('placeFood: ilanın üstünə düşmür, yer yoxdursa null', () => {
  const snake = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
  for (const r of [0, 0.25, 0.5, 0.75, 0.999999, 1]) {
    const f = placeFood(snake, 3, 2, () => r);
    assert.ok(f.y === 1 && f.x >= 0 && f.x < 3, `rng=${r} → ${JSON.stringify(f)}`);
  }
  const full = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  assert.equal(placeFood(full, 2, 1, first), null);
});

test('togglePause: playing ↔ paused, başqa statusda dəyişmir', () => {
  const p = togglePause(playing());
  assert.equal(p.status, 'paused');
  assert.equal(togglePause(p).status, 'playing');
  for (const status of ['ready', 'over', 'won']) {
    const s = playing({ status });
    assert.equal(togglePause(s), s);
  }
});

test('tickMs: hər xal 4 ms sürətləndirir, 60 ms-dən aşağı düşmür', () => {
  assert.equal(tickMs(0), 150);
  assert.equal(tickMs(10), 110);
  assert.equal(tickMs(22), 62);
  assert.equal(tickMs(23), 60);
  assert.equal(tickMs(500), 60);
});

test('logic.js DOM-a toxunmur', () => {
  const source = readFileSync(new URL('./logic.js', import.meta.url), 'utf8');
  const code = source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const name of ['window', 'document', 'localStorage', 'navigator', 'requestAnimationFrame']) {
    assert.ok(!new RegExp(`\\b${name}\\b`).test(code), `${name} işlədilir`);
  }
});
