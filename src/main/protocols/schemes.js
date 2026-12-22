import { protocol } from 'electron';
import { APP_SCHEME } from './app-protocol.js';
import { ASSET_SCHEME } from '../services/asset-registry.js';

const PRIVILEGES = Object.freeze({ standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true });

/** Must run before `app.whenReady()`. */
export function registerPrivilegedSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { ...PRIVILEGES } },
    { scheme: ASSET_SCHEME, privileges: { ...PRIVILEGES } }
  ]);
}
