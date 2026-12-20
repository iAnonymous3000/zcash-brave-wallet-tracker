// Current public version per platform and channel from versions.brave.com,
// Brave's official "currently published versions" pointers.
//
// A pointer that cannot be read keeps its last good value (with the time it was read) for at most
// MAX_POINTER_CARRY_MS and the source is reported partial; older values are dropped, so a retired
// pointer cannot pin a platform to a stale build. A pointer that answers "not published" (403/404)
// never lowers the desktop version while other desktop OS pointers are readable. A desktop version
// is only described as common to every desktop OS when every OS pointer was read in this run.

import type { Channel, ChannelVersion, Platform } from '../../lib/types.ts';
import { compareVersions } from '../../lib/util.ts';
import { DESKTOP_OS } from '../../lib/desktop-targets.ts';
import type { Collector } from '../framework.ts';
import type { ReleasesData } from './releases.ts';

/** Pointer file names per (channel, platform). Android public = Google Play; iOS release public = App Store marketing version. */
export function pointerNames(channel: Channel, platform: Platform): string[] {
  if (platform === 'desktop') return DESKTOP_OS.map((os) => `${channel}-${os}`);
  if (platform === 'android') return [`${channel}-android-google-play`];
  return [channel === 'release' ? 'release-ios-app-store' : `${channel}-ios`];
}

/** Newest Release-named GitHub release with iOS assets in the marketing line (e.g. "1.96" -> v1.96.62). */
export function inferBuild(rel: ReleasesData | null, marketing: string, channel: Channel): { inferredTag: string | null; inferredBasis: string | null } {
  const line = marketing.split('.').slice(0, 2).join('.');
  const cands = (rel?.releases ?? []).filter((r) => r.channel === channel && r.tag === 'v' + r.version && r.version.startsWith(`${line}.`) && r.walletPlatforms?.includes('ios')).sort((a, b) => compareVersions(b.version, a.version));
  if (!cands.length) return { inferredTag: null, inferredBasis: null };
  return { inferredTag: cands[0].tag, inferredBasis: `newest ${line}.x Release on GitHub with iOS assets (${cands.length} candidate build${cands.length > 1 ? 's' : ''}); Brave does not publish which build the App Store ${marketing} is` };
}

export interface IosNotes {
  number: number;
  url: string;
  title: string;
  marketing: string;
  /** Last successful read of this issue, even when the search was partial. */
  readAt?: string | null;
  build: string | null;
  updatedAt: string | null;
  body: string;
  /**
   * Provenance, recorded when the note was read; only notes from a trusted author (see `authorTrust`) are stored.
   * `authorAssociation`: GitHub's `author_association` for the issue author (null when absent or malformed).
   * `authorId`: the author's numeric GitHub user id (immutable, unlike the login). `authorLogin`: display only.
   * All three are absent only on notes stored before provenance was recorded (see `LEGACY_IOS_NOTE_AUTHORS`).
   */
  authorAssociation?: string | null;
  authorId?: number | null;
  authorLogin?: string | null;
}

/** GitHub author associations of people who own or can write to brave/brave-browser. */
export const TRUSTED_AUTHOR_ASSOCIATIONS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * Numeric GitHub user ids (immutable, unlike logins) of the people who write Brave's iOS release notes, trusted even
 * though GitHub reports them to this tracker as CONTRIBUTOR (org membership that is not public is not visible to it).
 * Policy list kept by hand: an issue by anyone else (and not an owner, member or collaborator) is ignored and named
 * in a limitation with its author's id, so a new release-notes author shows up there and can be added here.
 * - 17885425 (Uni-verse): opened all 36 "Release Notes for iOS Release" issues in brave/brave-browser and authored 29
 *   of the last 30 commits to brave-browser's CHANGELOG_iOS.md (merged by Brave); checked on 2026-10-08.
 */
export const TRUSTED_IOS_NOTES_AUTHOR_IDS: ReadonlySet<number> = new Set([17885425]);

/**
 * Notes stored before provenance was recorded carry no author: their issue numbers, with the author id each was
 * verified to have on 2026-10-08 through the GitHub API (an issue's author never changes). Only these legacy notes
 * may stand in for an issue a run could not re-read; any other note without provenance is not used.
 */
