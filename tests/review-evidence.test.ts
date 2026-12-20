import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewEvidence } from '../scripts/review-evidence.ts';
import type { Cell } from '../src/derive/capabilities.ts';
import { networkUpgrades, REVIEW_DATE, upgradeFromDeployment } from '../src/lib/network-upgrades.ts';

const site = { generatedAt: REVIEW_DATE + 'T17:00:00Z', capabilities: [], upstream: {} };
const now = Date.parse(site.generatedAt);

test('offline review distinguishes a new deployment and a revised schedule from incomplete reads', () => {
  const settled = { name: 'NU7', height: 3543405, evidence: 'https://example.test/index' };
  const deployment = { name: 'NU8', zip: '0280', status: 'Draft', document: 'https://example.test/280', mainnet: 3800000, testnet: 4726000 };
  const revised = upgradeFromDeployment(deployment, settled, site.generatedAt);
  const added = upgradeFromDeployment({ ...deployment, name: 'NU9', zip: '0777', document: 'https://example.test/777' }, settled, site.generatedAt);
  const report = (upgrades: typeof revised[]) => reviewEvidence({ ...site, upstream: { upgrades } }, [], now).network;
  const changes = report([revised, added]).changesFromBaseline;
  assert.deepEqual(changes.map(c => c.url), [revised.document, added.document]);
  assert.match(changes[0].title, /mainnet.*scheduled/);
  assert.match(changes[1].title, /deployment specification/);
  const incomplete = report([{ ...revised, retained: true }, { ...added, retained: true }]);
  assert.deepEqual(incomplete.changesFromBaseline, []);
  assert.equal(incomplete.incomplete.length, 2);
  const conflict = upgradeFromDeployment({ ...deployment, testnet: 4800000 }, settled, site.generatedAt);
  assert.deepEqual(report([conflict]).incomplete[0].unverified, ['testnet']);
});

test('review dates are reminders for mutable notes, never activation or a new observation', () => {
  const input = { ...site, generatedAt: '2026-12-20T05:00:00Z', upstream: { upgrades: networkUpgrades({}) } };
  const before = structuredClone(input);
  const threshold = Date.parse(REVIEW_DATE) + 30 * 86_400_000;
  const early = reviewEvidence(input, [], threshold - 1);
  const due = reviewEvidence(input, [], threshold);
  assert.ok(!early.manual.some(m => m.question.includes('NU8')));
  assert.ok(early.manual.some(m => m.question.includes('NU9')));
  assert.ok(early.manual.some(m => m.question.includes('light-client')));
  assert.ok(early.manual.every(m => !m.due && !m.question.includes('NU7')));
  assert.ok(due.manual.every(m => m.due && m.sources.length));
  assert.equal(due.network.baselineReviewedAt, '2026-12-20');
  assert.equal(reviewEvidence(site, [], now).network.baselineReviewedAt, REVIEW_DATE);
  assert.deepEqual(due.network.changesFromBaseline, []);
  assert.deepEqual(input, before);
});

test('review preserves uncertain coverage, recorded pin changes and both sides of Release disagreements', () => {
  assert.equal(reviewEvidence(site, [], now).dependencies.reachableOutsideWatchlist, null);
  const dependencyCoverage = { outsideWatchlist: ['example'], lockfile: 'https://example.test/lock' };
  const cell: Cell = { platform: 'ios', channel: 'release', status: 'available', version: '1.99.1', summary: '', evidence: [
    { kind: 'doc', text: 'Unavailable on iOS', url: 'https://example.test/docs', contrary: true },
    { kind: 'release-note', text: 'Added support', url: 'https://example.test/release' },
  ] };
  const row = { id: 'shielding', name: 'Shield funds', description: '', notes: [],
    cells: [cell, { ...cell, channel: 'beta' as const }, { ...cell, status: 'not-verified' as const }] };
  const change = { title: 'Pin changed', detectedAt: site.generatedAt, links: [{ label: 'Lock', url: dependencyCoverage.lockfile }] };
  const result = reviewEvidence({ ...site, upstream: { dependencyCoverage }, capabilities: [row] },
    [{ ...change, kind: 'dependency-bumped' }, { ...change, kind: 'upstream-release' }], now);
  assert.deepEqual(result.dependencies.reachableOutsideWatchlist, dependencyCoverage);
  assert.equal(result.dependencies.recordedChanges.length, 1);
  assert.deepEqual(result.dependencies.recordedChanges[0].sources, change.links);
  assert.equal(result.disagreements.length, 1);
  assert.deepEqual(result.disagreements[0].docs, ['https://example.test/docs']);
  assert.equal(result.disagreements[0].decidingSource, 'https://example.test/release');
});
