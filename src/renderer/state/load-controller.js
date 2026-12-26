import { events } from '../core/events.js';
import { createIssue } from '../../shared/issue-factory.js';

/** @typedef {import('../../shared/contracts.js').ViewerApi} ViewerApi */
export class LoadController {
  #generation = 0;
  #current = null;
  #lost = false;

  /** @param {{api:ViewerApi, bus:import('../core/event-bus.js').EventBus,
   * store:import('./issue-store.js').IssueStore, catalog:object,
   * viewport:{clear:Function,attach:Function}, parse:Function, dispose:Function}} options */
  constructor({ api, bus, store, catalog, viewport, parse, dispose }) {
    this.api = api;
    this.bus = bus;
    this.store = store;
    this.catalog = catalog;
    this.viewport = viewport;
    this.parse = parse;
    this.dispose = dispose;
    this.unsubscribe = api.onLoadProgress(({ requestId, stage }) => {
      if (this.#current?.requestId === requestId && this.#current.pending) bus.emit(events.progress, stage);
    });
    bus.on(events.selected, path => this.load(path));
    bus.on(events.lost, () => {
      this.#lost = true;
      this.clear(true);
    });
    bus.on(events.restored, () => {
      this.#lost = false;
      if (this.path) this.load(this.path);
      else this.clear();
    });
  }

  #release(job) {
    if (!job.assetId) return;
    void this.api.releaseAsset(job.assetId).catch(console.warn);
    job.assetId = null;
  }

  #replace(next) {
    const previous = this.#current;
    this.#current = next;
    this.#generation++;
    if (previous) {
      previous.abort.abort();
      if (previous.pending) void this.api.cancelLoad(previous.requestId).catch(console.warn);
      this.viewport.clear();
      this.#release(previous);
    }
    this.store.reset(next?.requestId ?? null);
  }

  clear(keepPath = false) {
    this.#replace(null);
    if (!keepPath) this.path = null;
    this.bus.emit(events.cleared);
    this.bus.emit(events.scene, null);
    if (this.#lost) {
      this.report([createIssue(this.catalog, 'WEBGL_CONTEXT_LOST', 'Graphics context lost. Waiting for recovery…')], true);
    }
  }

  report(issues, expanded = undefined) {
    this.store.add(this.#current?.requestId ?? null, issues, expanded);
  }

  async load(relPath) {
    this.path = relPath;
    if (this.#lost) return;
    const requestId = crypto.randomUUID();
    const job = { requestId, abort: new AbortController(), pending: true, assetId: null };
    this.#replace(job);
    const generation = this.#generation;
    const active = () => generation === this.#generation && this.#current?.requestId === requestId;
    this.bus.emit(events.loading, relPath);
    const fail = (issues) => {
      job.pending = false;
      this.#release(job);
      this.store.add(requestId, issues, true);
      this.bus.emit(events.scene, null);
      this.bus.emit(events.failed, relPath);
    };
    try {
      const result = await this.api.loadModel({ relPath, requestId });
      if (result.status === 'ready') job.assetId = result.assetId;
      if (!active()) {
        this.#release(job);
        return;
      }
      if (result.requestId !== requestId || result.status === 'cancelled') {
        job.pending = false;
        this.clear();
        return;
      }
      if (result.status === 'failed') {
        fail(result.issues.length ? result.issues : [createIssue(this.catalog, 'GLTF_PARSE_FAILED', '')]);
        return;
      }
      this.store.add(requestId, result.issues);
      this.bus.emit(events.progress, 'loading');
      const model = await this.parse(result, job.abort.signal, issues => this.store.add(requestId, issues));
      if (!active()) {
        this.dispose(model);
        return;
      }
      let hasGeometry;
      try {
        hasGeometry = this.viewport.attach(model, relPath);
      } catch (error) {
        this.dispose(model);
        throw error;
      }
      job.pending = false;
      this.store.add(requestId, hasGeometry === false ? [createIssue(this.catalog, 'NO_GEOMETRY', '')] : [], false);
      this.bus.emit(events.scene, model);
      this.bus.emit(events.ready, relPath);
    } catch (error) {
      if (active()) fail([createIssue(this.catalog, error.code === 'UNSUPPORTED_EXTENSION'
        ? error.code : 'GLTF_PARSE_FAILED', '', { detail: String(error.message ?? error) })]);
    }
  }
}
