import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  BlenderLocator,
  compareVersions,
  expandEnv,
  expandGlob,
  parseBlenderVersion,
  parseRegistryCommand
} from '../../../src/main/services/blender-locator.js';
import { BLENDER_DETECT } from '../../helpers/config.js';

/**
 * In-memory filesystem: set of file paths (Windows, case-insensitive).
 * @param {string[]} files
 */
function fakeFs(files) {
  const normalized = files.map((file) => path.win32.normalize(file));
  const lower = new Set(normalized.map((file) => file.toLowerCase()));
  const dirs = new Set();
  for (const file of normalized) {
    let dir = path.win32.dirname(file);
    while (dir && !dirs.has(dir.toLowerCase()) && path.win32.dirname(dir) !== dir) {
      dirs.add(dir.toLowerCase());
      dir = path.win32.dirname(dir);
    }
    dirs.add(dir.toLowerCase());
  }
  return {
    async stat(/** @type {string} */ target) {
      const key = path.win32.normalize(target).toLowerCase();
      if (lower.has(key)) return { isFile: () => true, isDirectory: () => false };
      if (dirs.has(key)) return { isFile: () => false, isDirectory: () => true };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    async readdir(/** @type {string} */ dir) {
      const prefix = path.win32.normalize(dir).toLowerCase().replace(/\\?$/, '\\');
      const names = new Map();
      for (const entry of [...normalized, ...[...dirs]]) {
        if (!entry.toLowerCase().startsWith(prefix)) continue;
        const rest = entry.slice(prefix.length);
        if (!rest) continue;
        const name = rest.split('\\')[0];
        const isDir = rest.includes('\\') || dirs.has((prefix + name).toLowerCase());
        if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), { name: normalized.find((f) => f.toLowerCase().startsWith(prefix + name.toLowerCase()))?.slice(prefix.length).split('\\')[0] ?? name, isDirectory: () => isDir });
      }
      if (names.size === 0 && !dirs.has(path.win32.normalize(dir).toLowerCase())) throw new Error('ENOENT');
      return [...names.values()];
    }
  };
}

/**
 * Fake execFile: `--version` answers from a version map; reg.exe answers from `registry`.
 * @param {Record<string, string>} versions  lowercased exe path → version string
 * @param {string} [registry]
 */
function fakeExec(versions, registry = '') {
  const calls = [];
  const execFile = (file, args, _opts, callback) => {
    calls.push([file, ...args]);
    if (file === 'reg.exe') {
      callback(registry ? null : new Error('not found'), registry, '');
      return;
    }
    const version = versions[file.toLowerCase()];
    if (version) callback(null, `Blender ${version}\n\tbuild date: x\n`, '');
    else callback(new Error('spawn failed'), '', '');
  };
  return { execFile, calls };
}

const PF = 'C:\\Program Files';
const env = { ProgramFiles: PF, 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PATH: 'C:\\Windows;C:\\Tools' };

function makeLocator({ files = [], versions = {}, registry = '', override = null, extraEnv = {} } = {}) {
  const exec = fakeExec(versions, registry);
  const locator = new BlenderLocator(
    { config: BLENDER_DETECT, probeTimeoutMs: 1000 },
    { env: { ...env, ...extraEnv }, execFile: /** @type {any} */ (exec.execFile), fs: fakeFs(files), getOverride: () => override, platform: 'win32' }
  );
  return { locator, calls: exec.calls };
}

test('parsers', () => {
  assert.deepEqual(parseBlenderVersion('Blender 5.3.0\n\tbuild date'), [5, 3, 0]);
  assert.deepEqual(parseBlenderVersion('Blender 4.2'), [4, 2, 0]);
  assert.equal(parseBlenderVersion('Python 3.11'), null);
  assert.equal(compareVersions([5, 3, 0], [4, 2, 0]) > 0, true);
  assert.equal(
    parseRegistryCommand('\r\nHKEY_CLASSES_ROOT\\blendfile\\shell\\open\\command\r\n    (Default)    REG_SZ    "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender-launcher.exe" "%1"\r\n'),
    'C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender-launcher.exe'
  );
  assert.equal(parseRegistryCommand('    (Default)    REG_SZ    C:\\B\\blender.exe %1'), 'C:\\B\\blender.exe');
  assert.equal(expandEnv('${programfiles}\\x', env), 'C:\\Program Files\\x');
  assert.equal(expandEnv('${NOPE}\\x', env), null);
});

