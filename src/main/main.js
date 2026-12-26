import { app, dialog, net, protocol, screen } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { createAppPaths } from './app-paths.js';
import { parseOpenFolderArg } from './cli-args.js';
import { loadConfig } from './config/load-config.js';
import { startRendererReload, isDevMode } from './dev/dev-reload.js';
import { IPC_CHANNELS } from './ipc/channels.js';
import { createIpcHandlers } from './ipc/ipc-handlers.js';
import { registerIpcRoutes } from './ipc/ipc-router.js';
import { APP_INDEX_URL, APP_ORIGIN, APP_SCHEME, createAppProtocolHandler, createMountTable } from './protocols/app-protocol.js';
import { createAssetProtocolHandler } from './protocols/asset-protocol.js';
import { registerPrivilegedSchemes } from './protocols/schemes.js';
import { applySecurityHardening } from './security/hardening.js';
import { ASSET_SCHEME, AssetRegistry } from './services/asset-registry.js';
import { BlenderLocator } from './services/blender-locator.js';
import { BlenderRunner } from './services/blender-runner.js';
import { compileLogFilters } from './services/conversion-report.js';
import { ConversionService } from './services/conversion-service.js';
import { scanFolder } from './services/folder-scanner.js';
import { GlbCache } from './services/glb-cache.js';
import { ModelResolver } from './services/model-resolver.js';
import { ROOT_CHANGED_EVENT, RootRegistry } from './services/root-registry.js';
import { SettingsStore } from './services/settings-store.js';
import { createMainWindow } from './window/main-window.js';

const APP_PREFIX = `${APP_ORIGIN}/`;
const FALLBACK_TMP_DIR_NAME = 'blender-viewer-tmp';

// Must happen before the app is ready.
registerPrivilegedSchemes();

/** @type {Electron.BrowserWindow | null} */
let mainWindow = null;
/** @type {string | null} */
let pendingRootDir = parseOpenFolderArg(process.argv, { isPackaged: app.isPackaged });
/** @type {((dirPath: string) => Promise<void>) | null} */
let openFolderFromInstance = null;
let shuttingDown = false;
/** @type {Array<() => Promise<void> | void>} */
const shutdownTasks = [];

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const requestedDir = parseOpenFolderArg(commandLine, { isPackaged: app.isPackaged, cwd: workingDirectory });
    if (requestedDir) {
      if (openFolderFromInstance) {
        openFolderFromInstance(requestedDir).catch(() => {});
      } else {
        pendingRootDir = requestedDir;
      }
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (shuttingDown) return;
    shuttingDown = true;
    event.preventDefault();
    Promise.allSettled(shutdownTasks.map((task) => task())).finally(() => app.quit());
  });
  bootstrap().catch((error) => {
    dialog.showErrorBox('Blender Viewer failed to start', String(error?.stack ?? error));
    app.exit(1);
  });
}

