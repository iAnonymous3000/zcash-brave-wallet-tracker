import assert from 'node:assert/strict';
import test from 'node:test';
import { ADVISORY_QUERIES, CRATES } from '../config/upstream.ts';
import { advisoryVerdicts, DERIVE_RULES_VERSION } from '../src/derive/changes.ts';
import { deriveSnapshot } from '../src/derive/index.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { buildInclusion, inclusionAt, type InclusionData } from '../src/ingest/sources/build-inclusion.ts';
import { networkRoles, resolveZcashDependencies, type DepsData } from '../src/ingest/sources/deps.ts';
import { DESKTOP_OS, desktopLines, desktopTargets, expandBuildTargets } from '../src/lib/desktop-targets.ts';
import { HttpError } from '../src/lib/http.ts';
import type { Advisory, ChannelVersion, SourceEnvelope } from '../src/lib/types.ts';
import { homePage } from '../src/site/pages/home.ts';
import { featurePage } from '../src/site/pages/features.ts';
import { releasesPage } from '../src/site/pages/releases.ts';
import { detailPage } from '../src/site/pages/work.ts';
import { upstreamPage } from '../src/site/pages/other.ts';
import { byId, wi } from './helpers.ts';

const now = '2026-12-14T14:07:57.336Z';
const floor = '1.101.57', newer = '1.102.66';
const split: ChannelVersion = {
  platform: 'desktop', channel: 'beta', version: floor, tag: 'v' + floor,
  url: 'https://versions.brave.com/latest/beta-windows-x86.version', basis: 'lowest pointer', publishedAt: null,
  detail: Object.fromEntries(DESKTOP_OS.map((os) => ['beta-' + os, os === 'windows-x86' ? floor : newer])),
};
const issue = wi('brave/brave-browser#61901', { title: '[Wallet] Unable to hide Zcash token' });
const sha = 'b7cef2395be549efa53406b6a5b432f33df7fab5';
const pr = wi('brave/brave-core#41715', { state: 'merged', title: 'Hide Zcash token', closingRefs: [issue.id], mergeCommitSha: sha, mergedAt: '2026-11-16T21:00:00Z' });
const items = byId(issue, pr);

function source(data: Record<string, unknown>) {
  return <T>(id: string): SourceEnvelope<T> | null => data[id] ? {
    sourceId: id, data: data[id] as T, schema: id === 'build-inclusion' ? 2 : 1, retrievedAt: now,
  } : null;
}

function compare(result: (url: string) => unknown, prev: InclusionData | null = null, at = now, cv = split) {
  const ctx = { now: at, get: source({ 'github-items': { items }, 'brave-versions': { current: [cv] } }),
    http: { json: async (url: string) => ({ data: result(url) }) } } as unknown as Ctx;
  return buildInclusion.collect(ctx, prev);
}

