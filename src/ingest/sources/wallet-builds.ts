// Collect exact tags once. A GitHub release is evidence for the archive, never a substitute
// for a missing store pointer. Immutable tag evidence survives the release feed's age cutoff.
import { DESKTOP_OS, expandBuildTargets } from '../../lib/desktop-targets.ts';
import type { BraveRelease, Channel, ChannelVersion } from '../../lib/types.ts';
import { compareVersions } from '../../lib/util.ts';
import type { Collector, Ctx } from '../framework.ts';
import { braveVersions } from './brave-versions.ts';
import { changelogs, isIndexedVersion } from './changelogs.ts';
import { braveDeps, DEPS_RESOLVER, type DepsData } from './deps.ts';
import { releases as releaseInventory } from './releases.ts';
import { collectWalletNu, datedBy, isValidWalletNuFacts, priorWalletObservation, WALLET_NU_VERSION, type WalletNuData, type WalletNuTarget } from './wallet-nu.ts';

export interface WalletBuildsData extends WalletNuData {
  currentTags: string[];
  /** Historical tags still to check or retry, in rotation order. */
  archiveQueue: string[];
  pendingTags: number;
  /** First incomplete attempt for each currently published tag. */
  unresolvedSince: Record<string, string>;
}

const ARCHIVE_BATCH = 8;
const EXTRA_CACHE_TAGS = 128;
const CURRENT_LIMIT = 3 * (DESKTOP_OS.length + 2); // three channels, plus Android and iOS
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const channelKnown = (c: unknown): c is Channel => c === 'release' || c === 'beta' || c === 'nightly';
const exact = (r: { version: string; tag: string | null }): r is { version: string; tag: string } =>
  typeof r.version === 'string' && versionPattern.test(r.version) && r.tag === 'v' + r.version;

export function isWalletRelease(row: BraveRelease): row is BraveRelease & { channel: Channel } {
  const platforms = row?.walletPlatforms;
  return !!row && channelKnown(row.channel) && exact(row) && Array.isArray(platforms)
    && platforms.some(p => ['windows', 'macos', 'linux', 'android', 'ios'].includes(p));
}

function currentBuilds(rows: ChannelVersion[], limitations: string[]) {
  const tags = new Set<string>();
  for (const row of rows) {
    if (!row || !channelKnown(row.channel) || !['desktop', 'android', 'ios'].includes(row.platform)
        || !Array.isArray(row.unavailablePointers ?? []) || !Array.isArray(row.notPublishedPointers ?? [])) {
      throw new Error('Invalid current Brave version record');
    }
    if (row.tag === null && typeof row.version === 'string' && (/^\d+\.\d+$/.test(row.version)
        || (row.platform === 'ios' && row.channel === 'release' && versionPattern.test(row.version)))) {
      limitations.push(row.platform + ' ' + row.channel + ': marketing version only, no exact build to inspect');
      continue;
    }
    if (!exact(row)) throw new Error('Brave build tag and version disagree or are malformed');
    for (const build of expandBuildTargets([row])) {
      if (exact(build)) tags.add(build.tag);
    }
  }
  if (tags.size > CURRENT_LIMIT) throw new Error('More distinct current builds than published pointers');
  return [...tags];
}

// A pin from master, a different tag, or an unresolved DEPS component cannot stand
// in for this build. The tag reader will fetch the exact DEPS file if necessary.
function pinFor(deps: DepsData | undefined, tag: string, now: string): Pick<WalletNuTarget, 'forkPin' | 'pinReadAt'> {
  const snapshot = deps?.snapshots?.[tag];
  const pin = snapshot?.forkPin;
  if (!snapshot || snapshot.ref !== tag || snapshot.resolver !== DEPS_RESOLVER ||
      snapshot.links?.deps !== 'https://github.com/brave/brave-core/blob/' + tag + '/DEPS' ||
      snapshot.carriedFrom?.deps || [snapshot.missing, snapshot.unparsed].some(a => a && (!Array.isArray(a) || a.includes('deps'))) ||
      !pin || !['brave/librustzcash', 'zcash/librustzcash'].includes(pin.repo) ||
      typeof pin.sha !== 'string' || !/^[a-f0-9]{40}$/.test(pin.sha) ||
      !(Date.parse(snapshot.retrievedAt) <= Date.parse(now))) return { forkPin: null };
  return { forkPin: { repo: pin.repo, sha: pin.sha }, pinReadAt: snapshot.retrievedAt };
}

