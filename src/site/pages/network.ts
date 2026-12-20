import type { SiteData } from '../../derive/index.ts';
import { chainLabel, latestMainnet, networkUpgrades, REVIEW_DATE, type ChainState, type NetworkUpgrade } from '../../lib/network-upgrades.ts';
import { ext, glyph, html, time, u } from '../components.ts';

const core = 'https://github.com/brave/brave-core/blob/v1.101.63/components/brave_wallet/browser/zcash/';
const mainnetSchedule = (rows: NetworkUpgrade[]) =>
  rows.filter(r => !r.retained && r.mainnet.state === 'scheduled').sort((a, b) => a.mainnet.height! - b.mainnet.height!)[0];

export function networkSummary(up: SiteData['upstream'], asOf?: string) {
  const rows = networkUpgrades(up, asOf);
  const current = latestMainnet(rows);
  const settled = rows.filter(r => !r.historical && r.mainnet.state === 'settled').at(-1);
  const upcoming = mainnetSchedule(rows);
  return html`<li>${glyph(current ? 'available' : 'not-verified')}<div>
    <strong>${current ? html`${current.name} ${current.mainnet.state} on mainnet · block ${current.mainnet.height?.toLocaleString('en-US')}` : 'Mainnet settlement unverified'}</strong>
    ${current?.retained ? html`<p class="warn-text">Last known reading · ${time(current.checkedAt)}</p>` : ''}
    ${current?.mainnet.state === 'activated' ? html`<p>${ext(current.mainnet.evidence, 'Activation report')}${current.mainnet.reportedAt ? html` · ${time(current.mainnet.reportedAt)}` : ''}.
      ${settled ? html`${ext(settled.mainnet.evidence, settled.name + ' settled on mainnet')}. ${current.name} settlement unverified.` : 'Mainnet settlement unverified.'}</p>` : ''}
    <p>${upcoming ? html`${upcoming.name} mainnet ${chainLabel(upcoming.mainnet)}. Testnet ${chainLabel(upcoming.testnet)}.
      ${upcoming.reviewed ? 'Reviewed' : 'Checked'} ${time(upcoming.mainnet.checkedAt)}.` : 'Next mainnet upgrade unverified.'}
      <a href="${u('upstream/#network-h')}">Network evidence</a></p>
    <strong><a href="${u('compatibility/')}">Check Brave Wallet support by build</a></strong>
  </div></li>`;
}

function chain(title: string, state: ChainState, document: string) {
  const label = state.basis === 'protocol-record' ? 'Protocol record' : state.state === 'settled' ? 'Settlement record'
    : state.evidence === document ? 'Specification' : 'Activation report';
  return html`<p><strong>${title}</strong> · ${chainLabel(state)}<br>
    ${state.activatedOn ? html`Activated ${time(state.activatedOn)}<br>` : ''}
    <span class="muted">${ext(state.evidence, label)} · checked ${time(state.checkedAt)}</span></p>`;
}

export function networkSection(up: SiteData['upstream'], asOf?: string) {
  const rows = networkUpgrades(up, asOf);
  const protocol = up.protocol;
  const format = (fields: string[]) => fields.length ? fields.join(', ') : 'no PQ flag found';
  return html`<section class="block" aria-labelledby="network-h">
    <h2 id="network-h">Network upgrades</h2>
    <p><strong><a href="${u('compatibility/')}">Check Brave Wallet support by build</a></strong> · A network activation alone does not establish wallet support.</p>
    <p>Heights are block numbers. A deployment ZIP can remain in draft after activation. We track activation reports separately from settlement in the ${ext('https://zips.z.cash/', 'ZIP index')}. ${!mainnetSchedule(rows) ? 'Next mainnet upgrade unverified.' : ''}</p>
    <div class="facet-grid">${rows.filter(r => r.zip).reverse().map(r => html`
      <section class="facet" aria-labelledby="${r.id}">
        <h3 id="${r.id}">${r.name} · ${r.title}${r.historical ? ' (historical)' : ''}</h3>
        <p>${ext(r.document, 'ZIP ' + Number(r.zip))} · ${r.status} · ${r.reviewed ? 'Reviewed' : 'Checked'} ${time(r.checkedAt)}</p>
        ${r.retained ? html`<p class="warn-text">Last known evidence only. The latest check was incomplete.</p>` : ''}
        ${chain('Mainnet', r.mainnet, r.document)}
        ${chain('Testnet', r.testnet, r.document)}
      </section>`)}
    </div>
    ${rows.some(r => !r.zip) ? html`<h3>Planning discussions</h3>
    <p class="muted">These issues describe proposed work. Activation dates and Brave adoption remain unverified. Reviewed ${time(REVIEW_DATE)}.</p>
    <ul class="plain">${rows.filter(r => !r.zip).map(r => html`<li id="${r.id}">${ext(r.document, r.name)} · ${r.title}
      ${r.planning ? html` · ${ext(r.planning, 'Wallet library discussion')}` : ''}</li>`)}</ul>` : ''}
    <h3>What the network evidence tells us about Brave</h3>
    <p>${ext('https://zips.z.cash/zip-0218', 'ZIP 218')} changed the target block interval from 75 to 25 seconds at NU7.
      ${ext('https://zips.z.cash/zip-0280', 'ZIP 280')} retains v5 and v6 transactions and adds v7.</p>
    <p>Brave ${ext('https://github.com/brave/brave-core/blob/v1.101.63/DEPS#L61', '1.101.63')} pins a library with a
      ${ext('https://github.com/brave/librustzcash/blob/f01f50d64214278552edbe4a34b9049244ce03c1/components/zcash_protocol/src/consensus.rs#L749-L755', 'placeholder NU7 branch ID')}.
      The wallet gets the branch ID at runtime in its
      ${ext(core + 'zcash_complete_transaction_task_v5.cc#L114-L138', 'v5')} and
      ${ext(core + 'zcash_complete_transaction_task_v6.cc#L128-L152', 'v6')} paths.
      A library constant alone cannot establish that sends succeed or fail.</p>
    <p>For this build, we have not verified v7 creation, post-quantum address support, scanning, recovery or the deployed server.
      ${ext('https://zips.z.cash/zip-0219', 'Sapling deposit restrictions')} and ${ext('https://zips.z.cash/zip-0318', 'scheduled Orchard migration')} are distinct from
      ${ext(core + 'zcash_create_orchard_to_ironwood_transaction_task.cc#L139-L201', 'Brave’s Orchard to Ironwood transfer code')}.</p>
    <h3 id="light-client">Light-client protocol</h3>
    <p>${ext('https://github.com/zcash/lightwallet-protocol/pull/39', 'Protocol change #39')} added two post-quantum capability flags to LightdInfo.
      ${protocol ? html`${protocol.retained ? 'Last known comparison' : 'Compared'} ${time(protocol.checkedAt)}.
        ${ext(protocol.upstream.url, 'Upstream')} · ${format(protocol.upstream.fields)}.
        ${ext(protocol.brave.url, 'Brave master')} · ${format(protocol.brave.fields)}.`
      : html`The ${ext('https://github.com/brave/brave-core/blob/3a19ab1554ded24b22977c72a633e610f71aa76b/components/services/brave_wallet/public/proto/zcash_grpc_data.proto#L124-L140', 'Brave source reviewed on ' + REVIEW_DATE)} lacked these flags. A current comparison is unavailable.`}</p>
  </section>`;
}