test('expandGlob matches wildcard directory segments', async () => {
  const fs = fakeFs([`${PF}\\Blender Foundation\\Blender 4.2\\blender.exe`, `${PF}\\Blender Foundation\\Blender 5.3\\blender.exe`, `${PF}\\Blender Foundation\\Other\\blender.exe`]);
  const found = await expandGlob(`${PF}\\Blender Foundation\\Blender *\\blender.exe`, fs);
  assert.deepEqual(found.sort(), [`${PF}\\Blender Foundation\\Blender 4.2\\blender.exe`, `${PF}\\Blender Foundation\\Blender 5.3\\blender.exe`]);
});

test('override wins and is validated', async () => {
  const exe = 'D:\\Custom\\blender.exe';
  const { locator } = makeLocator({ files: [exe, 'C:\\Tools\\blender.exe'], versions: { [exe.toLowerCase()]: '5.3.0', 'c:\\tools\\blender.exe': '5.2.0' }, override: exe });
  assert.deepEqual(await locator.getStatus(), { found: true, path: exe, version: '5.3.0', source: 'override' });
});

test('invalid override reports an error instead of silently falling back', async () => {
  const { locator } = makeLocator({ files: ['C:\\Tools\\blender.exe'], versions: { 'c:\\tools\\blender.exe': '5.3.0' }, override: 'D:\\Missing\\blender.exe' });
  const status = await locator.getStatus();
  assert.equal(status.found, false);
  assert.equal(status.source, 'override');
  assert.match(status.error, /does not exist/);
});

test('launcher is rejected as override', async () => {
  const launcher = `${PF}\\Blender Foundation\\Blender 5.3\\blender-launcher.exe`;
  const { locator } = makeLocator({ files: [launcher] });
  const status = await locator.validateOverride(launcher);
  assert.equal(status.found, false);
  assert.match(status.error, /blender\.exe/);
});

test('PATH beats registry and search', async () => {
  const pathExe = 'C:\\Tools\\blender.exe';
  const searchExe = `${PF}\\Blender Foundation\\Blender 5.3\\blender.exe`;
  const { locator } = makeLocator({ files: [pathExe, searchExe], versions: { [pathExe.toLowerCase()]: '4.4.0', [searchExe.toLowerCase()]: '5.3.0' } });
  assert.deepEqual(await locator.getStatus(), { found: true, path: pathExe, version: '4.4.0', source: 'path' });
});

test('registry launcher maps to sibling blender.exe', async () => {
  const exe = `${PF}\\Blender Foundation\\Blender 5.3\\blender.exe`;
  const registry = `    (Default)    REG_SZ    "${PF}\\Blender Foundation\\Blender 5.3\\blender-launcher.exe" "%1"`;
  const { locator } = makeLocator({ files: [exe], versions: { [exe.toLowerCase()]: '5.3.0' }, registry, extraEnv: { PATH: '' } });
  assert.deepEqual(await locator.getStatus(), { found: true, path: exe, version: '5.3.0', source: 'registry' });
});

test('search picks highest version and skips too-old installs', async () => {
  const old = `${PF}\\Blender Foundation\\Blender 3.6\\blender.exe`;
  const mid = `${PF}\\Blender Foundation\\Blender 4.2\\blender.exe`;
  const high = `${PF}\\Blender Foundation\\Blender 5.3\\blender.exe`;
  const { locator } = makeLocator({ files: [old, mid, high], versions: { [old.toLowerCase()]: '3.6.0', [mid.toLowerCase()]: '4.2.0', [high.toLowerCase()]: '5.3.0' }, extraEnv: { PATH: '' } });
  assert.deepEqual(await locator.getStatus(), { found: true, path: high, version: '5.3.0', source: 'search' });

  const { locator: onlyOld } = makeLocator({ files: [old], versions: { [old.toLowerCase()]: '3.6.0' }, extraEnv: { PATH: '' } });
  const status = await onlyOld.getStatus();
  assert.equal(status.found, false);
  assert.equal(status.source, 'none');
  assert.match(status.error, /older than required 4\.2\.0/);
});

test('status is cached until invalidated', async () => {
  const exe = 'C:\\Tools\\blender.exe';
  const { locator, calls } = makeLocator({ files: [exe], versions: { [exe.toLowerCase()]: '5.3.0' } });
  await locator.getStatus();
  await locator.getStatus();
  const probes = calls.filter((call) => call[1] === '--version').length;
  assert.equal(probes, 1);
  locator.invalidate();
  await locator.getStatus();
  assert.equal(calls.filter((call) => call[1] === '--version').length, 2);
});
