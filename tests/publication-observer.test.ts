import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPublication, maxAgeMs } from '../scripts/check-publication.ts';
import { observe, summarize } from '../scripts/observe-publication.ts';

const at = Date.parse('2026-12-20T13:15:00Z');
const minute = 60_000;
const step = 15 * minute;
const iso = (ms: number) => new Date(ms).toISOString();
const success = {
  generatedAt: iso(at), lastRun: { outcome: 'success', startedAt: iso(at) },
  sources: { tracker: { lastOutcome: 'ok', lastSuccessAt: iso(at) } },
};
const request = async () => Response.json(success);
const clock = () => at;
const record = ['--record', '--notify-macos'];
const heartbeat = ['--heartbeat', '--notify-macos'];

function temporary(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'observer-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('fresh generation age is independent of failed derivation, partial collection and retained input age', async () => {
  const response = async () => Response.json({
    generatedAt: iso(at - step), lastRun: { startedAt: iso(at), outcome: 'failed', derive: { outcome: 'failed' } },
    sources: {
      tracker: {
        lastOutcome: 'partial', lastSuccessAt: iso(at), lastCompleteAt: iso(at - 2 * maxAgeMs),
        retainedSince: iso(at - maxAgeMs), lastPartialAt: iso(at), lastError: 'not to be echoed',
      },
      second: { lastOutcome: 'failed', lastSuccessAt: iso(at - maxAgeMs - 1) },
    },
  });
  const report = await checkPublication(response, clock);
  assert.equal(report.exitCode, 0);
  assert.equal(report.state, 'fresh');
  assert.equal(report.ageMs, step);
  assert.equal(report.collection.deriveFailed, true);
  assert.equal(report.collection.attemptAgeMs, 0);
  const [partial, failed] = report.collection.issues;
  assert.equal(partial.lastCompleteAgeMs, maxAgeMs * 2);
  assert.equal(partial.retainedAgeMs, maxAgeMs);
  assert.equal(partial.overdue, false);
  assert.equal(partial.lastPartialAgeMs, 0);
  assert.equal(failed.overdue, true);
  assert.equal(failed.lastCompleteAgeMs, null);
  assert.doesNotMatch(JSON.stringify(report), /not to be echoed/);
  assert.equal((await checkPublication(response, () => at + 1)).collection.issues[0].overdue, true);
  const dry = await observe([], { request: response, clock });
  assert.equal(dry.problem, 'Latest refresh failed');
  assert.equal(dry.exitCode, 1);
});

test('elapsed estimates split expiry, include gaps as unknown and exclude intervals touching unreadable checks', () => {
  const sample = (n: number, generated: number | null = at) => ({ at: at + n * step, generated, incident: null });
  const summary = summarize([
    sample(0, at - maxAgeMs + minute), sample(1), sample(2), sample(3, null), sample(4), sample(10), sample(11),
  ], at + 12 * step);
  assert.equal(summary.freshMs, 2 * step + minute);
  assert.equal(summary.overdueMs, step - minute);
  assert.equal(summary.unreadableMs, 2 * step);
  assert.equal(summary.unsampledMs, summary.windowMs - 5 * step);
  assert.equal(summary.unknownMs + summary.overdueMs + summary.freshMs, 14 * 24 * 60 * minute);
  assert.equal(summary.coverage, 3 * step / summary.windowMs);
  assert.equal(summary.freshShareOfCovered, summary.freshMs / (3 * step));
  assert.equal(summary.target95, 'unknown');
  assert.equal(summarize([], at).freshShareOfCovered, null);
});

test('rolling 14-day target is time-weighted, clips the first interval and can fail before coverage completes', () => {
  const count = 14 * 24 * 4;
  const samples = Array.from({ length: count + 2 }, (_, i) => {
    const time = at - (count + 1 - i) * step;
    return { at: time, generated: time, incident: null };
  });
  const full = summarize(samples, at);
  assert.equal(full.coverage, 1);
  assert.equal(full.target95, 'met');
  const clipped = summarize(samples, at + minute);
  assert.equal(clipped.unknownMs, minute);
  assert.equal(clipped.freshMs, full.windowMs - minute);
  const few = samples.slice(-110);
  assert.equal(summarize(few, at).target95, 'unknown');
  assert.equal(summarize(few.map(s => ({ ...s, generated: s.at - maxAgeMs })), at).target95, 'missed');
});

