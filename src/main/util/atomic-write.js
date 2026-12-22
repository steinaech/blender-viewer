import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/** Error codes Windows raises transiently when antivirus/indexers hold a file. */
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const NONCE_BYTES = 6;

/**
 * @typedef {Object} RetryOptions
 * @property {number} retryCount
 * @property {number} retryDelayMs
 */

/** @param {number} ms */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Renames `from` to `to`, retrying on transient Windows sharing errors.
 * @param {string} from
 * @param {string} to
 * @param {RetryOptions} retry
 * @param {{ rename?: (a: string, b: string) => Promise<void> }} [deps]
 */
export async function renameWithRetry(from, to, retry, deps = {}) {
  const rename = deps.rename ?? fs.rename;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (!RETRYABLE_RENAME_CODES.has(code ?? '') || attempt >= retry.retryCount) throw error;
      await delay(retry.retryDelayMs * (attempt + 1));
    }
  }
}

/**
 * Writes data to a temp file next to `filePath`, fsyncs it, then renames into place.
 * @param {string} filePath
 * @param {string | Buffer} data
 * @param {RetryOptions} retry
 * @param {{ rename?: (a: string, b: string) => Promise<void> }} [deps]
 */
export async function writeFileAtomic(filePath, data, retry, deps = {}) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(NONCE_BYTES).toString('hex')}.tmp`);
  try {
    const handle = await fs.open(tmpPath, 'w');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmpPath, filePath, retry, deps);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * @param {string} filePath
 * @param {unknown} value
 * @param {RetryOptions} retry
 * @param {{ rename?: (a: string, b: string) => Promise<void> }} [deps]
 */
export async function writeJsonAtomic(filePath, value, retry, deps = {}) {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, retry, deps);
}
