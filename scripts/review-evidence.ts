// Offline editorial queue. Reuse the site's guarded replay and its own conflict and network rules.
// The review interval sets a reminder only. It never changes an activation or a feature status.
import { pathToFileURL } from 'node:url';
import { BRAVE_PROTO_FILE } from '../config/upstream.ts';
import type { SiteData } from '../src/derive/index.ts';
import { NETWORKS, networkChanges, networkUpgrades, REVIEW_DATE } from '../src/lib/network-upgrades.ts';
import { dataPath, readJson } from '../src/lib/store.ts';
import type { ChangeEvent } from '../src/lib/types.ts';
import { renderGeneration } from '../src/site/generation.ts';
import { decidingEvidence, docConflict, PLATFORM_LABEL } from '../src/site/view.ts';

type ReviewSite = Pick<SiteData, 'generatedAt' | 'rulesVersion' | 'capabilities' | 'desktopVariants'> & {
  upstream: Pick<SiteData['upstream'], 'upgrades' | 'protocol' | 'dependencyCoverage'>;
};
type ReviewEvent = Pick<ChangeEvent, 'kind' | 'title' | 'detectedAt' | 'links' | 'rulesOutdated'>;

export function reviewEvidence(site: ReviewSite, events: ReviewEvent[], now = Date.now()) {
  const rows = networkUpgrades(site.upstream, site.generatedAt);
  const baseline = networkUpgrades({}, site.generatedAt);
  const manualReviewDays = 30;
  function reminder(question: string, reviewedAt: string, sources: string[]) {
    const due = Date.parse(reviewedAt) + manualReviewDays * 86_400_000;
    return { question, sources, reviewedAt, reviewBy: new Date(due).toISOString().slice(0, 10), due: now >= due };
  }

  // A past settlement or activation is a historical observation. Revisit mutable plans and schedules.
  const manual = rows.filter(r => r.reviewed && NETWORKS.some(n => ['proposed', 'scheduled', 'postponed'].includes(r[n].state)))
    .map(r => reminder(`Do the latest ${r.name} plans or schedules change what Brave Wallet needs to send or recover ZEC?`,
      r.checkedAt, r.planning ? [r.document, r.planning] : [r.document]));
  if (!site.upstream.protocol) {
    // Dated fallback used by src/site/pages/network.ts when no automatic comparison is available.
    manual.push(reminder('Does Brave Wallet now declare the upstream post-quantum light-client fields?', REVIEW_DATE,
      ['https://github.com/zcash/lightwallet-protocol/pull/39',
        'https://github.com/brave/brave-core/blob/3a19ab1554ded24b22977c72a633e610f71aa76b/' + BRAVE_PROTO_FILE + '#L124-L140']));
  }

  const matrices = [site.capabilities, ...(site.desktopVariants ?? []).map(v => v.rows)];
  const disagreements = matrices.flatMap(matrix => matrix.flatMap(row => row.cells.flatMap(cell => {
    if (!docConflict(cell)) return [];
    const docs = cell.evidence.flatMap(e => e.kind === 'doc' && e.contrary && e.url ? [e.url] : []);
    return [{
      question: `Is “${row.name}” available on ${PLATFORM_LABEL[cell.platform]} Release ${cell.version ?? '(unknown build)'}?`,
      feature: row.id, status: cell.status, docs: [...new Set(docs)], decidingSource: decidingEvidence(cell, matrix)?.e.url ?? null,
    }];
  })));

  return {
    generatedAt: site.generatedAt, rulesVersion: site.rulesVersion, reportGeneratedAt: new Date(now).toISOString(),
    network: {
      question: 'Which network changes need new evidence for sending, scanning or restoring ZEC in Brave Wallet?',
      baselineReviewedAt: baseline.map(r => r.checkedAt).sort().at(-1),
      changesFromBaseline: networkChanges(baseline, rows),
      incomplete: rows.filter(r => r.retained || NETWORKS.some(n => r[n].state === 'unverified'))
        .map(r => ({ name: r.name, source: r.document, checkedAt: r.checkedAt, retained: !!r.retained,
          unverified: NETWORKS.filter(n => r[n].state === 'unverified') })),
    },
    dependencies: {
      question: 'Which changes on Brave master warrant checking wallet transaction or sync paths in a released build?',
      // Missing reachability in old generations means unknown coverage, never an empty watchlist gap.
      reachableOutsideWatchlist: site.upstream.dependencyCoverage ?? null,
      recordedChanges: events.filter(e => e.kind === 'dependency-bumped')
        .map(e => ({ change: e.title, detectedAt: e.detectedAt, sources: e.links, earlierRules: !!e.rulesOutdated })),
    },
    disagreements,
    manualReviewDays, manual,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stored = readJson<SiteData | null>(dataPath('derived', 'site.json'), null);
  const history = readJson<ChangeEvent[] | null>(dataPath('history', 'events.json'), null);
  if (!stored || !Array.isArray(history)) throw Error('Review requires the stored site and its event history.');
  const { site, events } = renderGeneration(stored, history);
  console.log(JSON.stringify(reviewEvidence(site, events), null, 2));
}
