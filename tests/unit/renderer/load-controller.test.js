import test from 'node:test';
import assert from 'node:assert/strict';
import { LoadController } from '../../../src/renderer/state/load-controller.js';
import { EventBus } from '../../../src/renderer/core/event-bus.js';
import { events } from '../../../src/renderer/core/events.js';
import { IssueStore } from '../../../src/renderer/state/issue-store.js';
import { createScheduler } from '../../../src/renderer/viewport/render-scheduler.js';
import { loadModel } from '../../../src/renderer/viewport/model-loader.js';
import catalog from '../../../config/issue-catalog.json' with { type: 'json' };

const issue = { code: 'BLENDER_NOT_FOUND', severity: 'error', message: 'Blender missing', source: 'blender' };

function setup() {
  const bus = new EventBus();
  const store = new IssueStore(bus);
  const calls = [], cancelled = [], released = [], attached = [], disposed = [], history = [];
  const api = {
    loadModel(request) {
      const pending = Promise.withResolvers();
      calls.push({ ...request, ...pending });
      return pending.promise;
    },
    async cancelLoad(id) { cancelled.push(id); },
    async releaseAsset(id) { released.push(id); },
    onLoadProgress(listener) { this.progress = listener; return () => {}; }
  };
  for (const name of Object.values(events)) bus.on(name, payload => history.push({ name, payload }));
  const viewport = {
    attach(model) { attached.push(model); this.model = model; return !model.empty; },
    clear() { if (this.model) disposed.push(this.model); this.model = null; }
  };
  const controller = new LoadController({
    api, bus, store, catalog, viewport, dispose: model => disposed.push(model),
    parse(asset, signal, report) {
      const deferred = Promise.withResolvers();
      Object.assign(calls.find(call => call.requestId === asset.requestId), { deferred, signal, report });
      return deferred.promise;
    }
  });
  async function ready(index, issues = []) {
    const call = calls[index];
    call.resolve({ requestId: call.requestId, status: 'ready', assetId: call.relPath, issues });
    await Promise.resolve();
  }
  const last = name => history.filter(entry => entry.name === name).at(-1)?.payload;
  return { bus, api, controller, store, ready, last, calls, cancelled, released, attached, disposed, history };
}

