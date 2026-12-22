import crypto from 'node:crypto';

const TOKEN_BYTES = 32;
const ASSET_ID_BYTES = 16;
export const ASSET_ID_PATTERN = /^[0-9a-f]{32}$/;
export const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
export const ASSET_SCHEME = 'asset';
export const CONVERTED_GLB_NAME = 'scene.glb';

/**
 * @typedef {Object} CachedGlbSessionInput
 * @property {number} ownerId        webContents id that may use/release the session.
 * @property {string} filePath       Absolute path of the converted `.glb`.
 * @property {() => void | Promise<void>} [onRevoke]  Cleanup (unpin cache key, delete temp file).
 */

/**
 * @typedef {Object} NativeSessionInput
 * @property {number} ownerId
 * @property {string} rootReal       Canonical root directory.
 * @property {string[]} modelSegments  Root-relative segments of the model file.
 * @property {Map<string, string[]>} allowed  relKey → segments for the model and its referenced resources.
 * @property {() => void | Promise<void>} [onRevoke]
 */

/**
 * @typedef {Object} AssetSession
 * @property {string} assetId
 * @property {string} token
 * @property {number} ownerId
 * @property {'converted' | 'native'} kind
 * @property {string} [filePath]
 * @property {string} [rootReal]
 * @property {Map<string, string[]>} [allowed]
 * @property {() => void | Promise<void>} [onRevoke]
 */

/**
 * Issues and revokes per-model `asset://<token>/` sessions.
 * Tokens are cryptographically random, bound to the owning webContents and
 * revoked on release, root change or window close.
 */
export class AssetRegistry {
  /** @param {{ randomBytes?: (size: number) => Buffer }} [deps] */
  constructor(deps = {}) {
    this.randomBytes = deps.randomBytes ?? crypto.randomBytes;
    /** @type {Map<string, AssetSession>} */
    this.byToken = new Map();
    /** @type {Map<string, AssetSession>} */
    this.byAssetId = new Map();
  }

  /** @param {Omit<AssetSession, 'assetId' | 'token'>} fields */
  #register(fields) {
    let token;
    do token = this.randomBytes(TOKEN_BYTES).toString('hex');
    while (this.byToken.has(token));
    let assetId;
    do assetId = this.randomBytes(ASSET_ID_BYTES).toString('hex');
    while (this.byAssetId.has(assetId));
    /** @type {AssetSession} */
    const session = { ...fields, assetId, token };
    this.byToken.set(token, session);
    this.byAssetId.set(assetId, session);
    return session;
  }

  /**
   * @param {CachedGlbSessionInput} input
   * @returns {{ assetId: string, url: string }}
   */
  createConvertedSession(input) {
    const session = this.#register({ kind: 'converted', ownerId: input.ownerId, filePath: input.filePath, onRevoke: input.onRevoke });
    return { assetId: session.assetId, url: `${ASSET_SCHEME}://${session.token}/${CONVERTED_GLB_NAME}` };
  }

  /**
   * @param {NativeSessionInput} input
   * @param {(segments: string[]) => string} encodePath  Encodes segments for the URL path.
   * @returns {{ assetId: string, url: string }}
   */
  createNativeSession(input, encodePath) {
    const session = this.#register({
      kind: 'native',
      ownerId: input.ownerId,
      rootReal: input.rootReal,
      allowed: input.allowed,
      onRevoke: input.onRevoke
    });
    return { assetId: session.assetId, url: `${ASSET_SCHEME}://${session.token}/${encodePath(input.modelSegments)}` };
  }

  /** @param {string} token */
  getByToken(token) {
    return this.byToken.get(token) ?? null;
  }

  /** @param {AssetSession} session */
  async #revoke(session) {
    this.byToken.delete(session.token);
    this.byAssetId.delete(session.assetId);
    try {
      await session.onRevoke?.();
    } catch {
      // Cleanup failures must not break revocation.
    }
  }

  /**
   * Releases one session; only its owner may release it.
   * @param {number} ownerId
   * @param {string} assetId
   * @returns {Promise<boolean>}
   */
  async release(ownerId, assetId) {
    const session = this.byAssetId.get(assetId);
    if (!session || session.ownerId !== ownerId) return false;
    await this.#revoke(session);
    return true;
  }

  /** @param {number} ownerId */
  async revokeOwner(ownerId) {
    const sessions = [...this.byAssetId.values()].filter((session) => session.ownerId === ownerId);
    await Promise.all(sessions.map((session) => this.#revoke(session)));
  }

  async revokeAll() {
    await Promise.all([...this.byAssetId.values()].map((session) => this.#revoke(session)));
  }

  get size() {
    return this.byAssetId.size;
  }
}
