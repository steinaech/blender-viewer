import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BlenderRunner } from '../../../src/main/services/blender-runner.js';
import { ConversionService } from '../../../src/main/services/conversion-service.js';
import { compileLogFilters } from '../../../src/main/services/conversion-report.js';
import { GlbCache } from '../../../src/main/services/glb-cache.js';
import { APP_CONFIG, FAKE_BLENDER, ISSUE_CATALOG, LOG_FILTERS, PROJECT_ROOT } from '../../helpers/config.js';
import { makeTmpDir } from '../../helpers/tmp-dir.js';

const SCRIPT_DIR = path.join(PROJECT_ROOT, 'resources', 'blender');
const LONG_TIMEOUT_MS = 30000;

/**
 * Builds a service whose runner injects `fake` behaviour into each job.
 * @param {{ fake?: object | (() => object), status?: object, timeoutMs?: number }} options
 */
async function setup(options = {}) {
  const tmp = await makeTmpDir();
  const cache = new GlbCache({ dir: path.join(tmp.dir, 'cache'), fallbackTmpDir: path.join(tmp.dir, 'fallback'), config: APP_CONFIG.cache });
  await cache.init();
  const realRunner = new BlenderRunner(APP_CONFIG.blender, { argsPrefix: [FAKE_BLENDER] });
  const runs = [];
  const runner = {
    run: (/** @type {any} */ opts) => {
      const fake = typeof options.fake === 'function' ? options.fake() : options.fake ?? { mode: 'ok' };
      runs.push(fake);
      return realRunner.run({ ...opts, blenderPath: process.execPath, job: { ...opts.job, fake } });
    }
  };
  const status = options.status ?? { found: true, path: process.execPath, version: '5.3.0', source: 'search' };
  const service = new ConversionService({
    locator: { getStatus: async () => /** @type {any} */ (status) },
    runner,
    cache,
    catalog: ISSUE_CATALOG,
    filters: compileLogFilters(LOG_FILTERS),
    exportScriptPath: path.join(SCRIPT_DIR, 'export_glb.py'),
    scriptHashPaths: [path.join(SCRIPT_DIR, 'export_glb.py'), path.join(SCRIPT_DIR, 'export_support.py')],
    exporterOptionsPath: path.join(SCRIPT_DIR, 'exporter-options.json'),
    exporterOptions: {},
    timeoutMs: options.timeoutMs ?? LONG_TIMEOUT_MS,
    cacheSchemaVersion: 1,
    maxIssues: 200
  });
  const source = path.join(tmp.dir, 'model.blend');
  await fs.writeFile(source, 'blend');
  const source2 = path.join(tmp.dir, 'other.blend');
  await fs.writeFile(source2, 'blend2');
  return { service, cache, runs, source, source2, tmp };
}

test('converts, caches and restores issues on cache hit', async () => {
  const ctx = await setup({ fake: { mode: 'ok', issues: [{ code: 'MISSING_TEXTURE', message: 'gone', resource: '//t.png' }] } });
  try {
    const stages = [];
    const first = await ctx.service.convert({ sourcePath: ctx.source, onProgress: (stage) => stages.push(stage) });
    assert.equal(first.status, 'ready');
    assert.equal(first.fromCache, false);
    assert.equal(first.issues[0].code, 'MISSING_TEXTURE');
    assert.deepEqual(stages, ['cache-check', 'starting-blender', 'opening', 'auditing', 'exporting', 'finalizing']);
    assert.ok(ctx.cache.isPinned(first.cacheKey), 'active key is pinned');
    await first.release();
    assert.equal(ctx.cache.isPinned(first.cacheKey), false);

    const second = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(second.status, 'ready');
    assert.equal(second.fromCache, true);
    assert.equal(second.glbPath, first.glbPath);
    assert.equal(second.issues[0].code, 'MISSING_TEXTURE');
    assert.equal(ctx.runs.length, 1, 'cache hit does not spawn Blender');
    await second.release();
    assert.deepEqual(await fs.readdir(ctx.cache.tmpDir), [], 'no temp files left');

    const future = new Date(Date.now() + 60000);
    await fs.utimes(ctx.source, future, future);
    const third = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(third.fromCache, false, 'mtime change invalidates');
    await third.release();
  } finally {
    await ctx.tmp.cleanup();
  }
});

