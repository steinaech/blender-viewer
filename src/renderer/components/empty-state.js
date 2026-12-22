import { events } from '../core/events.js';
import { SUPPORTED_EXTENSIONS } from '../../shared/formats.js';

export function emptyState(bus) {
  const empty = document.getElementById('empty');
  const message = document.getElementById('tree-empty');
  const count = document.getElementById('count');
  const prompt = document.getElementById('prompt');
  const hint = document.getElementById('hint');
  const formats = 'Supported files: ' + SUPPORTED_EXTENSIONS.join(', ');
  hint.textContent = formats;
  bus.on(events.root, root => {
    message.hidden = false;
    message.textContent = root ? 'Scanning folder…' : 'Open a folder to browse models.';
    count.textContent = '';
    prompt.textContent = root ? 'Scanning folder…' : 'Open a folder to get started';
    hint.textContent = formats;
  });
  bus.on(events.scan, result => {
    count.textContent = result.modelCount.toLocaleString();
    message.hidden = result.modelCount > 0;
    message.textContent = result.failed ? 'Could not scan folder.' : 'No supported models in this folder.';
    prompt.textContent = message.hidden ? 'Select a model to view' : message.textContent;
    hint.textContent = message.hidden ? 'Drag to orbit · Right-drag to pan · Scroll to zoom' : formats;
  });
  bus.on(events.cleared, () => { empty.hidden = false; });
  bus.on(events.loading, () => { empty.hidden = true; });
}
