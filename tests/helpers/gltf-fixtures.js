/** A valid 1×1 RGBA PNG. */
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/** One triangle: 3 × vec3 float positions. */
export function triangleBuffer() {
  return Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
}

/**
 * Builds a minimal glTF JSON referencing an external buffer and images.
 * @param {{ bufferUri: string, imageUris?: string[] }} options
 */
export function makeGltfJson({ bufferUri, imageUris = [] }) {
  const byteLength = triangleBuffer().length;
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength }],
    buffers: [{ uri: bufferUri, byteLength }],
    images: imageUris.map((uri) => ({ uri })),
    ...(imageUris.length > 0
      ? {
          textures: imageUris.map((_, index) => ({ source: index })),
          samplers: [{}]
        }
      : {})
  };
}

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const ALIGN = 4;

/** @param {Buffer} buffer @param {number} fill */
function pad(buffer, fill) {
  const remainder = buffer.length % ALIGN;
  return remainder === 0 ? buffer : Buffer.concat([buffer, Buffer.alloc(ALIGN - remainder, fill)]);
}

/**
 * Builds a GLB from a JSON object and optional binary chunk.
 * @param {object} json
 * @param {Buffer} [bin]
 */
export function makeGlb(json, bin) {
  const jsonChunk = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const chunks = [jsonChunk];
  const headers = [[jsonChunk.length, CHUNK_JSON]];
  if (bin) {
    const binChunk = pad(bin, 0);
    chunks.push(binChunk);
    headers.push([binChunk.length, CHUNK_BIN]);
  }
  const parts = [];
  let total = 12;
  for (let index = 0; index < chunks.length; index += 1) {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(headers[index][0], 0);
    header.writeUInt32LE(headers[index][1], 4);
    parts.push(header, chunks[index]);
    total += 8 + chunks[index].length;
  }
  const head = Buffer.alloc(12);
  head.writeUInt32LE(GLB_MAGIC, 0);
  head.writeUInt32LE(GLB_VERSION, 4);
  head.writeUInt32LE(total, 8);
  return Buffer.concat([head, ...parts]);
}

/**
 * Parses the JSON chunk of a GLB buffer.
 * @param {Buffer} glb
 */
export function parseGlbJson(glb) {
  const length = glb.readUInt32LE(12);
  return JSON.parse(glb.subarray(20, 20 + length).toString('utf8'));
}
