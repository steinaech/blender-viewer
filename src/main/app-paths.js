import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN_DIR = path.dirname(fileURLToPath(import.meta.url));
/** Project root in development, or `resources/app.asar` when packaged. */
export const PROJECT_ROOT = path.resolve(MAIN_DIR, '..', '..');

const CACHE_VENDOR_DIR = 'Blender Viewer';
const CACHE_DIR_NAME = 'Cache';
const CACHE_LAYOUT_VERSION_DIR = 'v1';
const SETTINGS_FILE_NAME = 'settings.json';

/**
 * @typedef {Object} AppPaths
 * @property {string} projectRoot
 * @property {string} rendererDir
 * @property {string} sharedDir
 * @property {string} configDir
 * @property {string} threeBuildDir
 * @property {string} threeAddonsDir
 * @property {string} preloadPath
 * @property {string} blenderScriptsDir   Real (non-asar) folder holding export_glb.py etc.
 * @property {string} exportScriptPath
 * @property {string} exportSupportPath
 * @property {string} exporterOptionsPath
 * @property {string} settingsPath
 * @property {string} cacheDir
 */

/**
 * Computes every filesystem location the main process needs.
 * Blender cannot read inside ASAR, so packaged builds use `resources/blender`
 * (electron-builder `extraResources`).
 * @param {{ isPackaged: boolean, resourcesPath?: string, userDataDir: string, localAppData?: string, projectRoot?: string }} options
 * @returns {AppPaths}
 */
export function createAppPaths(options) {
  const projectRoot = options.projectRoot ?? PROJECT_ROOT;
  const blenderScriptsDir = options.isPackaged && options.resourcesPath
    ? path.join(options.resourcesPath, 'blender')
    : path.join(projectRoot, 'resources', 'blender');
  const cacheBase = options.localAppData || options.userDataDir;
  return {
    projectRoot,
    rendererDir: path.join(projectRoot, 'src', 'renderer'),
    sharedDir: path.join(projectRoot, 'src', 'shared'),
    configDir: path.join(projectRoot, 'config'),
    threeBuildDir: path.join(projectRoot, 'node_modules', 'three', 'build'),
    threeAddonsDir: options.isPackaged
      ? path.join(projectRoot, 'vendor', 'three', 'addons')
      : path.join(projectRoot, 'node_modules', 'three', 'examples', 'jsm'),
    preloadPath: path.join(projectRoot, 'src', 'preload', 'preload.cjs'),
    blenderScriptsDir,
    exportScriptPath: path.join(blenderScriptsDir, 'export_glb.py'),
    exportSupportPath: path.join(blenderScriptsDir, 'export_support.py'),
    exporterOptionsPath: path.join(blenderScriptsDir, 'exporter-options.json'),
    settingsPath: path.join(options.userDataDir, SETTINGS_FILE_NAME),
    cacheDir: path.join(cacheBase, CACHE_VENDOR_DIR, CACHE_DIR_NAME, CACHE_LAYOUT_VERSION_DIR)
  };
}
