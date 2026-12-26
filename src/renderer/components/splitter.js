import { events } from '../core/events.js';

/** @param {import('../core/event-bus.js').EventBus} bus
 * @param {typeof import('../../../config/app.json').ui} ui
 * @param {import('../../shared/contracts.js').ViewerApi} api @param {number} initial */
export function splitter(bus, ui, api, initial) {
  const layout = document.querySelector('main');
  const separator = document.getElementById('splitter');
  const sidebar = document.getElementById('sidebar');
  const toggle = document.getElementById('toggle');
  let preferred = initial ?? ui.defaultTreePaneWidth;
  let width, maximum, timer, offset;
  layout.style.setProperty('--split', ui.splitterWidth + 'px');

  function resize() {
    const available = layout.clientWidth;
    const rightWidth = layout.classList.contains('inspector-collapsed')
      ? 0
      : (parseFloat(getComputedStyle(layout).getPropertyValue('--inspector-pane')) || ui.defaultInspectorPaneWidth) + ui.splitterWidth;
    maximum = Math.max(ui.minTreePaneWidth, Math.floor(Math.min(
      available * ui.maxTreePaneFraction, available - ui.minViewportWidth - ui.splitterWidth - rightWidth)));
    width = Math.round(Math.max(ui.minTreePaneWidth, Math.min(maximum, preferred)));
    layout.style.setProperty('--pane', width + 'px');
    separator.setAttribute('aria-valuemin', String(ui.minTreePaneWidth));
    separator.setAttribute('aria-valuemax', String(maximum));
    separator.setAttribute('aria-valuenow', String(width));
    separator.setAttribute('aria-valuetext', width + ' pixels');
  }
  function change(value) {
    preferred = value;
    resize();
    preferred = width;
    clearTimeout(timer);
    timer = setTimeout(() => api.setUiSettings({ treePaneWidth: preferred }).catch(console.warn),
      ui.settingsPersistDebounceMs);
  }
  separator.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    offset = event.clientX - width;
    separator.setPointerCapture(event.pointerId);
  };
  separator.onpointermove = event => {
    if (separator.hasPointerCapture(event.pointerId)) change(event.clientX - offset);
  };
  separator.ondblclick = () => change(ui.defaultTreePaneWidth);
  separator.onkeydown = event => {
    const values = { ArrowLeft: width - ui.splitterKeyboardStep, ArrowRight: width + ui.splitterKeyboardStep,
      Home: ui.minTreePaneWidth, End: maximum };
    if (Object.hasOwn(values, event.key)) {
      event.preventDefault();
      change(values[event.key]);
    }
  };
  bus.on(events.toggleTree, () => {
    const collapsed = layout.classList.toggle('collapsed');
    sidebar.hidden = separator.hidden = collapsed;
    toggle.setAttribute('aria-expanded', String(!collapsed));
  });
  new ResizeObserver(resize).observe(layout);
  resize();
}