test('each distinct desktop tag is checked once, without reviving unpublished pointers', async () => {
  const release = { ...split, version: '1.101.63', tag: 'v1.101.63', channel: 'release' as const, detail: undefined };
  assert.deepEqual(desktopLines([release, split]), { '1.101': 'Release / Beta', '1.102': 'Beta' });
  assert.deepEqual(expandBuildTargets([split]).map((c) => c.version), [floor, newer]);
  assert.equal(desktopTargets(split).filter((t) => t.version === newer).length, 6);
  assert.equal(desktopTargets({ ...split, notPublishedPointers: ['beta-windows-x86'] }).length, 6);
  const x = await compare((url) => ({ status: url.includes('v' + floor) ? 'diverged' : 'behind' }));
  assert.equal(x.data.calls, 2);
  assert.equal((await compare(() => assert.fail('valid cached bound must be reused'), x.data)).data.calls, 0);
  const flags = (version: string, enabled: boolean) => ({
    version, tag: 'v' + version, permalink: 'https://example.org/' + version,
    flags: [{ name: 'kBraveWalletZCashFeature', key: 'feature', defaults: { desktop: enabled } }],
  });
  const get = source({ 'github-items': { items }, 'brave-versions': { current: [split] },
    'brave-flags': { snapshots: { [split.tag!]: flags(floor, false), ['v' + newer]: flags(newer, true) } },
    'build-inclusion': x.data });
  const input = { now, get, status: {}, trigger: 'test' };
  const { site, snapshot, events } = deriveSnapshot(input, null, []);
  const g = site.groups.find((g) => g.id === issue.id)!;
  assert.deepEqual(g.status.builds.map((b) => [b.version, b.included]), [[floor, false], [newer, true]]);
  assert.equal(snapshot.builds[issue.id]['desktop/beta'], false, 'alternates do not replace the floor when diffing');
  assert.equal(deriveSnapshot(input, snapshot, events).newEvents, 0);
  const work = String(detailPage(g, site, items, [], []));
  assert.match(work, /Mixed versions[\s\S]*Not included[\s\S]*1\.101\.57[\s\S]*Windows x86[\s\S]*Included[\s\S]*1\.102\.66[\s\S]*macOS arm64/);
  const home = String(homePage(site, [], []));
  assert.match(home, /data-target-picker="beta"/);
  assert.match(home, /value="macos-arm64" data-version="1\.102\.66" data-variant="1\.102\.66"/);
  const row = site.capabilities.find((r) => r.id === 'accounts')!;
  const alt = site.desktopVariants![0].rows.find((r) => r.id === 'accounts')!.cells[0];
  assert.equal(alt.version, newer);
  assert.ok(alt.evidence.some((e) => e.url === 'https://example.org/' + newer));
  assert.ok(!alt.evidence.some((e) => e.url === 'https://example.org/' + floor));
  assert.match(String(featurePage(row, site)), /id="build-desktop-beta-1-102-66"/);
  assert.match(String(releasesPage(site, [], [])), /Mixed versions[\s\S]*beta-windows-x86[\s\S]*beta-macos-arm64/);
});

test('failed comparisons age, remain unknown and recover even after a malformed exclusion was cached', async () => {
  const cv = { ...split, detail: undefined };
  const broken = { version: floor, tag: split.tag!, basis: 'GitHub compare v1.101.57...b7cef239: undefined', checkedAt: now };
  const cached = { byPr: { [pr.id]: { sha, domain: 'master', minIncluded: null, maxExcluded: broken } }, targets: [], pending: 0, calls: 1 };
  assert.equal(inclusionAt(cached.byPr[pr.id], floor).included, null);
  for (const bad of [undefined, null, {}, { status: 'moved' }, { status: ['behind'] }, 404, 422]) {
    const fail = (url: string) => {
      if (typeof bad === 'number') throw new HttpError(bad, url, '');
      return bad;
    };
    const first = await compare(fail, cached, now, cv);
    assert.equal(first.partial, true);
    assert.equal(first.data.pending, 1);
    assert.equal(inclusionAt(first.data.byPr[pr.id], floor).included, null);
    const later = await compare(fail, first.data, '2026-12-14T22:00:00Z', cv);
    assert.equal(later.staleSince, now);
    const healthy = await compare(() => ({ status: 'identical' }), later.data, '2026-12-14T23:30:00Z', cv);
    assert.equal(healthy.data.calls, 1);
    assert.equal(healthy.partial, false);
    assert.equal(healthy.staleSince, undefined);
    assert.equal(inclusionAt(healthy.data.byPr[pr.id], floor).included, true);
  }
  const excluded = await compare(() => ({ status: 'ahead' }), null, now, cv);
  assert.equal(inclusionAt(excluded.data.byPr[pr.id], floor).included, false);
});

