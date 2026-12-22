import fs from 'node:fs';
import { promisify } from 'node:util';

/**
 * Promise wrapper for `fs.realpath.native` (resolves junctions, symlinks,
 * `subst` drives and 8.3 names via the OS). `fs/promises` has no `.native`.
 * @type {(filePath: string) => Promise<string>}
 */
export const realpathNative = promisify(fs.realpath.native);
