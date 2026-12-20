// Capability matrix: platform × channel availability backed by specific evidence.
//
// Evidence kinds, strongest first:
//   release-note  — the platform's own Stable changelog lists it (Stable only)
//   flag          — compiled-in feature-flag default at that platform/channel build's tag
//   source        — a code/source check at that build's tag (e.g. a brave://flags option exists)
//   build         — implementing PRs are ancestors of that build's tag
//   doc           — official docs statement (may be stale; shown, never decisive)
//   not-planned   — request closed as not planned
// A cell without sufficient evidence is "not-verified". Nothing is inferred from
// another platform, and release-asset presence is never used.
//
// Release notes count only up to the current Stable version of that platform. A marketing version
// (MAJOR.MINOR, e.g. the iOS App Store "1.96") bounds the version line: notes from older lines count,
// notes from the same line are shown but not decisive (the live build number is not published), and
// notes from newer lines never count. Without a valid current Stable version, notes cannot establish
// current availability.
//
// Required source checks are three-valued. present:false makes the cell "absent" (it overrides release
// notes, because the code is gone at this build). A missing result or present:null is unknown (so is a build
// without a brave-core tag, where the check cannot run), and then the cell is "not-verified" on every path that
// would otherwise call it usable or off: a release note ("available", on Release or seen from Beta/Nightly), flag
// on ("in build"), flag off with a brave://flags option ("opt-in"), flag off ("off"), and implementing PRs in the
// build. None of those shows that this build contains the row-specific code: the broad Zcash flag cannot show
// that the Meld integration requests ZEC, and a generic Ironwood release note or brave://flags option cannot show
// the migration task. A dependent capability's release note does not lift such a prerequisite either. The facts
// that were found are kept in the summary and evidence. A missing flag stays "absent" (that is a negative fact
// about the build, not a claim of presence).
//
// Server-side switches: a switch read as off makes the cell "service-off" here (it describes the checked public
// repository, never the deployed service). A switch whose state is unknown (not read, or the setting not found)
// is applied by applyUnknownServiceSwitches(), which deriveAll() runs before publishing and diffing: usable
// cells (available, in build, opt-in) of a row that depends on it, directly or through a prerequisite, become
// "not-verified", keeping their app-side status as `appStatus`. buildCapabilities() alone returns the app-side
// statuses.

import { checkSig, dependencies, SOURCE_CHECKS, type CapabilityDef } from '../../config/capabilities.ts';
import type { ChangelogEntry, Channel, ChannelVersion, DocPage, FlagSnapshot, Platform, WorkItem } from '../lib/types.ts';
import { compareVersions } from '../lib/util.ts';
import { pendingNotesIssue } from '../ingest/sources/changelogs.ts';
import type { GroupStatus } from './status.ts';
import type { CellClaim, FactTimes } from './claim.ts';

/** What each source check looks for, by id (config/capabilities.ts SOURCE_CHECKS). */
const SOURCE_CHECK_TEXT = new Map(SOURCE_CHECKS.map((c) => [c.id, c.describe]));
const STRICT_READERS = new Map(SOURCE_CHECKS.filter((sc) => sc.reader).map((sc) => [sc.id, checkSig(sc)]));

/** Re-derivation can run on retained data even when the new collector has never completed. */
function checkedResult(inp: CapabilityInputs, tag: string, id: string): SourceCheckResult | undefined {
  const sig = STRICT_READERS.get(id);
  const result = inp.sourceChecks[tag]?.find((x) => x.id === id && x.tag === tag && (!sig || x.sig === sig));
  if (!result || (typeof result.present !== 'boolean' && result.present !== null)) return undefined;
  // A changed formula prompts review. It cannot establish the removal of automatic fees.
  if (id.startsWith('zip317-') && result.present === false) return { ...result, present: null };
  return result;
}

export type CellStatus = 'available' | 'in-build' | 'opt-in' | 'off' | 'hidden' | 'service-off' | 'absent' | 'not-planned' | 'not-verified';

export const CELL_LABEL: Record<CellStatus, string> = {
  available: 'Available',
  'in-build': 'In build',
  'opt-in': 'Opt-in (brave://flags)',
  off: 'Off by default',
  hidden: 'Hidden from users',
  'service-off': 'Off server-side',
  absent: 'Not present',
  'not-planned': 'Not planned',
  'not-verified': 'Not verified',
};

export const CELL_HELP: Record<CellStatus, string> = {
  available: 'Listed in this platform’s Stable release notes at or below the current Stable version, with no contrary flag evidence at the current build and every required source check completed there.',
  'in-build': 'The code and an enabled-by-default flag are in this build (Beta/Nightly, or Stable without a release note). Not a release announcement.',
  'opt-in': 'Present but disabled by default; can be turned on in brave://flags.',
  off: 'The feature flag is off or this network is hidden by default in the wallet settings.',
  hidden: 'The code is in this build, but the wallet hides it from ordinary users (for example, only a developer setting shows it). Code presence is not availability.',
  'service-off': 'The app code may be present, but Brave’s public server-side code (e.g. its swap backend repository, brave/gate3) switches this off for Zcash, for every client. The deployed service is not public and could differ.',
  absent: 'The flag or code this capability depends on is not present in this build.',
  'not-planned': 'Brave closed the request as not planned.',
  'not-verified': 'Not enough evidence that it works on this build: no platform-specific evidence was found, a required source check could not be completed, or a server-side switch it depends on could not be read. This does not mean it is unavailable.',
};

/** Statuses that say the feature can be used (or turned on) in that build. */
const USABLE: ReadonlySet<CellStatus> = new Set<CellStatus>(['available', 'in-build', 'opt-in']);

