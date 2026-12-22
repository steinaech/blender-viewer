/** @typedef {import('../../shared/contracts.js').TreeNode} TreeNode */

export class TreeModel {
  /** @type {Map<string, TreeNode>} */
  nodes = new Map();
  parents = new Map();
  expanded = new Set();
  /** @type {TreeNode[]} */
  children = [];
  query = '';
  /** @type {string[]} */
  availableFormats = [];
  /** @type {Map<string, number>} */
  formatCounts = new Map();
  /** @type {Set<string>} */
  enabledFormats = new Set();
  matchCount = 0;
  totalCount = 0;

  /** @param {import('../../shared/contracts.js').TreeDirNode|null} root */
  replace(root, preserve = true) {
    const wasFiltering = preserve && this.isFiltering;
    const previousEnabled = new Set(this.enabledFormats);
    this.nodes.clear();
    this.parents.clear();
    this.children = root?.children ?? [];
    let total = 0;
    /** @type {Map<string, number>} */
    const counts = new Map();
    const visit = (children, parent) => {
      for (const node of children) {
        this.nodes.set(node.relPath, node);
        this.parents.set(node.relPath, parent);
        if (node.kind === 'dir') visit(node.children, node.relPath);
        else {
          total++;
          if (node.format) counts.set(node.format, (counts.get(node.format) ?? 0) + 1);
        }
      }
    };
    visit(this.children, null);
    this.totalCount = total;
    this.formatCounts = counts;
    this.availableFormats = [...counts.keys()].sort();
    if (wasFiltering) {
      const kept = this.availableFormats.filter(f => previousEnabled.has(f));
      this.enabledFormats = new Set(kept.length ? kept : this.availableFormats);
    } else {
      this.enabledFormats = new Set(this.availableFormats);
    }
    this.expanded = new Set([...this.expanded].filter(path =>
      preserve && this.nodes.get(path)?.kind === 'dir'));
  }

  /** @param {string} value */
  setQuery(value) {
    this.query = String(value ?? '').trim().toLocaleLowerCase();
  }

  /** @param {string} format @param {boolean} enabled */
  setFormatEnabled(format, enabled) {
    if (!this.availableFormats.includes(format)) return;
    if (enabled) this.enabledFormats.add(format);
    else this.enabledFormats.delete(format);
  }

  enableAllFormats() {
    this.enabledFormats = new Set(this.availableFormats);
  }

  get hasFormatFilter() {
    return this.availableFormats.length > 0 && this.enabledFormats.size < this.availableFormats.length;
  }

  get isFiltering() {
    return Boolean(this.query || this.hasFormatFilter);
  }

  toggle(path) {
    if (this.nodes.get(path)?.kind !== 'dir') return;
    if (!this.expanded.delete(path)) this.expanded.add(path);
  }

  visible() {
    /** @type {{node: TreeNode, level:number, position:number, size:number}[]} */
    const rows = [];
    const term = this.query;
    const filterByFormat = this.hasFormatFilter;
    if (!term && !filterByFormat) {
      this.matchCount = this.totalCount;
      const walk = (children, level) => {
        children.forEach((node, index) => {
          rows.push({ node, level, position: index + 1, size: children.length });
          if (node.kind === 'dir' && this.expanded.has(node.relPath)) walk(node.children, level + 1);
        });
      };
      walk(this.children, 1);
      return rows;
    }

    /** @type {WeakMap<TreeNode, TreeNode[]>} */
    const filteredChildren = new WeakMap();
    let matches = 0;
    const filter = nodes => {
      /** @type {TreeNode[]} */
      const kept = [];
      for (const node of nodes) {
        if (node.kind === 'dir') {
          const kids = filter(node.children);
          if (kids.length) {
            filteredChildren.set(node, kids);
            kept.push(node);
          }
        } else {
          const matchesFormat = !filterByFormat || this.enabledFormats.has(node.format);
          const matchesQuery = !term || node.relPath.toLocaleLowerCase().includes(term);
          if (matchesFormat && matchesQuery) {
            matches++;
            kept.push(node);
          }
        }
      }
      return kept;
    };
    const rootChildren = filter(this.children);
    this.matchCount = matches;
    const walkFiltered = (children, level) => {
      children.forEach((node, index) => {
        rows.push({ node, level, position: index + 1, size: children.length });
        if (node.kind === 'dir') walkFiltered(filteredChildren.get(node) ?? [], level + 1);
      });
    };
    walkFiltered(rootChildren, 1);
    return rows;
  }
}
