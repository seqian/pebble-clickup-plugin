const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/plugin/core.js');

test('task payload assigns the connected ClickUp user', () => {
  assert.deepEqual(core.taskPayload({ title: ' Buy milk ' }, '42'), {
    name: 'Buy milk', assignees: [42],
  });
  assert.throws(() => core.taskPayload({ title: ' ' }, '42'), /title/);
  assert.throws(() => core.taskPayload({ title: 'Review' }, 'invalid'), /Reconnect/);
});

test('ClickUp receives the absolute due time in milliseconds', () => {
  const data = core.taskPayload({
    title: 'Review', due_iso: '2026-11-21T09:00:00-05:00', timezone: 'America/Toronto',
  }, '42');
  assert.equal(data.due_date, Date.parse('2026-11-21T14:00:00Z'));
  assert.equal(data.due_date_time, true);
});

test('invalid dates and missing timezone are rejected', () => {
  assert.equal(core.dueInstant('2026-02-30T12:00:00-05:00'), null);
  assert.equal(core.dueInstant('2026-11-20'), null);
  assert.throws(() => core.taskPayload({ title: 'Review', due_iso: '2026-11-20T12:00:00Z' }, '42'), /timezone/);
});

test('List name matching requires a unique normalized name', () => {
  const lists = [{ id: '1', name: 'Product Roadmap' }, { id: '2', name: 'Operations' }];
  assert.equal(core.resolveList(lists, ' product  ROADMAP ').list.id, '1');
  assert.match(core.resolveList(lists, 'unknown').error, /No list/);
  assert.match(core.resolveList([...lists, { id: '3', name: 'PRODUCT ROADMAP' }], 'Product Roadmap').error, /More than one/);
});