test('A parsing, B pending, C wins, stale results release exactly once and never attach or publish', async () => {
  const state = setup();
  const { controller, calls, ready, api, last } = state;
  const a = controller.load('A');
  await ready(0);
  const b = controller.load('B');
  const c = controller.load('C');
  assert.ok(calls[0].signal.aborted);
  assert.deepEqual(state.cancelled, calls.slice(0, 2).map(call => call.requestId));
  assert.equal(new Set(calls.map(call => call.requestId)).size, 3);
  api.progress({ requestId: calls[2].requestId, stage: 'opening' });
  api.progress({ requestId: calls[0].requestId, stage: 'auditing' });
  assert.equal(last(events.progress), 'opening');
  await ready(2);
  calls[2].deferred.resolve('C');
  await c;
  calls[0].report([issue]);
  calls[0].deferred.resolve('A');
  await ready(1, [issue]);
  await Promise.all([a, b]);
  assert.deepEqual(state.attached, ['C']);
  assert.deepEqual(state.disposed, ['A']);
  assert.deepEqual(state.released, ['A', 'B']);
  assert.deepEqual(state.store.items, []);
  assert.equal(state.history.some(entry => entry.name === events.failed), false);
  controller.clear();
  assert.deepEqual(state.disposed, ['A', 'C']);
  assert.deepEqual(state.released, ['A', 'B', 'C']);
});
test('fatal backend failure expands, next successful load collapses and reports empty geometry', async () => {
  const { controller, calls, last, ready, store } = setup();
  const first = controller.load('failed');
  calls[0].resolve({ requestId: calls[0].requestId, status: 'failed', issues: [issue] });
  await first;
  assert.deepEqual(last(events.issues), { items: [issue], expanded: true });
  assert.equal(last(events.failed), 'failed');
  const second = controller.load('empty');
  assert.deepEqual(store.items, []);
  await ready(1);
  calls[1].deferred.resolve({ empty: true });
  await second;
  assert.equal(store.items[0].code, 'NO_GEOMETRY');
  assert.equal(last(events.issues).expanded, false);
});
test('stale parser errors are silent and a current parse error releases its lease', async () => {
  const { controller, calls, ready, store, last, released } = setup();
  const old = controller.load('old');
  await ready(0);
  const current = controller.load('new');
  calls[0].deferred.reject(new Error('stale'));
  await old;
  assert.equal(last(events.failed), undefined);
  await ready(1);
  calls[1].deferred.reject(new Error('malformed'));
  await current;
  assert.deepEqual(released, ['old', 'new']);
  assert.equal(store.items[0].detail, 'malformed');
  assert.equal(last(events.issues).expanded, true);
});
test('mismatched replies are ignored and revoked', async () => {
  const { controller, calls, released, store } = setup();
  const pending = controller.load('one');
  calls[0].resolve({ requestId: 'wrong', status: 'ready', issues: [issue], assetId: 'unused' });
  await pending;
  assert.deepEqual(released, ['unused']);
  assert.deepEqual(store.items, []);
});
test('context loss releases model, restore retries selection unless root cleared', async () => {
  const { controller, calls, bus, ready, store, released } = setup();
  const pending = controller.load('model');
  await ready(0);
  calls[0].deferred.resolve('model');
  await pending;
  bus.emit(events.lost);
  assert.deepEqual(released, ['model']);
  assert.equal(store.items[0].code, 'WEBGL_CONTEXT_LOST');
  bus.emit(events.restored);
  assert.equal(calls[1].relPath, 'model');
  bus.emit(events.lost);
  controller.clear();
  bus.emit(events.restored);
  assert.equal(calls.length, 2);
});
test('on-demand scheduling coalesces invalidations, sleeps, and pauses on loss', () => {
  let frame, requests = 0, renders = 0;
  const scheduler = createScheduler(() => ++renders === 1,
    callback => { frame = callback; return ++requests; }, () => { frame = null; });
  scheduler.invalidate();
  scheduler.invalidate();
  assert.equal(requests, 1);
  frame();
  frame();
  assert.equal(requests, 2);
  scheduler.invalidate();
  scheduler.pause();
  scheduler.invalidate();
  assert.equal(frame, null);
  scheduler.resume();
  assert.equal(requests, 4);
});
for (const name of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']) {
  test('loader detects required ' + name + ' before decoding', async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      asset: { version: '2.0' }, extensionsUsed: [name], extensionsRequired: [name]
    }));
    await assert.rejects(loadModel({ url: 'asset://session/model.gltf', format: 'gltf' },
      new AbortController().signal, () => {}, catalog), { code: 'UNSUPPORTED_EXTENSION', message: name });
  });
}
test('denied model fetch reports outside-root issue without session token', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  const issues = [];
  await assert.rejects(loadModel({ url: 'asset://session/model.glb', format: 'glb' },
    new AbortController().signal, items => issues.push(...items), catalog));
  assert.equal(issues[0].code, 'RESOURCE_OUTSIDE_ROOT');
  assert.equal(issues[0].resource, '/model.glb');
});

for (const [status, code] of [[403, 'RESOURCE_OUTSIDE_ROOT'], [404, 'RESOURCE_LOAD_FAILED']]) {
  test('external buffer HTTP ' + status + ' reports the resolved resource', async t => {
    const url = 'asset://session/models/model.gltf';
    const document = {
      asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ uri: '../data/mesh.bin', byteLength: 36 }]
    };
    t.mock.method(globalThis, 'fetch', async request => request === url
      ? Response.json(document) : new Response(null, { status }));
    const issues = [];
    await assert.rejects(loadModel({ url, format: 'gltf' }, new AbortController().signal,
      items => issues.push(...items), catalog));
    assert.equal(issues[0].code, code);
    assert.equal(issues[0].resource, '/data/mesh.bin');
  });
}
