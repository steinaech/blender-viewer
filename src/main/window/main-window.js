import { BrowserWindow, screen } from 'electron';

/**
 * @typedef {import('../services/settings-store.js').WindowState} WindowState
 */

/**
 * Returns saved bounds only if they are still visible on a connected display.
 * @param {WindowState | null} saved
 */
function visibleBounds(saved) {
  if (!saved || typeof saved.x !== 'number' || typeof saved.y !== 'number') return null;
  const savedX = saved.x;
  const savedY = saved.y;
  const onScreen = screen.getAllDisplays().some(({ workArea }) =>
    savedX < workArea.x + workArea.width && savedX + saved.width > workArea.x && savedY < workArea.y + workArea.height && savedY + saved.height > workArea.y
  );
  return onScreen ? { x: savedX, y: savedY } : null;
}

/**
 * Creates the hardened main window.
 * @param {{
 *   preloadPath: string,
 *   indexUrl: string,
 *   title: string,
 *   backgroundColor: string,
 *   windowConfig: { width: number, height: number, minWidth: number, minHeight: number },
 *   savedState: WindowState | null,
 *   devTools: boolean,
 *   onStateChange: (state: WindowState) => void
 * }} options
 */
export function createMainWindow(options) {
  const { windowConfig, savedState } = options;
  const position = visibleBounds(savedState);
  const window = new BrowserWindow({
    title: options.title,
    width: Math.max(windowConfig.minWidth, savedState?.width ?? windowConfig.width),
    height: Math.max(windowConfig.minHeight, savedState?.height ?? windowConfig.height),
    ...(position ?? {}),
    minWidth: windowConfig.minWidth,
    minHeight: windowConfig.minHeight,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: options.backgroundColor,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      devTools: options.devTools
    }
  });
  if (savedState?.maximized) window.maximize();
  window.once('ready-to-show', () => window.show());

  const persist = () => {
    if (window.isDestroyed()) return;
    const bounds = window.getNormalBounds();
    options.onStateChange({ width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, maximized: window.isMaximized() });
  };
  window.on('close', persist);

  window.loadURL(options.indexUrl);
  return window;
}
