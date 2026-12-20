import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { WalletQa } from '../config/wallet-qa.ts';
import type { SiteData } from '../src/derive/index.ts';
import { networkUpgrades } from '../src/lib/network-upgrades.ts';
import { walletId, type WalletBuild } from '../src/lib/wallet-compatibility.ts';
import { setBase } from '../src/site/components.ts';
import { featurePage, featuresPage } from '../src/site/pages/features.ts';
import { walletActionData, walletActionSummary, walletFeatureSummary } from '../src/site/wallet-actions.ts';

const frozen = JSON.parse(readFileSync(new URL('./fixtures/frozen/derived/site.json', import.meta.url), 'utf8')) as SiteData;
const generatedAt = '2026-12-20T12:00:00Z';
// Synthetic QA only. None of these observations are published.
const pass: WalletQa = {
  platform: 'desktop', channel: 'release', tag: 'v1.234.5', target: 'windows-x64',
  network: 'mainnet', nu: 'NU8', action: 'send-transparent', result: 'pass',
  url: 'https://github.com/brave/brave-browser/issues/123456#issuecomment-12345678',
  testedAt: '2026-12-18T10:00:00Z', reviewedAt: '2026-12-19T10:00:00Z', scope: 'Transparent recipient <example>',
};

function fixture() {
  const d = structuredClone(frozen);
  d.generatedAt = generatedAt;
  d.upstream.upgrades = networkUpgrades({}, generatedAt);
  const b: WalletBuild = {
    platform: 'desktop', channel: 'release', version: '1.234.5', tag: pass.tag, source: null, basis: 'fixture',
    id: walletId('desktop', 'release', '1.234.5'), checkedAt: generatedAt, retained: false,
    targets: ['Windows x64', 'Linux x64'], decisions: [{ nu: 'NU8', status: 'announced', reason: 'Announcement', evidence: [] }],
  };
  const v = d.channels.find(v => v.platform === 'desktop' && v.channel === b.channel)!;
  Object.assign(v, { tag: b.tag, version: b.version, detail: {
    'release-windows-x64': b.version, 'release-linux-x64': b.version, 'release-macos-arm64': '1.234.6',
  } });
  d.compatibility = { current: [b], history: [], focus: 'NU8', upgrades: ['NU8'], pendingTags: 0, unmappedTags: [] };
  return { d, b };
}

test('announcements and empty QA never verify actions, one submission applies only to that target and action', () => {
  const { d, b } = fixture();
  const empty = walletActionData(d, []).current[0];
  assert.ok(empty.targets.flatMap(t => t.checks).every(c => c.status === 'unverified'));
  const { targets } = walletActionData(d, [pass]).current[0];
  assert.deepEqual(targets.map(t => t.target), ['windows-x64', 'linux-x64']);
  assert.deepEqual(targets.flatMap(t => t.checks).filter(c => c.status !== 'unverified').map(c => c.action), ['send-transparent']);
  for (const action of ['send-tu', 'confirm-tu', 'confirm-transparent', 'receive-transparent', 'receive-shielded', 'scan', 'restore', 'migrate']) {
    assert.equal(targets[0].checks.find(c => c.action === action)?.status, 'unverified', action);
  }
  assert.equal(targets[0].checks.find(c => c.action === pass.action)?.status, 'verified');
  assert.equal(b.decisions[0].status, 'announced');
  const out = walletActionSummary(d, b, true, [pass]).value;
  assert.match(out, /Windows x64/);
  assert.match(out, /Transparent recipient &lt;example&gt;/);
  assert.ok(out.includes(pass.url) && out.includes(pass.testedAt));
  assert.doesNotMatch(out, /Linux x64.*Verified/);
});

test('QA requires a current exact match and reviewed, dated Brave comment', () => {
  const { d } = fixture();
  for (const delta of [
    { network: 'testnet' }, { nu: 'NU7' }, { platform: 'ios' }, { target: 'macos-arm64' },
    { channel: 'nightly' }, { tag: 'v1.234.6' }, { scope: ' ' }, { result: 'unknown' },
    { testedAt: '2026-12-16T23:00:00Z' }, { reviewedAt: '2026-12-21T00:00:00Z' },
    { testedAt: '2026-12-20T00:00:00Z' }, { testedAt: '' }, { reviewedAt: 'invalid' },
    { url: 'https://github.com/brave/brave-browser/issues/123456' }, { url: pass.url.replace('github.com', 'example.org') },
  ]) {
    const row = walletActionData(d, [{ ...pass, ...delta } as WalletQa]).current[0];
    assert.ok(row.targets.flatMap(t => t.checks).every(c => c.status === 'unverified'), JSON.stringify(delta));
  }
});

test('retained network or version, missing exact tag and historical builds cannot supply current QA', () => {
  for (const kind of ['stale', 'network', 'tag', 'historical', 'focus', 'carried']) {
    const { d, b } = fixture();
    if (kind === 'stale') b.retained = true;
    if (kind === 'network') d.upstream.upgrades!.find(u => u.name === 'NU8')!.retained = true;
    if (kind === 'tag') b.tag = null;
    if (kind === 'historical') d.compatibility!.current = [];
    if (kind === 'focus') d.compatibility!.focus = 'NU7';
    if (kind === 'carried') d.channels.find(v => v.platform === 'desktop' && v.channel === 'release')!.carriedPointers = { 'release-windows-x64': generatedAt };
    assert.ok(!walletActionSummary(d, b, true, [pass]).value.includes(pass.url), kind);
  }
});

