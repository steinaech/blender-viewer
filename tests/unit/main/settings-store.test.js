import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SettingsStore } from '../../../src/main/services/settings-store.js';
import { migrateSettings } from '../../../src/main/services/settings-migrations.js';
import { makeTmpDir } from '../../helpers/tmp-dir.js';

const retry = { retryCount: 2, retryDelayMs: 1 };
const defaults = { treePaneWidth: 280 };

async function withStore(fn) {
  const tmp = await makeTmpDir();
  const filePath = path.join(tmp.dir, 'settings.json');
  try {
    await fn(filePath, () => new SettingsStore({ filePath, defaults, retry, now: () => 1234 }), tmp.dir);
  } finally {
    await tmp.cleanup();
  }
}

test('missing file yields defaults', async () => {
  await withStore(async (_file, create) => {
    const store = create();
    const settings = await store.load();
    assert.deepEqual(settings, {
      schemaVersion: 1,
      lastRootDir: null,
      blenderPathOverride: null,
      ui: { treePaneWidth: 280, inspectorPaneWidth: 280, inspectorSplitRatio: 0.5 },
      window: null
    });
  });
});

test('update persists atomically and reloads', async () => {
  await withStore(async (file, create) => {
    const store = create();
    await store.load();
    await store.update((draft) => {
      draft.lastRootDir = 'C:\\Models';
      draft.ui.treePaneWidth = 333;
      draft.window = { width: 1000, height: 700, x: 10, y: 20, maximized: false };
    });
    const reloaded = await create().load();
    assert.equal(reloaded.lastRootDir, 'C:\\Models');
    assert.equal(reloaded.ui.treePaneWidth, 333);
    assert.deepEqual(reloaded.window, { width: 1000, height: 700, x: 10, y: 20, maximized: false });
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['settings.json']);
  });
});

test('corrupt file is backed up and defaults are used', async () => {
  await withStore(async (file, create, dir) => {
    await fs.writeFile(file, '{ not json');
    const store = create();
    const settings = await store.load();
    assert.equal(settings.lastRootDir, null);
    const names = await fs.readdir(dir);
    assert.ok(names.includes('settings.corrupt-1234.json'), names.join(','));
    assert.equal(store.lastRecoveryBackup, path.join(dir, 'settings.corrupt-1234.json'));
  });
});

test('unversioned legacy settings are migrated and rewritten', async () => {
  await withStore(async (file, create) => {
    await fs.writeFile(file, JSON.stringify({ lastRootDir: 'D:\\Old', treePaneWidth: 410 }));
    const settings = await create().load();
    assert.equal(settings.schemaVersion, 1);
    assert.equal(settings.lastRootDir, 'D:\\Old');
    assert.equal(settings.ui.treePaneWidth, 410);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).schemaVersion, 1);
  });
});

test('invalid field types are sanitized', async () => {
  await withStore(async (file, create) => {
    await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, lastRootDir: 5, blenderPathOverride: '', ui: { treePaneWidth: 'wide' }, window: { width: 'x' } }));
    const settings = await create().load();
    assert.equal(settings.lastRootDir, null);
    assert.equal(settings.blenderPathOverride, null);
    assert.equal(settings.ui.treePaneWidth, 280);
    assert.equal(settings.window, null);
  });
});

test('migrateSettings rejects future versions and missing steps', () => {
  assert.throws(() => migrateSettings({ schemaVersion: 99 }));
  assert.throws(() => migrateSettings({ schemaVersion: 0 }, [], 1));
  assert.deepEqual(migrateSettings({ schemaVersion: 1, a: 1 }), { settings: { schemaVersion: 1, a: 1 }, migrated: false });
});
