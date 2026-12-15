import type { SiteData } from '../../derive/index.ts';
import type { ChangeEvent } from '../../lib/types.ts';
import { ext, featureHref, glyph, html, itemHref, statusBadge, time, u } from '../components.ts';
import { jsonForScript, type SafeHtml } from '../html.ts';
import { PAGE_SIZE, activityPath, pageFor, type ActivityEntry } from '../activity.ts';
import { visibleEvents, type VisibleEvent } from '../activity-groups.ts';
import { HISTORY_DAYS, MAX_EVENTS } from '../../derive/changes.ts';
export { visibleEvents } from '../activity-groups.ts';
import { eventView, serviceSwitchStates, shownCapabilities, type EventView } from '../view.ts';

export const KIND_LABEL: Record<string, string> = {
  'item-tracked': 'New issue',
  'issue-closed': 'Issue closed',
  'issue-reopened': 'Reopened',
  'pr-opened': 'PR opened',
  'pr-merged': 'PR merged',
  'pr-closed-unmerged': 'PR closed',
  'uplift-merged': 'Uplift merged',
  'milestone-changed': 'Target moved',
  'qa-passed': 'QA passed',
  'qa-failed': 'QA failed',
  'regression-flagged': 'Regression',
  'in-build': 'In a build',
  released: 'Release notes',
  'capability-changed': 'Capability',
  'flag-changed': 'Flag default',
  'dependency-bumped': 'Dependency',
  'upstream-release': 'Upstream release',
  advisory: 'Advisory',
  'community-report': 'Community report',
  'doc-changed': 'Docs changed',
  'release-evidence-changed': 'Evidence changed',
};

export const HIGHLIGHT_LABEL: Record<string, string> = {
  release: 'Release',
  regression: 'Regression',
  fix: 'Fix',
  migration: 'Ironwood / migration',
  security: 'Security',
  feature: 'Feature',
};

/** Which bucket a change belongs to for filtering. */
export function eventScope(e: ChangeEvent): 'brave' | 'upstream' | 'community' {
  if (e.kind === 'upstream-release' || e.kind === 'advisory') return 'upstream';
  if (e.kind === 'community-report') return 'community';
  return 'brave';
}

// A build renders many views of the same immutable groups. Prefer an actual
// Zcash group for shared PRs and avoid scanning every group for each event.
const groupsByItem = new WeakMap<SiteData['groups'], Map<string, SiteData['groups'][number]>>();
export function eventGroup(e: ChangeEvent, d: SiteData) {
  let index = groupsByItem.get(d.groups);
  if (!index) {
    index = new Map();
    for (const g of d.groups) {
      for (const id of [g.lead, ...g.members.masterPrs, ...g.members.uplifts, ...g.members.duplicates]) {
        const prior = index.get(id);
        if (!prior || (prior.relevance !== 'direct' && g.relevance === 'direct')) index.set(id, g);
      }
    }
    groupsByItem.set(d.groups, index);
  }
  for (const id of e.itemIds) {
    const group = index.get(id);
    if (group) return group;
  }
  return null;
}

/**
 * Marker for an event whose text was produced by older derivation rules and was not regenerated (R-SITE-OUTDATED).
 * derive's mergeHistory marks such an event on a rules rebuild in two cases: its item or source was not completely
 * read in that refresh, or it records something observed at the time that the current rules no longer generate.
 */
export const OUTDATED_HELP = 'The tracker’s rules changed after this was recorded, and the current rules did not regenerate this entry: either its item or source was not completely read in a later refresh, or it records something observed at the time that the current rules no longer generate. Its wording may not match the rest of the site; it is replaced if the entry is regenerated later.';
export function outdatedMarker(e: Pick<ChangeEvent, 'rulesOutdated'>): SafeHtml | '' {
  return e.rulesOutdated ? html`<span class="ev-outdated" title="${OUTDATED_HELP}">Text from an older rule version</span>` : '';
}

/**
 * Note for a capability change whose new state is not what the site shows now (see eventView): the shown cell status
 * as a badge, the gate3 switch state as shown on the Upstream page, or why the entry could not be compared.
 */
export function nowShownNote(v: EventView): SafeHtml | '' {
  const n = v.nowShown;
  if (!n) return '';
  if (n.kind === 'cell') return html`<p class="ev-now">Shown now: ${statusBadge(n.status, n.label)} <a href="${n.href}">${n.linkText}</a></p>`;
  if (n.kind === 'switch') return html`<p class="ev-now">Shown now: ${glyph(n.status)}<span>${n.text}</span> <a href="${n.href}">${n.linkText}</a></p>`;
  return html`<p class="ev-now">Shown now: unknown. ${glyph(n.status)}<span>${n.text}</span> <a href="${n.href}">${n.linkText}</a></p>`;
}