export const LEGACY_IOS_NOTE_AUTHORS: ReadonlyMap<number, number> = new Map(
  [59793, 59758, 59011, 58174, 57652, 56749, 56298, 55757, 54941, 53984, 53487, 52362, 51442, 50926, 50237, 49811, 49455, 48323, 47114, 46888, 46130, 45383, 44724, 43960, 43403, 42712, 42214, 41772, 41109, 41013, 39765].map((n) => [n, 17885425]),
);

/** Whether an issue's `author_association` is a trusted one. A missing or unexpected value is untrusted. */
export function trustedAssociation(association: unknown): association is string {
  return typeof association === 'string' && TRUSTED_AUTHOR_ASSOCIATIONS.has(association);
}

/** Whether a GitHub user id is a listed Brave iOS release-notes author. Only a numeric id counts (never a login). */
export function trustedAuthorId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && TRUSTED_IOS_NOTES_AUTHOR_IDS.has(id);
}

/** Why an issue author is trusted (their association, else their listed user id), or null when they are not. */
export function authorTrust(association: unknown, authorId: unknown): 'association' | 'author-id' | null {
  if (trustedAssociation(association)) return 'association';
  if (trustedAuthorId(authorId)) return 'author-id';
  return null;
}

const hasProvenance = (n: IosNotes) => n.authorAssociation !== undefined || n.authorId !== undefined;

/**
 * Whether a stored note came from a trusted issue, so it may map a build or stand in for an issue this run could not
 * re-read: its recorded author is trusted now, or it predates provenance and its issue is a verified legacy one whose
 * author is trusted now. Anything else (an untrusted or missing author, a malformed note) is not kept.
 */
export function keepableNote(n: IosNotes): boolean {
  if (!n || typeof n !== 'object') return false;
  if (hasProvenance(n)) return authorTrust(n.authorAssociation, n.authorId) !== null;
  return Number.isSafeInteger(n.number) && trustedAuthorId(LEGACY_IOS_NOTE_AUTHORS.get(n.number));
}

/** How a kept note's author was established, for the iOS Release basis. */
function provenanceText(n: IosNotes): string {
  if (trustedAssociation(n.authorAssociation)) return `, opened by a brave/brave-browser ${n.authorAssociation.toLowerCase()}`;
  const id = trustedAuthorId(n.authorId) ? n.authorId : hasProvenance(n) ? null : LEGACY_IOS_NOTE_AUTHORS.get(n.number);
  if (!trustedAuthorId(id)) return '';
  return `, opened by GitHub user id ${id}${n.authorLogin ? ` (${n.authorLogin})` : ''}, a listed Brave iOS release-notes author`;
}

const MAX_IGNORED_LISTED = 25;
const MAX_IGNORED_AUTHORS = 10;

interface IgnoredIssue {
  number: number;
  association: string;
  authorId: number | null;
  authorLogin: string | null;
}

