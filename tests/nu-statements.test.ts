import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nuStatements } from '../src/derive/nu-statements.ts';
import { changelogHeadings, parseChangelog } from '../src/ingest/parsers.ts';
import { changelogs, isIndexedVersion } from '../src/ingest/sources/changelogs.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { GitHub } from '../src/lib/github.ts';
import { Http } from '../src/lib/http.ts';
import type { ChangelogEntry, Platform } from '../src/lib/types.ts';

const sha = 'a'.repeat(40);
const filenames = { desktop: 'CHANGELOG_DESKTOP.md', android: 'CHANGELOG_ANDROID.md', ios: 'CHANGELOG_iOS.md' };
const build = (platform: Platform = 'desktop', version = '1.101.67') =>
  ({ channel: 'release', platform, version, tag: 'v' + version } as const);
function parse(notes: string, platform: Platform = 'desktop', section = 'Web3', version = '1.101.67') {
  return parseChangelog(`# Changelog\n\n## [${version}](https://github.com/brave/brave-browser/releases/tag/v${version})\n\n### ${section}\n\n${notes}\n`,
    { platform, file: filenames[platform], commitSha: sha });
}
const statement = (text: string, nu = 'NU8') => nuStatements(parse(' - ' + text), build(), nu);

test('real Ironwood default-on evidence is limited to the desktop release, with banner and aliases scoped separately', () => {
  const source = readFileSync(new URL('./fixtures/changelog_desktop_head.md', import.meta.url), 'utf8');
  const entries = parseChangelog(source, { platform: 'desktop', file: filenames.desktop, commitSha: sha });
  const desktop = build('desktop', '1.97.56');
  const result = nuStatements(entries, desktop, 'NU6.3');
  assert.equal(result.state, 'partial');
  assert.equal(result.evidence[0].kind, 'partial');
  assert.match(result.evidence[0].url, /CHANGELOG_DESKTOP\.md#L7$/);
  assert.equal(nuStatements(entries, desktop, 'NU6').evidence.length, 0);
  assert.equal(nuStatements(entries, build('android', desktop.version), 'NU6.3').state, 'unknown');
  assert.equal(nuStatements(entries, build('desktop', '1.97.57'), 'NU6.3').state, 'unknown');
  const banner = statement('Added Zcash Ironwood migration banner. (#58493)', 'NU6.3');
  assert.equal(banner.state, 'unknown');
  assert.equal(banner.evidence[0].kind, 'mention');
  assert.equal(statement('Added support for Bonsai addresses.').state, 'partial');
  assert.equal(statement('Enabled Zcash Bonsai support.').state, 'partial');
});

test('a bare NU in Web3 is retained, an explicit announcement is bound to an exact version, platform and channel', () => {
  for (const platform of ['desktop', 'android', 'ios'] as const) {
    const notes = parse(' - Added support for NU8. ([#90001](https://github.com/brave/brave-browser/issues/90001))', platform);
    assert.equal(notes[0].zcashRelated, true);
    const exact = build(platform);
    assert.deepEqual(nuStatements(notes, exact, 'NU8'), {
      state: 'supported', evidence: [{ kind: 'supported', text: 'Added support for NU8. (#90001)', url: notes[0].permalink }],
    });
    for (const other of [
      build(platform, '1.101.68'), build(platform, '1.101'), { ...exact, tag: 'v1.101.69' },
      { ...exact, tag: null }, { ...exact, tag: null, version: null },
      { ...exact, channel: 'beta' }, { ...exact, channel: 'nightly' }, { ...exact, platform: 'all' },
    ] as const) assert.deepEqual(nuStatements(notes, other, 'NU8'), { state: 'unknown', evidence: [] });
  }
  assert.equal(statement('Enabled Zcash NU8 support by default.').state, 'supported');
  assert.equal(statement('Brave Wallet now supports Zcash Network Upgrade 8 (NU8).').state, 'supported');
  assert.equal(statement('Updated Brave Wallet to support Zcash NU8.').state, 'supported');
  assert.equal(statement('Added full support for NU6.3.', 'NU6.3').state, 'supported');
  assert.equal(statement('Enabled NU9 support.', 'NU9').state, 'supported');
  assert.equal(statement('Added support for Zcash NU8 on Android.').evidence.length, 0);
  assert.equal(statement('Added support for Zcash NU8 on Desktop.').state, 'supported');
  assert.equal(statement('Added support for NU80.').evidence.length, 0);
  assert.equal(statement('Added support for NU8.1.').evidence.length, 0);
  assert.equal(statement('Added support for NU6.30.', 'NU6.3').evidence.length, 0);
});

test('partial actions and cautious language do not establish full support or non-support', () => {
  for (const text of [
    'Added support for Zcash NU8 transparent transactions.', 'Enabled NU8 signing.',
    'Added NU8 scanning support.', 'Enabled Zcash NU8 testnet support.',
  ]) assert.equal(statement(text).state, 'partial', text);
  for (const text of [
    'Zcash NU8 activated on mainnet.', 'Added NU8 activation height.', 'Added a warning about NU8.', 'Added a NU8 migration banner.',
    'Fixed a crash before NU8.', 'Added support for NU8 except shielded sends.',
    'Added support for NU8 in Nightly.', 'Planning to add NU8 support.',
    'Brave Wallet may support NU8.', 'Added support for pre-NU8 transactions.',
    'Disabled NU8 support by default.', 'Added NU8 support behind a flag.',
    'Added support for NU7 and NU8.', 'Added support for NU8 on Linux.',
    'Added support for NU8 but signing is unsupported.', 'Updated a library for NU8.',
    'Added support for NU8.\n   Only on testnet.', 'Added support for NU8.\n   - Only on testnet.', '`Added support for NU8.`',
    'Added support for NU8.<!-- Example only -->', 'NU8 support is not yet confirmed.',
  ]) assert.equal(statement(text).state, 'unknown', text);
  for (const section of ['General', 'Known issues', 'Testnet', 'Planned features', 'Brave VPN']) {
    const unrelated = parse(' - Added support for NU8.', 'desktop', section);
    assert.equal(nuStatements(unrelated, build(), 'NU8').state, 'unknown', section);
  }
  assert.equal(nuStatements(parse(' - Added support for Zcash NU8.', 'desktop', 'General'), build(), 'NU8').state, 'supported');
});

test('opposing statements are surfaced together, independent of order and duplicate reads', () => {
  for (const text of ['Brave Wallet does not support Zcash NU8.', 'Removed NU8 support.', 'Zcash NU8 is not supported.', 'Disabled support for NU8.']) {
    assert.equal(statement(text).state, 'unsupported', text);
  }
  const entries = parse(' - Added support for Zcash NU8.\n - Removed NU8 support.');
  const result = nuStatements(entries, build(), 'NU8');
  assert.equal(result.state, 'conflict');
  assert.deepEqual(result.evidence.map((e) => e.kind), ['supported', 'unsupported']);
  assert.deepEqual(nuStatements([entries[1], entries[0], entries[1]], build(), 'NU8'), result);
  for (const caveat of [
    'NU8 signing is not supported.', 'Brave Wallet does not support NU8 on Linux.',
    'NU8 signing fails on Linux.', 'NU8 sending is unavailable.', 'Removed NU8 support on Windows.',
    'Some NU8 transactions are incompatible.', 'Brave Wallet doesn’t support NU8 yet.',
  ]) {
    const qualified = parse(' - Added support for Zcash NU8.\n - ' + caveat);
    assert.equal(nuStatements(qualified, build(), 'NU8').state, 'conflict', caveat);
  }
});

test('pending, superseded, misattributed or mismatched references cannot supply an announcement', () => {
  const [entry] = parse(' - Added support for Zcash NU8.', 'ios');
  const older = { ...entry, goneSince: '2026-12-20T02:00:00Z' };
  const invalid: ChangelogEntry[] = [
    older,
    { ...entry, file: 'pending iOS release notes (draft issue #62905)', commitSha: 'issue', permalink: 'https://github.com/brave/brave-browser/issues/62905' },
    { ...entry, commitSha: 'master', permalink: entry.permalink.replace(sha, 'master') },
    { ...entry, permalink: entry.permalink.replace('brave/brave-browser', 'someone/brave-browser') },
    { ...entry, line: entry.line + 1 },
    { ...entry, file: filenames.android, permalink: entry.permalink.replace(filenames.ios, filenames.android) },
  ];
  assert.deepEqual(nuStatements(invalid, build('ios'), 'NU8'), { state: 'unknown', evidence: [] });
  const correction = parse(' - Removed support for Zcash NU8.', 'ios');
  assert.equal(nuStatements([older, ...correction], build('ios'), 'NU8').state, 'unsupported');
});

test('a refresh keeps superseded NU announcements in the archive without reusing them for a decision', async () => {
  let revision = sha;
  const http = new Http({ fetch: async (url) => {
    if (url.startsWith('https://api.github.com/repos/brave/brave-browser/commits?')) return Response.json([{ sha: revision }]);
    assert.ok(url.startsWith('https://raw.githubusercontent.com/brave/brave-browser/' + revision + '/'));
    const text = url.endsWith('/CHANGELOG_ANDROID.md')
      ? (revision === sha ? 'Added support for NU8.' : 'Removed support for NU8.')
      : 'Updated the search bar.';
    return new Response(`# Changelog\n\n## 1.101.67\n\n### Web3\n\n - ${text}\n`);
  } });
  const ctx = { now: '2026-12-19T12:00:00Z', http, gh: new GitHub(http), trigger: 'fixture', log() {}, get: () => null };
  const first = await changelogs.collect(ctx, null);
  assert.equal(first.data.entries.length, 1);
  assert.equal(nuStatements(first.data.entries, build('android'), 'NU8').state, 'supported');
  assert.equal(nuStatements(first.data.entries, build(), 'NU8').state, 'unknown');
  revision = 'b'.repeat(40);
  const now = '2026-12-19T14:00:00Z';
  const second = await changelogs.collect({ ...ctx, now }, first.data);
  assert.equal(second.data.evidence.find((e) => e.text === 'Added support for NU8.')?.goneSince, now);
  const current = nuStatements(second.data.entries, build('android'), 'NU8');
  assert.equal(current.state, 'unsupported');
  assert.equal(current.evidence.length, 1);
  assert.ok(current.evidence[0].url.includes(revision));
});

test('the stable version index includes quiet patches, without importing unrelated lines, pending iOS notes or pre-release headings', async () => {
  const files: Record<string, string> = {
    'CHANGELOG_DESKTOP.md': '## 1.4.2\n - Updated tabs.\n\n## 1.4.1\n - Updated Zcash.\n',
    'CHANGELOG_DESKTOP_ARCHIVE.md': '## 1.4.1\n - Updated tabs.\n\n## 1.3.9\n - Older patch.\n\n## 1.3.8\n - Updated ZEC.\n\n## 1.3.7\n - Other change.\n',
    'CHANGELOG_ANDROID.md': '## 1.5.2 (Beta)\n - Added support for Zcash NU8.\n\n## 1.5.1\n\n## 1.4.2\n - Added Zcash.\n\n## 1.3.9\n - Updated tabs.\n',
    'CHANGELOG_iOS.md': '## 1.5.1\n - Updated tabs.\n',
  };
  const http = new Http({ fetch: async (url) => {
    if (url.startsWith('https://api.github.com/repos/brave/brave-browser/commits?')) return Response.json([{ sha }]);
    return new Response('# Changelog\n\n' + files[url.split('/').at(-1)!]);
  } });
  const ctx: Ctx = {
    now: '2026-12-19T12:00:00Z', http, gh: new GitHub(http), trigger: 'fixture', log() {},
    get<T>(id: string) {
      if (id !== 'brave-versions') return null;
      const draft = { number: 61234, url: 'https://github.com/brave/brave-browser/issues/61234', build: '1.5.2', body: '## 1.5.2\n - Added support for Zcash NU8.\n' };
      return { sourceId: id, schema: 1, retrievedAt: null, data: { iosNotes: [draft] } as T };
    },
  };
  const { data } = await changelogs.collect(ctx, null);
  const index = data.versionIndex!;
  assert.ok(index.every(isIndexedVersion));
  assert.deepEqual(index.map((e) => e.platform + '/' + e.version), [
    'desktop/1.4.2', 'desktop/1.4.1', 'desktop/1.3.9', 'desktop/1.3.8', 'android/1.5.1', 'android/1.4.2',
  ]);
  assert.match(index[1].permalink, /\/CHANGELOG_DESKTOP\.md#L6$/);
  assert.match(index[2].permalink, /\/CHANGELOG_DESKTOP_ARCHIVE\.md#L6$/);
  assert.equal(data.entries.some((e) => e.text.includes('tabs')), false);
  assert.equal(data.evidence.some((e) => e.text.includes('Older patch')), false);
  assert.ok(data.entries.some((e) => e.file.includes('draft issue')));
  assert.equal(nuStatements(data.entries, build('ios', '1.5.2'), 'NU8').state, 'unknown');
  assert.equal(nuStatements(data.entries, build('desktop', '1.4.2'), 'NU8').state, 'unknown');
  const good = index[0];
  for (const bad of [
    null, {}, { ...good, version: '1.4' }, { ...good, platform: 'android' },
    { ...good, permalink: good.permalink.replace(sha, 'main') },
    { ...good, permalink: good.permalink.replace('brave/brave-browser', 'external/brave-browser') },
    { ...good, permalink: good.permalink.replace('#L3', '#L0') },
    { ...good, permalink: 'https://github.com/brave/brave-browser/issues/61234' },
  ]) assert.equal(isIndexedVersion(bad), false);
  assert.deepEqual(changelogHeadings('# Changelog\n\n## 1.5.1\r## 1.5.0\n\n## 1.4.0\n'), [
    { version: '1.5.1', line: 3 }, { version: '1.5.0', line: 3 }, { version: '1.4.0', line: 5 },
  ], 'CommonMark lone CR headings map back to physical GitHub line numbers');
});

test('a narrower heading, nested item or later paragraph qualifies both additions and removals', () => {
  for (const action of ['Added', 'Removed']) {
    const line = action + ' support for NU8.';
    for (const scope of ['Testnet only', 'Upcoming features', 'Linux only']) {
      const entries = parse('#### ' + scope + '\n\n - ' + line);
      assert.equal(nuStatements(entries, build(), 'NU8').state, 'unknown', scope);
      assert.equal(entries[0].uncertainScope, true);
      assert.deepEqual(entries[0].block?.headings, ['Web3', scope]);
      assert.equal(nuStatements(entries, build(), 'NU8').evidence[0].text, 'Web3 · ' + scope + ' · ' + line);
    }
    const prose = parse('**Testnet only:**\n\n- First item.\n- ' + line);
    assert.equal(nuStatements(prose, build(), 'NU8').state, 'unknown');
    assert.match(nuStatements(prose, build(), 'NU8').evidence[0].text, /Testnet only:/);
    const stripped = prose.map(({ uncertainNu, uncertainScope, ...entry }) => entry);
    assert.equal(nuStatements(stripped, build(), 'NU8').state, 'unknown');
    const nested = parse('- Testnet only\n  - First item.\n  - ' + line);
    assert.equal(nuStatements(nested, build(), 'NU8').state, 'unknown');
    assert.equal(nested.at(-1)?.block?.nested, true);
    const paragraphs = parse('- ' + line + '\n\n  Only on testnet.\n\n- Other changes.');
    assert.equal(nuStatements(paragraphs, build(), 'NU8').state, 'unknown');
    assert.equal(paragraphs[0].block?.endLine, paragraphs[0].line + 2);
    assert.match(paragraphs[0].block?.text ?? '', /Only on testnet/);
  }
  const reset = parse('#### Upcoming features\n\n- Plans.\n\n### Web3\n\n- Added support for NU8.');
  assert.equal(nuStatements(reset, build(), 'NU8').state, 'supported');
  assert.equal(parse('- Added support for Zcash deshielding (Shielded -> Transparent) transactions.')[0].uncertainScope, undefined);
});

test('explicit network-upgrade statements stand apart from resolved, outstanding and tentative failures', () => {
  const added = 'Added support for the Zcash NU8 network upgrade.';
  assert.equal(statement(added).state, 'supported');
  assert.equal(statement(added.replace('Added', 'Removed')).state, 'unsupported');
  assert.equal(statement(added.replace('.', ' on testnet only.')).state, 'unknown');
  const withSibling = (text: string) => nuStatements(parse('- ' + added + '\n- ' + text), build(), 'NU8').state;
  assert.equal(withSibling('Fixed an issue where NU8 transactions failed.'), 'supported');
  assert.equal(withSibling('NU8 sends are broken on macOS.'), 'conflict');
  assert.equal(withSibling('Brave Wallet can’t send NU8 transactions.'), 'conflict');
});

test('Activity quotes the exact release announcement and omits unqualified fragments of scoped items', async () => {
  const { generateEvents } = await import('../src/derive/changes.ts');
  const changelog = parse('- Added support for the Zcash NU8 network upgrade.\n\n#### Testnet only\n\n- Removed support for NU8.');
  const now = '2026-12-20T00:00:00Z';
  const released = generateEvents({
    now, prev: null, current: { at: now, builds: {}, flags: {}, masterDeps: {}, forkPin: null, capabilities: {}, docs: {}, goneEvidence: [] },
    items: {}, groups: [], groupOfItem: new Map(), changelog, releaseDates: new Map([['1.101.67', now]]),
    upstream: null, deps: null, advisories: [], community: [], docs: [], evidence: [], capabilityNames: {}, lineChannel: {},
  }).filter(e => e.kind === 'released');
  assert.equal(released.length, 1);
  assert.match(released[0].title, /Added support for the Zcash NU8 network upgrade/);
  assert.equal(released[0].links[0].url, changelog[0].permalink);
});
