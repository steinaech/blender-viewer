import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJsonAtomic } from '../util/atomic-write.js';
import { CURRENT_SETTINGS_VERSION, migrateSettings } from './settings-migrations.js';

/**
 * @typedef {Object} WindowState
 * @property {number} width
 * @property {number} height
 * @property {number} [x]
 * @property {number} [y]
 * @property {boolean} [maximized]
 */

/**
 * @typedef {Object} Settings
 * @property {number} schemaVersion
 * @property {string | null} lastRootDir
 * @property {string | null} blenderPathOverride
 * @property {{ treePaneWidth: number, inspectorPaneWidth: number, inspectorSplitRatio: number }} ui
 * @property {WindowState | null} window
 */

/**
 * @param {unknown} value
 * @returns {value is number}
 */
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Persistent settings in `userData/settings.json`.
 * Atomic writes (tmp + fsync + rename with retries), corrupt-file backup and
 * recovery to defaults, ordered schema migrations. Writes are serialized.
 */
export class SettingsStore {
  /**
   * @param {{ filePath: string, defaults: { treePaneWidth: number, inspectorPaneWidth?: number, inspectorSplitRatio?: number }, retry: import('../util/atomic-write.js').RetryOptions, now?: () => number }} options
   */
  constructor(options) {
    this.filePath = options.filePath;
    this.defaults = options.defaults;
    this.retry = options.retry;
    this.now = options.now ?? Date.now;
    /** @type {Settings} */
    this.settings = this.#defaultSettings();
    /** @type {Promise<void>} */
    this.writeChain = Promise.resolve();
    /** @type {string | null} */
    this.lastRecoveryBackup = null;
  }

  /** @returns {Settings} */
  #defaultSettings() {
    return {
      schemaVersion: CURRENT_SETTINGS_VERSION,
      lastRootDir: null,
      blenderPathOverride: null,
      ui: {
        treePaneWidth: this.defaults.treePaneWidth,
        inspectorPaneWidth: this.defaults.inspectorPaneWidth ?? 280,
        inspectorSplitRatio: this.defaults.inspectorSplitRatio ?? 0.5
      },
      window: null
    };
  }

  /**
   * Normalizes untrusted (possibly hand-edited) settings into a valid shape.
   * @param {Record<string, any>} raw
   * @returns {Settings}
   */
  #sanitize(raw) {
    const base = this.#defaultSettings();
    const window = raw.window && isFiniteNumber(raw.window.width) && isFiniteNumber(raw.window.height)
      ? {
          width: raw.window.width,
          height: raw.window.height,
          ...(isFiniteNumber(raw.window.x) ? { x: raw.window.x } : {}),
          ...(isFiniteNumber(raw.window.y) ? { y: raw.window.y } : {}),
          maximized: raw.window.maximized === true
        }
      : null;
    return {
      schemaVersion: CURRENT_SETTINGS_VERSION,
      lastRootDir: typeof raw.lastRootDir === 'string' && raw.lastRootDir ? raw.lastRootDir : null,
      blenderPathOverride: typeof raw.blenderPathOverride === 'string' && raw.blenderPathOverride ? raw.blenderPathOverride : null,
      ui: {
        treePaneWidth: isFiniteNumber(raw.ui?.treePaneWidth) ? raw.ui.treePaneWidth : base.ui.treePaneWidth,
        inspectorPaneWidth: isFiniteNumber(raw.ui?.inspectorPaneWidth) ? raw.ui.inspectorPaneWidth : base.ui.inspectorPaneWidth,
        inspectorSplitRatio: isFiniteNumber(raw.ui?.inspectorSplitRatio) ? raw.ui.inspectorSplitRatio : base.ui.inspectorSplitRatio
      },
      window
    };
  }

  /** Loads settings from disk, recovering from missing or corrupt files. */
  async load() {
    let text;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') await this.#backupCorrupt();
      this.settings = this.#defaultSettings();
      return this.get();
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Settings must be an object');
      const { settings, migrated } = migrateSettings(parsed);
      this.settings = this.#sanitize(settings);
      if (migrated) await this.#persist();
    } catch {
      await this.#backupCorrupt();
      this.settings = this.#defaultSettings();
    }
    return this.get();
  }

  async #backupCorrupt() {
    const { dir, name, ext } = path.parse(this.filePath);
    const backup = path.join(dir, `${name}.corrupt-${this.now()}${ext}`);
    try {
      await fs.rename(this.filePath, backup);
      this.lastRecoveryBackup = backup;
    } catch {
      // Nothing to back up (or unreadable); defaults will overwrite on next save.
    }
  }

  /** @returns {Settings} */
  get() {
    return structuredClone(this.settings);
  }

  /**
   * Applies a partial update and persists it atomically.
   * @param {(draft: Settings) => void} mutate
   */
  async update(mutate) {
    const draft = this.get();
    mutate(draft);
    this.settings = this.#sanitize(draft);
    await this.#persist();
    return this.get();
  }

  #persist() {
    const snapshot = this.get();
    const write = this.writeChain.then(() => writeJsonAtomic(this.filePath, snapshot, this.retry));
    this.writeChain = write.catch(() => {});
    return write;
  }

  /** Resolves once all queued writes are flushed. */
  async flush() {
    await this.writeChain;
  }
}
