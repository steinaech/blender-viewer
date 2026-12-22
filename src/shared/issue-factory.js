/**
 * Creates a normalized Issue object using an issue catalog map.
 * @param {Record<string, { severity: 'error' | 'warning' | 'info', source: string, title: string, action?: string | null }>} catalog
 * @param {string} code
 * @param {string} message
 * @param {{ detail?: string, resource?: string, severity?: 'error' | 'warning' | 'info', source?: string, count?: number, action?: 'open-blender-settings' | 'rescan' | null }} [opts]
 * @returns {import('./contracts.js').Issue}
 */
export function createIssue(catalog, code, message, opts = {}) {
  const entry = catalog?.[code];
  const severity = opts.severity ?? entry?.severity ?? 'warning';
  const source = /** @type {import('./contracts.js').IssueSource} */ (opts.source ?? entry?.source ?? 'app');
  const action = opts.action !== undefined ? opts.action : (entry?.action ?? null);
  /** @type {import('./contracts.js').Issue} */
  const issue = {
    code,
    severity,
    source,
    message: message || entry?.title || code
  };
  if (opts.detail) issue.detail = opts.detail;
  if (opts.resource) issue.resource = opts.resource;
  if (typeof opts.count === 'number' && opts.count > 1) issue.count = opts.count;
  if (action === 'open-blender-settings' || action === 'rescan') issue.action = action;
  return issue;
}

/** @type {Record<string, number>} */
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

/**
 * Sorts issues errors-first, then warnings, then info.
 * @param {import('./contracts.js').Issue[]} issues
 * @returns {import('./contracts.js').Issue[]}
 */
export function sortIssues(issues) {
  return [...issues].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
}
