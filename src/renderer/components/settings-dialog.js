import { events } from '../core/events.js';

/** @param {import('../core/event-bus.js').EventBus} bus @param {import('../../shared/contracts.js').ViewerApi} api */
export function settingsDialog(bus, api) {
  const dialog = document.querySelector('dialog');
  const browse = /** @type {HTMLButtonElement} */ (document.getElementById('browse'));
  const auto = /** @type {HTMLButtonElement} */ (document.getElementById('auto'));
  const status = document.getElementById('status');
  let generation = 0;
  async function update(read) {
    const current = ++generation;
    browse.disabled = auto.disabled = true;
    status.textContent = 'Checking Blender…';
    for (const id of ['executable', 'version', 'source']) document.getElementById(id).textContent = '—';
    try {
      const result = await read();
      if (current !== generation) return;
      status.textContent = result.error || (result.found ? 'Blender detected' : 'Blender not found');
      document.getElementById('executable').textContent = result.path || '—';
      document.getElementById('version').textContent = result.version || '—';
      document.getElementById('source').textContent = result.source;
    } catch (error) {
      if (current === generation) status.textContent = String(error);
    } finally {
      if (current === generation) browse.disabled = auto.disabled = false;
    }
  }
  browse.onclick = () => update(() => api.pickBlenderExecutable());
  auto.onclick = () => update(() => api.clearBlenderOverride());
  document.getElementById('close').onclick = () => dialog.close();
  bus.on(events.settings, () => {
    dialog.showModal();
    update(() => api.getBlenderStatus());
  });
}
