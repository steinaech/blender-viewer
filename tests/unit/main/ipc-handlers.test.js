import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createIpcHandlers } from '../../../src/main/ipc/ipc-handlers.js';
import { ValidationError } from '../../../src/main/ipc/validators.js';
import { AssetRegistry } from '../../../src/main/services/asset-registry.js';
import { ModelResolver } from '../../../src/main/services/model-resolver.js';
import { RootRegistry } from '../../../src/main/services/root-registry.js';
import { SettingsStore } from '../../../src/main/services/settings-store.js';
import { APP_CONFIG, ISSUE_CATALOG } from '../../helpers/config.js';
import { makeTmpDir, writeTree } from '../../helpers/tmp-dir.js';

const UUID = '33333333-3333-4333-8333-333333333333';

async function setup({ pickDir = null, pickExe = null, validate = null, initialRootDir = null } = {}) {
  const tmp = await makeTmpDir();
  await writeTree(tmp.dir, { 'root/a/model.glb': 'x', 'other/b/cube.glb': 'y' });
  let pendingInitial = initialRootDir;
  const settings = new SettingsStore({ filePath: path.join(tmp.dir, 'settings.json'), defaults: { treePaneWidth: 280 }, retry: { retryCount: 1, retryDelayMs: 1 } });
  await settings.load();
  const rootRegistry = new RootRegistry();
  const assetRegistry = new AssetRegistry();
  const modelResolver = new ModelResolver({ rootRegistry, assetRegistry, conversionService: { convert: async () => ({ status: 'cancelled' }) }, catalog: ISSUE_CATALOG, maxIssues: 200 });
  let invalidations = 0;
  const status = { found: true, path: 'C:\\b\\blender.exe', version: '5.3.0', source: 'search' };
  const locator = {
    getStatus: async () => status,
    invalidate: () => {
      invalidations += 1;
    },
    validateOverride: async (exe) => validate ?? { found: true, path: exe, version: '5.3.0', source: 'override' }
  };
  const handlers = createIpcHandlers({
    settings,
    rootRegistry,
    assetRegistry,
    modelResolver,
    locator: /** @type {any} */ (locator),
    scan: async (rootReal, name) => ({ root: { kind: 'dir', name, relPath: '', children: [] }, modelCount: 0, truncated: false, skipped: [], warnings: [] }),
    pickDirectory: async () => (pickDir === 'ROOT' ? path.join(tmp.dir, 'root') : pickDir),
    pickExecutable: async () => pickExe,
    getMaxTreePaneWidth: () => 800,
    limits: { maxRelPathLength: APP_CONFIG.validation.maxRelPathLength, minTreePaneWidth: APP_CONFIG.ui.minTreePaneWidth },
    consumeInitialRootDir: () => {
      const next = pendingInitial;
      pendingInitial = null;
      return next;
    }
  });
  const progress = [];
  const ctx = { ownerId: 1, sendProgress: (payload) => progress.push(payload) };
  return { tmp, settings, rootRegistry, handlers, ctx, progress, getInvalidations: () => invalidations };
}

test('pick root persists lastRootDir and restore reuses it', async () => {
  const s = await setup({ pickDir: 'ROOT' });
  try {
    const info = await s.handlers.rootPick(s.ctx);
    assert.equal(info.name, 'root');
    assert.equal(s.settings.get().lastRootDir, path.join(s.tmp.dir, 'root'));
    s.rootRegistry.clear();
    const restored = await s.handlers.rootRestore();
    assert.equal(restored.displayPath, path.join(s.tmp.dir, 'root'));
    const scan = await s.handlers.treeScan();
    assert.equal(scan.root.name, 'root');
  } finally {
    await s.tmp.cleanup();
  }
});

test('restore clears a vanished root; cancelled pick returns null', async () => {
  const s = await setup({ pickDir: null });
  try {
    assert.equal(await s.handlers.rootPick(s.ctx), null);
    await s.settings.update((draft) => {
      draft.lastRootDir = path.join(s.tmp.dir, 'gone');
    });
    assert.equal(await s.handlers.rootRestore(), null);
    assert.equal(s.settings.get().lastRootDir, null);
    assert.deepEqual(await s.handlers.treeScan(), { root: null, modelCount: 0, truncated: false, skipped: [], warnings: [] });
  } finally {
    await s.tmp.cleanup();
  }
});

test('model handlers validate arguments strictly', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.handlers.modelLoad(s.ctx, { relPath: '../x.glb', requestId: UUID }), ValidationError);
    await assert.rejects(s.handlers.modelLoad(s.ctx, { relPath: 'a/model.glb', requestId: 'nope' }), ValidationError);
    await assert.rejects(s.handlers.modelCancel(s.ctx, 'nope'), ValidationError);
    await assert.rejects(s.handlers.modelRelease(s.ctx, 'nope'), ValidationError);
    await s.handlers.modelRelease(s.ctx, 'f'.repeat(32));
    await s.rootRegistry.setRoot(path.join(s.tmp.dir, 'root'));
    const result = await s.handlers.modelLoad(s.ctx, { relPath: 'a/model.glb', requestId: UUID });
    assert.equal(result.status, 'failed', 'invalid glb content fails to parse');
    assert.equal(result.requestId, UUID);
  } finally {
    await s.tmp.cleanup();
  }
});

