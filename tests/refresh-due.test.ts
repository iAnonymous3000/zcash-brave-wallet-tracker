import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, dueAfterMs, startIfDue } from '../scripts/refresh-due.ts';

const now = Date.parse('2026-12-29T12:00:00Z');
const run = (minutes: number, status = 'completed') => ({ status, created_at: new Date(now - minutes * 60_000).toISOString() });

function api(runs: unknown, dispatchStatus = 204) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: String(url).split('/repos/')[1], body: init.body ? JSON.parse(String(init.body)) : null });
    return method === 'GET' ? Response.json(runs) : new Response(null, { status: dispatchStatus });
  }) as unknown as typeof fetch;
  return { calls, start: () => startIfDue('owner/repo', 'token', request, () => now) };
}

test('a refresh is due only once the latest one is old enough and finished', () => {
  assert.equal(decide(null, now).due, true);
  assert.equal(decide(run(dueAfterMs / 60_000), now).due, true);
  assert.equal(decide(run(dueAfterMs / 60_000 - 1), now).due, false);
  assert.equal(decide(run(600, 'in_progress'), now).due, false);
  assert.equal(decide(run(600, 'queued'), now).due, false);
  assert.throws(() => decide({ status: 'completed', created_at: 'bad' }, now));
});

test('a missing wait timer cannot loop: a refresh that just finished starts nothing', async () => {
  const { calls, start } = api({ workflow_runs: [run(7)] });
  assert.equal((await start()).due, false);
  assert.deepEqual(calls.map((c) => c.method), ['GET']);
});

test('an overdue refresh is dispatched once, on main', async () => {
  const { calls, start } = api({ workflow_runs: [run(121)] });
  assert.equal((await start()).due, true);
  assert.deepEqual(calls.slice(1), [{ method: 'POST', path: 'owner/repo/actions/workflows/refresh.yml/dispatches', body: { ref: 'main' } }]);
});

test('an unreadable run list or a refused dispatch fails visibly', async () => {
  const unreadable = api({ message: 'error' });
  await assert.rejects(unreadable.start(), /no list/);
  assert.equal(unreadable.calls.length, 1);
  await assert.rejects(api({ workflow_runs: [run(300)] }, 403).start(), /HTTP 403/);
});