test('failures and conflicting QA remain visible, with both dated records and no upgrade promotion', () => {
  const { d, b } = fixture();
  const fail: WalletQa = { ...pass, result: 'fail', url: pass.url + '1' };
  const cases: [WalletQa[], string][] = [[[fail], 'failed'], [[pass, fail], 'conflict'], [[fail, pass], 'conflict']];
  for (const [rows, status] of cases) {
    const target = walletActionData(d, rows).current[0].targets[0];
    assert.equal(target.checks.find(c => c.action === pass.action)?.status, status);
    const out = walletActionSummary(d, b, true, rows).value;
    assert.ok(out.includes(fail.url));
    if (rows.length === 2) assert.match(out, /Conflicting/);
    assert.equal(b.decisions[0].status, 'announced');
  }
});

test('a disputed later activation cannot make an earlier upgrade test current again', () => {
  const { d, b } = fixture();
  const row = d.upstream.upgrades!.find(r => r.name === 'NU8')!;
  row.mainnet = { ...row.mainnet, state: 'unverified', conflict: true, lastConfirmed: row.mainnet };
  d.compatibility!.focus = 'NU7';
  const prior: WalletQa = { ...pass, nu: 'NU7', testedAt: '2026-11-20T10:00:00Z' };
  assert.equal(walletActionData(d, [prior]).current[0].nu, null);
  assert.ok(!walletActionSummary(d, b, true, [prior]).value.includes(prior.url));
});

test('feature summaries isolate ordinary and tu sends, confirmations, scanning, recovery and migration', () => {
  const { d, b } = fixture();
  for (const [id, action] of [['addresses', 'send-tu'], ['sync', 'scan'], ['migration', 'migrate'], ['shielded', 'restore']] as const) {
    assert.match(walletFeatureSummary(d, b, id, [pass]).value, /unverified/);
    const result = walletFeatureSummary(d, b, id, [{ ...pass, action }]).value;
    assert.ok(result.includes(pass.url));
    assert.doesNotMatch(result, /send mined|address mined|Transparent send submitted/);
  }
  assert.equal(walletFeatureSummary(d, b, 'fees', [pass]).value, '');
});

test('mobile platforms sharing a tag stay separate and an older iOS mapping cannot grant verification', () => {
  const { d, b } = fixture();
  const ios = d.channels.find(c => c.channel === b.channel && c.platform === 'ios')!;
  const mobile = ['ios', 'android'] as const;
  for (const platform of mobile) {
    const pointer = d.channels.find(c => c.channel === b.channel && c.platform === platform)!;
    Object.assign(pointer, { version: b.version, tag: b.tag, carriedPointers: {} });
    d.compatibility!.current.push({ ...b, platform, id: walletId(platform, b.channel, b.version), targets: [] });
  }
  const receipt: WalletQa = { ...pass, platform: 'ios', target: 'ios', action: 'receive-shielded' };
  function verified() {
    return walletActionData(d, [receipt]).current.flatMap(c => c.targets.flatMap(t =>
      t.checks.filter(q => q.status === 'verified').map(q => [t.target, q.action])));
  }
  assert.deepEqual(verified(), [['ios', 'receive-shielded']]);
  ios.iosMapping = { issue: 456, checkedAt: generatedAt, retained: true };
  assert.deepEqual(verified(), []);
});

test('feature rows link to the matching build, distinguish Help Center conflicts and keep iOS rollout dates qualified', t => {
  const { d, b } = fixture();
  setBase('/project/');
  t.after(() => setBase('/'));
  const row = d.capabilities.find(r => r.id === 'shielded')!;
  const desktop = row.cells.find(c => c.platform === 'desktop' && c.channel === 'release')!;
  desktop.version = b.version;
  const android = row.cells.find(c => c.platform === 'android' && c.channel === 'release')!;
  android.status = 'available';
  android.evidence.push({ kind: 'doc', text: 'Unavailable in this article', contrary: true, url: 'https://support.brave.app/example' });
  const matrix = featuresPage(d).value;
  assert.match(matrix, /class="badge s-off"/);
  assert.match(matrix, /class="fx-version">1\.234\.5<\/span>/);
  assert.ok(matrix.includes('href="/project/features/shielded/#build-android-release">Help article disagrees'));
  const detail = featurePage(row, d).value;
  assert.match(detail, /id="build-ios-release">\s*<p class="pc-head">.*iOS Release <span class="mono">/);
  assert.match(detail, /Help Center disagrees/);
  assert.ok(detail.includes('href="/project/compatibility/#' + b.id + '"'));
  for (const id of ['shielded', 'unshielding']) {
    const out = featurePage(d.capabilities.find(r => r.id === id)!, d).value;
    assert.match(out, /1\.89\.144 release note[\s\S]+off by default[\s\S]+field trial[\s\S]+Individual enrollment is unknown[\s\S]+on in 1\.92\.144/);
  }
  desktop.evidence.push({ kind: 'note', text: 'Removed this action.', contrary: true, url: 'https://example.org/removed' });
  assert.match(featuresPage(d).value, /#build-desktop-release">Release warning/);
  assert.match(featurePage(row, d).value, /pc-conflict.*Removed this action/);
});
