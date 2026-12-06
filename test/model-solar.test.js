import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutOrbits, seeded } from '../src/js/components/model-solar.js';

test('the busiest models orbit closest, biggest and fastest', () => {
  const layout = layoutOrbits([{ id: 'a', used: 10 }, { id: 'b', used: 1000 }, { id: 'c', used: 0 }]);
  assert.deepEqual(layout.map(item => item.model.id), ['b', 'a', 'c']);
  assert.ok(layout[0].rx < layout[1].rx && layout[1].rx < layout[2].rx);
  assert.ok(layout[0].size > layout[1].size && layout[2].used === false);
  assert.ok(layout[0].speed > layout[2].speed);
});

test('many models share at most seven orbits, spread around them', () => {
  const layout = layoutOrbits(Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, used: 0 })));
  assert.equal(new Set(layout.map(item => item.ring)).size, 7);
  const firstRing = layout.filter(item => item.ring === 0).map(item => item.start);
  assert.equal(new Set(firstRing).size, firstRing.length);
  assert.ok(layout.every(item => item.rx <= 210 - 16));
});

test('a sky is the same every time for the same agent', () => {
  const a = seeded('claude'), b = seeded('claude'), c = seeded('codex');
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  assert.ok(first.every(value => value >= 0 && value < 1));
});
