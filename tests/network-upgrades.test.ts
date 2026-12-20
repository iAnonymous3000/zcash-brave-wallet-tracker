import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestMainnet, networkUpgrades, upgradeFromDeployment, networkChanges, type Deployment } from '../src/lib/network-upgrades.ts';
import { activationReports, capabilityFields, fetchUpgradeIndex, collectUpgrades, deploymentFields, parseUpgradeIndex } from '../src/ingest/sources/network.ts';
import { parseCrate } from '../src/ingest/sources/upstream.ts';
import { networkSection, networkSummary } from '../src/site/pages/network.ts';
import { Http } from '../src/lib/http.ts';
import { GitHub } from '../src/lib/github.ts';
import type { SiteData } from '../src/derive/index.ts';

const reviewed = networkUpgrades({});
const NU8: Deployment = { name: 'NU8', zip: '0280', status: 'Draft', document: 'https://zips.z.cash/zip-0280', mainnet: 3685000, testnet: 4726000 };
const settled = { name: 'NU7', height: 3543405, evidence: 'https://zips.z.cash/' };
const before = '2026-12-15T01:00:00Z';
const later = '2027-01-05T01:00:00Z';

test('a documented height, even in a Final ZIP, cannot prove activation on either network', () => {
  const schedule = upgradeFromDeployment({ ...NU8, status: 'Final' }, settled, before);
  assert.equal(schedule.testnet.state, 'activated');
  assert.equal(schedule.mainnet.state, 'scheduled');
  assert.equal(schedule.testnet.checkedAt, '2026-12-14');
  assert.equal(schedule.mainnet.checkedAt, before);
  const future = upgradeFromDeployment({ ...NU8, name: 'NU9', zip: '0999', status: 'Final' }, settled, later);
  assert.equal(future.mainnet.state, 'scheduled');
  assert.equal(future.testnet.state, 'scheduled');
  const changes = networkChanges(networkUpgrades({}, before), [schedule]);
  assert.equal(changes.length, 1);
  assert.match(changes[0].title, /document status changed/);
});

test('replaying a pre-activation snapshot keeps its scheduled upgrade in both HTML views', () => {
  const up = { upgrades: networkUpgrades({}, before) } as SiteData['upstream'];
  assert.equal(latestMainnet(up.upgrades!)?.name, 'NU7');
  assert.match(networkSummary(up, before).value, /NU7 settled on mainnet/);
  assert.match(networkSummary(up, before).value, /NU8 mainnet scheduled/);
  assert.match(networkSection(up, before).value, /scheduled · 3,685,000/);
  assert.doesNotMatch(networkSection(up, before).value, /activated · 3,685,000|2026-12-20/);
});

test('the December 17 activation is distinct from the ZIP status, earlier settlement and wallet adoption', () => {
  assert.equal(reviewed.find(r => r.name === 'NU6.3')?.mainnet.activatedOn, '2026-07-28');
  assert.equal(reviewed.find(r => r.name === 'NU7')?.mainnet.state, 'settled');
  const active = latestMainnet(reviewed)!;
  assert.equal(active.name, 'NU8');
  assert.equal(active.status, 'Draft');
  assert.equal(active.mainnet.state, 'activated');
  assert.equal(active.mainnet.basis, 'foundation-report');
  assert.equal(active.mainnet.height, 3685000);
  assert.equal(active.mainnet.activatedOn, '2026-12-17');
  assert.match(active.mainnet.evidence, /^https:\/\/zfnd\.org\/nu8-is-live-/);
  assert.deepEqual(reviewed.filter(r => !r.zip).map(r => r.mainnet.state), ['proposed', 'proposed']);
  const legacy = upgradeFromDeployment(NU8, settled, before);
  const up = { upgrades: [legacy] } as SiteData['upstream'];
  assert.match(networkSummary(up).value, /NU8 activated on mainnet/);
  assert.match(networkSummary(up).value, /href="\/compatibility\/"/);
  assert.match(networkSection(up).value, /href="\/compatibility\/"/);
  assert.match(networkSection(up).value, /activated · 3,685,000/);
  assert.doesNotMatch(networkSection(up).value, /scheduled · 3,685,000|NU8 settled/);
  assert.equal(legacy.mainnet.state, 'scheduled', 'supplementing an old build never rewrites its source');
  const confirmed = upgradeFromDeployment(NU8, { ...settled, name: 'NU8', height: 3685000 }, later, active);
  assert.equal(confirmed.mainnet.basis, 'settlement-index');
  assert.equal(confirmed.mainnet.activatedOn, active.mainnet.activatedOn);
  assert.match(networkSummary({ ...up, upgrades: [confirmed] }).value, /NU8 settled on mainnet/);
});

