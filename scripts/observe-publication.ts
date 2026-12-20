// Optional local observer. No GitHub access, upload, dependency install or credentials.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPublication, maxAgeMs } from './check-publication.ts';

const windowMs = 14 * 24 * 60 * 60_000;
const maxGapMs = 20 * 60_000; // 15-minute schedule plus 5 minutes of tolerance
type Report = Awaited<ReturnType<typeof checkPublication>>;
type Sample = { at: number; generated: number | null; incident: string | null };
type Notify = (text: string) => void;

// Estimate elapsed time only between adjacent readable observations. A new generation
// counts from its first observation. Never infer publication at collection start.
export function summarize(samples: Sample[], now: number) {
  const start = now - windowMs;
  let freshMs = 0, overdueMs = 0, unreadableMs = 0;
  for (let i = 1; i < samples.length; i++) {
    const left = samples[i - 1], right = samples[i];
    if (right.at <= start || right.at - left.at > maxGapMs) continue;
    const from = Math.max(left.at, start);
    const duration = right.at - from;
    if (left.generated === null || right.generated === null) {
      unreadableMs += duration;
      continue;
    }
    const fresh = Math.max(0, Math.min(duration, left.generated + maxAgeMs - from));
    freshMs += fresh;
    overdueMs += duration - fresh;
  }
  const covered = freshMs + overdueMs;
  const unknownMs = windowMs - covered;
  return {
    windowMs, maxGapMs, freshMs, overdueMs, unknownMs, unreadableMs, unsampledMs: unknownMs - unreadableMs,
    coverage: covered / windowMs,
    freshShareOfWindow: freshMs / windowMs,
    freshShareOfCovered: covered ? freshMs / covered : null,
    target95: freshMs >= 0.95 * windowMs ? 'met' : overdueMs > 0.05 * windowMs ? 'missed' : 'unknown',
  };
}

function incident(report: Report): string | null {
  if (report.state === 'invalid') return 'Invalid publication status';
  if (report.state === 'unavailable') return 'Publication status unavailable';
  if (report.state === 'stale') return 'Published generation overdue';
  const { outcome, deriveFailed, incomplete, issues } = report.collection;
  if (outcome === 'failed' || deriveFailed) return 'Latest refresh failed';
  if (issues.some(s => s.overdue)) return 'Source data overdue';
  if (issues.some(s => s.result === 'failed')) return 'Source read failed';
  if (outcome === 'partial' || issues.length) return 'Partial source coverage';
  return incomplete ? 'Incomplete collection status' : null;
}

function read(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function write(file: string, value: unknown) {
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, file);
}

function history(file: string, now: number): Sample[] {
  const samples = read(file) ?? [];
  let last = 0;
  if (!Array.isArray(samples)) throw new Error('Invalid observer history');
  for (const s of samples) {
    if (!s || !Number.isSafeInteger(s.at) || s.at <= last || s.at > now
      || (s.generated !== null && (!Number.isSafeInteger(s.generated) || s.generated < 0 || s.generated > s.at))
      || (s.incident !== null && typeof s.incident !== 'string')) throw new Error('Invalid history or clock rollback');
    last = s.at;
  }
  return samples;
}

function macNotification(text: string) {
  // Fixed script and argument vector. No shell or remote text in the message.
  execFileSync('/usr/bin/osascript', ['-e', 'on run argv', '-e',
    'display notification (item 1 of argv) with title "Zcash × Brave Wallet Tracker"',
    '-e', 'end run', text], { timeout: 10_000, stdio: 'ignore' });
}

// Observation and delivery are persisted separately. Retry a failed notification
// if the problem persists. A failed attempt never earns a recovery notification.
function deliver(file: string, problem: string | null, recovery: string, notify: Notify) {
  const prior = read(file);
  if (prior === problem) return 'unchanged';
  notify(problem ?? recovery);
  write(file, problem);
  return 'submitted';
}

type Options = { directory?: string; request?: typeof fetch; clock?: () => number; notify?: Notify };

export async function observe(args: string[], options: Options = {}) {
  const notify = args.includes('--notify-macos');
  const modes = args.filter(a => a !== '--notify-macos');
  const mode = modes[0] ?? '--dry-run';
  const send = options.notify ?? macNotification;
  if (mode === '--test-notification' && notify && args.length === 2) {
    send('Local observer notification test');
    return { delivery: 'submitted', exitCode: 0 };
  }
  if (modes.length > 1 || !['--record', '--heartbeat', '--summary', '--dry-run'].includes(mode)
    || (notify && mode !== '--record' && mode !== '--heartbeat')) {
    throw new Error('Choose --dry-run, --summary, --record or --heartbeat. Optional --notify-macos only with --record or --heartbeat.');
  }
  const dir = options.directory ?? join(homedir(), 'Library', 'Application Support', 'Zcash Brave Wallet Tracker', 'observer', 'state');
  const file = join(dir, 'samples.json');
  const clock = options.clock ?? Date.now;
  if (mode === '--heartbeat' || mode === '--summary') {
    const now = clock();
    let samples: Sample[] = [], unreadable = false;
    try { samples = history(file, now); }
    catch { unreadable = true; }
    const last = samples.at(-1);
    const heartbeat = unreadable ? 'invalid' : !last ? 'missing' : now - last.at > maxGapMs ? 'late' : 'current';
    let delivery = 'off';
    if (notify) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      delivery = deliver(join(dir, 'heartbeat-alert.json'), heartbeat === 'current' ? null : 'Observer heartbeat missing or invalid',
        'Observer heartbeat restored', send);
    }
    return { heartbeat, delivery, last, summary: summarize(samples, now), exitCode: heartbeat === 'current' ? 0 : 1 };
  }

  const report = await checkPublication(options.request, clock);
  const problem = incident(report);
  const exitCode = report.exitCode || (problem ? 1 : 0);
  if (mode === '--dry-run') return { report, problem, exitCode };
  const at = Date.parse(report.checkedAt);
  const samples = history(file, at).filter(s => s.at >= at - windowMs - maxGapMs && s.at < at);
  const generated = 'generatedAt' in report ? Date.parse(report.generatedAt) : null;
  samples.push({ at, generated, incident: problem });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  write(file, samples);
  const delivery = notify ? deliver(join(dir, 'site-alert.json'), problem, 'Publication and source checks recovered', send) : 'off';
  return { report, problem, delivery, summary: summarize(samples, at), exitCode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await observe(process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode;
  } catch {
    console.error('Observer configuration, history or notification failed. See docs/monitoring.md.');
    process.exitCode = 1;
  }
}
