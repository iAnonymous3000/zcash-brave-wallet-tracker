import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveCompatibility, walletDecision } from '../src/derive/wallet-compatibility.ts';
import type { SiteData } from '../src/derive/index.ts';
import { networkUpgrades, type NetworkUpgrade } from '../src/lib/network-upgrades.ts';
import { WALLET_NU_VERSION, type WalletNuFacts } from '../src/ingest/sources/wallet-nu.ts';
import type { BraveRelease, ChangelogEntry, ChannelVersion } from '../src/lib/types.ts';
import { rankSearch } from '../src/site/client/logic.ts';
import { searchIndex } from '../src/site/view.ts';

const now = '2026-12-20T00:00:00.000Z';
const upgrades = networkUpgrades({}, now);
const nu = (name: string) => upgrades.find(u => u.name === name)!;
const build = { platform: 'desktop', channel: 'release', version: '1.101.67', tag: 'v1.101.67' } as const;
const prefix = 'https://github.com/brave/brave-core/blob/' + build.tag + '/';
function facts(): WalletNuFacts {
  const root = prefix + 'components/brave_wallet/browser/zcash/';
  return {
    tag: build.tag, version: WALLET_NU_VERSION, checkedAt: now,
    depsUrl: prefix + 'DEPS', consensus: null, forkPin: null, partial: true, gaps: ['unavailable pin'],
    send: { url: root + 'zcash_wallet_service.cc#L15', serializerUrl: root + 'zcash_serializer.cc#L10',
      versions: [5, 6], runtimeBranch: [5, 6], pqFields: null, protoUrl: null,
      pqRecipient: {state:'legacy-only',url: prefix + 'components/brave_wallet/common/zcash_utils.cc#L99'},
      taskUrls: { 5: root + 'zcash_complete_transaction_task_v5.cc#L22', 6: root + 'zcash_complete_transaction_task_v6.cc#L23' } },
  };
}
const sha = 'c'.repeat(40);
function line(text: string, at = 1): ChangelogEntry {
  const file = 'CHANGELOG_DESKTOP.md';
  return { platform: 'desktop', version: build.version, text, file, line: at, section: 'Wallet', zcashRelated: true,
    issueRefs: [], commitSha: sha, permalink: 'https://github.com/brave/brave-browser/blob/' + sha + '/' + file + '#L' + at };
}

test('a deployed upgrade, compatible transaction format or runtime branch lookup is insufficient for wallet support', () => {
  const read = facts();
  const d = (name: string) => walletDecision(build, nu(name), [], null, read);
  assert.equal(d('NU6.3').status, 'partial');
  assert.equal(d('NU7').status, 'unknown');
  assert.equal(d('NU8').status, 'unknown');
  assert.match(d('NU8').detail!, /branch ID at runtime/);
  assert.match(d('NU8').reason, /excludes .tu/);
  assert.match(d('NU8').detail!, /excludes the new .tu/);
  assert.equal(d('NU9').status, 'unknown');
  read.send!.versions.push(7);
  assert.equal(d('NU8').status, 'partial');
  assert.doesNotMatch(d('NU8').reason, /No v7/);
  read.tag = 'v1.101.68';
  assert.equal(d('NU8').status, 'unknown');
  assert.deepEqual(d('NU8').evidence, []);
});

test('only an exact platform release announcement can promote support. Contrary statements stay visible', () => {
  const yes = line('Added support for Zcash NU8.');
  const no = line('Removed Zcash NU8 support.', 2);
  const direct = walletDecision(build, nu('NU8'), [yes], now, facts());
  assert.equal(direct.status, 'announced');
  assert.deepEqual(direct.evidence.map(e => e.url), [yes.permalink]);
  assert.equal(walletDecision(build, nu('NU8'), [no], now, facts()).status, 'unsupported');
  assert.equal(walletDecision(build, nu('NU8'), [yes, no], now, facts()).status, 'conflict');
  for (const other of [{ ...build, channel: 'beta' as const }, { ...build, platform: 'ios' as const },
    { ...build, version: '1.101.68', tag: 'v1.101.68' }, { ...build, version: '1.101', tag: null }]) {
    assert.equal(walletDecision(other, nu('NU8'), [yes], now, facts()).status, 'unknown');
  }
});

