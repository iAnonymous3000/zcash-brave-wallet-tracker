import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('parser fixtures always run and timing failures are confined to the benchmark command', () => {
  // A zero budget fails regardless of runner speed. Each mode loads its own module.
  const run = (bench: string) => spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { exercise } from './parser-benchmark.ts';
    import assert from 'node:assert/strict';
    assert.throws(() => exercise('correctness', 0, () => { throw new Error('fixture failed'); }), /fixture failed/);
    exercise('timing', 0, n => console.log('attempt ' + n));
  `], { cwd: import.meta.dirname, env: { ...process.env, TRACKER_BENCHMARK: bench }, encoding: 'utf8' });

  const normal = run('');
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(normal.stdout.trim(), 'attempt 0');
  const benchmark = run('1');
  assert.equal(benchmark.status, 1);
  assert.match(benchmark.stdout, /attempt 0\nattempt 1\nattempt 2/);
  assert.match(benchmark.stderr, /timing: median .*limit 0\.0 ms/);
});
