import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Collector } from '../src/ingest/framework.ts';
import { refreshExitCode, runRefresh } from '../src/ingest/run.ts';
import { verifyReceipt } from '../src/lib/generation-receipt.ts';
import { buildSite } from '../src/site/build.ts';
import { renderGeneration } from '../src/site/generation.ts';
import { DERIVE_RULES_VERSION } from '../src/derive/changes.ts';

const first = '2026-12-20T01:00:00.000Z';
const later = '2026-12-20T10:00:00.000Z';
const next = '2026-12-20T11:00:00.000Z';
const collector: Collector = {
  id: 'docs', name: 'Offline', url: 'https://example.org/', schema: 1,
  async collect(ctx) {
    return { data: { pages: [{ id: 'doc', source: 'support', contentHash: ctx.now, updatedAt: ctx.now, zcashStatements: ['Zcash'], title: 'Zcash wallet', url: 'https://example.org/' }], history: [] } };
  },
};
const opts = { token: null, trigger: 'test', log() {}, collectors: [collector] };
const json = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
async function isolated(fn: (dir: string) => Promise<void>, seed = true) {
  const old = process.env.TRACKER_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'zbt-generation-'));
  process.env.TRACKER_DATA_DIR = dir;
  try {
    if (seed) await runRefresh({ ...opts, now: first });
    await fn(dir);
  } finally {
    if (old === undefined) delete process.env.TRACKER_DATA_DIR;
    else process.env.TRACKER_DATA_DIR = old;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('A total collection outage preserves the generation and records only a failed attempt', async () => {
  await isolated(async dir => {
    const files = ['derived/site.json', 'derived/snapshot.json', 'history/events.json'];
    const contents = () => files.map(f => readFileSync(join(dir, f), 'utf8'));
    const before = contents();
    const generation = verifyReceipt(dir)?.generation;
    const run = await runRefresh({ ...opts, now: later, collectors: [{ ...collector, async collect() { throw new Error('offline'); } }] });
    assert.equal(refreshExitCode(run), 1);
    assert.equal(run.derive, undefined);
    assert.equal(json(dir, 'status.json').derive.lastAttemptAt, first);
    assert.equal(json(dir, 'status.json').derive.consecutiveFailures, 0);
    assert.match(run.notes.join(' '), /No selected source refreshed/);
    assert.deepEqual(contents(), before);
    assert.deepEqual(verifyReceipt(dir)?.generation, generation);
    assert.equal(json(dir, 'status.json').derive.lastSuccessAt, first);
    assert.equal(json(dir, 'history/runs.json')[0].id, run.id);
    verifyReceipt(dir);
    await runRefresh({ ...opts, now: next });
    verifyReceipt(dir);
    assert.equal(json(dir, 'derived/site.json').generatedAt, next);
    assert.equal(json(dir, 'history/runs.json')[1].id, run.id);
  });
});

test('The completed receipt binds the workflow attempt, status, runs, snapshots, sources and events', async () => {
  await isolated(async dir => {
    verifyReceipt(dir);
    assert.throws(() => verifyReceipt(dir, 'another-attempt', '0'), /attempt/);
    for (const file of ['status.json', 'history/runs.json', 'derived/site.json', 'derived/snapshot.json', 'history/events.json', 'sources/docs.json']) {
      const path = join(dir, file);
      const bytes = readFileSync(path);
      writeFileSync(path, '[]');
      assert.throws(() => verifyReceipt(dir), /generation|receipt|input/i, file);
      writeFileSync(path, bytes);
    }
    rmSync(join(dir, 'generation.json'));
    assert.throws(() => verifyReceipt(dir), /receipt/i);
  });
});

test('A rules replay refuses incompatible evidence even when its source ID and time agree', async () => {
  await isolated(async dir => {
    const site = json(dir, 'derived/site.json');
    const event = { detectedAt: later, sourceAt: first };
    assert.throws(() => renderGeneration(site, [event as any]), /postdate/);
    site.rulesVersion = DERIVE_RULES_VERSION - 1;
    const snapshot = json(dir, 'derived/snapshot.json');
    snapshot.rulesVersion = site.rulesVersion;
    writeFileSync(join(dir, 'derived/snapshot.json'), JSON.stringify(snapshot));
    const ok = renderGeneration(site, []);
    assert.equal(ok.site.generatedAt, first);
    for (const id of ['docs', 'wallet-builds', 'brave-changelogs', 'github-items']) {
      const path = join(dir, 'sources', id + '.json');
      const old = existsSync(path) ? readFileSync(path) : null;
      writeFileSync(path, JSON.stringify({ sourceId: id, retrievedAt: first, schema: 999, data: {} }));
      assert.throws(() => renderGeneration(site, []), /incompatible.*schema/i, id);
      if (old) writeFileSync(path, old);
      else rmSync(path);
    }
  });
});

test('Hard interruption after each replacement blocks publication, then refresh recovers exactly once', async () => {
  await isolated(async dir => {
    for (const [i, file] of ['sources/docs.json', 'history/events.json', 'derived/snapshot.json', 'derived/site.json', 'status.json', 'history/runs.json', 'generation.json'].entries()) {
      const child = `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        import { runRefresh } from ${JSON.stringify(new URL('../src/ingest/run.ts', import.meta.url).href)};
        const rename = fs.renameSync;
        fs.renameSync = (...args) => { rename(...args); if (args[1] === process.env.STOP_AT) process.exit(87); };
        syncBuiltinESMExports();
        const docs = { id:'docs', name:'Docs', schema:1, url:'https://example.org/', collect: async (_, prev) => {
          prev.pages[0].contentHash='changed'; return { data:prev };
        }};
        await runRefresh({ collectors:[docs], token:null, now: ${JSON.stringify(later)}, trigger:'test' });
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
        encoding: 'utf8', env: { ...process.env, STOP_AT: join(dir, file) },
      });
      assert.equal(result.status, 87, result.stderr);
      await assert.rejects(buildSite({ outDir: join(dir, 'blocked') }), /incomplete|interrupted/i);
      assert.equal(existsSync(join(dir, 'blocked')), false);
      const now = new Date(Date.parse(next) + i * 60_000).toISOString();
      await runRefresh({ ...opts, now });
      verifyReceipt(dir);
      assert.equal(json(dir, 'derived/site.json').generatedAt, now);
      assert.equal(json(dir, 'history/runs.json').length, i + 2);
      assert.equal(json(dir, 'history/events.json').filter((e: any) => e.kind === 'doc-changed').length, i + 1);
    }
  });
});

test('Only the matching completed attempt may build and upload, including stale and outage runs', async () => {
  await isolated(async dir => {
    const old = process.env.TRACKER_REFRESH_ATTEMPT;
    const out = join(dir, 'output');
    const cli = (script: string, exit: number, attempt: string) =>
      spawnSync(process.execPath, [new URL('../' + script, import.meta.url).pathname], {
        encoding: 'utf8',
        env: { ...process.env, TRACKER_DATA_DIR: dir, TRACKER_OUT_DIR: out, TRACKER_REFRESH_ATTEMPT: attempt, TRACKER_REFRESH_EXIT: String(exit) },
      });
    const build = 'src/site/build.ts';
    const upload = 'scripts/verify-receipt.ts';
    try {
      for (const [i, exit] of [1, 2, 0].entries()) {
        const attempt = 'workflow-' + i;
        process.env.TRACKER_REFRESH_ATTEMPT = attempt;
        const now = new Date(Date.parse(next) + i * 60_000).toISOString();
        const run = await runRefresh({ ...opts, now, collectors: [{ ...collector, async collect(ctx, prev) {
          if (exit === 1) throw new Error('Complete outage');
          const data = await collector.collect(ctx, prev);
          return exit === 2 ? { ...data, partial: true, staleSince: first, staleWhat: 'retained field' } : data;
        } }] });
        assert.equal(refreshExitCode(run), exit);
        assert.throws(() => verifyReceipt(dir, attempt, String(exit + 1)), /exit code/);
        assert.notEqual(cli(build, exit, 'wrong').status, 0);
        const result = cli(build, exit, attempt);
        assert.equal(result.status, 0, result.stderr);
        const publicStatus = json(out, 'data/status.json');
        assert.equal(publicStatus.generatedAt, exit === 1 ? first : now);
        assert.equal(publicStatus.lastRun.id, run.id);
        if (exit === 1) assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /Latest refresh failed/);
        const valid = cli(upload, exit, attempt);
        assert.equal(valid.status, 0, valid.stderr);
        writeFileSync(join(out, 'data/status.json'), JSON.stringify({ ...publicStatus, sources: {} }));
        assert.notEqual(cli(upload, exit, attempt).status, 0);
        writeFileSync(join(out, 'data/status.json'), JSON.stringify(publicStatus));
        writeFileSync(join(out, 'data/runs.json'), '[]');
        assert.notEqual(cli(upload, exit, attempt).status, 0);
        assert.notEqual(cli(upload, exit, 'unrecorded').status, 0);
      }
    } finally {
      if (old === undefined) delete process.env.TRACKER_REFRESH_ATTEMPT;
      else process.env.TRACKER_REFRESH_ATTEMPT = old;
    }
  });
});

test('A newly incompatible source blocks derivation without erasing evidence, then recovers', async () => {
  await isolated(async dir => {
    const before = json(dir, 'derived/site.json');
    const path = join(dir, 'sources/docs.json');
    const cached = json(dir, 'sources/docs.json');
    writeFileSync(path, JSON.stringify({ ...cached, schema: 999 }));
    const bad = await runRefresh({ ...opts, now: later, collectors: [
      { ...collector, async collect() { throw new Error('offline'); } },
      { ...collector, id: 'other' },
    ] });
    assert.equal(refreshExitCode(bad), 1);
    assert.match(bad.derive?.error ?? '', /incompatible.*schema/i);
    assert.deepEqual(json(dir, 'derived/site.json'), before);
    verifyReceipt(dir);
    await runRefresh({ ...opts, now: next });
    verifyReceipt(dir);
    assert.equal(json(dir, 'derived/site.json').generatedAt, next);
  });
});

test('First-run outage publishes no empty snapshot and the next workflow attempt can recover', async () => {
  await isolated(async dir => {
    const old = process.env.TRACKER_REFRESH_ATTEMPT;
    try {
      process.env.TRACKER_REFRESH_ATTEMPT = 'initial';
      await runRefresh({ ...opts, now: first, collectors: [{ ...collector, async collect() { throw new Error('offline'); } }] });
      assert.equal(existsSync(join(dir, 'derived/site.json')), false);
      assert.throws(() => verifyReceipt(dir, 'initial', '1'), /generation/);
      process.env.TRACKER_REFRESH_ATTEMPT = 'retry';
      await runRefresh({ ...opts, now: later });
      verifyReceipt(dir, 'retry', '0');
      assert.deepEqual(json(dir, 'history/runs.json').map((r: any) => r.outcome), ['success', 'failed']);
    } finally {
      if (old === undefined) delete process.env.TRACKER_REFRESH_ATTEMPT;
      else process.env.TRACKER_REFRESH_ATTEMPT = old;
    }
  }, false);
});
