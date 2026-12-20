import assert from 'node:assert/strict';
import test from 'node:test';
import { INFERRED_CLOSURES, RETRACTED_EVENTS } from '../config/retractions.ts';
import { mergeHistory, type Snapshot } from '../src/derive/changes.ts';
import { deriveSnapshot } from '../src/derive/index.ts';
import type { ChangeEvent, SourceEnvelope, WorkItem } from '../src/lib/types.ts';
import { detailPage } from '../src/site/pages/work.ts';
import { fixFacts } from '../src/site/view.ts';
import { byId, tl, wi } from './helpers.ts';

const now = '2026-12-20T07:00:00Z';
const mergedAt = '2026-08-20T07:00:00Z';
const issue = wi('brave/brave-browser#58167', { title: 'Use v6 format for unshielding', labels: ['bug'] });
const other = wi('brave/brave-browser#58264', { title: 'Fix unshielding' });
const pr = wi('brave/brave-core#39159', { title: 'Refactor unshielding', state: 'merged', mergeCommitSha: 'abc', mergedAt,
  headRef: 'brave_58167_4', branchRefs: [issue.id], resolvesRefs: [other.id] });
const uplift = wi('brave/brave-core#40000', { baseRef: '1.97.x', upliftOfRefs: [pr.id], state: 'merged', mergedAt });

function derive(items: Record<string, WorkItem>, prev: Snapshot | null = null) {
  const build = { platform: 'desktop', channel: 'release', version: '1.97.20', tag: 'v1.97.20',
    url: 'https://example.org/1.97.20', basis: 'test', publishedAt: null };
  const sources: Record<string, unknown> = {
    'github-items': { items, excluded: {} },
    'brave-versions': { current: [build] },
    'build-inclusion': { byPr: { [pr.id]: { sha: 'abc', domain: 'master', maxExcluded: null,
      minIncluded: { ...build, checkedAt: now } } } },
  };
  return deriveSnapshot({ now, trigger: 'test', status: {}, get<T>(id: string) {
    return sources[id] ? { sourceId: id, retrievedAt: now, schema: id === 'build-inclusion' ? 2 : 1, data: sources[id] } as SourceEnvelope<T> : null;
  } }, prev, []);
}

test('a branch hint remains visible without borrowing another issue’s PR, uplift, build or release event', () => {
  const items = byId(issue, pr, uplift, other);
  const { snapshot } = derive(items);
  for (const id of [issue.id, other.id]) snapshot.builds[id]['desktop/release'] = false;
  const { site, events } = derive(items, snapshot);
  const candidate = site.groups.find(g => g.id === issue.id)!;
  const confirmed = site.groups.find(g => g.id === other.id)!;
  assert.deepEqual(candidate.members.mentions, [pr.id]);
  assert.deepEqual(candidate.members.masterPrs, []);
  assert.deepEqual(candidate.members.uplifts, []);
  assert.equal(candidate.status.stage, 'open');
  assert.equal(fixFacts(candidate).inBuild, null);
  assert.deepEqual(confirmed.members.masterPrs, [pr.id]);
  assert.deepEqual(confirmed.members.uplifts, [uplift.id]);
  assert.equal(confirmed.status.stage, 'in-release-build');
  assert.deepEqual(events.filter(e => e.kind === 'in-build').map(e => e.itemIds), [[other.id]]);
  const html = detailPage(candidate, site, items, events, []).value;
  assert.match(html, /Possible relationship/);
  assert.doesNotMatch(html, /Linked fix<\/span><span class="fs-v">Merged/);
  assert.equal(html.split(pr.url).length - 1, 1);
});

test('independent GitHub closing evidence supersedes a branch hint', () => {
  for (const items of [
    byId(issue, { ...pr, closingRefs: [issue.id] }),
    byId({ ...issue, timeline: [tl('closed', mergedAt, { ref: pr.id })] }, pr),
  ]) {
    const group = derive(items).site.groups.find(g => g.id === issue.id)!;
    assert.deepEqual(group.members.mentions, []);
    assert.equal(group.status.stage, 'in-release-build');
  }
});

test('historical build inferences are withdrawn while true closure dates and PR events survive incomplete replay', () => {
  const record = (id: string, kind: ChangeEvent['kind']): ChangeEvent => ({
    id, kind, basis: 'observed', detectedAt: mergedAt, sourceAt: mergedAt, title: 'test',
    impact: 'Closed as completed; linked PR merged earlier.', itemIds: [issue.id], links: [], evidence: [],
    highlight: null, topic: null, platforms: [], channel: null,
  });
  const withdrawn = ['62dcd46c4717abc2', 'c7c1e1ce49428b88'];
  for (const id of withdrawn) assert.match(RETRACTED_EVENTS[id], /branch/i);
  const history = [...withdrawn.map(id => record(id, 'in-build')),
    ...[...INFERRED_CLOSURES].map(id => record(id, 'issue-closed')), record('other', 'pr-merged')];
  const { events, added } = mergeHistory(history, [], now, null);
  assert.equal(added, 0);
  assert.equal(events.length, 4);
  for (const e of events.filter(e => e.kind === 'issue-closed')) {
    assert.match(e.correction!.reason, /branch/);
    assert.doesNotMatch(e.impact, /linked PR merged/);
    assert.equal(e.detectedAt, mergedAt);
  }
  assert.deepEqual(events.find(e => e.id === 'other'), history.at(-1));
  assert.deepEqual(mergeHistory(events, [], '2026-12-21T00:00:00Z', now).events, events);
});
