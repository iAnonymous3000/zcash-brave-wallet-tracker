// Read the public Pages generation. No npm install, repository data or tokens required.
// Run with Node 24+ from a scheduler independent of the site and its refresh workflow.
import { pathToFileURL } from 'node:url';
import { FRESHNESS } from '../config/tracker.ts';

const endpoint = 'https://ianonymous3000.github.io/zcash-brave-wallet-tracker/data/status.json';
const maxAgeMs = FRESHNESS.staleAfterMinutes * 60_000;

type Observation =
  | { state: 'fresh' | 'stale'; generatedAt: string; ageMs: number }
  | { state: 'invalid' | 'unavailable'; reason: string };

// Use the timestamp of the published data. A newer failed refresh can legitimately
// have a later startedAt or finishedAt while still serving an earlier generation.
function assess(status: unknown, now: number): Observation {
  const value = status && typeof status === 'object' && 'generatedAt' in status ? status.generatedAt : null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) {
    return { state: 'invalid', reason: 'Missing or malformed generatedAt' };
  }
  const generated = Date.parse(value);
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z');
  if (!Number.isFinite(generated) || new Date(generated).toISOString() !== canonical) {
    return { state: 'invalid', reason: 'Invalid generation date' };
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
  return { ...observation, exitCode, endpoint, checkedAt: new Date(now).toISOString(), maxAgeMs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await checkPublication();
  console.log(JSON.stringify(report));
  process.exitCode = report.exitCode;
}
