import { execFile as nodeExecFile } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

/** @typedef {import('../../shared/contracts.js').BlenderStatus} BlenderStatus */
/** @typedef {BlenderStatus['source']} BlenderSource */

const VERSION_PATTERN = /Blender\s+(\d+)\.(\d+)(?:\.(\d+))?/;
const DIR_VERSION_PATTERN = /(\d+)\.(\d+)(?:\.(\d+))?/;
const ENV_TOKEN = /\$\{([^}]+)\}/g;
const REGISTRY_VALUE_PATTERN = /REG_(?:EXPAND_)?SZ\s+(.*)$/m;
const MAX_VERSION_OUTPUT_BYTES = 64 * 1024;

/**
 * Parses "Blender 5.3.0" style output into [major, minor, patch].
 * @param {string} text
 * @returns {[number, number, number] | null}
 */
export function parseBlenderVersion(text) {
  const match = VERSION_PATTERN.exec(text ?? '');
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/**
 * @param {string} version  e.g. "4.2.0"
 * @returns {[number, number, number]}
 */
export function parseVersionString(version) {
  const parts = String(version).split('.').map((part) => Number.parseInt(part, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * @param {number[]} a
 * @param {number[]} b
 */
export function compareVersions(a, b) {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Extracts the executable path from a registry `shell\open\command` value,
 * e.g. `"C:\...\blender-launcher.exe" "%1"`.
 * @param {string} regOutput  Output of `reg.exe query <key> /ve`.
 * @returns {string | null}
 */
export function parseRegistryCommand(regOutput) {
  const match = REGISTRY_VALUE_PATTERN.exec(regOutput ?? '');
  if (!match) return null;
  const value = match[1].trim();
  if (value.startsWith('"')) {
    const end = value.indexOf('"', 1);
    return end > 1 ? value.slice(1, end) : null;
  }
  const exeEnd = value.toLowerCase().indexOf('.exe');
  return exeEnd > 0 ? value.slice(0, exeEnd + '.exe'.length) : null;
}

/**
 * Expands `${VAR}` tokens from the environment (case-insensitive on Windows).
 * Returns null if any variable is undefined.
 * @param {string} pattern
 * @param {Record<string, string | undefined>} env
 */
export function expandEnv(pattern, env) {
  const lookup = new Map(Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]));
  let missing = false;
  const expanded = pattern.replace(ENV_TOKEN, (_, name) => {
    const value = lookup.get(String(name).toLowerCase());
    if (!value) missing = true;
    return value ?? '';
  });
  return missing ? null : expanded;
}

/**
 * Expands a Windows glob supporting `*` within path segments.
 * @param {string} pattern
 * @param {{ readdir: (dir: string, opts: { withFileTypes: true }) => Promise<import('node:fs').Dirent[]>, stat: (p: string) => Promise<import('node:fs').Stats> }} fs
 * @returns {Promise<string[]>}
 */
export async function expandGlob(pattern, fs) {
  const normalized = path.win32.normalize(pattern);
  const parsed = path.win32.parse(normalized);
  const segments = normalized.slice(parsed.root.length).split('\\').filter(Boolean);
  /** @type {string[]} */
  let current = [parsed.root];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const isLast = index === segments.length - 1;
    /** @type {string[]} */
    const next = [];
    for (const base of current) {
      if (!segment.includes('*')) {
        next.push(path.win32.join(base, segment));
        continue;
      }
      const regex = new RegExp(`^${segment.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
      let entries;
      try {
        entries = await fs.readdir(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!regex.test(entry.name)) continue;
        if (!isLast && !entry.isDirectory()) continue;
        next.push(path.win32.join(base, entry.name));
      }
    }
    current = next;
  }
  const existing = [];
  for (const candidate of current) {
    try {
      if ((await fs.stat(candidate)).isFile()) existing.push(candidate);
    } catch {
      // Not present.
    }
  }
  return existing;
}

/**
 * @typedef {Object} LocatorDeps
 * @property {Record<string, string | undefined>} env
 * @property {typeof nodeExecFile} execFile
 * @property {{ readdir: any, stat: (p: string) => Promise<import('node:fs').Stats> }} fs
 * @property {() => string | null} getOverride
 * @property {NodeJS.Platform} platform
 */

/**
 * Finds and validates a Blender executable.
 * Priority: manual override → PATH → registry (`HKCR\blendfile\shell\open\command`)
 * → configured search globs (highest version first). `blender-launcher.exe` is
 * rejected as an override and mapped to its sibling `blender.exe` when discovered.
 */
export class BlenderLocator {
  /**
   * @param {{ config: import('../config/load-config.js').BlenderDetectConfig, probeTimeoutMs: number }} options
   * @param {Partial<LocatorDeps>} [deps]
   */
  constructor(options, deps = {}) {
    this.config = options.config;
    this.probeTimeoutMs = options.probeTimeoutMs;
    this.env = deps.env ?? process.env;
    this.execFile = deps.execFile ?? nodeExecFile;
    this.fs = deps.fs ?? fsPromises;
    this.getOverride = deps.getOverride ?? (() => null);
    this.platform = deps.platform ?? process.platform;
    this.minVersion = parseVersionString(this.config.minVersion);
    /** @type {Promise<BlenderStatus> | null} */
    this.cached = null;
  }

  invalidate() {
    this.cached = null;
  }

  /** @returns {Promise<BlenderStatus>} */
  getStatus() {
    if (!this.cached) {
      this.cached = this.#detect();
      this.cached.catch(() => {
        this.cached = null;
      });
    }
    return this.cached;
  }

  /** @param {string} filePath */
  #isRejectedName(filePath) {
    const base = path.win32.basename(filePath).toLowerCase();
    return this.config.rejectedNames.some((name) => name.toLowerCase() === base);
  }

  /** @param {string} filePath */
  #siblingExecutable(filePath) {
    return path.win32.join(path.win32.dirname(filePath), this.config.executableName);
  }

  /**
   * Runs `--version` and checks the minimum version.
   * @param {string} exePath
   * @returns {Promise<{ ok: boolean, version?: string, error?: string }>}
   */
  probe(exePath) {
    return new Promise((resolve) => {
      this.execFile(
        exePath,
        ['--version'],
        { timeout: this.probeTimeoutMs, windowsHide: true, maxBuffer: MAX_VERSION_OUTPUT_BYTES, shell: false },
        (error, stdout) => {
          const version = parseBlenderVersion(String(stdout ?? ''));
          if (!version) {
            resolve({ ok: false, error: error ? `Could not run Blender: ${error.message}` : 'Not a Blender executable' });
            return;
          }
          if (compareVersions(version, this.minVersion) < 0) {
            resolve({ ok: false, error: `Blender ${version.join('.')} is older than required ${this.config.minVersion}` });
            return;
          }
          resolve({ ok: true, version: version.join('.') });
        }
      );
    });
  }

  /**
   * Validates a user-chosen executable (used before persisting an override).
   * @param {string} exePath
   * @returns {Promise<BlenderStatus>}
   */
  async validateOverride(exePath) {
    if (typeof exePath !== 'string' || !path.win32.isAbsolute(exePath)) {
      return { found: false, path: null, version: null, source: 'override', error: 'Path must be absolute' };
    }
    if (this.#isRejectedName(exePath)) {
      return { found: false, path: exePath, version: null, source: 'override', error: `Select ${this.config.executableName}, not ${path.win32.basename(exePath)}` };
    }
    try {
      if (!(await this.fs.stat(exePath)).isFile()) throw new Error('not a file');
    } catch {
      return { found: false, path: exePath, version: null, source: 'override', error: 'File does not exist' };
    }
    const result = await this.probe(exePath);
    if (!result.ok) return { found: false, path: exePath, version: null, source: 'override', error: result.error };
    return { found: true, path: exePath, version: result.version, source: 'override' };
  }

  /** @returns {Promise<string[]>} */
  async #pathCandidates() {
    const pathValue = Object.entries(this.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
    const candidates = [];
    for (const dir of pathValue.split(';').map((entry) => entry.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
      const candidate = path.win32.join(dir, this.config.executableName);
      try {
        if ((await this.fs.stat(candidate)).isFile()) candidates.push(candidate);
      } catch {
        // Not in this PATH entry.
      }
    }
    return candidates;
  }

  /** @returns {Promise<string[]>} */
  async #registryCandidates() {
    if (this.platform !== 'win32') return [];
    const candidates = [];
    for (const key of this.config.registryKeys) {
      const output = await new Promise((resolve) => {
        this.execFile('reg.exe', ['query', key, '/ve'], { timeout: this.probeTimeoutMs, windowsHide: true, shell: false }, (error, stdout) => {
          resolve(error ? '' : String(stdout ?? ''));
        });
      });
      const exe = parseRegistryCommand(/** @type {string} */ (output));
      if (!exe) continue;
      candidates.push(this.#isRejectedName(exe) ? this.#siblingExecutable(exe) : exe);
    }
    return candidates;
  }

  /** @returns {Promise<string[]>} */
  async #searchCandidates() {
    const found = [];
    for (const pattern of this.config.searchGlobs) {
      const expanded = expandEnv(pattern, this.env);
      if (!expanded) continue;
      found.push(...(await expandGlob(expanded, this.fs)));
    }
    const versionOf = (/** @type {string} */ candidate) => {
      const match = DIR_VERSION_PATTERN.exec(path.win32.basename(path.win32.dirname(candidate)));
      return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : [0, 0, 0];
    };
    return found.sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
  }

  /** @returns {Promise<BlenderStatus>} */
  async #detect() {
    const override = this.getOverride();
    if (override) return this.validateOverride(override);

    /** @type {Array<[Exclude<BlenderSource, 'override' | 'none'>, () => Promise<string[]>]>} */
    const sources = [
      ['path', () => this.#pathCandidates()],
      ['registry', () => this.#registryCandidates()],
      ['search', () => this.#searchCandidates()]
    ];
    const tried = new Set();
    let lastError = null;
    for (const [source, list] of sources) {
      for (const candidate of await list()) {
        const key = candidate.toLowerCase();
        if (tried.has(key) || this.#isRejectedName(candidate)) continue;
        tried.add(key);
        const result = await this.probe(candidate);
        if (result.ok) return { found: true, path: candidate, version: result.version, source };
        lastError = result.error;
      }
    }
    return { found: false, path: null, version: null, source: 'none', error: lastError ?? 'Blender was not found' };
  }
}
