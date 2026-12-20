// Bind a rendered decision to the exact inputs behind it. Collection failure,
// replay time and the age of an unrelated sibling cannot date an individual fact.
import { pointerNames, type BraveVersionsData } from '../ingest/sources/brave-versions.ts';
import { evidenceId, pendingNotesIssue, type ChangelogsData } from '../ingest/sources/changelogs.ts';
import { inclusionAt, type InclusionData } from '../ingest/sources/build-inclusion.ts';
import type { FlagsData } from '../ingest/sources/flags.ts';
import type { GithubItemsData } from '../ingest/sources/github-items.ts';
import type { DocsData } from '../ingest/sources/docs.ts';
import type { ServicesData } from '../ingest/sources/services.ts';
import { expandBuildTargets, isRetainedBuild } from '../lib/desktop-targets.ts';
import type { ChannelVersion, WorkItem } from '../lib/types.ts';
import type { CapabilityRow, Cell, Evidence } from './capabilities.ts';

export interface CellClaim {
  action: string;
  tag: string | null;
  /** Published pointer keys served by this exact version. GitHub fallbacks have none. */
  targets: string[];
  rulesVersion: number;
  reason: string;
  /** Conservative time covering every matching pointer and any required iOS mapping. */
  versionCheckedAt: string | null;
}

export interface FactTimes {
  sourceAt: string | null;
  sourceTimeKind: 'changelog commit' | 'updated' | 'published' | 'HTTP Last-Modified' | 'closed' | 'merged' | 'QA label' | null;
  verifiedAt: string | null;
}

interface Sources {
  current: ChannelVersion[];
  versions: BraveVersionsData | null;
  flags: FlagsData | null;
  changelogs: ChangelogsData | null;
  gi: GithubItemsData | null;
  services: ServicesData | null;
  docs: DocsData | null;
  inclusion: InclusionData | null;
  rulesVersion: number;
}

