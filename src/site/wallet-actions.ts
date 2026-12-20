import { WALLET_ACTIONS, WALLET_QA, type WalletAction, type WalletQa } from '../../config/wallet-qa.ts';
import type { SiteData } from '../derive/index.ts';
import { desktopTargets, hasBuildPointer, isRetainedBuild } from '../lib/desktop-targets.ts';
import { latestMainnet } from '../lib/network-upgrades.ts';
import { walletId, walletPath, type WalletBuild } from '../lib/wallet-compatibility.ts';
import { ext, html, PLATFORM_NAME, time, u } from './components.ts';
import type { SafeHtml } from './html.ts';

const labels = { verified: 'Verified in QA', failed: 'QA failed', conflict: 'Conflicting QA', unverified: 'Unverified' };
const actions = Object.keys(WALLET_ACTIONS) as WalletAction[];

function instant(value: string): number {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return NaN;
  const iso = new Date(t).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? t : NaN;
}

function checksFor(d: SiteData, b: WalletBuild, records: readonly WalletQa[]) {
  const { id, channel, platform, version, tag } = b;
  const upgrades = d.upstream.upgrades ?? [];
  const latest = latestMainnet(upgrades);
  // A dispute about a later activation must not make an earlier test current again.
  const disputed = upgrades.some(({ mainnet }) => mainnet.conflict &&
    (mainnet.lastConfirmed?.height ?? mainnet.height ?? Infinity) >= (latest?.mainnet.height ?? 0));
  const nu = latest && latest.name === d.compatibility?.focus && !latest.retained && !disputed &&
    Date.parse(latest.mainnet.checkedAt) <= Date.parse(d.generatedAt) ? latest.name : null;
  const base = d.channels.find(v => v.platform === platform && v.channel === channel);
  const targets = !base || !hasBuildPointer(base) ? [] : platform === 'desktop'
    ? desktopTargets(base).filter(t => t.version === version && b.targets.includes(t.label))
      .map(t => ({ target: t.os, label: t.label, carried: t.carried }))
    : [{ target: platform, label: PLATFORM_NAME[platform],
      carried: isRetainedBuild(base) || base.tag !== tag || base.version !== version }];
  const current = id === walletId(platform, channel, version) && d.compatibility?.current.some(v =>
    v.id === id && v.tag === tag && !v.pending && !v.retained);
  const exact = current && !b.retained && !b.pending && version && /^\d+\.\d+\.\d+$/.test(version) && tag === 'v' + version;
  const reason = !nu ? 'The active upgrade is unverified.' :
    !exact || !targets.some(t => !t.carried) ? 'The build or target evidence is incomplete or out of date.' : null;
  const activation = latest?.mainnet.activatedOn;
  const eligible = reason ? [] : records.filter(q =>
    q.network === 'mainnet' && q.nu === nu && q.platform === platform && q.channel === channel && q.tag === tag &&
    (q.result === 'pass' || q.result === 'fail') && q.scope?.trim() &&
    /^https:\/\/github\.com\/brave\/(?:brave-browser\/issues|brave-core\/pull)\/[1-9]\d*#issuecomment-[1-9]\d*$/.test(q.url) &&
    (!activation || instant(q.testedAt) >= Date.parse(activation)) &&
    instant(q.testedAt) <= instant(q.reviewedAt) && instant(q.reviewedAt) <= Date.parse(d.generatedAt));
  return {
    id, platform, channel, version, tag, nu, reason,
    targets: targets.map(({ target, label, carried }) => ({
      target, label, carried,
      checks: actions.map(action => {
        const evidence = carried ? [] : eligible.filter(q => q.target === target && q.action === action);
        const pass = evidence.some(q => q.result === 'pass');
        const fail = evidence.some(q => q.result === 'fail');
        const status: keyof typeof labels = pass && fail ? 'conflict' : pass ? 'verified' : fail ? 'failed' : 'unverified';
        return { action, status, evidence };
      }),
    })),
  };
}

export function walletActionData(d: SiteData, records = WALLET_QA) {
  return {
    schema: 1, generatedAt: d.generatedAt, network: 'mainnet', actions: WALLET_ACTIONS,
    current: (d.compatibility?.current ?? []).map(b => checksFor(d, b, records)),
  };
}

const featureChecks: Record<string, { label: string; actions: WalletAction[] }> = {
  accounts: { label: 'Transparent transfers', actions: ['send-transparent', 'confirm-transparent', 'receive-transparent'] },
  shielded: { label: 'Shielded transfers and recovery', actions: ['send-shielded', 'confirm-shielded', 'receive-shielded', 'scan', 'restore'] },
  shielding: { label: 'Shielding', actions: ['shield'] },
  unshielding: { label: 'Unshielding', actions: ['unshield'] },
  migration: { label: 'Migration', actions: ['migrate'] },
  sync: { label: 'Balance scan', actions: ['scan'] },
  addresses: { label: 'Receipt and tu sends', actions: ['receive-shielded', 'send-tu', 'confirm-tu'] },
};

export function walletFeatureSummary(d: SiteData, b: WalletBuild, id: string, records = WALLET_QA): SafeHtml {
  const feature = featureChecks[id];
  return feature ? renderChecks(d, b, false, records, feature) : html``;
}

export function walletActionSummary(d: SiteData, b: WalletBuild, expanded = false, records = WALLET_QA): SafeHtml {
  return renderChecks(d, b, expanded, records);
}

function renderChecks(d: SiteData, b: WalletBuild, expanded: boolean, records: readonly WalletQa[], feature?: typeof featureChecks[string]): SafeHtml {
  const selected = feature?.actions ?? actions;
  const { nu, targets, reason } = checksFor(d, b, records);
  const tested = targets.flatMap(t => t.checks.filter(c => c.evidence.length && selected.includes(c.action))
    .map(c => ({ ...c, label: t.label })));
  const heading = nu ? nu + ' mainnet QA' : 'Mainnet QA';
  const link = html`<a href="${u(walletPath(b))}">${heading}</a>`;
  if (!tested.length) {
    if (feature) return html`<p class="pc-ev">${link} · ${feature.label} unverified</p>`;
    return html`<p class="fine wallet-qa"><strong>${heading}</strong> · Unverified. ${reason ?? (expanded
      ? 'No matching public test is linked for submission, mined confirmation, receipt, scanning, restore, shielding, unshielding or migration. Sends to tu addresses are checked separately.'
      : 'No matching public test is linked for this build.')}</p>`;
  }
  return html`<div class="fine wallet-qa">
    <strong>${expanded ? heading : link}</strong>
    ${tested.map(c => html`<p class="${c.status === 'verified' ? '' : 'warn-text'}">${c.label} · ${WALLET_ACTIONS[c.action]} · ${labels[c.status]}
      ${c.evidence.map(e => html`<br>${ext(e.url, e.result === 'pass' ? 'Pass' : 'Fail')} · ${time(e.testedAt)} · ${e.scope}${expanded ? html` · Reviewed ${time(e.reviewedAt)}` : ''}`)}</p>`)}
    Results apply only to the listed tests and targets.
  </div>`;
}
