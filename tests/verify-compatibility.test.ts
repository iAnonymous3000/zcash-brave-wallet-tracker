import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { verifyCompatibility } from '../scripts/verify-compatibility.ts';
import type { SiteData } from '../src/derive/index.ts';
import { CHANNELS, PLATFORMS, type Channel, type Platform } from '../src/lib/types.ts';
import { networkUpgrades, type NetworkUpgrade } from '../src/lib/network-upgrades.ts';
import { walletId, type WalletBuild, type WalletCompatibility } from '../src/lib/wallet-compatibility.ts';
import { compatibilityPage } from '../src/site/pages/compatibility.ts';

// Synthetic releases. Exercise the actual renderer, but construct expectations
// independently of the collector and decision engine.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'zbt-compatibility-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const generatedAt = '2026-10-05T00:00:00Z';
  const checkedAt = '2025-05-01T00:00:00Z';
  const nu = 'NU37.1';
  const document = 'https://zips.z.cash/zip-0998';
  const chain = { state: 'scheduled' as const, height: 9000000, evidence: document, checkedAt };
  const future: NetworkUpgrade = { id: 'upgrade-nu37-1', name: nu, document, checkedAt, status: 'Draft',
    zip: '0998', title: 'A future upgrade', mainnet: chain, testnet: chain };
  const upgrades = networkUpgrades({ upgrades: [future] });
  const build = (platform: Platform, channel: Channel, version: string | null, targets: string[] = []): WalletBuild => ({
    id: walletId(platform, channel, version), platform, channel, version, targets, basis: 'Source record',
    retained: true, tag: version ? 'v' + version : null, checkedAt,
    source: version ? 'https://versions.brave.com/latest/' + channel + '-' + version : null,
    decisions: upgrades.map(u => ({ nu: u.name, status: 'unknown', reason: 'Unverified <evidence> & context.', evidence: [] })),
  });
  const desktop = build('desktop', 'beta', '2.2.1', ['Windows x64']);
  const other = build('desktop', 'beta', '2.2.3', ['macOS arm64']);
  const archive = build('ios', 'release', '2.1.0');
  archive.source = 'https://github.com/brave/brave-browser/releases/tag/' + archive.tag;
  const text = 'Added support for Zcash ' + nu + '.';
  const url = 'https://github.com/brave/brave-browser/blob/' + 'b'.repeat(40) + '/CHANGELOG_iOS.md#L9';
  const announcement = archive.decisions.find(d => d.nu === nu)!;
  Object.assign(announcement, { status: 'announced', reason: 'Brave announced support.', evidence: [{ label: text, url, checkedAt }] });
  const model: WalletCompatibility = {
    upgrades: upgrades.map(u => u.name), focus: null, pendingTags: 1, unmappedTags: [],
    current: PLATFORMS.flatMap(p => CHANNELS.flatMap(c => p === 'desktop' && c === 'beta' ? [desktop, other] : [build(p, c, null)])),
    history: [archive],
  };
  const site = {
    schema: 1, mode: 'fixture', generatedAt, rulesVersion: 20, compatibility: model,
    upstream: { upgrades }, capabilities: [],
    channels: [{ platform: 'desktop', channel: 'beta', version: desktop.version, tag: desktop.tag, basis: 'Public pointers',
      url: desktop.source, publishedAt: null, detail: { 'beta-windows-x64': desktop.version, 'beta-macos-arm64': other.version } }],
    renderInputs: { timelines: {},
      packages: [{ tag: archive.tag, version: archive.version, channel: 'release', walletPlatforms: ['ios'], prereleaseFlag: false }],
      changelogs: { files: [{ file: 'CHANGELOG_iOS.md', platform: 'ios', commitSha: 'b'.repeat(40) }],
      entries: [{ platform: 'ios', version: archive.version, text, permalink: url, file: 'CHANGELOG_iOS.md', commitSha: 'b'.repeat(40),
        section: 'Wallet', line: 9, issueRefs: [], zcashRelated: true }], versionIndex: [], evidence: [{ kind: 'changelog', source: 'CHANGELOG_iOS.md',
      text, platform: 'ios', version: archive.version, permalink: url, goneSince: null }] } },
  } as unknown as SiteData;
  other.source = 'https://versions.brave.com/latest/beta-macos-arm64.version';
  const write = (file: string, value: string) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  const main = 'compatibility/index.html';
  const ios = 'compatibility/ios/release/index.html';
  const json = join('data', 'compatibility.json');
  function render() {
    write(json, JSON.stringify({ generatedAt: site.generatedAt, rulesVersion: site.rulesVersion, ...model }));
    write('upstream/index.html', '<section id="network-h">' + upgrades.map(u => '<h3 id="' + u.id + '"></h3>').join('') + '</section>');
    write(main, compatibilityPage(site).value);
    for (const platform of PLATFORMS) for (const channel of CHANNELS) {
      write('compatibility/' + platform + '/' + channel + '/index.html', compatibilityPage(site, { platform, channel }).value);
    }
  }
  function change(file: string, before: string, after: string) {
    const original = readFileSync(join(root, file), 'utf8');
    assert.ok(original.includes(before), 'test mutation must match ' + before);
    write(file, original.replace(before, after));
  }
  return { site, model, root, main, ios, json, nu, announcement, other, render, change, verify: () => verifyCompatibility(root, site) };
}

