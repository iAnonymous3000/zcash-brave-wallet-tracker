// Display groups preserve the ids and evidence of individual ledger entries.
// Work pages and data/events.json remain the ungrouped historical record.
import type { SiteData } from '../derive/index.ts';
import type { ChangeEvent } from '../lib/types.ts';
import { CHANNEL_NAME, PLATFORM_NAME, featureHref } from './components.ts';
import { eventView, shownCapabilities } from './view.ts';

export type VisibleEvent = ChangeEvent & { groupedIds?: string[] };

function buildOf(e: ChangeEvent) {
  if (e.kind !== 'in-build') return null;
  if (e.build) return e.build;
  // Before rules v18 this metadata existed only in these templates.
  const pr = /^The merged code \((brave-core#\d+)\)/.exec(e.impact);
  const version = /^In (?:Desktop|Android|iOS) (?:Release|Beta|Nightly) (\d+\.\d+\.\d+):/.exec(e.title);
  return pr && version ? { via: 'brave/' + pr[1], version: version[1] } : null;
}

function bundleKey(e: ChangeEvent): string | null {
  const key = [e.detectedAt, e.platforms[0], e.channel, e.basis];
  const change = e.capability;
  if (change?.source === 'build-resolved' || change?.source === 'build-unresolved') {
    return [...key, change.source, change.before.version, change.after.version].join('|');
  }
  const build = buildOf(e);
  if (build) return [...key, build.via, build.version, e.highlight, e.topic].join('|');
  return null;
}

function bundle(group: ChangeEvent[], data: SiteData): VisibleEvent {
  const first = group[0];
  if (group.length === 1) return first;
  const build = buildOf(first);
  const location = `${PLATFORM_NAME[first.platforms[0]]} ${CHANNEL_NAME[first.channel!]}`;
  const changes = first.capability;
  const resolved = changes?.source === 'build-resolved';
  const version = changes?.after.version;
  const label = build
    ? `${location} ${build.version} · ${build.via.replace(/^brave\//, '')} covers ${group.length} tracked issues`
    : `${location} · ${resolved ? 'Build identified' : 'Build not yet identified'} for ${version}`;
  const evidence: string[] = [];
  const links = new Map<string, ChangeEvent['links'][number]>();
  // The whole group shares the PR, but no one issue represents its siblings.
  // Use the PR itself as the heading link and retain each issue below.
  const pr = build && data.items?.[build.via];
  if (pr?.url) links.set(pr.url, { label: pr.id.replace(/^brave\//, ''), url: pr.url });
  const rows = build ? [] : shownCapabilities(data);
  for (const e of group) {
    for (const link of e.links) links.set(link.label + '|' + link.url, link);
    const view = eventView(e, rows, featureHref);
    const current = view.nowShown ? ` (now ${view.nowShown.label})` : '';
    evidence.push(`${view.title}${current} · ${e.id}`, ...view.evidence.slice(build ? 0 : 1));
  }
  return {
    ...first,
    groupedIds: group.map((e) => e.id),
    capability: undefined,
    title: label,
    impact: build ? 'These issues share a single merged change in this reference build. Check each issue for platform details.'
      : `One change in build evidence updated ${group.length} feature assessments. The underlying wallet features may be unchanged.`,
    itemIds: [],
    links: [...links.values()], evidence,
    rulesOutdated: group.some((e) => e.rulesOutdated),
  };
}

export function visibleEvents(events: ChangeEvent[], d: SiteData): VisibleEvent[] {
  const context = new Set(d.groups.filter((g) => g.relevance === 'context').map((g) => g.lead));
  const bundles = new Map<string, ChangeEvent[]>();
  const groups: ChangeEvent[][] = [];
  for (const event of events) {
    // An independently sourced release or report can cite a context-only issue.
    if (!['released', 'community-report'].includes(event.kind) && event.itemIds.length && event.itemIds.every((id) => context.has(id))) continue;
    const key = bundleKey(event);
    const existing = key && bundles.get(key);
    if (existing) existing.push(event);
    else {
      const group = [event];
      groups.push(group);
      if (key) bundles.set(key, group);
    }
  }
  return groups.map((group) => bundle(group, d));
}
