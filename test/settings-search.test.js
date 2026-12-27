import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, searchSettings } from '../src/js/core/settings-search.js';

const entry = (title, crumb, extra = {}) => ({ title, crumb, keywords: '', text: '', ...extra });
const entries = [
  entry('Theme', 'Appearance', { keywords: 'dark mode' }),
  entry('Dark', 'Appearance › Theme', { option: true }),
  entry('Accent colour', 'Appearance'),
  entry('When a job needs you', 'Notifications › Jobs', { text: 'It failed, or it’s waiting for a usage limit to reset.' }),
  entry('Wake the computer for scheduled jobs', 'Automation › Sleep'),
];
const titles = query => searchSettings(entries, query).map(item => item.title);

test('names come first, then everyday words, then descriptions', () => {
  assert.deepEqual(titles('dark'), ['Dark', 'Theme']);
  assert.deepEqual(titles('dark mode'), ['Theme']);
  assert.deepEqual(titles('failed'), ['When a job needs you']);
  assert.deepEqual(titles('sleep'), ['Wake the computer for scheduled jobs']);
});

test('every word must match, from the start of a word, in either spelling', () => {
  assert.deepEqual(titles('wake jobs'), ['Wake the computer for scheduled jobs']);
  assert.deepEqual(titles('wake purple'), []);
  assert.deepEqual(titles('ake'), []);
  assert.deepEqual(titles('COLOR'), ['Accent colour']);
  assert.deepEqual(titles('  '), []);
  assert.equal(normalize('Côte d’Ivoire'), 'cote divoire');
});