test('compatibility publication checks unknown slots, stale evidence, split builds, every archive and future upgrades', t => {
  const f = fixture(t);
  f.render();
  assert.equal(f.verify(), 11 * f.model.upgrades.length);
  f.change(f.json, f.site.generatedAt, '2026-10-06T00:00:00Z');
  assert.throws(f.verify, /compatibility JSON/);
  f.render();
  rmSync(join(f.root, 'compatibility', 'android', 'nightly', 'index.html'));
  assert.throws(f.verify, /ENOENT/);
});

test('compatibility publication rejects duplicated, missing or mismatched HTML even when JSON is intact', t => {
  const f = fixture(t);
  for (const [page, before, after, error] of [
    [f.main, 'data-nu-build="' + f.other.id + '"', 'data-nu-build="different"', /platform section/],
    [f.main, '<strong>2.2.3</strong>', '<strong>2.2.1</strong>', /wrong version or channel/],
    [f.main, 'data-nu="' + f.nu + '"', 'data-nu="NU999"', /rendered upgrades/],
    [f.main, 'upstream/#network-h', 'upstream/#gone', /unresolved compatibility link/],
    [f.ios, 'data-verdict="announced"', 'data-verdict="unknown"', /rendered verdict/],
    [f.ios, 'Support announced</span>', 'Unverified</span>', /rendered verdict label/],
    [f.ios, 'Brave announced support.', 'Unverified.', /rendered reason/],
    [f.ios, 'CHANGELOG_iOS.md#L9', 'CHANGELOG_ANDROID.md#L9', /evidence link/],
    [f.ios, '<span>Checked <time datetime="2025-', '<span>Checked <time datetime="2026-', /evidence link/],
    [f.ios, 'iOS Release history', 'Android Release history', /archive heading/],
  ] as const) {
    f.render();
    f.change(page, before, after);
    assert.throws(f.verify, error);
  }
});

test('a single build code path requires both serializer and dispatch evidence from the exact tag', t => {
  const f = fixture(t);
  const row = f.other;
  // Supply a synthetic deployment if this build of the fixture lacks the v7 upgrade.
  if (!f.model.upgrades.includes('NU8')) {
    const sample = f.site.upstream.upgrades!.find(u => u.name === f.nu)!;
    f.site.upstream.upgrades!.push({ ...sample, name: 'NU8', id: 'upgrade-nu8', historical: false });
    f.model.upgrades.push('NU8');
    for (const b of [...f.model.current, ...f.model.history]) b.decisions.push({
      nu: 'NU8', status: 'unknown', reason: 'No exact release reading.', evidence: [],
    });
  }
  const d = row.decisions.find(q => q.nu === 'NU8')!;
  const prefix = 'https://github.com/brave/brave-core/blob/' + row.tag + '/components/brave_wallet/browser/zcash/';
  d.status = 'partial';
  d.reason = 'v7 transaction code found.';
  d.evidence.push({ label: 'Send path · v7', url: prefix + 'zcash_wallet_service.cc#L12', checkedAt: row.checkedAt });
  f.render();
  assert.throws(f.verify, /direct feature evidence/);
  d.evidence.push({ label: 'Transaction serialization', url: prefix + 'zcash_serializer.cc#L23', checkedAt: row.checkedAt });
  f.render();
  assert.ok(f.verify() > 0);
  d.evidence[1].url = d.evidence[1].url.replace(row.tag!, 'v2.2.4');
  f.render();
  assert.throws(f.verify, /cross-build evidence/);
});

