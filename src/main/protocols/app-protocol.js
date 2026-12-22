import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeUrlPath, isInside } from '../security/safe-path.js';
import { mimeTypeFor } from './mime.js';
import { ALLOWED_METHODS, BASE_HEADERS, HTTP_FORBIDDEN, HTTP_METHOD_NOT_ALLOWED, HTTP_NOT_FOUND, HTTP_OK, errorResponse } from './responses.js';

export const APP_SCHEME = 'app';
export const APP_HOST = 'bundle';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_INDEX_URL = `${APP_ORIGIN}/index.html`;
const INDEX_FILE = 'index.html';

/**
 * @typedef {Object} MountEntry
 * @property {string} prefix  URL path prefix (leading and trailing '/').
 * @property {string} dir     Absolute directory served under the prefix.
 */

/**
 * Builds the `app://bundle/` mount table (longest prefix wins).
 * @param {import('../app-paths.js').AppPaths} paths
 * @returns {MountEntry[]}
 */
export function createMountTable(paths) {
  /** @type {MountEntry[]} */
  const mounts = [
    { prefix: '/', dir: paths.rendererDir },
    { prefix: '/shared/', dir: paths.sharedDir },
    { prefix: '/config/', dir: paths.configDir },
    { prefix: '/vendor/three/build/', dir: paths.threeBuildDir },
    { prefix: '/vendor/three/addons/', dir: paths.threeAddonsDir }
  ];
  return mounts.sort((a, b) => b.prefix.length - a.prefix.length);
}

/**
 * Maps an `app://bundle/...` URL to a file path, or returns an HTTP status on failure.
 * @param {string} requestUrl
 * @param {MountEntry[]} mounts
 * @returns {{ filePath: string } | { status: number }}
 */
export function resolveAppUrl(requestUrl, mounts) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return { status: HTTP_NOT_FOUND };
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST) return { status: HTTP_NOT_FOUND };
  const pathname = url.pathname === '/' ? `/${INDEX_FILE}` : url.pathname;
  const mount = mounts.find((entry) => pathname.startsWith(entry.prefix));
  if (!mount) return { status: HTTP_NOT_FOUND };
  let segments;
  try {
    segments = decodeUrlPath(pathname.slice(mount.prefix.length));
  } catch {
    return { status: HTTP_FORBIDDEN };
  }
  const filePath = path.resolve(mount.dir, ...segments);
  if (!isInside(mount.dir, filePath)) return { status: HTTP_FORBIDDEN };
  return { filePath };
}

/**
 * Creates the `app://bundle/` handler. `fetchFile` is `net.fetch(pathToFileURL(...))`
 * in Electron (works inside ASAR); tests inject a stub.
 * @param {{ mounts: MountEntry[], fetchFile: (fileUrl: string) => Promise<Response> }} deps
 * @returns {(request: Request) => Promise<Response>}
 */
export function createAppProtocolHandler({ mounts, fetchFile }) {
  return async function handleAppRequest(request) {
    if (!ALLOWED_METHODS.has(request.method)) return errorResponse(HTTP_METHOD_NOT_ALLOWED);
    const resolved = resolveAppUrl(request.url, mounts);
    if ('status' in resolved) return errorResponse(resolved.status);
    let upstream;
    try {
      upstream = await fetchFile(pathToFileURL(resolved.filePath).toString());
    } catch {
      return errorResponse(HTTP_NOT_FOUND);
    }
    if (!upstream.ok) return errorResponse(HTTP_NOT_FOUND);
    const headers = { ...BASE_HEADERS, 'Content-Type': mimeTypeFor(resolved.filePath) };
    const length = upstream.headers.get('content-length');
    if (length) headers['Content-Length'] = length;
    if (request.method === 'HEAD') {
      await upstream.body?.cancel();
      return new Response(null, { status: HTTP_OK, headers });
    }
    return new Response(upstream.body, { status: HTTP_OK, headers });
  };
}
