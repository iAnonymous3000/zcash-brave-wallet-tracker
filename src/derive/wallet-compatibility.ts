// Interpret network compatibility per exact wallet build. Publication time, a newer channel,
// and the existence of an activation height are never substitutes for wallet evidence.
import { desktopTargets, expandBuildTargets, isRetainedBuild } from '../lib/desktop-targets.ts';
import { latestMainnet, type NetworkUpgrade } from '../lib/network-upgrades.ts';
import { CHANNELS, PLATFORMS, type Channel, type Platform, type ChannelVersion, type ChangelogEntry } from '../lib/types.ts';
import { compareVersions } from '../lib/util.ts';
import { walletId, type WalletBuild, type WalletCompatibility, type WalletDecision, type WalletProof } from '../lib/wallet-compatibility.ts';
import type { BraveVersionsData } from '../ingest/sources/brave-versions.ts';
import { isIndexedVersion, type ChangelogsData } from '../ingest/sources/changelogs.ts';
import type { ReleasesData } from '../ingest/sources/releases.ts';
import { isWalletRelease, type WalletBuildsData } from '../ingest/sources/wallet-builds.ts';
import type { DepsData } from '../ingest/sources/deps.ts';
import { datedBy, isValidWalletNuFacts, priorWalletObservation, WALLET_NU_VERSION, type WalletNuFacts } from '../ingest/sources/wallet-nu.ts';
import type { Cell } from './capabilities.ts';
import type { SiteData } from './index.ts';
import { isFinalNuLine, nuStatements } from './nu-statements.ts';

interface Inputs {
  site: Pick<SiteData, 'channels' | 'upstream' | 'sources' | 'capabilities' | 'desktopVariants' | 'generatedAt'>;
  versions: BraveVersionsData | null;
  releases: ReleasesData | null;
  changelogs: ChangelogsData | null;
  builds: WalletBuildsData | null;
  deps?: DepsData | null;
  notesReadAt: string | null;
}

const exact = (v: string | null): v is string => !!v && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
const proof = (label: string, url: string, checkedAt: string | null): WalletProof => ({ label, url, checkedAt });
const versionList = (vs: number[]) => vs.map(v => 'v' + v).join(' and ');
type BuildIdentity = Pick<WalletBuild, 'platform' | 'channel' | 'version' | 'tag'>;

/** A fork may accept an epoch identifier without dispatching any wallet action for it. */
function pinDetail(facts: WalletNuFacts, upgrade: NetworkUpgrade, evidence: WalletProof[]): string {
  const pin = facts.consensus;
  if (!pin || !facts.forkPin) return '';
  const match = pin.upgrades.find(r => r.name === upgrade.name);
  if (!match) return '';
  evidence.push(proof('Brave dependency pin', facts.depsUrl, facts.depsCheckedAt ?? null));
  evidence.push(proof('Library branch ID', match.branchUrl, pin.checkedAt));
  const state = match.placeholder ? 'a placeholder branch ID' : (match.unstable ? 'a conditional branch ID ' : 'branch ID ') + match.branchId;
  const height = match.mainnetHeight;
  if (height !== null) evidence.push(proof('Library mainnet height', match.heightUrl, pin.checkedAt));
  const mismatch = height && upgrade.mainnet.height && height !== upgrade.mainnet.height;
  return 'The pinned library lists ' + state + (height ? ' at height ' + height.toLocaleString('en-US') : ' without a fixed mainnet height') +
    (mismatch ? ', which differs from the deployment document.' : '.');
}

