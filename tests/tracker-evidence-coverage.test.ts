import test from 'node:test';
import assert from 'node:assert/strict';
import { byId, wi } from './helpers.ts';
import { classifyTopic, deriveSnapshot } from '../src/derive/index.ts';
import { groupRelevance } from '../src/derive/relations.ts';
import { relevanceOf, toWorkItem, type ItemVerification } from '../src/ingest/sources/github-items.ts';
import { releaseLineage, resolvedReleaseEvidence } from '../src/ingest/sources/changelogs.ts';
import { groupReleaseNotes } from '../src/site/view.ts';
import { releasesPage } from '../src/site/pages/releases.ts';
import { detailPage, workPage } from '../src/site/pages/work.ts';
import { reportsPage } from '../src/site/pages/other.ts';
import { maskTransferDetails, reportExcerpt, sanitizeCommunityHistory, sanitizeCommunityTopic } from '../src/lib/community-privacy.ts';
import type { CommunityTopic, EvidenceRecord, SourceEnvelope, WorkItem } from '../src/lib/types.ts';

const now = '2026-12-14T00:00:00Z';
const prior = '2026-10-14T23:16:08Z';
function derive(items: Record<string, WorkItem> = {}, evidence: EvidenceRecord[] = [], verification?: ItemVerification, topics: CommunityTopic[] = []) {
  const sources: Record<string, unknown> = {
    'github-items': { items, excluded: {}, verification },
    'brave-changelogs': { entries: [], evidence, files: [] },
    community: { topics },
  };
  return deriveSnapshot({ now, trigger: 'test', status: {}, get<T>(id: string) {
    return sources[id] ? { sourceId: id, retrievedAt: now, schema: 1, data: sources[id] } as SourceEnvelope<T> : null;
  } }, null, []);
}

function line(over: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return { kind: 'changelog', id: 'final', platform: 'ios', version: '1.95.104',
    text: 'Added Zcash Ironwood migration banner. (#58493)', permalink: 'https://example.test/ios#L8',
    source: 'CHANGELOG_iOS.md', firstSeenAt: prior, lastSeenAt: now, goneSince: null, ...over };
}

test('H5: an iOS draft promoted to a changelog wins in either capture order without modifying source evidence', () => {
  const final = line();
  const draft = line({ id: 'draft', source: 'pending iOS release notes (draft issue #59793)',
    permalink: 'https://github.com/brave/brave-browser/issues/59793', goneSince: prior });
  for (const rows of [[draft, final], [final, draft]]) {
    const before = structuredClone(rows);
    const { site, snapshot } = derive({}, rows);
    const shown = groupReleaseNotes(rows);
    assert.deepEqual(resolvedReleaseEvidence(rows), [final]);
    assert.deepEqual(snapshot.goneEvidence, []);
    assert.equal(site.evidenceGone, 0);
    assert.equal(site.evidenceCount, 2);
    assert.equal(shown[0].lines[0].earlier?.[0].reason, 'promotion');
    const html = releasesPage(site, shown, []).value;
    assert.match(html, /Promoted from release-notes issue/);
    assert.doesNotMatch(html, /removed upstream since capture/);
    assert.deepEqual(rows, before);
  }
});

test('H5: two readings of one immutable source are an extraction correction, a genuine removal remains visible', () => {
  const active = line({ platform: 'desktop', text: 'Zcash Shielded -> Transparent (#45875)', source: 'CHANGELOG_DESKTOP.md',
    permalink: 'https://github.com/brave/brave-browser/blob/' + 'a'.repeat(40) + '/CHANGELOG_DESKTOP.md#L556' });
  const old = { ...active, id: 'old', text: active.text.replace('>', ''), goneSince: prior };
  const removed = line({ id: 'distinct', permalink: 'https://example.test/ios#L9', text: 'Removed Zcash line (#12345)', goneSince: prior });
  for (const rows of [[active, old, removed], [removed, old, active]]) {
    assert.equal(releaseLineage(rows).find((r) => r.record === active)?.earlier[0].reason, 'extraction');
    const { site, snapshot } = derive({}, rows);
    assert.deepEqual(snapshot.goneEvidence, ['distinct']);
    const html = releasesPage(site, groupReleaseNotes(rows), []).value;
    assert.equal(html.match(/removed upstream since capture/g)?.length, 1);
    assert.match(html, /Earlier extraction of the same line/);
  }
});

