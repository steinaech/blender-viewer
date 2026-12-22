import { events } from './events.js';

export function bindActions(bus, actions) {
  document.addEventListener('keydown', event => {
    const target = /** @type {HTMLElement | null} */ (event.target);
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
        document.querySelector('dialog[open]') || event.isComposing ||
        target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return;
    for (const [action, keys] of Object.entries(actions)) {
      if (keys.includes(event.key) && events[action]) {
        event.preventDefault();
        if (!event.repeat) bus.emit(events[action]);
        return;
      }
    }
  });
}
