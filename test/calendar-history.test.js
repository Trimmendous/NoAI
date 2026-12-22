import test from 'node:test';
import assert from 'node:assert/strict';
import { digestCalendar, digestSelection } from '../src/js/components/digest.js';
import { localInputDate, reportStart } from '../src/js/components/insights.js';

const run = (id, day, hour) => ({runId:id, startedAt: new Date(2026,11,day,hour).getTime()/1000});
const runs = [run('late',16,1),run('monday',14,23),run('failed',16,23)];
test('a missing Tuesday and two Wednesday attempts stay distinct', () => {
  assert.deepEqual(digestCalendar(runs).map(({date,run}) => [date.getDate(),run?.runId]),
    [[14,'monday'],[15,undefined],[16,'late'],[16,'failed']]);
});
test('follow new attempts unless reading history or the live window', () => {
  assert.equal(digestSelection(runs,null),'failed');
  assert.equal(digestSelection(runs,'monday'),'monday');
  assert.equal(digestSelection(runs,'now'),'now');
  assert.equal(digestSelection([],null),'now');
});
test('evening report uses local dates and includes runs before first metric', () => {
  const date = new Date(2026,11,16,23,59);
  assert.equal(localInputDate(date),'2026-12-16');
  assert.equal(localInputDate(date,-7),'2026-12-09');
  assert.equal(reportStart(date.getTime()/1000,runs,''),runs[1].startedAt);
});
