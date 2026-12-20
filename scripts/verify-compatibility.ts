// Offline gate over the published artifacts. Reconcile pointers, evidence and fixed
// renderer markers without running browser scripts or fetching remote pages.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SiteData } from '../src/derive/index.ts';
import { isFinalNuLine, nuStatements } from '../src/derive/nu-statements.ts';
import { isIndexedVersion } from '../src/ingest/sources/changelogs.ts';
import { desktopTargets, expandBuildTargets } from '../src/lib/desktop-targets.ts';
import { CHANNELS, PLATFORMS } from '../src/lib/types.ts';
import { NU_LABELS, walletId, type WalletBuild, type WalletDecision } from '../src/lib/wallet-compatibility.ts';
import { CHANNEL_NAME, PLATFORM_NAME } from '../src/site/components.ts';
import { escapeHtml } from '../src/site/html.ts';

function equalKeys(actual: string[], expected: string[], what: string) {
  assert.equal(new Set(actual).size, actual.length, 'duplicate ' + what);
  assert.deepEqual([...actual].sort(), [...expected].sort(), what);
}

function https(url: string) {
  const parsed = new URL(url);
  assert.ok(parsed.protocol === 'https:' && !parsed.username && !parsed.password, 'invalid compatibility source');
  return parsed.href;
}

/** Check original scope, text, source revision and exact line including negative and
 * qualified statements. The display label is never treated as a source document. */
function declarations(site: SiteData, build: WalletBuild, decision: WalletDecision) {
  const notes = site.renderInputs?.changelogs;
  const live = (notes?.entries ?? []).filter(line => line.platform === build.platform && line.version === build.version
    && notes!.files.some(f => f.platform === line.platform && f.file === line.file && f.commitSha === line.commitSha)
    && notes!.evidence.some(e => !e.goneSince && e.kind === 'changelog' && e.source === line.file &&
      e.platform === line.platform && e.version === line.version && e.text === line.text));
  const result = nuStatements(live, build, decision.nu);
  const expected = result.evidence.map(e => JSON.stringify([e.url, e.text])).sort();
  const cited = decision.evidence.filter(e => e.url.startsWith('https://github.com/brave/brave-browser/blob/'))
    .map(e => JSON.stringify([e.url, e.label])).sort();
  assert.deepEqual(cited, expected, 'missing scoped release evidence or invalid citation ' + build.id + ' ' + decision.nu);
  return result.state;
}

/** Build a second inventory from package platforms and pinned headings. Comparing
 * the rendered pages with their own model cannot reveal an omitted archive. */
function verifyArchive(site: SiteData) {
  const model = site.compatibility!;
  const inputs = site.renderInputs;
  assert.ok(inputs?.packages && inputs.changelogs.entries, 'missing source inventory');
  const current = new Set(model.current.map(b => b.id));
  const expected = new Map<string, { source: string; prerelease?: boolean }>();
  const unmapped: string[] = [];
  const exact = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
  for (const row of inputs.packages) {
    if (!exact.test(row.version)) continue;
    const assets = new Set(row.walletPlatforms);
    const platforms = PLATFORMS.filter(p => p === 'desktop'
      ? ['windows', 'macos', 'linux'].some(os => assets.has(os)) : assets.has(p));
    if (!row.channel || !CHANNELS.includes(row.channel) || row.tag !== 'v' + row.version || !platforms.length) {
      unmapped.push(row.tag);
      continue;
    }
    for (const p of platforms) {
      const id = walletId(p, row.channel, row.version);
      if (!current.has(id)) expected.set(id, {
        source: 'https://github.com/brave/brave-browser/releases/tag/' + row.tag, prerelease: row.prereleaseFlag,
      });
    }
  }
  const headings = inputs.changelogs.versionIndex ?? inputs.changelogs.entries.filter(e => e.zcashRelated && isFinalNuLine(e));
  for (const h of headings) {
    if (!isIndexedVersion(h)) continue;
    const id = walletId(h.platform, 'release', h.version);
    if (!current.has(id) && !expected.has(id)) expected.set(id, { source: h.permalink });
  }
  equalKeys(model.unmappedTags, unmapped, 'unmapped package coverage');
  equalKeys(model.history.map(b => b.id), [...expected.keys()], 'archive inventory');
  for (const b of model.history) {
    const source = expected.get(b.id)!;
    assert.equal(b.source, source.source, 'archive source ' + b.id);
    assert.equal(!!b.prerelease, !!source.prerelease, 'archive package status ' + b.id);
  }
}

