import { EventBus } from './core/event-bus.js';
import { events } from './core/events.js';
import { loadConfig } from './core/config.js';
import { bindActions } from './core/input-actions.js';
import { IssueStore } from './state/issue-store.js';
import { LoadController } from './state/load-controller.js';
import { createIssue } from '../shared/issue-factory.js';
import { toolbar } from './components/toolbar.js';
import { treeView } from './components/tree-view.js';
import { splitter } from './components/splitter.js';
import { inspector } from './components/inspector.js';
import { issueAccordion } from './components/issue-accordion.js';
import { loadingOverlay } from './components/loading-overlay.js';
import { emptyState } from './components/empty-state.js';
import { settingsDialog } from './components/settings-dialog.js';
import { createViewport } from './viewport/viewport.js';
import { loadModel } from './viewport/model-loader.js';
import { disposeModel } from './viewport/dispose.js';

/** @param {import('../shared/contracts.js').ViewerApi} api */
async function start(api) {
  const { app, viewport: config, catalog, actions } = await loadConfig();
  const settings = await api.getUiSettings().catch(() => ({
    treePaneWidth: app.ui.defaultTreePaneWidth,
    inspectorPaneWidth: app.ui.defaultInspectorPaneWidth,
    inspectorSplitRatio: app.ui.defaultInspectorSplitRatio
  }));
  const bus = new EventBus();
  const store = new IssueStore(bus, app.diagnostics.maxIssues);
  document.documentElement.style.setProperty('--background', config.background);
  const viewport = createViewport(document.querySelector('canvas'), config, bus);
  toolbar(bus, actions);
  emptyState(bus);
  treeView(bus);
  splitter(bus, app.ui, api, settings.treePaneWidth);
  inspector(bus, app.ui, api, settings);
  issueAccordion(bus, actions.toggleIssues[0]);
  loadingOverlay(bus, app.ui.loadingOverlayDelayMs);
  settingsDialog(bus, api);
  bindActions(bus, actions);
  const controller = new LoadController({
    api, bus, store, catalog, viewport, dispose: disposeModel,
    parse: (asset, signal, report) => loadModel(asset, signal, report, catalog)
  });

  let root, busy = false, pendingRoot = null;
  async function scan(pick = null) {
    if (busy || (!pick && !root)) return;
    busy = true;
    bus.emit(events.busy, true);
    let changed = false;
    try {
      if (pick) {
        const next = await pick();
        if (!next) return;
        root = next;
        changed = true;
        controller.clear();
        bus.emit(events.root, root);
      }
      const result = await api.scanTree();
      if (controller.path && !contains(result.root, controller.path)) controller.clear();
      bus.emit(events.scan, result);
      const warnings = [...(result.warnings ?? [])];
      if (!warnings.length && (result.skipped.length || result.truncated)) {
        warnings.push(createIssue(catalog, 'SCAN_WARNING', 'Some files were skipped.', { detail: result.skipped.join('\n') }));
      }
      store.replaceScanIssues(warnings);
    } catch (error) {
      if (changed) bus.emit(events.scan, { root: null, modelCount: 0, failed: true });
      store.replaceScanIssues([createIssue(catalog, 'SCAN_WARNING', 'Could not open folder.',
        { detail: String(error), action: root ? 'rescan' : null })], true);
    } finally {
      busy = false;
      bus.emit(events.busy, false);
      if (pendingRoot) {
        const next = pendingRoot;
        pendingRoot = null;
        void scan(async () => next);
      }
    }
  }
  const unsubscribeRootOpened = api.onRootOpened((next) => {
    if (busy) {
      pendingRoot = next;
      return;
    }
    void scan(async () => next);
  });
  bus.on(events.open, () => scan(() => api.pickRootFolder()));
  bus.on(events.refreshTree, () => scan());
  window.addEventListener('pagehide', () => {
    unsubscribeRootOpened();
    controller.unsubscribe();
    controller.clear();
    viewport.dispose();
  }, { once: true });
  await scan(() => api.restoreLastRoot());
}

function contains(directory, path) {
  return directory?.children.some(node => node.kind === 'dir' ? contains(node, path) : node.relPath === path);
}

start(window['viewerApi']).catch(error => {
  document.getElementById('prompt').textContent = 'Viewer could not start';
  document.getElementById('hint').textContent = String(error);
});