function release(version: string, walletPlatforms?: string[]): BraveRelease {
  return { tag: 'v' + version, version, channel: 'beta', name: 'Beta v' + version, chromium: null, publishedAt: now,
    url: 'https://github.com/brave/brave-browser/releases/tag/v' + version, assetPlatforms: ['macos', 'android'], walletPlatforms, prereleaseFlag: false };
}

test('separate OS builds, absent pointers, unassigned assets and future upgrades remain distinct in navigation and search', () => {
  const base: ChannelVersion = { ...build, publishedAt: null, url: 'https://versions.brave.com/', basis: 'version pointer',
    detail: { 'release-macos-arm64': '1.102.99', 'release-windows-x64': '1.101.67' } };
  const ios: ChannelVersion = { ...base, platform: 'ios', detail: {}, tag: null, version: '1.101', inferredTag: build.tag };
  const future: NetworkUpgrade = { ...nu('NU8'), name: 'NU11', id: 'upgrade-nu11', zip: '0999',
    mainnet: { ...nu('NU8').mainnet, height: 9000000, state: 'scheduled' } };
  const site = { channels: [base, ios], upstream: { upgrades: [...upgrades, future], crates: [], releaseRepos: [], advisories: [], zips: {} },
    generatedAt: now, sources: [], capabilities: [], groups: [], items: {}, community: [] } as unknown as SiteData;
  const model = deriveCompatibility({ site, versions: { current: [base, ios], missing: [] }, builds: null, notesReadAt: null,
    releases: { latest: [], unrecognized: [], releases: [release('1.96.1',['android']), release('1.96.2', []), release('1.96.3')] },
    changelogs: { entries: [{ ...line('Added Filecoin support.'), zcashRelated: false, version: '1.62.153' }], latestStable: [], files: [], evidence: [], versionIndex: [
      { platform: 'android', version: '1.85.30', permalink: 'https://github.com/brave/brave-browser/blob/' + sha + '/CHANGELOG_ANDROID.md#L200' },
      { platform: 'ios', version: '1.85.30', permalink: 'https://github.com/brave/brave-browser/blob/' + sha + '/CHANGELOG_ANDROID.md#L200' },
    ] } });
  assert.equal(model.focus,'NU8');
  assert.equal(model.current.length, 10);
  assert.equal(model.current.filter(b => b.tag).length, 2);
  assert.deepEqual(model.current.find(b => b.version === '1.102.99')?.targets, ['macOS arm64']);
  assert.equal(model.current.find(b => b.platform === 'ios' && b.channel === 'release')?.tag, null);
  assert.ok(model.current.every(b => b.decisions.find(d => d.nu === 'NU11')?.status === 'unknown'));
  assert.equal(model.history.length, 2);
  assert.ok(model.history.every(b => b.pending));
  assert.ok(model.current.every(b => !b.pending));
  assert.deepEqual(model.unmappedTags, ['v1.96.2','v1.96.3']);
  assert.ok(model.history.every(b => b.platform === 'android'));
  const search = searchIndex({ ...site, compatibility: model }, [], { feature: id => '/features/'+id+'/', work: id => '/work/'+id+'/', page: path => '/'+path });
  assert.equal(rankSearch(search, 'NU8')[0].u, '/compatibility/');
  assert.equal(rankSearch(search, 'v1.96.1')[0].u, '/compatibility/android/beta/#nu-android-beta-1-96-1');
  assert.equal(rankSearch(search, '1.102.99')[0].u, '/compatibility/#nu-desktop-release-1-102-99');
});
