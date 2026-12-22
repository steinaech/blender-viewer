import fs from 'node:fs';

/** Coalesces bursts of file events (editors write several times per save). */
const RELOAD_DEBOUNCE_MS = 150;
export const DEV_ENV_FLAG = 'BLENDER_VIEWER_DEV';

/** @param {Record<string, string | undefined>} [env] */
export function isDevMode(env = process.env) {
  return env[DEV_ENV_FLAG] === '1';
}

/**
 * Watches the renderer folder and reloads the window on change (dev only).
 * Main/preload/shared/config changes are handled by scripts/dev.mjs restarting Electron.
 * @param {{ rendererDir: string, getWebContents: () => Electron.WebContents | null }} options
 * @returns {() => void} Stop function.
 */
export function startRendererReload({ rendererDir, getWebContents }) {
  /** @type {NodeJS.Timeout | null} */
  let timer = null;
  let watcher;
  try {
    watcher = fs.watch(rendererDir, { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const contents = getWebContents();
        if (contents && !contents.isDestroyed()) contents.reloadIgnoringCache();
      }, RELOAD_DEBOUNCE_MS);
    });
  } catch {
    return () => {};
  }
  return () => {
    if (timer) clearTimeout(timer);
    watcher.close();
  };
}
