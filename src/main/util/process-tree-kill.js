import { execFile as nodeExecFile } from 'node:child_process';

/**
 * Kills a child process and all its descendants.
 * On Windows uses `taskkill.exe /PID <pid> /T /F`, falling back to `child.kill()`.
 * Resolves once the kill attempt completes (not necessarily when the process exits).
 * @param {import('node:child_process').ChildProcess} child
 * @param {{ execFile?: typeof nodeExecFile, platform?: NodeJS.Platform }} [deps]
 * @returns {Promise<'taskkill' | 'signal' | 'already-exited'>}
 */
export function killProcessTree(child, deps = {}) {
  const execFile = deps.execFile ?? nodeExecFile;
  const platform = deps.platform ?? process.platform;
  if (!child || child.exitCode !== null || child.signalCode !== null || typeof child.pid !== 'number') {
    return Promise.resolve('already-exited');
  }
  const fallback = () => {
    try {
      child.kill('SIGKILL');
    } catch {
      // Process may have exited between checks.
    }
    return /** @type {'signal'} */ ('signal');
  };
  if (platform !== 'win32') return Promise.resolve(fallback());
  return new Promise((resolve) => {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (error) => {
      if (error && child.exitCode === null && child.signalCode === null) {
        resolve(fallback());
        return;
      }
      resolve('taskkill');
    });
  });
}
