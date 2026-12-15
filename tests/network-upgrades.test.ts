import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkUpgrades, upgradeFromDeployment, networkChanges, type Deployment } from '../src/lib/network-upgrades.ts';
import { capabilityFields, collectUpgrades, deploymentFields, parseUpgradeIndex } from '../src/ingest/sources/network.ts';
import { parseCrate } from '../src/ingest/sources/upstream.ts';
import { networkSection, networkSummary } from '../src/site/pages/network.ts';
import type { SiteData } from '../src/derive/index.ts';

const reviewed = networkUpgrades({});
const NU8: Deployment = { name: 'NU8', zip: '0280', status: 'Draft', document: 'https://zips.z.cash/zip-0280', mainnet: 3685000, testnet: 4726000 };
const settled = { name: 'NU7', height: 3543405, evidence: 'https://zips.z.cash/' };
const later = '2027-01-05T01:00:00Z';

test('network lifecycle keeps scheduled mainnet distinct from observed testnet even after a forecast', () => {
  const future = upgradeFromDeployment({ ...NU8, status: 'Final' }, settled, later);
  assert.equal(future.testnet.state, 'activated');
  assert.equal(future.mainnet.state, 'scheduled');
  assert.equal(future.testnet.checkedAt, '2026-12-14');
  assert.equal(future.mainnet.checkedAt, later);
  assert.equal(reviewed[0].mainnet.state, 'settled');
  assert.equal(reviewed[1].mainnet.state, 'scheduled');
  assert.deepEqual(reviewed.slice(2).map(row => row.mainnet.state), ['proposed', 'proposed']);
  const changes = networkChanges(reviewed, [future]);
  assert.equal(changes.length, 1);
  assert.match(changes[0].title, /document status changed/);
});

test('changed schedule, postponement and confirmation emit separate sourced transitions', () => {
  const initial = upgradeFromDeployment(NU8, settled, later);
  const changed = upgradeFromDeployment({ ...NU8, mainnet: 3800000 }, settled, later, initial);
  const delay = upgradeFromDeployment({ ...NU8, mainnet: null }, settled, later, changed);
  assert.equal(delay.mainnet.state, 'postponed');
  assert.equal(upgradeFromDeployment({ ...NU8, mainnet: null }, settled, later, delay).mainnet.state, 'postponed');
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
  assert.equal(failed[0].retained, true);
  assert.equal(failed[0].mainnet.checkedAt, later);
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
