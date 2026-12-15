// Keep document state, per-chain activation evidence and implementation evidence independent.
// An activation height (even in a Final ZIP) is a schedule. Never infer activation from the clock.
export const NETWORKS = ['mainnet', 'testnet'] as const;
export type Network = typeof NETWORKS[number];
type State = 'settled' | 'activated' | 'scheduled' | 'proposed' | 'postponed' | 'withdrawn' | 'unverified';
export interface ChainState {
  state: State;
  height: number | null;
  evidence: string;
  checkedAt: string;
}
export interface NetworkUpgrade {
  id: string;
  name: string;
  title: string;
  zip: string | null;
  status: string;
  document: string;
  /** Last successful comparison of the ZIP and index, independent of historical observation dates. */
  checkedAt: string;
  mainnet: ChainState;
  testnet: ChainState;
  /** A previous successful read is preserved on outages, never silently advanced. */
  retained?: boolean;
  reviewed?: boolean;
  planning?: string;
}
export interface Deployment {
  name: string;
  zip: string;
  status: string;
  document: string;
  mainnet: number | null;
  testnet: number | null;
}
export interface Settlement {
  name: string;
  height: number;
  evidence: string;
}

export const REVIEW_DATE = '2026-12-14';
const reviewedTree = 'https://github.com/zcash/zips/blob/4c0d578f1a714cf65526be6d9242e112583791ec/';
const index = reviewedTree + 'README.rst#L46-L52';
const foundation = 'https://forum.zcashcommunity.com/t/zf-engineering-update-december-1-14-2026/60153';
const titles: Record<string, string> = {
  NU7: '25-second block target',
  NU8: 'Bonsai, post-quantum transparent addresses and v7 transactions',
  NU9: 'Ironwood payments and recovery',
  NU10: 'Post-quantum shielded pool and wallet support',
};

function identity(name: string) {
  return { name, id: 'upgrade-' + name.toLowerCase().replaceAll('.', '-'), title: titles[name] ?? 'Network upgrade' };
}

// Dated, linked observations provide a reviewed baseline for builds made from older data.
// None of these dates advances with a build or an unsuccessful refresh.
const observations: Record<string, Partial<Record<Network, ChainState>>> = {
  NU7: {
    mainnet: { state: 'settled', height: 3543405, evidence: index, checkedAt: REVIEW_DATE },
    testnet: { state: 'activated', height: 4465026, evidence: 'https://forum.zcashcommunity.com/t/zf-engineering-update-21-september-5-october-2026/58059', checkedAt: REVIEW_DATE },
  },
  NU8: {
    testnet: { state: 'activated', height: 4726000, evidence: foundation, checkedAt: REVIEW_DATE },
  },
};
const planning: NetworkUpgrade[] = [
  { name: 'NU9', specification: 1504, wallet: 3437 },
  { name: 'NU10', specification: 1514, wallet: 3440 },
].map(({ name, specification, wallet }) => {
  const document = 'https://github.com/zcash/zips/issues/' + specification;
  const proposed: ChainState = { state: 'proposed', height: null, evidence: document, checkedAt: REVIEW_DATE };
  return { ...identity(name), checkedAt: REVIEW_DATE, zip: null, document, status: 'Planning issue', reviewed: true,
    mainnet: proposed, testnet: proposed, planning: 'https://github.com/zcash/librustzcash/issues/' + wallet };
});

export function upgradeFromDeployment(
  deployment: Deployment, settlement: Settlement, checkedAt: string, previous?: NetworkUpgrade,
): NetworkUpgrade {
  const { name, zip, document, status } = deployment;
  const chain = (network: Network): ChainState => {
    const height = deployment[network];
    const result = (state: State): ChainState => ({ state, height, evidence: document, checkedAt });
    const prior = previous?.[network];
    const observed = prior && (prior.state === 'activated' || prior.state === 'settled')
      ? prior : observations[name]?.[network];
    const settled = network === 'mainnet' && settlement.name === name;
    const withdrawn = /^(withdrawn|rejected|obsolete)$/i.test(status);
    const postponed = /^(deferred|postponed)$/i.test(status);
    if (settled || observed) {
      if (withdrawn || postponed || (observed && observed.height !== height)) return result('unverified');
      if (settled) return settlement.height === height
        ? { ...result('settled'), evidence: settlement.evidence } : result('unverified');
      return observed!;
    }
    if (withdrawn) return result('withdrawn');
    if (postponed) return result('postponed');
    if (!/^(draft|proposed|active|final|accepted)$/i.test(status)) return result('unverified');
    if (height === null) return result(prior?.state === 'scheduled' || prior?.state === 'postponed' ? 'postponed' : 'proposed');
    if (network === 'mainnet' && height <= settlement.height) return result('unverified');
    return result('scheduled');
  };
  return { ...identity(name), checkedAt, zip, status, document, mainnet: chain('mainnet'), testnet: chain('testnet') };
}

function baseline(): NetworkUpgrade[] {
  const settled = { name: 'NU7', height: 3543405, evidence: index };
  return [
    { name: 'NU7', zip: '0259', status: 'Final', document: reviewedTree + 'zips/zip-0259.md', mainnet: 3543405, testnet: 4465026 },
    { name: 'NU8', zip: '0280', status: 'Draft', document: reviewedTree + 'zips/zip-0280.md', mainnet: 3685000, testnet: 4726000 },
  ].map(d => ({ ...upgradeFromDeployment(d, settled, REVIEW_DATE), reviewed: true }));
}

export function networkUpgrades(up: { upgrades?: NetworkUpgrade[] }): NetworkUpgrade[] {
  const rows = up.upgrades ?? baseline();
  return [...rows, ...planning.filter(p => !rows.some(r => r.name === p.name))]
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

export function chainLabel(chain: ChainState): string {
  const height = chain.height === null ? '' : ' · ' + chain.height.toLocaleString('en-US');
  return chain.state + height;
}

/** Distinguish a new public record from verified activation on an individual chain. */
export function networkChanges(before: NetworkUpgrade[], after: NetworkUpgrade[]) {
  const changes: { title: string; evidence: string[]; url: string; key: string }[] = [];
  for (const row of after) {
    if (row.retained || row.reviewed || !row.zip) continue;
    const prev = before.find(r => r.name === row.name);
    if (!prev || prev.zip !== row.zip) {
      changes.push({ key: row.name + '-zip-' + row.zip, title: row.name + ' deployment specification detected',
        url: row.document, evidence: ['ZIP ' + Number(row.zip), row.status] });
      continue;
    }
    if (prev.status !== row.status) {
      changes.push({ key: [row.name, 'status', row.status, row.checkedAt].join('|'), title: row.name + ' document status changed',
        url: row.document, evidence: [prev.status + ' → ' + row.status] });
    }
    for (const n of NETWORKS) {
      const a = prev[n], b = row[n];
      if (b.state === 'unverified' || a.state === 'unverified' || (a.state === b.state && a.height === b.height)) continue;
      changes.push({ key: [row.name, n, b.state, b.height, b.checkedAt].join('|'),
        title: row.name + ' ' + n + ' · ' + chainLabel(b), url: b.evidence, evidence: [chainLabel(a) + ' → ' + chainLabel(b)] });
    }
  }
  return changes;
}
