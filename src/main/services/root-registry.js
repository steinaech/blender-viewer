import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { realpathNative } from '../util/realpath.js';

export const ROOT_CHANGED_EVENT = 'root-changed';

/**
 * @typedef {Object} RootState
 * @property {string} realPath     Canonical path used for all containment checks.
 * @property {string} displayPath  Path as the user chose it (shown in the UI).
 * @property {string} name
 */

/**
 * Holds the single active root directory. Emits `root-changed` so other services
 * (asset registry, conversion service) can revoke sessions without coupling.
 */
export class RootRegistry extends EventEmitter {
  constructor() {
    super();
    /** @type {RootState | null} */
    this.current = null;
  }

  /**
   * Validates and activates a root directory.
   * @param {string} dirPath
   * @returns {Promise<import('../../shared/contracts.js').RootInfo>}
   */
  async setRoot(dirPath) {
    if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) throw new Error('Root must be an absolute path');
    const realPath = await realpathNative(dirPath);
    const stat = await fs.stat(realPath);
    if (!stat.isDirectory()) throw new Error('Root is not a directory');
    const displayPath = path.resolve(dirPath);
    const name = path.basename(displayPath) || displayPath;
    const previous = this.current;
    this.current = { realPath, displayPath, name };
    this.emit(ROOT_CHANGED_EVENT, this.current, previous);
    return this.info();
  }

  clear() {
    const previous = this.current;
    this.current = null;
    if (previous) this.emit(ROOT_CHANGED_EVENT, null, previous);
  }

  /** @returns {import('../../shared/contracts.js').RootInfo | null} */
  info() {
    return this.current ? { name: this.current.name, displayPath: this.current.displayPath } : null;
  }
}

/**
 * @param {string} dirPath
 * @returns {Promise<boolean>}
 */
export async function isExistingDirectory(dirPath) {
  try {
    return (await fs.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}