test('missing / invalid Blender produce actionable issues', async () => {
  const missing = await setup({ status: { found: false, path: null, version: null, source: 'none', error: 'not found' } });
  const invalid = await setup({ status: { found: false, path: 'X:\\b.exe', version: null, source: 'override', error: 'bad' } });
  try {
    const a = await missing.service.convert({ sourcePath: missing.source });
    assert.equal(a.status, 'failed');
    assert.equal(a.issues[0].code, 'BLENDER_NOT_FOUND');
    assert.equal(a.issues[0].action, 'open-blender-settings');
    const b = await invalid.service.convert({ sourcePath: invalid.source });
    assert.equal(b.issues[0].code, 'BLENDER_INVALID');
  } finally {
    await missing.tmp.cleanup();
    await invalid.tmp.cleanup();
  }
});

test('failed and invalid exports are not cached', async () => {
  const ctx = await setup({ fake: { mode: 'fail', issues: [{ code: 'BLEND_OPEN_FAILED', message: 'nope' }], exitCode: 3 } });
  const bad = await setup({ fake: { mode: 'bad-glb' } });
  try {
    const result = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(result.status, 'failed');
    assert.equal(result.issues[0].code, 'BLEND_OPEN_FAILED');
    const again = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(again.status, 'failed');
    assert.equal(ctx.runs.length, 2);
    const invalid = await bad.service.convert({ sourcePath: bad.source });
    assert.equal(invalid.status, 'failed');
    assert.ok(invalid.issues.some((issue) => issue.code === 'INVALID_GLB'));
  } finally {
    await ctx.tmp.cleanup();
    await bad.tmp.cleanup();
  }
});

test('timeout yields CONVERSION_TIMEOUT', async () => {
  const ctx = await setup({ fake: { mode: 'hang' }, timeoutMs: 300 });
  try {
    const result = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(result.status, 'failed');
    assert.equal(result.issues[0].code, 'CONVERSION_TIMEOUT');
  } finally {
    await ctx.tmp.cleanup();
  }
});

test('dedupes concurrent waiters for the same key; abort only kills when no waiters remain', async () => {
  let call = 0;
  const ctx = await setup({ fake: () => (++call === 1 ? { mode: 'hang' } : { mode: 'ok' }) });
  try {
    const a = new AbortController();
    const b = new AbortController();
    const first = ctx.service.convert({ sourcePath: ctx.source, signal: a.signal });
    const second = ctx.service.convert({ sourcePath: ctx.source, signal: b.signal });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(ctx.runs.length, 1, 'one export for both waiters');
    const [job] = ctx.service.jobs.values();
    a.abort();
    assert.deepEqual(await first, { status: 'cancelled' });
    assert.equal(job.controller.signal.aborted, false, 'export keeps running for the remaining waiter');
    b.abort();
    assert.deepEqual(await second, { status: 'cancelled' });
    assert.equal(job.controller.signal.aborted, true, 'export aborted once no waiters remain');
    assert.deepEqual(await job.promise, { status: 'cancelled' });
    assert.equal(ctx.service.jobs.size, 0);
    assert.deepEqual(await fs.readdir(ctx.cache.tmpDir), [], 'temp files cleaned after cancel');
  } finally {
    await ctx.tmp.cleanup();
  }
});

test('latest request wins: a new key cancels the stale export', async () => {
  let call = 0;
  const ctx = await setup({ fake: () => (++call === 1 ? { mode: 'hang' } : { mode: 'ok' }) });
  try {
    const stale = ctx.service.convert({ sourcePath: ctx.source });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const latest = await ctx.service.convert({ sourcePath: ctx.source2 });
    assert.equal(latest.status, 'ready');
    assert.deepEqual(await stale, { status: 'cancelled' });
    await latest.release();
  } finally {
    await ctx.tmp.cleanup();
  }
});

test('cache write failure falls back to the temp GLB with CACHE_WRITE_FAILED', async () => {
  const ctx = await setup({ fake: { mode: 'ok' } });
  try {
    ctx.cache.commit = async () => {
      throw new Error('disk full');
    };
    const result = await ctx.service.convert({ sourcePath: ctx.source });
    assert.equal(result.status, 'ready');
    assert.equal(result.temp, true);
    assert.ok(result.issues.some((issue) => issue.code === 'CACHE_WRITE_FAILED' && issue.severity === 'warning'));
    assert.ok(await fs.stat(result.glbPath));
    await result.release();
    await assert.rejects(fs.stat(result.glbPath), 'temp GLB deleted on release');
  } finally {
    await ctx.tmp.cleanup();
  }
});

test('pre-aborted request is cancelled immediately', async () => {
  const ctx = await setup();
  try {
    const controller = new AbortController();
    controller.abort();
    assert.deepEqual(await ctx.service.convert({ sourcePath: ctx.source, signal: controller.signal }), { status: 'cancelled' });
    assert.equal(ctx.runs.length, 0);
  } finally {
    await ctx.tmp.cleanup();
  }
});