export interface Evidence extends Partial<FactTimes> {
  /** Implementing PR for ancestry evidence, separate from the issue URL. */
  via?: string;
  /** The actual bound that was checked, when the tag itself was inferred. */
  verifiedTag?: string;
  kind: 'release-note' | 'flag' | 'source' | 'build' | 'doc' | 'not-planned' | 'qa' | 'service' | 'note';
  text: string;
  url: string | null;
  version?: string | null;
  /** True when this evidence argues against availability (e.g. docs saying "unavailable"). */
  contrary?: boolean;
  /** For help articles: the date the article's content was last edited. */
  date?: string | null;
  /** For help articles: the statement itself, as published. */
  quote?: string;
  /** True when this records a check whose result is unknown: not read, not completed, or the setting not found. */
  unknown?: boolean;
}

export interface Cell {
  /** Added when assembling a site generation, after prerequisites and service switches. */
  claim?: CellClaim;
  platform: Platform;
  channel: Channel;
  version: string | null;
  status: CellStatus;
  /** For "available": the first version with release-note evidence (adjusted to prerequisites). */
  since?: string | null;
  summary: string;
  evidence: Evidence[];
  /**
   * Set only by applyUnknownServiceSwitches(): the app-side status of a cell shown as "not-verified" because a
   * server-side switch its row depends on (directly or through a prerequisite) could not be read.
   */
  appStatus?: CellStatus;
  /** Id of the prerequisite (requires or cappedBy) whose status capped this cell; its evidence decides the status. */
  limitedBy?: string;
  /** Action-specific wording that must survive all compact and full renderers. */
  scope?: string;
}

export interface CapabilityRow {
  id: string;
  name: string;
  description: string;
  cells: Cell[];
  notes: string[];
  milestones?: { action: string; platform: Platform; version: string; text: string; url: string }[];
  openIssues?: string[];
  moreOpenIssues?: string[];
}

export interface SourceCheckResult {
  id: string;
  tag: string;
  present: boolean | null;
  file: string;
  line: number | null;
  url: string;
  sig?: string;
  detail?: string;
  supporting?: { text: string; url: string };
  checkedAt?: string;
  unresolvedSince?: string;
  /** Network visibility preference, distinct from the parent Zcash feature flag. */
  hiddenByDefault?: boolean;
}

export interface CapabilityInputs {
  defs: CapabilityDef[];
  current: ChannelVersion[];
  changelog: ChangelogEntry[];
  flagsByTag: Record<string, FlagSnapshot>;
  sourceChecks: Record<string, SourceCheckResult[]>; // tag -> results
  items: Record<string, WorkItem>;
  groupStatus: (issueId: string) => GroupStatus | null;
  docs: DocPage[];
  /** Server-side switches by id (e.g. 'gate3-zcash-swaps' -> disabled?). */
  serviceChecks?: Record<string, ServiceCheck>;
}

/** A server-side switch as read from its public code. */
export interface ServiceCheck {
  /** true: the checked code switches Zcash off; false: it does not; null: the setting could not be found. */
  disabled: boolean | null;
  text: string;
  url: string;
  since?: string | null;
  sinceUrl?: string | null;
  /** What was checked, for summaries (e.g. "Brave’s public swap-service code (brave/gate3)"). */
  what?: string;
}

const PLATFORM_NAME: Record<Platform, string> = { desktop: 'Desktop', android: 'Android', ios: 'iOS' };
const CHANNEL_NAME: Record<Channel, string> = { release: 'Release', beta: 'Beta', nightly: 'Nightly' };

