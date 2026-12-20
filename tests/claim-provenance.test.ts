import test from 'node:test';
import assert from 'node:assert/strict';
import { DERIVE_RULES_VERSION } from '../src/derive/changes.ts';
import { deriveSnapshot } from '../src/derive/index.ts';
import { checkSig, SOURCE_CHECKS } from '../config/capabilities.ts';
import { evidenceId } from '../src/ingest/sources/changelogs.ts';
import type { ChannelVersion, SourceEnvelope } from '../src/lib/types.ts';
import { byId, wi } from './helpers.ts';

const now = '2026-12-14T11:00:00.000Z';
const read = '2026-12-12T09:00:00.000Z';
const published = '2026-12-10T16:00:00.000Z';
const base: ChannelVersion = {
  platform: 'desktop', channel: 'release', version: '1.101.1', tag: 'v1.101.1', publishedAt: null,
  url: 'https://versions.brave.com/latest/release-windows-x86.version', basis: 'fixture',
  detail: { 'release-windows-x86': '1.101.1', 'release-macos-arm64': '1.101.2', 'release-linux-x64': '1.101.2' },
};
const flags = (tag: string, at: string) => ({
  tag, version: tag.slice(1), permalink: 'https://example.org/' + tag, retrievedAt: at,
  flags: [{ name: 'kBraveWalletZCashFeature', key: 'ZCash', defaults: { desktop: true } }],
});
const build = (sources: Record<string, unknown>) => {
  const get = <T>(id: string): SourceEnvelope<T> | null => sources[id] ? { sourceId: id, data: sources[id] as T, schema: id === 'build-inclusion' ? 2 : 1, retrievedAt: now } : null;
  return deriveSnapshot({ now, get, status: {}, trigger: 'test' }, null, []).site;
};

test('cell provenance binds the specific pointer set, tag, rule, and check, independently of replay time', () => {
  const def = SOURCE_CHECKS.find((s) => s.id === 'meld-zec')!;
  const sources = {
    'brave-versions': { current: [{ ...base, carriedPointers: { 'release-linux-x64': read } }], pointers: {
      'release-windows-x86': { version: base.version, readAt: now },
      'release-macos-arm64': { version: '1.101.2', readAt: now },
      'release-linux-x64': { version: '1.101.2', readAt: read, missingSince: now },
    } },
    'brave-flags': { snapshots: { 'v1.101.1': flags('v1.101.1', read), 'v1.101.2': flags('v1.101.2', published) },
      checks: { 'v1.101.1': [{ id: def.id, tag: base.tag, present: true, sig: checkSig(def), url: 'https://example.org/meld', checkedAt: read }] } },
  };
  const d = build(sources);
  const cells = [...d.capabilities, ...d.desktopVariants![0].rows].flatMap((r) => r.cells);
  assert.ok(cells.every((c) => c.claim?.rulesVersion === DERIVE_RULES_VERSION && c.claim.reason === c.summary));
  assert.ok(cells.every((c) => c.evidence.every((e) => 'sourceAt' in e && 'verifiedAt' in e)));
  const primary = d.capabilities.find((r) => r.id === 'buy')!.cells.find((c) => c.channel === 'release' && c.platform === 'desktop')!;
  const other = d.desktopVariants![0].rows.find((r) => r.id === 'buy')!.cells[0];
  assert.equal(primary.claim?.action, 'buy');
  assert.equal(primary.claim?.tag, base.tag);
  assert.deepEqual(primary.claim?.targets, ['release-windows-x86']);
  assert.equal(primary.claim?.versionCheckedAt, now);
  assert.equal(other.claim?.tag, 'v1.101.2');
  assert.deepEqual(other.claim?.targets, ['release-macos-arm64', 'release-linux-x64']);
  assert.equal(other.claim?.versionCheckedAt, null, 'the retained pointer has not been reverified');
  assert.equal(primary.evidence.find((e) => e.kind === 'flag')?.verifiedAt, read);
  assert.equal(other.evidence.find((e) => e.kind === 'flag')?.verifiedAt, published);
  assert.equal(primary.evidence.find((e) => e.kind === 'source')?.verifiedAt, read);
  assert.equal(other.evidence.find((e) => e.kind === 'source')?.verifiedAt, null, 'a missing check never takes the other tag’s timestamp');
  assert.ok(cells.filter((c) => c.version === null).every((c) => c.claim?.tag === null && c.claim.versionCheckedAt === null));
});

