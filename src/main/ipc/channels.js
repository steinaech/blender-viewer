import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHANNELS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'shared', 'ipc-channels.json');

/**
 * IPC channel names (single source of truth: src/shared/ipc-channels.json).
 * @type {Readonly<{
 *   rootPick: string, rootRestore: string, rootOpened: string, treeScan: string, modelLoad: string, modelCancel: string,
 *   modelRelease: string, modelProgress: string, blenderStatus: string, blenderPick: string,
 *   blenderClearOverride: string, settingsGetUi: string, settingsSetUi: string
 * }>}
 */
export const IPC_CHANNELS = Object.freeze(JSON.parse(fs.readFileSync(CHANNELS_PATH, 'utf8')));