test('published gRPC aliases take precedence over titles, historical corrections retain first detection', () => {
  const methods = ['SendTransaction', 'GetTreeState', 'GetLatestTreeState'];
  const endpoints = ['https://zcash.wallet.brave.com/', 'https://testnet.zec.rocks/', 'https://3xpl.com/zcash/transaction', 'https://blockexplorer.one/zcash/testnet/tx', 'https://unreviewed.example/zec'];
  const deps: DepsData = { snapshots: { master: { ref: 'master', commitSha: 'a'.repeat(40), channels: ['master'], lock: {}, requirements: {}, forkPin: null, endpoints, rpcMethods: methods, retrievedAt: now, links: { lockfile: '', deps: '', cargo: '' } } } };
  const advisory = (id: string, summary: string): Advisory => ({ id, aliases: [], summary, severity: 'low', packages: ['repo:zingolabs/zaino'], vulnerableRanges: ['zingolabs/zaino <=0.4.2'], patched: [], publishedAt: now, updatedAt: now, withdrawnAt: null, url: 'https://github.com/zingolabs/zaino/security/advisories/' + id });
  const advisories = [advisory('GHSA-j3f2-h3wv-wfr9', 'send_raw_transaction'), advisory('GHSA-h268-r3v6-jqj6', 'get_treestate'), advisory('other', 'GetHeight')];
  for (const a of advisories) {
    const v = advisoryVerdicts(a, deps);
    assert.equal(v.affected, null);
    assert.doesNotMatch(v.summary, /does not call|do not use/);
    assert.match(v.summary, /Exposure is unknown/);
  }
  const input = { now, get: source({ 'brave-deps': deps, advisories: { advisories } }), status: {}, trigger: 'test' };
  const { site, events, snapshot } = deriveSnapshot(input, null, []);
  assert.deepEqual(networkRoles(endpoints), { sync: endpoints.slice(0, 2), explorers: endpoints.slice(2, 4), unknown: endpoints.slice(4) });
  assert.deepEqual(site.upstream.endpoints, endpoints.slice(0, 2));
  const markup = String(upstreamPage(site));
  assert.match(markup, /calls SendTransaction/);
  assert.match(markup, /calls GetTreeState, GetLatestTreeState/);
  assert.match(markup, /Sync endpoints[\s\S]*testnet.zec.rocks[\s\S]*Transaction explorers[\s\S]*3xpl.com/);
  const old = events.map((e) => ({ ...e, impact: 'Incorrect method exclusion', detectedAt: '2026-12-14T14:00:00Z' }));
  const replay = deriveSnapshot(input, { ...snapshot, rulesVersion: DERIVE_RULES_VERSION - 1 }, old);
  assert.equal(replay.events.length, 3);
  assert.equal(replay.newEvents, 0);
  for (const e of replay.events) {
    assert.match(e.impact, /Exposure is unknown/);
    assert.equal(e.detectedAt, old[0].detectedAt);
  }
  for (const crate of ['zcash_spec', 'halo2_poseidon']) {
    assert.ok(CRATES.some((c) => c.crate === crate));
    assert.ok(ADVISORY_QUERIES.some((q) => q.ecosystem === 'rust' && q.pkg === crate));
  }
});

test('only a complete root graph can show reachable crates outside the watchlist', () => {
  const lock = `version = 3
[[package]]
name = "zcash"
version = "1.0.0"
dependencies = ["orchard"]
[[package]]
name = "orchard"
version = "0.15.0"
dependencies = ["zcash_spec", "halo2_poseidon", "new_dependency"]
[[package]]
name = "zcash_spec"
version = "0.2.1"
[[package]]
name = "halo2_poseidon"
version = "0.1.0"
[[package]]
name = "new_dependency"
version = "1.0.1"
[[package]]
name = "unrelated"
version = "1.0.2"
`;
  const resolve = (value: string) => resolveZcashDependencies(value, CRATES.map((c) => c.crate), { name: 'zcash', version: '1.0.0', from: 'cargo-toml' });
  const { resolution, lock: pins } = resolve(lock);
  assert.deepEqual(resolution.reachablePackages, ['halo2_poseidon', 'new_dependency', 'orchard', 'zcash_spec']);
  assert.equal(pins.halo2_poseidon.version, '0.1.0');
  assert.equal(pins.zcash_spec.version, '0.2.1');
  assert.equal(resolve(lock.replace('name = "new_dependency"', 'name = "other"')).resolution.reachablePackages, undefined);
});
