import { networkSection } from './network.ts';
import { networkRoles } from '../../ingest/sources/deps.ts';
import { desktopTargets } from '../../lib/desktop-targets.ts';
import { RETRACTED_EVENTS, IOS_DRAFT_RETRACTION, MELD_RETRACTIONS } from '../../../config/retractions.ts';
import { FRESHNESS } from '../../../config/tracker.ts';
import { sanitizeCommunityTopics } from '../../lib/community-privacy.ts';
import type { SiteData } from '../../derive/index.ts';
import type { RunRecord, SourceStatus } from '../../lib/types.ts';
import { completeUnknownText, keptDataStale, statusJudgedAt } from '../client/logic.ts';
import { ext, glyph, html, itemHref, shortRef, time, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { upstreamAnchor, crateVersions, gate3Facts, presentSite, scheduledCadence, sharePct, studyView, watchAdoption } from '../view.ts';
import { gate3Clause } from './home.ts';

// ---------------------------------------------------------------------------
// Upstream
// ---------------------------------------------------------------------------

export function upstreamPage(d: SiteData): SafeHtml {
  const up = d.upstream;
  const roles = up.explorers ? { sync: up.endpoints, explorers: up.explorers, unknown: up.unclassifiedUrls ?? [] } : networkRoles(up.endpoints);
  const urls = (values: string[]) => values.length ? values.map((value, i) => html`${i ? ', ' : ''}<code>${value}</code>`) : 'unknown';
  const braveCols = up.crates[0] ? Object.keys(up.crates[0].brave) : [];
  const buildTag = (key: string) => key.split(' (')[0];
  // Version pointers can be newer than the dependency checks. Keep those choices
  // explicit instead of silently substituting another build of the same channel.
  const builds = new Map<string, { key?: string; platforms: string[]; targets: string[] }>();
  for (const key of braveCols) builds.set(buildTag(key), { key, platforms: [], targets: [] });
  const build = (tag: string) => {
    if (!builds.has(tag)) builds.set(tag, { platforms: [], targets: [] });
    return builds.get(tag)!;
  };
  for (const c of d.channels) {
    build(c.tag ?? 'v' + c.version).platforms.push(`${c.platform}/${c.channel}`);
    for (const t of desktopTargets(c)) build('v' + t.version).targets.push(`${c.channel}/${t.os}`);
  }
  const buildLabel = (key: string) => {
    const targets = builds.get(buildTag(key))?.targets ?? [];
    const channels = [...new Set(targets.map(t => 'desktop/' + t.split('/')[0]))];
    return [key, ...channels.filter(c => !key.includes(c))].join(' · ');
  };
  const zips = Object.values(up.zips).sort((a, b) => a.num.localeCompare(b.num));
  const rels = up.releases.filter((r) => r.source !== 'crates.io' || ['orchard', 'zcash_primitives', 'zcash_protocol', 'zcash_client_backend', 'zcash_note_encryption', 'shardtree'].includes(r.project)).slice(0, 40);
  return html`
<div class="page-head">
  <h1>Upstream</h1>
  <p class="lede">Network changes, software releases and the public evidence for what Brave builds. An upstream release alone cannot establish wallet support.</p>
</div>

${networkSection(up, d.generatedAt)}
${readinessSection(d)}

<section class="block" aria-labelledby="deps-h">
  <h2 id="deps-h">Rust crates: Brave’s resolved versions vs upstream</h2>
  <p class="muted">Brave’s versions come from <code>third_party/rust/chromium_crates_io/Cargo.lock</code> at each channel build’s brave-core tag and at master. When Brave’s Zcash crate links several versions of a crate, each is listed, highest first; “possible” marks a version the dependency graph could neither confirm nor rule out. “Path” means the crate is built from Brave’s own fork of librustzcash rather than crates.io, so version labels inside the fork are nominal.</p>
  ${braveCols.length ? html`<div class="f-field deps-build" hidden>
    <label for="dependency-build">Compare upstream with</label>
    <select id="dependency-build">
      ${[...builds].map(([tag, b]) => html`<option value="${tag}" data-platforms="${b.platforms.join(' ')}" data-targets="${b.targets.join(' ')}">Brave ${buildLabel(b.key ?? tag)}${b.key ? '' : ' · no dependency reading'}</option>`)}
      <option value="">All checked builds</option>
    </select>
    <span class="warn-text" id="dependency-unavailable" role="status" hidden>This snapshot has no dependency reading for that build. Choose another build to compare.</span>
  </div>` : ''}
  <div class="table-scroll" tabindex="0" role="region" aria-label="Dependency versions, scrollable">
  <table class="deps stack"><thead><tr><th scope="col">Crate</th><th scope="col">Impact</th>${braveCols.map((c) => html`<th scope="col" data-build-tag="${buildTag(c)}">Brave ${buildLabel(c)}</th>`)}<th scope="col">Upstream stable</th><th scope="col">Upstream newest</th><th scope="col">Adoption on master</th></tr></thead>
  <tbody>${up.crates.map((c) => html`<tr>
    <th id="${upstreamAnchor('crate', c.crate)}" scope="row">${ext(c.url, c.crate)}<span class="sub">${c.why}</span>${c.retainedSince ? html`<span class="retained">Upstream data retained since ${time(c.retainedSince, { withTime: true })}</span>` : ''}</th>
    <td data-label="Impact"><span class="impact impact-${c.impact}">${c.impact}</span></td>
    ${braveCols.map((k) => html`<td class="mono" data-build-tag="${buildTag(k)}" data-label="Brave ${buildLabel(k)}">${crateCell(c.brave[k])}</td>`)}
    <td class="mono" data-label="Upstream stable">${c.upstreamStable ?? '?'}</td><td class="mono" data-label="Upstream newest">${c.upstreamNewest ?? '?'}</td><td data-label="Adoption on master">${c.adoption}</td>
  </tr>`)}</tbody></table>
  </div>
  ${up.dependencyCoverage ? html`<details>
    <summary>${up.dependencyCoverage.outsideWatchlist.length} other dependency names outside the crate watchlist</summary>
    <p class="muted">The ${ext(up.dependencyCoverage.lockfile, 'checked master lockfile')} links these packages to Brave’s Zcash crate. They have no dedicated release or package advisory checks here. A dependency path alone cannot establish runtime use.</p>
    <p class="mono-sm">${up.dependencyCoverage.outsideWatchlist.join(', ') || 'None'}</p>
  </details>` : html`<p class="fine">This is a curated watchlist. A complete count of other reachable dependencies is unavailable for this snapshot.</p>`}
  ${up.forkPin ? html`<p id="librustzcash"><strong>librustzcash fork:</strong> brave-core pins ${ext(`https://github.com/${up.forkPin.repo}/commit/${up.forkPin.sha}`, `${up.forkPin.repo}@${up.forkPin.sha.slice(0, 10)}`)}${up.forkPin.comment ? html` (<code>${up.forkPin.comment}</code>)` : ''}.${up.fork ? html` Compared with zcash/librustzcash <code>main</code>: ${up.fork.aheadBy ?? '?'} commits ahead, ${up.fork.behindBy ?? '?'} behind; merge base ${up.fork.mergeBase ? html`<span class="mono">${up.fork.mergeBase.slice(0, 10)}</span> (${time(up.fork.mergeBaseDate)})` : 'unknown'}. ${ext(up.fork.compareUrl, 'Compare on GitHub')}` : ''}</p>` : ''}
</section>

<section class="block" aria-labelledby="adv-h">
  <h2 id="adv-h">Security advisories</h2>
  <p class="muted">From the GitHub Advisory Database (by package) and RustSec. Version checks use Brave’s resolved dependencies at master and the listed builds. A match by version or method name alone cannot establish exposure. ${up.rpcSource ? ext(up.rpcSource, 'Checked client RPC source') : ''}</p>
  ${up.advisories.length ? html`<ul class="advisories">${up.advisories.map((a) => html`<li id="${upstreamAnchor('advisory', a.id)}" class="adv ${a.affected === true ? 'adv-hit' : a.affected === false ? 'adv-clear' : 'adv-unknown'}">
    <h3>${ext(a.url, a.id)} ${a.aliases.length ? html`<span class="muted">${a.aliases.join(', ')}</span>` : ''} ${a.severity ? html`<span class="sev sev-${a.severity}">${a.severity}</span>` : ''}</h3>
    <p>${a.summary}</p>
    <p><strong>Brave:</strong> ${a.verdict}</p>
    <details><summary>Ranges and checks</summary><ul>${[...a.vulnerableRanges.map((r) => `Vulnerable: ${r}`), ...a.patched.map((p) => `Patched: ${p}`), ...a.verdictDetails].map((x) => html`<li class="mono-sm">${x}</li>`)}</ul><p class="muted">Published ${time(a.publishedAt)}${a.withdrawnAt ? html` · withdrawn ${time(a.withdrawnAt)}` : ''}</p></details>
  </li>`)}</ul>` : html`<p class="muted">No advisories found for the monitored packages.</p>`}
</section>

<section class="block" aria-labelledby="proto-h">
  <h2 id="proto-h">Light-client protocol and servers</h2>
  <p>Brave Wallet syncs Zcash through the <code>CompactTxStreamer</code> gRPC protocol. The mainnet proxy’s server software and version are not public. ${up.networkSource ? ext(up.networkSource, 'Checked network configuration') : ''}</p>
  <p><strong>Sync endpoints</strong> ${urls(roles.sync)}</p>
  <p><strong>Transaction explorers</strong> ${urls(roles.explorers)}</p>
  ${roles.unknown.length ? html`<p><strong>Unclassified network URLs</strong> ${urls(roles.unknown)}</p>` : ''}
  <ul class="plain">${up.releaseRepos.map((r) => html`<li id="${upstreamAnchor('server', r.name)}">${ext(`https://github.com/${r.repo}`, r.name)} <span class="impact impact-${r.impact}">${r.impact}</span> — ${r.why}</li>`)}</ul>
</section>

<section class="block" aria-labelledby="zip-h">
  <h2 id="zip-h">Protocol specifications (ZIPs)</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="ZIPs, scrollable">
  <table class="zips stack"><thead><tr><th scope="col">ZIP</th><th scope="col">Title</th><th scope="col">Status</th><th scope="col">Last change</th></tr></thead><tbody>
  ${zips.map((z) => html`<tr id="${upstreamAnchor('zip', z.num)}"><th scope="row">${ext(z.url, `ZIP ${Number(z.num)}`)}${z.missing ? html`<span class="retained">${z.status || z.title ? 'Last known values' : 'Document unavailable'}</span>` : ''}</th><td data-label="Title">${z.title ?? '?'}</td><td data-label="Status">${z.status ?? '?'}</td><td data-label="Last change">${z.lastCommitUrl ? ext(z.lastCommitUrl, z.lastCommitMessage ?? 'commit') : '—'} <span class="muted">${time(z.lastCommitAt)}</span></td></tr>`)}
  </tbody></table></div>
</section>

<section class="block" aria-labelledby="rel-h">
  <h2 id="rel-h">Recent upstream releases</h2>
  <ul class="rel-list">${rels.map((r) => html`<li><span class="mono">${r.project} ${r.version}</span>${r.prerelease ? html` <span class="muted">(pre-release)</span>` : ''} ${ext(r.url, r.source === 'crates.io' ? 'crates.io' : 'release')} <span class="muted">${time(r.publishedAt)}</span></li>`)}</ul>
</section>

<section class="block" aria-labelledby="watch-h">
  <h2 id="watch-h">Watch topics</h2>
  <p class="muted">Research and proposals that could matter to Brave Wallet later. They are tracked as upstream work unless Brave’s own source shows adoption. Performance figures belong to their publishers and were not measured in Brave Wallet.</p>
  <ul class="watch">${up.watch.filter(w => w.id !== 'watch-zkdragon').map((w) => {
    const a = watchAdoption(w.braveAdoption);
    return html`<li class="watch-item" data-adoption="${a.state}">
    <h3>${ext(w.url, w.title)}</h3>
    <p>${w.summary}</p>
    <p class="muted">${w.attribution}${w.updatedAt ? html` Last activity ${time(w.updatedAt)}.` : ''}</p>
    <p class="watch-adoption">${glyph(a.glyph)}<strong>Brave adoption:</strong> ${a.label} — ${w.braveEvidence.join(' ')}</p>
  </li>`;
  })}</ul>
</section>
`;
}

/** Every version linked at one build, highest first, possible ones marked (R3-SITE-LINKED). */
function crateCell(v: SiteData['upstream']['crates'][number]['brave'][string]): SafeHtml {
  const versions = crateVersions(v);
  if (!v || !versions.length) return html`—`;
  const path = v.source === 'path' ? html` <span class="tag-path" title="Built from Brave’s librustzcash fork">path</span>` : '';
  // `source` describes `version` (the headline version), so the fork tag goes on that entry only, never on another
  // linked or possible version whose source is not recorded.
  return html`<ul class="cvs">${versions.map((x) => html`<li class="cv${x.possible ? ' cv-possible' : ''}">${x.version}${x.possible ? html` <span class="tag-possible" title="The dependency graph could not tell whether Brave’s Zcash crate links this version">possible</span>` : ''}${x.version === v.version ? path : ''}</li>`)}</ul>`;
}

/** A field-trial study: its filters, its Zcash outcome by cohort with shares, and where it applies (R-SITE-STUDIES). */
function studyItem(st: NonNullable<SiteData['upstream']['services']>['studies'][number]): SafeHtml {
  const v = studyView(st);
  const unknown = st.appliesUnknown ?? [];
  const applies = st.appliesTo.map((a) => `${a.build} ${a.applies ? 'yes' : 'no'}`);
  // The cohort list is shown whenever it adds something: several cohorts, a mixed or conflicting setting, or a forcing
  // feature (which the one-sentence outcome does not carry).
  const listed = v.cohorts.length > 1 || (v.cohorts.length === 1 && (v.mixed.length > 0 || v.cohorts[0].forcing.length > 0));
  return html`<li class="study">${ext(st.url, st.name)}: ${listed ? v.headline : v.outcome}
    ${listed ? html`<ul class="cohorts">${v.cohorts.map((c) => html`<li><strong>${c.name}</strong> (${sharePct(c.share)} of the study’s clients): ${c.settings.length ? html`${c.settings.map((x, i) => html`${i ? ', ' : ''}<code>${x}</code>`)}` : 'sets nothing, so the compiled-in defaults apply'}${c.forcing.length ? html` <span class="muted">(clients started with ${c.forcing.join(' or ')} are forced into this cohort)</span>` : ''}</li>`)}</ul>` : ''}
    ${v.notEnrolled.length ? html`<span class="muted study-meta">Cohorts with weight 0 (no clients assigned by weight): ${v.notEnrolled.join(', ')}.</span>` : ''}
    <span class="muted study-meta">versions ${st.minVersion ?? 'any'} – ${st.maxVersion ?? 'any'}; ${st.platforms.join(', ') || 'all platforms'}; ${st.channels.join(', ') || 'all channels'}. Applies to current builds: ${applies.join('; ') || (unknown.length ? 'none determined' : 'unknown')}${unknown.length ? html`; unknown for ${unknown.map((a, i) => html`${i ? '; ' : ''}${a.build} (${a.reason})`)}` : ''}.${st.conditions?.length ? html` Also limited by client conditions that public data cannot decide: ${st.conditions.join('; ')}.` : ''}</span></li>`;
}

function readinessSection(d: SiteData): SafeHtml {
  const sv = d.upstream.services;
  return html`<section class="block" aria-labelledby="ready-h">
  <h2 id="ready-h">Server-side switches</h2>
  <div class="facet-grid">
    ${sv?.gate3 ? html`<section class="facet" aria-labelledby="g3-h"><h3 id="g3-h">ZEC swaps and bridges (gate3 backend)</h3>
      <p class="big">${gate3Facts(sv.gate3.zcashDisabled).big}</p>
      <p>${ext(sv.gate3.url, `app/api/swap/constants.py @ ${sv.gate3.commitSha.slice(0, 8)}`)}: ${gate3Clause(gate3Facts(sv.gate3.zcashDisabled).state)}.</p>
      <p class="muted">This is the public repository of Brave’s swap backend. The deployed service could differ; deployment timing is not public. It applies to every platform and browser version.</p>
    </section>` : ''}
    ${sv ? html`<section class="facet" aria-labelledby="st-h"><h3 id="st-h">Field-trial studies touching Zcash (brave-variations)</h3>
      ${sv.studies.length ? html`<ul class="plain studies">${sv.studies.map((st) => studyItem(st))}</ul>` : html`<p class="muted">No study currently sets Zcash features or parameters.</p>`}
      <p class="muted">Studies override compiled-in defaults at runtime when their filters match a build. ${sv.studiesCommit ? html`Read at ${ext(`https://github.com/brave/brave-variations/tree/${sv.studiesCommit}/studies`, sv.studiesCommit.slice(0, 8))}.` : ''}</p>
    </section>` : ''}
  </div>
</section>`;
}

// ---------------------------------------------------------------------------
// Community reports
// ---------------------------------------------------------------------------

export function reportsPage(d: SiteData): SafeHtml {
  const topics = sanitizeCommunityTopics(d.community);
  return html`
<div class="page-head">
  <h1>Community reports</h1>
  <p class="lede">Zcash-related threads from the public Brave Community forum. These include questions and <strong>reported behavior</strong>. A discussion alone cannot confirm a defect.</p>
  <p class="muted">Search terms include “zcash”, “zec” and “ironwood”. Matches can come from replies. Post text stays on the forum. Open a thread for context. A closed thread can still describe an unresolved issue.</p>
</div>
<form class="filters" id="report-filters" role="search" aria-label="Filter community reports">
  <div class="f-field f-grow"><label for="rq">Search reports</label><input id="rq" type="search" placeholder="Filter by text" autocomplete="off"></div>
  <div class="f-field"><label for="rlink">GitHub link</label><select id="rlink"><option value="">All threads</option><option value="linked">Links a tracked issue</option><option value="unlinked">No tracked issue</option></select></div>
</form>
<p class="result-count" id="report-count" aria-live="polite">${topics.length} threads</p>
<ol class="reports" id="report-list">
${topics.map((t) => html`<li class="report" data-linked="${t.linkedTracked.length ? 'linked' : 'unlinked'}" data-text="${`${t.title} ${t.excerpt} ${t.tags.join(' ')}`.toLowerCase()}">
  <h2>${ext(t.url, t.title)}</h2>
  <p class="muted">${t.categoryName ?? `category ${t.categoryId}`} · opened ${time(t.createdAt)} · last post ${time(t.lastPostedAt)} · ${t.postsCount} posts${t.closed ? ' · closed' : ''}${t.hasAcceptedAnswer ? ' · has accepted answer' : ''}${t.tags.length ? ` · tags: ${t.tags.join(', ')}` : ''}</p>
  ${t.excerpt ? html`<p class="fine">Matched term · ${t.excerpt}</p>` : ''}
  ${t.linkedTracked.length ? html`<p>Linked GitHub work: ${t.linkedTracked.map((id, i) => html`${i ? ', ' : ''}<a href="${itemHref(groupFor(d, id))}">${shortRef(id)}</a>`)}</p>` : t.githubRefs.length ? html`<p class="muted">Links GitHub items that are not Zcash-tracked: ${t.githubRefs.map(shortRef).join(', ')}</p>` : ''}
</li>`)}
</ol>
<p class="empty" id="report-empty" hidden>No threads match. Clear the search to see all reports.</p>
`;
}

function groupFor(d: SiteData, id: string): string {
  const g = d.groups.find((x) => x.lead === id || x.members.masterPrs.includes(id) || x.members.uplifts.includes(id) || x.members.duplicates.includes(id));
  return g ? g.id : id;
}

// ---------------------------------------------------------------------------
// Sources, freshness, coverage, meanings
// ---------------------------------------------------------------------------

/**
 * One source's status cell, readable without the client script: the outcome, a "stale" flag when its kept data has not
 * been refreshed for longer than the staleness window (same rule as the header), and the age line (absolute times
 * here; the client replaces it with relative ages from the same rule, see sourceAgeLine).
 */
function sourceStatusCell(s: SourceStatus, at: number): SafeHtml {
  const label = s.lastOutcome === 'ok' ? 'OK' : s.lastOutcome === 'partial' ? 'Partial' : s.lastOutcome === 'failed' ? 'Failed' : s.lastOutcome === 'skipped' ? 'Skipped' : 'Never run';
  const stale = keptDataStale(s, at, FRESHNESS.staleAfterMinutes);
  const complete = s.lastCompleteAt ? html`complete data from ${time(s.lastCompleteAt, { withTime: true })}` : completeUnknownText(s.lastCompleteAt);
  const age = stale
    ? html`stale: kept data not refreshed since ${time(s.staleSince, { withTime: true })} · ${complete}`
    : s.lastOutcome === 'partial' ? html`partial · ${complete}` : '';
  // The row keeps its own attributes (data-last-success, data-outcome); the other inputs of the age rule are on the
  // age line itself. A status written before lastCompleteAt was recorded has no data-last-complete attribute, so the
  // client keeps that time unknown rather than "none" (see completeUnknownText).
  const lastComplete = s.lastCompleteAt === undefined ? '' : html` data-last-complete="${s.lastCompleteAt ?? ''}"`;
  return html`<div class="src-cell"><span class="src-state src-${s.lastOutcome ?? 'never'}">${label}</span>${stale ? html` <span class="src-flag">Stale</span>` : ''}<span class="src-age"${lastComplete} data-stale-since="${s.staleSince ?? ''}">${age}</span></div>`;
}

/** The configured refresh interval, and how far apart scheduled runs actually started. */
function cadenceText(everyMinutes: number, c: ReturnType<typeof scheduledCadence>): string {
  const h = (x: number) => (Math.round(x * 10) / 10).toString();
  const planned = `Refreshes are scheduled every ${h(everyMinutes / 60)} hours`;
  if (!c) return `${planned}; GitHub Actions can start scheduled runs late or skip them.`;
  const late = c.medianHours > (everyMinutes / 60) * 1.5;
  return `${planned}${late ? ', but GitHub Actions starts scheduled runs late or skips them' : ''}: the last ${c.runs} scheduled runs started ${h(c.minHours)}–${h(c.maxHours)} hours apart (median ${h(c.medianHours)}).`;
}

export function sourcesPage(data: SiteData, runs: RunRecord[], rate: Record<string, { remaining: number | null; limit: number | null; resetAt: string | null }>, statusSources?: SourceStatus[], lastRunAt?: string | null): SafeHtml {
  const d = presentSite(data);
  const c = d.coverage.counts;
  const unresolved = Object.entries(d.githubVerification?.unresolved ?? {}).sort(([, a], [, b]) => a.missingSince.localeCompare(b.missingSince));
  // status.json is the latest record of each source (the header reads it too); the derived copy is the fallback.
  const sources = statusSources?.length ? [...statusSources].sort((a, b) => a.name.localeCompare(b.name)) : d.sources;
  // Judged at the same time as the header's stale count (see headerStaleSources), so the two always agree.
  const at = statusJudgedAt(d.generatedAt, lastRunAt);
  return html`
<div class="page-head">
  <h1>Sources &amp; freshness</h1>
  <p class="lede">What this tracker reads, when each source last succeeded, what failed, and what it cannot see. When a source fails, its last good data is kept and marked with its age here; a failed refresh is never shown as “nothing changed”.</p>
</div>

<section class="block" aria-labelledby="src-h">
  <h2 id="src-h">Monitored sources</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="Sources, scrollable">
  <table class="sources stack"><thead><tr><th scope="col">Source</th><th scope="col">Status</th><th scope="col">Last success</th><th scope="col">Last attempt</th><th scope="col">Items</th><th scope="col">Notes</th></tr></thead><tbody>
  ${sources.map((s) => html`<tr class="src" data-last-success="${s.lastSuccessAt ?? ''}" data-outcome="${s.lastOutcome ?? 'never'}">
    <th scope="row">${ext(s.url, s.name)}</th>
    <td data-label="Status">${sourceStatusCell(s, at)}</td>
    <td data-label="Last success">${s.lastCompleteAt && s.lastCompleteAt !== s.lastSuccessAt ? html`<div class="src-cell">${time(s.lastSuccessAt, { rel: true, withTime: true })}<span class="sub">last complete ${time(s.lastCompleteAt, { rel: true, withTime: true })}</span></div>` : time(s.lastSuccessAt, { rel: true, withTime: true })}</td>
    <td data-label="Last attempt">${time(s.lastAttemptAt, { rel: true, withTime: true })}</td>
    <td data-label="Items" class="mono">${s.itemCount ?? '—'}</td>
    <td data-label="Notes">${s.lastError ? html`<p class="err">${s.lastError}${s.consecutiveFailures > 1 ? ` (${s.consecutiveFailures} consecutive failures)` : ''}</p>` : ''}${s.limitations.length ? html`<details><summary>${s.limitations.length} limitation${s.limitations.length > 1 ? 's' : ''}</summary><ul>${s.limitations.map((l) => html`<li>${l}</li>`)}</ul></details>` : ''}</td>
  </tr>`)}
  </tbody></table></div>
  <p class="muted">A source counts as stale when its last success is more than ${FRESHNESS.staleAfterMinutes / 60} hours old, or when a refresh had to keep data it should have updated for longer than that (“Stale”; the rest of its data was read). “Partial” means some reads failed and their last good values were kept; the age of its last complete collection is shown. ${cadenceText(d.site.refreshEveryMinutes, scheduledCadence(runs))} Ages above are computed in your browser from the stored timestamps.</p>
</section>

${unresolved.length ? html`<section class="block" aria-labelledby="pending-h">
  <h2 id="pending-h">Incomplete GitHub checks (${unresolved.length})</h2>
  <p>These records could not be fully verified in the displayed snapshot. Previously known facts may have changed.</p>
  <ul class="plain">${unresolved.map(([id, record]) => html`<li>${ext('https://github.com/' + id.replace('#', '/issues/'), shortRef(id))}
    · ${record.outcome} · unresolved since ${time(record.missingSince, { withTime: true })}
    · last fully verified ${record.lastVerifiedAt ? time(record.lastVerifiedAt, { withTime: true }) : 'unknown'}</li>`)}</ul>
</section>` : ''}

<section class="block" aria-labelledby="runs-h">
  <h2 id="runs-h">Recent refresh runs</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="Refresh runs, scrollable">
  <table class="runs stack"><thead><tr><th scope="col">Started</th><th scope="col">Trigger</th><th scope="col">Outcome</th><th scope="col">Requests</th><th scope="col">New events</th><th scope="col">Failed sources</th></tr></thead><tbody>
  ${runs.slice(0, 25).map((r) => html`<tr><td data-label="Started">${time(r.startedAt, { withTime: true })}</td><td data-label="Trigger">${r.trigger}</td><td data-label="Outcome">${r.outcome}</td><td data-label="Requests" class="mono">${r.requests}</td><td data-label="New events" class="mono">${r.events}</td><td data-label="Failed sources">${Object.entries(r.sources).filter(([, o]) => o === 'failed').map(([k]) => k).join(', ') || '—'}</td></tr>`)}
  </tbody></table></div>
  ${Object.keys(rate).length ? html`<p class="muted">GitHub API budget at the end of the last run: ${Object.entries(rate).map(([k, v]) => `${k} ${v.remaining ?? '?'}/${v.limit ?? '?'}`).join(' · ')}.</p>` : ''}
</section>

<section class="block" aria-labelledby="cov-h">
  <h2 id="cov-h">Coverage</h2>
  <ul class="stats">
    <li><span class="mono">${c.trackedItems}</span> GitHub items tracked (<span class="mono">${c.issues}</span> issues, <span class="mono">${c.prs}</span> pull requests, of which <span class="mono">${c.upliftPrs}</span> uplifts)</li>
    <li><span class="mono">${c.groups}</span> work groups after consolidating fixes, uplifts and duplicates</li>
    <li><span class="mono">${c.direct}</span> items identify Zcash in a title, label or specific source path, or touch Zcash code. <span class="mono">${c.mention ?? 0}</span> mention Zcash only in their description (wallet context required); <span class="mono">${c.linked}</span> are included through relationships</li>
    <li><span class="mono">${c.byLabel}</span> found by label, <span class="mono">${c.bySearch}</span> by keyword search, <span class="mono">${c.byPath}</span> by Zcash code paths, <span class="mono">${c.byLinkOnly}</span> only through relationships</li>
    <li><span class="mono">${c.notLabeled}</span> directly relevant brave-browser issues do not carry the <code>feature/web3/wallet/zcash</code> label</li>
    <li><span class="mono">${c.excluded}</span> excluded hits including release metadata, incidental mentions and insufficient evidence of relevance</li>
    <li><span class="mono">${c.changelogEntries}</span> changelog lines captured as release evidence (<span class="mono">${d.evidenceCount}</span> archived records, <span class="mono">${d.evidenceGone}</span> no longer present upstream)</li>
    <li><span class="mono">${c.communityTopics}</span> community threads, <span class="mono">${c.docs}</span> official pages, <span class="mono">${c.advisories}</span> advisories</li>
  </ul>
  <h3>How items are discovered</h3>
  <ul class="plain">
    <li>Labels: ${Object.entries(d.coverage.discovery.labels).map(([repo, ls]) => html`<code>${repo}</code>: ${ls.map((l) => html`<code>${l}</code> `)}`)}</li>
    <li>Searches: ${d.coverage.discovery.searches.map((s, i) => html`${i ? ', ' : ''}<code>${s.repo.replace('brave/', '')}: ${s.q}</code>`)}</li>
    <li>Code paths (brave-core commit history): ${d.coverage.discovery.codePaths.map((p) => html`<code>${p}</code> `)}</li>
    <li>Relationships: closing references, “Resolves” lines, sub-issues, duplicates, root-issue lists and uplift PRs of the items above. A branch name alone identifies a possible relationship.</li>
  </ul>
  <h3>Known gaps</h3>
  <ul class="gaps">${d.coverage.gaps.map((g) => html`<li>${g}</li>`)}</ul>
  ${d.coverage.limitations.length ? html`<h3>Limitations reported by the last run</h3><ul class="plain">${d.coverage.limitations.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
  ${d.coverage.excluded.length ? html`<details><summary>Excluded search hits (${d.coverage.excluded.length})</summary><ul class="plain">${d.coverage.excluded.map((x) => html`<li>${ext(`https://github.com/${x.id.replace('#', '/issues/')}`, shortRef(x.id))} — ${x.reason}</li>`)}</ul></details>` : ''}
</section>

<section class="block" aria-labelledby="corrections-h" id="corrections">
  <h2 id="corrections-h">Corrections to the tracker</h2>
  <p>These corrections concern the way the tracker interpreted its sources. They do not represent new Brave releases.</p>
  <ul class="plain">
    <li><strong>Buying ZEC.</strong> ${RETRACTED_EVENTS[MELD_RETRACTIONS[0]]}
      ${ext('https://github.com/brave/brave-core/blob/v1.101.63/components/brave_wallet/browser/brave_wallet_constants.h#L114-L130', 'Chain mapping')}
      · ${ext('https://github.com/brave/brave-core/blob/v1.101.63/components/brave_wallet/browser/meld_integration_response_parser.cc#L47-L71', 'Parser')}</li>
    <li><strong>Release evidence.</strong> ${RETRACTED_EVENTS[IOS_DRAFT_RETRACTION]}
      ${ext('https://github.com/brave/brave-browser/blob/d8863632e25fa7fcc43624e8d35eab5628bfad23/CHANGELOG_iOS.md#L67-L71', 'Final release notes')}
      · A formatting change also produced two records of the ${ext('https://github.com/brave/brave-browser/blob/23d9de6dbaa115d4d77d400dd56277da48895fca/CHANGELOG_DESKTOP.md#L556', 'same Desktop deshielding line')}.</li>
    <li><strong>Server advisories.</strong> Earlier descriptions incorrectly ruled out method overlap. Actual backend exposure remains unknown.
      ${ext('https://github.com/zingolabs/zaino/security/advisories/GHSA-j3f2-h3wv-wfr9', 'SendTransaction')}
      · ${ext('https://github.com/zingolabs/zaino/security/advisories/GHSA-h268-r3v6-jqj6', 'Tree state methods')}</li>
  </ul>
  <p><a href="${u('data/corrections.json')}">Withdrawn event IDs and reasons (JSON)</a></p>
</section>

<section class="block" id="meanings" aria-labelledby="mean-h">
  <h2 id="mean-h">What the statuses mean</h2>
  <h3>Work stages</h3>
  <dl class="meanings">${d.stages.map((s) => html`<div><dt>${s.label}</dt><dd>${s.help}</dd></div>`)}</dl>
  <h3>Capability cells</h3>
  <dl class="meanings">${d.cellLegend.map((s) => html`<div><dt>${s.label}</dt><dd>${s.help}</dd></div>`)}</dl>
  <h3>Separate facts, never merged</h3>
  <ul class="plain">
    <li><strong>Issue state</strong> is what GitHub says about the issue. “Closed as not planned” or “duplicate” never means shipped.</li>
    <li><strong>PR state</strong>: a merged PR is in brave-core master or a release branch, not automatically in any build.</li>
    <li><strong>Build presence</strong>: the merged commit is an ancestor of a published build’s tag. It does not prove a platform exposes the feature.</li>
    <li><strong>Release notes</strong> are per platform and cover Stable only.</li>
    <li><strong>Validation</strong>: Brave’s QA labels are per OS (e.g. QA Pass-Win64 covers Windows only).</li>
    <li><strong>Milestones</strong> are targets set by Brave and are renamed as branches move channels; they are not promises.</li>
  </ul>
</section>
`;
}

export function notFoundPage(): SafeHtml {
  return html`<div class="page-head"><h1>Page not found</h1><p class="lede">That address is not part of this tracker. Items are listed under <a href="${u('work/')}">Tracked work</a>; every page is also reachable from the navigation above.</p></div>`;
}
