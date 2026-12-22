import test from 'node:test';
import assert from 'node:assert/strict';
import { networkSummary } from '../src/js/components/run-insights.js';

test('run totals use process counters and group sockets across launches', () => {
  const launch = { traffic: { 23: [25, 10] }, connections: { '23 tcp4 a<->b': [10, 5] } };
  assert.deepEqual(networkSummary([launch, launch]), {
    received: 50, sent: 20, peers: [{ address: 'b', count: 2, total: 30 }],
  });
});
