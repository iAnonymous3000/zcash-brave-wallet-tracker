// Read the public Pages generation. No npm install, repository data or tokens required.
// Run with Node 24+ from a scheduler independent of the site and its refresh workflow.
import { pathToFileURL } from 'node:url';
import { FRESHNESS } from '../config/tracker.ts';

const endpoint = 'https://ianonymous3000.github.io/zcash-brave-wallet-tracker/data/status.json';
export const maxAgeMs = FRESHNESS.staleAfterMinutes * 60_000;

type Observation =
  | { state: 'fresh' | 'stale'; generatedAt: string; ageMs: number }
  | { state: 'invalid' | 'unavailable'; reason: string };

function utcMillis(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z');
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : NaN;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A fresh generation can still contain failed reads, or survive a failed derivation.
// Never echo error messages, notes or arbitrary upstream text into monitor logs.
function collection(status: unknown, now: number) {
  const age = (value: unknown) => {
    const ms = utcMillis(value);
    return ms <= now ? now - ms : null;
  };
  const run = object(status) && object(status.lastRun) ? status.lastRun : {};
  const sources = object(status) && object(status.sources) ? status.sources : {};
  const outcome = run.outcome === 'success' || run.outcome === 'partial' || run.outcome === 'failed'
    ? run.outcome : 'unknown';
  const deriveFailed = object(run.derive) && run.derive.outcome === 'failed';
  const issues = [];
  let incomplete = outcome === 'unknown' || !Object.keys(sources).length;
  for (const [id, source] of Object.entries(sources)) {
    if (!/^[a-z0-9-]{1,64}$/.test(id) || !object(source)) { incomplete = true; continue; }
    const result = source.lastOutcome;
    const retained = source.retainedSince ?? source.staleSince;
    if (result === 'ok' && retained == null) continue;
    if (result !== 'ok' && result !== 'failed' && result !== 'partial' && result !== 'skipped') {
      incomplete = true;
      continue;
    }
    const retainedAgeMs = age(retained);
    const lastSuccessAgeMs = age(source.lastSuccessAt);
    if (retained != null && retainedAgeMs === null) incomplete = true;
    issues.push({
      id, result, retainedAgeMs, lastSuccessAgeMs, lastCompleteAgeMs: age(source.lastCompleteAt),
      lastAttemptAgeMs: age(source.lastAttemptAt), lastPartialAgeMs: age(source.lastPartialAt),
      overdue: (retainedAgeMs ?? 0) > maxAgeMs || (lastSuccessAgeMs ?? 0) > maxAgeMs,
    });
  }
  return { outcome, deriveFailed, attemptAgeMs: age(run.startedAt), incomplete, issues };
}

// Use the timestamp of the published data. A newer failed refresh can legitimately
// have a later startedAt or finishedAt while still serving an earlier generation.
function assess(status: unknown, now: number): Observation {
  const value = object(status) ? status.generatedAt : null;
  const generated = utcMillis(value);
  if (typeof value !== 'string' || !Number.isFinite(generated)) {
    return { state: 'invalid', reason: 'Missing or malformed generatedAt' };
  }
  if (generated > now) return { state: 'invalid', reason: 'Future generation date' };
  const ageMs = now - generated;
  return { state: ageMs > maxAgeMs ? 'stale' : 'fresh', generatedAt: value, ageMs };
}

export async function checkPublication(request = fetch, clock = Date.now) {
  let data: unknown;
  let failure: Observation | undefined;
  try {
    const response = await request(endpoint, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 200) data = await response.json();
    else failure = { state: 'unavailable', reason: `HTTP ${response.status}` };
  } catch (error) {
    // Do not log raw response text or exceptions from a remote source.
    failure = error instanceof SyntaxError
      ? { state: 'invalid', reason: 'Malformed status JSON' }
      : { state: 'unavailable', reason: 'Status request failed or timed out' };
  }
  const now = clock();
  const observation = failure ?? assess(data, now);
  const exitCode = observation.state === 'fresh' ? 0 : observation.state === 'stale' ? 2 : 1;
  return { ...observation, collection: collection(data, now), exitCode, endpoint, checkedAt: new Date(now).toISOString(), maxAgeMs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await checkPublication();
  console.log(JSON.stringify(report));
  process.exitCode = report.exitCode;
}
