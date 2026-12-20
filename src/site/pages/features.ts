import { desktopTargets } from '../../lib/desktop-targets.ts';
import type { SiteData, SiteGroup } from '../../derive/index.ts';
import type { Channel, Platform } from '../../lib/types.ts';
import { walletId } from '../../lib/wallet-compatibility.ts';
import { walletFeatureSummary } from '../wallet-actions.ts';
import { ext, featureHref, glyph, html, itemHref, shortRef, statusBadge, time, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { CHANNELS, CHANNEL_LABEL, EVIDENCE_LABEL, PLATFORMS, decidingEvidence, docConflict, docPublisher, evidenceShort, PLATFORM_LABEL, fixFacts, groupFeatures, presentSite, statusExplain, statusLabel } from '../view.ts';
import { splitName } from './home.ts';
import { groupStageBadge } from './work.ts';

type Row = SiteData['capabilities'][number];

const LEGEND = ['available', 'in-build', 'opt-in', 'off', 'hidden', 'service-off', 'absent', 'not-verified', 'not-planned'];
const LEGEND_HELP: Record<string, string> = {
  available: 'Announced in that platform’s Stable release notes.',
  'in-build': 'The code is in that build and on by default, but no release note announces it (Release) or it is a pre-release build (Beta, Nightly).',
  'opt-in': 'A setting in brave://flags can enable this feature.',
  off: 'Off by default. Some actions require a setting.',
  hidden: 'The code is in that build, but the app hides it from ordinary users (for example behind a developer-only setting).',
  'service-off': 'Brave’s public server-side code switches it off for everyone; the deployed service could differ.',
  absent: 'Not present in that build.',
  'not-verified': 'The evidence is incomplete. Availability remains unknown.',
  'not-planned': 'Requested, then closed as not planned.',
};

function groupIndex(d: SiteData): Map<string, SiteGroup> {
  const m = new Map<string, SiteGroup>();
  for (const g of d.groups) for (const id of [g.lead, ...g.members.issues, ...g.members.masterPrs, ...g.members.uplifts, ...g.members.duplicates]) if (!m.has(id)) m.set(id, g);
  return m;
}

function versionOf(d: SiteData, p: Platform, c: Channel): string {
  return d.channels.find((x) => x.platform === p && x.channel === c)?.version ?? '?';
}

export function featuresPage(data: SiteData): SafeHtml {
  const d = presentSite(data);
  return html`
<div class="page-head">
  <h1>Features</h1>
  <p class="lede">Compare the Zcash features this tracker monitors. Each status concerns a specific action. Code and release notes cannot establish live provider coverage or individual wallet behavior.</p>
</div>
${d.desktopVariants?.length ? html`<p class="fine">Desktop has mixed versions. This table shows the lowest listed version per channel. Open a feature to compare every build or <a href="${u('?platform=desktop')}">choose your operating system</a>.</p>` : ''}
<ul class="legend-grid" aria-label="What the statuses mean">${LEGEND.map((s) => html`<li>${statusBadge(s, statusLabel(s, 'release').replace(', not announced', ''))}<span>${LEGEND_HELP[s]}</span></li>`)}</ul>

<div class="fx" role="table" aria-label="Feature status by platform and channel">
  <div class="fx-head" role="row">
    <span role="columnheader">Feature</span>
    ${PLATFORMS.map((p) => html`<span role="columnheader">${PLATFORM_LABEL[p]}<small>${CHANNELS.map((c, i) => html`${i ? ' · ' : ''}<span title="${CHANNEL_LABEL[c]}: ${d.channels.find((x) => x.platform === p && x.channel === c)?.basis ?? 'unknown'}">${versionOf(d, p, c)}</span>`)}</small></span>`)}
  </div>
  ${groupFeatures(d.capabilities).map((g) => html`<div class="fx-group" role="rowgroup">
    <div class="fx-gh" role="row"><span role="rowheader">${g.title}</span></div>
    ${g.rows.map((row) => {
      const [name, sub] = splitName(row.name);
      return html`<div class="fx-row" role="row">
        <div class="fx-name" role="rowheader"><a href="${featureHref(row.id)}">${name}</a>${sub ? html`<span>${sub}</span>` : ''}</div>
        ${PLATFORMS.map((p) => html`<div class="fx-cell" role="cell"><span class="fx-p">${PLATFORM_LABEL[p]}</span>
          ${CHANNELS.map((c) => {
            const cell = row.cells.find((x) => x.platform === p && x.channel === c)!;
            const warning = docConflict(cell) ? 'Help article disagrees' : withdrawal(cell) ? 'Release warning' : null;
            return html`<span class="fx-line" title="${PLATFORM_LABEL[p]} ${CHANNEL_LABEL[c]} ${cell.version ?? ''}: ${cell.summary}"><span class="fx-ch">${CHANNEL_LABEL[c]}</span><span class="fx-version">${cell.version ?? '?'}</span>${statusBadge(cell.status, statusLabel(cell.status, c))}</span>
              ${warning ? html`<small><a class="warn-text" href="${featureHref(row.id)}#build-${p}-${c}">${warning}<span class="vh"> · ${PLATFORM_LABEL[p]} ${CHANNEL_LABEL[c]}</span></a></small>` : ''}`;
          })}
        </div>`)}
      </div>`;
    })}
  </div>`)}
</div>
<p class="fine">Hover a status for the exact basis, or open a feature for its full evidence, release notes, help articles and open issues.</p>
`;
}

function withdrawal(cell: Row['cells'][number]) {
  return cell.evidence.find(e => e.contrary && (e.kind === 'note' || e.kind === 'release-note') && e.url);
}

export function featurePage(input: Row, data: SiteData): SafeHtml {
  const d = presentSite(data);
  // Render the presented row (build.ts passes the derived one).
  const row = d.capabilities.find((r) => r.id === input.id) ?? input;
  const [name, sub] = splitName(row.name);
  const byId = groupIndex(d);
  const variants = (d.desktopVariants ?? []).map(({ build, rows }) => ({
    build, rows: presentSite({ ...d, capabilities: rows }).capabilities,
  }));
  const allCells = [...row.cells, ...variants.flatMap((v) => v.rows.find((r) => r.id === row.id)?.cells ?? [])];
  const allEv = allCells.flatMap((c) => c.evidence);
  const notes = dedupe(allEv.filter((e) => e.kind === 'release-note' && e.url), (e) => e.text);
  const docs = dedupe(allEv.filter((e) => e.kind === 'doc' && e.url), (e) => e.url!);
  const issueGroups = (ids: string[] = []) => ids.map((id) => byId.get(id)).filter((g): g is SiteGroup => Boolean(g));
  const open = issueGroups(row.openIssues);
  const more = issueGroups(row.moreOpenIssues);
  const refs = new Set<string>();
  for (const e of allEv) {
    for (const m of `${e.url ?? ''} ${e.text}`.matchAll(/github\.com\/brave\/([\w-]+)\/(?:issues|pull)\/(\d+)/g)) refs.add(`brave/${m[1]}#${m[2]}`);
    for (const m of e.text.matchAll(/(?<![\w-])(?:brave-browser)?#(\d{4,6})\b/g)) refs.add(`brave/brave-browser#${m[1]}`);
  }
  const related = dedupe([...refs].map((id) => byId.get(id)).filter((g): g is SiteGroup => Boolean(g)), (g) => g.id).filter((g) => !open.includes(g));

  return html`
<nav class="crumbs" aria-label="Breadcrumb"><a href="${u('features/')}">Features</a> / <span>${name}</span></nav>
<div class="page-head">
  <h1>${name}</h1>
  ${sub ? html`<p class="kicker">${sub}</p>` : ''}
  <p class="lede">${row.description}</p>
</div>

<section class="block" aria-labelledby="st-h">
  <h2 id="st-h">Status on every build</h2>
  <div class="pcards">
    ${PLATFORMS.map((p) => html`<div class="pcard">
      <h3>${PLATFORM_LABEL[p]}</h3>
      <ul>${CHANNELS.map((c) => {
        const base = d.channels.find((x) => x.platform === p && x.channel === c);
        const extras = p === 'desktop' ? variants.filter((v) => v.build.channel === c) : [];
        const targets = base && extras.length ? desktopTargets(base) : [];
        return [{ build: base, rows: d.capabilities }, ...extras].map(({ build, rows }) => {
          const cell = rows.find((r) => r.id === row.id)!.cells.find((x) => x.platform === p && x.channel === c)!;
          const suffix = build && build !== base ? '-' + build.version.replaceAll('.', '-') : '';
          // The evidence that decided the status first (a prerequisite's, when it capped this cell), then the cell's own.
          const dec = decidingEvidence(cell, rows);
          const own = cell.evidence.filter((e) => e.url && e !== dec?.e);
          const ev = [...(dec ? [{ e: dec.e, via: dec.via }] : []), ...own.map((e) => ({ e, via: null }))].slice(0, 3);
          const conflict = docConflict(cell);
          const negative = withdrawal(cell);
          const wallet = d.compatibility?.current.find(b => b.id === walletId(p, c, cell.version));
          return html`<li id="build-${p}-${c}${suffix}">
            <p class="pc-head"><span class="pc-ch" title="Version: ${build?.basis ?? 'unknown'}">${PLATFORM_LABEL[p]} ${CHANNEL_LABEL[c]} <span class="mono">${cell.version ?? '?'}</span></span>${statusBadge(cell.status, statusLabel(cell.status, c))}</p>
            ${targets.length ? html`<p class="pc-why">${targets.filter((t) => t.version === cell.version).map((t, i) => html`${i ? ', ' : ''}${ext(t.url, t.label)}${t.carried ? ' (last known)' : ''}`)}</p>` : ''}
            <p class="pc-why">${statusExplain(cell)}</p>
            ${conflict?.url ? html`<p class="pc-conflict">${glyph('warn')}<span>${docPublisher(conflict.url)} disagrees. ${ext(conflict.url, conflict.text)}</span></p>` : ''}
            ${negative ? html`<p class="pc-conflict">${glyph('warn')}<span>Release warning · ${ext(negative.url, negative.text)}</span></p>` : ''}
            ${wallet ? walletFeatureSummary(d, wallet, row.id) : ''}
            ${ev.length ? html`<p class="pc-ev">${ev.map(({ e, via }, i) => html`${i ? ' · ' : ''}${ext(e.url, `${evidenceShort(e)}${via ? ` (${via})` : ''}`, e.contrary ? 'ev-contrary' : '')}`)}</p>` : ''}
          </li>`;
        });
      })}</ul>
    </div>`)}
  </div>
</section>

${row.notes.length ? html`<section class="block" aria-labelledby="nt-h"><h2 id="nt-h">Good to know</h2><ul class="notes">${row.notes.map((x) => html`<li>${x}</li>`)}</ul></section>` : ''}

${row.id === 'shielded' || row.id === 'unshielding' ? iosRollout() : ''}
${actionContext(row.id, d)}
${row.milestones?.length ? html`<section class="panel" aria-labelledby="milestones-h">
  <div class="panel-head"><h2 id="milestones-h">Related release milestones</h2></div>
  <p class="fine">Earliest matching release note for each action. A change to one control does not date the whole feature.</p>
  <ul class="plain-list">${row.milestones.map((m) => html`<li><strong>${m.action}</strong> · ${PLATFORM_LABEL[m.platform]} ${m.version} · ${ext(m.url, m.text)}</li>`)}</ul>
</section>` : ''}

<div class="split">
  <section class="panel" aria-labelledby="rn-h">
    <div class="panel-head"><h2 id="rn-h">In release notes</h2><a class="head-link" href="${u('releases/')}">All releases</a></div>
    ${notes.length ? html`<ul class="plain-list">${notes.map((e) => html`<li>${ext(e.url, e.text)}</li>`)}</ul>` : html`<p class="panel-empty">No qualifying announcement is linked to this action.</p>`}
  </section>
  <section class="panel" aria-labelledby="hd-h">
    <div class="panel-head"><h2 id="hd-h">Help articles</h2></div>
    ${docs.length ? html`<ul class="plain-list">${docs.map((e) => html`<li>${ext(e.url, e.text.split(': ')[0])}</li>`)}</ul>` : html`<p class="panel-empty">No official article is linked here.</p>`}
  </section>
</div>

<section class="panel" aria-labelledby="oi-h">
  <div class="panel-head"><h2 id="oi-h">Known open issues</h2></div>
  ${open.length ? html`<ul class="issue-list">${open.map((g) => {
    const f = fixFacts(g);
    return html`<li><a class="il-title" href="${itemHref(g.id)}">${g.title}</a><p class="il-facts"><span class="fact">${glyph('open')}${f.issue}</span><span class="fact">${glyph(f.fix === 'merged' && f.presence.length ? 'in-build' : f.fix === 'open' || f.fix === 'draft' ? 'progress' : 'not-verified')}${f.summary}</span></p><p class="il-meta">${shortRef(g.lead)}</p></li>`;
  })}</ul>` : html`<p class="panel-empty">No open issue is linked to this feature.</p>`}
  ${more.length ? html`<details><summary>Show ${more.length} more related issues</summary><ul class="plain-list">${more.map((g) => html`<li><a href="${itemHref(g.id)}">${shortRef(g.lead)} · ${g.title}</a></li>`)}</ul></details>` : ''}
</section>

${related.length ? html`<section class="panel" aria-labelledby="rw-h">
  <div class="panel-head"><h2 id="rw-h">Work referenced by the evidence</h2></div>
  <ul class="work-mini">${related.map((g) => html`<li>${groupStageBadge(g)}<a href="${itemHref(g.id)}">${g.title}</a><span class="mono-meta">${shortRef(g.lead)}</span></li>`)}</ul>
</section>` : ''}

<section class="block" aria-labelledby="ae-h">
  <h2 id="ae-h">All evidence</h2>
  <div class="ev-builds">
  ${allCells.map((cell) => html`<details class="ev-build">
    <summary><span>${PLATFORM_LABEL[cell.platform]} ${CHANNEL_LABEL[cell.channel]} <span class="mono">${cell.version ?? '?'}</span></span>${statusBadge(cell.status, statusLabel(cell.status, cell.channel))}</summary>
    <p class="ev-sum">${cell.summary}</p>
    ${cell.claim ? html`<p class="fine">Rules v${cell.claim.rulesVersion} · ${cell.claim.tag ?? 'Exact build tag unknown'}
      ${cell.claim.versionCheckedAt ? html` · Version checked ${time(cell.claim.versionCheckedAt, { withTime: true })}` : ''}
      ${cell.claim.targets.length ? html`<br>Version pointers · ${cell.claim.targets.join(', ')}` : ''}</p>` : ''}
    ${cell.evidence.length ? html`<ul class="ev-list">${cell.evidence.map((e) => html`<li class="${e.contrary ? 'ev-contrary' : ''}"><span class="ev-kind">${EVIDENCE_LABEL[e.kind] ?? e.kind}${e.contrary ? ' · contrary' : ''}</span> ${e.url ? ext(e.url, e.text) : e.text}
      ${e.sourceAt || e.verifiedAt ? html`<div class="fine">${e.sourceAt ? html`${e.sourceTimeKind ?? 'Source'} · ${time(e.sourceAt, { withTime: true })}` : ''}
        ${e.sourceAt && e.verifiedAt ? ' · ' : ''}${e.verifiedAt ? html`Checked ${e.verifiedTag ? e.verifiedTag + ' · ' : ''}${time(e.verifiedAt, { withTime: true })}` : ''}</div>` : ''}</li>`)}</ul>` : html`<p class="fine">No evidence records.</p>`}
  </details>`)}
  </div>
</section>
`;
}

function iosRollout(): SafeHtml {
  const core = 'https://github.com/brave/brave-core/blob/';
  return html`<p class="fine"><strong>iOS rollout</strong> · The ${ext('https://github.com/brave/brave-browser/blob/d8863632e25fa7fcc43624e8d35eab5628bfad23/CHANGELOG_iOS.md#L226', '1.89.144 release note')} announced the Unshield button.
    At that version ${ext(core + 'v1.89.144/components/brave_wallet/common/common_utils.cc#L54-L62', 'shielding required both switches')}, and ${ext(core + 'v1.89.144/components/brave_wallet/common/features.cc#L62-L80', 'shielding and Wallet WebUI were off by default')}.
    Brave’s ${ext('https://github.com/brave/brave-variations/blob/16779d9227d3c52e8376d197435f4f949d132257/studies/iOSWalletWebUIStudy.json5#L61-L124', 'field trial')} enabled both for eligible iOS builds. Individual enrollment is unknown.
    ${ext(core + 'v1.92.144/components/brave_wallet/common/features.cc#L57-L78', 'Both defaults were on in 1.92.144')}.</p>`;
}

function actionContext(id: string, d: SiteData): SafeHtml {
  const core = 'https://github.com/brave/brave-core/blob/';
  const send = '/components/brave_wallet_ui/page/screens/send/send_screen/send_screen.tsx';
  if (id === 'addresses') {
    const issue = d.items['brave/brave-browser#61975'];
    const sendNotes = d.groups.find((g) => g.lead === issue?.id)?.status.releaseNotes.filter((n) =>
      !n.notesIssue && /\b(?:added|enabled|implemented)\b[^.]*\b(?:sending|sends?|transfers?)\b[^.]*\bTEX\b/i.test(n.text)) ?? [];
    return html`<section class="panel" id="tex" aria-labelledby="tex-h">
      <div class="panel-head"><h2 id="tex-h">Sending to TEX addresses · ZIP 320</h2></div>
      ${sendNotes.length ? html`<ul class="plain-list">${sendNotes.map((n) => html`<li>${PLATFORM_LABEL[n.platform]} ${n.version} · ${ext(n.permalink, n.text)}</li>`)}</ul>`
        : html`<p>${statusBadge('not-verified', 'Not verified')} No final release note linked to this issue confirms sending to TEX recipients. Displaying a deposit address is a separate action.</p>`}
      <p>${ext('https://zips.z.cash/zip-0320', 'ZIP 320')} · ${ext(core + 'v1.101.63/components/brave_wallet/common/zcash_utils.cc#L127-L152', 'Recipient validation in 1.101.63')} · ${ext('https://github.com/brave/brave-browser/issues/61975', `Brave #61975${issue ? ' (' + issue.state + ')' : ''}`)}</p>
      <p>${ext('https://zips.z.cash/zip-0273#unified-address-receiver', 'Post-quantum receivers')} use a different address format beginning with <code>tu</code>. The mainnet QA links above track sending to those addresses separately.</p>
    </section>`;
  }
  if (id === 'fees') return html`<p class="fine">${ext('https://zips.z.cash/zip-0317#revisions', 'ZIP 317 revisions')} distinguish the original 5,000-zatoshi marginal fee, the 1,000-zatoshi change in revision 2 and transparent input weights in revision 3. The source checks compare the constants and final multiplication only. They do not determine the active network policy.</p>`;
  if (id === 'memos') return html`<p class="fine">The ${ext(core + 'v1.86.148' + send + '#L653-L665', '1.86.148 send screen')} already offered memos for Orchard outputs. ${ext(core + 'v1.101.63' + send + '#L824-L839', 'The 1.101.63 screen')} uses Ironwood destinations. The change of pool does not date the original field.</p>`;
  if (id === 'shielded') return html`<p class="fine">Shielded transactions were ${ext(core + 'v1.74.48/components/brave_wallet/common/features.cc#L43-L44', 'off by default in 1.74.48')} and ${ext(core + 'v1.77.95/components/brave_wallet/common/features.cc#L47-L48', 'on by default in 1.77.95')}. ${ext('https://brave.com/blog/shielded-zcash/', 'Desktop launch announcement')}</p>`;
  if (id === 'shielding') return html`<p class="fine">Compare the 1.101.63 ${ext(core + 'v1.101.63/components/brave_wallet/browser/zcash/zcash_wallet_service.cc#L1177-L1193', 'account setup')} and ${ext(core + 'v1.101.63/components/brave_wallet_ui/page/components/wallet_menus/asset_item_menu.tsx#L157-L169', 'Shield Funds send flow')}.</p>`;
  return html``;
}

function dedupe<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