test('blender override pick validates before persisting; clear resets', async () => {
  const good = await setup({ pickExe: 'D:\\Blender\\blender.exe' });
  const bad = await setup({ pickExe: 'D:\\x.exe', validate: { found: false, path: 'D:\\x.exe', version: null, source: 'override', error: 'Not a Blender executable' } });
  try {
    await good.handlers.blenderPick(good.ctx);
    assert.equal(good.settings.get().blenderPathOverride, 'D:\\Blender\\blender.exe');
    assert.equal(good.getInvalidations(), 1);
    await good.handlers.blenderClearOverride();
    assert.equal(good.settings.get().blenderPathOverride, null);
    const status = await bad.handlers.blenderPick(bad.ctx);
    assert.equal(status.found, false);
    assert.equal(bad.settings.get().blenderPathOverride, null);
  } finally {
    await good.tmp.cleanup();
    await bad.tmp.cleanup();
  }
});

test('UI settings round trip with clamping', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.handlers.settingsGetUi(), { treePaneWidth: 280, inspectorPaneWidth: 280, inspectorSplitRatio: 0.5 });
    assert.deepEqual(await s.handlers.settingsSetUi(s.ctx, { treePaneWidth: 5000 }), { treePaneWidth: 800, inspectorPaneWidth: 280, inspectorSplitRatio: 0.5 });
    assert.deepEqual(await s.handlers.settingsSetUi(s.ctx, { treePaneWidth: 10 }), { treePaneWidth: APP_CONFIG.ui.minTreePaneWidth, inspectorPaneWidth: 280, inspectorSplitRatio: 0.5 });
    assert.deepEqual(await s.handlers.settingsSetUi(s.ctx, { inspectorPaneWidth: 400, inspectorSplitRatio: 0.7 }), {
      treePaneWidth: APP_CONFIG.ui.minTreePaneWidth,
      inspectorPaneWidth: 400,
      inspectorSplitRatio: 0.7
    });
    await assert.rejects(s.handlers.settingsSetUi(s.ctx, { treePaneWidth: Number.NaN }), ValidationError);
    const saved = JSON.parse(await fs.readFile(path.join(s.tmp.dir, 'settings.json'), 'utf8'));
    assert.equal(saved.ui.treePaneWidth, APP_CONFIG.ui.minTreePaneWidth);
    assert.equal(saved.ui.inspectorPaneWidth, 400);
    assert.equal(saved.ui.inspectorSplitRatio, 0.7);
  } finally {
    await s.tmp.cleanup();
  }
});

test('rootRestore prefers a valid initial CLI root and persists it', async () => {
  const s = await setup();
  try {
    const initialDir = path.join(s.tmp.dir, 'other');
    const savedDir = path.join(s.tmp.dir, 'root');
    await s.settings.update((draft) => {
      draft.lastRootDir = savedDir;
    });
    const customHandlers = createIpcHandlers({
      settings: s.settings,
      rootRegistry: s.rootRegistry,
      assetRegistry: new AssetRegistry(),
      modelResolver: /** @type {any} */ ({}),
      locator: /** @type {any} */ ({}),
      scan: async (rootReal, name) => ({ root: { kind: 'dir', name, relPath: '', children: [] }, modelCount: 0, truncated: false, skipped: [], warnings: [] }),
      pickDirectory: async () => null,
      pickExecutable: async () => null,
      getMaxTreePaneWidth: () => 800,
      limits: { maxRelPathLength: APP_CONFIG.validation.maxRelPathLength, minTreePaneWidth: APP_CONFIG.ui.minTreePaneWidth },
      consumeInitialRootDir: () => initialDir
    });
    const info = await customHandlers.rootRestore();
    assert.equal(info.name, 'other');
    assert.equal(info.displayPath, initialDir);
    assert.equal(s.settings.get().lastRootDir, initialDir);
  } finally {
    await s.tmp.cleanup();
  }
});

test('rootRestore falls back to lastRootDir if initial CLI root is invalid', async () => {
  const s = await setup();
  try {
    const savedDir = path.join(s.tmp.dir, 'root');
    const notADir = path.join(s.tmp.dir, 'root', 'a', 'model.glb');
    await s.settings.update((draft) => {
      draft.lastRootDir = savedDir;
    });
    const customHandlers = createIpcHandlers({
      settings: s.settings,
      rootRegistry: s.rootRegistry,
      assetRegistry: new AssetRegistry(),
      modelResolver: /** @type {any} */ ({}),
      locator: /** @type {any} */ ({}),
      scan: async (rootReal, name) => ({ root: { kind: 'dir', name, relPath: '', children: [] }, modelCount: 0, truncated: false, skipped: [], warnings: [] }),
      pickDirectory: async () => null,
      pickExecutable: async () => null,
      getMaxTreePaneWidth: () => 800,
      limits: { maxRelPathLength: APP_CONFIG.validation.maxRelPathLength, minTreePaneWidth: APP_CONFIG.ui.minTreePaneWidth },
      consumeInitialRootDir: () => notADir
    });
    const info = await customHandlers.rootRestore();
    assert.equal(info.name, 'root');
    assert.equal(info.displayPath, savedDir);
    assert.equal(await customHandlers.openRoot(notADir), null);
    assert.equal(await customHandlers.openRoot(path.join(s.tmp.dir, 'missing')), null);
  } finally {
    await s.tmp.cleanup();
  }
});
