import fs from 'node:fs/promises';
import { MAX_GLTF_JSON_BYTES, readGlbJson } from '../util/glb-header.js';
import { SafePathError, relKey, resolveInside, resolveReference } from '../security/safe-path.js';

/**
 * @typedef {Object} InspectedReference
 * @property {string} uri
 * @property {'buffer' | 'image'} type
 * @property {'ok' | 'missing' | 'blocked' | 'data'} status
 * @property {string[]} [segments]
 * @property {string} [reason]
 */

/**
 * @typedef {Object} InspectionResult
 * @property {InspectedReference[]} references
 * @property {Map<string, string[]>} allowed  relKey → segments (model + referenced files, including missing ones so they 404).
 * @property {string[]} extensionsRequired
 */

/**
 * Reads the glTF JSON (from `.gltf` or a `.glb` JSON chunk) and returns external URIs.
 * @param {string} filePath
 * @param {'glb' | 'gltf'} format
 * @returns {Promise<any>}
 */
export async function readGltfJson(filePath, format) {
  if (format === 'glb') return readGlbJson(filePath);
  if ((await fs.stat(filePath)).size > MAX_GLTF_JSON_BYTES) throw new Error('glTF JSON file is too large');
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

/**
 * Extracts `{ uri, type }` for buffers and images with a `uri` property.
 * @param {any} json
 * @returns {Array<{ uri: string, type: 'buffer' | 'image' }>}
 */
export function collectUris(json) {
  /** @type {Array<{ uri: string, type: 'buffer' | 'image' }>} */
  const uris = [];
  const add = (/** @type {unknown} */ list, /** @type {'buffer' | 'image'} */ type) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (entry && typeof entry === 'object' && typeof entry.uri === 'string') uris.push({ uri: entry.uri, type });
    }
  };
  add(json?.buffers, 'buffer');
  add(json?.images, 'image');
  return uris;
}

/**
 * Inspects a native model's external references and builds the asset allowlist.
 * Each reference is resolved strictly inside the canonical root (realpath checked).
 * @param {{ rootReal: string, modelSegments: string[], format: 'glb' | 'gltf' }} input
 * @returns {Promise<InspectionResult>}
 */
export async function inspectGltfReferences({ rootReal, modelSegments, format }) {
  const { realPath } = await resolveInside(rootReal, modelSegments);
  const json = await readGltfJson(realPath, format);
  /** @type {Map<string, string[]>} */
  const allowed = new Map([[relKey(modelSegments), modelSegments]]);
  const modelDir = modelSegments.slice(0, -1);
  /** @type {InspectedReference[]} */
  const references = [];
  const seen = new Set();
  for (const { uri, type } of collectUris(json)) {
    if (seen.has(uri)) continue;
    seen.add(uri);
    const resolution = resolveReference(modelDir, uri);
    if (resolution.kind === 'data') {
      references.push({ uri, type, status: 'data' });
      continue;
    }
    if (resolution.kind === 'blocked') {
      references.push({ uri, type, status: 'blocked', reason: resolution.reason });
      continue;
    }
    try {
      await resolveInside(rootReal, resolution.segments);
      allowed.set(relKey(resolution.segments), resolution.segments);
      references.push({ uri, type, status: 'ok', segments: resolution.segments });
    } catch (error) {
      if (error instanceof SafePathError && error.code === 'NOT_FOUND') {
        allowed.set(relKey(resolution.segments), resolution.segments);
        references.push({ uri, type, status: 'missing', segments: resolution.segments });
      } else {
        references.push({ uri, type, status: 'blocked', reason: /** @type {Error} */ (error).message });
      }
    }
  }
  const extensionsRequired = Array.isArray(json?.extensionsRequired)
    ? json.extensionsRequired.filter((/** @type {unknown} */ name) => typeof name === 'string')
    : [];
  return { references, allowed, extensionsRequired };
}