export function walletDecision(build: BuildIdentity, upgrade: NetworkUpgrade, entries: ChangelogEntry[],
  notesReadAt: string | null, facts: WalletNuFacts | null, ironwood?: Cell): WalletDecision {
  const nu = upgrade.name;
  const evidence: WalletProof[] = [];
  const unknown = (reason: string): WalletDecision => ({ nu, status: 'unknown', reason, evidence });
  if (!exact(build.version) || build.tag !== 'v' + build.version)
    return unknown('No exact build tag to check.');
  const statement = nuStatements(entries, build, nu);
  for (const line of statement.evidence) evidence.push(proof(line.text, line.url, notesReadAt));
  if (statement.state === 'conflict') return { nu, status: 'conflict', reason: 'Brave’s release notes disagree about this upgrade.', evidence };
  if (statement.state === 'unsupported') return { nu, status: 'unsupported', reason: 'Brave reports no support in this release.', evidence };
  if (statement.state === 'supported') return { nu, status: 'announced', reason: 'Brave announces support for this build.', evidence };
  let status: WalletDecision['status'] = statement.state;
  let reason = status === 'partial' ? 'Brave announced a specific feature only.' : 'No confirmation for this build.';
  if (statement.state === 'unknown' && statement.evidence.length) reason = 'Mentioned in release notes. Compatibility is unverified.';
  if (!upgrade.zip && !statement.evidence.length) return unknown('Planning only. Wallet support is unverified.');

  // Exact platform defaults are separate from target-independent C++ paths.
  const prefix = 'https://github.com/brave/brave-core/blob/' + build.tag + '/';
  if (nu === 'NU6.3' && ironwood?.claim?.tag === build.tag && ironwood.platform === build.platform &&
      ironwood.channel === build.channel && ironwood.version === build.version &&
      (ironwood.status === 'in-build' || ironwood.status === 'available')) {
    const flag = ironwood.evidence.find(e => e.kind === 'flag' && !e.unknown && !e.contrary &&
      e.url?.startsWith(prefix) && e.text.includes('kZCashIronwoodEnabled'));
    if (flag?.url) {
      evidence.push(proof('Ironwood feature default', flag.url, flag.verifiedAt ?? null));
      status = 'partial';
      reason = 'Ironwood enabled by default.';
    }
  }
  if (!facts || facts.tag !== build.tag || facts.version !== WALLET_NU_VERSION || !facts.checkedAt)
    return { nu, status, reason, evidence };

  const details: string[] = [];
  const send = facts.send;
  const expected = nu === 'NU5' ? 5 : nu === 'NU6.3' ? 6 : nu === 'NU8' ? 7 : null;
  const dispatch = send?.url.startsWith(prefix) && send.serializerUrl?.startsWith(prefix) && send.versions.length > 0;
  if (send && dispatch && (expected || nu === 'NU7')) {
    const formats = versionList(send.versions);
    evidence.push(proof('Send path · ' + formats, send.url, facts.checkedAt), proof('Transaction serialization', send.serializerUrl!, facts.checkedAt));
    if (expected && send.versions.includes(expected)) {
      if (nu === 'NU5' && send.fixedBranch) {
        details.push('The v5 serializer writes ' + send.fixedBranch.branchId + ' as the branch ID.');
        evidence.push(proof('Serialized branch ID', send.fixedBranch.url, facts.checkedAt));
      }
      if (status === 'unknown') {
        status = 'partial';
        reason = 'v' + expected + ' transaction code found.';
      }
      details.push('The tagged code handles ' + formats + ' transactions. This does not verify the entire upgrade.');
    } else if (nu === 'NU7' || nu === 'NU8') {
      // Both deployments keep v5 and v6. An older transaction format alone is not
      // proof of either incompatibility or post-activation signing.
      const legacy = send.versions.filter(v => v === 5 || v === 6);
      const runtime = legacy.filter(v => send.runtimeBranch.includes(v) && send.taskUrls[v]?.startsWith(prefix));
      if (legacy.length) {
        const relevant = versionList(legacy);
        details.push('The upgrade retains ' + relevant + ' transaction ' + (legacy.length > 1 ? 'formats.' : 'format.'));
        if (send.fixedBranch) {
          details.push('The v' + send.fixedBranch.version + ' serializer uses a fixed branch ID (' + send.fixedBranch.branchId + ').');
          evidence.push(proof('Serialized branch ID', send.fixedBranch.url, facts.checkedAt));
        }
        if (runtime.length) {
          details.push('Brave reads the branch ID at runtime for ' + versionList(runtime) + '. The actual server response and a successful send are unverified.');
          for (const v of runtime) evidence.push(proof('v' + v + ' branch ID lookup', send.taskUrls[v], send.taskReadAt?.[v] ?? facts.checkedAt));
        }
        evidence.push(proof('ZIP ' + Number(upgrade.zip) + ' transaction rules', upgrade.document, upgrade.checkedAt));
      }
      if (status === 'unknown') reason = nu === 'NU8'
        ? 'No v7 send path found. Existing sends unverified.'
        : 'Sending after this upgrade is unverified.';
    }
    const recipient = send.pqRecipient;
    if (nu === 'NU8' && recipient?.url.startsWith(prefix)) {
      if (status === 'unknown' && recipient.state === 'legacy-only')
        reason = 'The checked address parser excludes “tu”. Other sends are unverified.';
      details.push(recipient.state === 'legacy-only'
        ? 'The checked address prefix gate excludes the new “tu” format.'
        : 'The checked prefix gate recognizes “tu”. Receiving or spending to this address is unverified.');
      evidence.push(proof('Address prefix check', recipient.url, send.recipientReadAt ?? facts.checkedAt),
        proof('ZIP 273 address format', 'https://zips.z.cash/zip-0273#unified-address-receiver', null));
    }
    if (nu === 'NU8' && send.pqFields && send.protoUrl?.startsWith(prefix)) {
      details.push(send.pqFields.length ? 'The client schema declares ' + send.pqFields.join(', ') + '.' : 'No post-quantum capability flags were found in the checked client schema.');
      evidence.push(proof('Light-client schema', send.protoUrl, send.protoReadAt ?? facts.checkedAt));
    }
  }
  // For previous epochs the library summary is available once per build.
  // A library table alone never establishes a wallet verdict.
  const pin = upgrade.historical && nu !== 'NU6.3' ? '' : pinDetail(facts, upgrade, evidence);
  if (pin) details.push(pin);
  if (facts.partial) details.push('Some build checks are incomplete.');
  else if (!send && facts.gaps.length) details.push('The archived code does not expose a recognized send path.');
  return { nu, status, reason, evidence, ...(details.length ? { detail: details.join(' ') } : {}) };
}

