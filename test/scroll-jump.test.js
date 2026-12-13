import test from 'node:test';
import assert from 'node:assert/strict';
import { jumpPlan, jumpState } from '../src/js/components/scroll-jump.js';

test('Top and Bottom show only when there is somewhere to go', () => {
  assert.deepEqual(jumpState(0, 500, 480), { top: false, bottom: false });       // fits
  assert.deepEqual(jumpState(0, 5000, 800), { top: false, bottom: true });       // at the top
  assert.deepEqual(jumpState(4200, 5000, 800), { top: true, bottom: false });    // at the bottom
  assert.deepEqual(jumpState(2000, 5000, 800), { top: true, bottom: true });     // in between
});

test('far jumps are instant, near ones smooth, and Bottom lands at the very end', () => {
  assert.deepEqual(jumpPlan(40000, 50000, 800, 'top'), { top: 0, behavior: 'auto' });
  assert.deepEqual(jumpPlan(1200, 50000, 800, 'top'), { top: 0, behavior: 'smooth' });
  assert.deepEqual(jumpPlan(0, 50000, 800, 'bottom'), { top: 49200, behavior: 'auto' });
  assert.deepEqual(jumpPlan(48500, 50000, 800, 'bottom'), { top: 49200, behavior: 'smooth' });
});
