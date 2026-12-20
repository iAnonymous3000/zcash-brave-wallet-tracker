import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGroups, buildRelations, groupRelevance } from '../src/derive/relations.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { githubItems, relevanceOf, type GithubItemsData } from '../src/ingest/sources/github-items.ts';
import { byId, wi } from './helpers.ts';

const now = '2026-12-20T02:00:00Z';
const base = '1'.repeat(40);
const head = '2'.repeat(40);
const folder = 'components/brave_wallet/browser/zcash';
const pull = (number: number, body: string) => ({
  __typename: 'PullRequest', number, title: 'Shared transaction update', state: 'OPEN', body,
  baseRefName: 'master', baseRefOid: base, headRefOid: head, url: 'https://github.com/brave/brave-core/pull/' + number,
});
const issue = (number: number, title: string, body: string) => ({
  __typename: 'Issue', number, title, body, state: 'OPEN', labels: {
    nodes: [{ name: 'feature/web3/wallet' }], pageInfo: { hasNextPage: false },
  }, url: 'https://github.com/brave/brave-browser/issues/' + number,
});
const ref = (n: number) => 'brave/brave-core#' + n;
const files = (path: string, oid = head, hasNextPage = false) => ({
  headRefOid: oid, baseRefOid: base, changedFiles: 1,
  files: { nodes: [{ path }], pageInfo: { hasNextPage } },
});

/** Only return search hits for the exact query under test. File queries have
 * their own revision so a pushed commit between the two reads can be simulated. */
function setup(nodes: Record<string, unknown>, searches: Record<string, number[]>, readFiles: (n: number) => unknown, remaining = 200) {
  const checked: number[] = [];
  const gh = {
    paginate: async () => ({ items: [], truncated: false }),
    searchIssues: async (q: string) => ({
      hits: (searches[q] ?? []).map(number => ({ number, repository_url: 'https://api.github.com/repos/' + q.split(' ')[0].slice(5) })),
      incomplete: false, limitations: [],
    }),
    graphql: async (query: string, vars?: { number: number }) => {
      if (vars) {
        checked.push(vars.number);
        return { data: { repository: { pullRequest: readFiles(vars.number) } }, errors: [] };
      }
      const repo = query.includes('name: "brave-core"') ? 'brave/brave-core' : 'brave/brave-browser';
      const entries = [...query.matchAll(/n(\d+): issueOrPullRequest/g)].map(([, n]) => ['n' + n, nodes[repo + '#' + n]]);
      return { data: { repository: Object.fromEntries(entries) }, errors: [] };
    },
  };
  const collect = (prev: GithubItemsData | null = null) => githubItems.collect({
    now, gh, get: () => null, http: { remaining: () => remaining },
  } as unknown as Ctx, prev);
  return { checked, collect };
}

test('open PRs need an exact changed path, cached only for the same revisions', async () => {
  const live = pull(34309, 'Bitcoin, Zcash and Cardano. Resolves brave/brave-browser#53249');
  const target = issue(53249, 'Shared data structure', 'Shared by bitcoin, zcash and cardano');
  const nodes = {
    [ref(34309)]: live, [ref(34308)]: pull(34308, 'Also mentions Zcash.'),
    [ref(37368)]: { ...pull(37368, ''), title: 'Cleanup librustzcash deps', isDraft: true },
    'brave/brave-browser#53249': target,
  };
  let response = files(folder + '/zcash_transaction.cc');
  const { collect, checked } = setup(nodes, {
    'repo:brave/brave-core zcash is:pr': [34309, 34308],
    'repo:brave/brave-core librustzcash is:pr in:title,body': [37368],
  }, n => n === 34309 ? response : files(folder + '_other/bitcoin.cc'));
  const first = await collect();
  assert.equal(first.partial, false);
  assert.equal(first.data.items[ref(34309)].relevance, 'direct');
  assert.equal(first.data.items[ref(34308)], undefined);
  assert.equal(first.data.items[ref(37368)].isDraft, true);
  assert.ok(first.data.items['brave/brave-browser#53249']);
  const again = await collect(first.data);
  assert.deepEqual(checked, [34309, 34308]);
  live.headRefOid = '3'.repeat(40);
  for (const incomplete of [response, files('other.cc', live.headRefOid, true)]) {
    response = incomplete;
    const result = await collect(again.data);
    assert.equal(result.partial, true);
    assert.equal(result.data.verification!.unresolved[ref(34309)].outcome, 'retained');
    assert.deepEqual(result.data.items[ref(34309)], first.data.items[ref(34309)]);
  }
  response = files('other.cc', live.headRefOid);
  const negative = await collect(again.data);
  assert.equal(negative.partial, false);
  assert.equal(negative.data.items[ref(34309)], undefined);
  assert.equal(negative.data.openPaths![ref(34309)].path, null);
});

