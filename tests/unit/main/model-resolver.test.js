import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AssetRegistry } from '../../../src/main/services/asset-registry.js';
import { inspectGltfReferences } from '../../../src/main/services/gltf-reference-inspector.js';
import { ModelResolver } from '../../../src/main/services/model-resolver.js';
import { RootRegistry } from '../../../src/main/services/root-registry.js';
import { ISSUE_CATALOG } from '../../helpers/config.js';
import { PNG_1X1, makeGlb, makeGltfJson, triangleBuffer } from '../../helpers/gltf-fixtures.js';
import { makeTmpDir, writeTree } from '../../helpers/tmp-dir.js';

/** @type {{ dir: string, cleanup: () => Promise<void> }} */
let tmp;
let root;
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

before(async () => {
  tmp = await makeTmpDir();
  root = path.join(tmp.dir, 'root');
  const gltf = makeGltfJson({
    bufferUri: 'car.bin',
    imageUris: ['../textures/paint.png', 'missing.png', '../../../outside.png', 'https://evil.test/x.png', 'file:///C:/secret.png', 'data:image/png;base64,AAAA']
  });
  await writeTree(tmp.dir, {
    'root/models/car.gltf': JSON.stringify(gltf),
    'root/models/car.bin': triangleBuffer(),
    'root/textures/paint.png': PNG_1X1,
    'root/models/embedded.glb': makeGlb(makeGltfJson({ bufferUri: '../models/car.bin' })),
    'root/models/broken.gltf': '{ nope',
    'root/scene.blend': 'BLEND'
  });
});

after(() => tmp.cleanup());

test('inspectGltfReferences classifies references and builds the allowlist', async () => {
  const result = await inspectGltfReferences({ rootReal: root, modelSegments: ['models', 'car.gltf'], format: 'gltf' });
  const byUri = Object.fromEntries(result.references.map((ref) => [ref.uri, ref.status]));
  assert.deepEqual(byUri, {
    'car.bin': 'ok',
    '../textures/paint.png': 'ok',
    'missing.png': 'missing',
    '../../../outside.png': 'blocked',
    'https://evil.test/x.png': 'blocked',
    'file:///C:/secret.png': 'blocked',
    'data:image/png;base64,AAAA': 'data'
  });
  assert.deepEqual([...result.allowed.keys()].sort(), ['models/car.bin', 'models/car.gltf', 'models/missing.png', 'textures/paint.png']);
  const glb = await inspectGltfReferences({ rootReal: root, modelSegments: ['models', 'embedded.glb'], format: 'glb' });
  assert.deepEqual(glb.references.map((ref) => ref.status), ['ok']);
});

function makeResolver(convert) {
  const rootRegistry = new RootRegistry();
  const assetRegistry = new AssetRegistry();
  const resolver = new ModelResolver({ rootRegistry, assetRegistry, conversionService: { convert }, catalog: ISSUE_CATALOG, maxIssues: 200 });
  return { rootRegistry, assetRegistry, resolver };
}

test('native gltf load returns asset URL and reference issues', async () => {
  const { rootRegistry, resolver } = makeResolver(async () => ({ status: 'cancelled' }));
  await rootRegistry.setRoot(root);
  const result = await resolver.load({ ownerId: 1, relPath: 'models/car.gltf', requestId: UUID_A });
  assert.equal(result.status, 'ready');
  assert.equal(result.format, 'gltf');
  assert.equal(result.fromCache, false);
  assert.match(result.url, /^asset:\/\/[0-9a-f]{64}\/models\/car\.gltf$/);
  const codes = result.issues.map((issue) => `${issue.code}:${issue.resource}`).sort();
  assert.deepEqual(codes, [
    'RESOURCE_LOAD_FAILED:missing.png',
    'RESOURCE_OUTSIDE_ROOT:../../../outside.png',
    'RESOURCE_OUTSIDE_ROOT:file:///C:/secret.png',
    'RESOURCE_OUTSIDE_ROOT:https://evil.test/x.png'
  ]);
  assert.equal(result.issues[0].severity, 'error', 'errors sorted first');
});

