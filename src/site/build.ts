// Static site generator: data/ -> dist/.
// Usage: node src/site/build.ts   (env: TRACKER_DATA_DIR, TRACKER_OUT_DIR, TRACKER_BASE_PATH)

import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { build as esbuild } from 'esbuild';
import { SITE } from '../../config/tracker.ts';
import type { SiteData } from '../derive/index.ts';
import { walletActionData } from './wallet-actions.ts';
import { renderGeneration } from './generation.ts';
import { RETRACTED_EVENTS } from '../../config/retractions.ts';
import { verifyReceipt } from '../lib/generation-receipt.ts';
import { dataDir, dataPath, readJson, ROOT } from '../lib/store.ts';
import type { ChangeEvent, RunRecord, SourceEnvelope, SourceStatus, WorkItem } from '../lib/types.ts';
import type { ChangelogsData } from '../ingest/sources/changelogs.ts';
import type { GithubItemsData } from '../ingest/sources/github-items.ts';
import { featureHref, itemHref, setBase, slug, u } from './components.ts';
import { page, type Freshness } from './layout.ts';
import { homePage } from './pages/home.ts';
import { featurePage, featuresPage } from './pages/features.ts';
import { releasesPage } from './pages/releases.ts';
import { compatibilityPage } from './pages/compatibility.ts';
import { CHANNELS, CHANNEL_LABEL, PLATFORMS, PLATFORM_LABEL, groupReleaseNotes, searchIndex, stageView } from './view.ts';
import { activityPages } from './pages/changes.ts';
import { detailPage, workPage } from './pages/work.ts';
import { notFoundPage, reportsPage, sourcesPage, upstreamPage } from './pages/other.ts';

