import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runRefresh, refreshExitCode } from '../src/ingest/run.ts';
import assert from 'node:assert/strict';
import { currentVersions, type SiteData } from '../src/derive/index.ts';
import { deriveCompatibility } from '../src/derive/wallet-compatibility.ts';
import { braveVersions, type BraveVersionsData } from '../src/ingest/sources/brave-versions.ts';
import { releases } from '../src/ingest/sources/releases.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { isRetainedBuild } from '../src/lib/desktop-targets.ts';

const first = '2026-12-20T01:00:00.000Z';
const next = '2026-12-20T07:00:00.001Z';
const expired = '2027-01-22T01:00:00.000Z';
const url = 'https://github.com/brave/brave-browser/releases/tag/v1.101.65';
const heading = '## [1.101.65](' + url + ')';
const draft = {
  number: 62905, title: 'Release Notes for iOS Release 1.101 [changelog]', body: heading,
  html_url: 'https://github.com/brave/brave-browser/issues/62905', author_association: 'MEMBER',
};
const ios = (versions: BraveVersionsData) => versions.current.find(v => v.channel === 'release' && v.platform === 'ios')!;
interface Options {
  issue?: string;
  marketing?: string;
  issueDown?: boolean;
  missing?: RegExp;
  ipa?: string;
  packageAt?: string;
  partialSearch?: boolean;
}
async function run(now: string, prev: BraveVersionsData | null, opts: Options = {}) {
  const pkg = { tag_name:'v1.101.65', name:'Release v1.101.65', html_url:url, published_at:first, assets:[
    { name: opts.ipa ?? 'brave-core-ios-1.101.65.ipa' }, { name: 'BraveMonoarm64.apk' },
    { name: 'brave-browser-nightly_1.101.65_amd64.deb' }, { name: 'brave-browser_1.99.99_amd64.deb' },
  ] };
  const packageAt = opts.packageAt ?? now;
  const inventory = await releases.collect({ now:packageAt, gh:{paginate:async()=>({items:[pkg],truncated:false})} } as unknown as Ctx, null);
  const ctx = {
    now,
    get: (id: string) => id === 'brave-releases'
      ? {sourceId:id, schema:1, retrievedAt:packageAt, data:inventory.data} : null,
    http:{ request: async (link: string) => opts.missing?.test(link) ? new Response('', {status:404})
      : new Response(link.includes('ios-app-store') ? opts.marketing ?? '1.101' : '1.101.67') },
    gh:{ searchIssues: async () => {
      if (opts.issueDown) throw Error('offline');
      return {hits:[{...draft,body:opts.issue ?? heading}],incomplete:opts.partialSearch};
    } },
  } as unknown as Ctx;
  const result = await braveVersions.collect(ctx, prev);
  const channels = currentVersions(result.data, inventory.data);
  const site = { channels, upstream:{upgrades:[]}, sources:[{id:'brave-versions',
    lastOutcome:result.partial ? 'partial' : 'ok', staleSince:result.staleSince}], capabilities:[],generatedAt:now } as unknown as SiteData;
  const matrix = deriveCompatibility({site, versions:result.data,releases:inventory.data,builds:null,changelogs:null,notesReadAt:null});
  return { ...result, inventory:inventory.data, matrix };
}

test('expired, absent and retired pointer groups stay unknown without suppressing the GitHub package', async () => {
  const good = await run(first, null);
  const missing = /release-(?:android|windows|macos|linux)|nightly-ios/;
  for (const prior of [null, good.data]) {
    const { matrix } = await run(expired, prior, {missing});
    for (const [platform,channel] of [['desktop','release'],['android','release'],['ios','nightly']]) {
      const current = matrix.current.find(b => b.platform === platform && b.channel === channel)!;
      assert.equal(current.version, null);
      assert.equal(current.tag, null);
    }
    assert.ok(matrix.history.some(b => b.id === 'nu-android-release-1-101-65'));
  }
  const down = await run(next, good.data, {missing});
  assert.equal(down.matrix.current.find(b => b.id === 'nu-desktop-release-unknown')?.tag, null);
  assert.equal(down.staleSince, first);
  assert.ok(down.matrix.current.find(b => b.id === 'nu-android-release-1-101-67')?.retained);
  assert.equal(down.matrix.current.find(b => b.id === 'nu-ios-release-1-101-65')?.retained, false);
  const recovered = await run(next, down.data);
  assert.equal(recovered.staleSince, undefined);
  assert.equal(recovered.matrix.current.find(b => b.id === 'nu-android-release-1-101-67')?.retained, false);
});

