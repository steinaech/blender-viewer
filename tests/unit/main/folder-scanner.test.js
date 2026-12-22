import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { compareTreeNodes, scanFolder } from '../../../src/main/services/folder-scanner.js';
import { APP_CONFIG, ISSUE_CATALOG } from '../../helpers/config.js';
import { makeTmpDir, writeTree } from '../../helpers/tmp-dir.js';

/** @type {{ dir: string, cleanup: () => Promise<void> }} */
let tmp;
let root;

const baseOptions = () => ({
  ...APP_CONFIG.scan,
  ignoredDirNames: APP_CONFIG.ignoredDirNames,
  supportedExtensions: APP_CONFIG.supportedExtensions,
  maxIssues: APP_CONFIG.diagnostics.maxIssues,
  issueCatalog: ISSUE_CATALOG
});

/** @param {import('../../../src/shared/contracts.js').TreeNode | null} node */
function flatten(node) {
  if (!node) return [];
  if (node.kind === 'file') return [node.relPath];
  return [`${node.relPath}/`, ...node.children.flatMap(flatten)];
}

before(async () => {
  tmp = await makeTmpDir();
  root = path.join(tmp.dir, 'root');
  await writeTree(tmp.dir, {
    'root/top.GLB': 'x',
    'root/readme.txt': 'x',
    'root/a/model10.blend': 'x',
    'root/a/model2.blend': 'x',
    'root/a/model2.blend1': 'x',
    'root/a/deep/deeper/scene.gltf': '{}',
    'root/empty/nothing.txt': 'x',
    'root/empty/sub/also-empty.obj': 'x',
    'root/node_modules/pkg/model.glb': 'x',
    'root/.git/objects/model.glb': 'x',
    'root/B/thing.glb': 'x',
    'outside/escaped.glb': 'x'
  });
  await fs.symlink(path.join(tmp.dir, 'outside'), path.join(root, 'junction'), 'junction');
});

after(() => tmp.cleanup());

test('scans recursively, prunes empty dirs, ignores configured dirs and junctions', async () => {
  const result = await scanFolder(root, 'root', baseOptions());
  assert.equal(result.truncated, false);
  assert.equal(result.modelCount, 5);
  assert.deepEqual(flatten(result.root), [
    '/',
    'a/',
    'a/deep/',
    'a/deep/deeper/',
    'a/deep/deeper/scene.gltf',
    'a/model2.blend',
    'a/model10.blend',
    'B/',
    'B/thing.glb',
    'top.GLB'
  ]);
  const top = result.root.children.find((node) => node.name === 'top.GLB');
  assert.equal(top.kind, 'file');
  assert.equal(top.format, 'glb');
  assert.equal(top.sizeBytes, 1);
  assert.equal(result.root.name, 'root');
  assert.equal(result.root.relPath, '');
});

test('respects maxDepth and maxFiles with truncated flag', async () => {
  const shallow = await scanFolder(root, 'root', { ...baseOptions(), maxDepth: 1 });
  assert.equal(shallow.truncated, true);
  assert.ok(!flatten(shallow.root).includes('a/deep/deeper/scene.gltf'));
  const limited = await scanFolder(root, 'root', { ...baseOptions(), maxFiles: 2 });
  assert.equal(limited.truncated, true);
  assert.equal(limited.modelCount, 2);
});

test('records unreadable directories in skipped and warnings', async () => {
  const missingRoot = path.join(tmp.dir, 'does-not-exist');
  const result = await scanFolder(missingRoot, 'gone', baseOptions());
  assert.deepEqual(result.skipped, ['']);
  assert.equal(result.warnings[0].code, 'SCAN_WARNING');
  assert.equal(result.warnings[0].action, 'rescan');
  assert.deepEqual(result.root.children, []);
});

test('empty root yields an empty root node', async () => {
  const result = await scanFolder(path.join(root, 'empty'), 'empty', baseOptions());
  assert.equal(result.modelCount, 0);
  assert.deepEqual(result.root, { kind: 'dir', name: 'empty', relPath: '', children: [] });
});

test('compareTreeNodes sorts dirs first then natural order', () => {
  const nodes = [
    { kind: 'file', name: 'a10.glb' },
    { kind: 'dir', name: 'z' },
    { kind: 'file', name: 'a2.glb' },
    { kind: 'dir', name: 'B' }
  ];
  assert.deepEqual(nodes.sort(/** @type {any} */ (compareTreeNodes)).map((node) => node.name), ['B', 'z', 'a2.glb', 'a10.glb']);
});
