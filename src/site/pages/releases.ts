import { desktopTargets, expandBuildTargets } from '../../lib/desktop-targets.ts';
import type { SiteData } from '../../derive/index.ts';
import { pendingNotesIssue } from '../../ingest/sources/changelogs.ts';
import { ext, html, itemHref, raw, shortRef, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { CHANNELS, CHANNEL_LABEL, PLATFORMS, PLATFORM_LABEL, type ReleaseVersion } from '../view.ts';

export function releasesPage(d: SiteData, notes: ReleaseVersion[], files: { file: string; platform: string; commitSha: string; commitDate?: string | null }[]): SafeHtml {
  const groupFor = (id: string) => d.groups.find((g) => g.lead === id || g.members.issues.includes(id) || g.members.duplicates.includes(id));
  const published = expandBuildTargets(d.channels);
  const current = (p: string, v: string) => CHANNELS.filter((c) => published.some((x) => x.platform === p && x.channel === c && x.version === v));
  return html`
<div class="page-head">
  <h1>Releases</h1>
  <p class="lede">Captured Zcash lines and other release notes linked to tracked work, by platform and version, plus the version each channel is on right now. Each line links to its changelog source or Brave’s iOS release-notes issue.</p>
</div>

<section class="block" aria-labelledby="cur-h">
  <h2 id="cur-h">Current versions</h2>
  <div class="pcards">
    ${PLATFORMS.map((p) => html`<div class="pcard">
      <h3>${PLATFORM_LABEL[p]}</h3>
      <ul>${CHANNELS.map((c) => {
        const v = d.channels.find((x) => x.platform === p && x.channel === c);
        const targets = v ? desktopTargets(v) : [];
        if (new Set(targets.map((t) => t.version)).size > 1) return html`<li>
          <p class="pc-head"><span class="pc-ch">${CHANNEL_LABEL[c]}</span><strong>Mixed versions</strong></p>
          ${targets.map((t) => html`<p class="pc-why">${ext(t.url, t.label)} · ${t.version}${t.carried ? ' (last known)' : ''}</p>`)}
        </li>`;
        return html`<li><p class="pc-head"><span class="pc-ch">${CHANNEL_LABEL[c]}</span><span class="mono strong">${v?.version ?? 'unknown'}</span></p><p class="pc-why">${v ? html`${v.basis}${v.url ? html` · ${ext(v.url, 'source')}` : ''}` : 'No current version pointer was available.'}</p></li>`;
      })}</ul>
    </div>`)}
  </div>
</section>

<section class="block" aria-labelledby="rn-h">
  <div class="sec-row"><h2 id="rn-h">Zcash and related wallet release notes</h2>
    <div class="seg seg-quiet" role="group" aria-label="Filter by platform">
      <button type="button" class="rfilter" data-platform="" aria-pressed="true">All</button>
      ${PLATFORMS.map((p) => html`<button type="button" class="rfilter" data-platform="${p}" aria-pressed="false">${PLATFORM_LABEL[p]}</button>`)}
    </div>
  </div>
  <p class="fine">Release notes are per platform. Lines that do not name Zcash or a Zcash feature are labeled “Wallet context”; a link to tracked work does not establish Zcash support. “Release-notes issue” identifies lines from Brave’s iOS release-notes issue that are not yet in its changelog and may still change. It does not describe the build’s release status.</p>
  ${notes.length ? html`<ol class="rel-timeline">${notes.map((v) => {
    const ch = current(v.platform, v.version);
    return html`<li class="rel-v" id="${v.platform}-${v.version.replace(/\./g, '-')}" data-platform="${v.platform}">
      <div class="rv-head">
        <h3><span class="rv-p">${PLATFORM_LABEL[v.platform]}</span> <span class="mono">${v.version}</span></h3>
        ${ch.map((c) => html`<span class="tag tag-on">Current ${CHANNEL_LABEL[c]}</span>`)}
        ${v.lines.some((l) => l.draft) ? html`<span class="tag">Release-notes issue</span>` : ''}
      </div>
      <ul class="rv-lines">${v.lines.map((l) => {
        const gs = l.issueRefs.map((r) => groupFor(r)).filter(Boolean);
        return html`<li class="${l.removed ? 'is-removed' : ''}">
          <span class="rv-text">${l.scope === 'wallet-context' ? html`<span class="tag">Wallet context</span> ` : ''}${l.text}</span>
          <span class="rv-links">${gs.map((g) => html`<a href="${itemHref(g!.id)}">${shortRef(g!.lead)}</a> · `)}${ext(l.permalink, l.draft ? 'release-notes issue' : 'changelog line')}${l.removed ? html` · <span class="warn-text">removed upstream since capture</span>` : ''}</span>
          ${l.earlier?.length ? html`<details><summary>Earlier evidence</summary><ul>${l.earlier.map((p) => html`<li>${ext(p.permalink, { promotion: 'Promoted from release-notes issue', extraction: 'Earlier extraction of the same line', replacement: 'Earlier wording for this issue', duplicate: 'Other source' }[p.reason])} · ${p.text}</li>`)}</ul></details>` : ''}
        </li>`;
      })}</ul>
    </li>`;
  })}</ol>` : html`<p class="empty">No Zcash or related wallet lines were found in the captured release notes.</p>`}
  <p class="empty" id="rel-empty" hidden>No release notes for this platform yet.</p>
  <p class="fine">Read from ${files.map((f, i) => {
    const issue = pendingNotesIssue(f.file);
    return html`${i ? ', ' : ''}${issue === null ? html`<code>${f.file}</code>` : ext(`https://github.com/brave/brave-browser/issues/${issue}`, `iOS release-notes issue #${issue}`)}`;
  })}. ${raw('&nbsp;')}<a href="${u('sources/')}">How sources are read</a>.</p>
</section>
`;
}
