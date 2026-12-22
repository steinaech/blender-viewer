import fs from 'node:fs/promises';
import { CONVERTED_GLB_NAME, TOKEN_PATTERN } from '../services/asset-registry.js';
import { SafePathError, decodeUrlPath, relKey, resolveInside } from '../security/safe-path.js';
import { ALLOWED_METHODS, HTTP_FORBIDDEN, HTTP_METHOD_NOT_ALLOWED, HTTP_NOT_FOUND, errorResponse, fileResponse } from './responses.js';

const GLB_CONTENT_TYPE = 'model/gltf-binary';

/**
 * Creates the `asset://<token>/...` request handler.
 *
 * - Unknown/revoked token → 404.
 * - Converted session: only `/scene.glb` → cached GLB; anything else → 403.
 * - Native session: only allowlisted root-relative paths (model + referenced
 *   resources) re-resolved through `safe-path`; others → 403, missing → 404.
 *
 * @param {{ assetRegistry: import('../services/asset-registry.js').AssetRegistry, allowedOrigin: string }} deps
 * @returns {(request: Request) => Promise<Response>}
 */
export function createAssetProtocolHandler({ assetRegistry, allowedOrigin }) {
  const corsHeaders = { 'Access-Control-Allow-Origin': allowedOrigin, Vary: 'Origin' };
  const deny = (/** @type {number} */ status) => errorResponse(status, corsHeaders);

  return async function handleAssetRequest(request) {
    if (!ALLOWED_METHODS.has(request.method)) return deny(HTTP_METHOD_NOT_ALLOWED);
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return deny(HTTP_NOT_FOUND);
    }
    const token = url.hostname.toLowerCase();
    if (!TOKEN_PATTERN.test(token)) return deny(HTTP_NOT_FOUND);
    const session = assetRegistry.getByToken(token);
    if (!session) return deny(HTTP_NOT_FOUND);

    let segments;
    try {
      segments = decodeUrlPath(url.pathname);
    } catch {
      return deny(HTTP_FORBIDDEN);
    }

    if (session.kind === 'converted') {
      if (segments.length !== 1 || segments[0] !== CONVERTED_GLB_NAME) return deny(HTTP_FORBIDDEN);
      try {
        const stat = await fs.stat(session.filePath);
        if (!stat.isFile()) return deny(HTTP_NOT_FOUND);
        return fileResponse(session.filePath, { method: request.method, size: stat.size, contentType: GLB_CONTENT_TYPE, headers: corsHeaders });
      } catch {
        return deny(HTTP_NOT_FOUND);
      }
    }

    const allowedSegments = session.allowed.get(relKey(segments));
    if (!allowedSegments) return deny(HTTP_FORBIDDEN);
    try {
      const { realPath, stat } = await resolveInside(session.rootReal, allowedSegments);
      return fileResponse(realPath, { method: request.method, size: stat.size, headers: corsHeaders });
    } catch (error) {
      if (error instanceof SafePathError && error.code === 'NOT_FOUND') return deny(HTTP_NOT_FOUND);
      return deny(HTTP_FORBIDDEN);
    }
  };
}
