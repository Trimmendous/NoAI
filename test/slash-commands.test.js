import test from 'node:test';
import assert from 'node:assert/strict';
import { commandQuery, matchCommands } from '../src/js/components/slash-commands.js';

test('the menu opens only for a command at the start of the message', () => {
  assert.equal(commandQuery('/', 1), '');
  assert.equal(commandQuery('/comp', 5), 'comp');
  assert.equal(commandQuery('/memory sh', 10), 'memory sh');
  assert.equal(commandQuery('please /comp', 12), null);
  assert.equal(commandQuery('/Users/me/file', 14), null);
  assert.equal(commandQuery('/compact keep the tests', 23), null);
  // Only what's before the caret counts.
  assert.equal(commandQuery('/compact', 3), 'co');
});

test('names that start with what you typed come first, aliases count', () => {
  const commands = [{ name: 'compact' }, { name: 'clear', aliases: ['reset', 'new'] }, { name: 'context' }, { name: 'recompile' }, { name: 'usage', description: 'Show session cost' }];
  assert.deepEqual(matchCommands(commands, 'co').map(c => c.name), ['compact', 'context', 'recompile']);
  assert.deepEqual(matchCommands(commands, 'reset').map(c => c.name), ['clear']);
  assert.deepEqual(matchCommands(commands, 'cost').map(c => c.name), ['usage']);
  assert.equal(matchCommands(commands, '').length, 5);
  assert.deepEqual(matchCommands(commands, 'context').map(c => c.name)[0], 'context');
});