test('H5: a replacement needs a matching issue and a simultaneous source transition', () => {
  const old = line({ id: 'old', text: 'Earlier text (#58493)', goneSince: prior });
  assert.equal(releaseLineage([old, line()])[0].earlier[0].reason, 'replacement');
  assert.equal(resolvedReleaseEvidence([old, line({ firstSeenAt: now })]).length, 2);
  assert.equal(resolvedReleaseEvidence([old, line(), line({ id: 'other', text: 'Different note (#58493)' })]).length, 3);
});

test('QA requirement, recorded pass and incomplete GitHub recheck are independent', () => {
  const issue = wi('brave/brave-browser#57324', { title: '[Zcash] Token type', labels: ['QA/No', 'QA Pass-Win64'] });
  const items = byId(issue);
  const { site } = derive(items, [], { checkedAt: now, unresolved: {
    [issue.id]: { outcome: 'retained', missingSince: prior, lastVerifiedAt: '2026-10-14T21:16:08Z' },
  } });
  const html = detailPage(site.groups[0], site, items, [], []).value;
  assert.match(html, /QA not required/);
  assert.match(html, /Passed Win64/);
  assert.doesNotMatch(html, /Not QA-tested/);
  assert.match(html, /Incomplete GitHub check/);
  assert.match(html, /2026-10-14T21:16:08Z/);
  assert.match(workPage(site).value, /Incomplete GitHub check/);
});

test('H9: a bulk PR touching Zcash does not promote siblings, while a real Zcash test stays discoverable', () => {
  const sibling = wi('brave/brave-browser#61558', { title: 'Tor Snowflake test', relevance: 'linked' });
  const zcash = wi('brave/brave-browser#61216', { title: 'Zcash shielded sync test' });
  const pr = wi('brave/brave-core#42171', { closingRefs: [sibling.id, zcash.id], discovery: ['path:components/brave_wallet/browser/zcash'] });
  const { site } = derive(byId(sibling, zcash, pr));
  assert.equal(site.groups.find((g) => g.lead === sibling.id)?.relevance, 'context');
  assert.equal(site.groups.find((g) => g.lead === zcash.id)?.relevance, 'direct');
  const html = workPage(site).value;
  assert.match(html, /data-relevance="context"[^>]+ hidden>/);
  assert.doesNotMatch(html, /data-relevance="direct"[^>]+ hidden>/);
  assert.doesNotMatch(classifyTopic(['Migrate tx meta database format to a one level dict'], []).id, /ironwood/);
});

test('H9: distinguish Orchard file evidence from sibling tests and corroborate the Wallet confirmation action', () => {
  const orchard = wi('brave/brave-browser#61168', {
    title: 'Test best-practice violations in orchard_sync_state_unittest.cc', relevance: 'linked',
    bodyExcerpt: 'Unit tests in components/brave_wallet/browser/internal/orchard_sync_state_unittest.cc',
  });
  const unrelated = wi('brave/brave-browser#61063', { title: 'Test site_settings_handler_unittest.cc', relevance: 'linked', bodyExcerpt: orchard.bodyExcerpt });
  const pr = wi('brave/brave-core#41583', { discovery: ['path:components/brave_wallet/browser/zcash'], closingRefs: [orchard.id, unrelated.id] });
  const items = byId(orchard, unrelated, pr);
  assert.equal(groupRelevance({ lead: orchard.id, masterPrs: [pr.id] }, items), 'direct');
  assert.equal(groupRelevance({ lead: unrelated.id, masterPrs: [pr.id] }, items), 'context');
  const shield = wi('brave/brave-browser#49621', { title: 'Handle Confirm Shield in New Confirmation Panel', relevance: 'linked', labels: ['feature/web3/wallet'] });
  const confirm = wi('brave/brave-core#31412', { title: 'feat(wallet): Handle Confirm Shield in New Confirmation Panel', relevance: 'mention', bodyExcerpt: 'The button should say Shield ZEC.', closingRefs: [shield.id] });
  const group = { lead: shield.id, masterPrs: [confirm.id] };
  assert.equal(groupRelevance(group, byId(shield, confirm)), 'direct');
  assert.equal(groupRelevance(group, byId(shield, { ...confirm, closingRefs: [shield.id, unrelated.id] })), 'context');
  assert.equal(groupRelevance(group, byId(shield, { ...confirm, bodyExcerpt: 'Enable Shields' })), 'context');
});