test('changed schedule, postponement and confirmation emit separate sourced transitions', () => {
  const initial = upgradeFromDeployment(NU8, settled, before);
  const changed = upgradeFromDeployment({ ...NU8, mainnet: 3800000 }, settled, before, initial);
  const delay = upgradeFromDeployment({ ...NU8, mainnet: null }, settled, before, changed);
  assert.equal(delay.mainnet.state, 'postponed');
  assert.equal(upgradeFromDeployment({ ...NU8, mainnet: null }, settled, before, delay).mainnet.state, 'postponed');
  const confirmed = upgradeFromDeployment(NU8, { ...settled, name: 'NU8', height: 3685000 }, later, delay);
  assert.equal(confirmed.mainnet.state, 'settled');
  assert.equal(confirmed.mainnet.evidence, settled.evidence);
  for (const [from, to] of [[initial, changed], [changed, delay], [delay, confirmed]]) {
    const events = networkChanges([from], [to]);
    assert.equal(events.length, 1);
    assert.match(events[0].title, /NU8 mainnet/);
    assert.equal(events[0].url, to.mainnet.evidence);
  }
  const up = { upgrades: [reviewed[0], confirmed] } as SiteData['upstream'];
  assert.match(networkSummary(up).value, /NU8 settled/);
  assert.match(networkSection(up).value, /Next mainnet upgrade unverified/);
  assert.doesNotMatch(networkSection(up).value, /scheduled · 3,685,000|Next network upgrade: NU7/);
});

test('evidence conflicts and missing upgrade index cannot advance network state', () => {
  const previous = upgradeFromDeployment(NU8, settled, later);
  const failed = collectUpgrades(null, {}, [previous], '2027-01-06T00:00:00Z', []);
  const retained = failed.find(r => r.name === 'NU8')!;
  assert.equal(retained.retained, true);
  assert.equal(retained.mainnet.checkedAt, previous.mainnet.checkedAt);
  assert.equal(networkChanges([previous], failed).length, 0);
  const wrongHeight = upgradeFromDeployment(NU8, { ...settled, name: 'NU8', height: 3900000 }, later);
  assert.equal(wrongHeight.mainnet.state, 'unverified');
  assert.equal(upgradeFromDeployment({ ...NU8, testnet: 4820000 }, settled, later).testnet.state, 'unverified');
});

test('deployment discovery accepts new non-withdrawn specification links and requires an explicit settlement', () => {
  const links = '<a href="zips/zip-0259.md">Deployment of the NU7 Network Upgrade</a>' +
    '<a href="zips/zip-0254.md">Deployment of the NU7 Network Upgrade (Withdrawn)</a>' +
    '<a href="zips/zip-0777.rst">Deployment of the NU9 Network Upgrade</a>';
  const statement = 'The most recent `settled <https://zips.z.cash/>`__ Network Upgrade on Mainnet is NU7,\nwhich activated at Mainnet block height 3543405.';
  const result = parseUpgradeIndex(statement + links, 'a'.repeat(40));
  assert.deepEqual([...result.deployments], [['0259', 'NU7'], ['0777', 'NU9']]);
  assert.throws(() => parseUpgradeIndex(links, 'b'.repeat(40)), /settlement/);
  assert.throws(() => parseUpgradeIndex(statement + links + links.replace('0777', '0778'), 'a'.repeat(40)), /Conflicting/);
});

test('deployment parser refuses duplicate or malformed activation fields and never grabs version numbers', () => {
  const text = 'ACTIVATION_HEIGHT (NU8)\n: Testnet: 4726000\n: Mainnet: TBD';
  assert.deepEqual(deploymentFields(text + '\n\nMIN_NETWORK_PROTOCOL_VERSION (NU8)\n: Mainnet: 170210', 'NU8'), { mainnet: null, testnet: 4726000 });
  assert.throws(() => deploymentFields(text + '\n: Testnet: 123456', 'NU8'));
  assert.throws(() => deploymentFields(text.replace('TBD', 'not parseable'), 'NU8'));
  assert.throws(() => deploymentFields(text, 'NU9'));
});

test('LightdInfo reads declared post-quantum fields, ignoring other messages and comments', () => {
  const proto = 'message LightdInfo {string consensusBranchId = 6; bool pqCompactSupport = 20; /* bool pqFoo = 3; */ } message Other {bool pqBar = 2;}';
  assert.deepEqual(capabilityFields(proto), ['pqCompactSupport']);
  assert.throws(() => capabilityFields('message LightdInfo {}'));
});

