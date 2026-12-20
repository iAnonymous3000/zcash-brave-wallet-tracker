import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveCompatibility } from '../src/derive/wallet-compatibility.ts';
import type { SiteData } from '../src/derive/index.ts';
import type { DepsData } from '../src/ingest/sources/deps.ts';
import { networkUpgrades } from '../src/lib/network-upgrades.ts';
import { BRAVE_DEPS_KEY } from '../config/upstream.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { runRefresh, refreshExitCode } from '../src/ingest/run.ts';
import { DEPS_RESOLVER } from '../src/ingest/sources/deps.ts';
import { isWalletRelease, walletBuilds, type WalletBuildsData } from '../src/ingest/sources/wallet-builds.ts';
import { WALLET_NU_VERSION } from '../src/ingest/sources/wallet-nu.ts';
import { Http } from '../src/lib/http.ts';
import { readJson, writeJson } from '../src/lib/store.ts';
import type { BraveRelease, Channel, ChannelVersion, SourceEnvelope } from '../src/lib/types.ts';

const now = '2026-12-20T00:00:00.000Z';
const later = '2026-12-20T08:00:00.000Z';
const pin = { repo: 'brave/librustzcash', sha: 'a'.repeat(40) };
const tag = 'v1.102.5';
const pointer = (version = tag.slice(1), platform: ChannelVersion['platform'] = 'android'): ChannelVersion =>
  ({ channel: 'release', version, tag: 'v' + version, platform, publishedAt: null, basis: 'fixture', url: 'https://versions.brave.com/' });
const release = (n: number, channel: Channel = 'release'): BraveRelease => ({
  version: '1.101.' + n, tag: 'v1.101.' + n, name: 'Release', channel, assetPlatforms: ['ios'], walletPlatforms: ['ios'], chromium: null,
  publishedAt: now, prereleaseFlag: false, url: 'https://github.com/brave/brave-browser/releases/tag/v1.101.' + n,
});
const deps = (ref: string) => ({ ref, retrievedAt: now, resolver: DEPS_RESOLVER, forkPin: pin, links: { deps: 'https://github.com/brave/brave-core/blob/' + ref + '/DEPS' } });

// Minimal, synthetic tag representing the older single-task dispatch layout.
const files: Record<string, string> = {
  DEPS: '"' + BRAVE_DEPS_KEY + '": "https://github.com/brave/librustzcash.git@' + pin.sha + '",',
  'consensus.rs': `impl Parameters for MainNetwork {
    NetworkUpgrade::Nu7 => Some(BlockHeight(3_543_405)),
  }
  impl TryFrom<u32> for BranchId {
    0x77190ad9 => Ok(BranchId::Nu7),
  }
  impl From<BranchId> for u32 {
    BranchId::Nu7 => 0x77190ad9,
  }`,
  'zcash_wallet_service.cc': `void ZCashWalletService::SignAndPostTransaction() {
    auto task = std::make_unique<ZCashCompleteTransactionTask>();
    task->Start(base::BindOnce(&ZCashWalletService::OnCompleteTransactionTaskDone, arg));
  }
  void ZCashWalletService::OnCompleteTransactionTaskDone() {
    auto tx = ZCashSerializer::SerializeRawTransaction(result.value());
    zcash_rpc_->SendTransaction(chain_id_, std::move(tx), callback);
  }`,
  'zcash_serializer.cc': `constexpr uint32_t kV5TxVersion = 5 | 1 << 31;
    void PushHeader() { stream.Push32(kV5TxVersion); }
    void ZCashSerializer::SerializeRawTransaction() { PushHeader(zcash_transaction, stream); }`,
  'zcash_complete_transaction_task.cc': `void ZCashCompleteTransactionTask::WorkOnTask() { GetLightdInfo(); }
    void ZCashCompleteTransactionTask::GetLightdInfo() { zcash_rpc->GetLightdInfo(&ZCashCompleteTransactionTask::OnGetLightdInfo, args); }
    void ZCashCompleteTransactionTask::OnGetLightdInfo() {
      if (!base::HexStringToUInt(result.value()->consensusBranchId, &consensus_branch_id)) { return; }
      transaction_.set_consensus_branch_id(consensus_branch_id);
    }`,
  'zcash_grpc_data.proto': 'message LightdInfo { string consensusBranchId = 6; }',
  'zcash_utils.cc': 'bool IsUnifiedAddress() { return address.starts_with("u1") || address.starts_with("utest1"); }',
};

