import { events } from '../core/events.js';
import { buildSceneTree, collectMaterials, visibleSceneRows } from '../state/scene-tree.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const MIN_SECTION_PX = 64;

function iconHref(kind) {
  if (kind === 'scene' || kind === 'group') return '#folder';
  if (kind === 'light') return '#sun';
  if (kind === 'camera') return '#camera';
  return '#cube';
}

function makeDetail(label, value) {
  const row = document.createElement('div');
  row.className = 'mat-prop';
  const k = document.createElement('dt');
  k.textContent = label;
  const v = document.createElement('dd');
  v.textContent = value;
  row.append(k, v);
  return row;
}

/**
 * Right-side model inspector sidebar containing:
 * - Issues accordion docked at the top
 * - Sub-object hierarchy tree (top half)
 * - Assigned materials list for the selected object/subtree (bottom half)
 * Both the sidebar width and the vertical split are resizable and persisted.
 *
 * @param {import('../core/event-bus.js').EventBus} bus
 * @param {typeof import('../../../config/app.json').ui} ui
 * @param {import('../../shared/contracts.js').ViewerApi} api
 * @param {{ inspectorPaneWidth?: number, inspectorSplitRatio?: number }} initial
 */
export function inspector(bus, ui, api, initial = {}) {
  const layout = /** @type {HTMLElement} */ (document.querySelector('main'));
  const sidebar = document.getElementById('inspector');
  const hSplitter = document.getElementById('inspector-splitter');
  const vSplitter = document.getElementById('inspector-split-y');
  const body = document.getElementById('inspector-body');
  const topPane = document.getElementById('inspector-top');
  const toggleBtn = document.getElementById('toggle-inspector');

  const objectTree = document.getElementById('object-tree');
  const objectEmpty = document.getElementById('object-tree-empty');
  const objectCount = document.getElementById('object-count');
  const materialList = document.getElementById('material-list');
  const materialEmpty = document.getElementById('material-empty');
  const materialCount = document.getElementById('material-count');

  // --- Horizontal width resize (right sidebar) ---
  let preferredWidth = initial.inspectorPaneWidth ?? ui.defaultInspectorPaneWidth;
  let width = preferredWidth;
  let maxWidth = ui.maxInspectorPaneFraction * 1440;
  let widthTimer, hOffset;

  function resizeHorizontal() {
    const available = layout.clientWidth;
    const leftWidth = layout.classList.contains('collapsed')
      ? 0
      : (parseFloat(getComputedStyle(layout).getPropertyValue('--pane')) || ui.defaultTreePaneWidth) + ui.splitterWidth;
    maxWidth = Math.max(ui.minInspectorPaneWidth, Math.floor(Math.min(
      available * ui.maxInspectorPaneFraction,
      available - ui.minViewportWidth - ui.splitterWidth - leftWidth
    )));
    width = Math.round(Math.max(ui.minInspectorPaneWidth, Math.min(maxWidth, preferredWidth)));
    layout.style.setProperty('--inspector-pane', width + 'px');
    hSplitter.setAttribute('aria-valuemin', String(ui.minInspectorPaneWidth));
    hSplitter.setAttribute('aria-valuemax', String(maxWidth));
    hSplitter.setAttribute('aria-valuenow', String(width));
    hSplitter.setAttribute('aria-valuetext', width + ' pixels');
  }

  function changeWidth(value) {
    preferredWidth = value;
    resizeHorizontal();
    preferredWidth = width;
    clearTimeout(widthTimer);
    widthTimer = setTimeout(
      () => api.setUiSettings({ inspectorPaneWidth: preferredWidth }).catch(console.warn),
      ui.settingsPersistDebounceMs
    );
  }

  hSplitter.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    hOffset = event.clientX + width;
    hSplitter.setPointerCapture(event.pointerId);
  };
  hSplitter.onpointermove = (event) => {
    if (hSplitter.hasPointerCapture(event.pointerId)) changeWidth(hOffset - event.clientX);
  };
  hSplitter.ondblclick = () => changeWidth(ui.defaultInspectorPaneWidth);
  hSplitter.onkeydown = (event) => {
    const values = {
      ArrowLeft: width + ui.splitterKeyboardStep,
      ArrowRight: width - ui.splitterKeyboardStep,
      Home: ui.minInspectorPaneWidth,
      End: maxWidth
    };
    if (Object.hasOwn(values, event.key)) {
      event.preventDefault();
      changeWidth(values[event.key]);
    }
  };

  // --- Vertical split resize (top scene tree / bottom materials) ---
  let splitRatio = initial.inspectorSplitRatio ?? ui.defaultInspectorSplitRatio;
  let splitTimer, vOffset, topHeight = 0;

  function resizeVertical() {
    const available = Math.max(0, body.clientHeight - ui.splitterWidth);
    const minPx = Math.min(MIN_SECTION_PX, available / 2);
    const maxPx = Math.max(minPx, available - minPx);
    const clampedRatio = Math.max(ui.minInspectorSplitRatio, Math.min(ui.maxInspectorSplitRatio, splitRatio));
    topHeight = Math.round(Math.max(minPx, Math.min(maxPx, available * clampedRatio)));
    topPane.style.height = topHeight + 'px';
    const pct = Math.round(clampedRatio * 100);
    vSplitter.setAttribute('aria-valuemin', String(Math.round(ui.minInspectorSplitRatio * 100)));
    vSplitter.setAttribute('aria-valuemax', String(Math.round(ui.maxInspectorSplitRatio * 100)));
    vSplitter.setAttribute('aria-valuenow', String(pct));
    vSplitter.setAttribute('aria-valuetext', pct + ' percent');
  }

  function changeSplit(nextPx) {
    const available = Math.max(1, body.clientHeight - ui.splitterWidth);
    const raw = nextPx / available;
    splitRatio = Math.max(ui.minInspectorSplitRatio, Math.min(ui.maxInspectorSplitRatio, raw));
    resizeVertical();
    clearTimeout(splitTimer);
    splitTimer = setTimeout(
      () => api.setUiSettings({ inspectorSplitRatio: splitRatio }).catch(console.warn),
      ui.settingsPersistDebounceMs
    );
  }

  vSplitter.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    vOffset = event.clientY - topHeight;
    vSplitter.setPointerCapture(event.pointerId);
  };
  vSplitter.onpointermove = (event) => {
    if (vSplitter.hasPointerCapture(event.pointerId)) changeSplit(event.clientY - vOffset);
  };
  vSplitter.ondblclick = () => {
    splitRatio = ui.defaultInspectorSplitRatio;
    resizeVertical();
    clearTimeout(splitTimer);
    splitTimer = setTimeout(
      () => api.setUiSettings({ inspectorSplitRatio: splitRatio }).catch(console.warn),
      ui.settingsPersistDebounceMs
    );
  };
  vSplitter.onkeydown = (event) => {
    const available = Math.max(1, body.clientHeight - ui.splitterWidth);
    const values = {
      ArrowUp: topHeight - ui.splitterKeyboardStep,
      ArrowDown: topHeight + ui.splitterKeyboardStep,
      Home: available * ui.minInspectorSplitRatio,
      End: available * ui.maxInspectorSplitRatio
    };
    if (Object.hasOwn(values, event.key)) {
      event.preventDefault();
      changeSplit(values[event.key]);
    }
  };

  function setCollapsed(collapsed) {
    layout.classList.toggle('inspector-collapsed', collapsed);
    sidebar.hidden = hSplitter.hidden = collapsed;
    toggleBtn?.setAttribute('aria-expanded', String(!collapsed));
    resizeHorizontal();
    if (!collapsed) resizeVertical();
  }

  bus.on(events.toggleInspector, () => {
    setCollapsed(!layout.classList.contains('inspector-collapsed'));
  });
  bus.on(events.toggleIssues, () => {
    if (layout.classList.contains('inspector-collapsed')) setCollapsed(false);
  });

  // --- Scene tree & materials ---
  let tree = { roots: [], nodes: new Map(), totalCount: 0 };
  /** @type {Set<string>} */
  const expanded = new Set();
  /** @type {Map<string, HTMLElement>} */
  const elements = new Map();
  let parentById = new Map();
  let rows = [];
  let focusId = null;
  let selectedId = null;

  function renderMaterials(node) {
    materialList.replaceChildren();
    if (!node) {
      materialList.hidden = true;
      materialCount.textContent = '';
      materialEmpty.hidden = false;
      materialEmpty.textContent = 'Select an object to view its materials.';
      return;
    }
    const items = collectMaterials(node);
    if (!items.length) {
      materialList.hidden = true;
      materialCount.textContent = '0';
      materialEmpty.hidden = false;
      materialEmpty.textContent = 'No materials assigned.';
      return;
    }
    materialCount.textContent = String(items.length);
    materialEmpty.hidden = true;
    const fragment = document.createDocumentFragment();
    for (const mat of items) {
      const card = document.createElement('div');
      card.className = 'material-card';

      const header = document.createElement('div');
      header.className = 'material-header';
      if (mat.color) {
        const swatch = document.createElement('span');
        swatch.className = 'mat-swatch';
        swatch.style.backgroundColor = mat.color;
        swatch.title = mat.color;
        swatch.setAttribute('aria-hidden', 'true');
        header.append(swatch);
      }
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = mat.name;
      name.title = mat.name;
      header.append(name);

      if (mat.uses > 1) {
        const uses = document.createElement('span');
        uses.className = 'badge';
        uses.textContent = '×' + mat.uses;
        header.append(uses);
      }
      const typeBadge = document.createElement('span');
      typeBadge.className = 'badge mat-type';
      typeBadge.textContent = mat.type;
      header.append(typeBadge);
      card.append(header);

      const props = document.createElement('dl');
      props.className = 'mat-props';
      if (mat.color) props.append(makeDetail('Color', mat.color.toUpperCase()));
      if (mat.metalness !== null) props.append(makeDetail('Metalness', mat.metalness.toFixed(2)));
      if (mat.roughness !== null) props.append(makeDetail('Roughness', mat.roughness.toFixed(2)));
      if (mat.opacity !== null && (mat.transparent || mat.opacity < 1)) {
        props.append(makeDetail('Opacity', mat.opacity.toFixed(2)));
      }
      if (mat.emissive) props.append(makeDetail('Emissive', mat.emissive.toUpperCase()));
      if (mat.doubleSided) props.append(makeDetail('Sides', 'Double-sided'));
      if (props.childElementCount) card.append(props);

      if (mat.textures.length) {
        const texWrap = document.createElement('div');
        texWrap.className = 'mat-textures';
        for (const tex of mat.textures) {
          const pill = document.createElement('span');
          pill.className = 'tex-pill';
          pill.textContent = tex;
          texWrap.append(pill);
        }
        card.append(texWrap);
      }

      fragment.append(card);
    }
    materialList.append(fragment);
    materialList.hidden = false;
  }

  function focus(id, move = true) {
    if (!elements.has(id)) return;
    const previous = elements.get(focusId);
    if (previous) previous.tabIndex = -1;
    focusId = id;
    const item = elements.get(id);
    item.tabIndex = 0;
    if (move) {
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function selectNode(id) {
    elements.get(selectedId)?.setAttribute('aria-selected', 'false');
    selectedId = id;
    elements.get(selectedId)?.setAttribute('aria-selected', 'true');
    const node = tree.nodes.get(id) ?? null;
    renderMaterials(node);
    bus.emit(events.objectSelected, node ? node.object : null);
  }

  function toggleNode(id) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    renderTree(true);
  }

  function renderTree(move) {
    rows = visibleSceneRows(tree.roots, expanded);
    const fragment = document.createDocumentFragment();
    elements.clear();
    for (const { node, level, position, size } of rows) {
      const item = document.createElement('div');
      item.role = 'treeitem';
      item.tabIndex = -1;
      item.title = node.name;
      item.style.setProperty('--depth', String(level - 1));
      item.setAttribute('aria-level', String(level));
      item.setAttribute('aria-posinset', String(position));
      item.setAttribute('aria-setsize', String(size));
      item.setAttribute('aria-selected', String(node.id === selectedId));
      const hasChildren = node.children.length > 0;
      if (hasChildren) item.setAttribute('aria-expanded', String(expanded.has(node.id)));

      const icon = document.createElementNS(svgNamespace, 'svg');
      const use = document.createElementNS(svgNamespace, 'use');
      use.setAttribute('href', iconHref(node.kind));
      icon.setAttribute('aria-hidden', 'true');
      icon.append(use);

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = node.name;

      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = node.kindLabel;

      item.append(icon, name, badge);
      item.onclick = (event) => {
        focus(node.id);
        // Clicking near the left chevron on a parent row toggles expansion too.
        const rect = item.getBoundingClientRect();
        const chevronRight = rect.left + 8 + (level - 1) * 16 + 14;
        if (hasChildren && event.clientX <= chevronRight) {
          toggleNode(node.id);
        }
        selectNode(node.id);
      };
      item.ondblclick = () => {
        if (hasChildren) toggleNode(node.id);
      };
      elements.set(node.id, item);
      fragment.append(item);
    }
    objectTree.replaceChildren(fragment);
    objectTree.hidden = !rows.length;
    objectEmpty.hidden = Boolean(rows.length);
    objectCount.textContent = tree.totalCount ? tree.totalCount.toLocaleString() : '';
    focus(elements.has(focusId) ? focusId : rows[0]?.node.id, move);
  }

  objectTree.onkeydown = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const index = rows.findIndex((row) => row.node.id === focusId);
    if (index < 0) return;
    const { node } = rows[index];
    const isExpanded = expanded.has(node.id);
    const jump = (nextIndex) => focus(rows[nextIndex]?.node.id);
    switch (event.key) {
      case 'Home': jump(0); break;
      case 'End': jump(rows.length - 1); break;
      case 'ArrowDown': jump(index + 1); break;
      case 'ArrowUp': jump(index - 1); break;
      case 'ArrowLeft':
        if (isExpanded) toggleNode(node.id);
        else focus(parentById.get(node.id));
        break;
      case 'ArrowRight':
        if (node.children.length) {
          if (isExpanded) focus(node.children[0].id);
          else toggleNode(node.id);
        }
        break;
      case 'Enter':
      case ' ':
        if (!event.repeat) selectNode(node.id);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  function indexParents(roots) {
    const map = new Map();
    function walk(node) {
      for (const child of node.children) {
        map.set(child.id, node.id);
        walk(child);
      }
    }
    for (const root of roots) walk(root);
    return map;
  }

  bus.on(events.scene, (model) => {
    expanded.clear();
    selectedId = null;
    focusId = null;
    if (!model) {
      tree = { roots: [], nodes: new Map(), totalCount: 0 };
      parentById = new Map();
      objectEmpty.textContent = 'Select a model to inspect its objects.';
      renderTree(false);
      renderMaterials(null);
      return;
    }
    tree = buildSceneTree(model);
    parentById = indexParents(tree.roots);
    // Expand top-level entries by default so the file's sub-objects are immediately visible.
    for (const root of tree.roots) {
      if (root.children.length) expanded.add(root.id);
    }
    if (!tree.totalCount) objectEmpty.textContent = 'No objects in this file.';
    renderTree(false);
    renderMaterials(null);
  });

  const observer = new ResizeObserver(() => {
    resizeHorizontal();
    resizeVertical();
  });
  observer.observe(layout);
  observer.observe(body);
  resizeHorizontal();
  resizeVertical();
}