test('crate reader rejects mismatched identities, malformed release lists and truncated data', () => {
  const crate = { id: 'orchard', max_stable_version: '0.16.0', newest_version: '0.17.0-pre.0', updated_at: later };
  const releases = ['0.17.0-pre.0', '0.16.0', '0.15.0'].map(num => ({ crate: 'orchard', num, yanked: false, created_at: later }));
  const valid = parseCrate('orchard', { crate, versions: releases }, later);
  for (const payload of [
    { errors: [{ detail: 'not found' }] }, { crate: { ...crate, id: 'other' }, versions: releases },
    { crate, versions: releases.slice(0, 1) }, { crate, versions: [] },
    { crate, versions: releases.map(r => ({ ...r, yanked: 'false' })) },
    { crate, versions: releases.map(r => ({ ...r, crate: 'other' })) },
  ]) assert.throws(() => parseCrate('orchard', payload, later, valid));
  assert.equal(valid.checkedAt, later);
});

const post = {
  title: { rendered: 'NU9 is live on Zcash Mainnet' },
  excerpt: { rendered: '<p>NU9 activated on Zcash Mainnet at block 4,000,000, with new features.</p>' },
  link: 'https://zfnd.org/nu9-is-live/',
  date_gmt: '2027-01-04T01:00:00',
};
const synthetic = { ...NU8, name: 'NU9', zip: '0999', mainnet: 4000000, testnet: 5000000 };

test('the Foundation feed parser requires a dated announcement with matching network and upgrade', () => {
  const [report] = activationReports([post], later);
  assert.deepEqual(report, { name: 'NU9', network: 'mainnet', height: 4000000, evidence: post.link, reportedAt: post.date_gmt + 'Z' });
  const bad = [
    { ...post, title: { rendered: 'NU8 is live' } },
    { ...post, title: { rendered: 'NU9 is live on Testnet' } },
    { ...post, excerpt: { rendered: 'NU9 will activate on Zcash Mainnet at block 4,000,000.' } },
    { ...post, excerpt: { rendered: 'NU9 activated on Zcash Mainnet at block 4,000,00.' } },
    { ...post, excerpt: { rendered: '<p>If NU9 activated on Zcash Mainnet at block 4,000,000.</p>' } },
    { ...post, date_gmt: '2027-02-31T00:00:00' },
    { ...post, date_gmt: '2027-01-10T00:00:00' },
    { ...post, link: 'https://zfnd.org.example.com/article' },
  ];
  assert.deepEqual(activationReports(bad, later), []);
  assert.throws(() => activationReports({ error: true }, later));
  assert.throws(() => activationReports(Array(13).fill(post), later));
});

test('a feed observation must match the deployment identity and height, survives feed rotation, and is independently superseded by settlement', () => {
  const reports = activationReports([post], later);
  const schedule = upgradeFromDeployment(synthetic, settled, before);
  const active = upgradeFromDeployment(synthetic, settled, later, schedule, reports);
  assert.equal(active.mainnet.state, 'activated');
  assert.equal(active.mainnet.reportedAt, post.date_gmt + 'Z');
  assert.equal(active.mainnet.activatedOn, undefined, 'post time cannot be promoted to exact activation date');
  assert.equal(active.testnet.state, 'scheduled');
  assert.equal(networkChanges([schedule], [active])[0].url, post.link);
  const preserved = upgradeFromDeployment(synthetic, settled, '2027-02-01', active, []);
  assert.deepEqual(preserved.mainnet, active.mainnet);
  assert.equal(upgradeFromDeployment(synthetic, { ...settled, name: 'NU9', height: 4000000 }, later, active, reports).mainnet.state, 'settled');
  assert.equal(upgradeFromDeployment(synthetic, settled, before, undefined, reports).mainnet.state, 'scheduled');
  assert.equal(upgradeFromDeployment({ ...synthetic, mainnet: 4010000 }, settled, later, undefined, reports).mainnet.state, 'unverified');
  assert.equal(upgradeFromDeployment({ ...synthetic, status: 'Withdrawn' }, settled, later, active, reports).mainnet.state, 'unverified');
  const competing = [...reports, { ...reports[0], height: 4010000 }];
  assert.equal(upgradeFromDeployment(synthetic, settled, later, active, competing).mainnet.state, 'unverified');
});

