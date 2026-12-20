// A refresh replaces several files. The working copies are provisional until the
// receipt is complete and the rollback journal has been retired. The workflow
// serializes writers. An interrupted process cannot make a partial set eligible.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { RunRecord } from './types.ts';
import { readJson, writeJson } from './store.ts';
import { sha256 } from './util.ts';

const CONTENT = ['derived/site.json', 'derived/snapshot.json', 'history/events.json'];
const ATTEMPT = ['status.json', 'history/runs.json'];
const RECEIPT = 'generation.json';
const JOURNAL = '.refresh-previous';
const PENDING = '.refresh-staging';
const files = (dir: string) => [...CONTENT, ...ATTEMPT, RECEIPT, ...sourceFiles(dir)];

function sourceFiles(dir: string): string[] {
  const path = join(dir, 'sources');
  return existsSync(path) ? readdirSync(path).filter(f => f.endsWith('.json')).sort().map(f => 'sources/' + f) : [];
}

function copyFiles(from: string, to: string) {
  for (const rel of files(from)) {
    const file = join(from, rel);
    if (existsSync(file)) cpSync(file, join(to, rel));
  }
}

function recover(dir: string) {
  const previous = join(dir, JOURNAL);
  const staging = join(dir, PENDING);
  if (existsSync(previous)) {
    // The journal stays intact throughout recovery, even if recovery itself stops.
    for (const rel of files(dir)) if (!existsSync(join(previous, rel))) rmSync(join(dir, rel), { force: true });
    copyFiles(previous, dir);
    renameSync(previous, staging);
  }
  rmSync(staging, { recursive: true, force: true });
}

export async function withRefreshJournal<T>(dir: string, work: () => Promise<T>): Promise<T> {
  recover(dir);
  // Never turn a mixed checkout into a new trusted baseline in the publishing job.
  if (process.env.TRACKER_REFRESH_ATTEMPT) {
    const prior = readJson<Receipt | null>(join(dir, RECEIPT), null);
    // An initial total outage has no generation to verify. A new read can recover it.
    if (prior?.generation !== null || CONTENT.some(file => existsSync(join(dir, file)))) verifyReceipt(dir);
  }
  const staging = join(dir, PENDING);
  const previous = join(dir, JOURNAL);
  mkdirSync(staging, { recursive: true });
  copyFiles(dir, staging);
  renameSync(staging, previous);
  try {
    const value = await work();
    // One atomic transition makes the completed receipt publishable. Cleanup
    // can be retried independently on the next run.
    renameSync(previous, staging);
    rmSync(staging, { recursive: true });
    return value;
  } catch (err) {
    recover(dir);
    throw err;
  }
}

type Hashes = Record<string, string>;
type Inputs = Record<string, { schema: number; retrievedAt: string | null; sha256: string }>;
interface Receipt {
  format: 1;
  attempt: { id: string; startedAt: string; workflow: string | null; exitCode: number };
  generation: { runId: string | null; generatedAt: string; rulesVersion: number | null; inputs: Inputs; files: Hashes } | null;
  files: Hashes;
  sources: Inputs;
}

function hashes(dir: string, paths: string[]): Hashes {
  return Object.fromEntries(paths.map(rel => [rel, sha256(readFileSync(join(dir, rel), 'utf8'))]));
}

function inputs(dir: string): Inputs {
  return Object.fromEntries(sourceFiles(dir).map(rel => {
    const raw = readFileSync(join(dir, rel), 'utf8');
    const { sourceId, schema, retrievedAt } = JSON.parse(raw);
    if (rel !== 'sources/' + sourceId + '.json') throw new Error('Wrong generation input identity for ' + rel);
    return [sourceId, { schema, retrievedAt, sha256: sha256(raw) }];
  }));
}

function generation(dir: string, runId: string | null = null, knownInputs?: Inputs): Receipt['generation'] {
  const site = readJson<{ generatedAt: string; rulesVersion?: number } | null>(join(dir, CONTENT[0]), null);
  if (!site) return null; // A failed first attempt has no usable generation to publish.
  return { runId, generatedAt: site.generatedAt, rulesVersion: site.rulesVersion ?? null, inputs: knownInputs ?? inputs(dir), files: hashes(dir, CONTENT) };
}

export function completeReceipt(dir: string, run: RunRecord, exitCode: number) {
  const previous = join(dir, JOURNAL);
  const retained = run.outcome === 'failed';
  const prior = readJson<Receipt | null>(join(previous, RECEIPT), null);
  const sources = inputs(dir);
  const receipt: Receipt = {
    format: 1, attempt: { id: run.id, startedAt: run.startedAt, workflow: process.env.TRACKER_REFRESH_ATTEMPT ?? null, exitCode },
    generation: retained ? prior?.generation ?? generation(previous) : generation(dir, run.id, sources),
    files: hashes(dir, ATTEMPT), sources,
  };
  writeJson(join(dir, RECEIPT), receipt);
}

/** Local builds accept older, unsealed data. A publishing job always names the
 * exact workflow attempt and its process result, including a recorded failure. */
export function verifyReceipt(dir: string, workflow?: string, exit?: string) {
  if (existsSync(join(dir, JOURNAL)) || existsSync(join(dir, PENDING))) throw new Error('Incomplete refresh transaction. Run a refresh to recover.');
  const receipt = readJson<Receipt | null>(join(dir, RECEIPT), null);
  const status = readJson<{ receipt?: number; lastRun?: RunRecord }>(join(dir, 'status.json'), {});
  if (!receipt) {
    if (workflow !== undefined || status.receipt !== undefined) throw new Error('Missing completed refresh receipt.');
    return;
  }
  const { attempt, generation: g } = receipt;
  if (workflow !== undefined && (!workflow || attempt.workflow !== workflow || !['0', '1', '2'].includes(exit ?? '') || exit !== String(attempt.exitCode))) {
    throw new Error('Refresh attempt or exit code does not match the completed receipt.');
  }
  if (!g || receipt.format !== 1 || status.receipt !== 1 ||
      !isDeepStrictEqual(hashes(dir, ATTEMPT), receipt.files) || !isDeepStrictEqual(hashes(dir, CONTENT), g.files) ||
      !isDeepStrictEqual(inputs(dir), receipt.sources)) throw new Error('Incomplete generation or mismatched receipt hashes.');
  const run = status.lastRun;
  const history = readJson<RunRecord[]>(join(dir, 'history/runs.json'), []);
  const site = readJson<{ generatedAt: string; rulesVersion?: number } | null>(join(dir, CONTENT[0]), null);
  const snapshot = readJson<{ at: string; rulesVersion?: number } | null>(join(dir, CONTENT[1]), null);
  if (!run || run.id !== attempt.id || run.startedAt !== attempt.startedAt || !isDeepStrictEqual(run, history[0]) ||
      (run.outcome === 'failed' ? 1 : Object.keys(run.stale ?? {}).length ? 2 : 0) !== attempt.exitCode ||
      !Number.isFinite(Date.parse(g.generatedAt)) || g.generatedAt !== site?.generatedAt || g.generatedAt !== snapshot?.at || g.rulesVersion !== (site?.rulesVersion ?? null) ||
      g.rulesVersion !== (snapshot?.rulesVersion ?? null) ||
      (run.outcome !== 'failed' && (g.runId !== run.id || g.generatedAt !== run.startedAt || !isDeepStrictEqual(g.inputs, receipt.sources)))) {
    throw new Error('Mismatched generation, snapshot or completed run receipt.');
  }
  return receipt;
}
