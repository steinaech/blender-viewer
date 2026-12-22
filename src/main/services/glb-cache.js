import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { renameWithRetry, writeJsonAtomic } from '../util/atomic-write.js';
import { validateGlbFile } from '../util/glb-header.js';
import { CACHE_KEY_PATTERN } from './cache-key.js';

export const CACHE_META_VERSION = 1;
const TMP_DIR_NAME = 'tmp';
const GLB_EXT = '.glb';
const META_EXT = '.json';
const NONCE_BYTES = 8;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
/** Python (st_mtime_ns / 1e6) and Node (stat.mtimeMs) can differ by float rounding. */
const MTIME_TOLERANCE_MS = 1;

/**
 * @typedef {Object} Dependency
 * @property {string} path
 * @property {boolean} [exists]
 * @property {number | null} mtimeMs
 * @property {number | null} size
 */

/**
 * @typedef {Object} CacheMeta
 * @property {number} metaVersion
 * @property {string} key
 * @property {string} sourcePath
 * @property {number} createdAt
 * @property {number} glbBytes
 * @property {import('../../shared/contracts.js').Issue[]} issues
 * @property {Dependency[]} dependencies
 * @property {Record<string, unknown>} [stats]
 * @property {string | null} [blenderVersion]
 */

/**
 * @typedef {Object} CacheConfig
 * @property {number} maxCacheBytes
 * @property {number} targetCacheBytes
 * @property {number} maxEntryAgeDays
 * @property {number} staleTempAgeHours
 * @property {number} renameRetryCount
 * @property {number} renameRetryDelayMs
 */

/**
 * True for UNC (`\\host\share`), device (`\\?\`, `\\.\`) and `//host` paths.
 * @param {string} filePath
 */
export function isNetworkPath(filePath) {
  return /^[\\/]{2}/.test(filePath);
}

/**
 * Verifies a dependency fingerprint still matches the filesystem.
 * Previously missing files that now exist invalidate the entry too.
 * @param {Dependency} dependency
 */
export async function isDependencyUnchanged(dependency) {
  // Never touch UNC/device paths: stat() on \\host\share can trigger SMB authentication.
  if (isNetworkPath(dependency.path)) return true;
  const recordedMissing = dependency.exists === false || dependency.mtimeMs === null || dependency.size === null;
  let stat;
  try {
    stat = await fs.stat(dependency.path);
  } catch {
    return recordedMissing;
  }
  if (recordedMissing) return false;
  return stat.size === dependency.size && Math.abs(stat.mtimeMs - /** @type {number} */ (dependency.mtimeMs)) < MTIME_TOLERANCE_MS;
}

/**
 * Structural validation of a parsed meta file (hand-edited/corrupt files are misses).
 * @param {any} meta
 * @param {string} key
 * @returns {meta is CacheMeta}
 */
function isValidMeta(meta, key) {
  return Boolean(
    meta &&
      typeof meta === 'object' &&
      meta.metaVersion === CACHE_META_VERSION &&
      meta.key === key &&
      Number.isInteger(meta.glbBytes) &&
      Array.isArray(meta.issues) &&
      meta.issues.every((issue) => issue && typeof issue.code === 'string' && typeof issue.message === 'string' && typeof issue.severity === 'string') &&
      Array.isArray(meta.dependencies) &&
      meta.dependencies.every((dep) => dep && typeof dep.path === 'string')
  );
}

/**
 * Disk cache of converted GLBs: `<key>.glb` + `<key>.json` (commit marker) + `tmp/`.
 * Supports dependency revalidation, pinning of active keys, LRU/age eviction and
 * stale temp cleanup. Falls back to a temp-only directory if the cache cannot be created.
 */
export class GlbCache {
  /**
   * @param {{ dir: string, fallbackTmpDir: string, config: CacheConfig, now?: () => number }} options
   */
  constructor(options) {
    this.dir = options.dir;
    this.fallbackTmpDir = options.fallbackTmpDir;
    this.config = options.config;
    this.now = options.now ?? Date.now;
    this.tmpDir = path.join(this.dir, TMP_DIR_NAME);
    this.available = false;
    /** @type {Map<string, number>} */
    this.pins = new Map();
    /** @type {Set<string>} */
    this.activeTemp = new Set();
    /** @type {Set<string>} */
    this.committing = new Set();
    /** @type {Promise<void>} */
    this.evictChain = Promise.resolve();
  }

