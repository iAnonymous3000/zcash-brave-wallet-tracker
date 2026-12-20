// Offline check of what the generated site actually exposes, including split desktop builds.
// Only parse the tracker's own fixed markup. Remote markup is escaped before rendering.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CAPABILITIES } from '../config/capabilities.ts';
import { SITE } from '../config/tracker.ts';
import { RETRACTED_EVENTS } from '../config/retractions.ts';
import type { SiteData } from '../src/derive/index.ts';
import { expandBuildTargets } from '../src/lib/desktop-targets.ts';
import { NU_LABELS } from '../src/lib/wallet-compatibility.ts';
import { walletActionData } from '../src/site/wallet-actions.ts';
import { verifyCompatibility } from './verify-compatibility.ts';
import { ROOT } from '../src/lib/store.ts';
import { CHANNELS, PLATFORMS } from '../src/site/view.ts';

export function verifyPublication(root: string, basePath: string) {
  const base = basePath.endsWith('/') ? basePath : basePath + '/';
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const site: SiteData = JSON.parse(read('data/site.json'));
  const status = JSON.parse(read('data/status.json'));
  assert.ok(Number.isFinite(Date.parse(site.generatedAt)), 'missing generation time');
  assert.equal(status.generatedAt, site.generatedAt, 'mixed generations');
  const corrections = JSON.parse(read('data/corrections.json'));
  assert.equal(corrections.rulesVersion, site.rulesVersion ?? null);
  assert.deepEqual(corrections.withdrawn, RETRACTED_EVENTS);
  const events: { id: string }[] = JSON.parse(read('data/events.json'));
  for (const event of events) assert.ok(!Object.hasOwn(corrections.withdrawn, event.id), 'withdrawn event ' + event.id);

  if (site.rulesVersion !== undefined) {
    assert.deepEqual(events.map(e => e.id), site.renderInputs?.eventIds, 'event export differs from generation');
    assert.equal(new Set(events.map(e => e.id)).size, events.length, 'duplicate published events');
  }
  const current = expandBuildTargets(site.channels);
  const page = read('index.html');
  const home = page.split('<article class="fcard">').slice(1).map((s) => s.split('</article>')[0]);
  const keys = PLATFORMS.flatMap((p) => CHANNELS.map((c) => p + '/' + c));
  const features = CAPABILITIES.map((r) => r.id).sort();
  assert.deepEqual(site.capabilities.map((r) => r.id).sort(), features);
  assert.equal(home.length, features.length);
  const variants = site.desktopVariants ?? [];
  for (const { rows } of variants) assert.deepEqual(rows.map((r) => r.id).sort(), features);
  let cells = 0;
  for (const row of site.capabilities) {
    const path = 'features/' + row.id + '/';
    const detail = read(path + 'index.html');
    const card = home.find((s) => s.includes('href="' + base + path + '"'));
    assert.ok(card, 'missing card ' + path);
    assert.deepEqual(row.cells.map((c) => c.platform + '/' + c.channel).sort(), [...keys].sort(), row.id);
    const builds = row.cells.map((cell) => ({ cell, tag: '' }));
    for (const { build, rows } of variants) {
      const entries = rows.find((r) => r.id === row.id)!.cells;
      assert.equal(entries.length, 1);
      assert.deepEqual([entries[0].platform, entries[0].channel, entries[0].version], ['desktop', build.channel, build.version]);
      builds.push({ cell: entries[0], tag: build.version });
    }
    for (const { cell, tag } of builds) {
      const key = cell.platform + '/' + cell.channel + (tag ? '@' + tag : '');
      const id = 'build-' + cell.platform + '-' + cell.channel + (tag ? '-' + tag.replaceAll('.', '-') : '');
      const heading = detail.split('<li id="' + id + '">')[1]?.split('</p>')[0];
      const badge = card.split('class="fcard-b" data-k="' + key + '"')[1]?.split('</span>')[0];
      const message = row.id + ' ' + key;
      if (site.rulesVersion !== undefined) {
        const pointer = current.find(v => v.platform === cell.platform && v.channel === cell.channel && v.version === cell.version);
        assert.ok(pointer || cell.version == null, 'unmatched feature version ' + message);
        assert.equal(cell.claim?.tag, pointer?.tag ?? null, 'claim tag mismatch ' + message);
        assert.equal(cell.claim?.action, row.id, 'missing claim ' + message);
        assert.equal(cell.claim?.rulesVersion, site.rulesVersion, 'stale claim ' + message);
        assert.equal(cell.claim?.reason, cell.summary, 'decision mismatch ' + message);
      }
      assert.ok(heading?.includes('>' + (cell.version ?? '?') + '</span>'), 'build mismatch ' + message);
      for (const fragment of [heading, badge]) {
        assert.ok(fragment?.includes('class="badge s-' + cell.status + '"'), 'status mismatch ' + message);
      }
      cells++;
    }
  }

  const entries: { u: string }[] = JSON.parse(read('assets/search.json'));
  assert.ok(entries.length, 'empty search index');
  const origin = 'https://local.invalid';
  const anchors = new Map<string, Set<string>>();
  for (const { u } of entries) {
    const url = new URL(u, origin);
    if (url.origin !== origin) {
      assert.equal(url.protocol, 'https:');
      continue;
    }
    assert.ok(url.pathname.startsWith(base), 'search target outside site ' + u);
    const path = url.pathname.slice(base.length) + (url.pathname.endsWith('/') ? 'index.html' : '');
    assert.ok(statSync(join(root, path)).isFile(), 'missing search target ' + u);
    if (url.hash) {
      if (!anchors.has(path)) anchors.set(path, new Set([...read(path).matchAll(/ id="([^"]+)"/g)].map(m => m[1])));
      assert.ok(anchors.get(path)!.has(decodeURIComponent(url.hash.slice(1))), 'missing search anchor ' + u);
    }
  }
  const upgradeDecisions = verifyCompatibility(root, site);
  if (site.compatibility) {
    assert.deepEqual(JSON.parse(read('data/wallet-actions.json')), walletActionData(site), 'wallet action export mismatch');
    const models = site.compatibility.current;
    const heads = page.split('<div class="build-head" data-k="').slice(1);
    assert.equal(heads.length, models.length, 'overview build count');
    for (const b of models) {
      const baseVersion = site.channels.find(c => c.platform === b.platform && c.channel === b.channel)?.version;
      const key = b.platform + '/' + b.channel + (b.version && baseVersion !== b.version ? '@' + b.version : '');
      const head = heads.find(h => h.startsWith(key + '"'))?.split('<div class="fgroup">')[0];
      assert.ok(head && head.includes('data-overview-build="' + b.id + '"') && head.includes('href="' + base + 'compatibility/#' + b.id + '"'),
        'overview target mismatch ' + b.id);
      const cells = head.split('<div class="nu-cells">')[1]?.split('</div>')[0] ?? '';
      const markers = [...cells.matchAll(/<span data-nu="([^"]+)" data-verdict="([^"]+)">([^]*?)<\/span>/g)];
      const expected = b.decisions.filter(d => {
        const u = site.upstream.upgrades!.find(u => u.name === d.nu)!;
        return (!u.historical || d.nu === 'NU6.3') && (u.zip || u.mainnet.state !== 'proposed' || d.nu === site.compatibility!.focus);
      });
      assert.deepEqual(markers.map(m => m[1]).sort(), expected.map(d => d.nu).sort(), 'overview upgrade list ' + b.id);
      for (const decision of expected) {
        const marker = markers.find(m => m[1] === decision.nu)!;
        assert.equal(marker[2], decision.status, 'overview verdict ' + b.id + ' ' + decision.nu);
        assert.ok(marker[3].endsWith(NU_LABELS[decision.status]), 'overview label ' + b.id + ' ' + decision.nu);
      }
    }
  }
  return { generatedAt: site.generatedAt, upgradeDecisions, cells, events: events.length, searchEntries: entries.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(verifyPublication(resolve(process.env.TRACKER_OUT_DIR ?? join(ROOT, 'dist')), SITE.basePath));
}