test('failures: no root, missing file, parse error', async () => {
  const { rootRegistry, resolver } = makeResolver(async () => ({ status: 'cancelled' }));
  const noRoot = await resolver.load({ ownerId: 1, relPath: 'models/car.gltf', requestId: UUID_A });
  assert.equal(noRoot.status, 'failed');
  assert.equal(noRoot.issues[0].code, 'ROOT_MISSING');
  await rootRegistry.setRoot(root);
  const missing = await resolver.load({ ownerId: 1, relPath: 'models/nope.glb', requestId: UUID_A });
  assert.equal(missing.issues[0].code, 'RESOURCE_LOAD_FAILED');
  assert.equal(missing.issues[0].severity, 'error');
  const broken = await resolver.load({ ownerId: 1, relPath: 'models/broken.gltf', requestId: UUID_A });
  assert.equal(broken.issues[0].code, 'GLTF_PARSE_FAILED');
});

test('blend load creates a converted session that releases the lease on revoke', async () => {
  let released = 0;
  const glbPath = path.join(tmp.dir, 'converted.glb');
  await fs.writeFile(glbPath, 'x');
  const { rootRegistry, assetRegistry, resolver } = makeResolver(async ({ onProgress }) => {
    onProgress?.('cache-check');
    return { status: 'ready', glbPath, issues: [], fromCache: true, cacheKey: 'k', temp: false, release: async () => { released += 1; } };
  });
  await rootRegistry.setRoot(root);
  const stages = [];
  const result = await resolver.load({ ownerId: 7, relPath: 'scene.blend', requestId: UUID_A, onProgress: (stage) => stages.push(stage) });
  assert.equal(result.status, 'ready');
  assert.equal(result.format, 'blend');
  assert.equal(result.fromCache, true);
  assert.match(result.url, /^asset:\/\/[0-9a-f]{64}\/scene\.glb$/);
  assert.deepEqual(stages, ['cache-check']);
  await assetRegistry.release(7, result.assetId);
  assert.equal(released, 1);
});

test('a new load from the same owner cancels the previous one', async () => {
  let releaseCount = 0;
  const glbPath = path.join(tmp.dir, 'converted2.glb');
  await fs.writeFile(glbPath, 'x');
  const { rootRegistry, resolver } = makeResolver(
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
        setTimeout(() => resolve({ status: 'ready', glbPath, issues: [], fromCache: false, cacheKey: 'k', temp: false, release: async () => { releaseCount += 1; } }), 200);
      })
  );
  await rootRegistry.setRoot(root);
  const first = resolver.load({ ownerId: 1, relPath: 'scene.blend', requestId: UUID_A });
  const second = await resolver.load({ ownerId: 1, relPath: 'models/car.gltf', requestId: UUID_B });
  assert.equal(second.status, 'ready');
  assert.deepEqual(await first, { requestId: UUID_A, status: 'cancelled' });
  assert.equal(releaseCount, 0);
});

test('explicit cancel only works for the owner', async () => {
  const { rootRegistry, resolver } = makeResolver(
    ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true }))
  );
  await rootRegistry.setRoot(root);
  const pending = resolver.load({ ownerId: 1, relPath: 'scene.blend', requestId: UUID_A });
  await new Promise((resolve) => setTimeout(resolve, 20));
  resolver.cancel(2, UUID_A);
  const raced = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve('still-pending'), 50))]);
  assert.equal(raced, 'still-pending');
  resolver.cancel(1, UUID_A);
  assert.deepEqual(await pending, { requestId: UUID_A, status: 'cancelled' });
});

test('duplicate requestId: finishing the older load keeps the newer one cancellable', async () => {
  const { rootRegistry, resolver } = makeResolver(
    ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true }))
  );
  await rootRegistry.setRoot(root);
  const first = resolver.load({ ownerId: 1, relPath: 'scene.blend', requestId: UUID_A });
  const second = resolver.load({ ownerId: 2, relPath: 'scene.blend', requestId: UUID_A });
  resolver.cancelOwner(1);
  await first;
  resolver.cancel(2, UUID_A);
  assert.deepEqual(await second, { requestId: UUID_A, status: 'cancelled' });
});
