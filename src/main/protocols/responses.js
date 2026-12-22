import fs from 'node:fs';
import { Readable } from 'node:stream';
import { mimeTypeFor } from './mime.js';

export const HTTP_OK = 200;
export const HTTP_FORBIDDEN = 403;
export const HTTP_NOT_FOUND = 404;
export const HTTP_METHOD_NOT_ALLOWED = 405;

export const ALLOWED_METHODS = new Set(['GET', 'HEAD']);

/** Headers every protocol response carries. */
export const BASE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
});

/**
 * @param {number} status
 * @param {Record<string, string>} [extraHeaders]
 */
export function errorResponse(status, extraHeaders = {}) {
  return new Response(null, { status, headers: { ...BASE_HEADERS, ...extraHeaders } });
}

/**
 * Streams a file from disk without buffering it in memory.
 * @param {string} filePath
 * @param {{ method: string, size: number, contentType?: string, headers?: Record<string, string> }} options
 */
export function fileResponse(filePath, options) {
  const headers = {
    ...BASE_HEADERS,
    ...(options.headers ?? {}),
    'Content-Type': options.contentType ?? mimeTypeFor(filePath),
    'Content-Length': String(options.size)
  };
  if (options.method === 'HEAD') return new Response(null, { status: HTTP_OK, headers });
  const body = /** @type {ReadableStream} */ (Readable.toWeb(fs.createReadStream(filePath)));
  return new Response(body, { status: HTTP_OK, headers });
}
