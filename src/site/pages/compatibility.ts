import { isIndexedVersion } from '../../ingest/sources/changelogs.ts';
import type { SiteData } from '../../derive/index.ts';
import { walletActionSummary } from '../wallet-actions.ts';
import { latestMainnet } from '../../lib/network-upgrades.ts';
import type { Channel, Platform } from '../../lib/types.ts';
import { compareVersions } from '../../lib/util.ts';
import { NU_LABELS, walletId, walletPath, type NuVerdict, type WalletBuild, type WalletDecision, type WalletProof } from '../../lib/wallet-compatibility.ts';
import { ext, glyph, html, plural, time, u } from '../components.ts';
import type { SafeHtml } from '../html.ts';
import { CHANNEL_LABEL, CHANNELS, PLATFORM_LABEL, PLATFORMS } from '../view.ts';

type Archive = { platform: Platform; channel: Channel };
const archivePath = (p: Platform, c: Channel) => u(`compatibility/${p}/${c}/`);
const icons: Record<NuVerdict, string> = {
  announced: 'available', partial: 'in-build', unknown: 'not-verified', conflict: 'warn', unsupported: 'service-off',
};
const meanings: Record<NuVerdict, string> = {
  announced: 'Brave announced support for this platform and version. Live behavior remains untested.',
  partial: 'Evidence covers a specific action or part of the code. Full upgrade support remains unverified.',
  unknown: 'There is too little evidence to confirm or rule out support for this build.',
  unsupported: 'A public source explicitly reports a lack of support for this build.',
  conflict: 'Public statements disagree or qualify the claim. Read the sources before relying on it.',
};

// A deployment can move from planning into the main comparison without a UI change.
function context(d: SiteData) {
  const upgrades = d.upstream.upgrades ?? [];
  const current = latestMainnet(upgrades);
  const latest = current?.name === d.compatibility?.focus ? current : undefined;
  const plans = upgrades.filter(n => !n.zip && n.mainnet.state === 'proposed' && n !== latest);
  const proposed = new Set(plans.map(n => n.name));
  // Keep the Ironwood introduction alongside current deployments because the wallet exposes it as a separate feature.
  const earlier = new Set(upgrades.filter(n => n.historical && n.name !== 'NU6.3' && !proposed.has(n.name)).map(n => n.name));
  const names = d.compatibility?.upgrades ?? [];
  return { latest, plans, proposed, earlier, names, site: d };
}

type Context = ReturnType<typeof context>;

function decisions(b: WalletBuild, ctx: Context) {
  const rows = ctx.names.map((nu): WalletDecision => b.decisions.find(q => q.nu === nu)
    ?? { nu, status: 'unknown', reason: 'No reading for this build.', evidence: [] });
  return {
    primary: rows.filter(q => !ctx.proposed.has(q.nu) && !ctx.earlier.has(q.nu)),
    earlier: rows.filter(q => ctx.earlier.has(q.nu)),
    plans: rows.filter(q => ctx.proposed.has(q.nu)),
  };
}

function label(q: WalletDecision, latest: Context['latest'], compact: boolean): SafeHtml {
  const focus = q.nu === latest?.name;
  const name = q.nu === 'NU6.3' ? 'NU6.3 · Ironwood' : q.nu;
  return html`<span data-nu="${q.nu}" data-verdict="${q.status}"><b>${compact ? q.nu : name}${focus && !compact ? html` <small>${latest.retained ? 'Last known mainnet' : 'Latest mainnet'}</small>` : ''}</b> ${compact ? '' : glyph(icons[q.status])}${NU_LABELS[q.status]}</span>`;
}

