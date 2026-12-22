import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { computeCacheKey, hashFiles } from '../../../src/main/services/cache-key.js';
import { GlbCache, isDependencyUnchanged, isNetworkPath } from '../../../src/main/services/glb-cache.js';
import { makeGlb } from '../../helpers/gltf-fixtures.js';
import { makeTmpDir } from '../../helpers/tmp-dir.js';
import { APP_CONFIG } from '../../helpers/config.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const baseKeyInput = {
  cacheSchemaVersion: 1,
  source: { realPath: 'C:\\Models\\Car.blend', mtimeMs: 1000, size: 10 },
  scriptHash: 'a',
  optionsHash: 'b',
  blender: { path: 'C:\\Blender\\blender.exe', mtimeMs: 5, size: 6 }
};

test('cache key changes with every input and ignores path case', () => {
  const base = computeCacheKey(baseKeyInput);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(computeCacheKey({ ...baseKeyInput, source: { ...baseKeyInput.source, realPath: 'c:\\models\\car.BLEND' } }), base);
  const variants = [
    { ...baseKeyInput, cacheSchemaVersion: 2 },
    { ...baseKeyInput, source: { ...baseKeyInput.source, mtimeMs: 1001 } },
    { ...baseKeyInput, source: { ...baseKeyInput.source, size: 11 } },
    { ...baseKeyInput, source: { ...baseKeyInput.source, realPath: 'C:\\Models\\Other.blend' } },
    { ...baseKeyInput, scriptHash: 'c' },
    { ...baseKeyInput, optionsHash: 'c' },
    { ...baseKeyInput, blender: { ...baseKeyInput.blender, path: 'D:\\blender.exe' } },
    { ...baseKeyInput, blender: { ...baseKeyInput.blender, mtimeMs: 6 } },
    { ...baseKeyInput, blender: { ...baseKeyInput.blender, size: 7 } }
  ];
  const keys = new Set(variants.map(computeCacheKey));
  assert.equal(keys.size, variants.length);
  assert.ok(!keys.has(base));
});

test('hashFiles depends on file contents', async () => {
  const tmp = await makeTmpDir();
  try {
    const file = path.join(tmp.dir, 'a.py');
    await fs.writeFile(file, 'one');
    const first = await hashFiles([file]);
    await fs.writeFile(file, 'two');
    assert.notEqual(await hashFiles([file]), first);
  } finally {
    await tmp.cleanup();
  }
});

/**
 * @param {(ctx: { cache: GlbCache, dir: string, clock: { now: number }, makeTmpGlb: (bytes?: number) => Promise<string> }) => Promise<void>} fn
 * @param {Partial<typeof APP_CONFIG.cache>} [overrides]
 */
async function withCache(fn, overrides = {}) {
  const tmp = await makeTmpDir();
  const clock = { now: Date.now() };
  const cache = new GlbCache({
    dir: path.join(tmp.dir, 'cache'),
    fallbackTmpDir: path.join(tmp.dir, 'fallback'),
    config: { ...APP_CONFIG.cache, renameRetryDelayMs: 1, ...overrides },
    now: () => clock.now
  });
  await cache.init();
  let counter = 0;
  const makeTmpGlb = async (padBytes = 0) => {
    counter += 1;
    const file = path.join(cache.tmpDir, `t${counter}.glb`);
    await fs.writeFile(file, makeGlb({ asset: { version: '2.0' } }, Buffer.alloc(padBytes)));
    return file;
  };
  try {
    await fn({ cache, dir: path.join(tmp.dir, 'cache'), clock, makeTmpGlb });
  } finally {
    await tmp.cleanup();
  }
}

const key = (/** @type {string} */ c) => c.repeat(64);
const payload = (/** @type {any[]} */ dependencies = []) => ({
  sourcePath: 'C:\\x.blend',
  issues: [{ code: 'MISSING_TEXTURE', severity: 'warning', source: 'exporter', message: 'gone' }],
  dependencies,
  stats: {},
  blenderVersion: '5.3.0'
});

