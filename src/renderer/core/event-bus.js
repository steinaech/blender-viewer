export class EventBus {
  #listeners = new Map();

  /** @param {string} name @param {(payload:any)=>void} callback */
  on(name, callback) {
    if (!this.#listeners.has(name)) this.#listeners.set(name, new Set());
    const listeners = this.#listeners.get(name);
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  emit(name, payload = undefined) {
    for (const callback of [...(this.#listeners.get(name) ?? [])]) callback(payload);
  }
}
