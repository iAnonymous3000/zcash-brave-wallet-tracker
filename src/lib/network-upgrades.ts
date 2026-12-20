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
  /** A document status, a dated observation and social settlement are different facts.
   * Older persisted readings have only evidence and checkedAt. */
  basis?: 'settlement-index' | 'foundation-report' | 'protocol-record' | 'deployment' | 'planning';
  reportedAt?: string;
  activatedOn?: string;
  /** A conflicting report cannot erase earlier activation evidence on feed rotation. */
  lastConfirmed?: Omit<ChainState, 'lastConfirmed' | 'conflict'>;
  conflict?: boolean;
}
export interface ActivationReport {
  name: string;
  network: Network;
  height: number;
  evidence: string;
  reportedAt: string;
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
  historical?: boolean;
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
  postponed?: Network[];
}
export interface Settlement {
  name: string;
  height: number;
  evidence: string;
}

export const REVIEW_DATE = '2026-12-14';
const NETWORK_REVIEW_DATE = '2026-12-20';
const reviewedTree = 'https://github.com/zcash/zips/blob/4c0d578f1a714cf65526be6d9242e112583791ec/';
const index = reviewedTree + 'README.rst#L46-L52';
const foundation = 'https://forum.zcashcommunity.com/t/zf-engineering-update-december-1-14-2026/60153';
const titles: Record<string, string> = {
  'NU6.3': 'Ironwood shielded pool and v6 transactions',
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
    mainnet: { state: 'settled', basis: 'settlement-index', height: 3543405, activatedOn: '2026-11-06', evidence: index, checkedAt: REVIEW_DATE },
    testnet: { state: 'activated', basis: 'foundation-report', height: 4465026, evidence: 'https://forum.zcashcommunity.com/t/zf-engineering-update-21-september-5-october-2026/58059', checkedAt: REVIEW_DATE },
  },
  NU8: {
    mainnet: { state: 'activated', basis: 'foundation-report', height: 3685000, activatedOn: '2026-12-17',
      evidence: 'https://zfnd.org/nu8-is-live-post-quantum-signatures-arrive-on-zcash-mainnet/',
      reportedAt: '2026-12-17T08:00:00Z', checkedAt: NETWORK_REVIEW_DATE },
    testnet: { state: 'activated', basis: 'foundation-report', height: 4726000, evidence: foundation, checkedAt: REVIEW_DATE },
  },
};

// Historical context for the first Ironwood builds. The ZIP documents the heights and the
// protocol specification explicitly records settlement on both networks.
const historicalTree = 'https://github.com/zcash/zips/blob/a2273ec795575a5d2e509fedec37b771c610b598/';
const ironwood: NetworkUpgrade = {
  ...identity('NU6.3'), zip: '0258', document: historicalTree + 'zips/zip-0258.md#L65-L70',
  checkedAt: NETWORK_REVIEW_DATE, reviewed: true, historical: true, status: 'Final',
  mainnet: { state: 'settled', basis: 'protocol-record', height: 3428143, activatedOn: '2026-07-28',
    checkedAt: NETWORK_REVIEW_DATE, evidence: historicalTree + 'protocol/protocol.tex#L13683-L13688' },
  testnet: { state: 'settled', basis: 'protocol-record', height: 4134000,
    checkedAt: NETWORK_REVIEW_DATE, evidence: historicalTree + 'protocol/protocol.tex#L4112-L4118' },
};
// Brave first shipped Zcash during the NU5 epoch. Earlier network records belong
// in per-build history, not in the current activation/settlement comparison.
// Heights come from the final deployment documents. Dates and settlement are
// independently attested in the protocol history at the linked revision.
const earlierUpgrades: NetworkUpgrade[] = [
  { name: 'NU5', zip: '0252', main: 1687104, test: 1842420, date: '2022-05-31', activation: 13659, settlement: 17070 },
  { name: 'NU6', zip: '0253', main: 2726400, test: 2976000, date: '2024-11-23', activation: 13666, settlement: 16915 },
  { name: 'NU6.1', zip: '0255', main: 3146400, test: 3536500, date: '2025-11-24', activation: 13672, settlement: 16852 },
  { name: 'NU6.2', zip: '0257', main: 3364600, test: 4052000, date: '2026-06-03', activation: 13677, settlement: 16794 },
].map(r => {
  const checkedAt = NETWORK_REVIEW_DATE;
  const record = (line: number) => historicalTree + 'protocol/protocol.tex#L' + line + '-L' + (line + 1);
  return {
    ...identity(r.name), historical: true, reviewed: true, checkedAt, status: 'Final', zip: r.zip,
    document: 'https://zips.z.cash/zip-' + r.zip,
    mainnet: { state: 'activated', basis: 'protocol-record', height: r.main, activatedOn: r.date, evidence: record(r.activation), checkedAt },
    testnet: { state: 'settled', basis: 'protocol-record', height: r.test, evidence: record(r.settlement), checkedAt },
  };
});
const planning: NetworkUpgrade[] = [
  { name: 'NU9', specification: 1504, wallet: 3437 },
  { name: 'NU10', specification: 1514, wallet: 3440 },
].map(({ name, specification, wallet }) => {
  const document = 'https://github.com/zcash/zips/issues/' + specification;
  const proposed: ChainState = { state: 'proposed', basis: 'planning', height: null, evidence: document, checkedAt: REVIEW_DATE };
  return { ...identity(name), checkedAt: REVIEW_DATE, zip: null, document, status: 'Planning issue', reviewed: true,
    mainnet: proposed, testnet: proposed, planning: 'https://github.com/zcash/librustzcash/issues/' + wallet };
});