interface Fixture {
  current?: ChannelVersion[];
  releases?: BraveRelease[];
  versionIndex?: unknown[];
  snapshots?: Record<string, unknown>;
  now?: string;
  status?: (ref: string, path: string) => number;
}
async function collect(opts: Fixture = {}, previous: WalletBuildsData | null = null) {
  const urls: string[] = [];
  const data: Record<string, unknown> = {
    'brave-versions': { current: opts.current ?? [pointer()] },
    'brave-releases': { releases: opts.releases ?? [] },
    'brave-deps': { snapshots: opts.snapshots ?? {} },
    'brave-changelogs': { versionIndex: opts.versionIndex },
  };
  const http = new Http({ maxRetries: 0, fetch: async url => {
    urls.push(url);
    const [, , , ref, ...path] = new URL(url).pathname.split('/');
    const status = opts.status?.(ref, path.join('/')) ?? 200;
    const body = files[path.at(-1)!];
    return new Response(status === 200 ? body : 'not available', { status: status === 200 && body === undefined ? 404 : status });
  } });
  const ctx: Ctx = {
    now: opts.now ?? now, http, trigger: 'test', log() {}, gh: {} as Ctx['gh'],
    get: ((id: string) => data[id] ? { sourceId: id, schema: 1, retrievedAt: now, data: data[id] } : null) as Ctx['get'],
  };
  const result = await walletBuilds.collect(ctx, previous);
  const refs = urls.filter(url => url.includes('/brave-core/')).map(url => new URL(url).pathname.split('/')[3]);
  return { ...result, urls, tags: [...new Set(refs)] };
}

test('wallet builds check distinct current and split desktop tags first, then only exact release assets', async () => {
  const current = [
    { ...pointer('1.102.5', 'desktop'), detail: { 'release-windows-x64': '1.102.5', 'release-linux-x64': '1.102.6', 'release-macos-arm64': '1.102.7' },
      notPublishedPointers: ['release-macos-arm64'] },
    pointer(), { ...pointer('1.102', 'ios'), tag: null, inferredTag: 'v1.102.12' },
  ];
  const invalid = [{ ...release(3), walletPlatforms: undefined }, { ...release(4), channel: null }, { ...release(5), tag: 'v1.101.6' },
    { ...release(6), walletPlatforms: [] }];
  for (const row of invalid) assert.equal(isWalletRelease(row), false);
  const releases = [release(2, 'nightly'), release(1), release(1), { ...release(9), tag, version: tag.slice(1) }, ...invalid];
  const result = await collect({ current, releases, snapshots: { [tag]: deps(tag), master: deps('master') } });
  assert.deepEqual(result.data.currentTags, [tag, 'v1.102.6']);
  assert.deepEqual(result.tags, [tag, 'v1.102.6', release(1).tag, release(2, 'nightly').tag]);
  assert.ok(!result.urls.some(url => url.endsWith(tag + '/DEPS')));
  assert.ok(result.urls.some(url => url.endsWith('v1.102.6/DEPS')));
  assert.equal(new Set(result.urls).size, result.urls.length);
  assert.equal(result.partial, false, result.limitations?.join('\n'));
  assert.equal(result.data.pendingTags, 0);
  assert.equal(result.itemCount, 4);
  const repeat = await collect({ current, releases: [] }, result.data);
  assert.equal(repeat.urls.length, 0);
  assert.deepEqual(repeat.data.byTag, result.data.byTag, 'tags survive expiry from the releases feed');
});

test('wallet builds reject invalid current inventories and re-read mismatched, obsolete and unresolved DEPS pins', async () => {
  await assert.rejects(collect({ current: [] }), /unavailable/);
  await assert.rejects(collect({ current: [{ ...pointer(), tag: 'master' }] }), /malformed/);
  for (const bad of [
    deps('master'), { ...deps(tag), resolver: 0 }, { ...deps(tag), missing: ['deps'] },
    { ...deps(tag), unparsed: ['deps'] }, { ...deps(tag), carriedFrom: { deps: { retrievedAt: now } } },
    { ...deps(tag), forkPin: { repo: 'unknown/fork', sha: pin.sha } },
  ]) {
    const result = await collect({ snapshots: { [tag]: bad } });
    assert.ok(result.urls.some(url => url.endsWith(tag + '/DEPS')));
    assert.ok(result.urls.every(url => !url.includes('unknown/fork')));
    assert.deepEqual(result.data.byTag[tag].forkPin, pin);
  }
});