function source<T>(ctx: Ctx, collector: Collector<T>) {
  const env = ctx.get<T>(collector.id);
  return env?.sourceId === collector.id && env.schema === collector.schema ? env.data : undefined;
}

/** Reserve early slots for newly arrived releases and one retry. Older work advances
 * even under a steady stream of new releases or repeated failures on the same tag. */
function rotation(candidates: string[], previous: string[], cache: WalletNuData, channels: Map<string, Channel>) {
  const eligible = new Set(candidates);
  const waiting = new Set(previous.filter(tag => eligible.has(tag)));
  const fresh = candidates.filter(tag => !waiting.has(tag));
  const queue = [...waiting, ...fresh];
  const retries = queue.filter(tag => cache.byTag[tag]?.partial);
  const unchecked = queue.filter(tag => !cache.byTag[tag]?.partial);
  const arrivals = fresh.filter(tag => channels.has(tag)).slice(0, 2);
  const upgrades = unchecked.filter(tag => cache.byTag[tag] && cache.byTag[tag].version !== WALLET_NU_VERSION);
  // Give every channel and older changelogs a turn, even with continuous
  // arrivals and retries. The remaining slots follow the saved FIFO order.
  const lanes = new Map<Channel | undefined, string>();
  for (const tag of unchecked) {
    const lane = channels.get(tag);
    if (!lanes.has(lane)) lanes.set(lane, tag);
  }
  const batch = [...new Set([...arrivals, ...retries.slice(0, 1), ...lanes.values(),
    ...upgrades.slice(0, 1), ...unchecked, ...retries])].slice(0, ARCHIVE_BATCH);
  return { queue, batch };
}

