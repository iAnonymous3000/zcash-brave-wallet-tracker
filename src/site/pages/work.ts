import { desktopTargets } from '../../lib/desktop-targets.ts';
import type { SiteData, SiteGroup } from '../../derive/index.ts';
import { titlesOverlap } from '../../derive/relations.ts';
import type { ChangeEvent, CommunityTopic, Platform, TimelineEntry, WorkItem } from '../../lib/types.ts';
import { CHANNEL_NAME, PLATFORM_NAME, chip, ext, ghLink, glyph, html, itemHref, raw, shortRef, stageBadge, time, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { notesIssueClause } from '../../ingest/sources/changelogs.ts';
import { fixFacts, gate3Facts, presentStages, stageView } from '../view.ts';
import { eventCard } from './changes.ts';
import { gate3Clause } from './home.ts';
import { sanitizeCommunityTopics } from '../../lib/community-privacy.ts';

const KIND_LABEL: Record<string, string> = { bug: 'Bug', feature: 'Feature', proposal: 'Proposal', task: 'Task', issue: 'Issue', pr: 'Pull request' };

/**
 * A group's stage as glyph + label (see stageView). Unknown build presence of a merged fix gets the
 * "not verified" glyph instead of the build glyph, so neither the label nor the shape implies absence.
 */
export function groupStageBadge(g: Pick<SiteGroup, 'status'>, title?: string): SafeHtml {
  const s = stageView(g);
  if (!s.unknown) return stageBadge(s.stage, s.label, title);
  return html`<span class="stage st-merged" ${title ? html`title="${title}"` : ''}>${glyph('not-verified')}${s.label}</span>`;
}

function prState(it: Pick<WorkItem, "state" | "mergedAt" | "isDraft">): string {
  if (it.state === 'merged') return `merged ${it.mergedAt?.slice(0, 10) ?? ''}`.trim();
  if (it.state === 'open') return it.isDraft ? 'draft' : 'open';
  return 'closed without merge';
}

function notesSummary(g: SiteGroup): string {
  const byPlatform = new Map<Platform, string>();
  for (const n of g.status.releaseNotes) if (!byPlatform.has(n.platform)) byPlatform.set(n.platform, noteLabel(n));
  return [...byPlatform].map(([p, v]) => `${PLATFORM_NAME[p]} ${v}`).join(', ');
}

/** A note's version, marked when it comes from an iOS release-notes issue rather than a changelog file. */
function noteLabel(n: SiteGroup['status']['releaseNotes'][number]): string {
  return n.notesIssue ? `${n.version} (release-notes issue)` : n.version;
}

export function workPage(d: SiteData): SafeHtml {
  const stages = presentStages(d.stages).filter((s) => s.count);
  const topics = d.topics.filter((t) => t.count);
  return html`
<div class="page-head">
  <h1>Tracked work</h1>
  <p class="lede">Features, bugs, proposals, issues and pull requests about Zcash in Brave Wallet, grouped so that each issue appears with its implementing pull requests, uplifts to release branches and duplicates. Each member keeps its own state and history on the detail page.</p>
  <p class="muted">Issues linked only through shared engineering work are hidden by default. Select all engineering context or enter an exact issue or PR reference to include them. Stage and topic totals cover all groups.</p>
</div>
<form class="filters" id="work-filters" role="search" aria-label="Filter tracked work">
  <div class="f-field f-grow"><label for="wq">Search</label><input id="wq" name="q" type="search" placeholder="Title, number, label or owner" autocomplete="off"><span class="hint">Press <kbd>/</kbd> to search. GitHub links work too.</span></div>
  <div class="f-field"><label for="wstage">Stage</label><select id="wstage" name="stage"><option value="">All stages</option>${stages.map((s) => html`<option value="${s.id}">${s.label} (${s.count})</option>`)}</select></div>
  <div class="f-field"><label for="wtopic">Topic</label><select id="wtopic" name="topic"><option value="">All topics</option>${topics.map((t) => html`<option value="${t.id}">${t.name} (${t.count})</option>`)}</select></div>
  <div class="f-field"><label for="wkind">Type</label><select id="wkind" name="kind"><option value="">All types</option>${Object.entries(KIND_LABEL).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></div>
  <div class="f-field"><label for="wplat">Platform label</label><select id="wplat" name="platform"><option value="">Any platform</option><option value="desktop">Desktop</option><option value="android">Android</option><option value="ios">iOS</option><option value="none">No OS label</option></select></div>
  <div class="f-field"><label for="wrel">Relevance</label><select id="wrel" name="relevance"><option value="">Zcash work and mentions</option><option value="direct">Zcash work</option><option value="mention">Mentions Zcash in a description</option><option value="context">Engineering context only</option><option value="all">Include all engineering context</option></select></div>
  <div class="f-field"><label for="wstate">State</label><select id="wstate" name="state"><option value="">Open and closed</option><option value="open">Open</option><option value="closed">Closed / merged</option></select></div>
  <div class="f-field"><label for="wsort">Sort</label><select id="wsort" name="sort"><option value="updated">Recently updated</option><option value="created">Newest</option><option value="number">Number</option></select></div>
  <button type="reset" class="btn-reset">Clear filters</button>
</form>
<p class="result-count" id="work-count" aria-live="polite">${d.groups.filter((g) => g.relevance !== 'context').length} of ${d.groups.length} groups</p>
<ol class="work-list" id="work-list">
${d.groups.map((g) => workRow(g, d))}
</ol>
<p class="empty" id="work-empty" hidden>No tracked work matches these filters. Try a shorter search or clear the filters.</p>
`;
}

function workRow(g: SiteGroup, d: SiteData): SafeHtml {
  const lead = d.items[g.lead];
  const st = g.status;
  const members = [...g.members.issues, ...g.members.masterPrs, ...g.members.uplifts, ...g.members.duplicates].map((id) => d.items[id]).filter(Boolean);
  const refs = [...new Set([g.lead, ...members.map(m => m.id)])].map(shortRef).join(' ').toLowerCase();
  const text = [g.title, shortRef(g.lead), `#${lead.number}`, lead.number, ...members.map((m) => `${m.title} #${m.number}`), ...lead.labels, ...st.owners, ...st.authors].join(' ').toLowerCase();
  const notes = notesSummary(g);
  const masters = g.members.masterPrs.map((id) => d.items[id]).filter(Boolean);
  const open = lead.state === 'open' || masters.some((m) => m.state === 'open');
  return html`<li class="wrow" data-relevance="${g.relevance}" data-stage="${st.stage}" data-topic="${g.topic.id}" data-kind="${st.kind}" data-platforms="${st.platforms.join(' ') || 'none'}" data-state="${open ? 'open' : 'closed'}" data-updated="${st.lastUpdated}" data-created="${lead.createdAt}" data-number="${lead.number}" data-refs="${refs}" data-text="${text}" ${g.relevance === 'context' ? 'hidden' : ''}>
  <div class="wrow-main">
    ${groupStageBadge(g, 'Stage')}
    <h2 class="wrow-title"><a href="${itemHref(g.id)}">${g.title}</a></h2>
    <div class="wrow-chips">
      ${chip(KIND_LABEL[st.kind] ?? st.kind, 'kind')}
      ${chip(g.topic.name, 'topic')}
      ${st.regression ? chip('Regression', 'warn') : ''}
      ${st.security ? chip('Security', 'warn') : ''}
      ${g.mobileOnly ? chip('Mobile', 'plain') : ''}
      ${g.relevance === 'mention' ? chip('Mentions Zcash', 'plain', 'Zcash appears only in the description of these items') : ''}
      ${g.relevance === 'context' ? chip('Engineering context', 'plain') : ''}
      ${members.some((m) => d.githubVerification?.unresolved[m.id]) ? chip('Incomplete GitHub check', 'warn') : ''}
    </div>
  </div>
  <dl class="facets">
    <div><dt>Lead</dt><dd>${ghLink(g.lead, lead.url)}</dd></div>
    ${st.issueState ? html`<div><dt>Issue</dt><dd>${st.issueState.label}</dd></div>` : ''}
    <div><dt>PRs</dt><dd>${masters.length ? masters.map((m, i) => html`${i ? ', ' : ''}${ghLink(m.id, m.url, `#${m.number}`)} ${prState(m)}`) : 'none linked'}</dd></div>
    ${g.members.uplifts.length ? html`<div><dt>Uplifts</dt><dd>${g.members.uplifts.map((id, i) => { const up = d.items[id]; return html`${i ? ', ' : ''}${ghLink(id, up.url, `#${up.number}`)} → ${up.baseRef} (${prState(up)})`; })}</dd></div>` : ''}
    ${g.members.duplicates.length ? html`<div><dt>Duplicates</dt><dd>${g.members.duplicates.map((id, i) => html`${i ? ', ' : ''}${ghLink(id, d.items[id].url)}`)}</dd></div>` : ''}
    ${notes ? html`<div><dt>Release notes</dt><dd>${notes}</dd></div>` : ''}
    ${st.qa.passed.length ? html`<div><dt>QA</dt><dd>${st.qa.passed.map((q) => q.label.replace('QA Pass-', '')).join(', ')}</dd></div>` : ''}
    ${st.owners.length || st.authors.length ? html`<div><dt>Owner</dt><dd>${(st.owners.length ? st.owners : st.authors).join(', ')}</dd></div>` : ''}
    ${st.milestone ? html`<div><dt>Milestone</dt><dd title="A milestone is a target, not a promise">${st.milestone.title}</dd></div>` : ''}
    <div><dt>Updated</dt><dd>${time(st.lastUpdated)}</dd></div>
  </dl>
</li>`;
}

// ---------------------------------------------------------------------------
// Detail page
// ---------------------------------------------------------------------------

const TL_LABEL: Record<string, string> = {
  closed: 'Closed',
  reopened: 'Reopened',
  merged: 'Merged',
  labeled: 'Label added',
  unlabeled: 'Label removed',
  milestoned: 'Milestone set',
  demilestoned: 'Milestone removed',
  marked_duplicate: 'Marked duplicate of',
  has_duplicate: 'Duplicate filed',
  unmarked_duplicate: 'Unmarked duplicate',
  cross_referenced: 'Referenced by',
  connected: 'Linked',
  ready_for_review: 'Ready for review',
  converted_to_draft: 'Converted to draft',
};

export function detailPage(g: SiteGroup, d: SiteData, full: Record<string, WorkItem>, events: ChangeEvent[], community: CommunityTopic[]): SafeHtml {
  const lead = d.items[g.lead];
  const st = g.status;
  const epic = g.members.epic ? d.groups.find((x) => x.id === g.members.epic) : null;
  const children = g.members.children.map((c) => d.groups.find((x) => x.id === c) ?? null);
  const related = events.filter((e) => e.itemIds.some((id) => id === g.lead || g.members.masterPrs.includes(id) || g.members.uplifts.includes(id) || g.members.duplicates.includes(id))).slice(0, 40);
  const reports = sanitizeCommunityTopics(community.filter((t) => t.githubRefs.some((r) => r === g.lead || g.members.duplicates.includes(r) || g.members.masterPrs.includes(r))));
  const memberIds = [...g.members.issues, ...g.members.masterPrs, ...g.members.uplifts, ...g.members.duplicates];
  const inferred = g.members.mentions.map((id) => d.items[id]).filter((p) => p?.branchRefs?.includes(g.lead) && titlesOverlap(p.title, lead.title));
  const mentions = g.members.mentions.filter(id => !inferred.some(p => p.id === id));
  const incomplete = memberIds.filter((id) => d.githubVerification?.unresolved[id]);
  const platforms: Platform[] = ['desktop', 'android', 'ios'];
  const channels = ['release', 'beta', 'nightly'] as const;

  return html`
<nav class="crumbs" aria-label="Breadcrumb"><a href="${u('work/')}">Tracked work</a> / <span>${shortRef(g.lead)}</span></nav>
<div class="page-head detail-head">
  <h1>${g.title}</h1>
  ${g.relevance === 'context' ? html`<p class="banner banner-info">Engineering context. This issue shares a relationship with tracked work. Its own impact on Zcash is unconfirmed.</p>` : ''}
  ${incomplete.map((id) => {
    const check = d.githubVerification!.unresolved[id];
    return html`<p class="banner banner-info">Incomplete GitHub check for ${ghLink(id, d.items[id].url)} since ${time(check.missingSince, { withTime: true })}. Last verified ${check.lastVerifiedAt ? time(check.lastVerifiedAt, { withTime: true }) : 'unknown'}. ${check.outcome === 'partial' ? 'Some fields may be out of date.' : 'Showing a retained record.'}</p>`;
  })}
  <div class="wrow-chips">
    ${groupStageBadge(g)}
    ${chip(KIND_LABEL[st.kind] ?? st.kind, 'kind')}
    ${chip(g.topic.name, 'topic')}
    ${st.regression ? chip('Regression', 'warn') : ''}
    ${st.security ? chip('Security', 'warn') : ''}
  </div>
  <p class="muted">Lead item ${ghLink(g.lead, lead.url)} · opened ${time(lead.createdAt)} by ${lead.author ?? 'unknown'} · last source update ${time(st.lastUpdated, { withTime: true })}</p>
  ${epic ? html`<p>Part of <a href="${itemHref(epic.id)}">${epic.title}</a> (${shortRef(epic.id)}).</p>` : ''}
  ${st.duplicate
    ? st.duplicate.basis === 'closed/duplicate label' && lead.stateReason === 'completed' && !st.duplicate.canonical
      ? html`<p class="banner banner-info">Brave labeled this issue <code>closed/duplicate</code>, but GitHub records it as closed (completed) and no canonical issue is linked. That combination is ambiguous: it is not evidence that a fix shipped, and not proof that it did not.</p>`
      : html`<p class="banner banner-info">This issue is a duplicate${st.duplicate.canonical ? html` of ${d.items[st.duplicate.canonical] ? html`<a href="${itemHref(st.duplicate.canonical)}">${shortRef(st.duplicate.canonical)}</a>` : shortRef(st.duplicate.canonical)}` : ''} (${st.duplicate.basis}). A duplicate closure is not a shipped fix.</p>`
    : ''}
  ${st.stage === 'not-planned' ? html`<p class="banner banner-info">Closed as not planned (GitHub uses this for won’t-fix, invalid and handled-elsewhere closures). Nothing shipped through this issue; labels like <code>release-notes/include</code> or <code>QA/Yes</code> do not change that.</p>` : ''}
  ${lead.kind === 'issue' && lead.state === 'open' ? html`<p class="muted">This issue is open on GitHub. The tracker follows closing references, “Resolves” lines, uplifts and the issue timeline. Matching branch names and titles provide weaker evidence. A later refactor can fix an issue without linking it.</p>` : ''}
</div>

${factStrip(g, d)}

<div class="facet-grid">
  <section class="facet" aria-labelledby="f-issue"><h2 id="f-issue">Issue state</h2>
    ${st.issueState ? html`<p class="big">${st.issueState.label}</p><p class="muted">${lead.closedAt ? html`Closed ${time(lead.closedAt, { withTime: true })}.` : 'Open.'} ${lead.issueType ? `GitHub type: ${lead.issueType}.` : ''}</p>` : html`<p class="muted">No tracked issue; this group is led by a pull request.</p>`}
  </section>
  <section class="facet" aria-labelledby="f-impl"><h2 id="f-impl">Implementation</h2>
    ${inferred.map((p) => html`<p>Possible relationship · ${ghLink(p.id, p.url)} ${p.title} (${prState(p)}). The branch ${p.headRef} names this issue and the titles overlap. There is no confirmed link to a fix.</p>`)}
    ${g.members.masterPrs.length ? html`<ul class="plain">${g.members.masterPrs.map((id) => { const p = d.items[id]; return html`<li>${ghLink(id, p.url)} <strong>${prState(p)}</strong> into <code>${p.baseRef ?? '?'}</code>${p.author ? ` by ${p.author}` : ''}<br><span class="muted">${p.title}</span>${id !== g.lead ? html`<br><span class="muted">Linked by ${linkBasis(p, g.lead)}</span>` : ''}</li>`; })}</ul>` : inferred.length ? '' : html`<p class="muted">No implementing pull request is linked.</p>`}
    ${g.members.uplifts.length ? html`<h3>Uplifts to release branches</h3><ul class="plain">${g.members.uplifts.map((id) => { const p = d.items[id]; const line = (p.baseRef ?? '').replace(/\.x$/, ''); return html`<li>${ghLink(id, p.url)} → <code>${p.baseRef}</code>${d.lineChannel[line] ? html` <span class="muted">(currently ${d.lineChannel[line]})</span>` : ''}: <strong>${prState(p)}</strong></li>`; })}</ul>` : ''}
  </section>
  <section class="facet" aria-labelledby="f-notes"><h2 id="f-notes">Release notes</h2>
    ${st.releaseNotes.length ? html`<ul class="plain">${st.releaseNotes.map((n) => html`<li><strong>${PLATFORM_NAME[n.platform]} ${n.version}</strong>: “${n.text}” ${ext(n.permalink, n.notesIssue ? `release-notes issue #${n.notesIssue}` : 'changelog line', 'ref')}${n.notesIssue ? html`<br><span class="muted">From ${notesIssueClause(n.notesIssue)}.</span>` : ''}</li>`)}</ul><p class="muted">Release notes are per platform. Lines come from each platform’s Stable changelog${st.releaseNotes.some((n) => n.notesIssue) ? ', or, where marked, from Brave’s iOS release-notes issue before it is merged into that changelog' : ''}. A platform without an entry is not covered by these lines.</p>` : html`<p class="muted">No platform changelog lists this item.</p>`}
  </section>
  <section class="facet" aria-labelledby="f-qa"><h2 id="f-qa">Validation</h2>
    <p>${st.qa.required === true ? 'QA required (QA/Yes).' : st.qa.required === false ? 'QA not required (QA/No).' : 'No QA requirement label.'}${st.qa.blocked ? ' QA blocked.' : ''}</p>
    ${st.qa.failed.length ? html`<p>Failed QA checks · ${st.qa.failed.join(', ')}</p>` : ''}
    ${st.qa.passed.length ? html`<ul class="plain">${st.qa.passed.map((q) => html`<li>${q.label}${q.platform ? html` <span class="muted">(${PLATFORM_NAME[q.platform]} only)</span>` : ''}</li>`)}</ul>` : html`<p class="muted">No QA pass labels.</p>`}
    <p class="muted">QA labels are Brave’s own validation records per OS. They are not independent verification by this tracker.</p>
  </section>
  <section class="facet" aria-labelledby="f-ms"><h2 id="f-ms">Target</h2>
    ${st.milestone ? html`<p class="big">${st.milestone.title}</p><p class="muted">${st.milestone.note}</p>` : html`<p class="muted">No milestone set.</p>`}
    <p>Platforms (OS labels): ${st.platforms.length ? st.platforms.map((p) => PLATFORM_NAME[p]).join(', ') : 'none'}</p>
    <p>Owner: ${st.owners.length ? st.owners.join(', ') : 'unassigned'}${st.authors.length ? html` · PR authors: ${st.authors.join(', ')}` : ''}</p>
  </section>
</div>

${serviceOnly(g, d) ? html`<section class="block" aria-labelledby="f-builds"><h2 id="f-builds">Where this applies</h2>
  <p>This change was merged in a Brave server-side repository (${g.members.masterPrs.map((id) => shortRef(id)).join(', ')}). It is not part of any browser build. ${serverReach(g)} Deployment timing is not public.</p>
  ${d.upstream.services?.gate3 && g.lead.startsWith('brave/gate3') ? html`<p>Current state of the public repository: ${gate3Clause(gate3Facts(d.upstream.services.gate3.zcashDisabled).state)} (${ext(d.upstream.services.gate3.url, 'source')}, checked ${time(d.upstream.services.gate3.checkedAt, { rel: true })}). The deployed service could differ.</p>` : ''}
</section>` : html`<section class="block" aria-labelledby="f-builds">
  <h2 id="f-builds">Build presence</h2>
  <p class="muted">Whether a merged pull request in this group is an ancestor of the brave-core tag of each platform’s current build (from versions.brave.com). Code presence is not the same as a feature being exposed on that platform.</p>
  <div class="table-scroll" tabindex="0" role="region" aria-label="Build presence table">
  <table class="builds stack"><thead><tr><th scope="col">Platform</th>${channels.map((c) => html`<th scope="col">${CHANNEL_NAME[c]}</th>`)}</tr></thead><tbody>
    ${platforms.map((p) => html`<tr><th scope="row">${PLATFORM_NAME[p]}</th>${channels.map((c) => {
      const matching = st.builds.filter((x) => x.platform === p && x.channel === c);
      const b = matching[0];
      if (!b) return html`<td class="b-unknown" data-label="${CHANNEL_NAME[c]}"><span class="b-state">${glyph('not-verified')}Unknown</span><span class="b-basis">No current tagged build verified for this platform and channel.</span></td>`;
      const mixed = matching.length > 1;
      const desktop = mixed ? d.channels.find((x) => x.platform === 'desktop' && x.channel === c) : null;
      const targets = desktop ? desktopTargets(desktop) : [];
      return html`<td data-label="${CHANNEL_NAME[c]}" class="${mixed ? 'b-mixed' : b.included === true ? 'b-yes' : b.included === false ? 'b-no' : 'b-unknown'}">
        ${mixed ? html`<strong>Mixed versions</strong>` : ''}
        ${matching.map((result) => html`<div>
          <span class="b-state">${glyph(result.included === true ? 'available' : result.included === false ? 'off' : 'not-verified')}${result.included === true ? 'Included' : result.included === false ? 'Not included' : 'Unknown'}</span> <span class="mono">${result.version}</span>
          ${mixed ? html`<span class="b-basis">${targets.filter((t) => t.version === result.version).map((t) => t.label + (t.carried ? ' (last known)' : '')).join(', ')}</span>` : ''}
          <span class="b-basis">${result.basis}${result.via ? ` (${shortRef(result.via)})` : ''}</span>
        </div>`)}
      </td>`;
    })}</tr>`)}
  </tbody></table>
  </div>
</section>`}

${children.length ? html`<section class="block" aria-labelledby="f-children"><h2 id="f-children">Linked sub-issues</h2><ul class="children">${children.map((c, i) => c ? html`<li><a href="${itemHref(c.id)}">${c.title}</a> ${groupStageBadge(c)} <span class="muted">${shortRef(c.id)}</span></li>` : html`<li class="muted">${shortRef(g.members.children[i])} (folded into another group)</li>`)}</ul></section>` : ''}

<section class="block" aria-labelledby="f-members">
  <h2 id="f-members">Members and their history</h2>
  ${memberIds.map((id) => memberBlock(full[id] ?? (d.items[id] as unknown as WorkItem), d))}
  ${mentions.length ? html`<p class="muted">Other references without confirmed fixes · ${mentions.map((id, i) => html`${i ? ', ' : ''}${d.items[id] ? ghLink(id, d.items[id].url) : shortRef(id)}`)}</p>` : ''}
</section>

${reports.length ? html`<section class="block" aria-labelledby="f-reports"><h2 id="f-reports">Community reports linking here</h2><p class="muted">Reported behavior from Brave Community; not independently verified.</p><ul class="plain">${reports.map((t) => html`<li>${ext(t.url, t.title)} <span class="muted">${time(t.createdAt)} · ${t.postsCount} posts</span></li>`)}</ul></section>` : ''}

${related.length ? html`<section class="block" aria-labelledby="f-events"><h2 id="f-events">Recorded changes</h2><ol class="feed">${related.map((e) => eventCard(e, d))}</ol></section>` : ''}
`;
}

function factStrip(g: SiteGroup, d: SiteData): SafeHtml {
  const st = g.status;
  const f = fixFacts(g);
  const known = st.builds.filter((b) => b.included !== null);
  const yes = st.builds.filter((b) => b.included === true);
  const notePlatforms = [...new Set(st.releaseNotes.map((n) => `${PLATFORM_NAME[n.platform]} ${noteLabel(n)}`))];
  const builds = serviceOnly(g, d) ? 'Server-side change, not in browser builds' : !st.builds.length ? 'No build checked' : !known.length ? `Unknown for all ${st.builds.length} current builds` : `${yes.length} of ${st.builds.length} current builds${known.length < st.builds.length ? ` (${st.builds.length - known.length} unknown)` : ''}`;
  return html`<ul class="factstrip" aria-label="Key facts, each from its own source">
    <li><span class="fs-k">Issue</span><span class="fs-v">${st.issueState ? st.issueState.label : 'None (led by a pull request)'}</span></li>
    <li><span class="fs-k">Linked fix</span><span class="fs-v">${f.fix === 'merged' ? 'Merged' : f.fix === 'open' || f.fix === 'draft' ? 'In review' : f.fix === 'closed-unmerged' ? 'Closed without merging' : 'None linked'}</span></li>
    <li><span class="fs-k">Code in builds</span><span class="fs-v">${builds}</span></li>
    <li><span class="fs-k">Release notes</span><span class="fs-v">${notePlatforms.length ? notePlatforms.join(', ') : 'Not listed'}</span></li>
    <li><span class="fs-k">QA</span><span class="fs-v">${st.qa.passed.length ? st.qa.passed.map((q) => q.label.replace('QA Pass-', 'Passed ')).join(', ') : 'No pass recorded'}${st.qa.failed.length ? ` · Failed ${st.qa.failed.join(', ')}` : ''}</span></li>
  </ul>`;
}

function linkBasis(p: { closingRefs: string[]; resolvesRefs: string[] }, issue: string): string {
  const out: string[] = [];
  if (p.closingRefs.includes(issue)) out.push('GitHub closing reference');
  if (p.resolvesRefs.includes(issue)) out.push('“Resolves/Fixes” line in the PR description');
  return out.length ? out.join(', ') : 'issue timeline (closing cross-reference or closed by this PR)';
}

/** Which clients a server-side change can reach, per repository: a variations study is limited by its own filter. */
function serverReach(g: SiteGroup): string {
  const repos = new Set([...g.members.masterPrs, ...g.members.uplifts].map((id) => id.split('#')[0]));
  const parts: string[] = [];
  if (repos.has('brave/gate3')) parts.push('Brave’s swap backend (brave/gate3) serves every client, so once deployed it applies to swaps and bridging on every platform, channel and version.');
  if (repos.has('brave/brave-variations')) parts.push('A variations study (brave/brave-variations) takes effect when Brave publishes an updated seed, and only for the channels, platforms and versions in that study’s filter.');
  return parts.join(' ');
}

function serviceOnly(g: SiteGroup, d: SiteData): boolean {
  const ids = [...g.members.masterPrs, ...g.members.uplifts];
  return ids.length > 0 && ids.every((id) => /^brave\/(gate3|brave-variations)#/.test(id)) && d.items[g.lead]?.kind === 'pr';
}

function memberBlock(it: WorkItem, d: SiteData): SafeHtml {
  if (!it) return html``;
  const role = it.kind === 'issue' ? 'Issue' : it.baseRef && /^\d+\.\d+\.x$/.test(it.baseRef) ? `Uplift PR → ${it.baseRef}` : 'Pull request';
  const tl: TimelineEntry[] = it.timeline ?? [];
  const shown = tl.filter((t) => t.type !== 'labeled' || /^QA|regression|release-notes|priority|OS\//i.test(t.detail ?? '')).filter((t) => t.type !== 'unlabeled' || /^QA|regression|release-notes/i.test(t.detail ?? ''));
  return html`<article class="member" id="m-${it.repo.replace('/', '-')}-${it.number}">
    <header><span class="member-role">${role}</span> <h3>${ghLink(it.id, it.url)} ${it.title}</h3></header>
    <p class="muted">State: <strong>${it.kind === 'pr' ? prState(it) : it.state === 'open' ? 'open' : `closed${it.stateReason ? ` (${it.stateReason.replace('_', ' ')})` : ''}`}</strong> · created ${time(it.createdAt)}${it.closedAt ? html` · closed ${time(it.closedAt)}` : ''} · updated ${time(it.updatedAt)} · discovered via ${it.discovery.join(', ')}${it.matchedTerms.length ? ` · matched ${it.matchedTerms.join(', ')}` : ''}</p>
    ${it.labels.length ? html`<p class="labels">${it.labels.map((l) => html`<span class="label">${l}</span> `)}</p>` : ''}
    ${it.bodyExcerpt ? html`<blockquote class="excerpt"><p>${it.bodyExcerpt}</p><footer>Excerpt of the description (plain text). ${ext(it.url, 'Read on GitHub')}</footer></blockquote>` : ''}
    ${shown.length ? html`<details class="timeline"><summary>Timeline (${shown.length} of ${tl.length} events${it.timelineTruncated ? ', truncated at 100' : ''})</summary><ol>${shown.map((t) => html`<li><span class="mono">${t.at.slice(0, 16).replace('T', ' ')}</span> ${TL_LABEL[t.type] ?? t.type}${t.detail && t.type !== 'cross_referenced' ? html` <code>${t.detail}</code>` : ''}${t.ref ? html` ${d.items[t.ref] ? ghLink(t.ref, d.items[t.ref].url) : shortRef(t.ref)}${t.willClose ? ' (will close)' : ''}` : ''}${t.actor ? html` <span class="muted">by ${t.actor}</span>` : ''}</li>`)}</ol></details>` : ''}
  </article>`;
}

export { raw };
