import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Creates a unique temp directory and returns it with a cleanup function.
 * @param {string} [prefix]
 */
export async function makeTmpDir(prefix = 'bv-test-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const real = await fs.realpath(dir);
  return {
    dir: real,
    cleanup: () => fs.rm(real, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  };
}

/**
 * Writes files from a `{ 'rel/path': content }` map under `root`.
 * @param {string} root
 * @param {Record<string, string | Buffer>} files
 */
export async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, ...rel.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}
