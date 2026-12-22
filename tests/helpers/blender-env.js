import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BlenderLocator } from '../../src/main/services/blender-locator.js';
import { APP_CONFIG, BLENDER_DETECT, PROJECT_ROOT } from './config.js';

const FIXTURE_BUILD_TIMEOUT_MS = 180000;
const BUILD_SCRIPT = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'build_fixtures.py');

/**
 * Locates a real Blender install (honours BLENDER_PATH as an override).
 * @returns {Promise<import('../../src/shared/contracts.js').BlenderStatus>}
 */
export async function locateBlender() {
  const locator = new BlenderLocator(
    { config: BLENDER_DETECT, probeTimeoutMs: APP_CONFIG.blender.versionProbeTimeoutMs },
    { getOverride: () => process.env.BLENDER_PATH || null }
  );
  return locator.getStatus();
}

/**
 * Generates .blend fixtures headlessly into `outDir` and returns the manifest.
 * @param {string} blenderPath
 * @param {string} outDir
 * @returns {Record<string, string>}
 */
export function buildFixtures(blenderPath, outDir) {
  const result = spawnSync(blenderPath, ['--background', '--factory-startup', '--python', BUILD_SCRIPT, '--', '--out', outDir], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: FIXTURE_BUILD_TIMEOUT_MS
  });
  const manifestPath = path.join(outDir, 'manifest.json');
  if (result.status !== 0 || !fs.existsSync(manifestPath)) {
    throw new Error(`Fixture build failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

/** @param {number} pid */
export function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
