import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_PROVENANCE } from '../config/activity-provenance.ts';
import { generateEvents, mergeHistory, type ChangeInputs, type Snapshot } from '../src/derive/changes.ts';
import { captureEvidence, recoverProof } from '../src/derive/activity-evidence.ts';
import type { CapabilityRow } from '../src/derive/capabilities.ts';
import type { SiteData } from '../src/derive/index.ts';
import type { ChangeEvent, ChannelVersion } from '../src/lib/types.ts';
import { PAGE_SIZE, type ActivityEntry } from '../src/site/activity.ts';
import { activityIndex } from '../src/site/client/activity.ts';
import { activityPages, visibleEvents } from '../src/site/pages/changes.ts';
import { wi } from './helpers.ts';

const before = '2026-12-10T10:25:43.908Z';
const now = '2026-12-11T05:53:54.465Z';
const snapshot = (at: string): Snapshot => ({
  at, rulesVersion: 18, builds: {}, flags: {}, masterDeps: {}, forkPin: null, capabilities: {}, docs: {}, goneEvidence: [],
});
const input = (): ChangeInputs => ({
  now, prev: snapshot(before), current: snapshot(now), items: {}, groups: [], groupOfItem: new Map(), changelog: [],
  releaseDates: new Map(), upstream: null, deps: null, advisories: [], community: [], docs: [], evidence: [], capabilityNames: {}, lineChannel: {},
});
const event = (id: string, partial: Partial<ChangeEvent> = {}): ChangeEvent => ({
  id, kind: 'item-tracked', sourceAt: before, detectedAt: now, basis: 'observed', title: 'Shielded test',
  impact: 'New issue', highlight: null, itemIds: [], topic: null, platforms: [], channel: null,
  links: [], evidence: [], ...partial,
});
const data = { groups: [], topics: [], capabilities: [], upstream: { services: null } } as unknown as SiteData;

test('Activity captures the actual build, rules and before/after evidence of each feature', () => {
  const i = input();
  const details = 'https://github.com/brave/brave-browser/issues/62702';
  for (const s of [i.prev!, i.current]) {
    const resolved = s.at === now;
    const version = resolved ? '1.100.61' : '1.100';
    const status = resolved ? 'in-build' : 'not-verified';
    const channel: ChannelVersion = { version, platform: 'ios', channel: 'release', basis: 'App Store', url: 'https://versions.brave.com/', tag: resolved ? 'v1.100.61' : null, publishedAt: null, detail: resolved ? { 'ios-release-notes-issue': details } : {} };
    const rows: CapabilityRow[] = ['fees', 'sync'].map((id) => ({
      id, name: id, notes: [], description: '',
      cells: [{ platform: 'ios', channel: 'release', version, status, summary: resolved ? 'Source found' : 'Exact build unknown',
        evidence: [{ kind: 'source', text: 'source', url: `https://example.org/${id}/${version}` }] }],
    }));
    s.capabilities = Object.fromEntries(rows.map((r) => [r.id, { 'ios/release': status }]));
    s.capabilityEvidence = captureEvidence(rows, [channel]);
  }
  const events = mergeHistory([], generateEvents(i), now, before).events;
  assert.equal(events.length, 2);
  for (const e of events) {
    assert.equal(e.capability?.before.tag, null);
    assert.equal(e.capability?.after.tag, 'v1.100.61');
    assert.equal(e.capability?.after.rulesVersion, 18);
    assert.equal(e.capability?.before.capturedAt, before);
    assert.ok(e.links.some((l) => l.label.startsWith('Before') && l.url.endsWith('/1.100')));
    assert.ok(e.links.some((l) => l.label.startsWith('After') && l.url === details));
  }
  const grouped = visibleEvents(events, data);
  assert.equal(grouped.length, 1);
  assert.match(grouped[0].title, /iOS Release .*Build identified for 1.100.61/);
  assert.equal(grouped[0].groupedIds?.length, 2);
  for (const e of events) assert.ok(grouped[0].evidence.some((t) => t.includes(e.id)));
  assert.equal(visibleEvents([events[0], { ...events[1], detectedAt: before }], data).length, 2);
});

test('Archived comparisons only restore matching original records and cannot resurrect retractions', () => {
  const e = event('132bda372eb2c6c8', { kind: 'capability-changed', platforms: ['ios'], channel: 'release', evidence: ['not-verified → in-build'] });
  const restored = recoverProof(e);
  assert.equal(restored.capability?.source, 'build-resolved');
  assert.equal(restored.capability?.before.capturedAt, before);
  assert.equal(restored.capability?.after.rulesVersion, 17);
  assert.equal(restored.links.filter((l) => l.url.includes('/blob/')).length, 2);
  assert.deepEqual(recoverProof(restored), restored);
  assert.equal(recoverProof({ ...e, id: 'unrelated' }).capability, undefined);
  assert.equal(mergeHistory([e], [], now, before, { [e.id]: 'withdrawn' }).events.length, 0);
  assert.equal(Object.values(ACTIVITY_PROVENANCE).flatMap((p) => Object.keys(p.cells)).length, 59);
});