function hasTaggedEvidence(site: SiteData, build: WalletBuild, d: WalletDecision) {
  const prefix = 'https://github.com/brave/brave-core/blob/' + build.tag + '/components/brave_wallet/';
  const flag = d.evidence.find(p => p.url.split('#')[0] === prefix + 'common/features.cc');
  if (flag && d.nu === 'NU6.3') {
    const rows = site.desktopVariants?.find(v => v.build.platform === build.platform && v.build.channel === build.channel && v.build.tag === build.tag)?.rows ?? site.capabilities;
    if (rows.some(r => r.id === 'ironwood' && r.cells.some(c => c.platform === build.platform &&
      c.channel === build.channel && c.version === build.version && c.claim?.tag === build.tag &&
      ['available', 'in-build'].includes(c.status) && c.evidence.some(e => e.kind === 'flag' &&
        !e.unknown && !e.contrary && e.text.includes('kZCashIronwoodEnabled') && e.url === flag.url)))) return true;
  }
  // Network numbering and transaction format numbering are independent. A send
  // task alone is insufficient without both dispatch and serialization evidence.
  const format = d.nu === 'NU5' ? '5' : d.nu === 'NU6.3' ? '6' : d.nu === 'NU8' ? '7' : null;
  const at = (file: string) => d.evidence.find(p => p.url.split('#')[0] === prefix + 'browser/zcash/' + file);
  const send = at('zcash_wallet_service.cc');
  return format !== null && !!send?.checkedAt && !!at('zcash_serializer.cc')?.checkedAt &&
    new RegExp('\\bv' + format + '\\b', 'i').test(send.label);
}

function verifyDecision(site: SiteData, b: WalletBuild, d: WalletDecision) {
  const key = b.id + ' ' + d.nu;
  assert.ok(Object.hasOwn(NU_LABELS, d.status) && d.reason.trim(), 'invalid decision ' + key);
  assert.ok(Array.isArray(d.evidence), 'missing evidence list ' + key);
  for (const proof of d.evidence) {
    assert.ok(proof.label.trim() && (proof.checkedAt === null || Number.isFinite(Date.parse(proof.checkedAt))), 'invalid evidence ' + key);
    const link = https(proof.url);
    if (link.startsWith('https://github.com/brave/brave-core/blob/')) {
      assert.ok(b.tag && link.startsWith('https://github.com/brave/brave-core/blob/' + b.tag + '/'), 'cross-build evidence ' + key);
    }
  }
  if (d.status === 'unknown') {
    assert.equal(declarations(site, b, d), 'unknown', 'missing release decision ' + key);
    return;
  }
  assert.ok(b.version && /^\d+\.\d+\.\d+$/.test(b.version) && b.tag === 'v' + b.version && d.evidence.length, 'unproven verdict ' + key);
  const stated = declarations(site, b, d);
  if (d.status === 'partial') {
    assert.ok(stated === 'partial' || (stated === 'unknown' && hasTaggedEvidence(site, b, d)), 'missing direct feature evidence ' + key);
  } else {
    assert.equal(stated, d.status === 'announced' ? 'supported' : d.status, 'missing scoped release evidence ' + key);
  }
}