async function bootstrap() {
  await app.whenReady();
  const devMode = isDevMode();
  const paths = createAppPaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    userDataDir: app.getPath('userData'),
    localAppData: process.env.LOCALAPPDATA
  });
  const config = loadConfig(paths);
  const appConfig = config.app;
  const retry = { retryCount: appConfig.cache.renameRetryCount, retryDelayMs: appConfig.cache.renameRetryDelayMs };

  applySecurityHardening({ allowedPrefix: APP_PREFIX });
  protocol.handle(APP_SCHEME, createAppProtocolHandler({ mounts: createMountTable(paths), fetchFile: (url) => net.fetch(url) }));

  const settings = new SettingsStore({
    filePath: paths.settingsPath,
    defaults: {
      treePaneWidth: appConfig.ui.defaultTreePaneWidth,
      inspectorPaneWidth: appConfig.ui.defaultInspectorPaneWidth,
      inspectorSplitRatio: appConfig.ui.defaultInspectorSplitRatio
    },
    retry
  });
  await settings.load();

  const rootRegistry = new RootRegistry();
  const assetRegistry = new AssetRegistry();
  protocol.handle(ASSET_SCHEME, createAssetProtocolHandler({ assetRegistry, allowedOrigin: APP_ORIGIN }));

  const cache = new GlbCache({ dir: paths.cacheDir, fallbackTmpDir: path.join(os.tmpdir(), FALLBACK_TMP_DIR_NAME), config: appConfig.cache });
  await cache.init();

  const locator = new BlenderLocator(
    { config: config.blenderDetect, probeTimeoutMs: appConfig.blender.versionProbeTimeoutMs },
    { getOverride: () => settings.get().blenderPathOverride }
  );
  const runner = new BlenderRunner(appConfig.blender);
  const conversionService = new ConversionService({
    locator,
    runner,
    cache,
    catalog: config.issueCatalog,
    filters: compileLogFilters(config.logFilters),
    exportScriptPath: paths.exportScriptPath,
    scriptHashPaths: [paths.exportScriptPath, paths.exportSupportPath],
    exporterOptionsPath: paths.exporterOptionsPath,
    exporterOptions: config.exporterOptions.options,
    timeoutMs: appConfig.blender.conversionTimeoutMs,
    cacheSchemaVersion: appConfig.cache.cacheSchemaVersion,
    maxIssues: appConfig.diagnostics.maxIssues
  });
  const modelResolver = new ModelResolver({
    rootRegistry,
    assetRegistry,
    conversionService,
    catalog: config.issueCatalog,
    maxIssues: appConfig.diagnostics.maxIssues
  });

  rootRegistry.on(ROOT_CHANGED_EVENT, () => {
    modelResolver.cancelAll();
    conversionService.cancelAll().catch(() => {});
    assetRegistry.revokeAll().catch(() => {});
  });

  const handlers = createIpcHandlers({
    settings,
    rootRegistry,
    assetRegistry,
    modelResolver,
    locator,
    scan: (rootReal, rootName) =>
      scanFolder(rootReal, rootName, {
        ...appConfig.scan,
        ignoredDirNames: appConfig.ignoredDirNames,
        supportedExtensions: appConfig.supportedExtensions,
        maxIssues: appConfig.diagnostics.maxIssues,
        issueCatalog: config.issueCatalog
      }),
    pickDirectory: async (window) => {
      const options = /** @type {Electron.OpenDialogOptions} */ ({ title: 'Open Folder', properties: ['openDirectory'] });
      const result = window ? await dialog.showOpenDialog(/** @type {Electron.BrowserWindow} */ (window), options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
    pickExecutable: async (window) => {
      const options = /** @type {Electron.OpenDialogOptions} */ ({
        title: 'Select blender.exe',
        properties: ['openFile'],
        filters: [{ name: 'Blender', extensions: ['exe'] }]
      });
      const result = window ? await dialog.showOpenDialog(/** @type {Electron.BrowserWindow} */ (window), options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
    getMaxTreePaneWidth: () => Math.floor(screen.getPrimaryDisplay().workAreaSize.width * appConfig.ui.maxTreePaneFraction),
    getMaxInspectorPaneWidth: () => Math.floor(screen.getPrimaryDisplay().workAreaSize.width * appConfig.ui.maxInspectorPaneFraction),
    limits: {
      maxRelPathLength: appConfig.validation.maxRelPathLength,
      minTreePaneWidth: appConfig.ui.minTreePaneWidth,
      minInspectorPaneWidth: appConfig.ui.minInspectorPaneWidth,
      minInspectorSplitRatio: appConfig.ui.minInspectorSplitRatio,
      maxInspectorSplitRatio: appConfig.ui.maxInspectorSplitRatio
    },
    consumeInitialRootDir: () => {
      const next = pendingRootDir;
      pendingRootDir = null;
      return next;
    }
  });
  openFolderFromInstance = async (dirPath) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) {
      pendingRootDir = dirPath;
      return;
    }
    const info = await handlers.openRoot(dirPath);
    if (!info || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.webContents.isLoadingMainFrame()) {
      pendingRootDir = info.displayPath;
      return;
    }
    mainWindow.webContents.send(IPC_CHANNELS.rootOpened, info);
  };
  registerIpcRoutes(handlers, { allowedOriginPrefix: APP_PREFIX });

  mainWindow = createMainWindow({
    preloadPath: paths.preloadPath,
    indexUrl: APP_INDEX_URL,
    title: appConfig.appName,
    backgroundColor: config.viewport.background,
    windowConfig: appConfig.window,
    savedState: settings.get().window,
    devTools: devMode || !app.isPackaged,
    onStateChange: (state) => {
      settings.update((draft) => {
        draft.window = state;
      }).catch(() => {});
    }
  });
  const contents = mainWindow.webContents;
  const ownerId = contents.id;
  const revokeOwnerSessions = () => {
    modelResolver.cancelOwner(ownerId);
    assetRegistry.revokeOwner(ownerId).catch(() => {});
  };
  // Reloads keep the same webContents id: drop sessions/pins from the old document.
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) revokeOwnerSessions();
  });
  contents.on('render-process-gone', revokeOwnerSessions);
  contents.once('destroyed', revokeOwnerSessions);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (devMode) {
    const stopReload = startRendererReload({ rendererDir: paths.rendererDir, getWebContents: () => mainWindow?.webContents ?? null });
    shutdownTasks.push(stopReload);
  }
  shutdownTasks.push(
    () => {
      modelResolver.cancelAll();
    },
    () => conversionService.cancelAll(),
    () => assetRegistry.revokeAll(),
    () => settings.flush()
  );
}
