import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SiteData } from '../src/derive/index.ts';
import { networkUpgrades } from '../src/lib/network-upgrades.ts';
import { rankSearch } from '../src/site/client/logic.ts';
import { upstreamPage } from '../src/site/pages/other.ts';
import { searchIndex } from '../src/site/view.ts';

const frozen = JSON.parse(readFileSync(new URL('./fixtures/frozen/derived/site.json', import.meta.url), 'utf8')) as SiteData;
const href = { feature: (id: string) => `/features/${id}/`, work: (id: string) => `/work/${id}/`, page: (path: string) => `/${path}` };

test('structured search prioritizes exact matches and links to an actual upstream anchor', () => {
  const data = structuredClone(frozen);
  data.upstream.crates[0].retainedSince = '2026-12-12T12:30:00Z';
  const index = searchIndex(data, [], href);
  const doc = upstreamPage(data).value;
  assert.match(doc, /retained since <time datetime="2026-12-12T12:30:00Z"/);
  assert.match(doc, /id="dependency-build"/);
  assert.match(doc, /<table class="deps stack"/);
  assert.match(doc, /data-label="Adoption on master"/);
  for (const entry of index.filter(e => e.u.startsWith('/upstream/#'))) {
    assert.ok(doc.includes(`id="${entry.u.split('#')[1]}"`), entry.u);
  }
  for (const [query, anchor] of [
    ['NU8', 'upgrade-nu8'], ['NU 8', 'upgrade-nu8'], ['NU-8', 'upgrade-nu8'], ['ZIP 280', 'upgrade-nu8'],
    ['ZIP-0259', 'zip-0259'], ['ZIP259', 'zip-0259'], ['Zaino', 'server-zaino'], ['orchard', 'crate-orchard'],
    ['librustzcash', 'librustzcash'],
    ['exposure', 'adv-h'], ['explorers', 'proto-h'],
    ['GHSA-932p-ww36-57vg', 'advisory-ghsa-932p-ww36-57vg'],
  ]) assert.equal(rankSearch(index, query)[0]?.u, '/upstream/#' + anchor, query);
  assert.equal(rankSearch(index, 'tex')[0]?.u, '/features/addresses/#tex');
  assert.equal(rankSearch(index, 'ZIP-0320')[0]?.u, '/features/addresses/#tex');
});

test('a mixed desktop channel follows target versions even when the dependency reading is missing', () => {
  const data = structuredClone(frozen);
  const beta = data.channels.find(c => c.platform === 'desktop' && c.channel === 'beta')!;
  beta.detail = { 'beta-linux-x64': beta.version, 'beta-macos-arm64': '1.998.333' };
  const doc = upstreamPage(data).value;
  assert.match(doc, /value="v1\.998\.333"[^>]*data-targets="beta\/macos-arm64"[^>]*>[^<]*desktop\/beta · no dependency reading/);
  assert.doesNotMatch(doc, /data-build-tag="v1\.998\.333"/);
});

test('publisher-mapped RPCs find the matching advisory without assuming exposure', () => {
  const data = structuredClone(frozen);
  const id = 'GHSA-h268-r3v6-jqj6';
  data.upstream.advisories = [{ ...data.upstream.advisories[0], id, aliases: ['CVE-TEST'], summary: 'get_treestate', packages: ['Zaino'] }];
  const index = searchIndex(data, [], href);
  for (const q of ['GetTreeState', 'GetLatestTreeState', 'CVE-TEST']) {
    const entry = rankSearch(index, q)[0];
    assert.equal(entry.u, '/upstream/#advisory-' + id.toLowerCase());
    assert.equal(entry.s, 'Zaino, GetTreeState, GetLatestTreeState');
  }
});

test('ZIP and upgrade results disclose retained readings and dated reviews', () => {
  const data = structuredClone(frozen);
  data.upstream.zips['0259'].missing = true;
  data.upstream.upgrades = networkUpgrades({});
  const row = data.upstream.upgrades.find(n => n.name === 'NU7')!;
  row.retained = true;
  const index = searchIndex(data, [], href);
  assert.match(rankSearch(index, 'ZIP 259')[0].s, /^Last known status/);
  assert.match(rankSearch(index, 'NU7')[0].s, /^Last known \d{4}-\d{2}-\d{2}/);
  assert.match(rankSearch(index, 'NU8')[0].s, /^Reviewed \d{4}-\d{2}-\d{2}/);
  assert.match(upstreamPage(data).value, /Last known values/);
});

test('bulk PRs have one canonical result, exact context survives, broad results include multiple kinds', () => {
  const data = structuredClone(frozen);
  const pr = 'brave/brave-core#99999';
  data.items[pr] = { ...Object.values(data.items)[0], title: 'Batch updates', id: pr, kind: 'pr', number: 99999, url: 'https://github.com/brave/brave-core/pull/99999' };
  data.groups = Array.from({ length: 95 }, (_, i) => {
    const lead = `brave/brave-browser#${80000 + i}`;
    const group = data.groups[0];
    return { ...group, lead, id: lead, title: 'Zcash validation ' + i, relevance: i < 10 ? 'context' : 'direct', members: { ...group.members, masterPrs: [pr] } };
  });
  data.community = [{ ...data.community[0], title: 'Zcash sync trouble', url: 'https://community.brave.app/t/100' }];
  const index = searchIndex(data, [{ platform: 'android', version: '1.8', lines: [{ text: 'Zcash for Android', permalink: 'p', source: 'changelog', scope: 'zcash', draft: false, removed: false, issueRefs: [] }] }], href);
  for (const ref of ['brave-core#99999', pr, '#99999', '99999', data.items[pr].url, data.items[pr].url + '#discussion_r1']) {
    assert.equal(rankSearch(index, ref)[0]?.t, 'Batch updates', ref);
    assert.equal(rankSearch(index, ref).filter(e => e.t === 'Batch updates').length, 1);
  }
  assert.equal(rankSearch(index, '#80001')[0]?.t, 'Zcash validation 1');
  const broad = rankSearch(index, 'zcash');
  assert.equal(broad.length, 40);
  assert.ok(broad.every(e => !e.exactOnly));
  for (const kind of ['Work', 'Community', 'Release note']) assert.ok(broad.some(e => e.k === kind), kind);
});
