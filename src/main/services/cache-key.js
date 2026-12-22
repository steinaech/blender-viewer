import crypto from 'node:crypto';
import fs from 'node:fs/promises';

/** @param {string | Buffer} data */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Hashes the concatenated contents of files (order-sensitive).
 * @param {string[]} filePaths
 */
export async function hashFiles(filePaths) {
  const hash = crypto.createHash('sha256');
  for (const filePath of filePaths) {
    hash.update(filePath.split(/[\\/]/).pop() ?? '');
    hash.update('\0');
    hash.update(await fs.readFile(filePath));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * @typedef {Object} CacheKeyInput
 * @property {number} cacheSchemaVersion
 * @property {{ realPath: string, mtimeMs: number, size: number }} source
 * @property {string} scriptHash       sha256(export_glb.py + export_support.py)
 * @property {string} optionsHash      sha256(exporter-options.json)
 * @property {{ path: string, version?: string | null, mtimeMs: number, size: number }} blender
 */

/**
 * Computes the conversion cache key. Source path is lowercased (Windows is
 * case-insensitive) so different spellings of the same file share an entry.
 * @param {CacheKeyInput} input
 * @returns {string} 64-char hex key
 */
export function computeCacheKey(input) {
  const canonical = {
    cacheSchemaVersion: input.cacheSchemaVersion,
    source: { path: input.source.realPath.toLowerCase(), mtimeMs: input.source.mtimeMs, size: input.source.size },
    scriptHash: input.scriptHash,
    optionsHash: input.optionsHash,
    blender: { path: input.blender.path.toLowerCase(), version: input.blender.version ?? null, mtimeMs: input.blender.mtimeMs, size: input.blender.size }
  };
  return sha256(JSON.stringify(canonical));
}

export const CACHE_KEY_PATTERN = /^[0-9a-f]{64}$/;
