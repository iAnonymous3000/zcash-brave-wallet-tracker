// Offline representations of the public source layouts, without wallets, credentials or provider calls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPABILITIES, SOURCE_CHECKS } from '../config/capabilities.ts';
import { buildCapabilities, type CapabilityInputs, type SourceCheckResult } from '../src/derive/capabilities.ts';
import { deriveSnapshot } from '../src/derive/index.ts';
import { flags, runSourceCheck } from '../src/ingest/sources/flags.ts';
import type { Ctx } from '../src/ingest/framework.ts';
import { Http } from '../src/lib/http.ts';
import type { ChannelVersion, ChangelogEntry, FlagSnapshot, SourceEnvelope } from '../src/lib/types.ts';
import { featurePage } from '../src/site/pages/features.ts';
import { decidingEvidence, evidenceShort, statusExplain } from '../src/site/view.ts';
import { byId, wi } from './helpers.ts';

const tag = 'v1.101.63';
const now = '2026-12-14T14:07:57Z';
const current: ChannelVersion[] = (['desktop', 'android', 'ios'] as const).flatMap((platform) =>
  (['release', 'beta', 'nightly'] as const).map((channel) => ({ tag, version: tag.slice(1), platform, channel, publishedAt: null, basis: 'fixture', url: 'https://example.invalid' })));
const snap: FlagSnapshot = {
  tag, channel: 'release', version: tag.slice(1), file: 'features.cc', retrievedAt: now, permalink: 'https://example.invalid/features.cc',
  flags: ['kBraveWalletZCashFeature', 'kZCashShieldedTransactionsEnabled', 'kZCashIronwoodEnabled'].map((name) => ({
    name, key: name, kind: 'feature', feature: null, defaults: { desktop: true, android: true, ios: true },
  })),
};
const inputs = (checks: SourceCheckResult[], over: Partial<CapabilityInputs> = {}): CapabilityInputs => ({
  defs: CAPABILITIES, current, changelog: [], flagsByTag: { [tag]: snap }, sourceChecks: { [tag]: checks }, items: {}, groupStatus: () => null, docs: [], ...over,
});
const def = (id: string) => SOURCE_CHECKS.find((s) => s.id === id)!;
async function check(id: string, ...sources: (string | null)[]) {
  const sc = def(id);
  const http = new Http({ sleep: async () => {}, fetch: async (url: string) => {
    const i = sc.files.findIndex((path) => url.endsWith('/' + path));
    assert.ok(i >= 0, 'only the configured source paths are requested');
    return sources[i] == null ? new Response('', { status: 404 }) : new Response(sources[i]);
  } });
  return runSourceCheck({ http }, tag, sc);
}
const map = (extra: string) => `inline constexpr auto kMeldSupportedChains =
  base::MakeFixedFlatMap<std::string_view, std::pair<mojom::CoinType, std::string_view>>({
    {"BTC", {mojom::CoinType::BTC, mojom::kBitcoinMainnet}},
    ${extra}
  });`;
const zec = '{"ZEC", {mojom::CoinType::ZEC, mojom::kZCashMainnet}},';
const parser = `auto GetBraveChain(const Currency& currency) {
  const auto it = brave_wallet::kMeldSupportedChains.find(currency.chain_code);
  if (it == brave_wallet::kMeldSupportedChains.end()) { return std::nullopt; }
  return it->second;
}
const auto brave_chain = GetBraveChain(*crypto_currency_value);`;
const legacy = `const supportedChains = ['BTC', 'ZEC']
const cryptoChains = isPolkadotEnabled ? [...supportedChains, 'ASSETHUB'] : supportedChains
const filter = { cryptoChains: cryptoChains.join(',') }`;
const buy = (check: SourceCheckResult) => buildCapabilities(inputs([check])).find((row) => row.id === 'buy')!.cells;