test('M1: a technical mention with branch and title corroboration is a lead, not a confirmed implementation', () => {
  assert.equal(relevanceOf('Remove duplicate hashbrown crates', [], 'Zcash through Orchard').mention, true);
  const issue = wi('brave/brave-browser#62455', { title: '[ZCash] Move background web contents to separate component' });
  const pr = toWorkItem({ __typename: 'PullRequest', number: 42367, title: 'Move BackgroundWebContents out of local_ai',
    body: 'Reusable for the Zcash WASM core.', headRefName: 'brave_62455', merged: true, state: 'MERGED', mergedAt: prior,
    url: 'https://github.com/brave/brave-core/pull/42367', createdAt: prior, updatedAt: prior }, 'brave/brave-core', ['search:zcash'], now);
  assert.equal(pr.relevance, 'mention');
  const items = byId(issue, pr);
  const { site } = derive(items);
  const group = site.groups.find((g) => g.id === issue.id)!;
  assert.deepEqual(group.members.mentions, [pr.id]);
  assert.deepEqual(group.members.masterPrs, []);
  assert.equal(group.status.implementation.state, 'none');
  assert.match(detailPage(group, site, items, [], []).value, /Possible relationship/);
});

test('M4: match a relevant reply, skip incidental asset lists and mask before storage, rendering and historical replay', () => {
  const id = '0a'.repeat(32);
  const address = 'u1' + 'q'.repeat(98);
  const title = 'Zcash transfer ' + id;
  const snippet = reportExcerpt('How can I recover?', ['Hello', 'Brave Wallet sent ZEC to ' + address + ' ' + id], false)!;
  assert.match(snippet, /Brave Wallet sent ZEC/);
  assert.equal(reportExcerpt('Rewards eligibility', ['My account supports BTC, ETH, ZEC, BAT, ADA.'], false), null);
  assert.equal(maskTransferDetails(maskTransferDetails(snippet)), snippet);
  const topic: CommunityTopic = { id: 19, title, excerpt: snippet, url: 'https://community.brave.app/t/' + id + '/19', categoryId: 131, categoryName: 'Wallet',
    createdAt: prior, lastPostedAt: prior, postsCount: 2, replyCount: 1, views: 2, closed: false, archived: false, hasAcceptedAnswer: false, tags: [address], githubRefs: [], matchedTerms: ['zec'], retrievedAt: prior };
  const { site, events } = derive({}, [], undefined, [topic]);
  assert.equal(events.filter((e) => e.kind === 'community-report').length, 1);
  assert.equal(sanitizeCommunityTopic(topic).url, 'https://community.brave.app/t/19');
  const clean = sanitizeCommunityHistory(events.map((e) => ({ ...e, title })), site.community);
  assert.equal(clean.length, 1);
  assert.deepEqual(sanitizeCommunityHistory(clean, []), []);
  const all = JSON.stringify([site.community, reportsPage(site).value, clean, events]);
  assert.equal(all.includes(id), false);
  assert.equal(all.includes(address), false);
});
