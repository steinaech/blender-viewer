import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AssetRegistry, ASSET_ID_PATTERN, TOKEN_PATTERN } from '../../../src/main/services/asset-registry.js';
import { createAssetProtocolHandler } from '../../../src/main/protocols/asset-protocol.js';
import { APP_ORIGIN, createAppProtocolHandler, createMountTable, resolveAppUrl } from '../../../src/main/protocols/app-protocol.js';
import { createAppPaths } from '../../../src/main/app-paths.js';
import { relKey } from '../../../src/main/security/safe-path.js';
import { encodeRelPathForUrl } from '../../../src/shared/formats.js';
import { makeTmpDir, writeTree } from '../../helpers/tmp-dir.js';
import { PROJECT_ROOT } from '../../helpers/config.js';

/** @type {{ dir: string, cleanup: () => Promise<void> }} */
let tmp;
let root;
const encode = (/** @type {string[]} */ parts) => encodeRelPathForUrl(parts.join('/'));

before(async () => {
  tmp = await makeTmpDir();
  root = path.join(tmp.dir, 'root');
  await writeTree(tmp.dir, {
    'root/models/car.gltf': '{"asset":{"version":"2.0"}}',
    'root/models/car.bin': 'BIN!',
    'root/textures/paint #1.png': 'PNG!',
    'root/textures/unreferenced.png': 'nope',
    'outside/secret.png': 'SECRET',
    'cache/k.glb': 'GLBDATA'
  });
  await fs.symlink(path.join(tmp.dir, 'outside'), path.join(root, 'link'), 'junction');
});

after(() => tmp.cleanup());

function nativeSession(registry, ownerId = 1, extra = []) {
  const allowedList = [['models', 'car.gltf'], ['models', 'car.bin'], ['textures', 'paint #1.png'], ['textures', 'missing.png'], ...extra];
  const allowed = new Map(allowedList.map((segments) => [relKey(segments), segments]));
  return registry.createNativeSession({ ownerId, rootReal: root, modelSegments: ['models', 'car.gltf'], allowed }, encode);
}

const get = (handler, url, method = 'GET') => handler(new Request(url, { method }));

test('asset registry issues random tokens/assetIds and enforces ownership', async () => {
  const registry = new AssetRegistry();
  let revoked = 0;
  const a = registry.createConvertedSession({ ownerId: 1, filePath: 'x', onRevoke: () => { revoked += 1; } });
  const b = registry.createConvertedSession({ ownerId: 2, filePath: 'y' });
  assert.match(a.assetId, ASSET_ID_PATTERN);
  const token = new URL(a.url).hostname;
  assert.match(token, TOKEN_PATTERN);
  assert.ok(a.url.endsWith('/scene.glb'));
  assert.notEqual(a.url, b.url);
  assert.equal(await registry.release(2, a.assetId), false, 'other owner cannot release');
  assert.equal(await registry.release(1, a.assetId), true);
  assert.equal(revoked, 1);
  assert.equal(registry.getByToken(token), null);
  await registry.revokeOwner(2);
  assert.equal(registry.size, 0);
});

test('converted session serves only scene.glb with correct headers', async () => {
  const registry = new AssetRegistry();
  const handler = createAssetProtocolHandler({ assetRegistry: registry, allowedOrigin: APP_ORIGIN });
  const { url } = registry.createConvertedSession({ ownerId: 1, filePath: path.join(tmp.dir, 'cache', 'k.glb') });
  const response = await get(handler, url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), APP_ORIGIN);
  assert.equal(await response.text(), 'GLBDATA');
  const head = await get(handler, url, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '7');
  assert.equal(await head.text(), '');
  const base = url.replace('/scene.glb', '');
  assert.equal((await get(handler, `${base}/other.glb`)).status, 403);
  assert.equal((await get(handler, `${base}/scene.glb/x`)).status, 403);
  assert.equal((await get(handler, url, 'POST')).status, 405);
});

test('unknown or revoked tokens return 404', async () => {
  const registry = new AssetRegistry();
  const handler = createAssetProtocolHandler({ assetRegistry: registry, allowedOrigin: APP_ORIGIN });
  assert.equal((await get(handler, `asset://${'a'.repeat(64)}/scene.glb`)).status, 404);
  assert.equal((await get(handler, 'asset://short/scene.glb')).status, 404);
  const session = nativeSession(registry);
  await registry.release(1, session.assetId);
  assert.equal((await get(handler, session.url)).status, 404);
});