/** Limitation naming the release-notes issues ignored because their author is not trusted, with the authors' user ids. */
function ignoredIssuesNote(ignored: IgnoredIssue[]): string {
  const listed = ignored.slice(0, MAX_IGNORED_LISTED);
  const byAssociation = new Map<string, number[]>();
  for (const x of listed) byAssociation.set(x.association, [...(byAssociation.get(x.association) ?? []), x.number]);
  const groups = [...byAssociation].map(([a, ns]) => `${a}: ${ns.map((n) => `#${n}`).join(', ')}`).join('; ');
  const more = ignored.length > listed.length ? `; and ${ignored.length - listed.length} more` : '';
  const authors = new Map<string, string>();
  for (const x of ignored) {
    const key = x.authorId === null ? 'not reported' : String(x.authorId);
    if (!authors.has(key)) authors.set(key, x.authorId === null ? 'not reported' : `${x.authorId}${x.authorLogin ? ` (${x.authorLogin})` : ''}`);
  }
  const authorList = [...authors.values()];
  const authorText = `${authorList.slice(0, MAX_IGNORED_AUTHORS).join(', ')}${authorList.length > MAX_IGNORED_AUTHORS ? `, and ${authorList.length - MAX_IGNORED_AUTHORS} more` : ''}`;
  return `ignored ${ignored.length} iOS release-notes issue(s) whose author is neither a brave/brave-browser owner, member or collaborator nor a listed Brave iOS release-notes author (author_association ${groups}${more}; author GitHub user id(s): ${authorText}); their build mappings and notes were not used`;
}

export interface BraveVersionsData {
  current: ChannelVersion[];
  /** Pointers that could not be read in the latest run (with the HTTP status or error). */
  missing: string[];
  /** Brave's "Release Notes for iOS Release X.Y" issues: map App Store versions to builds; their bullets are iOS release notes. */
  iosNotes?: IosNotes[];
  /**
   * Last good value of every pointer with the time it was read, so a pointer outage keeps its earlier value.
   * `missingSince`: first run in which a carried pointer could not be read (bounds the carry when `readAt` is unknown).
   */
  pointers?: Record<string, PointerValue>;
  /** When the iOS release-notes issues were last read completely. */
  iosNotesReadAt?: string | null;
}

/** Parse "Release Notes for iOS Release 1.96 [Changelog]" + body "## [1.96.62](...)". */
export function parseIosNotesIssue(title: string, body: string): { marketing: string | null; build: string | null } {
  const marketing = title.trim().match(/^Release Notes for iOS Release\s+(\d+\.\d+(?:\.(?:\d+|x))?)(?:\s+\[changelog\])?$/i)?.[1] ?? null;
  const headings = body.split(/\r?\n/).filter(line => /^##[ \t]+/.test(line));
  const heading = headings.length === 1 ? headings[0].trim() : '';
  const linked = /^##[ \t]+\[(\d+\.\d+\.\d+)\]\(https:\/\/github\.com\/brave\/brave-browser\/releases\/tag\/v\1\)$/.exec(heading);
  // Early notes sometimes put the same-line App Store version in parentheses.
  const legacy = /^##[ \t]+(\d+\.\d+\.\d+) \((\d+\.\d+)\.\d+\)$/.exec(heading);
  const legacyBuild = legacy && legacy[1] === marketing && marketing.startsWith(legacy[2] + '.') ? legacy[1] : null;
  const build = linked?.[1] ?? legacyBuild ?? /^##[ \t]+(\d+\.\d+\.\d+)$/.exec(heading)?.[1];
  // App Store patch numbers can differ from Brave's internal build number.
  return { marketing, build: marketing && build && build.startsWith(marketing.split('.').slice(0, 2).join('.') + '.') ? build : null };
}

export interface PointerValue {
  version: string;
  readAt: string | null;
  missingSince?: string | null;
}

const VERSION_RE = /^\d{1,5}\.\d{1,5}(\.\d{1,5})?$/;
const CHANNELS: Channel[] = ['release', 'beta', 'nightly'];
const PLATFORMS: Platform[] = ['desktop', 'android', 'ios'];
const ALL_POINTERS = new Set(CHANNELS.flatMap((c) => PLATFORMS.flatMap((p) => pointerNames(c, p))));
/** How long an unreadable pointer keeps its last good value (measured from that read, or from the first failed run when the read time is unknown). */
export const MAX_POINTER_CARRY_MS = 30 * 86_400_000;
/** HTTP statuses with which versions.brave.com says a pointer is not published (S3/CloudFront answer 403 for a missing object). */
const NOT_PUBLISHED = new Set([403, 404]);

/** Whether a carried pointer value is too old to stand in for the current one. */
export function carryExpired(v: PointerValue, now: string): boolean {
  const since = v.readAt ?? v.missingSince ?? null;
  if (!since) return false; // first failed run: missingSince is set now
  const age = Date.parse(now) - Date.parse(since);
  return Number.isFinite(age) && age > MAX_POINTER_CARRY_MS;
}

/** Last good pointer values from earlier data: the `pointers` map, else per-record `detail` (legacy data). */
export function lastGoodPointers(prev: Partial<BraveVersionsData> | null, prevReadAt: string | null): Record<string, PointerValue> {
  const out: Record<string, PointerValue> = {};
  for (const [k, v] of Object.entries(prev?.pointers ?? {})) {
    if (ALL_POINTERS.has(k) && v && typeof v.version === 'string' && VERSION_RE.test(v.version)) out[k] = { version: v.version, readAt: v.readAt ?? null, ...(v.missingSince ? { missingSince: v.missingSince } : {}) };
  }
  const records = Array.isArray(prev?.current) ? prev!.current : [];
  for (const c of records) {
    for (const [k, v] of Object.entries(c?.detail ?? {})) {
      if (out[k] || !ALL_POINTERS.has(k) || typeof v !== 'string' || !VERSION_RE.test(v)) continue;
      out[k] = { version: v, readAt: c.carriedPointers && k in c.carriedPointers ? c.carriedPointers[k] : prevReadAt };
    }
  }
  // Legacy records without per-pointer detail: a single-pointer platform's version is that pointer's value
  // (not for iOS Release, whose stored version may already be the mapped build rather than the marketing version).
  for (const c of records) {
    if (!c || c.detail || c.platform === 'all' || c.platform === 'desktop' || (c.platform === 'ios' && c.channel === 'release')) continue;
    const names = pointerNames(c.channel, c.platform);
    if (names.length === 1 && !out[names[0]] && typeof c.version === 'string' && VERSION_RE.test(c.version)) out[names[0]] = { version: c.version, readAt: prevReadAt };
  }
  return out;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 100);

function readTimes(times: (string | null)[]): string {
  const known = [...new Set(times.filter((t): t is string => Boolean(t)))].sort();
  if (!known.length) return 'in an earlier run';
  return known.length === 1 ? `at ${known[0]}` : `between ${known[0]} and ${known[known.length - 1]}`;
}

export const braveVersions: Collector<BraveVersionsData> = {
  id: 'brave-versions',
  name: 'versions.brave.com current version pointers',
  url: 'https://versions.brave.com/',
  schema: 1,
  dependsOn: ['brave-releases'],
  async collect(ctx, prev) {
    // Read time of the previous data, for legacy records that do not carry per-pointer times.
    const ownPrev = ctx.get<BraveVersionsData>('brave-versions');
    const prevReadAt = ownPrev?.sourceId === 'brave-versions' ? ownPrev.retrievedAt : null;
    const lastGood = lastGoodPointers(prev, prevReadAt);
    const pointers: NonNullable<BraveVersionsData['pointers']> = {};
    const current: ChannelVersion[] = [];
    const retained = new Map<string, string>();
    const missing: string[] = [];
    let carriedCount = 0;
    let expiredCount = 0;
    let unreadableCount = 0; // outage with no usable earlier value: coverage gap
    let notPublishedCount = 0; // 403/404 with no usable earlier value: a determinate "not published"
    let fresh = 0;
    for (const channel of CHANNELS) {
      for (const platform of PLATFORMS) {
        const names = pointerNames(channel, platform);
        const detail: Record<string, string> = {};
        const readNow: string[] = [];
        const carried: Record<string, string | null> = {};
        const carriedNotPublished: string[] = [];
        const unavailable: string[] = [];
        const unavailableWhy: Record<string, string> = {};
        for (const name of names) {
          const url = `https://versions.brave.com/latest/${name}.version`;
          let problem: string;
          let notPublished = false;
          try {
            const res = await ctx.http.request(url, { okStatuses: [403, 404], scope: 'versions.brave.com' });
            const body = (await res.text()).trim();
            if (res.ok && VERSION_RE.test(body) && (name === 'release-ios-app-store' || body.split('.').length === 3)) {
              detail[name] = body;
              readNow.push(name);
              pointers[name] = { version: body, readAt: ctx.now };
              fresh += 1;
              continue;
            }
            notPublished = NOT_PUBLISHED.has(res.status);
            problem = res.ok ? 'unexpected content' : String(res.status);
          } catch (err) {
            problem = errText(err);
          }
          missing.push(`${name} (${problem})`);
          const lg = lastGood[name];
          if (lg && !carryExpired(lg, ctx.now)) {
            // Keep the last good value together with the time it was actually read.
            detail[name] = lg.version;
            carried[name] = lg.readAt;
            if (notPublished) carriedNotPublished.push(name);
            pointers[name] = { version: lg.version, readAt: lg.readAt, missingSince: lg.missingSince ?? ctx.now };
            carriedCount += 1;
          } else {
            if (lg) expiredCount += 1;
            unavailable.push(name);
            unavailableWhy[name] = `${notPublished ? `not published (HTTP ${problem})` : 'unreadable'}${lg ? `; its value ${lg.version} from ${lg.readAt ?? lg.missingSince ?? 'an earlier run'} is older than ${MAX_POINTER_CARRY_MS / 86_400_000} days and was dropped` : ''}`;
            if (notPublished) notPublishedCount += 1;
            else unreadableCount += 1;
          }
        }
        const known = names.filter((n) => n in detail);
        if (!known.length) continue;
        // Desktop: the lowest version is the summary floor. Other tags are checked separately. A pointer that
        // answered "not published" cannot serve as its source.
        const used = platform === 'desktop' ? known.filter(n => !carriedNotPublished.includes(n)) : known;
        if (!used.length) continue;
        for (const name of used) {
          if (Object.hasOwn(carried, name)) retained.set(name, carried[name] ?? pointers[name].missingSince ?? ctx.now);
        }
        const version = used.map((n) => detail[n]).sort(compareVersions)[0];
        // The pointer the version comes from (one read this run when several agree): the source link opens it.
        const source = used.find((n) => detail[n] === version && readNow.includes(n)) ?? used.find((n) => detail[n] === version) ?? known[0];
        // Even a three-part App Store version is a marketing identifier. Only the
        // trusted release-note mapping below may turn it into a source tag.
        const isBuild = !(platform === 'ios' && channel === 'release') && /^\d+\.\d+\.\d+$/.test(version);
        const carriedNames = Object.keys(carried);
        let basis: string;
        if (platform === 'desktop') {
          if (readNow.length === names.length) basis = `lowest of ${names.length} desktop OS pointers on versions.brave.com (${source})`;
          else {
            const notes: string[] = [];
            const outageCarried = carriedNames.filter((n) => !carriedNotPublished.includes(n));
            if (outageCarried.length) notes.push(`${outageCarried.join(', ')} not readable this run; value(s) last read ${readTimes(outageCarried.map((n) => carried[n]))} included`);
            const excluded = carriedNotPublished.filter((n) => !used.includes(n));
            if (excluded.length) notes.push(`${excluded.join(', ')} answered "not published" this run; earlier value(s) ${excluded.map((n) => detail[n]).join(', ')} (read ${readTimes(excluded.map((n) => carried[n]))}) not used`);
            if (unavailable.length) {
              const byWhy = new Map<string, string[]>();
              for (const n of unavailable) byWhy.set(unavailableWhy[n], [...(byWhy.get(unavailableWhy[n]) ?? []), n]);
              notes.push(`${[...byWhy].map(([why, ns]) => `${ns.join(', ')} ${why}`).join('; ')} (no value from the last ${MAX_POINTER_CARRY_MS / 86_400_000} days)`);
            }
            basis = `lowest of ${used.length} of ${names.length} desktop OS pointer values on versions.brave.com (${source}; ${readNow.length} read this run); ${notes.join('; ')}; so this version is not confirmed for every desktop OS this run`;
          }
        } else {
          const carriedNote = carriedNames.length ? ` (${carriedNotPublished.length ? 'answered "not published" this run' : 'not readable this run'}; value last read ${readTimes(Object.values(carried))})` : '';
          basis = platform === 'ios' && channel === 'release' ? `App Store marketing version (release-ios-app-store); the matching build number is not published${carriedNote}` : `versions.brave.com/latest/${known[0]}.version${carriedNote}`;
        }
        current.push({
          channel,
          platform,
          version,
          tag: isBuild ? `v${version}` : null,
          publishedAt: null,
          basis,
          url: `https://versions.brave.com/latest/${platform === 'desktop' ? source : (readNow[0] ?? known[0])}.version`,
          detail: Object.fromEntries(known.map((n) => [n, detail[n]])),
          ...(carriedNames.length ? { carriedPointers: carried } : {}),
          ...(carriedNotPublished.length ? { notPublishedPointers: carriedNotPublished } : {}),
          ...(unavailable.length ? { unavailablePointers: unavailable } : {}),
          ...(isBuild ? {} : inferBuild(ctx.get<ReleasesData>('brave-releases')?.data ?? null, version, channel)),
        });
      }
    }
    if (!fresh) throw new Error('no version pointers could be read');
    const limitations: string[] = [];
    // Partial when this run serves earlier values or could not establish a pointer; a pointer that is simply
    // not published (and has no recent value) is a determinate answer, reported but not a coverage gap.
    let partial = carriedCount > 0 || unreadableCount > 0;
    if (missing.length) {
      limitations.push(
        `${missing.length} pointer(s) unavailable: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', …' : ''}` +
          (carriedCount ? `; ${carriedCount} kept from their last successful read` : '') +
          (notPublishedCount ? `; ${notPublishedCount} not published (HTTP 403/404) with no value from the last ${MAX_POINTER_CARRY_MS / 86_400_000} days` : '') +
          (unreadableCount ? `; ${unreadableCount} unreadable with no value from the last ${MAX_POINTER_CARRY_MS / 86_400_000} days` : '') +
          (expiredCount ? `; ${expiredCount} earlier value(s) older than ${MAX_POINTER_CARRY_MS / 86_400_000} days dropped` : ''),
      );
    }

    // App Store marketing version -> build, from Brave's public iOS release-notes issues. Anyone can open an issue with
    // that title, so only issues whose author is trusted (a brave/brave-browser owner, member or collaborator per
    // GitHub's author_association, or a listed Brave iOS release-notes author by numeric user id) are stored and used;
    // any other issue never maps a build or contributes release notes.
    let iosNotes: IosNotes[] = [];
    const carriedIssues = new Set<number>();
    let iosNotesReadAt: string | null = prev?.iosNotesReadAt ?? (prev?.iosNotes ? prevReadAt : null);
    const prevNotes: IosNotes[] = Array.isArray(prev?.iosNotes) ? prev!.iosNotes : [];
    /** Earlier notes that may stand in for issues this run could not re-read, and the count not kept for lack of a trusted author. */
    const carryNotes = (reread: Set<number>) => {
      const unread = prevNotes.filter((x) => x && !reread.has(x.number));
      const kept = unread.filter(keepableNote);
      for (const issue of kept) carriedIssues.add(issue.number);
      const dropped = unread.length - kept.length;
      return { kept, droppedNote: dropped ? `; ${dropped} earlier note(s) not kept because their author is not trusted or was never recorded` : '' };
    };
    try {
      const out = await ctx.gh.searchIssues('repo:brave/brave-browser "Release Notes for iOS Release" in:title is:issue');
      const hits = out.hits as (typeof out.hits[number] & { body?: string; pull_request?: unknown; author_association?: unknown; user?: unknown })[];
      const ignored: IgnoredIssue[] = [];
      for (const h of hits) {
        if (h.pull_request) continue;
        const { marketing, build } = parseIosNotesIssue(h.title, h.body ?? '');
        if (!marketing) continue;
        const a = h.author_association;
        const authorAssociation = typeof a === 'string' && /^[A-Z_]{1,40}$/.test(a) ? a : null;
        const user = h.user && typeof h.user === 'object' ? (h.user as { id?: unknown; login?: unknown }) : null;
        const authorId = typeof user?.id === 'number' && Number.isSafeInteger(user.id) && user.id > 0 ? user.id : null;
        const authorLogin = typeof user?.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(user.login) ? user.login : null;
        if (!authorTrust(a, authorId)) {
          ignored.push({ number: h.number, association: authorAssociation ?? 'not reported', authorId, authorLogin });
          continue;
        }
        iosNotes.push({ readAt: ctx.now, number: h.number, url: h.html_url, title: h.title, marketing, build, updatedAt: h.updated_at ?? null, body: (h.body ?? '').slice(0, 40000), authorAssociation, authorId, authorLogin });
      }
      // Ignoring an issue by its author is a determinate answer (the issue was read), not a coverage gap.
      if (ignored.length) limitations.push(ignoredIssuesNote(ignored));
      if (out.incomplete) {
        // An incomplete search does not show that earlier notes are gone: keep the ones it did not return. An issue it
        // did return (trusted or not) is never replaced by its earlier copy.
        const { kept, droppedNote } = carryNotes(new Set(hits.map((h) => h.number)));
        iosNotes.push(...kept);
        partial = true;
        limitations.push(`iOS release-notes issue search was incomplete; ${kept.length} earlier note(s) kept${droppedNote}`);
      } else iosNotesReadAt = ctx.now;
    } catch (err) {
      const { kept, droppedNote } = carryNotes(new Set());
      iosNotes = kept;
      partial = true;
      limitations.push(`iOS release-notes issue lookup failed: ${errText(err)} (${iosNotes.length ? `keeping ${iosNotes.length} note(s) read ${iosNotesReadAt ? `at ${iosNotesReadAt}` : 'in an earlier run'}` : 'iOS App Store build not resolved this run'}${droppedNote})`);
    }
    const iosRel = current.find((c) => c.platform === 'ios' && c.channel === 'release');
    if (iosRel && !iosRel.tag) {
      const rel = ctx.get<ReleasesData>('brave-releases');
      // Re-parse carried issues too. An old cache may predate link validation.
      const candidates = iosNotes.filter(n => {
        if (n.marketing !== iosRel.version || !n.build || !keepableNote(n)
            || n.url !== 'https://github.com/brave/brave-browser/issues/' + n.number) return false;
        const parsed = parseIosNotesIssue(n.title, n.body);
        return parsed.marketing === n.marketing && parsed.build === n.build;
      });
      const conflict = new Set(candidates.map(n => n.build)).size > 1;
      if (conflict) limitations.push('Conflicting iOS release-notes issues name different builds for ' + iosRel.version);
      const n = conflict ? undefined : candidates.sort((a, b) =>
        Number(carriedIssues.has(a.number)) - Number(carriedIssues.has(b.number)) || b.number - a.number)[0];
      const pkg = n && rel?.data.releases.find(r => r.version === n.build && r.tag === 'v' + n.build
        && r.channel === 'release' && r.walletPlatforms?.includes('ios'));
      if (n?.build && !pkg) limitations.push('iOS release-notes issue #' + n.number + ' names build ' + n.build + ', but no verified iOS package matches it');
      if (n?.build && pkg && rel) {
        const previous = prev?.current.find(c => c.iosMapping?.issue === n.number)?.iosMapping;
        const missingSince = previous?.missingSince ?? ctx.now;
        const issueAt = n.readAt ?? iosNotesReadAt;
        const packageAt = pkg.checkedAt ?? rel.retrievedAt;
        const checkedAt = issueAt && packageAt ? [issueAt, packageAt].sort((a, b) => Date.parse(a) - Date.parse(b))[0] : null;
        const carried = carriedIssues.has(n.number) || packageAt !== ctx.now;
        if (carriedIssues.has(n.number)) retained.set('iOS release-notes issue #' + n.number, issueAt ?? missingSince);
        if (packageAt !== ctx.now) retained.set('iOS package ' + pkg.tag, packageAt ?? missingSince);
        if (carried) {
          partial = true;
          limitations.push('iOS build mapping uses the last known ' +
            [carriedIssues.has(n.number) ? 'release-notes issue #' + n.number : '',
              packageAt !== ctx.now ? 'iOS package ' + pkg.tag : ''].filter(Boolean).join(' and ') +
            ' (' + readTimes([checkedAt]) + ')');
        }
        iosRel.iosMapping = { issue: n.number, checkedAt, retained: carried, ...(carried ? { missingSince } : {}) };
        const pointerNote = iosRel.carriedPointers ? ` (App Store pointer not readable this run; value last read ${readTimes(Object.values(iosRel.carriedPointers))})` : '';
        iosRel.basis = `App Store version ${iosRel.version} (release-ios-app-store) = build ${n.build} per Brave’s draft iOS release-notes issue #${n.number}${provenanceText(n)}; GitHub release v${n.build} carries the iOS build${pointerNote}`;
        if (carried) iosRel.basis += ' (last known mapping, ' + readTimes([checkedAt]) + ')';
        iosRel.detail = { ...(iosRel.detail ?? {}), 'ios-release-notes-issue': n.url };
        iosRel.version = n.build;
        iosRel.tag = `v${n.build}`;
        iosRel.inferredTag = null;
        iosRel.inferredBasis = null;
      }
    }
    const staleSince = [...retained.values()].sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    return {
      data: { current, missing, iosNotes, pointers, iosNotesReadAt }, limitations, partial, itemCount: current.length,
      ...(staleSince ? { staleSince, staleWhat: [...retained.keys()].join(', ') } : {}),
    };
  },
};
