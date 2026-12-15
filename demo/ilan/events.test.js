import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, turn, step, togglePause } from './logic.js';
import { diffEvents } from './events.js';

test('start: ready → playing keçidində start hadisəsi çıxır', () => {
  const prev = createGame({ width: 10, height: 10, rng: () => 0 });
  const next = turn(prev, 'up');

  assert.deepEqual(diffEvents(prev, next), [{ type: 'start' }]);
});

test('turn: istiqamət dəyişəndə turn hadisəsi çıxır', () => {
  const ready = createGame({ width: 10, height: 10, rng: () => 0 });
  const playing = turn(ready, 'up');
  const stepped = step(playing, () => 0);

  const events = diffEvents(playing, stepped);
  assert.ok(events.some((e) => e.type === 'turn'));
});

test('eat: yem yeyiləndə at köhnə yemə, score yeni xala bərabər olur', () => {
  const ready = createGame({ width: 10, height: 10, rng: () => 0 });
  const playing = turn(ready, 'right');
  const head = playing.snake[0];
  const oldFood = { x: head.x + 1, y: head.y };
  const withFood = { ...playing, food: oldFood };
  const next = step(withFood, () => 0);

  const events = diffEvents(withFood, next);
  assert.deepEqual(events, [{ type: 'eat', at: oldFood, score: 1 }]);
});

test('die (wall): divara dəyəndə cause wall və at sahədən kənar xana olur', () => {
  const prev = {
    width: 6,
    height: 6,
    snake: [
      { x: 5, y: 2 },
      { x: 4, y: 2 },
      { x: 3, y: 2 },
    ],
    dir: 'right',
    queue: [],
    food: { x: 0, y: 0 },
    score: 0,
    status: 'playing',
  };
  const next = step(prev);

  assert.deepEqual(diffEvents(prev, next), [
    { type: 'die', at: { x: 6, y: 2 }, cause: 'wall' },
  ]);
});

test('die (self): özünə dəyəndə cause self və at toqquşma xanası olur', () => {
  const prev = {
    width: 8,
    height: 8,
    snake: [
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 4, y: 4 },
      { x: 3, y: 4 },
      { x: 2, y: 4 },
      { x: 2, y: 3 },
    ],
    dir: 'right',
    queue: ['down'],
    food: { x: 0, y: 0 },
    score: 3,
    status: 'playing',
  };
  const next = step(prev);

  assert.deepEqual(diffEvents(prev, next), [
    { type: 'turn' },
    { type: 'die', at: { x: 3, y: 4 }, cause: 'self' },
  ]);
});

test('win: son boş xananı yeyəndə həm eat, həm win hadisəsi çıxır', () => {
  const prev = {
    width: 3,
    height: 1,
    snake: [
      { x: 1, y: 0 },
      { x: 0, y: 0 },
    ],
    dir: 'right',
    queue: [],
    food: { x: 2, y: 0 },
    score: 0,
    status: 'playing',
  };
  const next = step(prev);

  assert.deepEqual(diffEvents(prev, next), [
    { type: 'eat', at: { x: 2, y: 0 }, score: 1 },
    { type: 'win' },
  ]);
});

test('pause: playing → paused keçidində pause hadisəsi çıxır', () => {
  const prev = turn(createGame({ width: 10, height: 10, rng: () => 0 }), 'right');
  const next = togglePause(prev);

  assert.deepEqual(diffEvents(prev, next), [{ type: 'pause' }]);
});

test('resume: paused → playing keçidində resume hadisəsi çıxır', () => {
  const playing = turn(createGame({ width: 10, height: 10, rng: () => 0 }), 'right');
  const paused = togglePause(playing);
  const resumed = togglePause(paused);

  assert.deepEqual(diffEvents(paused, resumed), [{ type: 'resume' }]);
});

test('eyni vəziyyətdə boş massiv qaytarır', () => {
  const state = createGame({ width: 10, height: 10, rng: () => 0 });
  assert.deepEqual(diffEvents(state, state), []);
  assert.deepEqual(diffEvents(null, state), []);
});
