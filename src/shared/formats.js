/** @typedef {'blend' | 'glb' | 'gltf'} ModelFormat */

/** @type {Readonly<Record<string, ModelFormat>>} */
const EXT_TO_FORMAT = Object.freeze({
  '.blend': 'blend',
  '.glb': 'glb',
  '.gltf': 'gltf'
});

/** @type {ReadonlyArray<string>} */
export const SUPPORTED_EXTENSIONS = Object.freeze(Object.keys(EXT_TO_FORMAT));

/**
 * Returns the model format for a filename/path, or null if unsupported.
 * Matching is exact and case-insensitive (excludes .blend1, .blend@, etc.).
 * @param {string} filePath
 * @returns {ModelFormat | null}
 */
export function getModelFormat(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot).toLowerCase();
  return EXT_TO_FORMAT[ext] ?? null;
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isSupportedModelFile(filePath) {
  return getModelFormat(filePath) !== null;
}

/**
 * Encodes each segment of a POSIX relative path for safe URL usage,
 * preserving '/' separators while encoding '#', '%', '?', spaces, etc.
 * @param {string} relPath
 * @returns {string}
 */
export function encodeRelPathForUrl(relPath) {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Normalizes a relative path to forward slashes without a leading slash.
 * @param {string} relPath
 * @returns {string}
 */
export function toPosixRelPath(relPath) {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}
