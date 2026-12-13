/**
 * The channel between the test process and the reporter.
 *
 * When SKULD_TEST_REPORT=1, the helper appends one JSON line per event to a file of its own
 * worker (`<channel dir>/<pid>-<threadId>.jsonl`). The reporter, in the runner's main process,
 * empties the directory when the run starts and reads and deletes the files when it ends.
 * Append-only files need no end-of-test hook, so this works with jest workers and with vitest
 * threads and forks alike.
 *
 * The directory is `SKULD_TEST_CHANNEL_DIR` when set, else a folder in the OS temp dir named
 * after a hash of the working directory, which the workers and the main process share.
 *
 * The current test is read from the runner's own `expect.getState()` (`testPath`,
 * `currentTestName`), which jest and vitest both provide. No runner module is imported.
 */
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { threadId } from 'node:worker_threads';

export type ChannelRecord =
  | { t: 'f'; file: string; flow: string; steps: Array<string | null> }
  | { t: 'e'; id: string; file: string; name: string; inst: string; action: string; kind: string; target: string; access: string; outcome: string; wrapper?: string }
  | { t: 'o'; id: string; outcome: string }
  | { t: 'r'; file: string; name: string; inst: string }
  | { t: 'c'; file: string; name: string; tag: string };

export function reportEnabled(): boolean {
  return process.env.SKULD_TEST_REPORT === '1';
}

export function channelDir(cwd: string = process.cwd()): string {
  const fromEnv = process.env.SKULD_TEST_CHANNEL_DIR;
  if (fromEnv) return path.resolve(fromEnv);
  const hash = createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
  return path.join(os.tmpdir(), `skuld-test-${hash}`);
}

interface ExpectLike {
  getState?: () => { testPath?: string; currentTestName?: string } | undefined;
}

/** The test file and the full name of the running case, as the runner reports them. */
export function currentTest(): { file?: string; name?: string } {
  const g = globalThis as Record<string | symbol, unknown>;
  const candidates = [g.expect, g[Symbol.for('expect-global')]] as Array<ExpectLike | undefined>;

  for (const candidate of candidates) {
    if (!candidate || typeof candidate.getState !== 'function') continue;
    try {
      const state = candidate.getState();
      if (state && typeof state.testPath === 'string' && state.testPath !== '') {
        const name = typeof state.currentTestName === 'string' && state.currentTestName !== '' ? state.currentTestName : undefined;
        return { file: state.testPath, name };
      }
    } catch {
      // a runner without this state: nothing is reported
    }
  }
  return {};
}

const base = randomUUID();
let counter = 0;

/** An id that is unique across workers, threads and module instances. Never written to a report. */
export function nextId(): string {
  counter += 1;
  return `${base}-${counter}`;
}

let ensuredDir: string | undefined;

/** Appends one record to this worker's channel file. Never throws: a report must not break a test. */
export function emit(record: ChannelRecord): void {
  try {
    const dir = channelDir();
    if (ensuredDir !== dir) {
      fs.mkdirSync(dir, { recursive: true });
      ensuredDir = dir;
    }
    fs.appendFileSync(path.join(dir, `${process.pid}-${threadId}.jsonl`), `${JSON.stringify(record)}\n`);
  } catch {
    // the report is best effort
  }
}

/** Reporter side: remove what an earlier run left behind. */
export function clearChannel(dir: string = channelDir()): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Reporter side: read every record and delete the channel files. */
export function drainChannel(dir: string = channelDir()): ChannelRecord[] {
  const records: ChannelRecord[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
  } catch {
    return records;
  }

  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const line of text.split('\n')) {
      if (line === '') continue;
      try {
        const parsed = JSON.parse(line) as ChannelRecord;
        if (parsed && typeof parsed === 'object' && typeof parsed.t === 'string') records.push(parsed);
      } catch {
        // a torn line (a worker killed mid-write) is skipped
      }
    }
  }

  fs.rmSync(dir, { recursive: true, force: true });
  return records;
}
