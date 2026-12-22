import { BrowserWindow, ipcMain } from 'electron';
import { IPC_CHANNELS } from './channels.js';
import { isTrustedSender } from './validators.js';

/**
 * Wires validated handlers to `ipcMain.handle`. No business logic lives here.
 * @param {ReturnType<typeof import('./ipc-handlers.js').createIpcHandlers>} handlers
 * @param {{ allowedOriginPrefix: string }} options
 * @returns {() => void} Unregister function.
 */
export function registerIpcRoutes(handlers, options) {
  /** @type {Array<[string, keyof typeof handlers]>} */
  const routes = [
    [IPC_CHANNELS.rootPick, 'rootPick'],
    [IPC_CHANNELS.rootRestore, 'rootRestore'],
    [IPC_CHANNELS.treeScan, 'treeScan'],
    [IPC_CHANNELS.modelLoad, 'modelLoad'],
    [IPC_CHANNELS.modelCancel, 'modelCancel'],
    [IPC_CHANNELS.modelRelease, 'modelRelease'],
    [IPC_CHANNELS.blenderStatus, 'blenderStatus'],
    [IPC_CHANNELS.blenderPick, 'blenderPick'],
    [IPC_CHANNELS.blenderClearOverride, 'blenderClearOverride'],
    [IPC_CHANNELS.settingsGetUi, 'settingsGetUi'],
    [IPC_CHANNELS.settingsSetUi, 'settingsSetUi']
  ];
  for (const [channel, name] of routes) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event, options.allowedOriginPrefix)) throw new Error('Untrusted IPC sender');
      const sender = event.sender;
      /** @type {import('./ipc-handlers.js').HandlerContext} */
      const ctx = {
        ownerId: sender.id,
        window: BrowserWindow.fromWebContents(sender),
        sendProgress: (payload) => {
          if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.modelProgress, payload);
        }
      };
      const handler = /** @type {(ctx: import('./ipc-handlers.js').HandlerContext, ...rest: unknown[]) => Promise<unknown>} */ (handlers[name]);
      return handler(ctx, ...args);
    });
  }
  return () => {
    for (const [channel] of routes) ipcMain.removeHandler(channel);
  };
}