function time(value?: string | null): string | null {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function oldest(all: (string | null)[]): string | null {
  if (!all.length || all.includes(null)) return null;
  return all.sort()[0];
}

function versionEvidence(cell: Cell, data: Sources, builds: ChannelVersion[]) {
  const cv = data.current.find((v) => v.platform === cell.platform && v.channel === cell.channel);
  if (!cv) return { targets: [], versionCheckedAt: null, tag: null };
  const targets = pointerNames(cell.channel, cell.platform).filter((key) => {
    const raw = cv.detail?.[key];
    if (!raw || cv.notPublishedPointers?.includes(key) || cv.unavailablePointers?.includes(key)) return false;
    return raw === cell.version || (key === 'release-ios-app-store' && cv?.version === cell.version && !!cv.detail?.['ios-release-notes-issue']);
  });
  const tag = builds.find((v) => v.platform === cell.platform && v.channel === cell.channel && v.version === cell.version)?.tag ?? null;
  const times = targets.map((key) => {
    const value = data.versions?.pointers?.[key];
    if (value?.missingSince || Object.hasOwn(cv?.carriedPointers ?? {}, key)) return null;
    return value && value.version === cv?.detail?.[key] ? time(value.readAt) : null;
  });
  // An App Store marketing pointer is not itself the build number.
  if (targets.includes('release-ios-app-store') && cv?.detail?.['ios-release-notes-issue']) {
    const note = data.versions?.iosNotes?.find((v) => v.url === cv.detail?.['ios-release-notes-issue'] && v.build === cell.version && v.marketing === cv.detail?.['release-ios-app-store']);
    const mapping = cv.iosMapping;
    times.push(note && (!mapping || mapping.issue === note.number)
      ? time(mapping ? mapping.checkedAt : note.readAt ?? data.versions?.iosNotesReadAt) : null);
  }
  return { targets, versionCheckedAt: isRetainedBuild(cv, cell.version ?? cv.version) ? null : oldest(times), tag };
}

function itemChecked(item: WorkItem, data: Sources): string | null {
  const verification = data.gi?.verification;
  const retained = verification?.unresolved?.[item.id];
  if (retained) return retained.outcome === 'retained' ? time(retained.lastVerifiedAt) : null;
  if (item.incompleteFields?.length || item.labelsTruncated) return null;
  // Earlier collectors did not distinguish unchanged items from failed rechecks.
  return time(verification?.checkedAt);
}

/** Called on newly derived objects only. Does not mutate source records or change a decision. */
export function attachClaims(rows: CapabilityRow[], data: Sources): void {
  const builds = expandBuildTargets(data.current);
  const byUrl = new Map(Object.values(data.gi?.items ?? {}).map((item) => [item.url, item]));
  const notes = new Map((data.changelogs?.evidence ?? []).map((r) => [r.id, r]));
  function fact(e: Evidence, cell: Cell, tag: string | null): FactTimes {
    const result: FactTimes = { sourceAt: null, sourceTimeKind: null, verifiedAt: null };
    if (!e.url || e.unknown) return result;
    const dated = (kind: FactTimes['sourceTimeKind'], value?: string | null) => {
      result.sourceAt = time(value);
      if (result.sourceAt) result.sourceTimeKind = kind;
    };
    if (e.kind === 'flag' && tag) {
      const flag = data.flags?.snapshots[tag];
      if (flag?.tag === tag && flag.permalink === e.url) result.verifiedAt = time(flag.retrievedAt);
    } else if (e.kind === 'source' && tag) {
      // The check's own record is stamped by the collector. Multiple checks
      // can reference the same file or line, so never infer a time from its URL.
      result.verifiedAt = time(e.verifiedAt);
    } else if (e.kind === 'doc') {
      const page = data.docs?.pages?.find((d) => d.url === e.url && (!e.quote || d.zcashStatements.includes(e.quote)));
      if (page?.dateKind || page?.source === 'support') dated(page.dateKind ?? 'updated', page.updatedAt);
      result.verifiedAt = time(page?.verifiedAt ?? page?.retrievedAt);
    } else if (e.kind === 'release-note' || (e.kind === 'note' && e.version)) {
      const line = data.changelogs?.entries?.find((x) => x.platform === cell.platform && x.version === e.version && x.permalink === e.url && e.text.includes('“' + x.text + '”'));
      if (!line) return result;
      const captured = notes.get(evidenceId(line));
      const file = data.changelogs?.files?.find((f) => f.platform === line.platform && f.file === line.file && f.commitSha === line.commitSha);
      const draft = pendingNotesIssue(line.file) !== null;
      dated(draft ? 'updated' : 'changelog commit', file?.commitDate);
      if (captured && !captured.goneSince) {
        const seen = time(captured.lastSeenAt);
        result.verifiedAt = draft ? oldest([seen, time(data.versions?.iosNotesReadAt)]) : seen;
      }
    } else if (e.kind === 'service' && e.url === data.services?.gate3?.url) {
      result.verifiedAt = time(data.services.gate3.checkedAt);
    } else if (e.kind === 'build') {
      const pr = e.via ? data.gi?.items?.[e.via] : byUrl.get(e.url);
      if (pr?.kind === 'pr') dated('merged', pr.mergedAt);
      const state = e.via ? data.inclusion?.byPr?.[e.via] : null;
      if (state && pr?.mergeCommitSha === state.sha && cell.version && tag) {
        const verdict = inclusionAt(state, cell.version);
        const bound = verdict.included ? state.minIncluded : state.maxExcluded;
        if (bound && verdict.included !== null && (verdict.exact ? bound.tag === tag : verdict.basis.includes(bound.tag))) {
          result.verifiedAt = time(bound.checkedAt);
          if (bound.tag !== tag) e.verifiedTag = bound.tag;
        }
      }
    } else {
      const item = byUrl.get(e.url);
      if (!item) return result;
      if (e.kind === 'not-planned') dated('closed', item.closedAt);
      if (e.kind === 'service') dated('merged', item.mergedAt);
      if (e.kind === 'qa') {
        const labels = item.labels.filter((l) => /^QA Pass/i.test(l) && e.text.endsWith(': ' + l));
        if (labels.length === 1 && !item.timelineTruncated) {
          const entry = item.timeline.filter((x) => x.detail === labels[0] && (x.type === 'labeled' || x.type === 'unlabeled')).sort((a, b) => b.at.localeCompare(a.at))[0];
          if (entry?.type === 'labeled') dated('QA label', entry.at);
        }
      }
      if (e.kind === 'not-planned' || e.kind === 'service' || e.kind === 'qa') result.verifiedAt = itemChecked(item, data);
    }
    return result;
  }
  for (const row of rows) {
    for (const cell of row.cells) {
      cell.claim = { action: row.id, ...versionEvidence(cell, data, builds), rulesVersion: data.rulesVersion, reason: cell.summary };
      for (const e of cell.evidence) Object.assign(e, fact(e, cell, cell.claim.tag));
    }
  }
}
