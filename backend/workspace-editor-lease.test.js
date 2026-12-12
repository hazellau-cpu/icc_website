const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspaceEditorLease } = require('./workspace-editor-lease');

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';

test('allows one editor and expires only after inactivity', () => {
  let time = 0;
  const lease = createWorkspaceEditorLease({ now: () => time, timeoutMs: 100 });
  assert.equal(lease.begin('a', 'invalid'), null);
  const finish = lease.begin('a', first);
  assert.equal(typeof finish, 'function');
  time = 200;
  assert.equal(lease.begin('b', second), null);
  finish();
  finish();
  time = 299;
  assert.equal(lease.begin('b', second), null);
  time = 300;
  assert.equal(typeof lease.begin('b', second), 'function');
});

test('only the owner can release, and active writes finish before handover', () => {
  const lease = createWorkspaceEditorLease();
  const finish = lease.begin('a', first);
  assert.equal(lease.release('b', first), false);
  assert.equal(lease.release('a', first), true);
  assert.equal(lease.begin('b', second), null);
  finish();
  const other = lease.begin('b', second);
  assert.equal(typeof other, 'function');
  other();
  assert.equal(lease.release('b', second), true);
  assert.equal(typeof lease.begin('a', first), 'function');
});
