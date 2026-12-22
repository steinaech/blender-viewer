import fs from 'node:fs/promises';
import { createIssue, sortIssues } from '../../shared/issue-factory.js';

/** @typedef {import('../../shared/contracts.js').Issue} Issue */

export const SUPPORTED_REPORT_VERSION = 1;
const MAX_DETAIL_LINES = 40;
/** "10:36:54 | " glTF exporter console timestamp. */
const EXPORTER_TIMESTAMP = /^\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s*\|\s*/;
/** "00:01.313  blend            | " Blender CLOG prefix. */
const CLOG_PREFIX = /^\d{2}:\d{2}\.\d{3}\s+\S+\s+\|\s*/;
const LEVEL_PREFIX = /^(?:CRITICAL|FATAL|ERROR|WARNING|WARN|INFO)\b\s*[:|]?\s*/i;

/**
 * @typedef {Object} CompiledLogFilters
 * @property {RegExp[]} ignore
 * @property {RegExp[]} error
 * @property {RegExp[]} warning
 */

/**
 * Compiles `config/blender-log-filters.json` (case-insensitive).
 * @param {import('../config/load-config.js').LogFilterConfig} filters
 * @returns {CompiledLogFilters}
 */
export function compileLogFilters(filters) {
  const compile = (/** @type {string[]} */ list) => (list ?? []).map((pattern) => new RegExp(pattern, 'i'));
  return { ignore: compile(filters.ignorePatterns), error: compile(filters.errorPatterns), warning: compile(filters.warningPatterns) };
}

/** @param {string} line */
export function normalizeLogLine(line) {
  return line.replace(EXPORTER_TIMESTAMP, '').replace(CLOG_PREFIX, '').trimEnd();
}

/** @param {string} line */
export function stripLevelPrefix(line) {
  return line.replace(LEVEL_PREFIX, '').trim();
}

/**
 * Classifies one log line.
 * @param {string} rawLine
 * @param {CompiledLogFilters} filters
 * @returns {{ kind: 'ignore' | 'error' | 'warning' | 'other', text: string }}
 */
export function classifyLogLine(rawLine, filters) {
  const text = normalizeLogLine(rawLine);
  if (filters.ignore.some((regex) => regex.test(text))) return { kind: 'ignore', text };
  if (filters.error.some((regex) => regex.test(text))) return { kind: 'error', text };
  if (filters.warning.some((regex) => regex.test(text))) return { kind: 'warning', text };
  return { kind: 'other', text };
}

/**
 * Collects issues, deduping identical ones (code + severity + message + resource) by `count`.
 */
export class IssueAccumulator {
  /** @param {number} maxIssues */
  constructor(maxIssues) {
    this.maxIssues = maxIssues;
    /** @type {Map<string, Issue>} */
    this.byKey = new Map();
  }

  /** @param {Issue} issue */
  add(issue) {
    const key = [issue.code, issue.severity, issue.message, issue.resource ?? ''].join('\u0000');
    const existing = this.byKey.get(key);
    if (existing) {
      existing.count = (existing.count ?? 1) + (issue.count ?? 1);
      return;
    }
    if (this.byKey.size >= this.maxIssues) {
      // Fatal errors must never be crowded out by earlier warnings/info.
      if (issue.severity !== 'error') return;
      const victim = [...this.byKey.entries()].reverse().find(([, entry]) => entry.severity !== 'error');
      if (!victim) return;
      this.byKey.delete(victim[0]);
    }
    this.byKey.set(key, { ...issue });
  }

  /** @returns {Issue[]} */
  toSortedList() {
    return sortIssues([...this.byKey.values()]);
  }

  hasError() {
    return [...this.byKey.values()].some((issue) => issue.severity === 'error');
  }
}

/**
 * Validates the shape of a parsed report.
 * @param {any} report
 */
export function isValidReport(report) {
  return Boolean(
    report &&
      typeof report === 'object' &&
      report.reportVersion === SUPPORTED_REPORT_VERSION &&
      (report.status === 'ok' || report.status === 'failed') &&
      Array.isArray(report.issues) &&
      Array.isArray(report.dependencies)
  );
}

/**
 * Reads the report file; returns null when missing or malformed JSON.
 * @param {string} reportPath
 */