test('wallet builds revalidate obsolete cache rows and only current failures age until good recovery', async () => {
  const initial = await collect();
  const old = initial.data.byTag[tag];
  const obsolete = { ...initial.data, byTag: { [tag]: { ...old, version: WALLET_NU_VERSION - 1 } } };
  const first = await collect({ status: () => 503 }, obsolete);
  assert.ok(first.urls.length > 0);
  assert.equal(first.partial, true);
  assert.equal(first.data.byTag[tag].partial, true);
  assert.equal(first.data.byTag[tag].send, null);
  assert.equal(first.staleSince, now);
  const laterFailure = await collect({ now: later, status: () => 503 }, first.data);
  assert.equal(laterFailure.staleSince, now);
  const recovered = await collect({ now: later }, laterFailure.data);
  assert.equal(recovered.partial, false, recovered.limitations?.join('\n'));
  assert.equal(recovered.staleSince, undefined);
  assert.deepEqual(recovered.data.unresolvedSince, {});
  assert.ok(recovered.removed?.includes('unresolvedSince.' + tag));
  assert.equal(recovered.data.byTag[tag].checkedAt, later);
});

test('a changed exact pin cannot inherit a different consensus, and leaving current stops the alarm', async () => {
  const good = await collect();
  const changed = { ...pin, sha: 'b'.repeat(40) };
  const snapshots = { [tag]: { ...deps(tag), forkPin: changed } };
  const status = (ref: string) => ref === changed.sha ? 503 : 200;
  const failed = await collect({ snapshots, status }, good.data);
  assert.deepEqual(failed.data.byTag[tag].forkPin, changed);
  assert.equal(failed.data.byTag[tag].consensus, null);
  assert.ok(failed.data.byTag[tag].send);
  assert.equal(failed.staleSince, now);
  const historical = { ...release(1), tag, version: tag.slice(1) };
  const archived = await collect({ current: [pointer('1.102.6')], releases: [historical], snapshots, status, now: later }, failed.data);
  assert.equal(archived.partial, true);
  assert.equal(archived.staleSince, undefined);
  assert.deepEqual(archived.data.archiveQueue, [tag]);
  assert.deepEqual(archived.data.unresolvedSince, {});
  assert.deepEqual(archived.data.byTag[tag].send?.taskUrls, failed.data.byTag[tag].send?.taskUrls);
  assert.equal(archived.data.byTag[tag].send?.protoReadAt, later);
  assert.equal(archived.data.byTag[tag].depsCheckedAt, now);
});

test('wallet archive rotates retries while advancing older tags and admitting new releases', async () => {
  const releases = Array.from({ length: 20 }, (_, i) => release(i + 1));
  const fail = (t: string) => t === release(20).tag ? 503 : 200;
  const first = await collect({ releases, status: fail });
  assert.equal(first.tags.length, 9);
  assert.equal(first.data.pendingTags, 13);
  assert.equal(first.data.archiveQueue.at(-1), release(20).tag);
  assert.equal(first.partial, true);
  assert.equal(first.staleSince, undefined);
  assert.equal(first.data.byTag[release(20).tag].partial, true);
  const next = [...releases, ...Array.from({ length: 10 }, (_, i) => release(21 + i))];
  const second = await collect({ releases: next, now: later, status: fail }, first.data);
  assert.equal(second.tags.length, 8);
  assert.ok(second.tags.includes(release(30).tag));
  assert.ok(second.tags.includes(release(20).tag));
  assert.ok(second.tags.includes(release(12).tag));
  assert.equal(second.staleSince, undefined);
  assert.equal(second.data.pendingTags, 16);
  const third = await collect({ releases: next, now: later }, second.data);
  assert.equal(third.data.pendingTags, 8);
  assert.equal(third.partial, false, 'pending history is informational');
  const last = await collect({ releases: next, now: later }, third.data);
  assert.equal(last.data.pendingTags, 0);
  assert.equal(last.itemCount, 31);
  assert.equal(last.data.byTag[release(20).tag].partial, false);
  assert.equal((await collect({ releases: next, now: later }, last.data)).urls.length, 0);
});

