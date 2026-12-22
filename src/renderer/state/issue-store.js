import { sortIssues } from '../../shared/issue-factory.js';
import { events } from '../core/events.js';

/** @typedef {import('../../shared/contracts.js').Issue} Issue */

export function issueLabel(count) {
  return count === 0 ? 'No issues' : count === 1 ? '1 issue' : count + ' issues';
}

export class IssueStore {
  #requestId = null;
  /** @type {Map<string, Issue>} */
  #items = new Map();
  /** @type {Issue[]} */
  #scanIssues = [];

  constructor(bus, limit = Infinity) {
    this.bus = bus;
    this.limit = limit;
  }

  reset(requestId = null) {
    this.#requestId = requestId;
    this.#items.clear();
    this.#scanIssues = [];
    this.#publish(false);
  }

  /** @param {string|null} requestId @param {Issue[]} issues @param {boolean} [expanded] */
  add(requestId, issues, expanded) {
    if (requestId !== this.#requestId) return;
    for (const issue of issues) {
      const { count, ...fields } = issue;
      const key = JSON.stringify(fields, Object.keys(fields).sort());
      const previous = this.#items.get(key);
      if (previous) this.#items.set(key, { ...previous, count: (previous.count ?? 1) + (count ?? 1) });
      else this.#items.set(key, { ...issue });
    }
    this.#publish(expanded);
  }

  get items() {
    return sortIssues([...this.#items.values(), ...this.#scanIssues]).slice(0, this.limit);
  }

  /** @param {Issue[]} issues @param {boolean} [expanded] */
  replaceScanIssues(issues, expanded) {
    if (!issues.length && !this.#scanIssues.length) return;
    this.#scanIssues = issues;
    this.#publish(expanded);
  }

  #publish(expanded) {
    this.bus.emit(events.issues, { items: this.items, expanded });
  }
}
