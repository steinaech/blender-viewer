#!/usr/bin/env node
/**
 * Self-refreshing dev runner.
 * - Restarts Electron when src/main, src/preload, src/shared, config or resources/blender change.
 * - Renderer edits (src/renderer) hot-reload the window via src/main/dev/dev-reload.js.
 */
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON_PATH = /** @type {string} */ (require('electron'));
const RESTART_WATCH_DIRS = ['src/main', 'src/preload', 'src/shared', 'config', 'resources/blender'];
const RESTART_DEBOUNCE_MS = 250;
const DEV_ENV_FLAG = 'BLENDER_VIEWER_DEV';
const IGNORED_FILE = /(^|[\\/])(\.|~)|\.(swp|tmp|pyc)$|__pycache__/;

/** @type {import('node:child_process').ChildProcess | null} */
let child = null;
let restarting = false;
/** @type {NodeJS.Timeout | null} */
let timer = null;

function start() {
  child = spawn(ELECTRON_PATH, ['.'], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    windowsHide: false,
    env: { ...process.env, [DEV_ENV_FLAG]: '1', ELECTRON_ENABLE_LOGGING: '1' }
  });
  const current = child;
  current.on('exit', (code) => {
    if (child !== current) return;
    child = null;
    if (restarting) {
      restarting = false;
      start();
      return;
    }
    if (code === 0) process.exit(0); // Window closed normally: stop the dev runner.
    console.log(`[dev] Electron exited with code ${code}; fix the error and save to restart…`);
  });
}

/** @param {import('node:child_process').ChildProcess} proc */
function killTree(proc) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || typeof proc.pid !== 'number') return resolve(undefined);
    if (process.platform === 'win32') {
      execFile('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => resolve(undefined));
    } else {
      proc.kill('SIGTERM');
      resolve(undefined);
    }
  });
}

/** @param {string} reason */
function scheduleRestart(reason) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    console.log(`[dev] ${reason} changed, restarting Electron…`);
    if (!child) {
      start();
      return;
    }
    restarting = true;
    await killTree(child);
  }, RESTART_DEBOUNCE_MS);
}

for (const dir of RESTART_WATCH_DIRS) {
  const absolute = path.join(PROJECT_ROOT, dir);
  if (!fs.existsSync(absolute)) continue;
  fs.watch(absolute, { recursive: true }, (_event, file) => {
    if (file && IGNORED_FILE.test(String(file))) return;
    scheduleRestart(path.join(dir, String(file ?? '')));
  });
}

const shutdown = async () => {
  restarting = false;
  if (child) await killTree(child);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('[dev] Starting Electron (renderer hot-reloads, main/preload/shared/config/resources restart)…');
start();