test('The October NU7 announcement stays dated and separate from activation on every replay', () => {
  const announcement = event('20636a091dd46071', {
    kind: 'upstream-release', detectedAt: '2026-10-21T23:21:46.760Z', title: 'NU7 activation height is now “3543405”',
    impact: 'The next Zcash network upgrade has a new Mainnet activation value.', evidence: ['TBD → 3543405'],
  });
  const dated = recoverProof(announcement);
  assert.match(dated.title, /NU7 mainnet height recorded as 3,543,405/);
  assert.match(dated.impact, /October 21, 2026/);
  assert.deepEqual(dated.evidence, announcement.evidence);
  assert.deepEqual(recoverProof(dated), dated);
  assert.equal(recoverProof({ ...announcement, id: 'different' }).title, announcement.title);
});

test('Context-only events remain out of Activity on both new and old generations', () => {
  const item = wi('brave/brave-browser#61558', { title: 'Tor test' });
  const i = input();
  i.items = { [item.id]: item };
  i.groupOfItem.set(item.id, item.id);
  i.groups = [{
    group: { id: item.id, lead: item.id, issues: [], masterPrs: [], uplifts: [], duplicates: [], mentions: [], epic: null, children: [] },
    relevance: 'context', topic: { id: 'tests', name: 'tests' }, title: item.title,
    status: { builds: [{ platform: 'ios', channel: 'release', included: true }] } as ChangeInputs['groups'][number]['status'],
  }];
  i.prev!.builds[item.id] = { 'ios/release': false };
  assert.deepEqual(generateEvents(i), []);
  const d = { ...data, groups: [{ lead: item.id, relevance: 'context' }] } as SiteData;
  const build = { via: 'brave/brave-core#11111', version: '1.100.61' };
  const row = (id: string) => event(id, { kind: 'in-build', itemIds: [id], build, platforms: ['ios'], channel: 'release' });
  const pr = wi(build.via);
  const feed = visibleEvents([row(item.id), row('a'), row('b')], { ...d, items: { [build.via]: { ...pr, timelineCount: 0 } } });
  assert.equal(feed.length, 1);
  assert.deepEqual(feed[0].groupedIds, ['a', 'b']);
  assert.match(feed[0].title, /11111 covers 2/);
  assert.deepEqual(feed[0].itemIds, []);
  assert.equal(feed[0].links[0].url, pr.url);
});

test('Promotion to a final changelog updates release wording in place on an ordinary refresh', () => {
  const draft = event('draft', { kind: 'released', links: [{ label: 'iOS release-notes issue #12345', url: 'https://example.org/draft' }], detectedAt: before });
  const current = { ...draft, key: 'draft', title: 'Published', links: [{ label: 'CHANGELOG_iOS.md L71', url: 'https://example.org/changelog' }] };
  const result = mergeHistory([draft], [current], now, before);
  assert.equal(result.added, 0);
  assert.equal(result.events[0].detectedAt, before);
  assert.equal(result.events[0].correction?.originalSource, draft.links[0].url);
  assert.equal(result.events[0].title, 'Published');
});

test('Static Activity pages are bounded and filtered across all pages, including special characters and ID links', () => {
  const injected = '</script><b>untrusted</b>';
  const events = Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, i) => event(String(i), {
    title: i === PAGE_SIZE * 2 ? injected : 'Test wallet',
    kind: i === 0 ? 'community-report' : 'released',
    highlight: i === 0 ? null : 'release',
  }));
  const pages = Array.from(activityPages(data, events));
  assert.deepEqual(pages.map((p) => p.path), ['changes/', 'changes/page/2/', 'changes/page/3/']);
  assert.deepEqual(pages.map((p) => p.body.value.match(/<li class="ev /g)?.length), [PAGE_SIZE, PAGE_SIZE, 1]);
  for (const page of pages) assert.equal(page.body.value.includes(injected), false);
  const index = pages[0].body.value.match(/id="activity-data">([^<]+)</)?.[1];
  assert.ok(index);
  const entries: ActivityEntry[] = JSON.parse(index);
  const query = (q: string) => activityIndex(entries)(new URLSearchParams(q));
  assert.equal(query('q=untrusted').cards[0].title, injected);
  assert.equal(query('event=3').cards[0].ids[0], '3');
  assert.equal(query('scope=brave&highlight=release&page=2').cards.length, PAGE_SIZE);
  assert.equal(query('scope=community&basis=observed').total, 1);
  assert.equal(query('q=unknown').cards.length, 0);
  assert.equal(query('page=9999').cards.length, 1);
  assert.equal(query('page=-1').page, 1);
});
