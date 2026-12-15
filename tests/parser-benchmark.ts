import assert from 'node:assert/strict';

// Every invocation runs the input, including under npm run check. Only the isolated
// benchmark job collects timings. A slow runner must not prevent a data refresh.
const benchmark = process.env.TRACKER_BENCHMARK === '1';
type Exercise = (attempt: number) => void;

function samples(run: Exercise): number[] {
  const times = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = performance.now();
    run(attempt);
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b);
}

export function parserLimit(yardstick: Exercise): number {
  if (benchmark) return Math.max(1000, 10 * samples(yardstick)[1]);
  yardstick(0);
  return 1000;
}

export function exercise(name: string, limit: number, run: Exercise): void {
  if (!benchmark) {
    run(0);
    return;
  }
  const times = samples(run);
  const report = `${name}: median ${times[1].toFixed(1)} ms, limit ${limit.toFixed(1)} ms, samples ${times.map((n) => n.toFixed(1)).join(', ')}`;
  console.log(report);
  assert.ok(times[1] < limit, report);
}
