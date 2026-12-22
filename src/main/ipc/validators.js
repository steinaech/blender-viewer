import { getModelFormat } from '../../shared/formats.js';
import { ASSET_ID_PATTERN } from '../services/asset-registry.js';
import { SafePathError, splitRelPath } from '../security/safe-path.js';

/** RFC 4122 UUID (any version), lowercase or uppercase hex. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ValidationError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * @param {unknown} value
 * @param {{ maxRelPathLength: number }} limits
 * @returns {string}
 */
export function validateRelPath(value, limits) {
  if (typeof value !== 'string') throw new ValidationError('relPath must be a string');
  if (value.length === 0 || value.length > limits.maxRelPathLength) throw new ValidationError('relPath length is out of range');
  if (!getModelFormat(value)) throw new ValidationError('relPath has an unsupported extension');
  try {
    splitRelPath(value);
  } catch (error) {
    if (error instanceof SafePathError) throw new ValidationError(`relPath is unsafe: ${error.message}`);
    throw error;
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function validateRequestId(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new ValidationError('requestId must be a UUID');
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function validateAssetId(value) {
  if (typeof value !== 'string' || !ASSET_ID_PATTERN.test(value)) throw new ValidationError('assetId has an invalid format');
  return value;
}

/**
 * Validates `{ relPath, requestId }` with no extra keys.
 * @param {unknown} value
 * @param {{ maxRelPathLength: number }} limits
 * @returns {{ relPath: string, requestId: string }}
 */
export function validateLoadRequest(value, limits) {
  if (!isPlainObject(value)) throw new ValidationError('load request must be an object');
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes('relPath') || !keys.includes('requestId')) {
    throw new ValidationError('load request must contain exactly relPath and requestId');
  }
  return { relPath: validateRelPath(value.relPath, limits), requestId: validateRequestId(value.requestId) };
}

/**
 * Validates a UI settings patch. Only `treePaneWidth` is allowed; it must be a
 * finite number and is clamped to [minTreePaneWidth, maxTreePaneWidth].
 * @param {unknown} value
 * @param {{ minTreePaneWidth: number, maxTreePaneWidth: number }} limits
 * @returns {{ treePaneWidth?: number }}
 */
export function validateUiPatch(value, limits) {
  if (!isPlainObject(value)) throw new ValidationError('settings patch must be an object');
  /** @type {{ treePaneWidth?: number }} */
  const patch = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== 'treePaneWidth') throw new ValidationError(`Unknown UI setting: ${key}`);
    if (typeof entry !== 'number' || !Number.isFinite(entry)) throw new ValidationError('treePaneWidth must be a finite number');
    const max = Math.max(limits.minTreePaneWidth, limits.maxTreePaneWidth);
    patch.treePaneWidth = Math.round(Math.min(max, Math.max(limits.minTreePaneWidth, entry)));
  }
  return patch;
}

/**
 * Validates that an IPC message comes from the app's own top-level frame.
 * @param {{ senderFrame?: { url: string, parent?: unknown, frameTreeNodeId?: number } | null, sender?: { mainFrame?: { frameTreeNodeId?: number } } }} event
 * @param {string} allowedOriginPrefix  e.g. `app://bundle/`
 */
export function isTrustedSender(event, allowedOriginPrefix) {
  const frame = event?.senderFrame;
  if (!frame || typeof frame.url !== 'string') return false;
  if (!frame.url.startsWith(allowedOriginPrefix)) return false;
  if (frame.parent) return false;
  const mainFrameId = event.sender?.mainFrame?.frameTreeNodeId;
  if (typeof mainFrameId === 'number' && typeof frame.frameTreeNodeId === 'number' && mainFrameId !== frame.frameTreeNodeId) return false;
  return true;
}
