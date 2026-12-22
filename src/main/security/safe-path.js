import fs from 'node:fs/promises';
import path from 'node:path';
import { realpathNative } from '../util/realpath.js';

/**
 * Path-safety helpers shared by the IPC layer, folder scanner, glTF reference
 * inspector and `asset://` protocol. Every function treats inputs as hostile.
 */

/** @typedef {'BLOCKED' | 'NOT_FOUND' | 'NOT_FILE'} SafePathErrorCode */

export class SafePathError extends Error {
  /**
   * @param {SafePathErrorCode} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'SafePathError';
    this.code = code;
  }
}

/** Windows reserved device names (with or without extension). */
const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Control characters plus characters invalid in Windows file names. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\u0000-\u001f<>:"|?*\\/]/;
/** URI scheme prefix (also matches drive letters such as `C:`). */
const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Validates one already-decoded path segment.
 * Rejects `.`/`..`, empty segments, separators, drive/ADS colons, NUL/control
 * characters, reserved device names and trailing dots/spaces (which Windows strips).
 * @param {string} segment
 * @returns {boolean}
 */
export function isSafeSegment(segment) {
  if (typeof segment !== 'string' || segment.length === 0) return false;
  if (segment === '.' || segment === '..') return false;
  if (FORBIDDEN_SEGMENT_CHARS.test(segment)) return false;
  if (/[. ]$/.test(segment)) return false;
  if (RESERVED_DEVICE_NAME.test(segment)) return false;
  return true;
}

/**
 * Splits a root-relative POSIX path (as used in IPC `relPath`) into validated segments.
 * @param {string} relPath
 * @returns {string[]}
 * @throws {SafePathError}
 */
export function splitRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) throw new SafePathError('BLOCKED', 'Empty path');
  if (relPath.includes('\\')) throw new SafePathError('BLOCKED', 'Backslashes are not allowed');
  if (relPath.startsWith('/')) throw new SafePathError('BLOCKED', 'Absolute paths are not allowed');
  const segments = relPath.split('/');
  for (const segment of segments) {
    if (!isSafeSegment(segment)) throw new SafePathError('BLOCKED', 'Unsafe path segment');
  }
  return segments;
}

/**
 * Decodes a URL pathname (e.g. from `asset://token/a%20b/c.png`) into validated segments.
 * Each segment is percent-decoded exactly once; encoded separators (`%2F`, `%5C`)
 * and encoded dot segments therefore fail validation.
 * @param {string} pathname
 * @returns {string[]}
 * @throws {SafePathError}
 */
export function decodeUrlPath(pathname) {
  if (typeof pathname !== 'string') throw new SafePathError('BLOCKED', 'Invalid path');
  const trimmed = pathname.replace(/^\/+/, '');
  if (trimmed.length === 0) throw new SafePathError('BLOCKED', 'Empty path');
  return trimmed.split('/').map((raw) => {
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      throw new SafePathError('BLOCKED', 'Malformed percent-encoding');
    }
    if (!isSafeSegment(decoded)) throw new SafePathError('BLOCKED', 'Unsafe path segment');
    return decoded.normalize('NFC');
  });
}

/**
 * True when `target` equals or lies inside `base` (case-insensitive on Windows,
 * immune to prefix collisions such as `C:\root` vs `C:\root2`).
 * @param {string} base
 * @param {string} target
 * @param {typeof path} [pathImpl]
 */
export function isInside(base, target, pathImpl = path) {
  const relative = pathImpl.relative(base, target);
  if (relative === '') return true;
  if (pathImpl.isAbsolute(relative)) return false;
  return relative !== '..' && !relative.startsWith(`..${pathImpl.sep}`);
}

/**
 * Builds a case-insensitive lookup key for a list of relative segments.
 * @param {string[]} segments
 */
export function relKey(segments) {
  return segments.join('/').normalize('NFC').toLowerCase();
}

/**
 * Resolves validated segments inside a canonical root and verifies (after realpath)
 * that the target is a regular file still inside the root. Rejects symlink/junction escapes.
 * @param {string} rootReal  Canonical (realpath.native) root directory.
 * @param {string[]} segments  Already validated path segments.
 * @param {{ allowDirectory?: boolean }} [options]
 * @returns {Promise<{ realPath: string, stat: import('node:fs').Stats }>}
 * @throws {SafePathError}
 */
export async function resolveInside(rootReal, segments, options = {}) {
  for (const segment of segments) {
    if (!isSafeSegment(segment)) throw new SafePathError('BLOCKED', 'Unsafe path segment');
  }
  const candidate = path.resolve(rootReal, ...segments);
  if (!isInside(rootReal, candidate)) throw new SafePathError('BLOCKED', 'Path escapes root');
  let realPath;
  try {
    realPath = await realpathNative(candidate);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new SafePathError('NOT_FOUND', 'File not found');
    throw new SafePathError('BLOCKED', `Cannot resolve path (${code ?? 'unknown'})`);
  }
  if (!isInside(rootReal, realPath)) throw new SafePathError('BLOCKED', 'Link escapes root');
  let stat;
  try {
    stat = await fs.stat(realPath);
  } catch {
    throw new SafePathError('NOT_FOUND', 'File not found');
  }
  if (!stat.isFile() && !(options.allowDirectory && stat.isDirectory())) {
    throw new SafePathError('NOT_FILE', 'Not a regular file');
  }
  return { realPath, stat };
}

/**
 * @typedef {Object} ReferenceResolution
 * @property {'data' | 'relative' | 'blocked'} kind
 * @property {string[]} [segments]  Root-relative segments for `relative`.
 * @property {string} [reason]       Why a `blocked` reference was rejected.
 */

/**
 * Resolves a glTF `uri` (buffer/image) relative to the model's directory,
 * without touching the filesystem. Blocks remote schemes, `file:`, drive letters,
 * UNC/absolute paths, backslashes, ADS, encoded separators and root escapes.
 * @param {string[]} modelDirSegments  Segments of the model's folder relative to root.
 * @param {string} uri
 * @returns {ReferenceResolution}
 */
export function resolveReference(modelDirSegments, uri) {
  if (typeof uri !== 'string' || uri.length === 0) return { kind: 'blocked', reason: 'Empty URI' };
  if (/^data:/i.test(uri)) return { kind: 'data' };
  if (/^https?:/i.test(uri)) return { kind: 'blocked', reason: 'Remote resources are not allowed' };
  if (URI_SCHEME.test(uri)) return { kind: 'blocked', reason: 'Absolute URI or drive path is not allowed' };
  if (uri.startsWith('/') || uri.startsWith('\\')) return { kind: 'blocked', reason: 'Absolute or UNC path is not allowed' };
  if (uri.includes('\\')) return { kind: 'blocked', reason: 'Backslashes are not allowed in URIs' };
  const pathPart = uri.split(/[?#]/, 1)[0];
  const rawSegments = pathPart.split('/');
  const last = rawSegments[rawSegments.length - 1];
  if (last === '' || last === '.' || last === '..') return { kind: 'blocked', reason: 'Reference points to a folder' };
  const stack = [...modelDirSegments];
  for (const raw of rawSegments) {
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return { kind: 'blocked', reason: 'Malformed percent-encoding' };
    }
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) return { kind: 'blocked', reason: 'Reference escapes the root folder' };
      stack.pop();
      continue;
    }
    if (!isSafeSegment(segment)) return { kind: 'blocked', reason: 'Unsafe path segment' };
    stack.push(segment.normalize('NFC'));
  }
  if (stack.length === 0) return { kind: 'blocked', reason: 'Reference points to a folder' };
  return { kind: 'relative', segments: stack };
}
