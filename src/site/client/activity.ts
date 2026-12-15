// Independent of mounted cards, so a search always covers the full feed.
// The index is a JSON data block generated alongside the SSR cards. A refresh
// cannot mix a newer index with the older page in an open tab.
import { pageFor, type ActivityEntry } from '../activity.ts';
import { safeHref, tokens } from './logic.ts';

export function activityIndex(entries: ActivityEntry[]) {
  const index = entries.map((e) => ({
    entry: e,
    text: [e.title, e.recordedTitle, e.impact, ...e.ids, ...e.evidence, ...e.links.map((l) => l.label)].join(' ').toLowerCase(),
  }));
  return (params: URLSearchParams) => {
    const id = params.get('event');
    const terms = tokens(params.get('q') ?? '');
    const matches = (['highlight', 'scope', 'topic', 'basis'] as const).map((key) => ({ key, value: params.get(key) }));
    const selected = index.filter(({ entry, text }) => id
      ? entry.ids.includes(id)
      : matches.every(({ key, value }) => !value || value === entry[key]) && terms.every((term) => text.includes(term)));
    const page = pageFor(Number(params.get('page')), selected.length);
    return { ...page, total: selected.length, cards: selected.slice(page.start, page.end).map((v) => v.entry) };
  };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, value = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value) el.textContent = value;
  return el;
}

function link(url: string, label: string, cls = 'ref'): HTMLAnchorElement {
  const a = element('a', cls, label);
  const safe = safeHref(url);
  if (safe) {
    a.href = safe;
    if (!safe.startsWith('/')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
    }
  }
  return a;
}

function when(iso: string) {
  const date = element('time', '', iso.slice(0, 16).replace('T', ' ') + ' UTC');
  date.dateTime = iso;
  date.title = iso;
  return date;
}

function card(e: ActivityEntry, open: boolean): HTMLLIElement {
  const li = element('li', 'ev hl-' + (e.highlight ?? 'none') + (e.outdated ? ' is-outdated' : ''));
  li.id = 'event-' + e.ids[0];
  Object.assign(li.dataset, { kind: e.kind, scope: e.scope, topic: e.topic ?? '', basis: e.basis, highlight: e.highlight ?? '', detected: e.detectedAt });
  const date = element('div', 'ev-when', e.sourceAt ? '' : 'detected ');
  date.append(when(e.sourceAt ?? e.detectedAt));
  const body = element('div', 'ev-body');
  const meta = element('div', 'ev-meta');
  meta.append(element('span', 'ev-kind', e.kindLabel));
  if (e.highlightLabel) meta.append(element('span', 'ev-hl', e.highlightLabel));
  if (e.outdated) meta.append(element('span', 'ev-outdated', 'Text from an older rule version'));
  const tag = element('span', 'new-tag', 'New');
  tag.hidden = true;
  meta.append(tag);
  const heading = element('h3', 'ev-title');
  const href = e.groupHref ?? e.links[0]?.url;
  heading.append(href ? link(href, e.title, '') : e.title);
  body.append(meta, heading);
  if (e.now) {
    const n = e.now;
    const now = element('p', 'ev-now', 'Shown now: ' + (n.kind === 'cell' ? n.label : (n.kind === 'unchecked' ? 'unknown. ' : '') + n.text) + ' ');
    now.append(link(n.href, n.linkText));
    body.append(now);
  }
  body.append(element('p', 'ev-impact', e.impact));
  if (e.correction) {
    const c = element('p', 'ev-now', `Updated ${e.correction.at.slice(0, 10)} · ${e.correction.reason} `);
    if (e.correction.originalSource) c.append(link(e.correction.originalSource, 'Original source'));
    body.append(c);
  }
  const foot = element('div', 'ev-foot');
  foot.append(link(`${document.body.dataset.base}changes/?event=${encodeURIComponent(e.ids[0])}`, 'Permalink'));
  const details = element('details', 'ev-evidence');
  details.open = open;
  details.append(element('summary', '', e.ids.length > 1 ? `Evidence for ${e.ids.length} changes` : 'Evidence'));
  e.links.forEach((l, i) => (i < 4 ? foot : details).append(link(l.url, l.label), ' '));
  const lines = element('ul', '');
  for (const text of e.evidence) lines.append(element('li', '', text));
  const info = element('p', 'muted', 'Source time: ');
  info.append(e.sourceAt ? when(e.sourceAt) : 'none (detected by comparing refreshes)', ' · Detected: ', when(e.detectedAt),
    e.basis === 'backfill' ? ' · Backfilled from source history' : ' · Observed between refreshes');
  details.append(lines, info);
  foot.append(details);
  body.append(foot);
  li.append(date, body);
  return li;
}