test('Meld checks the chain map and its consumer across all nine cells, separately from provider availability', async () => {
  const ok = await check('meld-zec', map(zec), parser);
  assert.equal(ok.line, 4);
  assert.match(ok.supporting!.url, /meld_integration_response_parser.cc#L2$/);
  assert.equal(buy(ok).length, 9);
  for (const c of buy(ok)) {
    assert.equal(c.status, 'in-build');
    assert.equal(decidingEvidence(c)?.e.url, ok.url);
    assert.match(statusExplain(c, true), /recognizes ZEC.*provider quotes are unverified/);
  }
  assert.equal((await check('meld-zec', null, null, legacy)).present, true);
  const removed = await check('meld-zec', map(''), parser);
  assert.equal(removed.present, false);
  assert.equal(buy(removed)[0].status, 'absent');
  assert.equal(evidenceShort(decidingEvidence(buy(removed)[0])!.e), 'Meld ZEC mapping — absent');
});

test('Meld comments, missing or unfamiliar layouts and obsolete cached results do not prove support or absence', async () => {
  for (const sources of [
    [null, null, null], ['// "ZEC"', null, '// ' + legacy], [map(zec), null],
    [map(zec), '/* ' + parser + ' */'], [map('SOME_CHAIN_MACRO'), parser],
    ['#if 0\n' + map(zec) + '\n#endif', parser], [map(zec.replace('kZCashMainnet', 'kOther')), parser],
  ]) assert.equal((await check('meld-zec', ...sources)).present, null);
  assert.equal((await check('meld-zec', map('/* ' + zec + ' */'), parser)).present, false, 'the active map excludes ZEC');
  const ok = await check('meld-zec', map(zec), parser);
  for (const stale of [{ ...ok, sig: undefined }, { ...ok, sig: 'obsolete', present: false }, { ...ok, tag: 'v1.0.0' }]) {
    assert.ok(buy(stale).every((cell) => cell.status === 'not-verified'));
  }
});

const route = `bool IsNetworkSupportedByNearIntents(const std::string& chain_id) {
    return (chain_id == mojom::kBitcoinMainnet || chain_id == mojom::kZCashMainnet);
  }
  bool SwapService::IsChainIdSupportedBySwap(const std::string& chain_id) {
    return IsNetworkSupportedByJupiter(chain_id) || IsNetworkSupportedByNearIntents(chain_id);
  }`;
const preferences = `base::DictValue GetDefaultHiddenNetworks() {
  base::ListValue zec_hidden;
  zec_hidden.Append(mojom::kZCashTestnet);
  hidden_networks.Set(kZCashPrefKey, std::move(zec_hidden));
  return hidden_networks;
}
void RegisterProfilePrefs(Prefs* registry) {
  registry->RegisterDictionaryPref(kBraveWalletHiddenNetworks, GetDefaultHiddenNetworks());
}`;
const options = `const isNetworkVisible = () => options.visibleNetworks.find(check);
  if (isNetworkVisible(BraveWallet.CoinType.ZEC, BraveWallet.Z_CASH_TESTNET)) {
    testnetAccounts.push({ fixedNetwork: BraveWallet.Z_CASH_TESTNET })
  }
  return accounts.concat(testnetAccounts)`;
const preference = 'let isZcashTestnetEnabled = Option<Bool>(key: "wallet.is-zcash-testnet-enabled", default: false)';
const filter = 'if $0.chainId == BraveWallet.ZCashTestnet { return Preferences.Wallet.isZcashTestnetEnabled.value }';

test('an unresolved source layout ages through partial refreshes and clears only after retry succeeds', async () => {
  const sc = def('meld-zec');
  const files: Record<string, string> = {
    'components/brave_wallet/common/features.cc': 'BASE_FEATURE(kBraveWalletZCashFeature, "BraveWalletZCash", base::FEATURE_ENABLED_BY_DEFAULT);',
    [def('zip317-constants').files[0]]: 'constexpr uint32_t kGraceActionsCount = 2;\nconstexpr uint64_t kMarginalFee = 5000;',
    [def('zip317-formula').files[0]]: 'auto CalculateZCashTxFee(int n) { return base::CheckMul<uint64_t>(kMarginalFee, base::CheckMax(kGraceActionsCount, logical_actions_count)); }',
    [def('near-intents-zec').files[0]]: route,
    [def('testnet-account').files[0]]: preferences,
    [def('testnet-account').files[1]]: options,
    [def('testnet-ios-debug-only').files[0]]: preference,
    [def('testnet-ios-debug-only').files[1]]: filter,
  };
  const ctx: Ctx = {
    now, log() {}, trigger: 'fixture', gh: { commitSha: async () => 'a'.repeat(40) } as unknown as Ctx['gh'],
    get<T>(id: string) { return id === 'brave-versions' ? { sourceId: id, retrievedAt: now, schema: 1, data: { current } as T } : null; },
    http: new Http({ sleep: async () => {}, fetch: async (url) => {
      const path = Object.keys(files).find((file) => url.endsWith('/' + file));
      return path ? new Response(files[path]) : new Response('', { status: 404 });
    } }),
  };
  const first = await flags.collect(ctx, null);
  assert.equal(first.partial, true);
  assert.equal(first.staleSince, now);
  assert.match(first.data.checks[tag].find((x) => x.id === sc.id)!.url, /\/tree\/v1\.101\.63$/);
  files[sc.files[0]] = map(zec);
  const later = await flags.collect({ ...ctx, now: '2026-12-14T22:07:57Z' }, first.data);
  assert.equal(later.staleSince, now);
  assert.match(later.staleWhat!, /meld-zec at v1\.101\.63/);
  files[sc.files[1]] = parser;
  const recovered = await flags.collect({ ...ctx, now: '2026-12-14T23:07:57Z' }, later.data);
  assert.equal(recovered.partial, undefined);
  assert.equal(recovered.staleSince, undefined);
  assert.equal(recovered.data.checks[tag].find((x) => x.id === sc.id)!.present, true);
  const missingTime = recovered.data.checks[tag].find((x) => x.id === 'testnet-ios-debug-only')!;
  delete missingTime.checkedAt;
  const retry = '2026-12-15T02:07:57Z';
  const rechecked = await flags.collect({ ...ctx, now: retry }, recovered.data);
  assert.equal(rechecked.data.checks[tag].find(x => x.id === missingTime.id)?.checkedAt, retry);
  assert.equal(rechecked.data.checks[tag].find(x => x.id === sc.id)?.checkedAt, '2026-12-14T23:07:57Z');
});

const note = (version: string, issue: number, text: string): ChangelogEntry => ({
  platform: 'desktop', version, issueRefs: ['brave/brave-browser#' + issue], text, permalink: 'https://example.invalid/' + issue,
  line: 1, section: 'Wallet', file: 'CHANGELOG_DESKTOP.md', commitSha: 'abc', zcashRelated: true,
});

test('testnet visibility requires account code and a network preference, with a separate iOS gate', async () => {
  const hidden = await check('testnet-account', preferences, options);
  const ios = await check('testnet-ios-debug-only', preference, filter);
  const visible = await check('testnet-account', preferences.replace('zec_hidden.Append(mojom::kZCashTestnet);', ''), options);
  const cells = (checks: SourceCheckResult[]) => buildCapabilities(inputs(checks, {
    changelog: [note('1.86.139', 50116, 'Added support for Zcash Testnet.')],
  })).find(r => r.id === 'testnet')!.cells;
  assert.equal(hidden.hiddenByDefault, true);
  assert.equal(visible.hiddenByDefault, false);
  for (const cell of cells([hidden, ios])) {
    assert.equal(cell.status, cell.platform === 'ios' ? 'hidden' : 'off');
    assert.equal(decidingEvidence(cell)?.e.url, cell.platform === 'ios' ? ios.url : hidden.url);
    assert.doesNotMatch(statusExplain(cell, true), /on by default/);
    if (cell.platform !== 'ios') assert.match(statusExplain(cell), /network settings/);
  }
  assert.equal(cells([visible])[0].status, 'available');
  assert.ok(cells([]).every(c => c.status === 'not-verified'));
  assert.equal(cells([hidden])[6].status, 'not-verified');
  assert.equal(cells([{ ...hidden, sig: 'obsolete' }])[0].status, 'not-verified');
  assert.equal((await check('testnet-account', preferences, null)).present, null);
  assert.equal((await check('testnet-account', '/* ' + preferences + ' */', options)).present, null);
  assert.equal((await check('testnet-ios-debug-only', preference, '// ' + filter)).present, null);
  const stale = buildCapabilities(inputs([hidden], { flagsByTag: {}, changelog: [note('1.86.139', 50116, 'Added support for Zcash Testnet.')] }));
  assert.equal(stale.find(r => r.id === 'testnet')!.cells[0].status, 'not-verified');
});

test('bridge checks an active NEAR route and distinguishes removals, restoration, drafts and fixes', async () => {
  const yes = await check('near-intents-zec', route);
  const no = await check('near-intents-zec', route.replace(' || chain_id == mojom::kZCashMainnet', '') + '\\n// kZCashMainnet');
  const unknown = await check('near-intents-zec', route.replace('return (', 'return !('));
  const line = note('1.88.127', 52555, 'Added "Bridge" buttons for BTC, ZEC and ADA.');
  const removed = note('1.96.1', 99999, 'Removed support for the Zcash bridge.');
  const restored = note('1.98.1', 99998, 'Restored Zcash bridge support.');
  const cell = (changelog: ChangelogEntry[], checks = [yes]) => buildCapabilities(inputs(checks, { changelog })).find(r => r.id === 'bridge')!.cells[0];
  assert.equal(cell([line]).status, 'available');
  assert.equal(cell([line], [no]).status, 'absent');
  assert.equal(cell([line], [unknown]).status, 'not-verified');
  assert.equal(cell([line], []).status, 'not-verified');
  for (const bad of [removed, { ...line, text: 'Fixed the Zcash bridge.' }, { ...line, text: 'Added a help page for the Zcash bridge.' }, { ...line, uncertainScope: true },
    { ...line, commitSha: 'issue' }, { ...line, text: 'Disabled the Zcash bridge.' }]) {
    assert.equal(cell([bad]).status, 'not-verified', bad.text);
  }
  assert.equal(cell([line, removed]).status, 'not-verified');
  assert.match(statusExplain(cell([line, removed])), /removal/);
  assert.equal(cell([line, { ...removed, version: '1.102.1' }]).since, line.version);
  assert.equal(cell([restored, line, removed]).since, restored.version);
});

test('a fee edit change is not a calculation release. A revised fee or unreadable formula requires review', async () => {
  const changelog = [note('1.80.113', 45748, 'Removed the Edit gas button for Zcash transactions.')];
  const constants = 'constexpr uint32_t kGraceActionsCount = 2;\nconstexpr uint64_t kMarginalFee = 5000;';
  const fee = 'auto CalculateZCashTxFee(int count) {\nreturn base::CheckMul<uint64_t>(kMarginalFee, base::CheckMax(kGraceActionsCount, logical_actions_count));\n}';
  const read = async (c: string | null, f: string | null) => {
    const checks = [await check('zip317-constants', c), await check('zip317-formula', f)];
    return buildCapabilities(inputs(checks, { changelog })).find((r) => r.id === 'fees')!;
  };
  const row = await read(constants, fee);
  assert.equal(row.milestones?.[0].version, '1.80.113');
  assert.ok(row.cells.every((c) => c.status === 'in-build' && c.since === null && /5,000/.test(statusExplain(c))));
  for (const [c, f] of [[null, fee], [constants, null], [constants, '/* ' + fee + ' */'], [constants.replace('5000', '1000'), fee], [constants.replace(' = 2;', ' = 3;'), fee]]) {
    assert.ok((await read(c, f)).cells.every((cell) => cell.status === 'not-verified' && /review/i.test(statusExplain(cell))));
  }
});

test('UI milestones stay separate from support, prerequisites and transfers', () => {
  const changelog = [
    note('1.64.109', 36613, 'Enabled Zcash by default.'),
    note('1.74.48', 41780, 'Implemented ZCash Shielded account modal.'),
    note('1.75.175', 42221, 'Added a deposit modal.'),
    note('1.75.175', 41986, 'Added a memo field.'),
    note('1.76.73', 42851, 'Out of sync alert.'),
    note('1.77.95', 44432, 'Added Zcash shielded support.'),
    note('1.79.118', 44782, 'Added "Reset ZCash sync state" setting under brave://settings/web3.'),
    note('1.79.118', 45185, 'Added shielded deposits.'),
    note('1.81.131', 46598, 'Shield Account alert.'),
    note('1.94.117', 55611, 'Reset account birthday.'),
    note('1.97.56', 56872, 'Enabled Ironwood.'),
  ];
  const rows = buildCapabilities(inputs([], { changelog }));
  const row = (id: string) => rows.find((r) => r.id === id)!;
  assert.equal(row('shielded').cells[0].since, '1.77.95');
  assert.equal(row('shielded').milestones?.[0].version, '1.74.48');
  assert.notEqual(row('shielding').cells[0].status, 'available');
  assert.equal(row('sync').cells[0].since, '1.79.118');
  assert.deepEqual(row('sync').milestones?.map((m) => m.version), ['1.76.73', '1.79.118', '1.94.117']);
  assert.equal(row('addresses').cells[0].since, '1.79.118');
  assert.equal(row('memos').cells[0].since, null);
  assert.match(statusExplain(row('memos').cells[0]), /1\.75\.175.*Ironwood/);
  assert.doesNotMatch(statusExplain(row('memos').cells[0]), /1\.97\.56/);
});

test('feature pages distinguish setting removal, TEX recipients, related issues and database maintenance', () => {
  const issue = (id: number, title: string) => wi('brave/brave-browser#' + id, { title });
  const items = byId(issue(39089, 'Zcash shielding follow ups'), issue(51179, 'Customize unshielding'), issue(57227, 'Zcash DB migration follow ups'),
    issue(51303, 'Zcash Testnet transactions missing'), issue(55371, 'Restoring wallet does not load Zcash accounts'),
    issue(46023, 'Zcash Sync reset popup'), issue(62847, 'Zcash async keyring creation'),
    issue(58958, 'Zcash Orchard to Ironwood migration fee'), issue(61975, 'Send ZEC to TEX addresses'),
    wi('brave/brave-browser#51665', { state: 'closed', stateReason: 'not_planned' }),
    wi('brave/brave-core#40863', { state: 'merged', mergedAt: '2026-11-03T10:21:53Z' }));
  const sources: Record<string, unknown> = { 'github-items': { items, excluded: [] }, 'brave-versions': { current }, 'brave-flags': { snapshots: { [tag]: snap }, checks: {} } };
  const { site } = deriveSnapshot({ now, trigger: 'fixture', status: {}, get<T>(id: string): SourceEnvelope<T> | null {
    return sources[id] ? { sourceId: id, schema: 1, retrievedAt: now, data: sources[id] as T } : null;
  } }, null, []);
  const page = (id: string) => featurePage(site.capabilities.find((r) => r.id === id)!, site).value;
  assert.match(page('testnet'), /51303/);
  assert.match(page('accounts'), /55371/);
  assert.match(page('sync'), /46023/);
  assert.doesNotMatch(page('sync'), /62847/);
  assert.match(page('shielding'), /39089/);
  assert.match(page('unshielding'), /51179/);
  assert.match(page('migration'), /58958/);
  assert.doesNotMatch(page('migration'), /57227/);
  assert.match(page('addresses'), /id="tex"[\s\S]*Not verified[\s\S]*61975/);
  const texGroup = site.groups.find((g) => g.id.endsWith('#61975'))!;
  texGroup.status.releaseNotes.push({ issue: texGroup.id, text: 'Added support for sending to TEX addresses.', platform: 'desktop', version: '1.104.1', permalink: 'https://example.invalid/tex-release' });
  assert.match(page('addresses'), /id="tex"[\s\S]*Desktop 1\.104\.1[\s\S]*tex-release/);
  assert.doesNotMatch(page('addresses'), /No final release note linked to this issue/);
  assert.match(page('default-currency'), /closed as not planned.*#40863.*2026-11-03.*unverified/);
});