test('file lookups stop at the budget and retry unresolved candidates on later checks', async () => {
  const ns = Array.from({ length: 13 }, (_, i) => 20000 + i);
  const { collect, checked } = setup(Object.fromEntries(ns.map(n => [ref(n), pull(n, 'Also Zcash')])),
    { 'repo:brave/brave-core zcash is:pr': ns }, () => files('bitcoin.cc'));
  const first = await collect();
  assert.equal(first.partial, true);
  assert.equal(checked.length, 12);
  assert.equal(first.data.verification!.unresolved[ref(ns[12])].outcome, 'unavailable');
  assert.equal((await collect(first.data)).partial, false);
  assert.deepEqual(checked, ns);
  const low = setup({ [ref(20000)]: pull(20000, 'Also Zcash') }, { 'repo:brave/brave-core zcash is:pr': [20000] }, () => null, 58);
  assert.equal((await low.collect()).partial, true);
  assert.equal(low.checked.length, 0, 'reserve linked detail requests and retries');
});

test('the Unified Address issue retains its implementing PR found from a cross-reference', async () => {
  const id = 'brave/brave-browser#52347';
  const memo = { ...issue(52347, '[Wallet] Memo field adds junk characters', 'Send to a Unified address'), timelineItems: {
    pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'CrossReferencedEvent', createdAt: now, willCloseTarget: false,
      source: { __typename: 'PullRequest', number: 33475, repository: { nameWithOwner: 'brave/brave-core' } } }],
  } };
  const pr = { ...pull(33475, 'Resolves <https://github.com/brave/brave-browser/issues/52347>'), state: 'MERGED', merged: true };
  const { collect } = setup({ [id]: memo, [ref(33475)]: pr },
    { 'repo:brave/brave-browser "unified address" wallet in:title,body': [52347] }, () => null);
  const { data } = await collect();
  const groups = buildGroups(data.items, buildRelations(data.items));
  assert.deepEqual(groups.find(g => g.id === id)?.masterPrs, [ref(33475)]);
});

test('wallet paths qualify before exclusion and on replay without promoting unrelated sibling tasks', () => {
  const labels = ['feature/web3/wallet'];
  for (const file of ['internal/orchard_bundle_manager_unittest.cc', 'internal/orchard_storage/orchard_storage_unittest.cc',
    'zcash/v6_zcash_serializer_unittest.cc']) {
    const title = 'Test violations in ' + file.split('/').at(-1);
    const body = 'Unit tests in components/brave_wallet/browser/' + file;
    assert.equal(relevanceOf(title, labels, body).direct, true);
    assert.equal(relevanceOf('Other unit tests', labels, body).direct, false);
  }
  for (const path of ['internal/orchard_storage/orchard_storage.cc:1013', 'zcash/zcash_grpc_utils.cc#L34']) {
    const body = 'components/brave_wallet/browser/' + path;
    const bug = wi('brave/brave-browser#60900', { labels: [...labels, 'bug'], title: 'Shared function', bodyExcerpt: body, relevance: 'mention' });
    assert.equal(relevanceOf(bug.title, bug.labels, body).direct, true);
    assert.equal(groupRelevance({ lead: bug.id, masterPrs: [] }, byId(bug)), 'direct');
    assert.equal(relevanceOf(bug.title, labels, body).direct, false);
  }
  const lead = wi('brave/brave-browser#44748', { title: 'Polkadot address space support', relevance: 'linked' });
  const pr = wi(ref(28880), { closingRefs: [lead.id], discovery: ['path:' + folder] });
  assert.equal(groupRelevance({ lead: lead.id, masterPrs: [pr.id] }, byId(lead, pr)), 'context');
});