test('legacy layout gaps are visible and cached, never promoted to complete current evidence', async () => {
  const legacy = release(8);
  const status = (ref: string, path: string) => ref === legacy.tag && path !== 'DEPS' ? 404 : 200;
  const result = await collect({ releases: [legacy], status });
  assert.equal(result.partial, false, result.limitations?.join('\n'));
  assert.ok(result.data.byTag[legacy.tag].gaps.length > 0);
  assert.equal(result.data.pendingTags, 0);
  const repeat = await collect({ releases: [legacy], status }, result.data);
  assert.equal(repeat.urls.length, 0);
  const active = await collect({ current: [pointer(legacy.version)], status, now: later }, result.data);
  assert.deepEqual(active.tags, [legacy.tag]);
  assert.equal(active.partial, true);
  assert.equal(active.staleSince, later);
});

test('archive checks include older changelog tags, deduplicate and retry an unavailable tag', async () => {
  const releases = Array.from({ length: 8 }, (_, i) => release(i + 1, 'nightly'));
  const url = 'https://github.com/brave/brave-browser/blob/' + 'b'.repeat(40) + '/CHANGELOG_DESKTOP_ARCHIVE.md#L23';
  const old = { platform: 'desktop', version: '1.64.109', permalink: url };
  const versionIndex = [old, { ...old, version: releases[0].version }, { ...old, version: '1.65.1', permalink: 'https://example.invalid/' }];
  const first = await collect({ releases, versionIndex, status: ref => ref === 'v1.64.109' ? 404 : 200 });
  assert.equal(first.partial, true);
  assert.deepEqual(first.data.archiveQueue, [release(1).tag, 'v1.64.109']);
  assert.equal(first.staleSince, undefined);
  assert.ok(first.data.byTag['v1.64.109'].gaps.includes('Tag unavailable, retrying'));
  const next = await collect({ releases, versionIndex }, first.data);
  assert.deepEqual(next.tags, ['v1.64.109', release(1).tag]);
  assert.equal(next.partial, false, next.limitations?.join('\n'));
  assert.equal(next.data.pendingTags, 0);
  assert.equal((await collect({ releases, versionIndex }, next.data)).urls.length, 0);
});

test('refresh orchestrator persists current failures, signals a prolonged outage and clears it on recovery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-build-retry-'));
  const previousDir = process.env.TRACKER_DATA_DIR;
  try {
    process.env.TRACKER_DATA_DIR = dir;
    const persist = (id: string, data: unknown) => writeJson(join(dir, 'sources', id + '.json'),
      { sourceId: id, schema: 1, data, retrievedAt: now });
    persist('brave-versions', { current: [pointer()], missing: [] });
    persist('brave-releases', { releases: [], latest: [], unrecognized: [] });
    const run = (at: string, outage: boolean) => runRefresh({
      now: at, collectors: [walletBuilds], token: null, sleep: async () => {}, log() {},
      fetchImpl: async input => {
        const name = new URL(input.toString()).pathname.split('/').at(-1)!;
        return outage && name === 'zcash_wallet_service.cc'
          ? new Response('unavailable', { status: 503 }) : new Response(files[name]);
      },
    });
    const read = () => readJson<SourceEnvelope<WalletBuildsData> | null>(join(dir, 'sources', 'wallet-builds.json'), null)!;
    const first = await run(now, true);
    assert.equal(first.outcome, 'partial', first.notes.join('\n'));
    assert.equal(refreshExitCode(first), 0);
    assert.equal(read().data.unresolvedSince[tag], now);
    const aged = await run(later, true);
    assert.equal(refreshExitCode(aged), 2);
    assert.equal(aged.stale?.['wallet-builds'], now);
    const healthy = await run('2026-12-20T09:00:00.000Z', false);
    assert.equal(healthy.outcome, 'success', healthy.notes.join('\n'));
    assert.equal(refreshExitCode(healthy), 0);
    assert.deepEqual(read().data.unresolvedSince, {});
    assert.equal(read().data.byTag[tag].partial, false);
  } finally {
    if (previousDir === undefined) delete process.env.TRACKER_DATA_DIR;
    else process.env.TRACKER_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expired tags have a bounded cache while current and indexed builds remain available', async () => {
  const retained = release(1);
  const index = [{ platform: 'desktop', version: retained.version,
    permalink: 'https://github.com/brave/brave-browser/blob/' + 'b'.repeat(40) + '/CHANGELOG_DESKTOP_ARCHIVE.md#L23' }];
  const initial = await collect({ releases: [retained] });
  const prior = initial.data;
  for (let i = 2; i <= 132; i++) {
    const { tag: other } = release(i);
    prior.byTag[other] = JSON.parse(JSON.stringify(prior.byTag[retained.tag]).replaceAll(retained.tag + '/', other + '/').replaceAll('"' + retained.tag + '"', '"' + other + '"'));
  }
  const before = await collect({}, prior);
  assert.equal(Object.keys(before.data.byTag).length, 133);
  const after = await collect({ versionIndex: index }, prior);
  assert.equal(Object.keys(after.data.byTag).length, 130);
  assert.ok(after.data.byTag[tag] && after.data.byTag[retained.tag]);
  assert.deepEqual(after.removed, [2, 3, 4].map(n => 'byTag.' + release(n).tag));
  assert.deepEqual(after.urls, []);
});

