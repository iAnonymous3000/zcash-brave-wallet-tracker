// Platform changelogs in brave/brave-browser: the authoritative Stable release notes.
// Each file is read at an exact commit so every captured line has a permalink that
// keeps working even if the upstream file later changes.

import type { ChangelogEntry, ChannelVersion, EvidenceRecord, Platform } from '../../lib/types.ts';
import { compareVersions, sha256 } from '../../lib/util.ts';
import type { Collector } from '../framework.ts';
import type { GithubItemsData } from './github-items.ts';
import type { BraveVersionsData } from './brave-versions.ts';
import { changelogHeadings, parseChangelog } from '../parsers.ts';

export const CHANGELOG_FILES: { file: string; platform: Platform; archive: boolean }[] = [
  { file: 'CHANGELOG_DESKTOP.md', platform: 'desktop', archive: false },
  { file: 'CHANGELOG_DESKTOP_ARCHIVE.md', platform: 'desktop', archive: true },
  { file: 'CHANGELOG_ANDROID.md', platform: 'android', archive: false },
  { file: 'CHANGELOG_iOS.md', platform: 'ios', archive: false },
];

export interface ChangelogVersion {
  platform: Platform;
  version: string;
  permalink: string;
}

/** Only a pinned official platform file can supply a historical release. */
export function isIndexedVersion(v: unknown): v is ChangelogVersion {
  if (!v || typeof v !== 'object') return false;
  const row = v as Partial<ChangelogVersion>;
  if (typeof row.version !== 'string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(row.version) || typeof row.permalink !== 'string') return false;
  const m = /^https:\/\/github\.com\/brave\/brave-browser\/blob\/[a-f0-9]{40}\/(CHANGELOG_\w+\.md)#L[1-9]\d{0,8}$/.exec(row.permalink);
  return !!m && CHANGELOG_FILES.some(f => f.file === m[1] && f.platform === row.platform);
}

export interface ChangelogsData {
  files: { file: string; platform: Platform; commitSha: string; commitDate: string | null; latestVersion: string | null; versions: number; entries: number }[];
  /** Entries that mention Zcash vocabulary or reference a tracked item. */
  entries: ChangelogEntry[];
  /** All final Stable headings since this platform's first explicit Zcash/ZEC
   * mention, including builds with no relevant notes. Not a statement of support. */
  versionIndex?: ChangelogVersion[];
  /** Latest Stable version per platform, from the top of each platform's changelog. */
  latestStable: ChannelVersion[];
  /** Append-only evidence archive (never pruned; marked gone when upstream removes the text). */
  evidence: EvidenceRecord[];
}

export const changelogs: Collector<ChangelogsData> = {
  id: 'brave-changelogs',
  name: 'Brave platform changelogs (Desktop, Android, iOS)',
  url: 'https://github.com/brave/brave-browser/blob/master/CHANGELOG_DESKTOP.md',
  schema: 1,
  dependsOn: ['github-items', 'brave-versions'],
  budget: { 'github-core': 10 },
  async collect(ctx, prev) {
    const tracked = new Set(Object.keys(ctx.get<GithubItemsData>('github-items')?.data.items ?? {}));
    const files: ChangelogsData['files'] = [];
    const entries: ChangelogEntry[] = [];
    const presentUpstream = new Set<string>();
    const latestStable: ChannelVersion[] = [];
    const firstMention = new Map<Platform, string>();
    const headings = new Map<string, ChangelogVersion>();
    for (const f of CHANGELOG_FILES) {
      const { data: commits } = await ctx.gh.rest<any[]>(`/repos/brave/brave-browser/commits?path=${encodeURIComponent(f.file)}&per_page=1`);
      const commit = commits[0];
      if (!commit) throw new Error(`no commits found for ${f.file}`);
      const sha: string = commit.sha;
      const { text } = await ctx.http.text(`https://raw.githubusercontent.com/brave/brave-browser/${sha}/${f.file}`, { scope: 'raw.githubusercontent.com' });
      if (!/^#\s*Changelog/m.test(text) && !/^##\s+\[/m.test(text)) throw new Error(`${f.file} does not look like a changelog (format changed?)`);
      const parsed = parseChangelog(text, { platform: f.platform, file: f.file, commitSha: sha, now: ctx.now });
      const versions = changelogHeadings(text, { now: ctx.now });
      if (!versions.length) throw new Error(`${f.file}: no version headings parsed (format changed?)`);
      for (const { version, line } of versions) {
        const key = f.platform + '/' + version;
        const row = { version, platform: f.platform, permalink: `https://github.com/brave/brave-browser/blob/${sha}/${f.file}#L${line}` };
        if (isIndexedVersion(row) && (!headings.has(key) || !f.archive)) headings.set(key, row);
      }
      const latestVersion = versions[0].version;
      files.push({ file: f.file, platform: f.platform, commitSha: sha, commitDate: commit.commit?.committer?.date ?? null, latestVersion, versions: versions.length, entries: parsed.length });
      if (!f.archive) {
        latestStable.push({
          channel: 'release',
          platform: f.platform,
          version: latestVersion,
          tag: `v${latestVersion}`,
          publishedAt: null,
          basis: `top entry of ${f.file} at ${sha.slice(0, 8)}`,
          url: `https://github.com/brave/brave-browser/blob/${sha}/${f.file}`,
        });
      }
      for (const e of parsed) {
        presentUpstream.add(evidenceId(e));
        if (e.zcashRelated || e.issueRefs.some((r) => tracked.has(r))) entries.push(e);
        if (/\b(?:z\s?cash|zec)\b/i.test(e.text)) {
          const earliest = firstMention.get(e.platform);
          if (!earliest || compareVersions(e.version, earliest) < 0) firstMention.set(e.platform, e.version);
        }
      }
    }
    // Compute the floor across active and archive files before looking at any
    // draft issue. A heading without an NU bullet can identify a build only.
    const versionIndex = [...headings.values()].filter(({ platform, version }) => {
      const earliest = firstMention.get(platform);
      return earliest && compareVersions(version, earliest) >= 0;
    });
    // iOS release notes that are published in Brave's release-notes issue before reaching CHANGELOG_iOS.md.
    // Anyone can open an issue with that title, so each body is read on its own: one that cannot be read
    // is skipped and named, and what earlier runs read from it is kept as it was (neither refreshed nor
    // marked gone), instead of failing the whole source.
    const iosTop = latestStable.find((l) => l.platform === 'ios')?.version ?? '0';
    const limitations: string[] = [];
    /** Pending-note files not read this run: their earlier entries, files row and evidence are kept unchanged. */
    const unread = new Set<string>();
    for (const n of ctx.get<BraveVersionsData>('brave-versions')?.data.iosNotes ?? []) {
      if (!n.build || compareVersions(n.build, iosTop) <= 0) continue;
      const file = pendingIosNotesFile(n.number);
      let parsed: ChangelogEntry[];
      try {
        parsed = parseChangelog(n.body, { platform: 'ios', file, commitSha: 'issue' }).map((e) => ({ ...e, permalink: n.url }));
      } catch (err) {
        unread.add(file);
        const keptEntries = (prev?.entries ?? []).filter((e) => e.file === file);
        const keptRow = prev?.files?.find((r) => r.file === file);
        entries.push(...keptEntries);
        if (keptRow) files.push(keptRow);
        const kept = keptRow ? `keeping what an earlier run read from it (${keptEntries.length} captured line(s))` : 'nothing was read from it in an earlier run';
        limitations.push(`iOS release-notes issue #${n.number} (${n.url}) could not be read and was skipped this run: ${errText(err)}; ${kept}`);
        continue;
      }
      for (const e of parsed) {
        presentUpstream.add(evidenceId(e));
        if (e.zcashRelated || e.issueRefs.some((r) => tracked.has(r))) entries.push(e);
      }
      files.push({ file, platform: 'ios', commitSha: 'issue', commitDate: n.updatedAt, latestVersion: n.build, versions: 1, entries: parsed.length });
    }
    // Evidence of an unread note is set aside and kept as it was: not seen this run, and not known to be gone.
    const prevEvidence = prev?.evidence ?? [];
    const isKept = (r: EvidenceRecord) => r.kind === 'changelog' && unread.has(r.source);
    const keptEvidence = prevEvidence.filter(isKept);
    const merged = mergeEvidence(prevEvidence.filter((r) => !isKept(r)), entries.filter((e) => !unread.has(e.file)), ctx.now, presentUpstream);
    const evidence = [...merged, ...keptEvidence.map((r) => ({ ...r }))].sort(byFirstSeen);
    const data = { files, entries, versionIndex, latestStable, evidence };
    if (!unread.size) return { data, itemCount: entries.length };
    // staleSince is left unset on purpose: kept pending-note lines can come from an outsider's issue (benign when
    // first read, then edited to be unreadable, with a build that stays above iosTop), and marking the source
    // stale for them would turn every run into a failure again. The run is partial and says what was skipped.
    return { data, itemCount: entries.length, partial: true, limitations };
  },
};

/** Name under which lines of a pending iOS release-notes issue are recorded (entries, files and evidence). */
export function pendingIosNotesFile(issue: number): string {
  return `pending iOS release notes (draft issue #${issue})`;
}

/** The brave-browser issue number behind a pendingIosNotesFile() name; null for a changelog file. */
export function pendingNotesIssue(file: string): number | null {
  const m = /^pending iOS release notes \(draft issue #(\d+)\)$/.exec(file);
  return m ? Number(m[1]) : null;
}

/** How a release line's source is described where it is shown: a release-notes issue is named as one. */
export function notesIssueClause(issue: number): string {
  return `Brave’s iOS release-notes issue brave-browser#${issue}, not yet merged into CHANGELOG_iOS.md (its lines may still change)`;
}

type Capture = Pick<EvidenceRecord, 'kind' | 'platform' | 'version' | 'text' | 'permalink' | 'source' | 'goneSince'> & Partial<Pick<EvidenceRecord, 'firstSeenAt'>>;
export type EarlierCapture = { reason: 'promotion' | 'extraction' | 'replacement' | 'duplicate'; permalink: string; text: string };
const draftCapture = (e: Capture) => e.kind === 'release-notes' || pendingNotesIssue(e.source) !== null;

/**
 * One current reading per release line. Keep the archive intact, including obsolete extraction
 * results. Identity across changed wording requires an immutable line anchor or a unique issue
 * reference with a simultaneous disappearance and replacement. A shared issue alone isn't enough.
 */
export function releaseLineage<T extends Capture>(evidence: readonly T[]): { record: T; earlier: EarlierCapture[] }[] {
  const releases = new Map<string, T[]>();
  for (const e of evidence) {
    if (!e.platform || !e.version || (e.kind !== 'changelog' && e.kind !== 'release-notes')) continue;
    const key = `${e.platform}@${e.version}`;
    if (!releases.has(key)) releases.set(key, []);
    releases.get(key)!.push(e);
  }
  const result: { record: T; earlier: EarlierCapture[] }[] = [];
  const refs = (e: Capture) => (e.text.match(/#\d{4,6}\b/g) ?? []).sort().join(',');
  for (const rows of releases.values()) {
    const byText = new Map<string, T>();
    const earlier = new Map<T, EarlierCapture[]>();
    const remember = (winner: T, prior: T, reason: EarlierCapture['reason']) => {
      const history = earlier.get(winner) ?? [];
      history.push({ permalink: prior.permalink, text: prior.text, reason }, ...(earlier.get(prior) ?? []));
      earlier.set(winner, history);
    };
    // Keep source order between distinct lines, resolve competing readings deterministically.
    const rank = (e: T) => Number(Boolean(e.goneSince)) * 2 + Number(draftCapture(e));
    for (const e of rows) {
      const old = byText.get(e.text);
      if (!old) { byText.set(e.text, e); continue; }
      const [winner, prior] = (rank(e) - rank(old) || e.permalink.localeCompare(old.permalink)) < 0 ? [e, old] : [old, e];
      byText.set(e.text, winner);
      remember(winner, prior, draftCapture(prior) && !draftCapture(winner) ? 'promotion' : 'duplicate');
    }
    const lines = [...byText.values()];
    const active = lines.filter((e) => !e.goneSince);
    for (const prior of lines.filter((e) => e.goneSince)) {
      // Older parsers stripped punctuation such as the '>' from an arrow in the *same* source.
      const pinned = /\/blob\/[\da-f]{40}\/[^#]+#L\d+$/i.test(prior.permalink);
      const sameLine = pinned ? active.filter((e) => e.permalink === prior.permalink) : [];
      if (sameLine.length === 1) {
        remember(sameLine[0], prior, 'extraction');
        byText.delete(prior.text);
        continue;
      }
      const issues = refs(prior);
      if (!issues) continue;
      const matching = lines.filter((e) => refs(e) === issues);
      const current = matching.find((e) => !e.goneSince);
      if (matching.length === 2 && current && current.firstSeenAt === prior.goneSince) {
        remember(current, prior, 'replacement');
        byText.delete(prior.text);
      }
    }
    for (const record of byText.values()) result.push({ record, earlier: earlier.get(record) ?? [] });
  }
  return result;
}

export function resolvedReleaseEvidence<T extends Capture>(evidence: readonly T[]): T[] {
  return releaseLineage(evidence).map(({ record }) => record);
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

const byFirstSeen = (a: EvidenceRecord, b: EvidenceRecord) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.id.localeCompare(b.id);

export function evidenceId(e: { file: string; version: string; text: string }): string {
  return sha256(`${e.file}|${e.version}|${e.text}`).slice(0, 20);
}

/** Append-only merge: new lines are added, unchanged lines refresh lastSeenAt, vanished lines are kept and marked gone. */
export function mergeEvidence(prev: EvidenceRecord[], entries: ChangelogEntry[], now: string, presentUpstream?: Set<string>): EvidenceRecord[] {
  const byId = new Map(prev.map((r) => [r.id, { ...r }]));
  const seen = new Set<string>();
  for (const e of entries) {
    const id = evidenceId(e);
    seen.add(id);
    const existing = byId.get(id);
    if (existing) {
      existing.lastSeenAt = now;
      existing.goneSince = null;
    } else {
      byId.set(id, { id, kind: 'changelog', source: e.file, platform: e.platform, version: e.version, text: e.text, permalink: e.permalink, firstSeenAt: now, lastSeenAt: now, goneSince: null });
    }
  }
  for (const r of byId.values()) {
    if (r.kind !== 'changelog') continue;
    // "Gone" means the line no longer exists anywhere in the upstream file, not merely that it is no longer tracked.
    const stillUpstream = presentUpstream ? presentUpstream.has(r.id) : seen.has(r.id);
    if (stillUpstream) {
      r.goneSince = null;
      if (presentUpstream?.has(r.id)) r.lastSeenAt = now;
    } else if (!r.goneSince) r.goneSince = now;
  }
  return [...byId.values()].sort(byFirstSeen);
}