test('dry run does not write or notify, offline heartbeat detects stopped job and acknowledges recovery once', async t => {
  const directory = join(temporary(t), 'state');
  const notices: string[] = [];
  const notify = (message: string) => { notices.push(message); };
  let now = at, calls = 0;
  const options = { directory, notify, clock: () => now, request: async () => { calls++; return request(); } };
  assert.equal((await observe([], options)).exitCode, 0);
  await assert.rejects(observe(['--dry-run', '--notify-macos'], options));
  assert.equal(existsSync(directory), false);
  assert.deepEqual(notices, []);
  assert.equal((await observe(heartbeat, options)).heartbeat, 'missing');
  await observe(heartbeat, options);
  await observe(record, options);
  assert.equal((await observe(heartbeat, options)).heartbeat, 'current');
  now += 20 * minute + 1;
  assert.equal((await observe(heartbeat, options)).heartbeat, 'late');
  assert.equal((await observe(['--summary'], options)).summary?.coverage, 0);
  await observe(['--test-notification', '--notify-macos'], options);
  assert.equal(calls, 2);
  assert.deepEqual(notices, ['Observer heartbeat missing or invalid', 'Observer heartbeat restored',
    'Observer heartbeat missing or invalid', 'Local observer notification test']);
  writeFileSync(join(directory, 'samples.json'), '{');
  assert.equal((await observe(heartbeat, options)).heartbeat, 'invalid');
  await assert.rejects(observe(record, options));
  assert.equal(readFileSync(join(directory, 'samples.json'), 'utf8'), '{');
});

test('failed notification keeps heartbeat, retries, deduplicates and signals escalation and recovery', async t => {
  const directory = temporary(t);
  const notices: string[] = [];
  let now = at;
  const partial = async () => Response.json({
    ...success, lastRun: { outcome: 'partial' },
    sources: { tracker: { lastOutcome: 'partial', retainedSince: iso(at - maxAgeMs + step) } },
  });
  const options = { directory, clock: () => now, request: partial, notify: (text: string) => { notices.push(text); } };
  await assert.rejects(observe(record, { ...options, notify: () => { throw Error('not accepted'); } }));
  assert.equal((await observe(['--heartbeat'], options)).heartbeat, 'current');
  await observe(record, options);
  now += step;
  await observe(record, options);
  now += step;
  await observe(record, options);
  await observe(record, { ...options, request: async () => { throw Error('offline'); } });
  await observe(record, { ...options, request });
  await observe(record, { ...options, request });
  assert.deepEqual(notices, ['Partial source coverage', 'Source data overdue', 'Publication status unavailable',
    'Publication and source checks recovered']);
});

test('recorder ages out old samples, rejects clock rollback and avoids premature heartbeat alerts', async t => {
  const directory = temporary(t);
  const notices: string[] = [];
  let now = at;
  const options = { directory, request, clock: () => now, notify: (text: string) => { notices.push(text); } };
  const manualCheck = async () => {
    if ((await observe(['--summary'], options)).exitCode === 0) await observe(heartbeat, options);
  };
  await manualCheck();
  await observe(record, options);
  await manualCheck();
  assert.deepEqual(notices, []);
  now -= step;
  await assert.rejects(observe(record, options), /clock rollback/);
  now = at + 14 * 24 * 60 * minute + 2 * step;
  const result = await observe(record, options);
  assert.equal(result.exitCode, 2);
  assert.equal(result.summary?.coverage, 0);
  assert.equal(JSON.parse(readFileSync(join(directory, 'samples.json'), 'utf8')).length, 1);
  assert.deepEqual(notices, ['Published generation overdue']);
});

test('macOS prepare stages a standalone, readable observer without registering jobs or sending messages',
  { skip: process.platform !== 'darwin' }, async t => {
    const home = temporary(t);
    execFileSync('/bin/bash', ['scripts/observer-macos.sh', 'prepare'], { env: { ...process.env, HOME: home } });
    const runtime = join(home, 'Library/Application Support/Zcash Brave Wallet Tracker/observer');
    assert.equal(existsSync(join(home, 'Library/LaunchAgents')), false);
    for (const mode of ['record', 'heartbeat']) {
      const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(runtime, mode + '.plist')], { encoding: 'utf8' }));
      assert.equal(plist.StartInterval, mode === 'record' ? 900 : 600);
      assert.equal(plist.RunAtLoad, mode === 'record');
      assert.deepEqual(plist.ProgramArguments.slice(1), [join(runtime, 'scripts/observe-publication.ts'), '--' + mode, '--notify-macos']);
    }
    const copy = await import(pathToFileURL(join(runtime, 'scripts/observe-publication.ts')).href);
    const messages: string[] = [];
    await copy.observe(record, { directory: join(runtime, 'state'), clock, notify: (s: string) => messages.push(s),
      request: async () => Response.json({ ...success, generatedAt: iso(at - maxAgeMs - 1) }) });
    assert.deepEqual(messages, ['Published generation overdue']);
  });