test('one independent feed request augments a lagging index and a failed feed leaves settlement intact', async () => {
  const sha = 'f'.repeat(40);
  let feed = JSON.stringify([post]);
  let calls = 0;
  const http = new Http({ maxRetries: 0, fetch: async (url, init) => {
    if (url === 'https://api.github.com/repos/zcash/zips/commits/main') return new Response(sha);
    if (url.endsWith('/' + sha + '/README.rst')) return new Response(
      'The most recent settled Network Upgrade on Mainnet is NU7, which activated at Mainnet block height 3543405.' +
      '<a href="zips/zip-0259.md">Deployment of the NU7 Network Upgrade</a>' +
      '<a href="zips/zip-0999.md">Deployment of the NU9 Network Upgrade</a>');
    assert.equal(new URL(url).host, 'zfnd.org');
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    calls++;
    return new Response(feed);
  } });
  const ctx = { http, gh: new GitHub(http), now: later, get: () => null, log: () => {}, trigger: 'test' };
  const fresh = await fetchUpgradeIndex(ctx);
  assert.equal(calls, 1);
  assert.equal(fresh.reports?.length, 1);
  assert.equal(fresh.settled.name, 'NU7');
  feed = 'not JSON';
  const outage = await fetchUpgradeIndex(ctx);
  assert.equal(outage.reportUnavailable, true);
  assert.equal(outage.settled.name, 'NU7');
  feed = ' '.repeat(131073) + '[]';
  assert.equal((await fetchUpgradeIndex(ctx)).reportUnavailable, true);
});

test('whitespace cannot create a postponement, and an omitted field cannot read through to a different section', () => {
  const header = 'ACTIVATION_HEIGHT (NU9)\n: Testnet: 5000000\n';
  const fields = deploymentFields(header + '\n    \n: Mainnet: 4000000\n\nMIN_NETWORK_PROTOCOL_VERSION (NU9)\n: Mainnet: 170210', 'NU9');
  const old = upgradeFromDeployment(synthetic, settled, before);
  assert.deepEqual(networkChanges([old], [upgradeFromDeployment({ ...synthetic, ...fields }, settled, later, old)]), []);
  for (const rest of ['', '\nMIN_NETWORK_PROTOCOL_VERSION (NU9)\n: Mainnet: 170210', ': Mainnet:', ': Mainnet: 4000000\n\n: Mainnet: 4000000']) {
    assert.throws(() => deploymentFields(header + rest, 'NU9'));
  }
  const delay = deploymentFields(header + ': Mainnet: postponed', 'NU9');
  assert.equal(upgradeFromDeployment({ ...synthetic, ...delay }, settled, before).mainnet.state, 'postponed');
  const proposed = deploymentFields(header + ': Mainnet: TBD', 'NU9');
  assert.equal(upgradeFromDeployment({ ...synthetic, ...proposed }, settled, before).mainnet.state, 'proposed');
});

test('conflicting activation evidence remains unresolved after feed rotation, preserving last confirmation', () => {
  const reports = activationReports([post], later);
  const active = upgradeFromDeployment(synthetic, settled, later, undefined, reports);
  const conflict = upgradeFromDeployment(synthetic, settled, later, active, [{ ...reports[0], height: 4000001 }]);
  const rotated = upgradeFromDeployment(synthetic, settled, later, conflict);
  assert.equal(rotated.mainnet.state, 'unverified');
  assert.deepEqual(rotated.mainnet.lastConfirmed, active.mainnet);
  const corrected = upgradeFromDeployment(synthetic, settled, later, rotated, reports);
  assert.deepEqual(corrected.mainnet, active.mainnet);
  const confirmed = upgradeFromDeployment(synthetic, { ...settled, name: 'NU9', height: 4000000 }, later, rotated);
  assert.equal(confirmed.mainnet.state, 'settled');
});

test('retractions, contradictory settlements and future reviews cannot supply current evidence', () => {
  const sentence = 'The most recent settled Network Upgrade on Mainnet is NU7, which activated at Mainnet block height 3543405.';
  const link = '<a href="zips/zip-0259.md">Deployment of the NU7 Network Upgrade</a>';
  assert.throws(() => parseUpgradeIndex(sentence + '\n' + sentence.replace('3543405', '3543406') + link, 'a'.repeat(40)));
  const corrected = post.excerpt.rendered.replace('with new features', 'but this report was retracted');
  assert.deepEqual(activationReports([{ ...post, excerpt: { rendered: corrected } }], later), []);
  assert.deepEqual(networkUpgrades({}, '2025-01-01'), []);
});
