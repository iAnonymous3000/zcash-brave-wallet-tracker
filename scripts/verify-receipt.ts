// Compare the output with the completed refresh before commit, after a rebase and before upload.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { verifyReceipt } from '../src/lib/generation-receipt.ts';
import { dataDir, readJson, ROOT } from '../src/lib/store.ts';
import type { RunRecord } from '../src/lib/types.ts';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const attempt = process.env.TRACKER_REFRESH_ATTEMPT;
  if (!attempt) throw new Error('The publishing workflow must specify the expected refresh attempt.');
  const receipt = verifyReceipt(dataDir(), attempt, process.env.TRACKER_REFRESH_EXIT);
  const output = join(process.env.TRACKER_OUT_DIR || join(ROOT, 'dist'), 'data');
  const status = readJson<unknown>(join(output, 'status.json'), null);
  const { lastRun, sources, rateLimit } = readJson<{ lastRun?: RunRecord; sources?: unknown; rateLimit?: unknown }>(join(dataDir(), 'status.json'), {});
  const runs = readJson<RunRecord[]>(join(output, 'runs.json'), []);
  const recorded = readJson<RunRecord[]>(join(dataDir(), 'history/runs.json'), []);
  const expected = { generatedAt: receipt?.generation?.generatedAt, lastRun, sources, rateLimit: rateLimit ?? {} };
  if (!receipt?.generation || !isDeepStrictEqual(status, expected) || !isDeepStrictEqual(runs, recorded.slice(0, 100))) {
    throw new Error('Pages output does not match the completed refresh attempt.');
  }
}