test('equal JSON and HTML cannot conceal missing pointers, missing upgrades, duplicated builds or a scheduled focus', t => {
  const f = fixture(t);
  const reject = (pattern: RegExp) => { f.render(); assert.throws(f.verify, pattern); };
  f.model.focus = f.nu;
  reject(/latest verified mainnet upgrade/);
  f.model.focus = null;
  f.model.history.push(f.other);
  reject(/duplicate current or historical/);
  f.model.history.pop();
  const archive = f.model.history[0];
  const source = archive.source;
  archive.source = source!.replace('2.1.0', '2.1.1');
  reject(/historical build source/);
  archive.source = source;
  f.other.targets = ['Windows x64'];
  reject(/target coverage/);
  f.other.targets = ['macOS arm64'];
  const removed = f.model.current.pop()!;
  reject(/current build coverage/);
  f.model.current.push(removed);
  f.model.current = f.model.current.filter(r => r !== f.other);
  reject(/current build coverage/);
  f.model.current.push(f.other);
  f.other.decisions.pop();
  reject(/decision coverage/);
  f.model.upgrades.pop();
  reject(/upgrade coverage/);
});

test('cross-platform release lines, a missing tag, and a network document cannot prove a wallet verdict', t => {
  const f = fixture(t);
  const captured = f.site.renderInputs!.changelogs.evidence[0];
  captured.platform = 'desktop';
  f.render();
  assert.throws(f.verify, /scoped release evidence/);
  captured.platform = 'ios';
  f.announcement.status = 'unsupported';
  f.render();
  assert.throws(f.verify, /scoped release evidence/);
  f.announcement.status = 'partial';
  f.announcement.evidence[0].url = 'https://zips.z.cash/zip-0998';
  f.site.renderInputs!.changelogs.entries = [];
  f.render();
  assert.throws(f.verify, /direct feature evidence/);
  f.announcement.status = 'unknown';
  const missing = f.model.current.find(row => row.version === null)!;
  missing.decisions[0] = { ...f.announcement, nu: missing.decisions[0].nu, status: 'partial' };
  f.render();
  assert.throws(f.verify, /unproven verdict/);
});

test('only an older generation without compatibility artifacts can skip wallet verification', t => {
  const f = fixture(t);
  delete f.site.compatibility;
  assert.throws(f.verify, /missing wallet compatibility/);
  delete f.site.rulesVersion;
  delete f.site.renderInputs;
  assert.equal(f.verify(), 0);
  f.site.compatibility = f.model;
  f.render();
  delete f.site.compatibility;
  assert.throws(f.verify, /missing wallet compatibility/);
});


test('independent package inventory and verbatim changelog scope survive renderer agreement', t => {
  const f = fixture(t);
  f.model.history.splice(0);
  f.render();
  assert.throws(f.verify, /archive inventory/);
  const other = fixture(t);
  const link = other.announcement.evidence[0];
  link.url = link.url.replace('#L9', '#L99999');
  other.render();
  assert.throws(other.verify, /invalid citation/);
  link.url = link.url.replace('#L99999', '#L9');
  const line = other.site.renderInputs!.changelogs.entries![0];
  line.uncertainNu = true;
  other.render();
  assert.throws(other.verify, /scoped release evidence/);
  line.uncertainNu = false;
  other.render();
  assert.ok(other.verify() > 0);
});