export function buildCapabilities(inp: CapabilityInputs): CapabilityRow[] {
  const rows: CapabilityRow[] = [];
  // A draft or a qualified fragment can be displayed in release history, but
  // cannot by itself establish availability or date a milestone.
  const finalNotes = inp.changelog.filter((e) => e.commitSha !== 'issue' && pendingNotesIssue(e.file) === null && !e.uncertainScope);
  /** "capability|platform|channel" -> required source checks left unknown at that cell's build. */
  const incompleteRequired = new Map<string, string[]>();
  for (const def of inp.defs) {
    const cells: Cell[] = [];
    const notes: string[] = [...(def.notes ?? [])];
    const milestones: NonNullable<CapabilityRow['milestones']> = [];
    for (const action of def.milestones ?? []) {
      for (const platform of ['desktop', 'android', 'ios'] as const) {
        const bound = noteBound(inp.current.find((c) => c.platform === platform && c.channel === 'release')?.version);
        const line = finalNotes.filter((e) => e.platform === platform && bound?.(e.version) === 'within'
          && action.issues.some((issue) => e.issueRefs.includes(issue)))
          .sort((a, b) => compareVersions(a.version, b.version) || a.permalink.localeCompare(b.permalink))[0];
        if (line) milestones.push({ action: action.action, platform, version: line.version, text: line.text, url: line.permalink });
      }
    }

    // Explicitly not planned (e.g. ZEC as default base currency).
    const notPlanned = (def.notPlannedIssues ?? []).map((id) => inp.items[id]).filter((it): it is WorkItem => Boolean(it) && it.state === 'closed' && it.stateReason === 'not_planned');

    for (const platform of ['desktop', 'android', 'ios'] as Platform[]) {
      for (const channel of ['release', 'beta', 'nightly'] as Channel[]) {
        const cv = inp.current.find((c) => c.platform === platform && c.channel === channel) ?? null;
        const ev: Evidence[] = [];

        // Release notes on THIS platform at or below the current Stable version (see the header for the policy).
        const stable = inp.current.find((c) => c.platform === platform && c.channel === 'release') ?? null;
        const matching = finalNotes.filter((e) => e.platform === platform && matchesDef(def, e)).sort((a, b) => compareVersions(a.version, b.version));
        const bound = noteBound(stable?.version);
        const withdrawal = bound ? finalNotes.filter((e) => e.platform === platform && bound(e.version) === 'within'
          && withdraws(def, e)).sort((a, b) => compareVersions(b.version, a.version))[0] : undefined;
        // Only a later, affirmative announcement resolves an explicit withdrawal.
        const notes = bound ? matching.filter((e) => bound(e.version) === 'within'
          && (!withdrawal || compareVersions(e.version, withdrawal.version) > 0)) : [];
        const sameLine = bound ? matching.filter((e) => bound(e.version) === 'same-line') : [];
        const firstNote = notes[0] ?? null;
        const conflict = withdrawal && !firstNote && (channel === 'release' || (cv && compareVersions(cv.version, withdrawal.version) >= 0));
        if (conflict) ev.push({ kind: 'note', text: `${PLATFORM_NAME[platform]} ${withdrawal.version}: “${withdrawal.text}”`,
          url: withdrawal.permalink, version: withdrawal.version, contrary: true });
        if (firstNote) ev.push({ kind: 'release-note', text: `${PLATFORM_NAME[platform]} ${firstNote.version}: “${firstNote.text}”`, url: firstNote.permalink, version: firstNote.version });
        for (const n of notes.slice(1, 3)) ev.push({ kind: 'release-note', text: `${PLATFORM_NAME[platform]} ${n.version}: “${n.text}”`, url: n.permalink, version: n.version });
        const pendingNote = !firstNote && sameLine.length ? sameLine[0] : null;
        const newerNote = bound && !firstNote && !pendingNote ? (matching.find((e) => bound(e.version) === 'newer') ?? null) : null;
        if (newerNote && stable) ev.push({ kind: 'note', text: `${PLATFORM_NAME[platform]} ${newerNote.version} release notes list it, which is newer than the current ${PLATFORM_NAME[platform]} Stable version ${stable.version}, so they are not evidence for it.`, url: newerNote.permalink, version: newerNote.version });
        if (pendingNote && stable) ev.push({ kind: 'note', text: `${PLATFORM_NAME[platform]} ${pendingNote.version} release notes list it (“${pendingNote.text}”), but ${stable.version} is a marketing version that does not identify the live build, so it is not known whether it includes ${pendingNote.version}.`, url: pendingNote.permalink, version: pendingNote.version });
        if (!bound && matching.length) ev.push({ kind: 'note', text: `${PLATFORM_NAME[platform]} ${matching[0].version} release notes list it, but the current ${PLATFORM_NAME[platform]} Stable version is ${stable ? `not a recognised version (“${stable.version}”)` : 'unknown'}, so they cannot establish current availability.`, url: matching[0].permalink, version: matching[0].version });
        // When matching notes exist but none is admitted, summaries say why instead of denying that a note lists it.
        const noteGap = firstNote || !matching.length
          ? null
          : pendingNote && stable
            ? `${PLATFORM_NAME[platform]} ${pendingNote.version} release notes list it, but the store version ${stable.version} does not say which ${stable.version} build is live`
            : newerNote && stable
              ? `${PLATFORM_NAME[platform]} release notes list it first in ${newerNote.version}, newer than the current ${PLATFORM_NAME[platform]} Stable ${stable.version}`
              : `${PLATFORM_NAME[platform]} release notes list it (first in ${matching[0].version}), but the current ${PLATFORM_NAME[platform]} Stable version is ${stable ? `not a recognised version (“${stable.version}”)` : 'unknown'}, so they cannot establish current availability`;
        const noNote = (lead: boolean) => noteGap ?? `${lead ? 'No' : 'no'} ${PLATFORM_NAME[platform]} release note lists it`;

        // Flags at this build's tag.
        const snap = cv?.tag && inp.flagsByTag[cv.tag]?.tag === cv.tag ? inp.flagsByTag[cv.tag] : undefined;
        let flagState: 'on' | 'off' | 'missing' | 'unknown' | 'n/a' = 'n/a';
        if (def.flags?.length) {
          if (!snap) flagState = 'unknown';
          else {
            const states = def.flags.map((f) => {
              const v = snap.flags.find((x) => x.name === f.name);
              if (!v) return 'missing' as const;
              const d = v.defaults[platform];
              return d === null ? ('unknown' as const) : d === f.expect ? ('on' as const) : ('off' as const);
            });
            flagState = states.includes('missing') ? 'missing' : states.includes('off') ? 'off' : states.includes('unknown') ? 'unknown' : 'on';
            for (const f of def.flags) {
              const v = snap.flags.find((x) => x.name === f.name);
              ev.push({ kind: 'flag', text: v ? `${f.name} (${v.key}) default ${fmt(v.defaults[platform])} on ${PLATFORM_NAME[platform]} at ${snap.tag}` : `${f.name} not found at ${snap.tag}`, url: snap.permalink, version: snap.version, contrary: !v || v.defaults[platform] === !f.expect });
            }
          }
        }

        // Source checks (e.g. brave://flags option, platform UI code).
        let optIn = false;
        let networkHidden = false;
        let platformCodeMissing = false;
        let blocked: string | null = null; // what hides it from users, when a blocking check is present
        const requiredUnknown: string[] = [];
        incompleteRequired.set(`${def.id}|${platform}|${channel}`, requiredUnknown);
        for (const sc of def.sourceChecks ?? []) {
          if (sc.platforms && !sc.platforms.includes(platform)) continue;
          const res = cv?.tag ? checkedResult(inp, cv.tag, sc.id) : undefined;
          const testnet = sc.id === 'testnet-account';
          const gate = sc.id === 'testnet-ios-debug-only';
          const invalid = !res || (testnet && res.present && typeof res.hiddenByDefault !== 'boolean');
          if ((sc.role === 'required' || gate) && (invalid || res.present === null)) {
            requiredUnknown.push(sc.describe);
            if (invalid && cv?.tag) ev.push({ kind: 'source', text: `${sc.describe}: not checked at ${cv.tag} with the current rule`, url: `https://github.com/brave/brave-core/tree/${cv.tag}`, version: cv.version, contrary: false, unknown: true });
            if (invalid) continue;
          }
          if (!res) continue;
          const hidden = testnet && res.hiddenByDefault === true;
          if (hidden) networkHidden = true;
          ev.push({ kind: 'source', text: `${sc.describe}: ${res.present === null ? 'unknown' : res.present ? 'present' : 'absent'} at ${res.tag}${res.detail ? ' — ' + res.detail : ''}`, url: res.url, verifiedAt: res.checkedAt, version: cv?.version ?? null, contrary: (sc.role === 'required' && res.present === false) || (sc.role === 'blocks' && res.present === true) || (hidden && platform !== 'ios'), ...(res.present === null ? { unknown: true } : {}) });
          if (res.supporting) ev.push({ kind: 'source', ...res.supporting, verifiedAt: res.present === null ? null : res.checkedAt, version: cv?.version ?? null });
          if (sc.role === 'opt-in' && res.present) optIn = true;
          if (sc.role === 'required' && res.present === false) platformCodeMissing = true;
          if (sc.role === 'blocks' && res.present) blocked = sc.describe;
        }

        // Build presence of implementing work.
        let built: boolean | null = null;
        for (const id of def.implementedBy ?? []) {
          const st = inp.groupStatus(id);
          const b = st?.builds.find((x) => x.platform === platform && x.channel === channel);
          if (!b) continue;
          if (b.included === true) built = true;
          else if (b.included === false && built === null) built = false;
          if (b.included !== null) ev.push({ kind: 'build', text: `${shortId(id)} ${b.included ? 'included' : 'not included'} in ${cv?.tag ?? b.version} (${b.basis})`, url: inp.items[id]?.url ?? null, version: b.version, ...(b.via ? { via: b.via } : {}) });
        }

        // Brave QA validation recorded on implementing issues, per platform.
        for (const id of def.implementedBy ?? []) {
          const st = inp.groupStatus(id);
          if (!st) continue;
          const passes = st.qa.passed.filter((q) => q.platform === platform).map((q) => q.label);
          if (passes.length) ev.push({ kind: 'qa', text: `${shortId(id)}: ${passes.join(', ')}`, url: inp.items[id]?.url ?? null });
          else if (st.qa.passed.length) ev.push({ kind: 'qa', text: `${shortId(id)}: no ${PLATFORM_NAME[platform]} QA pass recorded (passes: ${st.qa.passed.map((q) => q.label.replace('QA Pass-', '')).join(', ')})`, url: inp.items[id]?.url ?? null, contrary: false });
        }

        // Server-side switches (apply to every platform and channel).
        let serviceOff: ServiceCheck | null = null;
        for (const sid of def.serviceChecks ?? []) {
          const sc = inp.serviceChecks?.[sid];
          if (!sc) continue;
          const unknown = sc.disabled === null ? { unknown: true } : {};
          ev.push({ kind: 'service', text: sc.text, url: sc.url, contrary: sc.disabled === true, ...unknown });
          if (sc.since && sc.sinceUrl) ev.push({ kind: 'service', text: sc.since, url: sc.sinceUrl, contrary: sc.disabled === true, ...unknown });
          if (sc.disabled === true) serviceOff = sc;
        }

        // Docs (shown, never decisive).
        for (const d of inp.docs) {
          // Publication dates and HTTP metadata do not prove an editorial change.
          const edited = d.updatedAt && Number.isFinite(Date.parse(d.updatedAt)) ? new Date(Date.parse(d.updatedAt)).toISOString().slice(0, 10) : null;
          const dateLabel = d.dateKind === 'published' ? 'published' : d.dateKind === 'HTTP Last-Modified' ? 'HTTP Last-Modified' : d.source === 'support' ? 'edited' : 'source date';
          for (const s of d.zcashStatements) {
            if (def.docMatch && def.docMatch.test(s)) {
              const contrary = new RegExp(`${PLATFORM_NAME[platform]}[^.]*\\b(unavailable|not (yet )?(available|supported))`, 'i').test(s) || (platform !== 'desktop' && /desktop[- ]only|only (available )?on desktop/i.test(s));
              if (contrary || platform === 'desktop') ev.push({ kind: 'doc', text: `${d.title}: “${s}”${edited ? ` (${dateLabel} ${edited})` : ''}`, url: d.url, contrary, date: edited, quote: s });
            }
          }
        }

        // Decide.
        let status: CellStatus;
        let summary: string;
        const v = cv?.version ?? null;
        const where = `${PLATFORM_NAME[platform]} ${CHANNEL_NAME[channel]}${v ? ` ${v}` : ''}`;
        // A Stable announcement can corroborate a prerelease only at or after that announcement's build,
        // and cannot outweigh an explicit ancestry result excluding its implementing work. Direct inclusion
        // and a capability defined by its own flag remain independent evidence below.
        const noteCorroboratesBuild = Boolean(firstNote && cv?.tag && compareVersions(cv.version, firstNote.version) >= 0 && built !== false);
        const noteBuildGap = firstNote && cv && compareVersions(cv.version, firstNote.version) < 0
          ? `${PLATFORM_NAME[platform]} Stable release notes list it (${firstNote.version}), newer than this ${CHANNEL_NAME[channel]} ${cv.version}`
          : firstNote && built === false
            ? `${PLATFORM_NAME[platform]} Stable release notes list it (${firstNote.version}), but the implementing PRs were not included in this build`
            : null;
        const missingDefault = (def.id === 'bridge' || def.id === 'testnet') && flagState === 'unknown' && cv?.tag && !requiredUnknown.length;
        if (serviceOff) {
          // A server-side switch applies to every client, whatever build it runs. Only the public code was checked.
          status = 'service-off';
          summary = `${firstNote ? `Shipped in ${PLATFORM_NAME[platform]} ${firstNote.version}, but ` : ''}${serviceOff.what ?? 'Brave’s public server-side code'} disables Zcash for every platform and version. The deployed service is not public and could differ.`;
        } else if (blocked) {
          // The code is there; the app hides it from ordinary users. Never "not present".
          status = 'hidden';
          summary = `The code is in ${cv?.tag ?? 'this build'}, but the ${PLATFORM_NAME[platform]} wallet hides it from ordinary users (${blocked}).`;
        } else if (notPlanned.length && !firstNote) {
          status = 'not-planned';
          summary = `Requested in ${notPlanned.map((i) => shortId(i.id)).join(', ')}; closed as not planned.`;
          ev.push(...notPlanned.map((i) => ({ kind: 'not-planned' as const, text: `${shortId(i.id)} closed as not planned${i.closedAt ? ` on ${i.closedAt.slice(0, 10)}` : ''}`, url: i.url })));
        } else if (platformCodeMissing) {
          status = 'absent';
          summary = `Required ${PLATFORM_NAME[platform]} code was not found at this build.`;
        } else if (conflict) {
          status = 'not-verified';
          summary = `${PLATFORM_NAME[platform]} ${withdrawal.version} release notes report a removal or restriction. Current support needs review.`;
        } else if (missingDefault) {
          status = 'not-verified';
          summary = `The Zcash flag default at ${cv.tag} is unknown. The release notes alone cannot confirm this action.`;
        } else if (networkHidden && flagState === 'on') {
          status = 'off';
          summary = 'Zcash testnet is hidden by default. Make the test network visible in Wallet network settings to see the account option.';
        } else if (channel === 'release' && firstNote && flagState !== 'off' && flagState !== 'missing') {
          status = 'available';
          summary = `Since ${PLATFORM_NAME[platform]} ${firstNote.version} (release notes).${flagState === 'on' ? ' Flag on at current build.' : ''}`;
        } else if (flagState === 'off') {
          status = optIn ? 'opt-in' : 'off';
          summary = optIn ? `Off by default; brave://flags option present in ${where}.` : `Flag off by default in ${where}.`;
        } else if (flagState === 'missing') {
          status = 'absent';
          summary = `Flag not present in ${where}.`;
        } else if (flagState === 'on' && (noteCorroboratesBuild || built === true || !(def.implementedBy?.length))) {
          // A generic flag alone is enough only when no required row-specific check is left unknown (see below).
          status = channel === 'release' && firstNote ? 'available' : 'in-build';
          summary = noteCorroboratesBuild
            ? `${channel === 'release' ? '' : 'Stable shipped it; '}flag on at ${cv?.tag ?? 'build'}.`
            : `Flag on and code present at ${cv?.tag ?? 'build'}; ${noteBuildGap ?? noteGap ?? `no ${PLATFORM_NAME[platform]} release note`}.`;
        } else if (!def.flags?.length && cv?.tag && channel !== 'release' && (firstNote ? built !== false && compareVersions(cv.version, firstNote.version) >= 0 : built === true)) {
          status = 'in-build';
          summary = firstNote ? `Shipped in ${PLATFORM_NAME[platform]} Stable; implementing code present at ${cv?.tag ?? 'build'}.` : `Implementing code present at ${cv?.tag ?? 'build'}; ${noteGap ?? 'no release note'}.`;
        } else if (!def.flags?.length && channel === 'release' && built === true && !firstNote) {
          status = 'in-build';
          summary = `Implementing code is in ${where}, but ${noNote(false)}.`;
        } else {
          status = 'not-verified';
          if (!cv) summary = `No current ${PLATFORM_NAME[platform]} ${CHANNEL_NAME[channel]} version known.`;
          else if (channel === 'release' && pendingNote) summary = `${PLATFORM_NAME[platform]} ${pendingNote.version} release notes list it, but the store version ${cv.version} does not say which ${cv.version} build is live, so availability is not verified.`;
          else if (channel === 'release' && newerNote) summary = `${PLATFORM_NAME[platform]} release notes list it first in ${newerNote.version}, newer than the current ${cv.version}, so it is not verified for this version.`;
          else if (noteBuildGap) summary = `${noteBuildGap}, so presence is not verified for ${where}.`;
          else if (!cv.tag) summary = `${noNote(true)}, and ${platform === 'ios' && channel === 'release' ? `the ${cv.version} store build number is not published` : `no brave-core tag is known for ${cv.version}`}, so its code and flags cannot be checked.`;
          else summary = noteGap ? `${noteGap}; no other ${PLATFORM_NAME[platform]}-specific evidence at ${cv.tag}.` : `No ${PLATFORM_NAME[platform]}-specific evidence at ${cv.tag}.`;
        }
        // An unknown required check: no path shows that this build contains the row-specific code, a release note
        // included (see the header). An explicit negative is handled above (absent stays absent).
        if (requiredUnknown.length && cv && (status === 'available' || status === 'in-build' || status === 'opt-in' || status === 'off')) {
          const at = cv.tag ?? where;
          const facts = [
            firstNote ? `${PLATFORM_NAME[platform]} Stable release notes list it (${firstNote.version})` : '',
            flagState === 'on' ? `flag on at ${at}` : flagState === 'off' ? `flag off by default at ${at}` : '',
            optIn ? 'a brave://flags option is present' : '',
            built === true ? `the implementing PRs are in ${at}` : '',
          ].filter(Boolean);
          const lead = facts.length ? facts.join('; ') : `${where} was checked`;
          const why = cv.tag ? '' : ` because no brave-core tag is known for ${where}`;
          ev.push({ kind: 'note', text: `Required check not completed at ${at} (${requiredUnknown.join('; ')})${why}, so this build is not verified to contain it. Without that check the evidence would read: ${CELL_LABEL[status]} — ${summary}`, url: null });
          status = 'not-verified';
          summary = `${lead.startsWith(PLATFORM_NAME.ios) ? lead : `${lead[0].toUpperCase()}${lead.slice(1)}`}, but the required check could not be completed (${requiredUnknown.join('; ')})${why}, so it is not verified that this build contains it.`;
        }
        // Marketing-only versions: describe the likely build without upgrading the status.
        if (status === 'not-verified' && cv && !cv.tag && cv.inferredTag) {
          const isnap = inp.flagsByTag[cv.inferredTag];
          const parts: string[] = [];
          if (isnap && def.flags?.length) {
            const vals = def.flags.map((f) => isnap.flags.find((x) => x.name === f.name)?.defaults[platform]);
            parts.push(vals.every((v) => v === true) ? 'flags on by default' : vals.some((v) => v === false) ? 'off by default' : 'flag state unknown');
          }
          for (const sc of def.sourceChecks ?? []) {
            if (sc.platforms && !sc.platforms.includes(platform)) continue;
            const r = checkedResult(inp, cv.inferredTag, sc.id);
            if (r?.present && sc.role === 'opt-in') parts.push('brave://flags option present');
            if (r?.present && sc.role === 'blocks') parts.push('hidden in the iOS wallet UI');
            if (r && r.present === false && sc.role === 'required') parts.push('required code absent');
          }
          if (parts.length) summary += ` Likely build ${cv.inferredTag}: ${parts.join('; ')}.`;
          ev.push({ kind: 'note', text: `Likely build ${cv.inferredTag} (${cv.inferredBasis ?? 'inferred'}); used for description only, not for the status.`, url: isnap?.permalink ?? null });
        }
        if (platform === 'ios' && channel === 'release' && cv && !cv.tag) {
          ev.push({ kind: 'note', text: `iOS App Store version ${cv.version} is a marketing version; Brave does not publish its build number, so flag/code checks cannot be pinned for iOS Release.`, url: cv.url });
        }
        // A code-only finding must never imply that a provider returns a quote, or that a
        // historical UI note verified a formula, a revision, or the present-day fee editor.
        let scope: string | undefined = status === 'not-verified' && (conflict || missingDefault) ? summary : undefined;
        if (def.id === 'testnet' && status === 'off' && networkHidden && flagState === 'on') scope = summary;
        if (def.id === 'unshielding' && status === 'available' && firstNote?.issueRefs.includes('brave/brave-browser#53718')) {
          scope = `The ${PLATFORM_NAME[platform]} ${firstNote.version} notes announce the Unshield button. The announcement does not establish the first default-on build.`;
        }
        if (def.id === 'buy') {
          if (status === 'in-build') scope = 'The Meld integration recognizes ZEC. Buy entry point, regional availability and provider quotes are unverified.';
          if (status === 'not-verified' && requiredUnknown.length) scope = 'Meld support for ZEC could not be verified in this build. The Buy entry point and provider availability are unknown.';
          if (status === 'absent' && platformCodeMissing) scope = 'The checked Meld chain map excludes ZEC. This check covers only the Meld integration.';
        }
        if (def.id === 'fees') {
          if (status === 'in-build') scope = 'The code uses 5,000 marginal zatoshis and two grace actions. Full ZIP 317 revision support is unverified.';
          if (status === 'not-verified' && requiredUnknown.length) scope = 'The fee calculation or constants need review. The ZIP 317 revision is unverified.';
        }
        if (def.id === 'memos' && status === 'available' && firstNote) {
          scope = `The ${PLATFORM_NAME[platform]} ${firstNote.version} notes mention the memo field. The current send flow depends on Ironwood.`;
        }
        if (def.id === 'default-currency') {
          const pr = inp.items['brave/brave-core#40863'];
          if (pr?.state === 'merged' && pr.mergedAt) {
            const b = inp.groupStatus('brave/brave-browser#59539')?.builds.find((x) => x.platform === platform && x.channel === channel && x.version === v);
            const inclusion = b?.included === true ? 'Included by ancestry' : b?.included === false ? 'Not included by ancestry' : 'Build inclusion unverified';
            const removal = `PR #40863 removing the setting merged on ${pr.mergedAt.slice(0, 10)}. ${inclusion}${cv?.tag ? ' at ' + cv.tag : ''}.`;
            ev.push({ kind: 'build', text: removal, url: pr.url, version: v, ...(b?.via && b.included !== null ? { via: b.via } : {}) });
            if (status === 'not-planned') scope = `The ZEC request was closed as not planned. ${removal}`;
          }
        }
        cells.push({ platform, channel, version: v, status, summary: scope ?? summary, evidence: ev, since: status === 'available' && firstNote && !def.currentRequires?.length && !scope ? firstNote.version : null, ...(scope ? { scope } : {}) });
      }
    }
    rows.push({ id: def.id, name: def.name, description: def.description, cells, notes, ...(milestones.length ? { milestones } : {}) });
  }
  // Prerequisites: a dependent capability is capped at its prerequisite's status (evidence is kept).
  const RANK: Record<CellStatus, number> = { available: 8, 'in-build': 7, 'opt-in': 6, off: 5, hidden: 4, 'service-off': 3, absent: 2, 'not-verified': 1, 'not-planned': 0 };
  const byId = new Map(rows.map((r) => [r.id, r]));
  const order = topoOrder(inp.defs);
  // 1) Lift: a dependent capability listed in this platform's release notes implies its prerequisite shipped there
  //    too (e.g. Android "Unshield funds" implies shielded accounts on Android), unless build evidence contradicts it.
  const LIFTABLE: CellStatus[] = ['in-build', 'not-verified'];
  for (const def of [...order].reverse()) {
    const row = byId.get(def.id)!;
    for (const cell of row.cells) {
      if (cell.status !== 'available') continue;
      const note = cell.evidence.find((e) => e.kind === 'release-note');
      if (!note) continue;
      for (const reqId of def.requires ?? []) {
        const req = byId.get(reqId);
        const rc = req?.cells.find((c) => c.platform === cell.platform && c.channel === cell.channel);
        if (!req || !rc || !LIFTABLE.includes(rc.status) || rc.evidence.some((e) => e.contrary && (e.kind === 'flag' || e.kind === 'source' || e.kind === 'note'))) continue;
        // Same rule as a direct note: a required check of the prerequisite left unknown blocks the lift (it stays
        // "not-verified" and step 2 caps the dependent); an explicit negative made it "absent", which is never lifted.
        const pending = incompleteRequired.get(`${reqId}|${rc.platform}|${rc.channel}`) ?? [];
        if (pending.length) {
          const tag = inp.current.find((c) => c.platform === rc.platform && c.channel === rc.channel)?.tag ?? null;
          rc.evidence.push({ kind: 'note', text: `${PLATFORM_NAME[cell.platform]} release notes for “${row.name}” (${note.version}), which requires it, imply that it shipped, but the required check was not completed${tag ? ` at ${tag}` : ''} (${pending.join('; ')}), so that note is not evidence that this build contains it: ${note.text}`, url: note.url, version: note.version });
          continue;
        }
        rc.evidence.unshift({ kind: 'release-note', text: `Implied by “${row.name}”: ${note.text}`, url: note.url, version: note.version });
        rc.status = 'available';
        rc.since = cell.since ? note.version ?? null : null;
        rc.summary = `Implied by ${PLATFORM_NAME[cell.platform]} release notes for “${row.name}” (${note.version}), which require it.`;
      }
    }
  }
  // 2) Cap: never more available than a prerequisite. A cap-only dependency (cappedBy) applies only to builds whose
  //    code has the requirement (its source check), and never moves "since": the feature shipped before it.
  for (const def of order) {
    const row = byId.get(def.id)!;
    for (const reqId of dependencies(def)) {
      const req = byId.get(reqId);
      if (!req) continue;
      const capCheck = (def.cappedBy ?? []).find((c) => c.id === reqId && !(def.requires ?? []).includes(reqId))?.check ?? null;
      const capOnly = capCheck !== null || def.currentRequires?.includes(reqId);
      for (const cell of row.cells) {
        const rc = req.cells.find((c) => c.platform === cell.platform && c.channel === cell.channel)!;
        if (capCheck) {
          const tag = inp.current.find((c) => c.platform === cell.platform && c.channel === cell.channel)?.tag ?? null;
          let res = tag ? inp.sourceChecks[tag]?.find((x) => x.id === capCheck) : undefined;
          const describe = SOURCE_CHECK_TEXT.get(capCheck) ?? capCheck;
          // Not found in a build at least as new as one where it was found: the code moved (the pattern no longer
          // matches), not a build from before the requirement. That is unknown, never a reason to drop the cap.
          if (res?.present === false && tag && Object.entries(inp.sourceChecks).some(([t, rs]) => /^v\d/.test(t) && compareVersions(t.slice(1), tag.slice(1)) <= 0 && rs.some((x) => x.id === capCheck && x.present === true))) {
            res = { ...res, present: null };
          }
          if (res?.present === false) continue; // a build from before the requirement
          if (!res || res.present === null) {
            // Whether this build has the requirement is unknown: a cell the cap would lower is not verified.
            if (RANK[rc.status] < RANK[cell.status] && rc.status !== 'not-planned' && cell.status !== 'not-verified') {
              const at = tag ?? 'this build';
              cell.evidence.push({ kind: 'source', text: `${describe}: ${tag ? `not checked at ${tag}` : 'not checked (no brave-core tag for this build)'}`, url: res?.url ?? null, contrary: false, unknown: true });
              cell.evidence.push({ kind: 'note', text: `Required check not completed at ${at} (${describe}), so it is not verified whether this build needs “${req.name}”, which is ${CELL_LABEL[rc.status].toLowerCase()} here. Without that check the evidence would read: ${CELL_LABEL[cell.status]} — ${cell.summary}`, url: null });
              cell.summary = `The required check could not be completed (${describe}) at ${at}, so it is not verified whether this build needs “${req.name}”, which is ${CELL_LABEL[rc.status].toLowerCase()} here.`;
              cell.status = 'not-verified';
              cell.since = null;
            }
            continue;
          }
          if (RANK[rc.status] < RANK[cell.status]) cell.evidence.push({ kind: 'source', text: `${describe}: present at ${res.tag}`, url: res.url, verifiedAt: res.checkedAt, contrary: false });
        }
        // A dependent cannot have been available earlier than its prerequisite.
        if (!capOnly && cell.status === 'available' && rc.status === 'available' && cell.since && rc.since && compareVersions(rc.since, cell.since) > 0) {
          cell.evidence.push({ kind: 'note', text: `Its earliest ${PLATFORM_NAME[cell.platform]} release note (${cell.since}) predates “${req.name}” becoming available there (${rc.since}).`, url: null });
          cell.summary = `Since ${PLATFORM_NAME[cell.platform]} ${rc.since}, when “${req.name}” became available (an earlier ${cell.since} release note predates it).`;
          cell.since = rc.since;
        }
        // Uncertainty about a prerequisite cannot erase a definite negative fact at this build.
        if (cell.status === 'absent' && rc.status === 'not-verified') continue;
        if (RANK[rc.status] < RANK[cell.status] && rc.status !== 'not-planned') {
          cell.evidence.push({ kind: 'note', text: `Capped by prerequisite “${req.name}”, which is ${CELL_LABEL[rc.status].toLowerCase()} here. Uncapped: ${CELL_LABEL[cell.status]} — ${cell.summary}`, url: null });
          cell.status = rc.status;
          delete cell.scope;
          cell.since = null;
          cell.summary = `Limited by “${req.name}” (${CELL_LABEL[rc.status].toLowerCase()} here): ${rc.summary}`;
          cell.limitedBy = req.id;
        }
      }
    }
  }
  return rows;
}