  get retry() {
    return { retryCount: this.config.renameRetryCount, retryDelayMs: this.config.renameRetryDelayMs };
  }

  /** Creates directories, cleans stale temp files and evicts. Never throws. */
  async init() {
    try {
      await fs.mkdir(this.tmpDir, { recursive: true });
      this.available = true;
    } catch {
      this.available = false;
      this.tmpDir = this.fallbackTmpDir;
      await fs.mkdir(this.tmpDir, { recursive: true }).catch(() => {});
    }
    await this.cleanupTmp();
    if (this.available) await this.evict();
    return this.available;
  }

  /** @param {string} key */
  glbPath(key) {
    return path.join(this.dir, `${key}${GLB_EXT}`);
  }

  /** @param {string} key */
  metaPath(key) {
    return path.join(this.dir, `${key}${META_EXT}`);
  }

  /** @param {string} key */
  pin(key) {
    this.pins.set(key, (this.pins.get(key) ?? 0) + 1);
  }

  /** @param {string} key */
  unpin(key) {
    const count = (this.pins.get(key) ?? 0) - 1;
    if (count > 0) this.pins.set(key, count);
    else this.pins.delete(key);
  }

  /** @param {string} key */
  isPinned(key) {
    return this.pins.has(key);
  }

  /**
   * Allocates unique temp paths for one conversion attempt.
   * @param {string} key
   */
  makeTempPaths(key) {
    const nonce = crypto.randomBytes(NONCE_BYTES).toString('hex');
    const base = path.join(this.tmpDir, `${key}.${nonce}`);
    const paths = { glb: `${base}${GLB_EXT}`, report: `${base}.report.json`, job: `${base}.job.json` };
    for (const value of Object.values(paths)) this.activeTemp.add(value);
    return paths;
  }

  /**
   * Stops protecting temp paths and deletes them (unless `keep` lists one).
   * @param {{ glb: string, report: string, job: string }} paths
   * @param {{ keep?: string[] }} [options]
   */
  async releaseTempPaths(paths, options = {}) {
    const keep = new Set(options.keep ?? []);
    await Promise.all(
      Object.values(paths).map(async (value) => {
        if (keep.has(value)) return;
        this.activeTemp.delete(value);
        await fs.rm(value, { force: true }).catch(() => {});
      })
    );
  }

  /**
   * Deletes a kept temp file (served after a failed cache write) and stops protecting it.
   * @param {string} filePath
   */
  async discardTemp(filePath) {
    this.activeTemp.delete(filePath);
    await fs.rm(filePath, { force: true }).catch(() => {});
  }

  /**
   * Looks up a committed entry and revalidates its GLB and external dependencies.
   * @param {string} key
   * @returns {Promise<{ glbPath: string, meta: CacheMeta } | null>}
   */
  async lookup(key) {
    if (!this.available || !CACHE_KEY_PATTERN.test(key)) return null;
    try {
      /** @type {CacheMeta} */
      const meta = JSON.parse(await fs.readFile(this.metaPath(key), 'utf8'));
      if (!isValidMeta(meta, key)) return null;
      const glbPath = this.glbPath(key);
      const stat = await fs.stat(glbPath);
      if (stat.size !== meta.glbBytes) return null;
      if (!(await validateGlbFile(glbPath)).ok) return null;
      for (const dependency of meta.dependencies) {
        if (!(await isDependencyUnchanged(dependency))) return null;
      }
      const nowDate = new Date(this.now());
      await fs.utimes(this.metaPath(key), nowDate, nowDate).catch(() => {});
      return { glbPath, meta };
    } catch {
      // Missing, unreadable or malformed entries are cache misses.
      return null;
    }
  }