const desktopAssets: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' };

export function deriveCompatibility(input: Inputs): WalletCompatibility {
  const { site, versions, releases, changelogs, builds, notesReadAt } = input;
  const upgrades = site.upstream.upgrades ?? [];
  const focus = latestMainnet(upgrades)?.name ?? null;
  const seen = new Set<string>();
  const entries = new Map<string, ChangelogEntry[]>();
  for (const e of changelogs?.entries ?? []) {
    const key = walletId(e.platform, 'release', e.version);
    if (!entries.has(key)) entries.set(key, []);
    entries.get(key)!.push(e);
  }
  // Partial outages in these sources have per-build clocks. Do not mark a
  // fresh sibling as retained when one unrelated build crosses its threshold.
  const failed = (id: string) => site.sources.some(s => s.id === id && (s.lastOutcome === 'failed'
    || (id !== 'brave-versions' && id !== 'wallet-builds' && !!s.staleSince)));
  const oldest = (times: (string | null | undefined)[]) => times
    .filter((at): at is string => !!at && Date.parse(at) <= Date.parse(site.generatedAt))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const current: WalletBuild[] = [], history: WalletBuild[] = [];
  const unmappedTags: string[] = [];
  const queued = new Set(builds?.archiveQueue ?? []);
  function record(b: Omit<WalletBuild, 'id' | 'decisions' | 'checkedAt'>, archive: boolean, ironwood?: Cell) {
    const id = walletId(b.platform, b.channel, b.version);
    if (seen.has(id)) return;
    seen.add(id);
    const value = b.tag ? builds?.byTag[b.tag] : undefined;
    const observation = priorWalletObservation(value);
    const snapshot = b.tag ? input.deps?.snapshots[b.tag] : undefined;
    const pin = snapshot?.ref === b.tag && !snapshot.carriedFrom?.deps &&
      !snapshot.missing?.includes('deps') && !snapshot.unparsed?.includes('deps') ? snapshot.forkPin : null;
    const valid = observation && b.tag && isValidWalletNuFacts(observation,
      { tag: b.tag, forkPin: pin, historical: archive }, true) && datedBy(observation, site.generatedAt);
    // In v1 a line anchor came from a direct read. A bare DEPS URL was
    // supplied by a separate collector and must keep its own read date.
    let facts = valid ? observation : null;
    if (facts && value?.version === 1) {
      const date = facts.depsUrl.includes('#L') ? facts.checkedAt : pin ? snapshot?.retrievedAt : null;
      facts = { ...facts, depsCheckedAt: oldest([date]) ?? null };
    }
    const decisions = upgrades.map(upgrade => walletDecision(b, upgrade, entries.get(id) ?? [], notesReadAt, facts, ironwood));
    const consensus = facts?.consensus;
    const protocol = consensus ? {
      names: consensus.upgrades.filter(u => !u.placeholder && !u.unstable && u.mainnetHeight !== null).map(u => u.name),
      url: consensus.url, checkedAt: consensus.checkedAt,
    } : undefined;
    const unresolved = b.tag ? builds?.unresolvedSince?.[b.tag] : undefined;
    const incomplete = !!facts?.partial || !!unresolved || (!!value && !valid);
    const retained = b.retained || incomplete || (!!facts && failed('wallet-builds'))
      || (entries.has(id) && failed('brave-changelogs'));
    const retainedSince = oldest([b.retainedSince, unresolved, incomplete || failed('wallet-builds') ? facts?.checkedAt : null,
      entries.has(id) && failed('brave-changelogs') ? notesReadAt : null]);
    const pending = archive && b.tag && (queued.has(b.tag) || !builds || !valid);
    const gaps = value && !valid ? ['Tag evidence failed validation.'] : facts?.gaps;
    (archive ? history : current).push({ ...b, id, retained, checkedAt: facts?.checkedAt ?? null, decisions,
      ...(retainedSince ? { retainedSince } : {}), ...(gaps?.length ? { gaps } : {}),
      ...(pending ? { pending: true, ...(value?.partial ? { retrying: true } : {}) } : {}),
      ...(protocol ? { protocol } : {}) });
  }

  const expanded = expandBuildTargets(site.channels);
  for (const platform of PLATFORMS) for (const channel of CHANNELS) {
    const matches = (v: ChannelVersion) => v.platform === platform && v.channel === channel;
    const base = versions?.current.find(matches);
    const rows = base ? expanded.filter(matches) : [];
    const targets = base ? desktopTargets(base) : [];
    for (const v of rows.length ? rows : [null]) {
      const version = v?.version ?? null;
      const tag = base && exact(version) && v?.tag === 'v' + version ? v.tag : null;
      const os = targets.filter(t => t.version === version);
      const other = site.desktopVariants?.find(row => row.build.tag === tag && row.build.channel === channel && platform === 'desktop');
      const ironwood = (other?.rows ?? site.capabilities).find(row => row.id === 'ironwood')?.cells
        .find(c => c.platform === platform && c.channel === channel && c.version === version);
      const unavailable = !!v && !!base && (failed('brave-versions') || isRetainedBuild(base, v.version));
      const retainedSince = unavailable && base ? oldest([
        ...Object.entries(base.carriedPointers ?? {}).filter(([key]) =>
          platform !== 'desktop' || os.some(t => key === channel + '-' + t.os)).map(([, at]) => at),
        base.iosMapping?.retained ? base.iosMapping.checkedAt : null,
        failed('brave-versions') ? site.sources.find(s => s.id === 'brave-versions')?.lastSuccessAt : null,
      ]) : undefined;
      record({ platform, channel, version, tag, source: v?.url ?? null,
        ...(retainedSince ? { retainedSince } : {}),
        basis: v?.basis ?? 'No published version pointer.', targets: os.map(t => t.label), retained: unavailable || (!!ironwood && failed('brave-flags')) },
      false, ironwood);
    }
  }

  // GitHub release-name channels are independent of the store pointers. Only
  // record a platform for which this exact tag has a recognized asset.
  for (const release of releases?.releases ?? []) {
    if (!isWalletRelease(release) || !release.walletPlatforms) {
      if (exact(release.version)) unmappedTags.push(release.tag);
      continue;
    }
    const platforms = release.walletPlatforms;
    for (const platform of PLATFORMS) {
      const os = [...new Set(platforms.filter(p => Object.hasOwn(desktopAssets, p)).map(p => desktopAssets[p]))];
      if (platform === 'desktop' ? !os.length : !platforms.includes(platform)) continue;
      record({ platform, channel: release.channel, version: release.version, tag: release.tag, source: release.url,
        prerelease: release.prereleaseFlag, basis: 'GitHub release · ' + release.name, targets: platform === 'desktop' ? os : [], retained: failed('brave-releases') }, true);
    }
  }
  // The release-note timeline can extend beyond the retained GitHub release list.
  // For snapshots before version indexing, fall back only to final Zcash lines.
  // An issue reference on an unrelated wallet bullet must never create a build.
  for (const e of changelogs?.versionIndex ? [] : changelogs?.entries ?? []) {
    if (!e.zcashRelated || !isFinalNuLine(e)) continue;
    record({ platform: e.platform, channel: 'release', version: e.version, tag: 'v' + e.version, source: e.permalink,
      basis: 'Platform changelog', targets: [], retained: failed('brave-changelogs') }, true);
  }
  for (const e of changelogs?.versionIndex ?? []) {
    if (!isIndexedVersion(e)) continue;
    record({ platform: e.platform, channel: 'release', version: e.version, tag: 'v' + e.version, source: e.permalink,
      basis: 'Platform changelog', targets: [], retained: failed('brave-changelogs') }, true);
  }
  history.sort((a, b) => compareVersions(b.version!, a.version!) || a.id.localeCompare(b.id));
  // A failed wallet collector may predate a new release. Count pending tags
  // from the rows actually published, including inventory additions.
  const pendingTags = new Set(history.filter(h => h.tag && h.pending).map(h => h.tag)).size;
  return { current, history, focus, upgrades: upgrades.map(u => u.name), pendingTags, unmappedTags };
}
