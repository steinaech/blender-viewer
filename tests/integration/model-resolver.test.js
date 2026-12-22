/**
 * End-to-end: relPath → ModelResolver → asset:// URL → asset protocol handler,
 * resolving every glTF reference exactly like GLTFLoader (`new URL(uri, modelUrl)`).
 * The .blend case runs only when Blender is installed.
 */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createAssetProtocolHandler } from '../../src/main/protocols/asset-protocol.js';
import { APP_ORIGIN } from '../../src/main/protocols/app-protocol.js';
import { AssetRegistry } from '../../src/main/services/asset-registry.js';
import { BlenderRunner } from '../../src/main/services/blender-runner.js';
import { ConversionService } from '../../src/main/services/conversion-service.js';
import { compileLogFilters } from '../../src/main/services/conversion-report.js';
import { GlbCache } from '../../src/main/services/glb-cache.js';
import { ModelResolver } from '../../src/main/services/model-resolver.js';
import { ROOT_CHANGED_EVENT, RootRegistry } from '../../src/main/services/root-registry.js';
import { APP_CONFIG, EXPORTER_OPTIONS, ISSUE_CATALOG, LOG_FILTERS, PROJECT_ROOT } from '../helpers/config.js';
import { buildFixtures, locateBlender } from '../helpers/blender-env.js';
import { PNG_1X1, makeGlb, makeGltfJson, parseGlbJson, triangleBuffer } from '../helpers/gltf-fixtures.js';
import { makeTmpDir, writeTree } from '../helpers/tmp-dir.js';

const SCRIPT_DIR = path.join(PROJECT_ROOT, 'resources', 'blender');
const UUIDS = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
const OWNER = 1;
const SUITE_TIMEOUT_MS = 300000;
const blender = await locateBlender();