function announcementSummary(d: SiteData, nu: string): SafeHtml {
  // A stale pointer or a marketing version cannot establish a current, exact match.
  const notes = d.sources?.find(s => s.id === 'brave-changelogs');
  const releases = d.compatibility!.current.filter(b => b.channel === 'release');
  const index = d.renderInputs?.changelogs.versionIndex ?? [];
  const eligible = releases.filter(b => !b.retained && b.version && b.tag === 'v' + b.version);
  const matched = (b: WalletBuild) => index.some(h => h.platform === b.platform && h.version === b.version && isIndexedVersion(h));
  const exact = eligible.filter(matched);
  const missing = eligible.filter(b => !matched(b)).map(b => PLATFORM_LABEL[b.platform] + ' ' + b.version);
  const states = exact.map(b => b.decisions.find(q => q.nu === nu)?.status ?? 'unknown');
  const count = (s: NuVerdict) => states.filter(status => status === s).length;
  const announced = count('announced'), conflicts = count('conflict'), negative = count('unsupported');
  const excluded = releases.length - eligible.length;
  const summary = notes?.lastOutcome !== 'ok' || notes.staleSince || notes.retainedSince || !notes.lastSuccessAt
    ? `Current ${nu} announcements are unverified. The platform release-note check is incomplete.`
    : !exact.length ? `Current ${nu} announcements are unverified. No fresh Release build has matching final notes.`
    : announced ? `Brave announced ${nu} support for ${announced} of ${plural(exact.length, 'current Release build')}.`
    : `We found no ${conflicts ? 'unambiguous' : 'explicit'} ${nu} support announcement in ${exact.length} matched final ${exact.length === 1 ? 'changelog' : 'changelogs'}.`;
  return html`<p><strong>${summary}</strong>
    ${conflicts ? html`<span class="warn-text">Sources conflict for ${plural(conflicts, 'build')}.</span>` : ''}
    ${negative ? html`<span class="warn-text">Brave reports ${plural(negative, 'build')} unsupported.</span>` : ''}
    ${missing.length ? html`<span>Final notes pending for ${missing.join(', ')}.</span>` : ''}
    ${excluded ? `Excluded ${plural(excluded, 'Release build')} with retained evidence or no exact tag.` : ''}
    Beta and Nightly show code evidence only.
  </p>`;
}

/** Render inside the existing platform/channel/desktop-target switcher. Never borrow another version's evidence. */
export function walletOverview(d: SiteData, platform: Platform, channel: Channel, version: string | null): SafeHtml {
  const b = d.compatibility?.current.find(x => x.id === walletId(platform, channel, version));
  if (!b) return html`<p class="nu-home">Network upgrade support is unverified for this build. <a href="${u('compatibility/')}">Compare builds</a></p>`;
  const ctx = context(d);
  const { primary } = decisions(b, ctx);
  const findings = primary.filter(q => q.nu === ctx.latest?.name || q.status !== 'unknown');
  return html`<div class="nu-home" data-overview-build="${b.id}">
    <div class="nu-heading"><h3>Network upgrades</h3>
      <a href="${u(walletPath(b))}">Build evidence<span aria-hidden="true"> →</span></a></div>
    ${b.retained ? html`<p class="warn-text">Last known reading${b.retainedSince ? html` · Retained since ${time(b.retainedSince)}` : ''}</p>` : ''}
    <div class="nu-cells">${primary.map(q => label(q, ctx.latest, false))}</div>
    ${findings.length ? html`<p class="nu-findings">${findings.map(q => html`<span><strong>${q.nu}</strong> · ${q.reason}</span>`)}</p>` : ''}
    ${walletActionSummary(d, b)}
    <p><a href="${u('compatibility/')}">Compare all builds</a></p>
  </div>`;
}

function proofLinks(evidence: WalletProof[]) {
  const byDate = new Map<string | null, WalletProof[]>();
  for (const e of evidence) {
    const group = byDate.get(e.checkedAt) ?? [];
    group.push(e);
    byDate.set(e.checkedAt, group);
  }
  return [...byDate].map(([date, links]) => html`<p class="nu-sources">
    <span>${date ? html`Checked ${time(date)}` : 'Check date unknown'}</span>
    ${links.map(e => ext(e.url, e.label))}
  </p>`);
}

/** Multiple unverified upgrades often share a single reason and the same references. */
function explanations(rows: WalletDecision[]): SafeHtml[] {
  const groups = new Map<string, { names: string[]; q: WalletDecision }>();
  for (const q of rows) {
    const key = JSON.stringify([q.status, q.reason, q.detail, q.evidence]);
    const group = groups.get(key) ?? { names: [], q };
    group.names.push(q.nu);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ names, q }) => html`<div class="nu-proof">
    <p><strong>${names.join(', ')}</strong> · ${q.reason}</p>
    ${q.detail ? html`<p>${q.detail}</p>` : ''}
    ${proofLinks(q.evidence)}
  </div>`);
}

function secondary(title: string, rows: WalletDecision[]) {
  return rows.length ? html`<div class="nu-plans"><strong>${title}</strong>${rows.map(q => label(q, undefined, true))}</div>${explanations(rows)}` : '';
}

