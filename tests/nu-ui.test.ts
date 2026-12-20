import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SiteData } from '../src/derive/index.ts';
import { expandBuildTargets } from '../src/lib/desktop-targets.ts';
import { networkUpgrades } from '../src/lib/network-upgrades.ts';
import type { Channel, Platform } from '../src/lib/types.ts';
import { walletId, type WalletBuild } from '../src/lib/wallet-compatibility.ts';
import { setBase } from '../src/site/components.ts';
import { compatibilityPage, walletOverview } from '../src/site/pages/compatibility.ts';
import { homePage } from '../src/site/pages/home.ts';
import { releasesPage } from '../src/site/pages/releases.ts';

const frozen = JSON.parse(readFileSync(new URL('./fixtures/frozen/derived/site.json', import.meta.url), 'utf8')) as SiteData;
const checkedAt = '2026-12-20T12:00:00Z';

function build(platform: Platform, channel: Channel, version: string): WalletBuild {
  return {
    id: walletId(platform, channel, version), platform, channel, version, tag: 'v' + version, checkedAt,
    source: 'https://example.org/release/' + version, targets: [], basis: 'Platform changelog', retained: false,
    decisions: ['NU6.3', 'NU7', 'NU8', 'NU9', 'NU10'].map(nu => ({ nu, reason: 'No confirmation for this build.', evidence: [], status: 'unknown' })),
  };
}

function fixture() {
  const d = structuredClone(frozen);
  d.upstream.upgrades = networkUpgrades({}, checkedAt);
  const base = d.channels.find(c => c.platform === 'desktop' && c.channel === 'beta')!;
  const [, other] = expandBuildTargets([base]);
  d.desktopVariants = [{ build: other, rows: d.capabilities }];
  const first = build('desktop', 'beta', base.version);
  const second = build('desktop', 'beta', other.version);
  first.targets = ['Linux x64'];
  first.retained = true;
  second.targets = ['macOS arm64'];
  second.decisions[0] = {
    nu: 'NU6.3', status: 'partial', reason: 'Ironwood default enabled.', detail: 'A setting alone cannot confirm a successful send.',
    evidence: [{ label: 'Source <tag>', url: 'https://example.org/build/a?x=1&y=2', checkedAt }],
  };
  second.protocol = { names: ['NU5', 'NU6'], url: 'https://example.org/consensus', checkedAt };
  const older = build('ios', 'release', other.version);
  older.pending = true;
  older.checkedAt = null;
  d.compatibility = {
    current: [first, second], history: [older], upgrades: first.decisions.map(q => q.nu), focus: 'NU8',
    pendingTags: 1, unmappedTags: ['unmapped <tag>'],
  };
  return { d, first, second, older };
}

test('overview switches exact upgrade evidence with desktop targets and never borrows from another build', () => {
  const { d, first, second } = fixture();
  const home = homePage(d, [], []).value;
  const heads = home.split('<div class="build-head" data-k="');
  const floor = heads.find(h => h.startsWith('desktop/beta"'))!;
  const variant = heads.find(h => h.startsWith('desktop/beta@' + second.version + '"'))!;
  assert.ok(floor.includes('href="/compatibility/#' + first.id + '"'));
  assert.match(floor, /Last known reading/);
  assert.doesNotMatch(floor, /Ironwood default enabled/);
  assert.ok(variant.includes('href="/compatibility/#' + second.id + '"'));
  assert.match(variant, /NU6\.3 · Ironwood.*Limited evidence/);
  assert.match(variant, /data-nu="NU8" data-verdict="unknown".*Latest mainnet.*Unverified/);
  assert.match(variant, /Ironwood default enabled/);
  assert.match(variant, /NU8<\/strong> · No confirmation for this build/);
  assert.doesNotMatch(variant, /Last known reading/);
  assert.match(walletOverview(d, 'android', 'beta', second.version).value, /unverified for this build/);
});

test('current announcements exclude pre-release builds, history, stale results and versions without a tag', () => {
  const { d, second: beta, older } = fixture();
  const first = build('ios', 'release', '2.3.4');
  const second = build('android', 'release', '2.3.4');
  first.retained = true;
  d.compatibility!.current.push(first, second);
  first.decisions[2].status = older.decisions[2].status = beta.decisions[2].status = 'announced';
  d.renderInputs = { timelines: {}, changelogs: { files: [], evidence: [], versionIndex: [
    { platform: 'android', version: '2.3.4', permalink: 'https://github.com/brave/brave-browser/blob/' + 'a'.repeat(40) + '/CHANGELOG_ANDROID.md#L8' },
  ] } };
  const omitted = compatibilityPage(d).value;
  assert.match(omitted, /no explicit NU8 support announcement in 1 matched final changelog/);
  assert.match(omitted, /Beta and Nightly show code evidence only/);
  assert.match(omitted, /Excluded 1 Release build/);
  first.retained = false;
  const draft = compatibilityPage(d).value;
  assert.match(draft, /Final notes pending for iOS 2.3.4/);
  assert.doesNotMatch(draft, /Brave announced NU8/);
  d.renderInputs.changelogs.versionIndex!.push({ platform: 'ios', version: '2.3.4',
    permalink: 'https://github.com/brave/brave-browser/blob/' + 'b'.repeat(40) + '/CHANGELOG_iOS.md#L8' });
  second.decisions[2].status = 'conflict';
  const out = compatibilityPage(d).value;
  assert.match(out, /NU8 support for 1 of 2 current Release builds/);
  assert.match(out, /Sources conflict for 1 build/);
  assert.doesNotMatch(compatibilityPage(d, older).value, /NU8 support for 1 of 2 current Release builds/);
  const notes = d.sources.find(s => s.id === 'brave-changelogs')!;
  notes.lastOutcome = 'partial';
  assert.match(compatibilityPage(d).value, /release-note check is incomplete/);
  notes.lastOutcome = 'ok';
  first.tag = null;
  second.retained = true;
  assert.match(compatibilityPage(d).value, /Current NU8 announcements are unverified/);
});