describe('model resolver + asset protocol', { timeout: SUITE_TIMEOUT_MS }, () => {
  /** @type {{ dir: string, cleanup: () => Promise<void> }} */
  let tmp;
  let root;
  /** @type {RootRegistry} */
  let rootRegistry;
  /** @type {AssetRegistry} */
  let assetRegistry;
  /** @type {ModelResolver} */
  let resolver;
  /** @type {(request: Request) => Promise<Response>} */
  let handle;
  /** @type {GlbCache} */
  let cache;

  const fetchAsset = (/** @type {string} */ url, method = 'GET') => handle(new Request(url, { method }));

  before(async () => {
    tmp = await makeTmpDir('bv-resolver-');
    root = path.join(tmp.dir, 'My Models #1');
    const gltf = makeGltfJson({ bufferUri: 'car%20body.bin', imageUris: ['../textures/paint%20%2350.png', 'sub/detail.png'] });
    const traversal = makeGltfJson({ bufferUri: '../../outside/secret.bin', imageUris: ['../../../outside/secret.png', 'file:///C:/Windows/win.ini'] });
    await writeTree(tmp.dir, {
      'My Models #1/vehicles/car.gltf': JSON.stringify(gltf),
      'My Models #1/vehicles/car body.bin': triangleBuffer(),
      'My Models #1/vehicles/sub/detail.png': PNG_1X1,
      'My Models #1/textures/paint #50.png': PNG_1X1,
      'My Models #1/textures/not-referenced.png': PNG_1X1,
      'My Models #1/evil/traversal.gltf': JSON.stringify(traversal),
      'My Models #1/embedded.glb': makeGlb(makeGltfJson({ bufferUri: 'vehicles/car%20body.bin' })),
      'outside/secret.bin': 'SECRET',
      'outside/secret.png': 'SECRET'
    });
    rootRegistry = new RootRegistry();
    assetRegistry = new AssetRegistry();
    cache = new GlbCache({ dir: path.join(tmp.dir, 'cache'), fallbackTmpDir: path.join(tmp.dir, 'fallback'), config: APP_CONFIG.cache });
    await cache.init();
    const conversionService = new ConversionService({
      locator: { getStatus: async () => blender },
      runner: new BlenderRunner(APP_CONFIG.blender),
      cache,
      catalog: ISSUE_CATALOG,
      filters: compileLogFilters(LOG_FILTERS),
      exportScriptPath: path.join(SCRIPT_DIR, 'export_glb.py'),
      scriptHashPaths: [path.join(SCRIPT_DIR, 'export_glb.py'), path.join(SCRIPT_DIR, 'export_support.py')],
      exporterOptionsPath: path.join(SCRIPT_DIR, 'exporter-options.json'),
      exporterOptions: EXPORTER_OPTIONS.options,
      timeoutMs: APP_CONFIG.blender.conversionTimeoutMs,
      cacheSchemaVersion: APP_CONFIG.cache.cacheSchemaVersion,
      maxIssues: APP_CONFIG.diagnostics.maxIssues
    });
    resolver = new ModelResolver({ rootRegistry, assetRegistry, conversionService, catalog: ISSUE_CATALOG, maxIssues: APP_CONFIG.diagnostics.maxIssues });
    rootRegistry.on(ROOT_CHANGED_EVENT, () => {
      resolver.cancelAll();
      assetRegistry.revokeAll();
    });
    handle = createAssetProtocolHandler({ assetRegistry, allowedOrigin: APP_ORIGIN });
    await rootRegistry.setRoot(root);
  });

  after(() => tmp?.cleanup());

  test('.gltf loads with relative buffers and textures resolved like GLTFLoader', async () => {
    const result = await resolver.load({ ownerId: OWNER, relPath: 'vehicles/car.gltf', requestId: UUIDS[0] });
    assert.equal(result.status, 'ready', JSON.stringify(result));
    assert.deepEqual(result.issues, []);
    const modelResponse = await fetchAsset(result.url);
    assert.equal(modelResponse.status, 200);
    const json = await modelResponse.json();
    for (const ref of [...json.buffers, ...json.images]) {
      const response = await fetchAsset(new URL(ref.uri, result.url).href);
      assert.equal(response.status, 200, ref.uri);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    const head = await fetchAsset(new URL(json.buffers[0].uri, result.url).href, 'HEAD');
    assert.equal(head.headers.get('content-length'), String(triangleBuffer().length));
    assert.equal((await fetchAsset(new URL('../textures/not-referenced.png', result.url).href)).status, 403, 'unreferenced sibling blocked');
    await assetRegistry.release(OWNER, result.assetId);
    assert.equal((await fetchAsset(result.url)).status, 404, 'released session is gone');
  });

  test('traversal / absolute references are blocked with 403 and reported', async () => {
    const result = await resolver.load({ ownerId: OWNER, relPath: 'evil/traversal.gltf', requestId: UUIDS[1] });
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.issues.map((issue) => issue.code), ['RESOURCE_OUTSIDE_ROOT', 'RESOURCE_OUTSIDE_ROOT', 'RESOURCE_OUTSIDE_ROOT']);
    const json = await (await fetchAsset(result.url)).json();
    // URL normalisation clamps `../..` at the token root; the clamped paths are not allowlisted.
    for (const uri of [json.buffers[0].uri, json.images[0].uri]) {
      const response = await fetchAsset(new URL(uri, result.url).href);
      assert.equal(response.status, 403, uri);
    }
    const token = new URL(result.url).hostname;
    for (const raw of ['/..%2F..%2Foutside%2Fsecret.png', '/%2e%2e/%2e%2e/outside/secret.png', '/evil/..%5C..%5Coutside%5Csecret.png', '/C%3A/Windows/win.ini']) {
      assert.equal((await fetchAsset(`asset://${token}${raw}`)).status, 403, raw);
    }
    await assetRegistry.release(OWNER, result.assetId);
  });

  test('.glb with external buffer reference is served', async () => {
    const result = await resolver.load({ ownerId: OWNER, relPath: 'embedded.glb', requestId: UUIDS[2] });
    assert.equal(result.status, 'ready');
    const glb = Buffer.from(await (await fetchAsset(result.url)).arrayBuffer());
    const json = parseGlbJson(glb);
    assert.equal((await fetchAsset(new URL(json.buffers[0].uri, result.url).href)).status, 200);
  });

  test('root change revokes every session', async () => {
    const result = await resolver.load({ ownerId: OWNER, relPath: 'vehicles/car.gltf', requestId: UUIDS[0] });
    assert.equal((await fetchAsset(result.url)).status, 200);
    await rootRegistry.setRoot(path.join(tmp.dir, 'outside'));
    assert.equal((await fetchAsset(result.url)).status, 404);
    await rootRegistry.setRoot(root);
  });

  test('.blend converts and streams through asset://<token>/scene.glb', { skip: blender.found ? false : 'Blender not found' }, async () => {
    const fixtures = buildFixtures(/** @type {string} */ (blender.path), path.join(root, 'blend'));
    const relPath = path.relative(root, fixtures.externalTexture).split(path.sep).join('/');
    const progress = [];
    const result = await resolver.load({ ownerId: OWNER, relPath, requestId: UUIDS[1], onProgress: (stage) => progress.push(stage) });
    assert.equal(result.status, 'ready', JSON.stringify(result));
    assert.equal(result.format, 'blend');
    assert.match(result.url, /^asset:\/\/[0-9a-f]{64}\/scene\.glb$/);
    assert.ok(progress.includes('exporting'));
    const response = await fetchAsset(result.url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'model/gltf-binary');
    const json = parseGlbJson(Buffer.from(await response.arrayBuffer()));
    assert.equal(json.images.length, 1);
    const token = new URL(result.url).hostname;
    assert.equal((await fetchAsset(`asset://${token}/other.glb`)).status, 403);
    const key = [...cache.pins.keys()][0];
    assert.ok(key && cache.isPinned(key), 'active key pinned');
    await assetRegistry.release(OWNER, result.assetId);
    assert.equal(cache.pins.size, 0, 'pin released with the session');
    await fs.rm(path.join(root, 'blend'), { recursive: true, force: true });
  });
});
