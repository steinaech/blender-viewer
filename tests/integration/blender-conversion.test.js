/**
 * Real headless Blender integration tests. Skipped when Blender is not installed.
 * Set BLENDER_PATH to force a specific blender.exe.
 */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BlenderRunner } from '../../src/main/services/blender-runner.js';
import { ConversionService } from '../../src/main/services/conversion-service.js';
import { compileLogFilters } from '../../src/main/services/conversion-report.js';
import { GlbCache } from '../../src/main/services/glb-cache.js';
import { readGlbJson, validateGlbFile } from '../../src/main/util/glb-header.js';
import { APP_CONFIG, EXPORTER_OPTIONS, ISSUE_CATALOG, LOG_FILTERS, PROJECT_ROOT } from '../helpers/config.js';
import { buildFixtures, isProcessAlive, locateBlender } from '../helpers/blender-env.js';
import { makeTmpDir } from '../helpers/tmp-dir.js';

const SCRIPT_DIR = path.join(PROJECT_ROOT, 'resources', 'blender');
const blender = await locateBlender();
const skip = blender.found ? false : `Blender not found (${blender.error ?? 'no install'})`;
const SUITE_TIMEOUT_MS = 600000;
const MS_PER_SECOND = 1000;

describe('headless Blender conversion', { skip, timeout: SUITE_TIMEOUT_MS }, () => {
  /** @type {{ dir: string, cleanup: () => Promise<void> }} */
  let tmp;
  /** @type {Record<string, string>} */
  let fixtures;
  /** @type {GlbCache} */
  let cache;
  /** @type {number[]} */
  const spawnedPids = [];
  let runCount = 0;

  /** @param {{ timeoutMs?: number }} [options] */
  const makeService = (options = {}) => {
    const realRunner = new BlenderRunner(APP_CONFIG.blender);
    return new ConversionService({
      locator: { getStatus: async () => blender },
      runner: {
        run: (opts) => {
          runCount += 1;
          return realRunner.run({ ...opts, onSpawn: (pid) => spawnedPids.push(pid) });
        }
      },
      cache,
      catalog: ISSUE_CATALOG,
      filters: compileLogFilters(LOG_FILTERS),
      exportScriptPath: path.join(SCRIPT_DIR, 'export_glb.py'),
      scriptHashPaths: [path.join(SCRIPT_DIR, 'export_glb.py'), path.join(SCRIPT_DIR, 'export_support.py')],
      exporterOptionsPath: path.join(SCRIPT_DIR, 'exporter-options.json'),
      exporterOptions: EXPORTER_OPTIONS.options,
      timeoutMs: options.timeoutMs ?? APP_CONFIG.blender.conversionTimeoutMs,
      cacheSchemaVersion: APP_CONFIG.cache.cacheSchemaVersion,
      maxIssues: APP_CONFIG.diagnostics.maxIssues
    });
  };
  /** @type {ConversionService} */
  let service;

  /** @param {string} source */
  const convertReady = async (source) => {
    const stages = [];
    const result = await service.convert({ sourcePath: source, onProgress: (stage) => stages.push(stage) });
    assert.equal(result.status, 'ready', JSON.stringify(result, null, 2));
    return { result: /** @type {import('../../src/main/services/conversion-service.js').ConversionReady} */ (result), stages };
  };

  before(async () => {
    tmp = await makeTmpDir('bv-blender-');
    fixtures = buildFixtures(/** @type {string} */ (blender.path), path.join(tmp.dir, 'fixtures'));
    cache = new GlbCache({ dir: path.join(tmp.dir, 'cache'), fallbackTmpDir: path.join(tmp.dir, 'fallback'), config: APP_CONFIG.cache });
    await cache.init();
    service = makeService();
  });

  after(async () => {
    await tmp?.cleanup();
  });

  test('multi-object file with packed texture exports every object and the image', async () => {
    const { result, stages } = await convertReady(fixtures.multiObjectPacked);
    assert.equal(result.fromCache, false);
    assert.deepEqual(stages, ['cache-check', 'starting-blender', 'opening', 'auditing', 'exporting', 'finalizing']);
    assert.ok((await validateGlbFile(result.glbPath)).ok);
    const json = /** @type {any} */ (await readGlbJson(result.glbPath));
    assert.equal(json.meshes.length, 3);
    assert.deepEqual(json.nodes.map((node) => node.name).sort(), ['Cone', 'Cube', 'Sphere']);
    assert.equal(json.images.length, 1, 'packed texture embedded');
    assert.ok(json.images[0].bufferView !== undefined, 'image embedded in GLB, not external');
    assert.equal(result.issues.filter((issue) => issue.severity === 'error').length, 0);
    assert.ok(
      result.issues.some((issue) => issue.code === 'EXPORT_WARNING' && /tangents/i.test(issue.message)),
      'exporter log warning captured once'
    );
    assert.equal(result.issues.filter((issue) => /tangents/i.test(issue.message)).length, 1, 'stdout echo deduped');
    assert.ok(!result.issues.some((issue) => issue.code === 'EXPORTER_OPTION_UNSUPPORTED'), JSON.stringify(result.issues));
    await result.release();
  });

  test('external relative texture is embedded and tracked as a dependency', async () => {
    const { result } = await convertReady(fixtures.externalTexture);
    const json = /** @type {any} */ (await readGlbJson(result.glbPath));
    assert.equal(json.images.length, 1);
    assert.equal(result.issues.length, 0, JSON.stringify(result.issues));
    const meta = JSON.parse(await fs.readFile(cache.metaPath(result.cacheKey), 'utf8'));
    assert.ok(
      meta.dependencies.some((dep) => dep.path.toLowerCase() === fixtures.externalTexturePng.toLowerCase() && dep.exists),
      JSON.stringify(meta.dependencies)
    );
    await result.release();
  });

  test('missing texture yields MISSING_TEXTURE warning but still converts', async () => {
    const { result } = await convertReady(fixtures.missingTexture);
    const missing = result.issues.find((issue) => issue.code === 'MISSING_TEXTURE');
    assert.ok(missing, JSON.stringify(result.issues));
    assert.equal(missing.severity, 'warning');
    assert.match(missing.resource, /does_not_exist\.png/);
    assert.ok((await validateGlbFile(result.glbPath)).ok);
    await result.release();
  });

  test('multi-scene file exports all scenes (use_active_scene: false)', async () => {
    const { result } = await convertReady(fixtures.multiScene);
    const json = /** @type {any} */ (await readGlbJson(result.glbPath));
    assert.equal(json.scenes.length, 2);
    assert.deepEqual(json.scenes.map((scene) => scene.name).sort(), ['SceneA', 'SceneB']);
    await result.release();
  });

  test('empty scene reports NO_GEOMETRY', async () => {
    const { result } = await convertReady(fixtures.emptyScene);
    assert.ok(result.issues.some((issue) => issue.code === 'NO_GEOMETRY'), JSON.stringify(result.issues));
    await result.release();
  });

  test('cache hit skips Blender and restores issues; edits invalidate', async () => {
    const before = runCount;
    const { result: hit } = await convertReady(fixtures.missingTexture);
    assert.equal(hit.fromCache, true);
    assert.equal(runCount, before, 'no Blender spawn on cache hit');
    assert.ok(hit.issues.some((issue) => issue.code === 'MISSING_TEXTURE'), 'warnings restored from cache');
    await hit.release();

    // A previously missing texture that now exists invalidates the entry.
    await fs.mkdir(path.dirname(fixtures.missingTexturePng), { recursive: true });
    await fs.copyFile(fixtures.externalTexturePng, fixtures.missingTexturePng);
    const { result: appeared } = await convertReady(fixtures.missingTexture);
    assert.equal(appeared.fromCache, false);
    assert.ok(!appeared.issues.some((issue) => issue.code === 'MISSING_TEXTURE'), JSON.stringify(appeared.issues));
    await appeared.release();

    // Editing an external texture invalidates.
    const { result: externalHit } = await convertReady(fixtures.externalTexture);
    assert.equal(externalHit.fromCache, true);
    await externalHit.release();
    await fs.appendFile(fixtures.externalTexturePng, Buffer.from([0]));
    const { result: externalMiss } = await convertReady(fixtures.externalTexture);
    assert.equal(externalMiss.fromCache, false);
    await externalMiss.release();

    // Touching the source mtime invalidates.
    const later = new Date(Date.now() + 60 * MS_PER_SECOND);
    await fs.utimes(fixtures.multiScene, later, later);
    const { result: touched } = await convertReady(fixtures.multiScene);
    assert.equal(touched.fromCache, false);
    await touched.release();
  });

  test('cancellation kills Blender (no orphan process) and leaves no temp files', async () => {
    const source = path.join(path.dirname(fixtures.multiObjectPacked), 'cancel_me.blend');
    await fs.copyFile(fixtures.multiObjectPacked, source);
    const controller = new AbortController();
    const pidsBefore = spawnedPids.length;
    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    const pending = service.convert({
      sourcePath: source,
      signal: controller.signal,
      onProgress: (stage) => {
        if (stage === 'starting-blender' || stage === 'opening') resolveStarted();
      }
    });
    await started;
    for (let attempt = 0; attempt < 50 && spawnedPids.length === pidsBefore; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    const pid = spawnedPids[spawnedPids.length - 1];
    assert.ok(spawnedPids.length > pidsBefore, 'Blender was spawned');
    controller.abort();
    assert.deepEqual(await pending, { status: 'cancelled' });
    for (let attempt = 0; attempt < 50 && service.jobs.size > 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(service.jobs.size, 0, 'export job finished');
    assert.equal(isProcessAlive(pid), false, `blender.exe pid ${pid} must be gone`);
    assert.deepEqual(await fs.readdir(cache.tmpDir), [], 'temp files cleaned');
  });

  test('timeout produces CONVERSION_TIMEOUT', async () => {
    const source = path.join(path.dirname(fixtures.multiObjectPacked), 'timeout_me.blend');
    await fs.copyFile(fixtures.multiObjectPacked, source);
    const quick = makeService({ timeoutMs: 1 });
    const result = await quick.convert({ sourcePath: source });
    assert.equal(result.status, 'failed');
    assert.equal(/** @type {any} */ (result).issues[0].code, 'CONVERSION_TIMEOUT');
    const pid = spawnedPids[spawnedPids.length - 1];
    assert.equal(isProcessAlive(pid), false);
  });

  test('unreadable .blend reports BLEND_OPEN_FAILED', async () => {
    const source = path.join(tmp.dir, 'fixtures', 'garbage.blend');
    await fs.writeFile(source, 'this is not a blend file');
    const result = await service.convert({ sourcePath: source });
    assert.equal(result.status, 'failed');
    assert.ok(/** @type {any} */ (result).issues.some((issue) => issue.code === 'BLEND_OPEN_FAILED'), JSON.stringify(result));
  });
});