  /**
   * Validates and moves a converted temp GLB into the cache, then writes the
   * meta file (the commit marker). Throws if the cache is unavailable or writing fails.
   * @param {string} key
   * @param {string} tmpGlbPath
   * @param {Omit<CacheMeta, 'metaVersion' | 'key' | 'createdAt' | 'glbBytes'>} payload
   * @returns {Promise<string>} Final GLB path.
   */
  async commit(key, tmpGlbPath, payload) {
    if (!this.available) throw new Error('Cache directory is unavailable');
    if (!CACHE_KEY_PATTERN.test(key)) throw new Error('Invalid cache key');
    const header = await validateGlbFile(tmpGlbPath);
    if (!header.ok) throw new Error(header.error);
    const finalPath = this.glbPath(key);
    this.committing.add(key);
    try {
      // Drop any stale marker first so a half-written entry can never look committed.
      await fs.rm(this.metaPath(key), { force: true });
      // Never reuse an older artifact on failure: its embedded textures may predate `payload`.
      await renameWithRetry(tmpGlbPath, finalPath, this.retry);
      try {
        const stat = await fs.stat(finalPath);
        /** @type {CacheMeta} */
        const meta = {
          metaVersion: CACHE_META_VERSION,
          key,
          createdAt: this.now(),
          glbBytes: stat.size,
          ...payload
        };
        await writeJsonAtomic(this.metaPath(key), meta, this.retry);
      } catch (error) {
        // Move the GLB back so the caller can still serve it from tmp/.
        await renameWithRetry(finalPath, tmpGlbPath, this.retry).catch(() => {});
        throw error;
      }
      this.activeTemp.delete(tmpGlbPath);
      return finalPath;
    } finally {
      this.committing.delete(key);
    }
  }

  /** Removes entry files for a key (best effort). @param {string} key */
  async remove(key) {
    await fs.rm(this.metaPath(key), { force: true }).catch(() => {});
    await fs.rm(this.glbPath(key), { force: true }).catch(() => {});
  }

  /** Deletes temp files older than `staleTempAgeHours` that are not in use. */
  async cleanupTmp() {
    const cutoff = this.now() - this.config.staleTempAgeHours * MS_PER_HOUR;
    let names;
    try {
      names = await fs.readdir(this.tmpDir);
    } catch {
      return;
    }
    await Promise.all(
      names.map(async (name) => {
        const filePath = path.join(this.tmpDir, name);
        if (this.activeTemp.has(filePath)) return;
        try {
          const stat = await fs.stat(filePath);
          if (stat.isFile() && stat.mtimeMs < cutoff) await fs.rm(filePath, { force: true });
        } catch {
          // Ignore races with concurrent deletes.
        }
      })
    );
  }

  /** Serialized eviction: orphans, expired entries, then LRU down to target size. */
  evict() {
    const run = this.evictChain.then(() => this.#evictNow());
    this.evictChain = run.catch(() => {});
    return run;
  }

  async #evictNow() {
    if (!this.available) return;
    let names;
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return;
    }
    const glbKeys = new Set();
    const metaKeys = new Set();
    for (const name of names) {
      const ext = path.extname(name).toLowerCase();
      const key = path.basename(name, path.extname(name));
      if (!CACHE_KEY_PATTERN.test(key)) continue;
      if (ext === GLB_EXT) glbKeys.add(key);
      else if (ext === META_EXT) metaKeys.add(key);
    }
    /** @type {Array<{ key: string, bytes: number, lastAccess: number }>} */
    const entries = [];
    for (const key of new Set([...glbKeys, ...metaKeys])) {
      if (this.committing.has(key)) continue;
      if (!glbKeys.has(key) || !metaKeys.has(key)) {
        if (!this.isPinned(key)) await this.remove(key);
        continue;
      }
      try {
        const [glbStat, metaStat] = await Promise.all([fs.stat(this.glbPath(key)), fs.stat(this.metaPath(key))]);
        entries.push({ key, bytes: glbStat.size + metaStat.size, lastAccess: metaStat.mtimeMs });
      } catch {
        // Entry vanished concurrently.
      }
    }
    const maxAgeMs = this.config.maxEntryAgeDays * MS_PER_DAY;
    const now = this.now();
    let total = 0;
    /** @type {typeof entries} */
    const kept = [];
    for (const entry of entries) {
      if (!this.isPinned(entry.key) && now - entry.lastAccess > maxAgeMs) {
        await this.remove(entry.key);
        continue;
      }
      total += entry.bytes;
      kept.push(entry);
    }
    if (total <= this.config.maxCacheBytes) return;
    kept.sort((a, b) => a.lastAccess - b.lastAccess);
    for (const entry of kept) {
      if (total <= this.config.targetCacheBytes) break;
      if (this.isPinned(entry.key)) continue;
      await this.remove(entry.key);
      total -= entry.bytes;
    }
  }
}
