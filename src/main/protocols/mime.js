import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TABLE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mime-types.json');
/** @type {{ default: string, types: Record<string, string> }} */
const MIME_TABLE = JSON.parse(fs.readFileSync(MIME_TABLE_PATH, 'utf8'));

/**
 * Returns the Content-Type for a file path based on its extension.
 * @param {string} filePath
 */
export function mimeTypeFor(filePath) {
  return MIME_TABLE.types[path.extname(filePath).toLowerCase()] ?? MIME_TABLE.default;
}
