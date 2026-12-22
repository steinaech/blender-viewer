import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** @param {string} rel */
export function readProjectJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, ...rel.split('/')), 'utf8'));
}

export const APP_CONFIG = readProjectJson('config/app.json');
export const ISSUE_CATALOG = readProjectJson('config/issue-catalog.json');
export const LOG_FILTERS = readProjectJson('config/blender-log-filters.json');
export const BLENDER_DETECT = readProjectJson('config/blender-detect.json');
export const EXPORTER_OPTIONS = readProjectJson('resources/blender/exporter-options.json');
export const FAKE_BLENDER = path.join(PROJECT_ROOT, 'tests', 'helpers', 'fake-blender.mjs');