/** Wording shared with the site (src/site/view.ts) for a server-side switch whose state is unknown. */
export const SERVICE_UNKNOWN_TEXT = 'whether Brave’s server-side switch turns it off for Zcash is unknown: the switch could not be read from its public code';

/**
 * Server-side switches whose state is unknown: not read at all (no service data) or read without finding the
 * setting (disabled: null). A usable cell (available, in build, opt-in) of a row that names such a switch, or that
 * requires (transitively) a row naming one, becomes "not-verified": the build may contain the feature, but whether
 * Brave's backend lets it work for Zcash is unknown. The app-side status is kept as `appStatus` and in the evidence;
 * other statuses are unchanged (a switch cannot make an absent feature present). Returns new rows.
 */
export function applyUnknownServiceSwitches(rows: CapabilityRow[], defs: CapabilityDef[], checks: Record<string, ServiceCheck> | undefined): CapabilityRow[] {
  const defOf = new Map(defs.map((d) => [d.id, d]));
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const unknownSwitches = (id: string) => (defOf.get(id)?.serviceChecks ?? []).filter((sid) => (checks?.[sid]?.disabled ?? null) === null);
  const prereqs = (id: string, seen = new Set<string>()): string[] => {
    for (const r of dependencies(defOf.get(id) ?? {})) {
      if (seen.has(r)) continue;
      seen.add(r);
      prereqs(r, seen);
    }
    return [...seen];
  };
  return rows.map((row) => {
    const own = unknownSwitches(row.id);
    const via = own.length ? null : (prereqs(row.id).map((id) => rowOf.get(id)).find((r): r is CapabilityRow => Boolean(r) && unknownSwitches(r!.id).length > 0) ?? null);
    if (!own.length && !via) return row;
    const cells = row.cells.map((cell): Cell => {
      if (!USABLE.has(cell.status)) return cell;
      const p = PLATFORM_NAME[cell.platform];
      const v = cell.version ? ` ${cell.version}` : '';
      const note = cell.since ?? cell.evidence.find((e) => e.kind === 'release-note' && e.version)?.version ?? null;
      const app = cell.status === 'available' ? `Shipped in the ${p} app${note ? ` (release notes ${note})` : ''}` : cell.status === 'in-build' ? `The code is in ${p}${v} and on by default` : `The code is in ${p}${v} behind a brave://flags option`;
      const unread = own.filter((sid) => !checks?.[sid]);
      const evidence: Evidence[] = [
        ...cell.evidence,
        ...unread.map((sid) => ({ kind: 'service' as const, text: `Brave’s server-side switch for this feature (${sid}) was not read (no service data), so its state is unknown`, url: null, contrary: false, unknown: true })),
        { kind: 'note', text: `Shown as not verified because ${SERVICE_UNKNOWN_TEXT}${via ? ` (it depends on “${via.name}”)` : ''}. App-side status: ${CELL_LABEL[cell.status]} — ${cell.summary}`, url: null },
      ];
      const summary = via ? `Limited by “${via.name}” (not verified here): ${SERVICE_UNKNOWN_TEXT}.` : `${app}, but ${SERVICE_UNKNOWN_TEXT}.`;
      return { ...cell, status: 'not-verified', since: null, summary, evidence, appStatus: cell.status };
    });
    return { ...row, cells };
  });
}