test('commit + lookup round trip restores issues', async () => {
  await withCache(async ({ cache, makeTmpGlb }) => {
    assert.equal(await cache.lookup(key('a')), null);
    const glbPath = await cache.commit(key('a'), await makeTmpGlb(), payload());
    const hit = await cache.lookup(key('a'));
    assert.equal(hit.glbPath, glbPath);
    assert.equal(hit.meta.issues[0].code, 'MISSING_TEXTURE');
  });
});

test('commit rejects invalid GLB and lookup ignores glb without meta', async () => {
  await withCache(async ({ cache, dir }) => {
    const bad = path.join(cache.tmpDir, 'bad.glb');
    await fs.writeFile(bad, 'nope');
    await assert.rejects(cache.commit(key('b'), bad, payload()));
    await fs.writeFile(path.join(dir, `${key('c')}.glb`), makeGlb({ asset: { version: '2.0' } }));
    assert.equal(await cache.lookup(key('c')), null);
  });
});

test('dependency revalidation: changed, deleted and newly-appearing files invalidate', async () => {
  await withCache(async ({ cache, makeTmpGlb, dir }) => {
    const texture = path.join(dir, '..', 'tex.png');
    await fs.writeFile(texture, 'abc');
    const stat = await fs.stat(texture);
    const appearing = path.join(dir, '..', 'later.png');
    const deps = [
      { path: texture, exists: true, mtimeMs: stat.mtimeMs, size: stat.size },
      { path: appearing, exists: false, mtimeMs: null, size: null }
    ];
    await cache.commit(key('d'), await makeTmpGlb(), payload(deps));
    assert.ok(await cache.lookup(key('d')));
    await fs.writeFile(appearing, 'now here');
    assert.equal(await cache.lookup(key('d')), null, 'previously missing file now exists');
    await fs.rm(appearing);
    assert.ok(await cache.lookup(key('d')));
    await fs.writeFile(texture, 'abcd');
    assert.equal(await cache.lookup(key('d')), null, 'texture size changed');
    assert.equal(await isDependencyUnchanged({ path: texture, exists: true, mtimeMs: 0, size: 4 }), false);
  });
});

test('network dependencies are never stat-ed (no SMB auth leak)', async () => {
  assert.equal(isNetworkPath('\\\\evil-host\\share\\tex.png'), true);
  assert.equal(isNetworkPath('//evil-host/share/tex.png'), true);
  assert.equal(isNetworkPath('C:\\tex.png'), false);
  assert.equal(await isDependencyUnchanged({ path: '\\\\evil-host\\share\\tex.png', exists: false, mtimeMs: null, size: null }), true);
});

test('failed rename never reuses an older artifact; failed meta write keeps the temp GLB', async () => {
  await withCache(async ({ cache, makeTmpGlb }) => {
    await cache.commit(key('9'), await makeTmpGlb(), payload());
    const second = await makeTmpGlb(8);
    const originalRetry = cache.config;
    cache.config = { ...originalRetry, renameRetryCount: 0 };
    // Swap in a directory at the target to force a rename failure.
    await fs.rm(cache.glbPath(key('9')));
    await fs.mkdir(cache.glbPath(key('9')));
    await assert.rejects(cache.commit(key('9'), second, payload()));
    assert.equal(await cache.lookup(key('9')), null, 'no stale entry left committed');
    await fs.rm(cache.glbPath(key('9')), { recursive: true });
    cache.config = originalRetry;

    const third = await makeTmpGlb();
    const metaDir = cache.metaPath(key('8'));
    await fs.mkdir(metaDir); // meta path is a directory → atomic meta write fails
    await assert.rejects(cache.commit(key('8'), third, payload()));
    assert.ok(await fs.stat(third), 'temp GLB moved back for fallback serving');
    await fs.rm(metaDir, { recursive: true });
  });
});