export const walletBuilds: Collector<WalletBuildsData> = {
  id: 'wallet-builds',
  name: 'Wallet network-upgrade evidence by Brave build',
  url: 'https://github.com/brave/brave-core/tree/master/components/brave_wallet/browser/zcash',
  schema: 1,
  dependsOn: [braveVersions.id, releaseInventory.id, braveDeps.id, changelogs.id],
  budget: { 'wallet-builds': (CURRENT_LIMIT + ARCHIVE_BATCH) * 9 },
  async collect(ctx, prev) {
    const versions = source(ctx, braveVersions);
    if (!Array.isArray(versions?.current) || !versions.current.length) throw new Error('Current Brave build inventory unavailable');
    const releases = source(ctx, releaseInventory);
    const index = source(ctx, changelogs)?.versionIndex;
    const deps = source(ctx, braveDeps);
    const limitations: string[] = [];
    const currentTags = currentBuilds(versions.current, limitations);
    const current = new Set(currentTags);
    const target = (tag: string): WalletNuTarget => ({ tag, ...pinFor(deps, tag, ctx.now), historical: !current.has(tag) });
    const prior: WalletNuData = { byTag: {} };
    const removed: string[] = [];
    const validDate = (value: string | null) => typeof value === 'string' && Date.parse(value) <= Date.parse(ctx.now);
    for (const [tag, facts] of Object.entries(prev?.byTag ?? {})) {
      // Never surface cached evidence with an incompatible schema, tag or pin as a new fact.
      const observation = current.has(tag) ? facts : priorWalletObservation(facts);
      if (observation && isValidWalletNuFacts(observation, target(tag), true) && datedBy(observation, ctx.now)) {
        prior.byTag[tag] = facts;
      } else removed.push('byTag.' + tag);
    }

    const records = Array.isArray(releases?.releases) ? releases.releases : null;
    const available = records !== null;
    const eligible = records?.filter(isWalletRelease) ?? [];
    if (records && eligible.length < records.length) limitations.push((records.length - eligible.length) + ' release record(s) without a matching tag, channel and platform asset skipped');
    const named = new Set(eligible.sort((a, b) =>
      Number(b.channel === 'release') - Number(a.channel === 'release') || compareVersions(b.version, a.version),
    ).map(r => r.tag));
    // Final changelogs cover earlier stable builds outside the GitHub release window.
    // Older source snapshots have no index. Draft issues cannot supply these tags.
    const indexed = Array.isArray(index) ? index.filter(isIndexedVersion).map(row => 'v' + row.version) : [];
    const history = new Set([...named, ...indexed.sort((a, b) => compareVersions(b, a))]);
    const archive = [...history].filter(tag => !current.has(tag) && !isValidWalletNuFacts(prior.byTag[tag], target(tag)));
    const previous = Array.isArray(prev?.archiveQueue) ? prev.archiveQueue : [];
    const { queue, batch } = rotation(archive, previous, prior, new Map(eligible.map(r => [r.tag, r.channel])));
    const checked = await collectWalletNu(ctx, [...currentTags, ...batch].map(target), prior);
    const { byTag } = checked.data;
    limitations.push(...checked.limitations);

    // Absorb temporary inventory changes without keeping every expired Nightly
    // forever. Never evict referenced tags or trim during an inventory outage.
    if (available && Array.isArray(index)) {
      const unused = Object.keys(byTag).filter(tag => !current.has(tag) && !history.has(tag));
      for (const tag of unused.slice(0, Math.max(0, unused.length - EXTRA_CACHE_TAGS))) {
        delete byTag[tag];
        removed.push('byTag.' + tag);
      }
    }
    const unresolvedSince: Record<string, string> = {};
    for (const tag of currentTags) {
      if (isValidWalletNuFacts(byTag[tag], target(tag))) continue;
      const since = prev?.unresolvedSince?.[tag];
      unresolvedSince[tag] = since && validDate(since) ? since : ctx.now;
    }
    for (const tag of Object.keys(prev?.unresolvedSince ?? {})) {
      if (!unresolvedSince[tag]) removed.push('unresolvedSince.' + tag);
    }
    const failed = Object.keys(unresolvedSince);
    const staleSince = Object.values(unresolvedSince).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    // Archive reads never set the current-build stale clock. A missing old layout
    // is a completed (limited) observation, while an interrupted read goes to the tail.
    const retry = batch.filter(tag => !isValidWalletNuFacts(byTag[tag], target(tag)));
    const archiveQueue = [...queue.filter(tag => !batch.includes(tag)), ...retry];
    if (!available) {
      limitations.push('GitHub release inventory unavailable. Only indexed historical builds could be checked.');
      for (const tag of new Set(previous)) {
        if (typeof tag === 'string' && /^v\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(tag) && !current.has(tag) && !history.has(tag)) archiveQueue.push(tag);
      }
    }
    const limited = [...history].filter(tag => !current.has(tag) && byTag[tag]?.gaps.length && !byTag[tag]?.partial);
    if (limited.length) limitations.push(limited.length + ' historical build(s) have limited evidence in older source layouts');
    const incomplete = archiveQueue.filter(tag => byTag[tag]?.partial).length;
    if (archiveQueue.length) limitations.push(archiveQueue.length + ' historical build(s) pending, including ' + incomplete + ' incomplete read(s) queued for retry');
    if (failed.length) limitations.push('Incomplete current build evidence: ' + failed.join(', '));
    return {
      data: { byTag, currentTags, archiveQueue, pendingTags: archiveQueue.length, unresolvedSince },
      itemCount: Object.keys(byTag).length,
      partial: !available || failed.length > 0 || incomplete > 0 || retry.length > 0 || checked.partial,
      limitations,
      removed,
      ...(staleSince ? { staleSince, staleWhat: 'current build evidence for ' + failed.join(', ') } : {}),
    };
  },
};
