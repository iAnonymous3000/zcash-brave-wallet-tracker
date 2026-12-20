import { desktopTargets, expandBuildTargets } from '../../lib/desktop-targets.ts';
import type { Channel, Platform } from '../../lib/types.ts';
import { walletId, walletPath } from '../../lib/wallet-compatibility.ts';
import type { SiteData } from '../../derive/index.ts';
import { pendingNotesIssue } from '../../ingest/sources/changelogs.ts';
import { ext, html, itemHref, raw, shortRef, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { CHANNELS, CHANNEL_LABEL, PLATFORMS, PLATFORM_LABEL, type ReleaseVersion } from '../view.ts';

export function releasesPage(d: SiteData, notes: ReleaseVersion[], files: { file: string; platform: string; commitSha: string; commitDate?: string | null }[]): SafeHtml {
  const groupFor = (id: string) => d.groups.find((g) => g.lead === id || g.members.issues.includes(id) || g.members.duplicates.includes(id));
  const published = expandBuildTargets(d.channels);
  const current = (p: string, v: string) => CHANNELS.filter((c) => published.some((x) => x.platform === p && x.channel === c && x.version === v));
  const versionLink = (p: Platform, c: Channel, version: string | null, mixed = false) => {
    const b = d.compatibility?.current.find(x => x.id === walletId(p, c, version));
    return b ? html`<a class="nu-link" href="${u(walletPath(b))}">${mixed ? version + ' · ' : ''}Upgrade evidence${b.retained ? ' (last known)' : ''}<span class="vh"> for ${PLATFORM_LABEL[p]} ${CHANNEL_LABEL[c]} ${mixed ? '' : version}</span></a>` : '';
  };
  const noteLinks = (v: ReleaseVersion) => {
    const model = d.compatibility;
    if (!model) return '';
    const matches = CHANNELS.flatMap(c => {
      const id = walletId(v.platform, c, v.version);
      const cur = model.current.find(b => b.id === id);
      const build = cur ?? model.history.find(b => b.id === id);
      return build ? [html`<a href="${u(walletPath(build, !cur))}">${CHANNEL_LABEL[c]}${cur ? '' : ' history'}<span class="vh"> · ${PLATFORM_LABEL[v.platform]} ${v.version} upgrade evidence</span></a>`] : [];
    });
    return html`<p class="nu-notes">Upgrade evidence · ${matches.length ? matches : html`Unverified · <a href="${u('compatibility/#history-' + v.platform)}">Browse ${PLATFORM_LABEL[v.platform]} history</a>`}</p>`;
  };
  return html`
<div class="page-head">
  <h1>Releases</h1>
  <p class="lede">Find the Brave version published for each platform and channel, then check its wallet evidence. Release notes link to the changelog or Brave’s iOS release-notes issue.</p>
  <p><a href="${u('compatibility/')}">Compare network upgrades</a> · <a href="${u('compatibility/#history')}">Version history</a></p>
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
          ${[...new Set(targets.map(t => t.version))].map(version => versionLink(p, c, version, true))}
        </li>`;
        return html`<li><p class="pc-head"><span class="pc-ch">${CHANNEL_LABEL[c]}</span><span class="mono strong">${v?.version ?? 'unknown'}</span></p><p class="pc-why">${v ? html`${v.basis}${v.url ? html` · ${ext(v.url, 'source')}` : ''}` : 'No current version pointer was available.'}</p>${versionLink(p, c, v?.version ?? null)}</li>`;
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
      ${noteLinks(v)}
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