test('iOS store mappings require the same exact draft heading, link and uploaded package', async () => {
  for (const opts of [{issue:heading.replace('65]', '65-beta]')}, {issue:heading.replace('65)', '66)')},
    {issue:heading+'\n## 1.101.66'}, {ipa:'brave-core-ios-1.101.66.ipa'}, {ipa:'brave-core-ios-1.101.65.ipa.sha256'}]) {
    const r = await run(first, null, opts);
    assert.equal(ios(r.data).tag, null);
    if ('ipa' in opts) assert.equal(ios(r.data).inferredTag, null);
    assert.ok(!r.inventory.releases[0].walletPlatforms?.includes('linux'));
  }
  const good = await run(first, null);
  assert.equal(ios(good.data).tag, 'v1.101.65');
  assert.equal(ios(good.data).iosMapping?.checkedAt, first);
});

test('only affected mappings age when either a draft or package goes unread, then clear on recovery', async () => {
  const good = await run(first, null);
  for (const opts of [{issueDown:true}, {packageAt:first}]) {
    const kept = await run(next, good.data, opts);
    assert.equal(kept.staleSince, first);
    assert.match(kept.limitations!.join(' '), opts.issueDown ? /last known release-notes issue/ : /last known iOS package/);
    assert.equal(ios(kept.data).iosMapping?.checkedAt, first);
    assert.ok(isRetainedBuild(ios(kept.data)));
    const row = kept.matrix.current.find(b => b.id === 'nu-ios-release-1-101-65')!;
    assert.equal(row.retainedSince, first);
    assert.ok(row.retained);
    assert.equal(kept.matrix.current.filter(b => b.retained).length, 1);
    const restored = await run(next, kept.data, {partialSearch:true});
    assert.equal(restored.staleSince, undefined);
    assert.equal(isRetainedBuild(ios(restored.data)), false);
    assert.equal(ios(restored.data).iosMapping?.checkedAt, next);
  }
});

test('a three-part marketing value cannot reserve the matching historical ID', async () => {
  const { matrix, data } = await run(first, null, {marketing:'1.101.65'});
  assert.equal(ios(data).tag, null);
  assert.equal(ios(data).detail?.['release-ios-app-store'], '1.101.65');
  assert.ok(matrix.current.some(b => b.id === 'nu-ios-release-unknown'));
  assert.ok(matrix.history.some(b => b.id === 'nu-ios-release-1-101-65'));
});

test('active pointer retention ages across refreshes until the exact pointer recovers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pointer-age-'));
  const before = process.env.TRACKER_DATA_DIR;
  try {
    process.env.TRACKER_DATA_DIR = dir;
    const refresh = (now: string, down: boolean) => runRefresh({
      now, collectors:[braveVersions], token:null, sleep:async () => {}, log() {},
      fetchImpl:async input => {
        const url = String(input);
        if (url.includes('/search/issues')) return Response.json({items:[],total_count:0,incomplete_results:false});
        if (down && url.includes('release-android-google-play')) return new Response('', {status:404});
        return new Response(url.includes('ios-app-store') ? '1.101' : '1.101.67');
      },
    });
    assert.equal(refreshExitCode(await refresh(first,false)), 0);
    assert.equal(refreshExitCode(await refresh('2026-12-20T07:00:00.000Z',true)), 0);
    const stale = await refresh(next,true);
    assert.equal(refreshExitCode(stale), 2);
    assert.equal(stale.stale?.['brave-versions'], first);
    const restored = await refresh('2026-12-20T08:00:00.000Z',false);
    assert.equal(refreshExitCode(restored), 0);
    assert.equal(restored.stale?.['brave-versions'], undefined);
  } finally {
    if (before === undefined) delete process.env.TRACKER_DATA_DIR;
    else process.env.TRACKER_DATA_DIR = before;
    rmSync(dir,{recursive:true,force:true});
  }
});
