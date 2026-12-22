import fs from 'node:fs/promises';
import path from 'node:path';
import { getModelFormat } from '../../shared/formats.js';
import { createIssue } from '../../shared/issue-factory.js';
import { createLimiter } from '../util/limiter.js';

/** @typedef {import('../../shared/contracts.js').TreeDirNode} TreeDirNode */
/** @typedef {import('../../shared/contracts.js').TreeFileNode} TreeFileNode */
/** @typedef {import('../../shared/contracts.js').TreeNode} TreeNode */
/** @typedef {import('../../shared/contracts.js').TreeScanResult} TreeScanResult */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Natural order: directories first, then files, each with numeric-aware comparison.
 * @param {TreeNode} a
 * @param {TreeNode} b
 */
export function compareTreeNodes(a, b) {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/**
 * @typedef {Object} ScanOptions
 * @property {number} maxDepth
 * @property {number} maxFiles
 * @property {number} concurrency
 * @property {string[]} ignoredDirNames
 * @property {string[]} supportedExtensions
 * @property {number} maxIssues
 * @property {import('../config/load-config.js').IssueCatalog} issueCatalog
 */

/**
 * Recursively scans a root directory for supported model files.
 * - async `opendir`, bounded concurrency
 * - exact, case-insensitive extension match (`.blend1` excluded)
 * - ignores configured dir names, never follows symlinks/junctions
 * - unreadable dirs recorded in `skipped` + `warnings`
 * - `maxDepth`/`maxFiles` set `truncated`
 * - post-order pruning keeps only dirs with a supported model descendant
 * @param {string} rootReal
 * @param {string} rootName
 * @param {ScanOptions} options
 * @returns {Promise<TreeScanResult>}
 */
export async function scanFolder(rootReal, rootName, options) {
  const limit = createLimiter(options.concurrency);
  const ignored = new Set(options.ignoredDirNames.map((name) => name.toLowerCase()));
  const supported = new Set(options.supportedExtensions.map((ext) => ext.toLowerCase()));
  let modelCount = 0;
  let truncated = false;
  /** @type {string[]} */
  const skipped = [];
  /** @type {import('../../shared/contracts.js').Issue[]} */
  const warnings = [];

  /** @param {string} relPath @param {unknown} error */
  const recordSkip = (relPath, error) => {
    skipped.push(relPath);
    if (warnings.length >= options.maxIssues) return;
    const code = /** @type {NodeJS.ErrnoException} */ (error)?.code ?? 'UNKNOWN';
    warnings.push(
      createIssue(options.issueCatalog, 'SCAN_WARNING', 'Folder could not be read', {
        resource: relPath || rootName,
        detail: code
      })
    );
  };

  /**
   * @param {string} absDir
   * @param {string} relDir
   * @param {number} depth
   * @returns {Promise<TreeDirNode | null>}
   */
  const scanDir = async (absDir, relDir, depth) => {
    /** @type {Array<{ name: string, abs: string, rel: string }>} */
    const subdirs = [];
    /** @type {TreeFileNode[]} */
    const files = [];
    const readOk = await limit(async () => {
      let dir;
      try {
        dir = await fs.opendir(absDir);
      } catch (error) {
        recordSkip(relDir, error);
        return false;
      }
      try {
        for await (const entry of dir) {
          if (truncated) break;
          if (entry.isSymbolicLink()) continue;
          const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
          const abs = path.join(absDir, entry.name);
          if (entry.isDirectory()) {
            if (ignored.has(entry.name.toLowerCase())) continue;
            subdirs.push({ name: entry.name, abs, rel });
            continue;
          }
          if (!entry.isFile()) continue;
          const format = getModelFormat(entry.name);
          if (!format || !supported.has(path.extname(entry.name).toLowerCase())) continue;
          if (modelCount >= options.maxFiles) {
            truncated = true;
            break;
          }
          let stat;
          try {
            stat = await fs.lstat(abs);
          } catch {
            continue;
          }
          if (!stat.isFile()) continue;
          // Re-check after the await: sibling directories scan concurrently.
          if (modelCount >= options.maxFiles) {
            truncated = true;
            break;
          }
          modelCount += 1;
          files.push({ kind: 'file', name: entry.name, relPath: rel, format, sizeBytes: stat.size });
        }
      } catch (error) {
        recordSkip(relDir, error);
      }
      return true;
    });
    if (!readOk) return null;

    /** @type {TreeNode[]} */
    const children = [...files];
    if (subdirs.length > 0) {
      if (depth >= options.maxDepth) {
        truncated = true;
      } else {
        const results = await Promise.all(subdirs.map((sub) => scanDir(sub.abs, sub.rel, depth + 1)));
        for (const child of results) if (child) children.push(child);
      }
    }
    if (children.length === 0) return null;
    children.sort(compareTreeNodes);
    return { kind: 'dir', name: relDir ? path.basename(absDir) : rootName, relPath: relDir, children };
  };

  const tree = await scanDir(rootReal, '', 0);
  skipped.sort(collator.compare);
  return {
    root: tree ?? { kind: 'dir', name: rootName, relPath: '', children: [] },
    modelCount,
    truncated,
    skipped,
    warnings
  };
}
