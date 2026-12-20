import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ctx } from '../src/ingest/framework.ts';
import { assetPlatforms } from '../src/ingest/parsers.ts';
import { releases, walletPlatforms } from '../src/ingest/sources/releases.ts';

test('Wallet package detection separates Brave Origin from standard Brave on mixed tags', () => {
  // Representative assets from brave/brave-browser releases v1.103.14 and v1.103.30.
  const mixed = ['BraveMonoarm64.aab', 'Bravearm64Universal.apk', 'Brave-Origin-Nightly-arm64.dmg',
    'BraveOriginStandaloneNightlySetup.exe', 'brave-origin-nightly-1.103.14-1.x86_64.rpm'];
  assert.deepEqual(assetPlatforms(mixed), ['android', 'linux', 'macos', 'windows']);
  assert.deepEqual(walletPlatforms(mixed), ['android']);
  assert.deepEqual(walletPlatforms(['brave-origin-nightly-1.103.30-1.x86_64.rpm',
    'brave-origin-nightly-1.103.30-linux-amd64.zip', 'brave-origin-nightly_1.103.30_amd64.deb']), []);
});

test('Wallet package detection ignores symbols, hashes, signatures, and unfamiliar packages', () => {
  const ancillary = ['brave-core-ios-1.101.65.app.dSYM.zip', 'brave-core-ios-1.101.65.ipa.sha256',
    'BraveBrowserSetup.exe.sha256.asc', 'brave-v1.103.14-win32-x64-symbols.zip', 'BraveMonoarm64.apk.asc',
    'brave-v1.103.14-darwin-x64-symbols.zip', 'brave-v1.103.14-linux-x64-symbols.zip', 'policy_templates.zip',
    'example.ipa', 'brave-android-unknown.apk', 'other-application.dmg'];
  assert.deepEqual(walletPlatforms(ancillary), []);
  assert.deepEqual(walletPlatforms([]), []);
});

test('Wallet packages cover standard Release, Beta and Nightly installers and portable archives', () => {
  assert.deepEqual(walletPlatforms(['BraveBrowserStandaloneSetup32.exe', 'Brave-Browser-Beta-universal.pkg',
    'BraveMonox86.apk', 'brave-browser-nightly-1.103.14-1.x86_64.rpm', 'brave-core-ios-1.101.65.ipa',
    'BraveBrowserStandaloneSilentNightlySetupArm64.exe']), ['android', 'ios', 'linux', 'macos', 'windows']);
  assert.deepEqual(walletPlatforms(['BraveBrowserSetup.exe', 'brave-browser-beta_1.102.71_arm64.deb',
    'Brave-Browser-arm64.dmg', 'BraveMonoarm64.apk']), ['android', 'linux', 'macos', 'windows']);
  assert.deepEqual(walletPlatforms(['brave-v1.102.71-win32-x64.zip', 'brave-v1.102.71-darwin-arm64.zip',
    'brave-browser-1.101.67-linux-amd64.zip']), ['linux', 'macos', 'windows']);
});

const ctx = (items: unknown[]) => ({
  now: '2026-12-20T01:00:03Z',
  gh: { paginate: async () => ({ items, truncated: false }) },
}) as unknown as Ctx;

test('A refreshed release distinguishes an unchecked asset list from a checked empty result', async () => {
  const tag = { name: 'Nightly v1.103.30', tag_name: 'v1.103.30', html_url: 'https://github.com/brave/brave-browser/releases/tag/v1.103.30' };
  const read = await releases.collect(ctx([{ ...tag, assets: [{ name: 'brave-origin-nightly-1.103.30-1.x86_64.rpm' }] }]), null);
  assert.deepEqual(read.data.releases[0].assetPlatforms, ['linux']);
  assert.deepEqual(read.data.releases[0].walletPlatforms, []);
  const legacy = structuredClone(read.data);
  delete legacy.releases[0].walletPlatforms;
  const retained = await releases.collect(ctx([]), legacy);
  assert.equal(retained.data.releases[0].walletPlatforms, undefined);
  assert.match(retained.limitations?.join(' ') ?? '', /lack verified Brave package names/);
  const refreshed = await releases.collect(ctx([{ ...tag, assets: [
    { name: 'BraveMonoarm64.apk', state: 'uploaded' }, { name: 'BraveBrowserSetup.exe', state: 'starter' },
  ] }]), retained.data);
  assert.equal(refreshed.data.releases.length, 1);
  assert.deepEqual(refreshed.data.releases[0].walletPlatforms, ['android']);
  assert.deepEqual(refreshed.data.releases[0].assetPlatforms, ['android', 'windows']);
  const removed = await releases.collect(ctx([{ ...tag, assets: [] }]), refreshed.data);
  assert.deepEqual(removed.data.releases[0].walletPlatforms, []);
  const missing = await releases.collect(ctx([{ ...tag }]), null);
  assert.equal(missing.data.releases[0].walletPlatforms, undefined);
});

