import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../../../src/renderer/core/event-bus.js';
import { events } from '../../../src/renderer/core/events.js';
import { IssueStore, issueLabel } from '../../../src/renderer/state/issue-store.js';

const warning = { code: 'MISSING_TEXTURE', message: 'Missing image', severity: 'warning', source: 'loader' };

test('labels handle clean, singular and plural states exactly', () => {
  assert.deepEqual([0, 1, 2, 41].map(issueLabel), ['No issues', '1 issue', '2 issues', '41 issues']);
});
test('rescanning replaces folder warnings without losing model issues', () => {
  const store = new IssueStore(new EventBus());
  store.reset('active');
  store.add('active', [warning]);
  store.replaceScanIssues([{ ...warning, code: 'SCAN_WARNING' }]);
  assert.equal(store.items.length, 2);
  store.replaceScanIssues([]);
  assert.deepEqual(store.items, [warning]);
});
test('reset clears and collapses, stale additions never publish', () => {
  const bus = new EventBus();
  const history = [];
  bus.on(events.issues, payload => history.push(payload));
  const store = new IssueStore(bus);
  store.reset('old');
  store.add('old', [warning], true);
  store.reset('new');
  store.add('old', [warning], true);
  assert.equal(history.length, 3);
  assert.deepEqual(history.at(-1), { items: [], expanded: false });
  assert.deepEqual(store.items, []);
});
test('identical issues accumulate occurrences without merging distinct resources', () => {
  const store = new IssueStore(new EventBus());
  store.add(null, [warning, { ...warning, count: 3 }, { ...warning, resource: 'other' }]);
  assert.equal(store.items.length, 2);
  assert.equal(store.items[0].count, 4);
  assert.equal(warning.count, undefined);
});
test('errors precede warnings and info even at the display limit', () => {
  const store = new IssueStore(new EventBus(), 3);
  store.add(null, [{ ...warning, severity: 'info' }, warning, { ...warning, severity: 'error' }]);
  assert.deepEqual(store.items.map(i => i.severity), ['error', 'warning', 'info']);
  store.add(null, [{ ...warning, severity: 'error', resource: 'broken' }]);
  assert.deepEqual(store.items.map(i => i.severity), ['error', 'error', 'warning']);
});