export async function readReportFile(reportPath) {
  try {
    return JSON.parse(await fs.readFile(reportPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @typedef {Object} ConversionOutcome
 * @property {boolean} ok
 * @property {Issue[]} issues
 * @property {Array<{ path: string, exists?: boolean, mtimeMs: number | null, size: number | null }>} dependencies
 * @property {Record<string, unknown>} stats
 * @property {string | null} blenderVersion
 */

/**
 * Turns a Blender run + optional report into user-facing issues.
 * The report is the source of truth; logs add unexplained warnings/errors.
 * @param {{
 *   report: any,
 *   run: import('./blender-runner.js').RunExportResult,
 *   catalog: import('../config/load-config.js').IssueCatalog,
 *   filters: CompiledLogFilters,
 *   maxIssues: number
 * }} input
 * @returns {ConversionOutcome}
 */
export function interpretConversion({ report, run, catalog, filters, maxIssues }) {
  const issues = new IssueAccumulator(maxIssues);
  const validReport = isValidReport(report) ? report : null;
  /** @type {Set<string>} */
  const reportMessages = new Set();

  if (validReport) {
    for (const raw of validReport.issues) {
      if (!raw || typeof raw.code !== 'string' || typeof raw.message !== 'string') continue;
      const known = Object.prototype.hasOwnProperty.call(catalog, raw.code);
      const severity = known ? undefined : ['error', 'warning', 'info'].includes(raw.severity) ? raw.severity : 'warning';
      reportMessages.add(raw.message.trim());
      issues.add(
        createIssue(catalog, raw.code, raw.message, {
          detail: typeof raw.detail === 'string' ? raw.detail : undefined,
          resource: typeof raw.resource === 'string' ? raw.resource : undefined,
          count: typeof raw.count === 'number' ? raw.count : undefined,
          severity
        })
      );
    }
  }

  /** @type {string[]} */
  const unexplainedStderr = [];
  const reportCoversErrors = Boolean(validReport && validReport.status === 'failed' && issues.hasError());
  const scanLines = (/** @type {string} */ text, /** @type {boolean} */ isStderr) => {
    for (const line of text.split(/\r?\n/)) {
      const { kind, text: normalized } = classifyLogLine(line, filters);
      if (kind === 'ignore') continue;
      if (kind === 'other') {
        if (isStderr && normalized.trim()) unexplainedStderr.push(normalized);
        continue;
      }
      const message = stripLevelPrefix(normalized) || normalized;
      if (reportMessages.has(message)) continue;
      if (kind === 'error' && reportCoversErrors) continue;
      issues.add(createIssue(catalog, 'BLENDER_LOG', message, { severity: kind === 'error' ? 'error' : 'warning' }));
    }
  };
  scanLines(run.stdout ?? '', false);
  scanLines(run.stderr ?? '', true);
  const stderrDetail = unexplainedStderr.slice(-MAX_DETAIL_LINES).join('\n') || undefined;

  let ok = false;
  if (run.spawnError) {
    issues.add(createIssue(catalog, 'CONVERSION_FAILED', 'Blender could not be started', { detail: run.spawnError }));
  } else if (run.timedOut) {
    issues.add(createIssue(catalog, 'CONVERSION_TIMEOUT', 'Blender took too long and was stopped', { detail: stderrDetail }));
  } else if (validReport) {
    ok = validReport.status === 'ok' && run.exitCode === 0;
    if (!ok && !issues.hasError()) {
      issues.add(
        createIssue(catalog, 'CONVERSION_FAILED', `Blender conversion failed (exit code ${run.exitCode ?? 'none'})`, { detail: stderrDetail })
      );
    }
  } else if (run.exitCode === 0) {
    issues.add(createIssue(catalog, 'CONVERSION_FAILED', 'Blender finished without writing a conversion report', { detail: stderrDetail }));
  } else {
    issues.add(
      createIssue(catalog, 'CONVERSION_CRASHED', `Blender exited unexpectedly (exit code ${run.exitCode ?? run.signal ?? 'unknown'})`, {
        detail: stderrDetail
      })
    );
  }

  return {
    ok,
    issues: issues.toSortedList(),
    dependencies: validReport ? validReport.dependencies.filter((dep) => dep && typeof dep.path === 'string') : [],
    stats: validReport && validReport.stats && typeof validReport.stats === 'object' ? validReport.stats : {},
    blenderVersion: validReport && typeof validReport.blenderVersion === 'string' ? validReport.blenderVersion : null
  };
}
