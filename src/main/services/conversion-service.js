import fs from 'node:fs/promises';
import { realpathNative } from '../util/realpath.js';
import { createIssue } from '../../shared/issue-factory.js';
import { computeCacheKey, hashFiles } from './cache-key.js';
import { interpretConversion, readReportFile } from './conversion-report.js';
import { validateGlbFile } from '../util/glb-header.js';

/** @typedef {import('../../shared/contracts.js').Issue} Issue */
/** @typedef {import('../../shared/contracts.js').LoadStage} LoadStage */

/**
 * @typedef {Object} ConversionReady
 * @property {'ready'} status
 * @property {string} glbPath
 * @property {Issue[]} issues
 * @property {boolean} fromCache
 * @property {string} cacheKey
 * @property {boolean} temp           True when served from tmp/ after a failed cache write.
 * @property {() => Promise<void>} release  Unpins the cache key / deletes the temp GLB. Call exactly once.
 */
/** @typedef {{ status: 'failed', issues: Issue[] }} ConversionFailed */
/** @typedef {{ status: 'cancelled' }} ConversionCancelled */
/** @typedef {ConversionReady | ConversionFailed | ConversionCancelled} ConversionResult */

/**
 * @typedef {{ status: 'ready', glbPath: string, issues: Issue[], temp: boolean } | ConversionFailed | ConversionCancelled} JobResult
 */

/**
 * @typedef {Object} Job
 * @property {string} key
 * @property {AbortController} controller
 * @property {number} waiters
 * @property {Set<(stage: LoadStage) => void>} listeners
 * @property {LoadStage | null} lastStage  Replayed to waiters that join mid-export.
 * @property {Promise<JobResult>} promise
 */

const CANCELLED = /** @type {ConversionCancelled} */ (Object.freeze({ status: 'cancelled' }));

/**
 * Converts `.blend` files to cached GLBs.
 * - one export at a time; the latest request wins and cancels the stale export
 * - concurrent requests for the same cache key share one export (waiter counting)
 * - active keys are pinned against eviction while sessions use them
 */
export class ConversionService {
  /**
   * @param {{
   *   locator: { getStatus: () => Promise<import('../../shared/contracts.js').BlenderStatus> },
   *   runner: { run: (opts: import('./blender-runner.js').RunExportOptions) => Promise<import('./blender-runner.js').RunExportResult> },
   *   cache: import('./glb-cache.js').GlbCache,
   *   catalog: import('../config/load-config.js').IssueCatalog,
   *   filters: import('./conversion-report.js').CompiledLogFilters,
   *   exportScriptPath: string,
   *   scriptHashPaths: string[],
   *   exporterOptionsPath: string,
   *   exporterOptions: Record<string, unknown>,
   *   timeoutMs: number,
   *   cacheSchemaVersion: number,
   *   maxIssues: number
   * }} options
   */
  constructor(options) {
    this.options = options;
    /** @type {Map<string, Job>} */
    this.jobs = new Map();
    /** @type {Promise<{ scriptHash: string, optionsHash: string }> | null} */
    this.hashes = null;
    /** @type {Map<string, number>} */
    this.tempRefs = new Map();
    /** @type {Promise<unknown>} */
    this.admission = Promise.resolve();
  }

