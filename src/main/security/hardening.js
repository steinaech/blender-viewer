import { app, session } from 'electron';

/**
 * True when `url` is inside the app bundle origin.
 * @param {string} url
 * @param {string} allowedPrefix
 */
export function isAllowedNavigation(url, allowedPrefix) {
  return typeof url === 'string' && url.startsWith(allowedPrefix);
}

/**
 * Applies process-wide hardening: denies permissions, new windows, webviews and
 * navigation outside `allowedPrefix` for every webContents ever created.
 * @param {{ allowedPrefix: string }} options
 */
export function applySecurityHardening({ allowedPrefix }) {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler?.(() => false);

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedNavigation(url, allowedPrefix)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAllowedNavigation(url, allowedPrefix)) event.preventDefault();
    });
    contents.on('will-frame-navigate', (event) => {
      if (!isAllowedNavigation(event.url, allowedPrefix)) event.preventDefault();
    });
  });
}