function buildRow(b: WalletBuild, ctx: Context, history: boolean, mixed = false): SafeHtml {
  const { primary, earlier, plans } = decisions(b, ctx);
  const targets = b.targets.join(', ');
  return html`<details class="nu-row" id="${b.id}" data-nu-build="${b.id}">
    <summary>
      <span class="nu-tag">${history ? '' : CHANNEL_LABEL[b.channel]} <strong>${b.version ?? 'Version unknown'}</strong>${b.retained ? html` <span class="warn-text">Last known</span>` : ''}${mixed && targets ? html`<small>${targets}</small>` : ''}${b.pending ? html`<small>Tag check pending</small>` : ''}${b.prerelease ? html`<small>GitHub prerelease</small>` : ''}</span>
      <span class="nu-cells">${primary.map(q => label(q, ctx.latest, history))}</span>
      <span class="nu-toggle">Evidence</span>
    </summary>
    <div class="nu-evidence">
      <p>${PLATFORM_LABEL[b.platform]} ${CHANNEL_LABEL[b.channel]} · ${b.source ? ext(b.source, b.tag ?? 'Version source') : b.tag ?? 'Tag unknown'} · ${b.basis}${b.checkedAt ? html` · Tag checked ${time(b.checkedAt)}` : ' · No dated tag check'} · <a href="#${b.id}">Permalink</a></p>
      ${history ? '' : walletActionSummary(ctx.site, b, true)}
      ${b.retainedSince ? html`<p class="warn-text">Oldest retained input · ${time(b.retainedSince)}</p>` : ''}
      ${b.gaps?.length ? html`<p class="warn-text">Check limitations · ${b.gaps.join(' · ')}</p>` : ''}
      ${!mixed && targets ? html`<p>${targets}</p>` : ''}
      ${explanations(primary.toSorted((a, b) => Number(b.nu === ctx.latest?.name) - Number(a.nu === ctx.latest?.name)))}
      ${secondary('Earlier upgrades', earlier)}
      ${b.protocol?.names.length ? html`<p>${ext(b.protocol.url, 'Library declarations')} · ${b.protocol.names.join(', ')} · Checked ${time(b.protocol.checkedAt)}. A library declaration alone cannot establish wallet behavior.</p>` : ''}
      ${secondary('Proposals', plans)}
    </div>
  </details>`;
}

function historyLinks(history: WalletBuild[]) {
  return html`<section class="block" id="history" aria-labelledby="nu-history">
    <h2 id="nu-history">Version history</h2>
    <p class="muted">Choose a platform and channel to look up another build. Historical code checks run in batches. A pending check can still have release notes.</p>
    <p class="fine">${history.filter(b => b.checkedAt).length.toLocaleString('en-US')} of ${history.length.toLocaleString('en-US')} historical rows have a dated code check. A tag can appear on several platforms. A check does not verify a payment.</p>
    <div class="nu-archives">${PLATFORMS.map(p => html`<div id="history-${p}"><h3>${PLATFORM_LABEL[p]}</h3>
      ${CHANNELS.map(c => {
        const rows = history.filter(b => b.platform === p && b.channel === c);
        const limited = rows.filter(b => !b.pending && (b.gaps?.length || b.retained)).length;
        const retry = rows.filter(b => b.pending && b.retrying).length;
        const pending = rows.filter(b => b.pending).length - retry;
        const checked = rows.filter(b => !b.pending && b.checkedAt && !b.gaps?.length && !b.retained).length;
        const unchecked = rows.length - checked - retry - pending - limited;
        const counts = [`${checked} checked`, pending && `${pending} pending`, retry && `${retry} retrying`,
          limited && `${limited} limited`, unchecked && `${unchecked} undated`].filter(Boolean).join(' · ');
        return html`<a href="${archivePath(p, c)}"><span class="vh">${PLATFORM_LABEL[p]} </span>${CHANNEL_LABEL[c]} <span>${rows.length}</span></a>
          ${rows.length ? html`<p class="fine">${counts}</p>` : ''}`;
      })}
    </div>`)}</div>
  </section>`;
}

function archiveRows(builds: WalletBuild[], ctx: Context): SafeHtml {
  if (!builds.length) return html`<p class="empty">No other builds recorded for this platform and channel.</p>`;
  const series = new Map<string, WalletBuild[]>();
  for (const b of builds.sort((a, b) => compareVersions(b.version ?? '', a.version ?? ''))) {
    const name = b.version?.split('.').slice(0, 2).join('.') || 'unknown';
    const group = series.get(name) ?? [];
    group.push(b);
    series.set(name, group);
  }
  return html`<nav class="nu-nav" aria-label="Version series">${[...series.keys()].map(s => html`<a href="#series-${s}">${s}</a>`)}</nav>
    ${[...series].map(([s, group]) => html`<section class="block nu-archive" id="series-${s}"><h2>${s} · ${plural(group.length, 'build')}</h2>
      <div class="nu-grid">${group.map(b => buildRow(b, ctx, true))}</div></section>`)}`;
}

