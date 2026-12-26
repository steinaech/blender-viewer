import { isExistingDirectory } from '../services/root-registry.js';
import { validateAssetId, validateLoadRequest, validateRequestId, validateUiPatch } from './validators.js';

/** @typedef {import('../../shared/contracts.js').TreeScanResult} TreeScanResult */
/** @typedef {import('../../shared/contracts.js').BlenderStatus} BlenderStatus */

/**
 * @typedef {Object} HandlerContext
 * @property {number} ownerId                      Sender webContents id.
 * @property {(payload: unknown) => void} sendProgress  Sends `model:progress` to the sender.
 * @property {unknown} [window]                     Parent window for native dialogs.
 */

/**
 * @typedef {Object} HandlerDeps
 * @property {import('../services/settings-store.js').SettingsStore} settings
 * @property {import('../services/root-registry.js').RootRegistry} rootRegistry
 * @property {import('../services/asset-registry.js').AssetRegistry} assetRegistry
 * @property {import('../services/model-resolver.js').ModelResolver} modelResolver
 * @property {import('../services/blender-locator.js').BlenderLocator} locator
 * @property {(rootReal: string, rootName: string) => Promise<TreeScanResult>} scan
 * @property {(window: unknown) => Promise<string | null>} pickDirectory
 * @property {(window: unknown) => Promise<string | null>} pickExecutable
 * @property {() => number} getMaxTreePaneWidth
 * @property {() => number} [getMaxInspectorPaneWidth]
 * @property {{
 *   maxRelPathLength: number,
 *   minTreePaneWidth: number,
 *   minInspectorPaneWidth?: number,
 *   minInspectorSplitRatio?: number,
 *   maxInspectorSplitRatio?: number
 * }} limits
 * @property {() => string | null} [consumeInitialRootDir]
 */

/**
 * Creates channel-agnostic handlers. Each validates input, then delegates to services.
 * @param {HandlerDeps} deps
 */
export function createIpcHandlers(deps) {
  const uiSettings = () => {
    const ui = deps.settings.get().ui;
    return {
      treePaneWidth: ui.treePaneWidth,
      inspectorPaneWidth: ui.inspectorPaneWidth,
      inspectorSplitRatio: ui.inspectorSplitRatio
    };
  };

  /**
   * Main-process helper to activate and persist a folder path (e.g. from CLI launch args).
   * Intentionally not exposed over IPC so the renderer cannot pass arbitrary filesystem paths.
   * @param {string} dirPath
   * @returns {Promise<import('../../shared/contracts.js').RootInfo | null>}
   */
  async function openRoot(dirPath) {
    if (!(await isExistingDirectory(dirPath))) return null;
    try {
      const info = await deps.rootRegistry.setRoot(dirPath);
      await deps.settings.update((draft) => {
        draft.lastRootDir = info.displayPath;
      });
      return info;
    } catch {
      return null;
    }
  }

  return {
    openRoot,

    /** @param {HandlerContext} ctx */
    async rootPick(ctx) {
      const chosen = await deps.pickDirectory(ctx.window);
      if (!chosen) return null;
      const info = await deps.rootRegistry.setRoot(chosen);
      await deps.settings.update((draft) => {
        draft.lastRootDir = info.displayPath;
      });
      return info;
    },

    async rootRestore() {
      const initial = deps.consumeInitialRootDir?.() ?? null;
      if (initial) {
        const opened = await openRoot(initial);
        if (opened) return opened;
      }
      const last = deps.settings.get().lastRootDir;
      if (!last) return null;
      if (!(await isExistingDirectory(last))) {
        await deps.settings.update((draft) => {
          draft.lastRootDir = null;
        });
        return null;
      }
      const current = deps.rootRegistry.info();
      if (current && current.displayPath === last) return current;
      try {
        return await deps.rootRegistry.setRoot(last);
      } catch {
        return null;
      }
    },

    /** @returns {Promise<TreeScanResult>} */
    async treeScan() {
      const root = deps.rootRegistry.current;
      if (!root) return { root: null, modelCount: 0, truncated: false, skipped: [], warnings: [] };
      return deps.scan(root.realPath, root.name);
    },

    /** @param {HandlerContext} ctx @param {unknown} request */
    async modelLoad(ctx, request) {
      const { relPath, requestId } = validateLoadRequest(request, deps.limits);
      return deps.modelResolver.load({
        ownerId: ctx.ownerId,
        relPath,
        requestId,
        onProgress: (stage) => ctx.sendProgress({ requestId, stage })
      });
    },

    /** @param {HandlerContext} ctx @param {unknown} requestId */
    async modelCancel(ctx, requestId) {
      deps.modelResolver.cancel(ctx.ownerId, validateRequestId(requestId));
    },

    /** @param {HandlerContext} ctx @param {unknown} assetId */
    async modelRelease(ctx, assetId) {
      await deps.assetRegistry.release(ctx.ownerId, validateAssetId(assetId));
    },

    /** @returns {Promise<BlenderStatus>} */
    async blenderStatus() {
      return deps.locator.getStatus();
    },

    /** @param {HandlerContext} ctx @returns {Promise<BlenderStatus>} */
    async blenderPick(ctx) {
      const chosen = await deps.pickExecutable(ctx.window);
      if (!chosen) return deps.locator.getStatus();
      const status = await deps.locator.validateOverride(chosen);
      if (!status.found) return status;
      await deps.settings.update((draft) => {
        draft.blenderPathOverride = chosen;
      });
      deps.locator.invalidate();
      return deps.locator.getStatus();
    },

    /** @returns {Promise<BlenderStatus>} */
    async blenderClearOverride() {
      await deps.settings.update((draft) => {
        draft.blenderPathOverride = null;
      });
      deps.locator.invalidate();
      return deps.locator.getStatus();
    },

    async settingsGetUi() {
      return uiSettings();
    },

    /** @param {HandlerContext} _ctx @param {unknown} patch */
    async settingsSetUi(_ctx, patch) {
      const valid = validateUiPatch(patch, {
        minTreePaneWidth: deps.limits.minTreePaneWidth,
        maxTreePaneWidth: deps.getMaxTreePaneWidth(),
        minInspectorPaneWidth: deps.limits.minInspectorPaneWidth,
        maxInspectorPaneWidth: deps.getMaxInspectorPaneWidth?.() ?? deps.getMaxTreePaneWidth(),
        minInspectorSplitRatio: deps.limits.minInspectorSplitRatio,
        maxInspectorSplitRatio: deps.limits.maxInspectorSplitRatio
      });
      await deps.settings.update((draft) => {
        if (valid.treePaneWidth !== undefined) draft.ui.treePaneWidth = valid.treePaneWidth;
        if (valid.inspectorPaneWidth !== undefined) draft.ui.inspectorPaneWidth = valid.inspectorPaneWidth;
        if (valid.inspectorSplitRatio !== undefined) draft.ui.inspectorSplitRatio = valid.inspectorSplitRatio;
      });
      return uiSettings();
    }
  };
}
