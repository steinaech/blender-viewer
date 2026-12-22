import test from 'node:test';
import assert from 'node:assert/strict';
import { TreeModel } from '../../../src/renderer/state/tree-model.js';
const dir = (relPath, ...children) => ({ kind: 'dir', relPath, children });
const file = relPath => ({ kind: 'file', relPath, format: relPath.slice(relPath.lastIndexOf('.') + 1).toLowerCase() });
const root = dir('', dir('A', dir('A/B', file('A/B/c.glb')), file('A/d.blend')), file('e.gltf'));

test('lookup includes hidden descendants, visible traversal is depth first', () => {
  const model = new TreeModel();
  model.replace(root);
  assert.equal(model.nodes.get('A/B/c.glb').kind, 'file');
  assert.equal(model.parents.get('A/B/c.glb'), 'A/B');
  assert.deepEqual(model.visible().map(row => row.node.relPath), ['A', 'e.gltf']);
  model.toggle('A');
  model.toggle('A/B');
  assert.deepEqual(model.visible().map(row => [row.node.relPath, row.level, row.position, row.size]),
    [['A',1,1,2], ['A/B',2,1,2], ['A/B/c.glb',3,1,1], ['A/d.blend',2,2,2], ['e.gltf',1,2,2]]);
  model.toggle('A');
  assert.equal(model.visible().length, 2);
});
test('refresh retains only surviving expanded directories, root switches reset them', () => {
  const model = new TreeModel();
  model.replace(root);
  model.toggle('A');
  model.toggle('A/B');
  model.toggle('e.gltf');
  model.replace(dir('', dir('A', file('A/new.glb'))));
  assert.deepEqual([...model.expanded], ['A']);
  assert.equal(model.visible()[1].node.relPath, 'A/new.glb');
  model.replace(root, false);
  assert.equal(model.expanded.size, 0);
});
test('null and empty roots remove all old rows', () => {
  const model = new TreeModel();
  for (const empty of [null, dir('')]) {
    model.replace(root);
    model.replace(empty);
    assert.deepEqual(model.visible(), []);
    assert.equal(model.nodes.size, 0);
  }
});
test('search filters by path case-insensitively without losing expanded state', () => {
  const model = new TreeModel();
  model.replace(root);
  model.toggle('A');
  model.setQuery('b/C.GLB');
  assert.deepEqual(model.visible().map(row => row.node.relPath), ['A', 'A/B', 'A/B/c.glb']);
  assert.equal(model.matchCount, 1);
  assert.equal(model.totalCount, 3);
  model.setQuery('no-such-model');
  assert.deepEqual(model.visible(), []);
  assert.equal(model.matchCount, 0);
  model.setQuery('');
  assert.deepEqual([...model.expanded], ['A']);
  assert.deepEqual(model.visible().map(row => row.node.relPath), ['A', 'A/B', 'A/d.blend', 'e.gltf']);
  assert.equal(model.matchCount, 3);
});
test('format filter checkboxes select multiple types and combine with search query', () => {
  const model = new TreeModel();
  model.replace(root);
  assert.deepEqual(model.availableFormats, ['blend', 'glb', 'gltf']);
  assert.equal(model.hasFormatFilter, false);
  assert.equal(model.formatCounts.get('blend'), 1);
  assert.equal(model.formatCounts.get('glb'), 1);
  assert.equal(model.formatCounts.get('gltf'), 1);

  // Uncheck gltf -> blend + glb stay visible
  model.setFormatEnabled('gltf', false);
  assert.equal(model.hasFormatFilter, true);
  assert.deepEqual(model.visible().map(row => row.node.relPath), ['A', 'A/B', 'A/B/c.glb', 'A/d.blend']);
  assert.equal(model.matchCount, 2);

  // Combine with search query
  model.setQuery('c.glb');
  assert.deepEqual(model.visible().map(row => row.node.relPath), ['A', 'A/B', 'A/B/c.glb']);
  assert.equal(model.matchCount, 1);

  // Uncheck everything -> empty list
  model.setQuery('');
  model.setFormatEnabled('blend', false);
  model.setFormatEnabled('glb', false);
  assert.deepEqual(model.visible(), []);
  assert.equal(model.matchCount, 0);

  // Select all restores everything
  model.enableAllFormats();
  assert.equal(model.hasFormatFilter, false);
  assert.equal(model.visible().length, 2);
  assert.equal(model.matchCount, 3);

  // Rescan removing all selected formats resets cleanly to available formats
  model.setFormatEnabled('blend', false);
  model.setFormatEnabled('glb', false);
  model.replace(dir('', file('only.blend')));
  assert.deepEqual(model.availableFormats, ['blend']);
  assert.deepEqual([...model.enabledFormats], ['blend']);
  assert.equal(model.hasFormatFilter, false);
});
