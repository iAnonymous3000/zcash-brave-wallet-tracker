// Brave GitHub releases -> latest version per channel (from release names).

import type { BraveRelease, Channel, ChannelVersion } from '../../lib/types.ts';
import { compareVersions } from '../../lib/util.ts';
import type { Collector } from '../framework.ts';
import { assetPlatforms, parseReleaseName } from '../parsers.ts';

export interface ReleasesData {
  /** Bounded list of recent releases, newest first. */
  releases: BraveRelease[];
  /** Highest GitHub version per named channel. Storefront and OS pointers can differ. */
  latest: ChannelVersion[];
  unrecognized: string[];
  /** Migration only. A completed scan can leave missing or too-old tags unverified. */
  walletBackfill?: { attempts: number; completed: boolean };
}

const KEEP_DAYS = 400;
const RELEASES_PATH = '/repos/brave/brave-browser/releases?per_page=100';
const NORMAL_PAGES = 4;
const BACKFILL_MAX_PAGE = 8;

interface GitHubRelease {
  tag_name: string;
  name: string | null;
  draft: boolean;
  published_at: string | null;
  html_url: string;
  assets?: { name: string; state?: string }[];
  prerelease: boolean;
}

// Only standard Brave packages qualify a platform for the wallet build inventory.
// GitHub mixes Brave Origin, debug symbols and signatures into the same release.
// Recognize complete package names so none of those imply a browser build.
// This says nothing about rollout, feature parity or network support.
const WALLET_PACKAGES: Record<string, RegExp> = {
  android: /^Brave(?:Mono(?:arm64|arm|x64|x86)|arm64Universal)\.(?:apk|aab)$/i,
  ios: /^brave-core-ios-\d+\.\d+\.\d+\.ipa$/i,
  linux: /^brave-browser(?:-beta|-nightly)?[-_]\d+\.\d+\.\d+(?:_(?:amd64|arm64)\.deb|-\d+\.(?:x86_64|aarch64)\.rpm|-linux-(?:amd64|arm64)\.zip)$/i,
  macos: /^(?:Brave-Browser(?:-Beta|-Nightly)?-(?:arm64|x64|universal)\.(?:dmg|pkg)|brave-v\d+\.\d+\.\d+-darwin-(?:arm64|x64)\.zip)$/i,
  windows: /^(?:BraveBrowser(?:Standalone(?:Silent)?)?(?:Beta|Nightly)?Setup(?:32|Arm64)?\.exe|brave-v\d+\.\d+\.\d+-win32-(?:ia32|x64|arm64)\.zip)$/i,
};

export function walletPlatforms(assets: string[]): string[] {
  return Object.keys(WALLET_PACKAGES).filter((os) => assets.some((name) => WALLET_PACKAGES[os].test(name)));
}

function checkedPackages(r: GitHubRelease): string[] | undefined {
  if (!Array.isArray(r.assets)) return undefined;
  const { channel, version } = parseReleaseName(r.name);
  if (!channel || !version || r.tag_name !== 'v' + version) return [];
  return walletPlatforms(r.assets.filter(a => {
    if (a.state && a.state !== 'uploaded') return false;
    // Some installer names omit the version or channel. Where present,
    // neither may disagree with the release whose assets we are checking.
    const embedded = /\d+\.\d+\.\d+/.exec(a.name)?.[0];
    if (embedded && embedded !== version) return false;
    if (!/^brave-?browser/i.test(a.name)) return true;
    const named = /nightly/i.test(a.name) ? 'nightly' : /beta/i.test(a.name) ? 'beta' : 'release';
    return named === channel;
  }).map(a => a.name));
}

