import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, eraseConfirmed } from '../src/js/components/privacy.js';

test('sizes read like Finder: empty, bytes, then one decimal under 10', () => {
  assert.equal(formatBytes(0), 'Empty');
  assert.equal(formatBytes(undefined), 'Empty');
  assert.equal(formatBytes(1), '1 byte');
  assert.equal(formatBytes(900), '900 bytes');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(50 * 1024 * 1024), '50 MB');
  assert.equal(formatBytes(5e9), '4.7 GB');
});

test('erasing needs the exact word, not a stray Enter', () => {
  assert.equal(eraseConfirmed(''), false);
  assert.equal(eraseConfirmed('eras'), false);
  assert.equal(eraseConfirmed('yes'), false);
  assert.equal(eraseConfirmed(' Erase '), true);
  assert.equal(eraseConfirmed('erase'), true);
});