/** The event's title, evidence and "shown now" note against the capability cells and switches as every page presents them. */
export function presentEvent(e: VisibleEvent, d: SiteData): EventView {
  if (e.groupedIds) return { title: e.title, evidence: e.evidence, nowShown: null };
  if (e.kind !== 'capability-changed') return eventView(e, [], featureHref);
  return eventView(e, shownCapabilities(d), featureHref, { switches: serviceSwitchStates(d), switchHref: `${u('upstream/')}#ready-h`, featuresHref: u('features/') });
}

/**
 * What the Activity text filter searches: the title as shown (with the site's status labels), the title as recorded
 * in data/events.json (raw status ids such as "service-off", when they differ) and the impact line.
 */
export function eventFilterText(e: ChangeEvent, v: Pick<EventView, 'title'>): string {
  return [v.title, ...(e.title !== v.title ? [e.title] : []), e.impact].join(' ').toLowerCase();
}

function activityEntry(e: VisibleEvent, d: SiteData): ActivityEntry {
  const v = presentEvent(e, d);
  const group = eventGroup(e, d);
  return {
    ids: e.groupedIds ?? [e.id], scope: eventScope(e), topic: e.topic, highlight: e.highlight,
    kind: e.kind, kindLabel: KIND_LABEL[e.kind] ?? e.kind, highlightLabel: e.highlight ? HIGHLIGHT_LABEL[e.highlight] : undefined,
    sourceAt: e.sourceAt, detectedAt: e.detectedAt, basis: e.basis, title: v.title,
    recordedTitle: e.title === v.title ? undefined : e.title,
    impact: e.impact, groupHref: group ? itemHref(group.id) : undefined,
    links: e.links, evidence: v.evidence, now: v.nowShown, outdated: e.rulesOutdated, correction: e.correction,
  };
}

export function eventCard(e: VisibleEvent, d: SiteData): SafeHtml {
  const group = eventGroup(e, d);
  const at = e.sourceAt ?? e.detectedAt;
  const v = presentEvent(e, d);
  return html`<li class="ev hl-${e.highlight ?? 'none'}${e.rulesOutdated ? ' is-outdated' : ''}" id="event-${e.id}" data-kind="${e.kind}" data-highlight="${e.highlight ?? ''}" data-scope="${eventScope(e)}" data-topic="${e.topic ?? ''}" data-basis="${e.basis}" data-detected="${e.detectedAt}" data-text="${eventFilterText(e, v)}">
    <div class="ev-when">${e.sourceAt ? time(e.sourceAt, { withTime: true }) : html`detected ${time(e.detectedAt, { withTime: true })}`}</div>
    <div class="ev-body">
      <div class="ev-meta">
        <span class="ev-kind">${KIND_LABEL[e.kind] ?? e.kind}</span>
        ${e.highlight ? html`<span class="ev-hl">${HIGHLIGHT_LABEL[e.highlight]}</span>` : ''}
        ${outdatedMarker(e)}
        <span class="new-tag" hidden>New</span>
      </div>
      <h3 class="ev-title">${group ? html`<a href="${itemHref(group.id)}">${v.title}</a>` : e.links[0] ? ext(e.links[0].url, v.title) : v.title}</h3>
      ${nowShownNote(v)}
      <p class="ev-impact">${e.impact}</p>
      ${e.correction ? html`<p class="ev-now">Updated ${time(e.correction.at)} · ${e.correction.reason} ${e.correction.originalSource ? ext(e.correction.originalSource, 'Original source') : ''}</p>` : ''}
      <div class="ev-foot">
        <a class="ref" href="#event-${e.id}" data-activity-link="${group?.relevance === 'context' ? '' : e.id}">Permalink</a>
        ${e.links.slice(0, 4).map((l) => html`${ext(l.url, l.label, 'ref')} `)}
        <details class="ev-evidence"><summary>${e.groupedIds ? 'Evidence for ' + e.groupedIds.length + ' changes' : 'Evidence'}</summary>
          ${e.links.length > 4 ? html`<p>${e.links.slice(4).map((l) => html`${ext(l.url, l.label, 'ref')} ` )}</p>` : ''}
          <ul>${v.evidence.map((x) => html`<li>${x}</li>`)}</ul>
          <p class="muted">Source time: ${e.sourceAt ? time(e.sourceAt, { withTime: true }) : 'none (detected by comparing refreshes)'} · Detected: ${time(e.detectedAt, { withTime: true })} · ${e.basis === 'backfill' ? 'Backfilled from source history' : 'Observed between refreshes'}</p>
        </details>
      </div>
    </div>
    <span class="vh">${at}</span>
  </li>`;
}