function anchors(html: string) {
  return new Set([...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
}

/** Only the fixed routes from the compatibility template may be read from disk.
 * Never open a path supplied in a link or in collected upstream data. */
function verifyLinks(html: string, path: string, base: string, main: Set<string>, upstream: Set<string>) {
  const here = path ? anchors(html) : main;
  const body = html.split('<div class="nu-page">')[1]?.split('</main>')[0];
  assert.ok(body, 'missing compatibility page ' + path);
  for (const [, href] of body.matchAll(/<a href="([^"]+)"/g)) {
    if (href.startsWith('https://')) continue;
    const [route, id] = href.split('#');
    if ((route === base + 'data/compatibility.json' || route === base + 'data/wallet-actions.json') && !id) continue;
    if (route === base + 'compatibility/' && !id) continue;
    if (!id && PLATFORMS.some(p => CHANNELS.some(c => route === base + 'compatibility/' + p + '/' + c + '/'))) continue;
    const target = !route ? here : route === base + 'compatibility/' ? main : route === base + 'upstream/' ? upstream : null;
    assert.ok(target?.has(id), 'unresolved compatibility link ' + href);
  }
}

/** Examine only the tracker's escaped row template. Pair every verdict with its own
 * build and upgrade so swapping otherwise valid cards cannot pass a global count. */
function verifyPage(root: string, path: string, builds: WalletBuild[], main: Set<string>, upstream: Set<string>) {
  const html = readFileSync(join(root, 'compatibility', path, 'index.html'), 'utf8');
  const base = /href="(\/[^"]*?)data\/compatibility\.json" download/.exec(html)?.[1];
  assert.ok(base, 'missing compatibility download ' + path);
  verifyLinks(html, path, base, main, upstream);
  if (!path) {
    for (const p of PLATFORMS) {
      const section = html.split('<section class="block" id="' + p + '">')[1]?.split('</section>')[0];
      assert.ok(section?.includes('<h2>' + PLATFORM_NAME[p] + '</h2>'), 'missing platform heading ' + p);
      for (const b of builds.filter(b => b.platform === p)) {
        assert.ok(section.includes(' data-nu-build="' + b.id + '"'), 'wrong platform section ' + b.id);
      }
      for (const c of CHANNELS) {
        assert.ok(html.includes('href="' + base + 'compatibility/' + p + '/' + c + '/"'), 'missing archive link ' + p + '/' + c);
      }
    }
  } else {
    const p = PLATFORMS.find(p => path.startsWith(p + '/'))!;
    const c = CHANNELS.find(c => path.endsWith('/' + c))!;
    assert.ok(html.includes('<h1>' + PLATFORM_NAME[p] + ' ' + CHANNEL_NAME[c] + ' history</h1>'), 'wrong archive heading ' + path);
    assert.ok(html.includes('href="' + base + 'compatibility/#' + p + '"'), 'missing current builds link ' + path);
  }
  const expected = new Map(builds.map(b => [b.id, b]));
  const rows = html.split('<details').slice(1).filter(s => s.slice(0, s.indexOf('>')).includes(' data-nu-build="'));
  assert.equal(rows.length, builds.length, 'wrong compatibility row count ' + path);
  const count = builds.reduce((sum, b) => sum + b.decisions.length, 0);
  assert.equal(html.split(' data-nu-build="').length - 1, builds.length, 'unexpected build marker ' + path);
  for (const attr of [' data-nu="', ' data-verdict="']) assert.equal(html.split(attr).length - 1, count, 'wrong decision count ' + path);
  for (const row of rows) {
    const header = row.slice(0, row.indexOf('>'));
    const id = / data-nu-build="([^"]+)"/.exec(header)?.[1] ?? '';
    const b = expected.get(id);
    assert.ok(b && header.includes(' id="' + id + '"'), 'wrong compatibility row ' + path + id);
    expected.delete(id);
    const end = row.indexOf('</details>');
    assert.ok(end > 0, 'unterminated compatibility row ' + id);
    const body = row.slice(header.length + 1, end);
    const heading = (path ? '' : CHANNEL_NAME[b.channel]) + ' <strong>' + (b.version ?? 'Version unknown') + '</strong>';
    assert.ok(body.includes('<span class="nu-tag">' + heading), 'wrong version or channel ' + id);
    assert.equal(body.includes('<span class="warn-text">Last known</span>'), b.retained, 'retained status ' + id);
    assert.equal(body.includes('<small>Tag check pending</small>'), !!b.pending, 'pending status ' + id);
    assert.equal(body.includes('<small>GitHub prerelease</small>'), !!b.prerelease, 'prerelease marker ' + id);
    assert.ok(body.includes(escapeHtml(b.targets.join(', '))), 'missing build targets ' + id);
    assert.ok(body.includes('href="#' + id + '"'), 'missing permalink ' + id);
    if (b.source) assert.ok(body.includes('href="' + escapeHtml(https(b.source)) + '"'), 'missing source ' + id);
    const explanations = new Map<string, string>();
    for (const part of body.split('<div class="nu-proof">').slice(1)) {
      const text = part.split('</div>')[0];
      const names = /<p><strong>([^<]+)<\/strong>/.exec(text)?.[1];
      assert.ok(names, 'missing upgrade proof heading ' + id);
      for (const name of names.split(', ')) {
        assert.ok(!explanations.has(name), 'duplicate explanation ' + id + ' ' + name);
        explanations.set(name, text);
      }
    }
    equalKeys([...explanations.keys()], b.decisions.map(d => d.nu), 'rendered explanations ' + id);
    const markers = [...body.matchAll(/<span data-nu="([^"]+)" data-verdict="([^"]+)"[^>]*>/g)];
    equalKeys(markers.map(m => m[1]), b.decisions.map(d => d.nu), 'rendered upgrades ' + id);
    for (const d of b.decisions) {
      const marker = markers.find(m => m[1] === d.nu)!;
      const key = id + ' ' + d.nu;
      assert.equal(marker[2], d.status, 'rendered verdict ' + key);
      const label = body.slice(marker.index + marker[0].length).split('</span>', 1)[0];
      assert.equal(/^<b>(NU[\d.]+)(?: |<)/.exec(label)?.[1], d.nu, 'rendered upgrade label ' + key);
      assert.ok(label.endsWith(NU_LABELS[d.status]), 'rendered verdict label ' + key);
      const explanation = explanations.get(d.nu)!;
      assert.ok(explanation.includes(' · ' + escapeHtml(d.reason) + '</p>'), 'rendered reason ' + key);
      if (d.detail) assert.ok(explanation.includes('<p>' + escapeHtml(d.detail) + '</p>'), 'rendered detail ' + key);
      // Keep every label and its timestamp attached to its actual destination.
      const citations = explanation.split('<p class="nu-sources">').slice(1).flatMap(fragment => {
        const part = fragment.split('</p>', 1)[0];
        const date = /<span>Checked <time datetime="([^"]+)"/.exec(part)?.[1] ?? null;
        assert.ok(date || part.includes('<span>Check date unknown</span>'), 'missing evidence date ' + key);
        return [...part.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m => JSON.stringify([m[1], m[2], date]));
      });
      const expected = d.evidence.map(p => JSON.stringify([escapeHtml(https(p.url)), escapeHtml(p.label), p.checkedAt]));
      assert.deepEqual(citations.sort(), expected.sort(), 'wrong evidence link or date ' + key);
    }
  }
  return count;
}

