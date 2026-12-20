import { networkUpgrades, upgradeFromDeployment, type ActivationReport, type Deployment, type NetworkUpgrade, type Settlement } from '../../lib/network-upgrades.ts';
import type { Ctx } from '../framework.ts';
import type { ZipInfo } from './upstream.ts';
import { BRAVE_PROTO_FILE } from '../../../config/upstream.ts';

interface Index {
  sha: string;
  settled: Settlement;
  deployments: Map<string, string>;
  reports?: ActivationReport[];
  reportUnavailable?: boolean;
}

/** The ZIP editors explicitly identify the latest settled mainnet upgrade. The document table
 * alone says nothing about activation. Match only live deployment links, excluding withdrawn ZIPs. */
export function parseUpgradeIndex(text: string, sha: string): Index {
  const settlements = [...text.matchAll(/The most recent (?:`settled <[^>]+>`__|settled) Network Upgrade on Mainnet is (NU\d+(?:\.\d+)?),\s+which activated at Mainnet block height ([1-9]\d{5,9})\b/gi)];
  if (settlements.length !== 1) throw Error('Missing or ambiguous mainnet settlement statement in the ZIP index');
  const [settled] = settlements;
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
const FEED = 'https://zfnd.org/wp-json/wp/v2/posts?per_page=12&_fields=id,link,date_gmt,title,excerpt';

/** A publisher announcement is independent of the ZIP editors' settlement decision. Read
 * only positive past-tense statements with a network and height. Never persist article text. */
export function activationReports(posts: unknown, now: string): ActivationReport[] {
  const cutoff = Date.parse(now);
  if (!Array.isArray(posts) || posts.length > 12 || !Number.isFinite(cutoff)) throw Error('Unexpected Foundation feed');
  const reports: ActivationReport[] = [];
  for (const post of posts) {
    const { title, excerpt, date_gmt, link } = post ?? {};
    if (typeof title?.rendered !== 'string' || typeof excerpt?.rendered !== 'string' ||
        typeof date_gmt !== 'string' || typeof link !== 'string') throw Error('Incomplete Foundation excerpt');
    if (excerpt.protected || (post.status && post.status !== 'publish') ||
        !/^https:\/\/zfnd\.org\/[a-z0-9-]+\/?$/.test(link) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(date_gmt)) continue;
    const reportedAt = date_gmt + 'Z';
    const date = Date.parse(reportedAt);
    if (!Number.isFinite(date) || date > cutoff || new Date(date).toISOString().slice(0, 19) !== date_gmt) continue;
    const titleMatch = /^(NU\d+(?:\.\d+)?) (?:is live|activated)(?:$|[.:!]| on )/i.exec(title.rendered);
    if (!titleMatch) continue;
    if (/\b(?:retract\w*|correction|incorrect\w*|mistak\w*|false|erroneous|unconfirmed|rumou?r|premature|not|alleg\w*|rolled back|reorg\w*)\b/i
      .test(title.rendered + ' ' + excerpt.rendered)) continue;
    const match = /^(?:<p>)?(NU\d+(?:\.\d+)?) (?:has )?activated on (?:Zcash )?(Mainnet|Testnet) at (?:block(?: height)?|height) (\d{1,3}(?:,\d{3}){1,3}|\d{6,10})(?=,\s|\.(?:\s|<|$)|<\/p>|$)/i.exec(excerpt.rendered.trim());
    if (!match || titleMatch[1].toUpperCase() !== match[1].toUpperCase()) continue;
    const network = match[2].toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
    if (title.rendered.toLowerCase().includes(network === 'mainnet' ? 'testnet' : 'mainnet')) continue;
    const height = match[3].replaceAll(',', '');
    if (!/^[1-9]\d{5,9}$/.test(height)) continue;
    reports.push({ name: match[1].toUpperCase(), network, height: Number(height), evidence: link, reportedAt });
  }
  return reports;
}

export async function fetchUpgradeIndex(ctx: Ctx): Promise<Index> {
  const sha = await revision(ctx, 'zcash/zips');
  const index = parseUpgradeIndex(await raw(ctx, 'zcash/zips', sha, 'README.rst'), sha);
  try {
    const { text } = await ctx.http.text(FEED);
    if (text.length > 128 * 1024) throw Error('Unexpected Foundation response size');
    index.reports = activationReports(JSON.parse(text), ctx.now);
  } catch {
    // A feed outage cannot discard a previous observation or prevent ZIP collection.
    index.reportUnavailable = true;
  }
  return index;
}

/** Read only the named activation block. Protocol-version and funding heights share the same labels. */
export function deploymentFields(text: string, name: string): Pick<Deployment, 'mainnet' | 'testnet' | 'postponed'> {
  const lines = text.split(/\r?\n/).map(s => s.trim());
  const positions = lines.flatMap((s, i) => s === 'ACTIVATION_HEIGHT (' + name + ')' ? [i] : []);
  if (positions.length !== 1) throw Error('Missing or ambiguous activation block for ' + name);
  const values = new Map<string, number | null>();
  const postponed: NonNullable<Deployment['postponed']> = [];
  for (const line of lines.slice(positions[0] + 1)) {
    if (!line) continue;
    const field = /^:?\s*(Testnet|Mainnet):\s*(.+)$/.exec(line);
    if (!field) break;
    const [, network, value] = field;
    if (values.has(network)) throw Error('Duplicate activation height for ' + network);
    if (/^[1-9]\d{5,9}$/.test(value)) values.set(network, Number(value));
    else if (/^(?:TBD|unassigned|postponed|to be determined)$/i.test(value)) {
      values.set(network, null);
      if (/^postponed$/i.test(value)) postponed.push(network === 'Mainnet' ? 'mainnet' : 'testnet');
    }
    else throw Error('Unrecognized activation height for ' + network);
  }
  // Missing and explicitly unassigned heights have different semantics. Throwing
  // retains the previous successful read and marks the collection partial.
  if (values.size !== 2) throw Error('Incomplete activation block for ' + name);
  return { mainnet: values.get('Mainnet') ?? null, testnet: values.get('Testnet') ?? null, ...(postponed.length ? { postponed } : {}) };
}

export function collectUpgrades(index: Index | null, zips: Record<string, ZipInfo>, prior: NetworkUpgrade[] | undefined,
  now: string, limitations: string[]): NetworkUpgrade[] {
  const previous = networkUpgrades({ upgrades: prior }, now).filter(row => !row.historical);
  const retained = (u: NetworkUpgrade) => ({ ...u, retained: true });
  if (!index) return networkUpgrades({ upgrades: previous.map(u => u.zip ? retained(u) : u) }, now);
  if (index.reportUnavailable) limitations.push('Zcash Foundation activation reports unavailable. New activations may be missing.');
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
      document: 'https://github.com/zcash/zips/blob/' + index.sha + '/' + zip.path }, index.settled, now, old, index.reports);
    if (next.mainnet.state === 'unverified' || next.testnet.state === 'unverified') limitations.push(name + ' has conflicting or unverified network evidence');
    rows.push(next);
  }
  for (const old of previous) {
    if (old.zip && !rows.some(row => row.name === old.name)) {
      limitations.push(old.name + ' deployment no longer listed in the ZIP index. Earlier evidence retained.');
      rows.push(retained(old));
    }
  }
  return networkUpgrades({ upgrades: rows }, now);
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