test('native session serves model + referenced resources only', async () => {
  const registry = new AssetRegistry();
  const handler = createAssetProtocolHandler({ assetRegistry: registry, allowedOrigin: APP_ORIGIN });
  const session = nativeSession(registry, 1, [['link', 'secret.png']]);
  const base = new URL(session.url);
  assert.equal(session.url, `asset://${base.hostname}/models/car.gltf`);
  const model = await get(handler, session.url);
  assert.equal(model.status, 200);
  assert.equal(model.headers.get('content-type'), 'model/gltf+json');
  // Relative resolution exactly like GLTFLoader: new URL(uri, modelUrl).
  const bin = await get(handler, new URL('car.bin', session.url).href);
  assert.equal(await bin.text(), 'BIN!');
  const texture = await get(handler, new URL('../textures/paint%20%231.png', session.url).href);
  assert.equal(texture.status, 200);
  assert.equal(texture.headers.get('content-type'), 'image/png');
  assert.equal((await get(handler, new URL('../TEXTURES/PAINT%20%231.PNG', session.url).href)).status, 200, 'case-insensitive');
  assert.equal((await get(handler, new URL('../textures/unreferenced.png', session.url).href)).status, 403, 'unreferenced file');
  assert.equal((await get(handler, new URL('../textures/missing.png', session.url).href)).status, 404, 'referenced but missing');
  assert.equal((await get(handler, `asset://${base.hostname}/link/secret.png`)).status, 403, 'junction escape blocked at serve time');
  assert.equal((await get(handler, `asset://${base.hostname}/models/..%2F..%2Foutside%2Fsecret.png`)).status, 403);
  assert.equal((await get(handler, `asset://${base.hostname}/%2e%2e/outside/secret.png`)).status, 403);
  assert.equal((await get(handler, `asset://${base.hostname}/models/car.gltf%3Aads`)).status, 403);
  assert.equal((await get(handler, `asset://${base.hostname}/C%3A/Windows/win.ini`)).status, 403);
});

test('app protocol maps the mount table and blocks traversal', async () => {
  const paths = createAppPaths({ isPackaged: false, userDataDir: tmp.dir });
  const mounts = createMountTable(paths);
  assert.deepEqual(resolveAppUrl('app://bundle/', mounts), { filePath: path.join(PROJECT_ROOT, 'src', 'renderer', 'index.html') });
  assert.deepEqual(resolveAppUrl('app://bundle/shared/formats.js', mounts), { filePath: path.join(PROJECT_ROOT, 'src', 'shared', 'formats.js') });
  assert.deepEqual(resolveAppUrl('app://bundle/config/app.json', mounts), { filePath: path.join(PROJECT_ROOT, 'config', 'app.json') });
  assert.deepEqual(resolveAppUrl('app://bundle/vendor/three/build/three.module.js', mounts), {
    filePath: path.join(PROJECT_ROOT, 'node_modules', 'three', 'build', 'three.module.js')
  });
  assert.deepEqual(resolveAppUrl('app://bundle/vendor/three/addons/loaders/GLTFLoader.js', mounts), {
    filePath: path.join(PROJECT_ROOT, 'node_modules', 'three', 'examples', 'jsm', 'loaders', 'GLTFLoader.js')
  });
  assert.deepEqual(resolveAppUrl('app://bundle/shared/..%2F..%2Fpackage.json', mounts), { status: 403 });
  assert.deepEqual(resolveAppUrl('app://other/index.html', mounts), { status: 404 });

  const handler = createAppProtocolHandler({
    mounts,
    fetchFile: async (fileUrl) => {
      const data = await fs.readFile(new URL(fileUrl));
      return new Response(data, { headers: { 'content-length': String(data.length) } });
    }
  });
  const response = await get(handler, 'app://bundle/shared/formats.js');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await response.text(), /getModelFormat/);
  const json = await get(handler, 'app://bundle/config/app.json');
  assert.equal(json.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal((await get(handler, 'app://bundle/shared/missing.js')).status, 404);
  assert.equal((await get(handler, 'app://bundle/shared/formats.js', 'DELETE')).status, 405);
});
