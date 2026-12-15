import { networkUpgrades, upgradeFromDeployment, type Deployment, type NetworkUpgrade, type Settlement } from '../../lib/network-upgrades.ts';
import type { Ctx } from '../framework.ts';
import type { ZipInfo } from './upstream.ts';
import { BRAVE_PROTO_FILE } from '../../../config/upstream.ts';

interface Index {
  sha: string;
  settled: Settlement;
  deployments: Map<string, string>;
}

/** The ZIP editors explicitly identify the latest settled mainnet upgrade. The document table
 * alone says nothing about activation. Match only live deployment links, excluding withdrawn ZIPs. */
export function parseUpgradeIndex(text: string, sha: string): Index {
  const settled = /The most recent (?:`settled <[^>]+>`__|settled) Network Upgrade on Mainnet is (NU\d+(?:\.\d+)?),\s+which activated at Mainnet block height (\d{6,10})\b/i.exec(text);
  if (!settled) throw Error('No verified mainnet settlement statement in the ZIP index');
  const deployments = new Map<string, string>();
  for (const m of text.matchAll(/href="zips\/zip-(\d{4})\.(?:md|rst)">Deployment of the (NU\d+(?:\.\d+)?) Network Upgrade<\/a>/g)) {
    if (Number.parseInt(m[2].slice(2), 10) < 7) continue;
    if ((deployments.has(m[1]) && deployments.get(m[1]) !== m[2]) ||
        [...deployments].some(([zip, name]) => m[2] === name && zip !== m[1])) throw Error('Conflicting deployment documents for ' + m[2]);
    deployments.set(m[1], m[2]);
  }
  if (![...deployments.values()].includes(settled[1])) throw Error('Settled deployment missing from the ZIP index');
  return { sha, settled: { name: settled[1], height: Number(settled[2]), evidence: 'https://github.com/zcash/zips/blob/' + sha + '/README.rst' }, deployments };
}

async function revision(ctx: Ctx, repo: string) {
  const sha = await ctx.gh.commitSha(repo, 'main');
  if (!sha) throw Error('Missing main revision for ' + repo);
  return sha;
}
async function raw(ctx: Ctx, repo: string, sha: string, path: string) {
  return (await ctx.http.text('https://raw.githubusercontent.com/' + repo + '/' + sha + '/' + path, { scope: 'raw.githubusercontent.com' })).text;
}
export async function fetchUpgradeIndex(ctx: Ctx) {
  const sha = await revision(ctx, 'zcash/zips');
  return parseUpgradeIndex(await raw(ctx, 'zcash/zips', sha, 'README.rst'), sha);
}

/** Read only the named activation block. Protocol-version and funding heights share the same labels. */
export function deploymentFields(text: string, name: string): Pick<Deployment, 'mainnet' | 'testnet'> {
  const lines = text.split(/\r?\n/).map(s => s.trim());
  const positions = lines.flatMap((s, i) => s === 'ACTIVATION_HEIGHT (' + name + ')' ? [i] : []);
  if (positions.length !== 1) throw Error('Missing or ambiguous activation block for ' + name);
  const values = new Map<string, number | null>();
  for (const line of lines.slice(positions[0] + 1)) {
    const field = /^:?\s*(Testnet|Mainnet):\s*(.+)$/.exec(line);
    if (!field) break;
    const [, network, value] = field;
    if (values.has(network)) throw Error('Duplicate activation height for ' + network);
    if (/^[1-9]\d{5,9}$/.test(value)) values.set(network, Number(value));
    else if (/^(?:TBD|unassigned|postponed|to be determined)$/i.test(value)) values.set(network, null);
    else throw Error('Unrecognized activation height for ' + network);
  }
  if (!values.size) throw Error('Empty activation block for ' + name);
  return { mainnet: values.get('Mainnet') ?? null, testnet: values.get('Testnet') ?? null };
}

export function collectUpgrades(index: Index | null, zips: Record<string, ZipInfo>, prior: NetworkUpgrade[] | undefined,
  now: string, limitations: string[]): NetworkUpgrade[] {
  const previous = networkUpgrades({ upgrades: prior });
  const retained = (u: NetworkUpgrade) => ({ ...u, retained: true });
  if (!index) return previous.map(u => u.zip ? retained(u) : u);
  const rows: NetworkUpgrade[] = [];
  for (const [num, name] of index.deployments) {
    const zip = zips[num];
    const old = previous.find(u => u.name === name);
    if (!zip?.deployment || zip.missing || !zip.status || !zip.path || zip.deployment.name !== name) {
      limitations.push(name + ' deployment could not be verified');
      if (old) rows.push(retained(old));
      continue;
    }
    const next = upgradeFromDeployment({ ...zip.deployment, status: zip.status, zip: num,
      document: 'https://github.com/zcash/zips/blob/' + index.sha + '/' + zip.path }, index.settled, now, old);
    if (next.mainnet.state === 'unverified' || next.testnet.state === 'unverified') limitations.push(name + ' has conflicting or unverified network evidence');
    rows.push(next);
  }
  for (const old of previous) {
    if (old.zip && !rows.some(row => row.name === old.name)) {
      limitations.push(old.name + ' deployment no longer listed in the ZIP index. Earlier evidence retained.');
      rows.push(retained(old));
    }
  }
  return networkUpgrades({ upgrades: rows });
}

export interface ProtocolCheck {
  checkedAt: string;
  upstream: { url: string; fields: string[] };
  brave: { url: string; fields: string[] };
  retained?: boolean;
}

/** Check only the specific LightdInfo declarations in the public schemas. A schema does not
 * establish the server response, whether the client reads the fields or ability to spend. */
export function capabilityFields(proto: string): string[] {
  const body = /\bmessage\s+LightdInfo\s*\{([^{}]*)\}/.exec(proto.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))?.[1];
  if (!body || !/\bstring\s+consensusBranchId\s*=\s*6\s*;/.test(body)) throw Error('Unrecognized LightdInfo schema');
  return Array.from(body.matchAll(/\bbool\s+(\w+)\s*=\s*\d+\s*;/g), m => m[1]).filter(s => /^pq/i.test(s)).sort();
}

export async function readProtocol(ctx: Ctx, braveSha: string): Promise<ProtocolCheck> {
  if (!/^[a-f0-9]{40}$/.test(braveSha)) throw Error('No pinned Brave revision');
  const repo = 'zcash/lightwallet-protocol';
  const sha = await revision(ctx, repo);
  const fields = async (repo: string, sha: string, path: string) => ({
    url: 'https://github.com/' + repo + '/blob/' + sha + '/' + path,
    fields: capabilityFields(await raw(ctx, repo, sha, path)),
  });
  const [upstream, brave] = await Promise.all([fields(repo, sha, 'walletrpc/service.proto'), fields('brave/brave-core', braveSha, BRAVE_PROTO_FILE)]);
  return { checkedAt: ctx.now, upstream, brave };
}
