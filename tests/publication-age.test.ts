import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPublication } from '../scripts/check-publication.ts';
import { FRESHNESS } from '../config/tracker.ts';

const generatedAt = '2026-12-14T14:07:57.336Z';
const start = Date.parse(generatedAt);
const limit = FRESHNESS.staleAfterMinutes * 60_000;
const response = (status: unknown) => async () => Response.json(status);

test('publication monitor uses the published generation even when a later job ran, then recognizes recovery', async () => {
  const old = response({ generatedAt, lastRun: { finishedAt: new Date(start + limit + 1).toISOString() } });
  const atLimit = await checkPublication(old, () => start + limit);
  assert.equal(atLimit.state, 'fresh');
  assert.equal(atLimit.exitCode, 0);
  const overdue = await checkPublication(old, () => start + limit + 1);
  assert.equal(overdue.state, 'stale');
  assert.equal(overdue.exitCode, 2);
  assert.equal(overdue.ageMs, limit + 1);
  const recovered = await checkPublication(response({ generatedAt: overdue.checkedAt }), () => start + limit + 2);
  assert.equal(recovered.state, 'fresh');
  assert.equal(recovered.ageMs, 1);
});

test('publication monitor rejects missing, invalid and future dates and malformed responses', async () => {
  for (const value of [null, [], {}, { generatedAt: start }, { generatedAt: '2026-02-30T00:00:00Z' },
    { generatedAt: '2026-01-02' }, { generatedAt: new Date(start + 1).toISOString() }]) {
    const result = await checkPublication(response(value), () => start);
    assert.equal(result.state, 'invalid');
    assert.equal(result.exitCode, 1);
  }
  const malformed = await checkPublication(async () => new Response('<html>example</html>'));
  assert.equal(malformed.state, 'invalid');
  assert.equal(malformed.exitCode, 1);
  assert.doesNotMatch(JSON.stringify(malformed), /example/);
});

test('publication monitor makes a bounded read without credentials and fails on missing pages or timeouts', async () => {
  let calls = 0;
  const result = await checkPublication(async (url, options) => {
    calls++;
    assert.equal(url, 'https://ianonymous3000.github.io/zcash-brave-wallet-tracker/data/status.json');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.cache, 'no-store');
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(options?.method ?? 'GET', 'GET');
    return Response.json({ generatedAt: '2026-12-14T14:07:57Z' });
  }, () => start);
  assert.equal(calls, 1);
  assert.equal(result.state, 'fresh');
  assert.equal(result.ageMs, 336);
  for (const request of [
    async () => new Response('', { status: 404 }),
    async () => new Response('', { status: 503 }),
    async () => { throw new Error('timeout'); },
  ]) {
    const missing = await checkPublication(request);
    assert.equal(missing.state, 'unavailable');
    assert.equal(missing.exitCode, 1);
  }
});