  #getHashes() {
    if (!this.hashes) {
      this.hashes = Promise.all([hashFiles(this.options.scriptHashPaths), hashFiles([this.options.exporterOptionsPath])]).then(
        ([scriptHash, optionsHash]) => ({ scriptHash, optionsHash })
      );
      this.hashes.catch(() => {
        this.hashes = null;
      });
    }
    return this.hashes;
  }

  /** @param {string} code @param {string} message @param {object} [opts] */
  #issue(code, message, opts) {
    return createIssue(this.options.catalog, code, message, opts);
  }

  /**
   * @param {string} key
   * @returns {() => Promise<void>}
   */
  #leaseCached(key) {
    this.options.cache.pin(key);
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      this.options.cache.unpin(key);
    };
  }

  /**
   * @param {string} glbPath
   * @returns {() => Promise<void>}
   */
  #leaseTemp(glbPath) {
    this.tempRefs.set(glbPath, (this.tempRefs.get(glbPath) ?? 0) + 1);
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      const count = (this.tempRefs.get(glbPath) ?? 1) - 1;
      if (count > 0) {
        this.tempRefs.set(glbPath, count);
        return;
      }
      this.tempRefs.delete(glbPath);
      await this.options.cache.discardTemp(glbPath);
    };
  }

  /**
   * @param {{ sourcePath: string, signal?: AbortSignal, onProgress?: (stage: LoadStage) => void }} request
   * @returns {Promise<ConversionResult>}
   */
  async convert({ sourcePath, signal, onProgress }) {
    if (signal?.aborted) return CANCELLED;
    onProgress?.('cache-check');
    const blender = await this.options.locator.getStatus();
    if (signal?.aborted) return CANCELLED;
    if (!blender.found || !blender.path) {
      const code = blender.source === 'override' ? 'BLENDER_INVALID' : 'BLENDER_NOT_FOUND';
      const message = blender.source === 'override' ? 'The selected Blender executable cannot be used' : 'Blender is required to open .blend files';
      return { status: 'failed', issues: [this.#issue(code, message, { detail: blender.error })] };
    }

    let key;
    let sourceReal;
    try {
      sourceReal = await realpathNative(sourcePath);
      const [sourceStat, blenderStat, hashes] = await Promise.all([fs.stat(sourceReal), fs.stat(blender.path), this.#getHashes()]);
      key = computeCacheKey({
        cacheSchemaVersion: this.options.cacheSchemaVersion,
        source: { realPath: sourceReal, mtimeMs: sourceStat.mtimeMs, size: sourceStat.size },
        scriptHash: hashes.scriptHash,
        optionsHash: hashes.optionsHash,
        blender: { path: blender.path, version: blender.version, mtimeMs: blenderStat.mtimeMs, size: blenderStat.size }
      });
    } catch (error) {
      return { status: 'failed', issues: [this.#issue('BLEND_OPEN_FAILED', 'The .blend file could not be read', { detail: /** @type {Error} */ (error).message })] };
    }
    if (signal?.aborted) return CANCELLED;

    // Pin before lookup so eviction cannot delete the entry between validation and lease.
    const release = this.#leaseCached(key);
    const hit = await this.options.cache.lookup(key);
    if (signal?.aborted || !hit) {
      await release();
      if (signal?.aborted) return CANCELLED;
    } else {
      return { status: 'ready', glbPath: hit.glbPath, issues: hit.meta.issues, fromCache: true, cacheKey: key, temp: false, release };
    }

    const job = await this.#admitJob(key, sourceReal, blender.path, signal);
    if (!job) return CANCELLED;
    return this.#waitForJob(job, signal, onProgress);
  }

  /**
   * Serializes job admission so only one export runs at a time (latest request wins).
   * @param {string} key
   * @param {string} sourceReal
   * @param {string} blenderPath
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Job | null>}
   */
  #admitJob(key, sourceReal, blenderPath, signal) {
    const admitted = this.admission.then(() => (signal?.aborted ? null : this.#getOrStartJob(key, sourceReal, blenderPath)));
    this.admission = admitted.catch(() => null);
    return admitted;
  }

  /**
   * @param {string} key
   * @param {string} sourceReal
   * @param {string} blenderPath
   * @returns {Promise<Job>}
   */
  async #getOrStartJob(key, sourceReal, blenderPath) {
    const existing = this.jobs.get(key);
    if (existing && !existing.controller.signal.aborted) return existing;
    // Latest request wins: cancel every other export (and any aborted same-key job)
    // and wait for those processes to exit before spawning a new one.
    const stale = [...this.jobs.values()];
    for (const job of stale) job.controller.abort();
    await Promise.allSettled(stale.map((job) => job.promise));

    /** @type {Job} */
    const job = {
      key,
      controller: new AbortController(),
      waiters: 0,
      listeners: new Set(),
      lastStage: null,
      promise: /** @type {Promise<JobResult>} */ (/** @type {unknown} */ (null))
    };
    job.promise = this.#runJob(job, sourceReal, blenderPath).finally(() => {
      if (this.jobs.get(key) === job) this.jobs.delete(key);
    });
    this.jobs.set(key, job);
    // If every waiter left before a temp-fallback result was distributed, nobody
    // leased the temp GLB: delete it once waiters had their chance (next macrotask).
    job.promise.then((result) => {
      if (result.status !== 'ready' || !result.temp) return;
      setImmediate(() => {
        if (!this.tempRefs.has(result.glbPath)) this.options.cache.discardTemp(result.glbPath).catch(() => {});
      });
    });
    return job;
  }

  /**
   * @param {Job} job
   * @param {AbortSignal | undefined} signal
   * @param {((stage: LoadStage) => void) | undefined} onProgress
   * @returns {Promise<ConversionResult>}
   */
  #waitForJob(job, signal, onProgress) {
    job.waiters += 1;
    if (onProgress) {
      job.listeners.add(onProgress);
      if (job.lastStage) onProgress(job.lastStage);
    }
    return new Promise((resolve) => {
      let done = false;
      const leave = () => {
        if (onProgress) job.listeners.delete(onProgress);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (done) return;
        done = true;
        leave();
        job.waiters -= 1;
        if (job.waiters <= 0) job.controller.abort();
        resolve(CANCELLED);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      job.promise.then(
        (result) => {
          if (done) return;
          done = true;
          leave();
          job.waiters -= 1;
          if (result.status !== 'ready') {
            resolve(result);
            return;
          }
          resolve({
            status: 'ready',
            glbPath: result.glbPath,
            issues: result.issues,
            fromCache: false,
            cacheKey: job.key,
            temp: result.temp,
            release: result.temp ? this.#leaseTemp(result.glbPath) : this.#leaseCached(job.key)
          });
        },
        (error) => {
          if (done) return;
          done = true;
          leave();
          job.waiters -= 1;
          resolve({ status: 'failed', issues: [this.#issue('CONVERSION_FAILED', 'Conversion failed unexpectedly', { detail: String(error?.message ?? error) })] });
        }
      );
    });
  }

  /**
   * @param {Job} job
   * @param {string} sourceReal
   * @param {string} blenderPath
   * @returns {Promise<JobResult>}
   */
  async #runJob(job, sourceReal, blenderPath) {
    const { cache } = this.options;
    const emit = (/** @type {LoadStage} */ stage) => {
      job.lastStage = stage;
      for (const listener of job.listeners) listener(stage);
    };
    cache.pin(job.key);
    const tmp = cache.makeTempPaths(job.key);
    /** @type {string[]} */
    let keep = [];
    try {
      emit('starting-blender');
      const run = await this.options.runner.run({
        blenderPath,
        scriptPath: this.options.exportScriptPath,
        jobPath: tmp.job,
        job: {
          input: sourceReal,
          outputGlb: tmp.glb,
          reportJson: tmp.report,
          exporterOptions: this.options.exporterOptions,
          maxIssues: this.options.maxIssues
        },
        timeoutMs: this.options.timeoutMs,
        signal: job.controller.signal,
        onProgress: emit
      });
      if (run.aborted || job.controller.signal.aborted) return CANCELLED;

      const report = await readReportFile(tmp.report);
      const outcome = interpretConversion({
        report,
        run,
        catalog: this.options.catalog,
        filters: this.options.filters,
        maxIssues: this.options.maxIssues
      });
      if (!outcome.ok) return { status: 'failed', issues: outcome.issues };

      const header = await validateGlbFile(tmp.glb);
      if (!header.ok) {
        return { status: 'failed', issues: [...outcome.issues, this.#issue('INVALID_GLB', 'Blender produced an invalid GLB', { detail: header.error })] };
      }
      if (job.controller.signal.aborted) return CANCELLED;

      try {
        const glbPath = await cache.commit(job.key, tmp.glb, {
          sourcePath: sourceReal,
          issues: outcome.issues,
          dependencies: outcome.dependencies,
          stats: outcome.stats,
          blenderVersion: outcome.blenderVersion
        });
        cache.evict().catch(() => {});
        return { status: 'ready', glbPath, issues: outcome.issues, temp: false };
      } catch (error) {
        if (job.controller.signal.aborted) return CANCELLED;
        keep = [tmp.glb];
        const warning = this.#issue('CACHE_WRITE_FAILED', 'Converted model could not be cached; it will be converted again next time', {
          detail: /** @type {Error} */ (error).message
        });
        return { status: 'ready', glbPath: tmp.glb, issues: [...outcome.issues, warning], temp: true };
      }
    } finally {
      await cache.releaseTempPaths(tmp, { keep });
      cache.unpin(job.key);
    }
  }

  /** Aborts every running export (root change, shutdown). */
  async cancelAll() {
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.promise));
  }
}