test('mainnet evidence, detailed action checks, library declarations and proposals stay distinct', () => {
  const { d, first, second, older } = fixture();
  const out = compatibilityPage(d).value;
  assert.match(out, /Latest mainnet upgrade · NU8/);
  assert.match(out, /Activated <time datetime="2026-12-17".*Block 3,685,000/);
  assert.ok(!out.includes(older.id));
  assert.ok(out.includes('id="' + first.id + '"'));
  const row = out.split('data-nu-build="' + second.id + '"')[1].split('</details>')[0];
  const [summary, proof] = row.split('</summary>');
  assert.match(summary, /macOS arm64/);
  assert.doesNotMatch(summary, /NU9|NU10|Linux x64/);
  assert.match(proof, /A setting alone cannot confirm a successful send/);
  assert.match(proof, /Checked <time datetime="2026-12-20T12:00:00Z"[\s\S]*href="https:\/\/example.org\/build\/a\?x=1&amp;y=2".*Source &lt;tag&gt;/);
  assert.match(proof, /Library declarations.*NU5, NU6.*alone cannot establish/);
  assert.match(proof, /Proposals.*NU9.*Unverified.*NU10.*Unverified/);
  assert.match(out, /unmapped &lt;tag&gt;/);
  assert.match(out, /href="\/data\/compatibility.json" download/);
  assert.match(out, /href="\/upstream\/#network-h"/);
  d.upstream.upgrades!.find(n => n.name === 'NU8')!.retained = true;
  assert.match(compatibilityPage(d).value, /Last known mainnet upgrade · NU8/);
  d.compatibility!.focus = null;
  assert.match(compatibilityPage(d).value, /Latest mainnet upgrade unverified/);
});

test('release links preserve base path, platform, historical channel and both mixed versions', t => {
  const { d, first, second, older } = fixture();
  setBase('/project/');
  t.after(() => setBase('/'));
  const out = releasesPage(d, [older, second].map(b => ({ platform: b.platform, version: b.version!, lines: [] })), []).value;
  for (const b of [first, second]) assert.ok(out.includes('href="/project/compatibility/#' + b.id + '"'));
  const ios = out.split('<li class="rel-v"')[1];
  assert.ok(ios.includes('href="/project/compatibility/ios/release/#' + older.id + '"'));
  assert.ok(!ios.includes(second.id));
  assert.ok(out.split('<li class="rel-v"')[2].includes('href="/project/compatibility/#' + second.id + '"'));
  const archive = compatibilityPage(d, { platform: 'ios', channel: 'release' }).value;
  assert.ok(archive.includes('id="' + older.id + '"'));
  assert.ok(!archive.includes(second.id));
  assert.match(archive, /href="\/project\/compatibility\/#ios"/);
  assert.match(archive, /Tag check pending/);
  assert.match(archive, /GitHub packages can appear before a public rollout/);
  assert.match(compatibilityPage(d, { platform: 'android', channel: 'release' }).value, /No other builds/);
});

test('earlier deployments stay in each evidence disclosure while Ironwood remains visible', () => {
  const { d, second, older } = fixture();
  const earlier = ['NU5', 'NU6', 'NU6.1', 'NU6.2'];
  d.compatibility!.upgrades.unshift(...earlier);
  for (const nu of earlier) {
    for (const b of [second, older]) b.decisions.push({ nu, status: 'unknown', reason: 'Historical check unavailable.', evidence: [] });
  }
  for (const [b, doc] of [[second, compatibilityPage(d)], [older, compatibilityPage(d, older)]] as const) {
    const [summary, evidence] = doc.value.split('data-nu-build="' + b.id + '"')[1].split('</details>')[0].split('</summary>');
    assert.match(summary, /data-nu="NU6\.3"/);
    assert.match(evidence, /Earlier upgrades.*NU5.*NU6\.2/);
    assert.match(evidence, /Historical check unavailable/);
    for (const nu of earlier) assert.ok(!summary.includes('data-nu="' + nu + '"'));
  }
  const home = walletOverview(d, second.platform, second.channel, second.version).value;
  assert.match(home, /NU6\.3 · Ironwood/);
  assert.doesNotMatch(home, /NU5|NU6\.2/);
});

test('the static archive groups identical unknown reasons and keeps 500 versions compact', () => {
  const { d } = fixture();
  const names = d.upstream.upgrades!.map(row => row.name);
  d.compatibility!.upgrades = names;
  d.compatibility!.history = Array.from({ length: 500 }, (_, i) => ({
    ...build('android', 'nightly', '1.105.' + i),
    decisions: names.map(nu => ({ nu, reason: 'No confirmation for this build.', evidence: [], status: 'unknown' })),
  }));
  const out = compatibilityPage(d, { platform: 'android', channel: 'nightly' }).value;
  assert.equal(out.match(/data-nu-build=/g)?.length, 500);
  assert.equal(out.match(/No confirmation for this build\./g)?.length, 1500, 'one explanation per build for each of primary, earlier and planning upgrades');
  assert.ok(out.indexOf('nu-android-nightly-1-105-499') < out.indexOf('nu-android-nightly-1-105-5"'));
  assert.match(out, /<summary>[\s\S]*?Unverified[\s\S]*?<\/summary>/);
  assert.ok(Buffer.byteLength(out) < 1_000_000);
  assert.doesNotMatch(out, /<script| hidden[ >]/);
});
