import { events } from '../core/events.js';

export function toolbar(bus, actions) {
  const button = id => /** @type {HTMLButtonElement} */ (document.getElementById(id));
  const path = document.getElementById('path');
  let hasRoot = false;
  let scanning = false;
  for (const [id, action] of Object.entries({
    open: 'open', refresh: 'refreshTree', toggle: 'toggleTree',
    'toggle-inspector': 'toggleInspector',
    settings: 'settings', frame: 'frameModel', reset: 'resetView',
    wireframe: 'toggleWireframe'
  })) {
    const control = button(id);
    control.onclick = () => bus.emit(events[action]);
    if (actions[action]) control.title = control.textContent + ' (' + actions[action][0] + ')';
  }
  bus.on(events.wireframeChanged, enabled => {
    button('wireframe').setAttribute('aria-pressed', String(Boolean(enabled)));
  });
  bus.on(events.root, root => {
    hasRoot = !!root;
    path.textContent = path.title = root?.displayPath ?? 'No folder open';
    button('refresh').disabled = scanning || !root;
  });
  bus.on(events.busy, busy => {
    scanning = busy;
    button('refresh').disabled = busy || !hasRoot;
    button('open').disabled = busy;
  });
  for (const event of [events.loading, events.cleared, events.ready]) {
    bus.on(event, () => {
      const disabled = event !== events.ready;
      button('frame').disabled = button('reset').disabled = button('wireframe').disabled = disabled;
    });
  }
}
