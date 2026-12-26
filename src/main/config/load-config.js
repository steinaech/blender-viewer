import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {Object} AppConfig
 * @property {string} appName
 * @property {string[]} supportedExtensions
 * @property {string[]} ignoredDirNames
 * @property {{ width: number, height: number, minWidth: number, minHeight: number }} window
 * @property {{
 *   defaultTreePaneWidth: number,
 *   minTreePaneWidth: number,
 *   maxTreePaneFraction: number,
 *   defaultInspectorPaneWidth: number,
 *   minInspectorPaneWidth: number,
 *   maxInspectorPaneFraction: number,
 *   defaultInspectorSplitRatio: number,
 *   minInspectorSplitRatio: number,
 *   maxInspectorSplitRatio: number,
 *   minViewportWidth: number
 * }} ui
 * @property {{ maxDepth: number, maxFiles: number, concurrency: number }} scan
 * @property {{ versionProbeTimeoutMs: number, conversionTimeoutMs: number, maxConcurrentExports: number, stdoutBufferBytes: number, stderrBufferBytes: number, progressPrefix: string }} blender
 * @property {{ cacheSchemaVersion: number, maxCacheBytes: number, targetCacheBytes: number, maxEntryAgeDays: number, staleTempAgeHours: number, renameRetryCount: number, renameRetryDelayMs: number }} cache
 * @property {{ maxIssues: number }} diagnostics
 * @property {{ maxRelPathLength: number }} validation
 */

/**
 * @typedef {Object} BlenderDetectConfig
 * @property {string} executableName
 * @property {string[]} rejectedNames
 * @property {string} minVersion
 * @property {string[]} registryKeys
 * @property {string[]} searchGlobs
 */

/**
 * @typedef {Object} LogFilterConfig
 * @property {string[]} ignorePatterns
 * @property {string[]} errorPatterns
 * @property {string[]} warningPatterns
 */

/** @typedef {Record<string, { severity: 'error' | 'warning' | 'info', source: string, title: string, action?: string | null }>} IssueCatalog */

/**
 * @typedef {Object} ExporterOptionsFile
 * @property {number} schemaVersion
 * @property {number} exporterRevision
 * @property {Record<string, unknown>} options
 */

/**
 * @typedef {Object} LoadedConfig
 * @property {AppConfig} app
 * @property {BlenderDetectConfig} blenderDetect
 * @property {LogFilterConfig} logFilters
 * @property {IssueCatalog} issueCatalog
 * @property {ExporterOptionsFile} exporterOptions
 * @property {{ background: string }} viewport
 */

/** @param {string} filePath */
function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Loads all JSON configuration the main process uses (works inside ASAR).
 * @param {{ configDir: string, exporterOptionsPath: string }} paths
 * @returns {LoadedConfig}
 */
export function loadConfig(paths) {
  return {
    app: readJson(path.join(paths.configDir, 'app.json')),
    blenderDetect: readJson(path.join(paths.configDir, 'blender-detect.json')),
    logFilters: readJson(path.join(paths.configDir, 'blender-log-filters.json')),
    issueCatalog: readJson(path.join(paths.configDir, 'issue-catalog.json')),
    exporterOptions: readJson(paths.exporterOptionsPath),
    viewport: readJson(path.join(paths.configDir, 'viewport.json'))
  };
}
