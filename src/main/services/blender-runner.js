import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { ByteRingBuffer } from '../util/ring-buffer.js';
import { createLineSplitter } from '../util/line-splitter.js';
import { killProcessTree as defaultKillTree } from '../util/process-tree-kill.js';

/** @typedef {import('../../shared/contracts.js').LoadStage} LoadStage */

/** Exit codes shared with resources/blender/export_support.py. */
export const EXIT_CODES = Object.freeze({
  ok: 0,
  openFailed: 3,
  exportFailed: 4,
  badArgs: 5,
  /** Uncaught Python exception (`--python-exit-code`). */
  pythonError: 9
});

const KNOWN_STAGES =new Set(['opening', 'auditing', 'exporting', 'finalizing']);
/** Partial lines longer than this are flushed to bound memory on binary garbage. */
const MAX_PENDING_LINE_CHARS = 16 * 1024;

/**
 * @typedef {Object} RunExportOptions
 * @property {string} blenderPath
 * @property {string} scriptPath
 * @property {string} jobPath
 * @property {Record<string, unknown>} job
 * @property {number} timeoutMs
 * @property {AbortSignal} [signal]
 * @property {(stage: LoadStage) => void} [onProgress]
 * @property {(pid: number) => void} [onSpawn]
 */

/**
 * @typedef {Object} RunExportResult
 * @property {number | null} exitCode
 * @property {string | null} signal
 * @property {boolean} timedOut
 * @property {boolean} aborted
 * @property {string} stdout   Bounded tail (progress lines removed).
 * @property {string} stderr   Bounded tail.
 * @property {number | null} pid
 * @property {string} [spawnError]
 */

/**
 * Builds the Blender command line (no shell).
 * @param {string} scriptPath
 * @param {string} jobPath
 */
export function buildBlenderArgs(scriptPath, jobPath) {
  return [
    '--background',
    '--factory-startup',
    '--disable-autoexec',
    '--python-exit-code',
    String(EXIT_CODES.pythonError),
    '--python',
    scriptPath,
    '--',
    '--job',
    jobPath
  ];
}

/**
 * Runs headless Blender exports.
 */
export class BlenderRunner {
  /**
   * @param {{ stdoutBufferBytes: number, stderrBufferBytes: number, progressPrefix: string }} options
   * @param {{ spawn?: typeof nodeSpawn, killTree?: typeof defaultKillTree, argsPrefix?: string[] }} [deps]
   *   `argsPrefix` lets tests run a fake Blender script through `process.execPath`.
   */
  constructor(options, deps = {}) {
    this.options = options;
    this.spawn = deps.spawn ?? nodeSpawn;
    this.killTree = deps.killTree ?? defaultKillTree;
    this.argsPrefix = deps.argsPrefix ?? [];
  }

  /**
   * Writes the job file, spawns Blender, streams progress and resolves when the
   * process has fully exited. Never rejects for process failures.
   * @param {RunExportOptions} options
   * @returns {Promise<RunExportResult>}
   */
  async run(options) {
    const stdoutTail = new ByteRingBuffer(this.options.stdoutBufferBytes);
    const stderrTail = new ByteRingBuffer(this.options.stderrBufferBytes);
    const base = { exitCode: null, signal: null, timedOut: false, pid: null };
    if (options.signal?.aborted) return { ...base, aborted: true, stdout: '', stderr: '' };

    await fs.writeFile(options.jobPath, JSON.stringify({ ...options.job, progressPrefix: this.options.progressPrefix }), 'utf8');

    const prefix = this.options.progressPrefix;
    const stdoutLines = createLineSplitter(
      (line) => {
        if (line.startsWith(prefix)) {
          const stage = line.slice(prefix.length).trim();
          if (KNOWN_STAGES.has(stage)) options.onProgress?.(/** @type {LoadStage} */ (stage));
          return;
        }
        stdoutTail.push(`${line}\n`);
      },
      { maxPendingChars: MAX_PENDING_LINE_CHARS }
    );

    // Cancellation may have arrived while the job file was being written.
    if (options.signal?.aborted) return { ...base, aborted: true, stdout: '', stderr: '' };

    return new Promise((resolve) => {
      let timedOut = false;
      let aborted = false;
      let settled = false;
      /** @type {import('node:child_process').ChildProcess} */
      let child;
      try {
        child = this.spawn(options.blenderPath, [...this.argsPrefix, ...buildBlenderArgs(options.scriptPath, options.jobPath)], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
      } catch (error) {
        resolve({ ...base, aborted: false, stdout: '', stderr: '', spawnError: /** @type {Error} */ (error).message });
        return;
      }
      if (typeof child.pid === 'number') options.onSpawn?.(child.pid);
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk) => stdoutLines.push(chunk));
      child.stderr?.on('data', (chunk) => stderrTail.push(chunk));

      const kill = () => {
        this.killTree(child).catch(() => {});
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, options.timeoutMs);
      const onAbort = () => {
        aborted = true;
        kill();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) onAbort();

      /** @param {Partial<RunExportResult>} extra */
      const finish = (extra) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        stdoutLines.flush();
        resolve({
          exitCode: null,
          signal: null,
          pid: child.pid ?? null,
          ...extra,
          timedOut,
          aborted,
          stdout: stdoutTail.toString(),
          stderr: stderrTail.toString()
        });
      };
      child.once('error', (error) => finish({ spawnError: error.message }));
      child.once('close', (code, signal) => finish({ exitCode: code, signal }));
    });
  }
}