function topoOrder(defs: CapabilityDef[]): CapabilityDef[] {
  const out: CapabilityDef[] = [];
  const seen = new Set<string>();
  const visit = (d: CapabilityDef, stack: Set<string>) => {
    if (seen.has(d.id)) return;
    if (stack.has(d.id)) throw new Error(`capability prerequisite cycle at ${d.id}`);
    stack.add(d.id);
    for (const r of dependencies(d)) {
      const rd = defs.find((x) => x.id === r);
      if (rd) visit(rd, stack);
    }
    stack.delete(d.id);
    seen.add(d.id);
    out.push(d);
  };
  for (const d of defs) visit(d, new Set());
  return out;
}

/**
 * Classify a release-note version against the current Stable version: 'within' (at or below it), 'same-line'
 * (same MAJOR.MINOR as a marketing version that does not identify the build), or 'newer'. Returns null when the
 * current version is missing or not a recognised version, so no note can be admitted.
 */
function noteBound(current: string | null | undefined): ((version: string) => 'within' | 'same-line' | 'newer') | null {
  const m = current?.trim().replace(/^v/, '').match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
  if (!m) return null;
  if (m[3] !== undefined) {
    const exact = `${m[1]}.${m[2]}.${m[3]}`;
    return (v) => (compareVersions(v, exact) <= 0 ? 'within' : 'newer');
  }
  const line = `${m[1]}.${m[2]}`;
  return (v) => {
    const c = compareVersions(v.replace(/^v/, '').split('.').slice(0, 2).join('.'), line);
    return c < 0 ? 'within' : c === 0 ? 'same-line' : 'newer';
  };
}

