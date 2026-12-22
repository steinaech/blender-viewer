import { createIssue, sortIssues } from '../../shared/issue-factory.js';
import { encodeRelPathForUrl, getModelFormat } from '../../shared/formats.js';
import { SafePathError, resolveInside, splitRelPath } from '../security/safe-path.js';
import { inspectGltfReferences } from './gltf-reference-inspector.js';

/** @typedef {import('../../shared/contracts.js').Issue} Issue */
/** @typedef {import('../../shared/contracts.js').LoadStage} LoadStage */
/** @typedef {import('../../shared/contracts.js').ModelLoadResult} ModelLoadResult */

/**
 * @typedef {Object} ActiveLoad
 * @property {string} requestId
 * @property {number} ownerId
 * @property {AbortController} controller
 */

/**
 * Resolves `relPath` load requests into `asset://` URLs.
 * - `.blend` → conversion service → single cached GLB session
 * - `.glb`/`.gltf` → reference inspection → allowlisted native session
 * Only one load is active per webContents; a new load cancels the previous one.
 */
export class ModelResolver {
  /**
   * @param {{
   *   rootRegistry: import('./root-registry.js').RootRegistry,
   *   assetRegistry: import('./asset-registry.js').AssetRegistry,
   *   conversionService: { convert: (req: { sourcePath: string, signal?: AbortSignal, onProgress?: (stage: LoadStage) => void }) => Promise<import('./conversion-service.js').ConversionResult> },
   *   catalog: import('../config/load-config.js').IssueCatalog,
   *   maxIssues: number
   * }} deps
   */
  constructor(deps) {
    this.deps = deps;
    /** @type {Map<string, ActiveLoad>} */
    this.byRequestId = new Map();
    /** @type {Map<number, ActiveLoad>} */
    this.byOwner = new Map();
  }

  /** @param {string} code @param {string} message @param {object} [opts] */
  #issue(code, message, opts) {
    return createIssue(this.deps.catalog, code, message, opts);
  }

  /**
   * @param {string} requestId
   * @param {Issue[]} issues
   * @returns {ModelLoadResult}
   */
  #failed(requestId, issues) {
    return { requestId, status: 'failed', issues: sortIssues(issues).slice(0, this.deps.maxIssues) };
  }

  /**
   * @param {{ ownerId: number, relPath: string, requestId: string, onProgress?: (stage: LoadStage) => void }} request
   * @returns {Promise<ModelLoadResult>}
   */
  async load({ ownerId, relPath, requestId, onProgress }) {
    this.byOwner.get(ownerId)?.controller.abort();
    /** @type {ActiveLoad} */
    const active = { requestId, ownerId, controller: new AbortController() };
    this.byOwner.set(ownerId, active);
    this.byRequestId.set(requestId, active);
    try {
      return await this.#resolve(active, relPath, onProgress);
    } finally {
      if (this.byRequestId.get(requestId) === active) this.byRequestId.delete(requestId);
      if (this.byOwner.get(ownerId) === active) this.byOwner.delete(ownerId);
    }
  }

  /**
   * @param {ActiveLoad} active
   * @param {string} relPath
   * @param {((stage: LoadStage) => void) | undefined} onProgress
   * @returns {Promise<ModelLoadResult>}
   */
  async #resolve(active, relPath, onProgress) {
    const { requestId, ownerId, controller } = active;
    const signal = controller.signal;
    const cancelled = /** @type {ModelLoadResult} */ ({ requestId, status: 'cancelled' });
    const root = this.deps.rootRegistry.current;
    if (!root) return this.#failed(requestId, [this.#issue('ROOT_MISSING', 'No folder is open')]);
    const format = getModelFormat(relPath);
    if (!format) return this.#failed(requestId, [this.#issue('GLTF_PARSE_FAILED', 'Unsupported file type', { resource: relPath })]);

    let segments;
    let realPath;
    try {
      segments = splitRelPath(relPath);
      ({ realPath } = await resolveInside(root.realPath, segments));
    } catch (error) {
      const code = error instanceof SafePathError && error.code === 'NOT_FOUND' ? 'RESOURCE_LOAD_FAILED' : 'RESOURCE_OUTSIDE_ROOT';
      const message = code === 'RESOURCE_LOAD_FAILED' ? 'Model file not found' : 'Model path is outside the open folder';
      return this.#failed(requestId, [this.#issue(code, message, { resource: relPath, severity: 'error' })]);
    }
    if (signal.aborted) return cancelled;

    if (format === 'blend') {
      const result = await this.deps.conversionService.convert({ sourcePath: realPath, signal, onProgress });
      if (result.status === 'cancelled') return cancelled;
      if (result.status === 'failed') return this.#failed(requestId, result.issues);
      if (signal.aborted || this.deps.rootRegistry.current !== root) {
        await result.release();
        return cancelled;
      }
      const session = this.deps.assetRegistry.createConvertedSession({ ownerId, filePath: result.glbPath, onRevoke: result.release });
      return {
        requestId,
        status: 'ready',
        assetId: session.assetId,
        url: session.url,
        format,
        fromCache: result.fromCache,
        issues: sortIssues(result.issues).slice(0, this.deps.maxIssues)
      };
    }

    let inspection;
    try {
      inspection = await inspectGltfReferences({ rootReal: root.realPath, modelSegments: segments, format });
    } catch (error) {
      return this.#failed(requestId, [
        this.#issue('GLTF_PARSE_FAILED', 'Model file could not be parsed', { resource: relPath, detail: /** @type {Error} */ (error).message })
      ]);
    }
    if (signal.aborted || this.deps.rootRegistry.current !== root) return cancelled;
    /** @type {Issue[]} */
    const issues = [];
    for (const reference of inspection.references) {
      if (reference.status === 'blocked') {
        issues.push(this.#issue('RESOURCE_OUTSIDE_ROOT', `Blocked ${reference.type}: ${reference.reason}`, { resource: reference.uri }));
      } else if (reference.status === 'missing') {
        issues.push(this.#issue('RESOURCE_LOAD_FAILED', `Referenced ${reference.type} not found`, { resource: reference.uri }));
      }
    }
    const session = this.deps.assetRegistry.createNativeSession(
      { ownerId, rootReal: root.realPath, modelSegments: segments, allowed: inspection.allowed },
      (parts) => encodeRelPathForUrl(parts.join('/'))
    );
    return {
      requestId,
      status: 'ready',
      assetId: session.assetId,
      url: session.url,
      format,
      fromCache: false,
      issues: sortIssues(issues).slice(0, this.deps.maxIssues)
    };
  }

  /**
   * Cancels a request; only the owner may cancel it.
   * @param {number} ownerId
   * @param {string} requestId
   */
  cancel(ownerId, requestId) {
    const active = this.byRequestId.get(requestId);
    if (active && active.ownerId === ownerId) active.controller.abort();
  }

  /** @param {number} ownerId */
  cancelOwner(ownerId) {
    this.byOwner.get(ownerId)?.controller.abort();
  }

  cancelAll() {
    for (const active of this.byOwner.values()) active.controller.abort();
  }
}
