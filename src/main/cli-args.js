import path from 'node:path';

/**
 * Resolves a raw folder candidate against cwd without trimming meaningful folder names.
 * @param {string} raw
 * @param {string} cwd
 * @returns {string | null}
 */
function resolveCandidate(raw, cwd) {
  if (!raw || !raw.trim()) return null;
  return path.resolve(cwd, raw);
}

/**
 * Extracts a requested folder path from Electron process argv or `second-instance` commandLine.
 * Supports:
 * - `--open-folder=<path>` (used by Windows Explorer context menu to prevent arg reordering)
 * - `--open-folder <path>`
 * - A bare positional folder path (e.g. `Blender Viewer.exe "C:\models"` or after `--`)
 *
 * Unrelated Chromium/Electron switches (e.g. `--allow-file-access-from-files`) are ignored.
 * @param {readonly string[]} argv
 * @param {{ isPackaged: boolean, cwd?: string }} options
 * @returns {string | null}
 */
export function parseOpenFolderArg(argv, options) {
  if (!Array.isArray(argv)) return null;
  const startIndex = options.isPackaged ? 1 : 2;
  const args = argv.slice(startIndex);
  const cwd = options.cwd ?? process.cwd();

  /** @type {string | null} */
  let positional = null;
  let afterTerminator = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;

    if (!afterTerminator) {
      if (arg === '--') {
        afterTerminator = true;
        continue;
      }
      if (arg.startsWith('--open-folder=')) {
        return resolveCandidate(arg.slice('--open-folder='.length), cwd);
      }
      if (arg === '--open-folder') {
        const next = args[i + 1];
        if (typeof next !== 'string' || next === '--') return null;
        return resolveCandidate(next, cwd);
      }
      if (arg.startsWith('-')) {
        continue;
      }
    }

    if (positional === null && arg.trim().length > 0) {
      positional = arg;
    }
  }

  return positional ? resolveCandidate(positional, cwd) : null;
}
