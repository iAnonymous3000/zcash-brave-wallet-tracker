// Capture the evidence at the time a status was published. A feature page today
// cannot stand in for either side of an earlier transition.
import { ACTIVITY_PROVENANCE } from '../../config/activity-provenance.ts';
import { SITE } from '../../config/tracker.ts';
import type { CapabilityChange, CapabilityEvidence, ChangeEvent, ChannelVersion } from '../lib/types.ts';
import type { CapabilityRow } from './capabilities.ts';
import type { Snapshot } from './changes.ts';

export function captureEvidence(rows: CapabilityRow[], channels: ChannelVersion[]): Record<string, Record<string, CapabilityEvidence>> {
  return Object.fromEntries(rows.map((row) => [row.id, Object.fromEntries(row.cells.map((cell) => {
    const selected = channels.find((v) => v.platform === cell.platform && v.channel === cell.channel);
    const basis = selected?.detail?.['ios-release-notes-issue'];
    const links = new Map<string, string>();
    if (basis) links.set(basis, 'build evidence');
    // If a prerequisite limited the status, its evidence is decisive.
    const limit = rows.find((r) => r.id === cell.limitedBy)?.cells.find((c) => c.platform === cell.platform && c.channel === cell.channel);
    const evidence = [...(limit?.evidence ?? []), ...cell.evidence];
    for (const item of evidence) {
      if (item.url && !links.has(item.url)) links.set(item.url, item.kind);
    }
    const record: CapabilityEvidence = {
      status: cell.status,
      version: cell.version,
      tag: selected?.tag ?? null,
      reason: cell.summary,
      links: [...links].map(([url, label]) => ({ label, url })),
    };
    return [`${cell.platform}/${cell.channel}`, record];
  }))]));
}

function source(before: CapabilityEvidence, after: CapabilityEvidence): CapabilityChange['source'] {
  if (!before.tag && after.tag && before.version && before.status === 'not-verified') return 'build-resolved';
  if (before.tag && !after.tag && after.version && after.status === 'not-verified') return 'build-unresolved';
  if (before.version !== after.version) return 'version-change';
  return 'evidence-change';
}

const unavailable = 'Historical source evidence was not recorded for this status.';

export function captureChange(id: string, target: string, prev: Snapshot, current: Snapshot): CapabilityChange {
  const at = (snapshot: Snapshot) => {
    const status = snapshot.capabilities[id][target];
    const proof = snapshot.capabilityEvidence?.[id]?.[target];
    return {
      ...(proof?.status === status ? proof : { version: null, tag: null, links: [], status, reason: unavailable }),
      capturedAt: snapshot.at, rulesVersion: snapshot.rulesVersion ?? null,
    };
  };
  const before = at(prev);
  const after = at(current);
  return { id, source: source(before, after), before, after };
}

export function captureServiceChange(prev: Snapshot, current: Snapshot): CapabilityChange {
  const at = (snapshot: Snapshot) => {
    const url = snapshot.services?.gate3Url;
    return {
      status: snapshot.services?.gate3ZcashDisabled ? 'disabled' : 'not-disabled',
      version: null,
      tag: null,
      reason: url ? 'Public gate3 routing configuration. Deployed behavior is unknown.' : unavailable,
      links: url ? [{ label: 'gate3 constants', url }] : [],
      capturedAt: snapshot.at,
      rulesVersion: snapshot.rulesVersion ?? null,
    };
  };
  return { id: 'gate3-zcash-swaps', source: 'service', before: at(prev), after: at(current) };
}

/** Keep archived proof and page wording in sync. Metadata is also machine-readable. */
export function proofFields(capability: CapabilityChange, firstLine: string) {
  const links: ChangeEvent['links'] = [];
  const evidence = [firstLine];
  for (const [side, point] of [['Before', capability.before], ['After', capability.after]] as const) {
    const build = capability.source === 'service' ? '' : point.tag ? ` · ${point.tag}` : point.version ? ` · ${point.version} (build unknown)` : ' · build unknown';
    const rules = point.rulesVersion == null ? '' : ` · rules v${point.rulesVersion}`;
    const missing = !point.links.length && point.reason !== unavailable ? ' No source link was recorded.' : '';
    evidence.push(`${side} · ${point.capturedAt}${build}${rules} · ${point.status}. ${point.reason}${missing}`);
    for (const link of point.links) links.push({ label: `${side} · ${link.label}`, url: link.url });
  }
  return { capability, links, evidence };
}

/** Add only verified archival references to pre-v18 history. Never use a live
 * feature page as an explanation of what was true at a previous refresh. */
export function recoverProof(e: ChangeEvent): ChangeEvent {
  // ZIP 259 was still prospective on the observation date. Avoid presenting
  // this one-time height announcement as today's next network upgrade.
  if (e.kind === 'upstream-release' && e.id === '20636a091dd46071' && e.detectedAt === '2026-10-21T23:21:46.760Z') {
    return {
      ...e,
      title: 'ZIP 259 · NU7 mainnet height recorded as 3,543,405',
      impact: 'On October 21, 2026 the tracker observed a proposed NU7 height in ZIP 259. This records the announcement, separate from activation.',
    };
  }
  if (e.kind !== 'capability-changed' || e.capability) return e;
  const pair = ACTIVITY_PROVENANCE[e.detectedAt];
  if (!pair || !e.evidence[0]) return e;
  const service = pair.gate3?.id === e.id ? pair.gate3 : null;
  const cell = Object.hasOwn(pair.cells, e.id) ? pair.cells[e.id] : null;
  if (!cell && !service) return e;
  const [id, oldVersion, newVersion] = cell ?? ['gate3-zcash-swaps', null, null];
  const [from, to] = service ? ['disabled', 'not-disabled'] : e.evidence[0].split(' → ');
  if (!from || !to) return e;
  const point = (side: 'before' | 'after', version: string | null, status: string) => {
    const rev = pair[side];
    const links = [{ label: 'archived snapshot', url: `${SITE.repoUrl}/blob/${rev}/data/derived/snapshot.json` }];
    const issue = side === 'before' ? pair.beforeIssue : pair.afterIssue;
    if (issue && e.platforms[0] === 'ios' && e.channel === 'release') links.push({ label: 'build evidence', url: `https://github.com/brave/brave-browser/issues/${issue}` });
    if (pair.gate3) links.push({ label: 'gate3 constants', url: pair.gate3[side] });
    return {
      version, status, links,
      tag: version?.split('.').length === 3 ? `v${version}` : null,
      reason: service ? 'Public gate3 configuration.' : `Recorded under ${id} in the archived capability matrix.`,
      capturedAt: side === 'before' ? pair.recorded : e.detectedAt, rulesVersion: pair.rules,
    };
  };
  const before = point('before', oldVersion, from);
  const after = point('after', newVersion, to);
  const capability: CapabilityChange = { id, source: service ? 'service' : source(before, after), before, after };
  return {
    ...e,
    ...proofFields(capability, e.evidence[0]),
    impact: service ? 'The public gate3 configuration changed. Deployment is unverified.' : 'The tracker recorded a different status between these two snapshots. This alone does not establish a product change.',
  };
}
