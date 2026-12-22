import { events } from '../core/events.js';
import { issueLabel } from '../state/issue-store.js';

const icons = { error: '⊗', warning: '⚠', info: 'ⓘ' };

function element(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

export function issueAccordion(bus, shortcut) {
  const toggle = document.getElementById('issue-toggle');
  const list = document.getElementById('issue-list');
  const label = document.getElementById('issue-label');
  const summary = document.getElementById('summary');
  toggle.title = 'Toggle issues (' + shortcut + ')';
  function expand(open) {
    list.hidden = !open || !list.childElementCount;
    toggle.setAttribute('aria-expanded', String(!list.hidden));
  }
  toggle.onclick = () => expand(list.hidden);
  bus.on(events.toggleIssues, () => expand(list.hidden));
  bus.on(events.issues, ({ items, expanded }) => {
    if (list.contains(document.activeElement)) toggle.focus();
    list.replaceChildren();
    const counts = { error: 0, warning: 0, info: 0 };
    for (const issue of items) {
      counts[issue.severity]++;
      const item = document.createElement('li');
      item.className = issue.severity;
      item.append(element('strong', icons[issue.severity] + ' ' + issue.severity));
      if (issue.count > 1) {
        const badge = element('span', '×' + issue.count);
        badge.className = 'badge';
        item.append(' ', badge);
      }
      item.append(element('p', issue.message));
      if (issue.detail || issue.resource) {
        const details = document.createElement('details');
        details.append(element('summary', 'Details'));
        if (issue.resource) details.append(element('p', issue.resource));
        if (issue.detail) details.append(element('p', issue.detail));
        item.append(details);
      }
      if (issue.action) {
        const settings = issue.action === 'open-blender-settings';
        const button = element('button', settings ? 'Blender settings…' : 'Refresh');
        button.onclick = () => bus.emit(settings ? events.settings : events.refreshTree);
        item.append(button);
      }
      list.append(item);
    }
    const next = issueLabel(items.length);
    if (label.textContent !== next) label.textContent = next;
    summary.textContent = Object.entries(counts).filter(([, count]) => count)
      .map(([name, count]) => count + ' ' + name + (count > 1 && name !== 'info' ? 's' : '')).join(' · ');
    toggle.setAttribute('aria-disabled', String(!items.length));
    expand(expanded ?? !list.hidden);
  });
}