export function compatibilityPage(d: SiteData, filter?: Archive): SafeHtml {
  const model = d.compatibility;
  if (!model) return html`<h1>Wallet compatibility</h1><p>Upgrade support is unverified. This snapshot contains no build checks.</p><a href="${u('upstream/#network-h')}">Network evidence</a>`;
  const ctx = context(d);
  const { latest, plans } = ctx;
  const builds = filter ? model.history.filter(b => b.platform === filter.platform && b.channel === filter.channel) : model.current;
  return html`<div class="nu-page">
  <div class="page-head">
    ${filter ? html`<p data-current-builds="${model.current.filter(b => b.platform === filter.platform && b.channel === filter.channel).map(b => b.id).join(' ')}" class="crumbs"><a href="${u('compatibility/')}">Wallet compatibility</a> / <a href="${u('compatibility/#history')}">Version history</a></p>` : ''}
    <h1>${filter ? `${PLATFORM_LABEL[filter.platform]} ${CHANNEL_LABEL[filter.channel]} history` : 'Wallet compatibility'}</h1>
    <p class="lede">${filter ? 'Other recorded Brave builds' : 'Compare Brave Wallet builds'} across Zcash network upgrades (NUs). Select a build to see what the sources confirm.</p>
  </div>
  <div class="nu-context">
    ${latest ? html`<p><strong>${latest.retained ? 'Last known mainnet upgrade' : 'Latest mainnet upgrade'} · ${latest.name}</strong>
      · ${latest.mainnet.activatedOn ? html`Activated ${time(latest.mainnet.activatedOn)} · ` : ''}Block ${latest.mainnet.height?.toLocaleString('en-US')}
      · ${ext(latest.mainnet.evidence, latest.mainnet.state === 'settled' ? 'Settlement record' : 'Activation report')} · Checked ${time(latest.mainnet.checkedAt)}</p>` : html`<p>Latest mainnet upgrade unverified.</p>`}
    ${filter ? html`<p>GitHub packages can appear before a public rollout. Check <a href="${u('compatibility/#' + filter.platform)}">current builds</a> for the version Brave lists for your device.</p>` : ''}
    ${latest && !filter ? announcementSummary(d, latest.name) : ''}
    <p>Network activation alone cannot confirm that a wallet can send, receive or recover funds. <a href="${u('upstream/#network-h')}">Network evidence</a></p>
  </div>
  <nav class="nu-nav" aria-label="Compatibility sections">
    ${filter ? html`<a href="${u('compatibility/#' + filter.platform)}">Current builds</a>` : PLATFORMS.map(p => html`<a href="#${p}">${PLATFORM_LABEL[p]}</a>`)}
    <a href="${filter ? u('compatibility/#history') : '#history'}">Version history</a>
    <a href="#method">Status guide</a>
    ${plans.length ? html`<a href="#proposals">Proposals</a>` : ''}
    <a href="${u('data/compatibility.json')}" download>Download JSON</a>
  </nav>
  ${filter ? archiveRows(builds, ctx) : html`
    ${PLATFORMS.map(p => {
      const platform = builds.filter(b => b.platform === p);
      return html`<section class="block" id="${p}"><h2>${PLATFORM_LABEL[p]}</h2>
        ${platform.length ? html`<div class="nu-grid">${platform.map(b => buildRow(b, ctx, false, platform.some(a => a.channel === b.channel && a.id !== b.id)))}</div>` : html`<p>Builds unverified.</p>`}
      </section>`;
    })}
    ${historyLinks(model.history)}`}
  ${plans.length ? html`<section class="block" id="proposals"><h2>Proposed upgrades</h2>
    <p class="muted">Planning discussions do not establish support. Each build’s evidence includes these proposals separately.</p>
    ${plans.map(n => html`<p><a href="${u('upstream/#' + n.id)}">${n.name} · ${n.title}</a></p>`)}
  </section>` : ''}
  <section class="block" id="method"><h2>How to read the evidence</h2>
    <dl class="nu-guide">${(Object.keys(meanings) as NuVerdict[]).map(s => html`<div><dt>${glyph(icons[s])} ${NU_LABELS[s]}</dt><dd>${meanings[s]}</dd></div>`)}</dl>
    <p class="fine">Mainnet QA requires a dated public test for the same build, target, action and network upgrade. Sending, confirmation, receiving and recovery are separate checks. <a href="${u('data/wallet-actions.json')}">Wallet action data</a></p>
    <p class="fine">The tracker checks public sources for each build separately. Results do not carry over to the next release. Last known readings are retained from an earlier check.</p>
    ${model.pendingTags ? html`<p class="fine">${plural(model.pendingTags, 'tag')} pending across the archive. Current builds are checked first.</p>` : ''}
    ${model.unmappedTags.length ? html`<details><summary>${plural(model.unmappedTags.length, 'tag')} without a platform or channel match</summary><p>${model.unmappedTags.join(', ')}</p></details>` : ''}
  </section>
</div>`;
}