const nightly = (patch: number, name = 'BraveMonoarm64.apk') => ({
  name: 'Nightly v1.103.' + patch, tag_name: 'v1.103.' + patch, assets: [{ name }],
  html_url: 'https://github.com/brave/brave-browser/releases/tag/v1.103.' + patch,
});

function paged(calls: number[], older: (page: number) => unknown[]) {
  return {
    ...ctx([]),
    gh: { paginate: async (url: string, limit: number) => {
      const page = Number(new URL(url, 'https://api.github.com').searchParams.get('page') ?? 1);
      calls.push(page);
      assert.equal(limit, page === 1 ? 4 : 1);
      return { items: page === 1 ? [nightly(50)] : older(page), truncated: true };
    } } as unknown as Ctx['gh'],
  };
}

test('Backfill only verifies retained tags, stops at the last match and never repeats on success', async () => {
  const { data } = await releases.collect(ctx([nightly(14), nightly(30)]), null);
  for (const r of data.releases) delete r.walletPlatforms;
  const calls: number[] = [];
  const extra = paged(calls, (page) => page === 5 ? [nightly(42), nightly(30, 'BraveOriginNightlySetup.exe')] : [nightly(14)]);
  const first = await releases.collect(extra, data);
  assert.deepEqual(calls, [1, 5, 6]);
  assert.deepEqual(first.data.releases.map((r) => [r.version, r.walletPlatforms]), [
    ['1.103.50', ['android']], ['1.103.30', []], ['1.103.14', ['android']],
  ]);
  assert.deepEqual(first.data.releases[1].assetPlatforms, ['android']);
  assert.equal(data.releases[0].walletPlatforms, undefined);
  await releases.collect(extra, first.data);
  assert.deepEqual(calls, [1, 5, 6, 1]);
});

test('Missing or reassigned tags stay unverified past a bounded eight-page check', async () => {
  const { data } = await releases.collect(ctx([nightly(14), nightly(30)]), null);
  for (const r of data.releases) delete r.walletPlatforms;
  const calls: number[] = [];
  const extra = paged(calls, () => [{ ...nightly(14), name: 'Beta v1.103.14' }, { ...nightly(30), draft: true }]);
  const first = await releases.collect(extra, data);
  assert.deepEqual(calls, [1, 5, 6, 7, 8]);
  assert.match(first.limitations?.join(' ') ?? '', /2 GitHub release/);
  assert.equal(first.data.walletBackfill?.completed, true);
  await releases.collect(extra, first.data);
  assert.deepEqual(calls, [1, 5, 6, 7, 8, 1]);
});

test('A failed backfill keeps the normal window and previous pages, with one later retry', async () => {
  const { data } = await releases.collect(ctx([nightly(14), nightly(30)]), null);
  for (const r of data.releases) delete r.walletPlatforms;
  const calls: number[] = [];
  const extra = paged(calls, (page) => {
    if (page === 5) return [nightly(30)];
    throw new Error('unavailable');
  });
  const first = await releases.collect(extra, data);
  assert.equal(first.partial, true);
  assert.deepEqual(first.data.releases.map((r) => r.walletPlatforms), [['android'], ['android'], undefined]);
  const retry = await releases.collect(extra, first.data);
  assert.equal(retry.partial, true);
  const next = await releases.collect(extra, retry.data);
  assert.deepEqual(calls, [1, 5, 6, 1, 5, 6, 1]);
  assert.match(next.limitations?.join(' ') ?? '', /1 GitHub release/);
});
