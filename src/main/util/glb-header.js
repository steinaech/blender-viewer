import fs from 'node:fs/promises';

export const GLB_MAGIC = 0x46546c67; // "glTF"
export const GLB_VERSION = 2;
export const GLB_HEADER_BYTES = 12;
export const GLB_CHUNK_HEADER_BYTES = 8;
export const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const UINT32_BYTES = 4;
/** Upper bound for glTF JSON parsed in the main process (protects against memory exhaustion). */
export const MAX_GLTF_JSON_BYTES = 128 * 1024 * 1024;

/**
 * @typedef {Object} GlbHeaderResult
 * @property {boolean} ok
 * @property {string} [error]
 * @property {number} [length]
 * @property {number} [jsonChunkLength]
 */

/**
 * Validates a GLB 2.0 header from its first 20 bytes and the actual file size.
 * @param {Buffer} head
 * @param {number} fileSize
 * @returns {GlbHeaderResult}
 */
export function checkGlbHeader(head, fileSize) {
  if (fileSize < GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES || head.length < GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES) {
    return { ok: false, error: `GLB file is too small (${fileSize} bytes)` };
  }
  const magic = head.readUInt32LE(0);
  const version = head.readUInt32LE(UINT32_BYTES);
  const length = head.readUInt32LE(UINT32_BYTES * 2);
  if (magic !== GLB_MAGIC) return { ok: false, error: 'Missing glTF magic header' };
  if (version !== GLB_VERSION) return { ok: false, error: `Unsupported GLB version ${version}` };
  if (length !== fileSize) return { ok: false, error: `GLB declared length ${length} does not match file size ${fileSize}` };
  const jsonChunkLength = head.readUInt32LE(GLB_HEADER_BYTES);
  const chunkType = head.readUInt32LE(GLB_HEADER_BYTES + UINT32_BYTES);
  if (chunkType !== GLB_CHUNK_JSON) return { ok: false, error: 'First GLB chunk is not JSON' };
  if (GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES + jsonChunkLength > fileSize) {
    return { ok: false, error: 'GLB JSON chunk exceeds file size' };
  }
  return { ok: true, length, jsonChunkLength };
}

/**
 * Reads and validates the header of a GLB file on disk.
 * @param {string} filePath
 * @returns {Promise<GlbHeaderResult>}
 */
export async function validateGlbFile(filePath) {
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
    const stat = await handle.stat();
    const head = Buffer.alloc(GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return checkGlbHeader(head.subarray(0, bytesRead), stat.size);
  } catch (error) {
    return { ok: false, error: `Cannot read GLB: ${/** @type {Error} */ (error).message}` };
  } finally {
    await handle?.close();
  }
}

/**
 * Reads only the JSON chunk of a GLB file (never the binary payload).
 * @param {string} filePath
 * @returns {Promise<unknown>}
 */
export async function readGlbJson(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const head = Buffer.alloc(GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const header = checkGlbHeader(head.subarray(0, bytesRead), stat.size);
    if (!header.ok) throw new Error(header.error);
    if (header.jsonChunkLength > MAX_GLTF_JSON_BYTES) throw new Error('GLB JSON chunk is too large');
    const json = Buffer.alloc(header.jsonChunkLength);
    const read = await handle.read(json, 0, json.length, GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES);
    if (read.bytesRead !== json.length) throw new Error('GLB JSON chunk is truncated');
    return JSON.parse(json.toString('utf8'));
  } finally {
    await handle.close();
  }
}
