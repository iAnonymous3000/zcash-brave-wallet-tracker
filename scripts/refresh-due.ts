// Start refresh.yml when its latest run on main is old enough. Called by refresh-timer.yml.
// Uses only the workflow's built-in GITHUB_TOKEN and no npm packages.
import { pathToFileURL } from 'node:url';
import { SITE } from '../config/tracker.ts';

/** Slightly under the cadence, so a timer that wakes a little early still counts as due. */
export const dueAfterMs = (SITE.refreshEveryMinutes - 10) * 60_000;

export type LatestRun = { status: string; created_at: string } | null;
export type Decision = { due: boolean; reason: string };

export function decide(latest: LatestRun, now: number): Decision {
  if (!latest) return { due: true, reason: 'no refresh run found' };
  // An unfinished run publishes on its own and starts the next timer when it ends.
  if (latest.status !== 'completed') return { due: false, reason: `a refresh is ${latest.status}` };
  const age = now - Date.parse(latest.created_at);
  if (!Number.isFinite(age)) throw new Error('The latest refresh run has no readable start time');
  const reason = `the latest refresh started ${Math.round(age / 60_000)} minutes ago (due after ${dueAfterMs / 60_000})`;
  return { due: age >= dueAfterMs, reason };
}

export async function startIfDue(repository: string, token: string, request: typeof fetch = fetch, clock = Date.now): Promise<Decision> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('GITHUB_REPOSITORY is missing or malformed');
  if (!token) throw new Error('GITHUB_TOKEN is missing');
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await request(`https://api.github.com/repos/${repository}/actions/workflows/refresh.yml/${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json', authorization: `Bearer ${token}`,
        'content-type': 'application/json', 'x-github-api-version': '2022-11-28',
      },
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status} for ${init.method ?? 'GET'} ${path}`);
    return response;
  };
  const body = await (await call('runs?branch=main&per_page=1')).json() as { workflow_runs?: LatestRun[] };
  // An unreadable list must not look like "no runs yet", which would start a refresh.
  if (!Array.isArray(body?.workflow_runs)) throw new Error('GitHub returned no list of refresh runs');
  const decision = decide(body.workflow_runs[0] ?? null, clock());
  if (decision.due) await call('dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main' }) });
  return decision;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { due, reason } = await startIfDue(process.env.GITHUB_REPOSITORY ?? '', process.env.GITHUB_TOKEN ?? '');
  console.log(`::notice::${due ? 'Started a refresh' : 'No refresh started'}: ${reason}.`);
}
