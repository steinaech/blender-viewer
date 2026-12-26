'use strict';

/**
 * Sandboxed preload bridge. `sandbox: true` forbids requiring local files, so the
 * channel names below are inlined from src/shared/ipc-channels.json; the unit test
 * tests/unit/shared/ipc-contract.test.js asserts they stay identical.
 */
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = Object.freeze({
  rootPick: 'root:pick',
  rootRestore: 'root:restore',
  rootOpened: 'root:opened',
  treeScan: 'tree:scan',
  modelLoad: 'model:load',
  modelCancel: 'model:cancel',
  modelRelease: 'model:release',
  modelProgress: 'model:progress',
  blenderStatus: 'blender:status',
  blenderPick: 'blender:pick',
  blenderClearOverride: 'blender:clear-override',
  settingsGetUi: 'settings:get-ui',
  settingsSetUi: 'settings:set-ui'
});

/** @type {import('../shared/contracts.js').ViewerApi} */
const viewerApi = {
  pickRootFolder: () => ipcRenderer.invoke(CHANNELS.rootPick),
  restoreLastRoot: () => ipcRenderer.invoke(CHANNELS.rootRestore),
  onRootOpened: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('onRootOpened expects a function');
    /** @param {unknown} _event @param {import('../shared/contracts.js').RootInfo} payload */
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(CHANNELS.rootOpened, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.rootOpened, listener);
    };
  },
  scanTree: () => ipcRenderer.invoke(CHANNELS.treeScan),
  loadModel: (request) =>
    ipcRenderer.invoke(CHANNELS.modelLoad, {
      relPath: request && request.relPath,
      requestId: request && request.requestId
    }),
  cancelLoad: (requestId) => ipcRenderer.invoke(CHANNELS.modelCancel, requestId),
  releaseAsset: (assetId) => ipcRenderer.invoke(CHANNELS.modelRelease, assetId),
  onLoadProgress: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('onLoadProgress expects a function');
    /** @param {unknown} _event @param {import('../shared/contracts.js').LoadProgress} payload */
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(CHANNELS.modelProgress, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.modelProgress, listener);
    };
  },
  getBlenderStatus: () => ipcRenderer.invoke(CHANNELS.blenderStatus),
  pickBlenderExecutable: () => ipcRenderer.invoke(CHANNELS.blenderPick),
  clearBlenderOverride: () => ipcRenderer.invoke(CHANNELS.blenderClearOverride),
  getUiSettings: () => ipcRenderer.invoke(CHANNELS.settingsGetUi),
  setUiSettings: (patch) => ipcRenderer.invoke(CHANNELS.settingsSetUi, patch)
};

contextBridge.exposeInMainWorld('viewerApi', Object.freeze(viewerApi));