export async function buildSite(opts: { outDir?: string; basePath?: string } = {}): Promise<{ pages: number; outDir: string }> {
  verifyReceipt(dataDir(), process.env.TRACKER_REFRESH_ATTEMPT, process.env.TRACKER_REFRESH_EXIT);
  const outDir = resolve(opts.outDir ?? process.env.TRACKER_OUT_DIR ?? join(ROOT, 'dist'));
  const basePath = opts.basePath ?? SITE.basePath;
  setBase(basePath);

  const stored = readJson<SiteData | null>(dataPath('derived', 'site.json'), null);
  if (!stored) throw new Error(`No derived data at ${dataPath('derived', 'site.json')}. Run "npm run refresh" first.`);
  const history = readJson<ChangeEvent[]>(dataPath('history', 'events.json'), []);
  const status = readJson<{ lastRun?: RunRecord; rateLimit?: Record<string, { remaining: number | null; limit: number | null; resetAt: string | null }>; sources: Record<string, SourceStatus> }>(dataPath('status.json'), { sources: {} });
  const runs = readJson<RunRecord[]>(dataPath('history', 'runs.json'), []);
  const { site, events } = renderGeneration(stored, history);
  // A failed derivation keeps site.json while collectors may already have replaced source
  // envelopes. Render every content fact from the same successful derivation, including
  // member timelines and standalone release notes, rather than mixing those generations.
  const inputs = site.renderInputs ?? legacyRenderInputs(site);
  const full: Record<string, WorkItem> = Object.fromEntries(Object.entries(site.items).map(([id, item]) => {
    const { timelineCount: _count, ...rest } = item;
    return [id, { ...rest, timeline: inputs.timelines[id] ?? [] }];
  }));
  const changelogs = inputs.changelogs;
  const notes = groupReleaseNotes(changelogs.evidence);

  if (process.env.GITHUB_ACTIONS === 'true' && site.mode !== 'live') throw new Error('Refusing to publish fixture data from CI');

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // A retained record can become stale while the generated site is being viewed.
  // Keep the persisted staleSince semantics (already stale at refresh) unchanged.
  const freshnessSources = Object.values(status.sources).map((s) => s.retainedSince && !s.staleSince
    ? { ...s, staleSince: s.retainedSince } : s);
  const fresh: Freshness = {
    generatedAt: site.generatedAt,
    lastRunOutcome: status.lastRun?.outcome ?? null,
    lastRunAt: status.lastRun?.finishedAt ?? null,
    sources: freshnessSources,
    mode: site.mode,
  };
  let pages = 0;
  const write = (rel: string, htmlText: string) => {
    const p = join(outDir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, htmlText);
    pages += 1;
  };

  write('index.html', page({ title: SITE.title, description: 'Compare Zcash support across Brave Wallet builds with release notes, source checks, known issues and network upgrade evidence.', path: '', active: 'home' }, fresh, homePage(site, events, notes)));
  write('features/index.html', page({ title: 'Features', description: 'Status of every Zcash feature in Brave Wallet on Desktop, Android and iOS, Release, Beta and Nightly.', path: 'features/', active: 'features' }, fresh, featuresPage(site)));
  for (const row of site.capabilities) {
    write(`features/${row.id}/index.html`, page({ title: row.name, description: `${row.description} Status on every platform and channel, release notes, help articles, open issues and evidence.`, path: `features/${row.id}/`, active: 'features' }, fresh, featurePage(row, site)));
  }
  const compatibility = (title: string, path: string, filter?: Parameters<typeof compatibilityPage>[1]) => {
    write(path + 'index.html', page({
      title, path, active: 'compatibility',
      description: 'Compare Zcash network upgrade support by Brave Wallet version, platform and channel. Check release notes and tagged wallet code.',
    }, fresh, compatibilityPage(site, filter)));
  };
  compatibility('Network upgrade support', 'compatibility/');
  for (const platform of PLATFORMS) for (const channel of CHANNELS) {
    compatibility(`${PLATFORM_LABEL[platform]} ${CHANNEL_LABEL[channel]} · Network upgrade history`, `compatibility/${platform}/${channel}/`, { platform, channel });
  }
  write('releases/index.html', page({ title: 'Releases', description: 'Captured Zcash and related wallet lines in Brave release notes by platform and version, and the current version of each channel.', path: 'releases/', active: 'releases' }, fresh, releasesPage(site, notes, changelogs.files)));
  write('work/index.html', page({ title: 'Tracked work', description: 'Searchable list of Zcash issues and pull requests in Brave, grouped with their fixes, uplifts and duplicates.', path: 'work/', active: 'work' }, fresh, workPage(site)));
  const seen = new Set<string>();
  for (const g of site.groups) {
    const s = slug(g.id);
    if (seen.has(s)) throw new Error(`slug collision: ${s}`);
    seen.add(s);
    write(`work/${s}/index.html`, page({ title: g.title, description: `${stageView(g).label}. Status, linked pull requests, uplifts, build presence and release notes for ${g.lead}.`, path: `work/${s}/`, active: 'work' }, fresh, detailPage(g, site, full, events, site.community)));
  }
  for (const { path, body, n } of activityPages(site, events)) {
    write(path + 'index.html', page({ title: n === 1 ? 'Changes' : `Changes · Page ${n}`, description: 'Chronological feed of meaningful Zcash changes in Brave Wallet with source links.', path, active: 'changes' }, fresh, body));
  }
  write('upstream/index.html', page({ title: 'Upstream', description: 'Zcash crates, protocol specs, servers and advisories that Brave Wallet depends on, and whether Brave has adopted them.', path: 'upstream/', active: 'upstream' }, fresh, upstreamPage(site)));
  write('reports/index.html', page({ title: 'Community reports', description: 'Zcash-related reports from the Brave Community forum, labeled as reported behavior.', path: 'reports/', active: 'reports' }, fresh, reportsPage(site)));
  write('sources/index.html', page({ title: 'Sources & freshness', description: 'Monitored sources, last successful checks, failures, coverage and known gaps.', path: 'sources/', active: 'sources' }, fresh, sourcesPage(site, runs, status.rateLimit ?? {}, freshnessSources, status.lastRun?.finishedAt ?? null)));
  write('404.html', page({ title: 'Page not found', description: 'Page not found.', path: '404.html', active: null }, fresh, notFoundPage()));

  // Assets.
  const assets = join(outDir, 'assets');
  mkdirSync(join(assets, 'fonts'), { recursive: true });
  copyFileSync(join(ROOT, 'src/site/styles.css'), join(assets, 'styles.css'));
  copyFileSync(join(ROOT, 'src/site/icon.svg'), join(assets, 'icon.svg'));
  const fonts: [string, string][] = [
    ['@fontsource/geist-sans/files/geist-sans-latin-400-normal.woff2', 'sans-400.woff2'],
    ['@fontsource/geist-sans/files/geist-sans-latin-500-normal.woff2', 'sans-500.woff2'],
    ['@fontsource/geist-sans/files/geist-sans-latin-600-normal.woff2', 'sans-600.woff2'],
    ['@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff2', 'mono-400.woff2'],
    ['@fontsource/geist-mono/files/geist-mono-latin-500-normal.woff2', 'mono-500.woff2'],
  ];
  for (const [src, dest] of fonts) copyFileSync(join(ROOT, 'node_modules', src), join(assets, 'fonts', dest));
  await esbuild({
    entryPoints: [join(ROOT, 'src/site/client/app.ts')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2020'],
    outfile: join(assets, 'app.js'),
    logLevel: 'warning',
    legalComments: 'none',
  });

  // Public data (read-only JSON API).
  mkdirSync(join(outDir, 'data'), { recursive: true });
  if (site.compatibility) writeFileSync(join(outDir, 'data', 'wallet-actions.json'), JSON.stringify(walletActionData(site)));
  if (site.compatibility) writeFileSync(join(outDir, 'data', 'compatibility.json'), JSON.stringify({
    generatedAt: site.generatedAt, rulesVersion: site.rulesVersion, ...site.compatibility,
  }));
  writeFileSync(join(outDir, 'data', 'site.json'), JSON.stringify(site));
  writeFileSync(join(outDir, 'data', 'events.json'), JSON.stringify(events));
  writeFileSync(join(outDir, 'data', 'corrections.json'), JSON.stringify({ rulesVersion: site.rulesVersion ?? null, withdrawn: RETRACTED_EVENTS }));
  writeFileSync(join(outDir, 'data', 'status.json'), JSON.stringify({ generatedAt: site.generatedAt, lastRun: status.lastRun ?? null, sources: status.sources, rateLimit: status.rateLimit ?? {} }));
  writeFileSync(join(outDir, 'data', 'runs.json'), JSON.stringify(runs.slice(0, 100)));
  writeFileSync(join(assets, 'search.json'), JSON.stringify(searchIndex(site, notes, { feature: featureHref, work: itemHref, page: (p) => u(p) })));
  writeFileSync(join(outDir, '.nojekyll'), '');
  writeFileSync(join(outDir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  return { pages, outDir };
}

/** Migration for sites derived before renderInputs was stored atomically in site.json. */
function legacyRenderInputs(site: SiteData): NonNullable<SiteData['renderInputs']> {
  const github = readJson<SourceEnvelope<GithubItemsData> | null>(dataPath('sources', 'github-items.json'), null);
  const changelogs = readJson<SourceEnvelope<ChangelogsData> | null>(dataPath('sources', 'brave-changelogs.json'), null);
  for (const env of [github, changelogs]) {
    if (!env) continue;
    const readAt = typeof env.retrievedAt === 'string' ? Date.parse(env.retrievedAt) : NaN;
    const derivedAt = Date.parse(site.generatedAt);
    if (!Number.isFinite(readAt) || !Number.isFinite(derivedAt) || readAt > derivedAt) {
      throw new Error(`Cannot build legacy derived data with incompatible source ${env.sourceId}; a successful derivation is required.`);
    }
  }
  return {
    timelines: Object.fromEntries(Object.entries(github?.data.items ?? {}).map(([id, item]) => [id, item.timeline])),
    changelogs: { evidence: changelogs?.data.evidence ?? [], files: changelogs?.data.files ?? [] },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  buildSite()
    .then((r) => console.log(`built ${r.pages} pages into ${r.outDir}`))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

export { existsSync, readFileSync };