export function upgradeFromDeployment(
  deployment: Deployment, settlement: Settlement, checkedAt: string, previous?: NetworkUpgrade,
  reports: readonly ActivationReport[] = [],
): NetworkUpgrade {
  const { name, zip, document, status } = deployment;
  const chain = (network: Network): ChainState => {
    const height = deployment[network];
    const result = (state: State): ChainState => ({ state, basis: 'deployment', height, evidence: document, checkedAt });
    const prior = previous?.name === name && previous.zip === zip &&
      Date.parse(previous[network].checkedAt) <= Date.parse(checkedAt) ? previous[network] : undefined;
    const reviewed = observations[name]?.[network];
    const live = reports.filter(r => r.name === name && r.network === network && Date.parse(r.reportedAt) <= Date.parse(checkedAt));
    const confirmed = prior && (prior.state === 'activated' || prior.state === 'settled') ? prior : prior?.lastConfirmed;
    const observed = confirmed ?? (reviewed && Date.parse(reviewed.checkedAt) <= Date.parse(checkedAt) ? reviewed : undefined);
    const settled = network === 'mainnet' && settlement.name === name;
    const withdrawn = /^(withdrawn|rejected|obsolete)$/i.test(status);
    const postponed = /^(deferred|postponed)$/i.test(status) || deployment.postponed?.includes(network);
    const conflict = (): ChainState => ({ ...result('unverified'), conflict: true, ...(observed ? { lastConfirmed: observed } : {}) });
    if (live.some(report => report.height !== height)) return conflict();
    if (prior?.conflict && !settled && !live.length) return conflict();
    if (settled || observed || live.length) {
      if (withdrawn || postponed || (observed && observed.height !== height)) return conflict();
      if (settled) return settlement.height === height
        ? { ...result('settled'), basis: 'settlement-index', evidence: settlement.evidence, activatedOn: observed?.activatedOn }
        : conflict();
      if (observed && (observed.state === 'settled' || !live.length)) return { ...observed };
      return { ...result('activated'), basis: 'foundation-report', evidence: live[0].evidence,
        reportedAt: live[0].reportedAt, activatedOn: observed?.activatedOn };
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

function baseline(asOf?: string): NetworkUpgrade[] {
  if (asOf && Date.parse(asOf) < Date.parse(REVIEW_DATE)) return [];
  const settled = { name: 'NU7', height: 3543405, evidence: index };
  const earlier = asOf && Date.parse(asOf) < Date.parse(NETWORK_REVIEW_DATE);
  const tree = earlier ? reviewedTree : historicalTree;
  return [
    { name: 'NU7', zip: '0259', status: 'Final', document: tree + 'zips/zip-0259.md', mainnet: 3543405, testnet: 4465026 },
    { name: 'NU8', zip: '0280', status: 'Draft', document: tree + 'zips/zip-0280.md', mainnet: 3685000, testnet: 4726000 },
  ].map(d => ({ ...upgradeFromDeployment(d, settled, earlier ? REVIEW_DATE : NETWORK_REVIEW_DATE), reviewed: true }));
}

export function networkUpgrades(up: { upgrades?: NetworkUpgrade[] }, asOf?: string): NetworkUpgrade[] {
  // Apply dated corrections when rendering a pre-fix capture without manufacturing a new
  // collection timestamp. A historical replay before the report must retain its own schedule.
  const rows = (up.upgrades ?? baseline(asOf)).map(row => {
    const enrich = (n: Network): ChainState => {
      const observed = observations[row.name]?.[n];
      const fact = row[n];
      if (!observed || fact.height !== observed.height || (asOf && Date.parse(observed.checkedAt) > Date.parse(asOf))) return fact;
      if (fact.state === 'scheduled' && /^(draft|proposed|active|final|accepted)$/i.test(row.status)) return { ...observed };
      if (fact.state === observed.state) return { ...observed, ...fact };
      return fact;
    };
    return { ...row, mainnet: enrich('mainnet'), testnet: enrich('testnet') };
  });
  if (rows.length && (!asOf || Date.parse(asOf) >= Date.parse(NETWORK_REVIEW_DATE))) {
    for (const record of [...earlierUpgrades, ironwood]) {
      if (!rows.some(r => r.name === record.name)) rows.push(structuredClone(record));
    }
  }
  return [...rows, ...planning.filter(p => (!asOf || Date.parse(p.checkedAt) <= Date.parse(asOf)) &&
    !rows.some(r => r.name === p.name)).map(p => structuredClone(p))]
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/** The most recent confirmed activation can be newer than the most recent settlement. */
export function latestMainnet(rows: NetworkUpgrade[]): NetworkUpgrade | undefined {
  return rows.filter(r => !r.historical && (r.mainnet.state === 'activated' || r.mainnet.state === 'settled') && r.mainnet.height !== null)
    .sort((a, b) => b.mainnet.height! - a.mainnet.height!)[0];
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