test('fresh releases, retries, parser upgrades and every archive channel progress together', async () => {
  const channels: Channel[] = ['release', 'nightly', 'beta'];
  const previous = await collect({ releases:[release(1), release(2)] });
  previous.data.byTag[release(1).tag].version = 1;
  previous.data.byTag[release(2).tag].partial = true;
  const all = [release(1),release(2),...Array.from({ length: 45 }, (_,i) => release(i+3,channels[i%3]))];
  const index = Array.from({length:5}, (_,i) => ({
    version:'1.64.'+(i+1), platform:'desktop',
    permalink:'https://github.com/brave/brave-browser/blob/'+'b'.repeat(40)+'/CHANGELOG_DESKTOP_ARCHIVE.md#L'+(i+1),
  }));
  let cache = previous.data;
  for (let turn = 0; turn < 3; turn++) {
    for (let i = 0; i < 6; i++) all.push(release(100 + turn * 6 + i));
    const batch = await collect({releases:all, versionIndex:index,
      status:ref => ref === release(2).tag ? 503 : 200}, cache);
    assert.equal(batch.tags.length, 8);
    assert.ok(batch.tags.includes(release(2).tag));
    assert.ok(batch.tags.includes(release(105 + turn * 6).tag));
    if (turn === 0) assert.equal(batch.data.byTag[release(1).tag].version, WALLET_NU_VERSION);
    assert.ok(batch.tags.some(t => t.startsWith('v1.64.')));
    for (const channel of channels) assert.ok(batch.tags.some(t => all.find(r => r.tag === t)?.channel === channel));
    cache = batch.data;
  }
});

test('derived pin dates come from the exact DEPS component and disappear on a failed check with a changed pin', async () => {
  const snapshots = { [tag]: deps(tag) };
  const { data } = await collect({ snapshots, now: later });
  const site = {
    generatedAt: later, channels: [pointer()], upstream: { upgrades: networkUpgrades({}, later) },
    sources: [{id:'wallet-builds',lastOutcome:'failed'}], capabilities:[],
  } as unknown as SiteData;
  const row = () => deriveCompatibility({site,versions:{current:[pointer()],missing:[]},builds:data,
    releases:null,changelogs:null,notesReadAt:null,deps:{snapshots} as unknown as DepsData})
    .current.find(b => b.tag === tag)!;
  const proof = () => row().decisions.find(d => d.nu === 'NU7')!.evidence;
  assert.equal(proof().find(e => e.label === 'Brave dependency pin')?.checkedAt, now);
  assert.equal(proof().find(e => e.label.startsWith('Send path'))?.checkedAt, later);
  assert.equal(row().retained, true);
  snapshots[tag].forkPin = { ...pin, sha: 'b'.repeat(40) };
  assert.equal(row().protocol, undefined);
  assert.equal(row().checkedAt, null);
  assert.ok(row().gaps?.includes('Tag evidence failed validation.'));
  assert.equal(proof().length, 0);
});