export function changesPage(d: SiteData, events: VisibleEvent[], n = 1): SafeHtml {
  const { start, end, pages } = pageFor(n, events.length);
  const pager = html`<nav class="activity-pages" aria-label="Activity pages">
    ${n > 1 ? html`<a href="${u(activityPath(n - 1))}">← Newer</a>` : ''}
    <span>Page ${n} of ${pages}</span>
    ${n < pages ? html`<a href="${u(activityPath(n + 1))}">Older →</a>` : ''}
  </nav>`;
  const topics = d.topics.filter((t) => events.some((e) => e.topic === t.id));
  const counts = (pred: (e: ChangeEvent) => boolean) => events.filter(pred).length;
  return html`
<div class="page-head">
  <h1>Changes</h1>
  <p class="lede">Follow wallet changes, network upgrades and community reports. Related updates are grouped together.</p>
  <p class="muted">History covers up to ${HISTORY_DAYS} days or the latest ${MAX_EVENTS.toLocaleString('en-US')} individual records, whichever is shorter.
    <a href="${u('data/events.json')}">Individual records</a> · <a href="${u('data/corrections.json')}">Withdrawn entries</a>.</p>
  <details class="fine"><summary>How to read dates and changes</summary>
    <p>Dates use the source timestamp when available. Backfilled items come from older records. Observed items were detected between refreshes. A discovery date can be later than the change itself.</p>
    <p>We track issues and fixes, QA, releases, build inclusion, feature defaults, dependencies, advisories and reports. Edits to titles, descriptions and unrelated labels are omitted.</p>
  </details>
</div>
${n === 1 ? html`<form class="filters" id="change-filters" role="search" aria-label="Filter changes" hidden>
  <div class="f-field f-grow"><label for="cq">Search changes</label><input id="cq" type="search" placeholder="Filter by text" autocomplete="off"></div>
  <fieldset class="f-field chips-field"><legend>Highlight</legend>
    <label class="chip-toggle"><input type="radio" name="hl" value="" checked> All <span class="mono">${events.length}</span></label>
    ${Object.entries(HIGHLIGHT_LABEL).map(([k, v]) => html`<label class="chip-toggle"><input type="radio" name="hl" value="${k}"> ${v} <span class="mono">${counts((e) => e.highlight === k)}</span></label>`)}
  </fieldset>
  <div class="f-field"><label for="cscope">Scope</label><select id="cscope"><option value="">Everything</option><option value="brave">Brave work &amp; releases</option><option value="upstream">Upstream &amp; advisories</option><option value="community">Community reports</option></select></div>
  <div class="f-field"><label for="ctopic">Topic</label><select id="ctopic"><option value="">All topics</option>${topics.map((t) => html`<option value="${t.id}">${t.name}</option>`)}</select></div>
  <div class="f-field"><label for="cbasis">Basis</label><select id="cbasis"><option value="">Observed and backfilled</option><option value="observed">Observed between refreshes</option><option value="backfill">Backfilled from history</option></select></div>
  <button type="reset" class="btn-reset">Clear filters</button>
</form>
<noscript>Use the page links to browse the activity archive. Filtering requires JavaScript.</noscript>` : html`<p><a href="${u('changes/')}">Search all activity</a></p>`}
<div class="result-bar"><p class="result-count" id="change-count" aria-live="polite" tabindex="-1">${end ? html`${start + 1}–${end} of ` : ''}${events.length} changes</p><span class="new-count" hidden></span></div>
<h2 class="vh">Change feed</h2>
<ol class="feed" id="change-feed">${events.slice(start, end).map((e) => eventCard(e, d))}</ol>
${pager}
<p class="empty" id="change-empty" hidden>No changes match these filters. Clear the search or choose “All”.</p>
${n === 1 ? html`<script type="application/json" id="activity-data">${jsonForScript(events.map((e) => activityEntry(e, d)))}</script>` : ''}
`;
}

/** Each archive page is independently navigable without a network fetch for JS data. */
export function* activityPages(d: SiteData, events: ChangeEvent[]) {
  const feed = visibleEvents(events, d);
  const pages = Math.max(1, Math.ceil(feed.length / PAGE_SIZE));
  for (let n = 1; n <= pages; n++) yield { path: activityPath(n), body: changesPage(d, feed, n), n };
}