export function setupActivity(markNew: () => void) {
  // With scripting off, a permalink jumps to the card on this archive page.
  // With scripting on, use its stable event ID even if pagination changes.
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-activity-link]')) {
    const id = a.dataset.activityLink;
    if (id) a.href = `${document.body.dataset.base}changes/?event=${encodeURIComponent(id)}`;
  }
  const data = document.getElementById('activity-data');
  const form = document.getElementById('change-filters') as HTMLFormElement | null;
  const feed = document.getElementById('change-feed');
  const count = document.getElementById('change-count');
  const empty = document.getElementById('change-empty');
  const pager = document.querySelector<HTMLElement>('.activity-pages');
  if (!form || !data || !feed || !count || !empty || !pager) return;
  const entries: ActivityEntry[] = JSON.parse(data.textContent ?? '[]');
  const search = activityIndex(entries);
  const fields = ['q', 'scope', 'topic', 'basis'];
  const radios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="hl"]'));
  const control = (key: string) => document.getElementById('c' + key) as HTMLInputElement | HTMLSelectElement;
  const apply = (params: URLSearchParams, focus: boolean) => {
    const { total, start, end, page, pages, cards } = search(params);
    const individual = Boolean(params.get('event'));
    const fresh = document.querySelector<HTMLElement>('.new-count');
    if (fresh) fresh.hidden = true;
    feed.replaceChildren(...cards.map((e) => card(e, individual)));
    feed.hidden = total === 0;
    empty.hidden = total > 0;
    empty.textContent = individual
      ? 'This entry is outside the main feed. Check the individual records and withdrawn entries above.'
      : 'No changes match these filters. Clear the search or choose “All”.';
    count.textContent = (total > cards.length ? `${start + 1}–${end} of ${total}` : String(total)) + ' ' + (total === 1 ? 'change' : 'changes');
    if (total !== entries.length) count.textContent += ` (of ${entries.length})`;
    pager.hidden = pages === 1;
    pager.replaceChildren();
    const pageLink = (label: string, number: number) => {
      const url = new URL(location.href);
      if (number === 1) url.searchParams.delete('page');
      else url.searchParams.set('page', String(number));
      return link(url.pathname + url.search, label, 'activity-page');
    };
    if (page > 1) pager.append(pageLink('← Newer', page - 1));
    pager.append(element('span', '', `Page ${page} of ${pages}`));
    if (page < pages) pager.append(pageLink('Older →', page + 1));
    markNew();
    if (focus) {
      count.focus({ preventScroll: true });
      count.scrollIntoView({ block: 'start' });
    }
  };
  const restore = () => {
    const params = new URLSearchParams(location.search);
    for (const key of fields) control(key).value = params.get(key) ?? '';
    for (const r of radios) r.checked = r.value === (params.get('highlight') ?? '');
    apply(params, false);
  };
  const update = () => {
    const url = new URL(location.href);
    const params = url.searchParams;
    params.delete('event');
    params.delete('page');
    for (const key of [...fields, 'highlight']) {
      const value = key === 'highlight' ? radios.find((r) => r.checked)?.value : control(key).value.trim();
      if (value) params.set(key, value);
      else params.delete(key);
    }
    if (url.href === location.href) return;
    history.replaceState(null, '', url);
    apply(params, false);
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('reset', () => setTimeout(update, 0));
  form.hidden = false;
  pager.addEventListener('click', (event) => {
    if (!(event.target instanceof HTMLAnchorElement) || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const target = new URL(event.target.href);
    history.pushState(null, '', target);
    apply(target.searchParams, true);
  });
  window.addEventListener('popstate', restore);
  if (location.search) restore();
  else {
    const next = pager.querySelector('a');
    if (next) next.href = '?page=2';
    else pager.hidden = true;
  }
}