function matchesDef(def: CapabilityDef, e: ChangelogEntry): boolean {
  if (def.releaseNoteExclude?.test(e.text)) return false;
  if (WITHDRAWAL.test(e.text) || /^(?:fixed|corrected|updated|planned|prepared|improved|reverted)\b|\b(?:will|plans?|planning|preparations?|experimental|not yet|coming soon|except|only|preview|warning|banner)\b/i.test(e.text)) return false;
  if (def.removalSubject && !/^(?:added|enabled|implemented|introduced|restored|re-enabled)\b/i.test(e.text)) return false;
  const knownIssue = def.releaseNoteIssues?.some((i) => e.issueRefs.includes(i));
  if (knownIssue && !def.requireActionMatch) return true;
  return Boolean(def.releaseNoteMatch && (knownIssue || e.zcashRelated) && def.releaseNoteMatch.test(e.text));
}

const WITHDRAWAL = /\b(?:removed|disabled|dropped|suspended|discontinued|deprecated|reverted|unavailable|unsupported|no longer|(?:does |is )?not (?:yet )?(?:available|supported|support))\b/i;

function withdraws(def: CapabilityDef, e: ChangelogEntry): boolean {
  if (!WITHDRAWAL.test(e.text) || /^(?:fixed|corrected|resolved)\b/i.test(e.text) || def.releaseNoteExclude?.test(e.text)) return false;
  if (def.releaseNoteIssues?.some((issue) => e.issueRefs.includes(issue))) return true;
  return e.zcashRelated && !!def.removalSubject?.test(e.text.replace(/\s*\(#[\d #&,]+\)$/, ''));
}

function fmt(v: boolean | null): string {
  return v === true ? 'enabled' : v === false ? 'disabled' : 'unknown';
}

function shortId(id: string): string {
  return id.replace('brave/brave-browser#', 'brave-browser#').replace('brave/brave-core#', 'brave-core#');
}