export function verifyCompatibility(root: string, site: SiteData): number {
  const json = join(root, 'data', 'compatibility.json');
  const matrix = site.compatibility;
  if (!matrix) {
    assert.ok(site.schema === 1 && !Object.hasOwn(site, 'compatibility') && site.rulesVersion === undefined && !site.renderInputs &&
      !existsSync(json), 'missing wallet compatibility');
    return 0;
  }
  assert.ok(Number.isFinite(Date.parse(site.generatedAt)) && Number.isSafeInteger(site.rulesVersion), 'missing compatibility generation');
  assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')),
    { generatedAt: site.generatedAt, rulesVersion: site.rulesVersion, ...matrix }, 'compatibility JSON differs from published site');
  assert.ok(matrix.upgrades.length && matrix.upgrades.every(n => /^NU[1-9]\d*(?:\.\d+)?$/.test(n)), 'invalid upgrade list');
  equalKeys(matrix.upgrades, (site.upstream.upgrades ?? []).map(u => u.name), 'compatibility upgrade coverage');
  const eligible = (site.upstream.upgrades ?? []).filter(u => !u.historical && u.mainnet.height !== null &&
    (u.mainnet.state === 'settled' || u.mainnet.state === 'activated'));
  const latest = eligible.sort((a, b) => b.mainnet.height! - a.mainnet.height!)[0]?.name ?? null;
  assert.equal(matrix.focus, latest, 'latest verified mainnet upgrade');
  assert.ok(Number.isSafeInteger(matrix.pendingTags) && matrix.pendingTags >= 0, 'invalid pending tag count');
  const all = [...matrix.current, ...matrix.history];
  assert.equal(new Set(all.map(b => b.id)).size, all.length, 'duplicate current or historical wallet build');
  for (const b of matrix.history) {
    assert.ok(b.version && b.tag && b.source, 'incomplete historical build ' + b.id);
    const release = b.source === 'https://github.com/brave/brave-browser/releases/tag/' + b.tag;
    const heading = b.channel === 'release' && isIndexedVersion({ platform: b.platform, version: b.version, permalink: b.source });
    assert.ok(release || heading, 'wrong historical build source ' + b.id);
  }
  for (const b of all) {
    assert.ok(PLATFORMS.includes(b.platform) && CHANNELS.includes(b.channel), 'unknown wallet platform or channel');
    assert.ok(b.version === null || /^\d+(?:\.\d+){1,2}$/.test(b.version), 'invalid wallet version');
    assert.equal(b.id, walletId(b.platform, b.channel, b.version), 'wrong wallet build ID');
    assert.ok(b.tag === null || (b.version && b.tag === 'v' + b.version), 'wrong wallet build tag ' + b.id);
    assert.ok(b.checkedAt === null || (Number.isFinite(Date.parse(b.checkedAt)) &&
      Date.parse(b.checkedAt) <= Date.parse(site.generatedAt)), 'invalid build check date ' + b.id);
    if (b.source) https(b.source);
    equalKeys(b.decisions.map(d => d.nu), matrix.upgrades, 'wallet decision coverage ' + b.id);
    for (const d of b.decisions) verifyDecision(site, b, d);
  }
  verifyArchive(site);
  const expanded = expandBuildTargets(site.channels);
  const main = anchors(readFileSync(join(root, 'compatibility/index.html'), 'utf8'));
  const upstream = anchors(readFileSync(join(root, 'upstream/index.html'), 'utf8'));
  let cells = verifyPage(root, '', matrix.current, main, upstream);
  for (const platform of PLATFORMS) for (const channel of CHANNELS) {
    const match = (b: WalletBuild) => b.platform === platform && b.channel === channel;
    const current: WalletBuild[] = matrix.current.filter(match);
    const versions = expanded.filter(c => c.platform === platform && c.channel === channel);
    const pair = platform + '/' + channel;
    equalKeys(current.map(b => b.id), versions.length ? versions.map(c => walletId(platform, channel, c.version))
      : [walletId(platform, channel, null)], 'current build coverage ' + pair);
    const targets = versions.length ? desktopTargets(versions[0]) : [];
    for (const b of current) {
      const version = versions.find(c => c.version === b.version);
      const exact = version && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version.version) &&
        version.tag === 'v' + version.version && !version.basis.includes('fallback:');
      assert.equal(b.tag, exact ? version.tag : null, 'pointer tag ' + b.id);
      assert.equal(b.source, version?.url ?? null, 'version source ' + b.id);
      equalKeys(b.targets, targets.filter(t => t.version === b.version).map(t => t.label), 'desktop target coverage ' + b.id);
    }
    cells += verifyPage(root, pair, matrix.history.filter(match), main, upstream);
  }
  return cells;
}
