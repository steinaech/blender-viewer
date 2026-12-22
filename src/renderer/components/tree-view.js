import { events } from '../core/events.js';
import { TreeModel } from '../state/tree-model.js';

const typeAheadDelayMs = 700;
const svgNamespace = 'http://www.w3.org/2000/svg';

export function treeView(bus) {
  const tree = document.getElementById('tree');
  const search = /** @type {HTMLInputElement | null} */ (document.getElementById('search'));
  const filterWrap = document.getElementById('filter-wrap');
  const filter = /** @type {HTMLButtonElement | null} */ (document.getElementById('filter'));
  const filterMenu = document.getElementById('filter-menu');
  const count = document.getElementById('count');
  const message = document.getElementById('tree-empty');
  const model = new TreeModel();
  let rows = [];
  let focusPath, selected, prefix = '', timer;
  const elements = new Map();

  function setMenuOpen(open) {
    if (!filter || !filterMenu) return;
    const next = Boolean(open) && !filter.disabled;
    filterMenu.hidden = !next;
    filter.setAttribute('aria-expanded', String(next));
  }

  function renderFilterMenu() {
    if (!filterMenu) return;
    const fragment = document.createDocumentFragment();
    for (const format of model.availableFormats) {
      const label = document.createElement('label');
      label.className = 'filter-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = format;
      checkbox.checked = model.enabledFormats.has(format);
      checkbox.onchange = () => {
        model.setFormatEnabled(format, checkbox.checked);
        render(false);
      };
      const name = document.createElement('span');
      name.textContent = format.toUpperCase();
      const num = document.createElement('span');
      num.className = 'filter-count';
      num.textContent = String(model.formatCounts.get(format) ?? 0);
      label.append(checkbox, name, num);
      fragment.append(label);
    }
    if (model.availableFormats.length > 1) {
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'filter-all';
      allBtn.textContent = 'Select all';
      allBtn.disabled = !model.hasFormatFilter;
      allBtn.onclick = () => {
        model.enableAllFormats();
        renderFilterMenu();
        render(false);
      };
      fragment.append(allBtn);
    }
    filterMenu.replaceChildren(fragment);
  }

  function updateFilterButton() {
    if (!filter) return;
    const enabledCount = model.enabledFormats.size;
    let label = 'All';
    if (model.hasFormatFilter) {
      if (enabledCount === 0) label = 'None';
      else if (enabledCount === 1) label = [...model.enabledFormats][0].toUpperCase();
      else label = `${enabledCount} types`;
    }
    filter.textContent = label;
    filter.dataset.active = String(model.hasFormatFilter);
    filter.disabled = model.availableFormats.length < 2;
    if (filter.disabled) setMenuOpen(false);
    filter.setAttribute('aria-label', `Filter by file type: ${label}`);
    filter.title = filter.disabled ? `File type: ${label}` : 'Filter by file type';
    const allBtn = /** @type {HTMLButtonElement | null} */ (filterMenu?.querySelector('.filter-all'));
    if (allBtn) allBtn.disabled = !model.hasFormatFilter;
  }

  function updateSummary() {
    updateFilterButton();
    if (!model.totalCount) return;
    if (model.isFiltering) {
      if (count) count.textContent = `${model.matchCount.toLocaleString()} / ${model.totalCount.toLocaleString()}`;
      if (message) {
        message.hidden = model.matchCount > 0;
        if (!message.hidden) {
          const q = search?.value.trim();
          if (model.hasFormatFilter && model.enabledFormats.size === 0) {
            message.textContent = 'No file types selected.';
          } else if (q && model.hasFormatFilter) {
            message.textContent = `No selected models match "${q}".`;
          } else if (model.hasFormatFilter) {
            message.textContent = 'No matching models for selected types.';
          } else {
            message.textContent = `No models match "${q ?? model.query}".`;
          }
        }
      }
    } else {
      if (count) count.textContent = model.totalCount.toLocaleString();
      if (message) message.hidden = true;
    }
  }

  function focus(path, move = true) {
    if (!elements.has(path)) return;
    const previous = elements.get(focusPath);
    if (previous) previous.tabIndex = -1;
    focusPath = path;
    const item = elements.get(path);
    item.tabIndex = 0;
    if (move) {
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  function activate(node) {
    if (node.kind === 'dir') {
      if (model.isFiltering) return;
      model.toggle(node.relPath);
      render(true);
    } else {
      elements.get(selected)?.setAttribute('aria-selected', 'false');
      selected = node.relPath;
      elements.get(selected).setAttribute('aria-selected', 'true');
      bus.emit(events.selected, selected);
    }
  }
  function render(move) {
    rows = model.visible();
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
      const icon = document.createElementNS(svgNamespace, 'svg');
      const use = document.createElementNS(svgNamespace, 'use');
      use.setAttribute('href', node.kind === 'dir' ? '#folder' : '#cube');
      icon.setAttribute('aria-hidden', 'true');
      icon.append(use);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = node.name;
      item.append(icon, name);
      if (node.kind === 'dir') item.setAttribute('aria-expanded', String(model.isFiltering || model.expanded.has(node.relPath)));
      else {
        item.setAttribute('aria-selected', String(node.relPath === selected));
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = node.format.toUpperCase();
        item.append(badge);
      }
      item.onclick = () => { focus(node.relPath); activate(node); };
      elements.set(node.relPath, item);
      fragment.append(item);
    }
    tree.replaceChildren(fragment);
    tree.hidden = !rows.length;
    updateSummary();
    focus(elements.has(focusPath) ? focusPath : rows[0]?.node.relPath, move);
  }
  tree.onkeydown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const index = rows.findIndex(row => row.node.relPath === focusPath);
    if (index < 0) return;
    const { node } = rows[index];
    const expanded = model.expanded.has(focusPath);
    const jump = index => focus(rows[index]?.node.relPath);
    switch (event.key) {
      case 'Home': jump(0); break;
      case 'End': jump(rows.length - 1); break;
      case 'ArrowDown': jump(index + 1); break;
      case 'ArrowUp': jump(index - 1); break;
      case 'ArrowLeft':
        if (expanded) activate(node);
        else focus(model.parents.get(focusPath));
        break;
      case 'ArrowRight':
        if (expanded) focus(node.children[0]?.relPath);
        else if (node.kind === 'dir') activate(node);
        break;
      case 'Enter': case ' ': if (!event.repeat) activate(node); break;
      default: {
        if (event.key.length !== 1) return;
        clearTimeout(timer);
        const key = event.key.toLocaleLowerCase();
        prefix = prefix === key ? key : prefix + key;
        timer = setTimeout(() => { prefix = ''; }, typeAheadDelayMs);
        for (let step = 1; step <= rows.length; step++) {
          const next = (index + step) % rows.length;
          if (rows[next].node.name.toLocaleLowerCase().startsWith(prefix)) { jump(next); break; }
        }
      }
    }
    event.preventDefault();
  };
  if (search) {
    search.oninput = () => {
      model.setQuery(search.value);
      render(false);
    };
    search.onkeydown = event => {
      if (event.key === 'Escape' && search.value) {
        event.preventDefault();
        search.value = '';
        model.setQuery('');
        render(false);
      }
    };
  }
  if (filter && filterMenu) {
    filter.onclick = () => {
      const opening = filterMenu.hidden;
      if (opening) renderFilterMenu();
      setMenuOpen(opening);
    };
    filterMenu.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        filter.focus();
      }
    };
    document.addEventListener('pointerdown', event => {
      if (!filterMenu.hidden && !filterWrap?.contains(/** @type {Node} */ (event.target))) {
        setMenuOpen(false);
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !filterMenu.hidden) {
        setMenuOpen(false);
        filter.focus();
      }
    });
  }
  bus.on(events.root, () => {
    setMenuOpen(false);
    model.replace(null, false);
    model.setQuery('');
    if (search) {
      search.value = '';
      search.disabled = true;
    }
    focusPath = selected = null;
    render(false);
  });
  bus.on(events.scan, result => {
    model.replace(result.root);
    if (filterMenu && !filterMenu.hidden) renderFilterMenu();
    if (search) search.disabled = model.totalCount === 0;
    if (selected && !model.nodes.has(selected)) selected = null;
    render(tree.contains(document.activeElement));
  });
}
