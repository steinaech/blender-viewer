import { events } from '../core/events.js';

const stages = {
  'cache-check': 'Checking cache…', 'starting-blender': 'Starting Blender…',
  opening: 'Opening file…', auditing: 'Auditing scene…', exporting: 'Exporting GLB…',
  finalizing: 'Finalizing…', loading: 'Loading model…'
};

export function loadingOverlay(bus, delay) {
  const overlay = document.getElementById('overlay');
  const stage = document.getElementById('stage');
  const filename = document.getElementById('filename');
  let timer;
  function hide() {
    clearTimeout(timer);
    overlay.hidden = true;
    overlay.classList.remove('failed');
  }
  bus.on(events.loading, path => {
    hide();
    stage.textContent = stages.loading;
    filename.textContent = filename.title = path.split('/').at(-1);
    timer = setTimeout(() => { overlay.hidden = false; }, delay);
  });
  bus.on(events.progress, key => { stage.textContent = stages[key] ?? stages.loading; });
  bus.on(events.failed, path => {
    hide();
    overlay.classList.add('failed');
    stage.textContent = 'Could not load model';
    filename.textContent = 'See issues in the top right for details.';
    filename.title = path;
    overlay.hidden = false;
  });
  bus.on(events.ready, hide);
  bus.on(events.cleared, hide);
}