export const releases: Collector<ReleasesData> = {
  id: 'brave-releases',
  name: 'Brave browser GitHub releases',
  url: 'https://github.com/brave/brave-browser/releases',
  schema: 1,
  budget: { 'github-core': 12 },
  async collect(ctx, prev) {
    const { items, truncated } = await ctx.gh.paginate<GitHubRelease>(RELEASES_PATH, NORMAL_PAGES);
    const fresh: BraveRelease[] = [];
    const unrecognized: string[] = [];
    for (const r of items) {
      if (r.draft) continue;
      const parsed = parseReleaseName(r.name);
      if (!parsed.channel) unrecognized.push(`${r.tag_name}: ${String(r.name ?? '').trim().slice(0, 80)}`);
      fresh.push({
        tag: r.tag_name,
        version: parsed.version ?? String(r.tag_name).replace(/^v/, ''),
        channel: parsed.channel,
        name: String(r.name ?? '').replace(/\s+/g, ' ').trim(),
        chromium: parsed.chromium,
        publishedAt: r.published_at ?? null,
        url: r.html_url,
        assetPlatforms: assetPlatforms((r.assets ?? []).map((a) => a.name)),
        walletPlatforms: checkedPackages(r),
        ...(Array.isArray(r.assets) ? { checkedAt: ctx.now } : {}),
        prereleaseFlag: Boolean(r.prerelease),
      });
    }
    // Merge with previously captured releases so evidence survives upstream edits/deletions.
    const byTag = new Map<string, BraveRelease>();
    for (const r of prev?.releases ?? []) byTag.set(r.tag, r);
    for (const r of fresh) byTag.set(r.tag, r);
    const cutoff = Date.parse(ctx.now) - KEEP_DAYS * 86_400_000;
    const all = [...byTag.values()]
      .filter((r) => !r.publishedAt || Date.parse(r.publishedAt) >= cutoff)
      .sort((a, b) => compareVersions(b.version, a.version) || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
    const latest: ChannelVersion[] = [];
    for (const ch of ['release', 'beta', 'nightly'] as Channel[]) {
      const r = all.find((x) => x.channel === ch);
      if (r) latest.push({ channel: ch, platform: 'all', version: r.version, tag: r.tag, publishedAt: r.publishedAt, basis: `GitHub release name "${r.name}"`, url: r.url });
    }
    const limitations: string[] = [];
    // Migrate only retained tags outside the ordinary window. Read one page
    // at a time and give a failed scan one retry on a later refresh. Never
    // import extra releases or change the original cross-platform hints.
    const freshTags = new Set(fresh.map((r) => r.tag));
    const pending = new Map<string, number>();
    all.forEach((r, i) => {
      if (!r.walletPlatforms && !freshTags.has(r.tag)) pending.set(r.tag, i);
    });
    let walletBackfill = prev?.walletBackfill;
    let partial = false;
    if (truncated && pending.size && !walletBackfill?.completed && (walletBackfill?.attempts ?? 0) < 2) {
      walletBackfill = { attempts: (walletBackfill?.attempts ?? 0) + 1, completed: false };
      try {
        for (let page = NORMAL_PAGES + 1; page <= BACKFILL_MAX_PAGE && pending.size; page++) {
          const older = await ctx.gh.paginate<GitHubRelease>(`${RELEASES_PATH}&page=${page}`, 1);
          for (const r of older.items) {
            const i = pending.get(r.tag_name);
            if (i === undefined || r.draft) continue;
            const parsed = parseReleaseName(r.name);
            if (parsed.version !== all[i].version || parsed.channel !== all[i].channel) continue;
            const platforms = checkedPackages(r);
            if (!platforms) continue;
            all[i] = { ...all[i], walletPlatforms: platforms, checkedAt: ctx.now };
            pending.delete(r.tag_name);
          }
          if (!older.truncated) break;
        }
        walletBackfill.completed = true;
      } catch {
        partial = true;
        limitations.push('Could not finish checking older Brave packages. Unread tags retain their earlier platform hints.');
      }
    }
    // Earlier captures only kept broad OS hints. Leave walletPlatforms absent
    // until a tag is re-read. An inspected release with no matching packages is [].
    const unverified = all.filter((r) => !r.walletPlatforms).length;
    if (unverified) limitations.push(`${unverified} GitHub release(s) lack verified Brave package names for wallet compatibility`);
    if (truncated) limitations.push(`Routine checks cover the ${NORMAL_PAGES * 100} most recent GitHub releases.`);
    if (unrecognized.length) limitations.push(`${unrecognized.length} release name(s) did not match Release/Beta/Nightly and were not assigned a channel`);
    return { data: { releases: all, latest, unrecognized: unrecognized.slice(0, 20), walletBackfill }, partial, limitations, itemCount: all.length };
  },
};