test('an inferred iOS build does not become a checked tag and a missing note date cannot borrow another pointer time', () => {
  const cv = { ...base, platform: 'ios', version: '1.101', tag: null, inferredTag: 'v1.101.1', detail: { 'release-ios-app-store': '1.101' } };
  const pointers = { 'release-ios-app-store': { version: '1.101', readAt: now } };
  const get = (c: unknown) => build({ 'brave-versions': { current: [c], pointers } }).capabilities[0].cells.find((cell) => cell.platform === 'ios' && cell.channel === 'release')!;
  assert.equal(get(cv).claim?.tag, null);
  const mapped = get({ ...cv, tag: 'v1.101.1', version: '1.101.1', detail: { ...cv.detail, 'ios-release-notes-issue': 'https://example.org/issue' } });
  assert.equal(mapped.claim?.versionCheckedAt, null);
});

test('file commit, capture time and retained issue timestamps stay distinct', () => {
  const issue = wi('brave/brave-browser#51665', { state: 'closed', stateReason: 'not_planned', closedAt: published });
  const line = { platform: 'desktop', version: '1.70.1', file: 'CHANGELOG_DESKTOP.md', commitSha: 'abc', issueRefs: ['brave/brave-browser#36613'], permalink: 'https://example.org/note', text: 'Enabled Zcash by default.', zcashRelated: true };
  const d = build({
    'brave-versions': { current: [base] },
    'brave-changelogs': {
      entries: [line], files: [{ file: line.file, platform: 'desktop', commitSha: 'abc', commitDate: published }],
      evidence: [{ id: evidenceId(line), kind: 'changelog', source: line.file, text: line.text, permalink: line.permalink, version: line.version, platform: line.platform, lastSeenAt: read }],
    },
    'github-items': { items: byId(issue), verification: { checkedAt: now, unresolved: { [issue.id]: { outcome: 'retained', lastVerifiedAt: read, missingSince: now } } } },
  });
  const proof = d.capabilities.flatMap((r) => r.cells).flatMap((c) => c.evidence);
  const release = proof.find((e) => e.kind === 'release-note')!;
  assert.equal(release.sourceTimeKind, 'changelog commit');
  assert.equal(release.sourceAt, published);
  assert.equal(release.verifiedAt, read);
  const decision = proof.find((e) => e.kind === 'not-planned')!;
  assert.equal(decision.sourceTimeKind, 'closed');
  assert.equal(decision.sourceAt, published);
  assert.equal(decision.verifiedAt, read);
});

test('document checks follow the last successful page read, not capture time or a sibling’s refresh', () => {
  const pages = [
    { source: 'support', url: 'https://example.org/support', dateKind: 'updated', verifiedAt: read },
    { source: 'brave.com', url: 'https://example.org/blog', dateKind: 'published', verifiedAt: now },
    { source: 'brave.com', url: 'https://example.org/legacy', dateKind: 'HTTP Last-Modified' },
  ].map(p => ({ ...p, title: 'Zcash', updatedAt: published, retrievedAt: published, zcashStatements: ['Zcash is supported.'] }));
  const site = build({ docs: { pages, history: [] } });
  const citations = site.capabilities[0].cells[0].evidence.filter(e => e.kind === 'doc');
  assert.deepEqual(citations.map(e => [e.sourceTimeKind, e.verifiedAt]), [['updated', read], ['published', now], ['HTTP Last-Modified', published]]);
  assert.doesNotMatch(citations[1].text, /edited/);
});

test('iOS verification is bound to the specific package mapping and pointer', () => {
  const url = 'https://github.com/brave/brave-browser/issues/123';
  const check = (issue: number, retained: boolean) => build({ 'brave-versions': {
    current: [{ ...base, platform: 'ios', iosMapping: { issue, retained, checkedAt: read },
      detail: { 'release-ios-app-store': '1.101', 'ios-release-notes-issue': url } }],
    pointers: { 'release-ios-app-store': { version: '1.101', readAt: now } },
    iosNotes: [{ number: 123, url, marketing: '1.101', build: base.version }], iosNotesReadAt: now,
  } }).capabilities[0].cells.find(c => c.platform === 'ios' && c.channel === 'release')?.claim?.versionCheckedAt;
  assert.equal(check(123, false), read);
  assert.equal(check(123, true), null);
  assert.equal(check(124, false), null);
});