test('malformed meta and corrupted GLB are cache misses', async () => {
  await withCache(async ({ cache, makeTmpGlb }) => {
    await cache.commit(key('7'), await makeTmpGlb(), payload());
    const meta = JSON.parse(await fs.readFile(cache.metaPath(key('7')), 'utf8'));
    await fs.writeFile(cache.metaPath(key('7')), JSON.stringify({ ...meta, dependencies: [null] }));
    assert.equal(await cache.lookup(key('7')), null);
    await fs.writeFile(cache.metaPath(key('7')), JSON.stringify(meta));
    assert.ok(await cache.lookup(key('7')));
    const glb = await fs.readFile(cache.glbPath(key('7')));
    glb.write('XXXX', 0);
    await fs.writeFile(cache.glbPath(key('7')), glb);
    assert.equal(await cache.lookup(key('7')), null, 'same-size corrupted GLB rejected');
  });
});

test('evicts expired entries and LRU down to target, keeping pinned keys', async () => {
  await withCache(
    async ({ cache, makeTmpGlb, clock }) => {
      let entryBytes = 0;
      for (const c of ['1', '2', '3']) {
        await cache.commit(key(c), await makeTmpGlb(200), payload());
        clock.now += 1000;
        const date = new Date(clock.now);
        await fs.utimes(cache.metaPath(key(c)), date, date);
        entryBytes = Math.max(entryBytes, (await fs.stat(cache.glbPath(key(c)))).size + (await fs.stat(cache.metaPath(key(c)))).size);
      }
      // Over the max with 3 entries; evicting one gets under the target.
      cache.config = { ...cache.config, maxCacheBytes: entryBytes * 2.5, targetCacheBytes: entryBytes * 2.1 };
      cache.pin(key('1'));
      await cache.evict();
      assert.ok(await fs.stat(cache.glbPath(key('1'))), 'pinned oldest entry kept');
      await assert.rejects(fs.stat(cache.glbPath(key('2'))), 'unpinned LRU entry evicted');
      assert.ok(await fs.stat(cache.glbPath(key('3'))));
      cache.unpin(key('1'));
      clock.now += 31 * MS_PER_DAY;
      await cache.evict();
      await assert.rejects(fs.stat(cache.glbPath(key('1'))));
      await assert.rejects(fs.stat(cache.glbPath(key('3'))));
    },
    { maxCacheBytes: 1000, targetCacheBytes: 800 }
  );
});

test('removes orphans and stale temp files but keeps active temp', async () => {
  await withCache(async ({ cache, dir, clock }) => {
    await fs.writeFile(path.join(dir, `${key('e')}.glb`), 'orphan');
    await fs.writeFile(path.join(dir, `${key('f')}.json`), '{}');
    const paths = cache.makeTempPaths(key('g'));
    await fs.writeFile(paths.job, '{}');
    const stale = path.join(cache.tmpDir, 'stale.glb');
    await fs.writeFile(stale, 'old');
    clock.now += 25 * 60 * 60 * 1000;
    await cache.evict();
    await cache.cleanupTmp();
    const names = await fs.readdir(dir);
    assert.ok(!names.includes(`${key('e')}.glb`));
    assert.ok(!names.includes(`${key('f')}.json`));
    const tmpNames = await fs.readdir(cache.tmpDir);
    assert.ok(!tmpNames.includes('stale.glb'));
    assert.ok(tmpNames.includes(path.basename(paths.job)), 'active temp file protected');
    await cache.releaseTempPaths(paths);
    assert.deepEqual(await fs.readdir(cache.tmpDir), []);
  });
});

test('falls back to temp-only mode when the cache dir cannot be created', async () => {
  const tmp = await makeTmpDir();
  try {
    const blocker = path.join(tmp.dir, 'file');
    await fs.writeFile(blocker, 'x');
    const cache = new GlbCache({ dir: path.join(blocker, 'cache'), fallbackTmpDir: path.join(tmp.dir, 'fallback'), config: APP_CONFIG.cache });
    assert.equal(await cache.init(), false);
    assert.equal(cache.tmpDir, path.join(tmp.dir, 'fallback'));
    await assert.rejects(cache.commit(key('h'), 'x', payload()), /unavailable/);
    assert.equal(await cache.lookup(key('h')), null);
  } finally {
    await tmp.cleanup();
  }
});
