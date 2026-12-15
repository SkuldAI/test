/** The report builder: format, classification, order, covers, reset, hashes (spec 4.2). */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { HELPER, VERSION } from '../src/index';
import type { ChannelRecord } from '../src/channel';
import { buildReports, hashContent, tagOfCaseName, writeReports } from '../src/report';
import type { CaseResult } from '../src/report';

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-report-'));
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  write('src/flows/note/create_note.ts', 'export default [];\n');
  write('src/actions/account/getUser.ts', 'export function getUser() {}\n');
  write('tests/flows/note/create_note.test.ts', '// flow test\n');
  write('tests/actions/account/getUser.test.ts', '// action test\n');
  write('tests/lib/other.test.ts', '// not a flow\n');
  return root;
}

const FLOW = 'note/create_note';

function sample(root: string) {
  const file = path.join(root, 'tests/flows/note/create_note.test.ts');
  const actionFile = path.join(root, 'tests/actions/account/getUser.test.ts');
  const eff = (id: string, name: string, action: string, target: string, access: string, extra: Partial<Extract<ChannelRecord, { t: 'e' }>> = {}): ChannelRecord =>
    ({ t: 'e', id, file, name, inst: 'i1', action, kind: target.startsWith('state.') ? 'state' : 'port', target, access, outcome: 'ok', ...extra });

  const cases: CaseResult[] = [
    { file, titles: [`${FLOW}: errors`, 'answers 400'], status: 'passed' },
    { file, titles: [FLOW, 'creates the note'], status: 'passed' },
    { file, titles: [FLOW, 'a skipped one'], status: 'skipped' },
    { file, titles: ['formatNote', 'shapes the note'], status: 'passed' },
    { file, titles: ['createNote', 'when saving', 'fails loudly'], status: 'failed' },
    { file, titles: ['createNote', '@effect models.Note.save - writes the note once'], status: 'passed' },
    { file, titles: ['getUser', 'finds the user'], status: 'passed' },
    { file, titles: ['helpers', 'not an action'], status: 'passed' },
    { file, titles: ['a case outside any describe'], status: 'passed' },
    { file: path.join(root, 'tests/lib/other.test.ts'), titles: ['lib', 'works'], status: 'passed' },
    { file: actionFile, titles: ['getUser', 'creates the account on first sight'], status: 'passed' },
  ];

  const save = 'createNote @effect models.Note.save - writes the note once';
  const records: ChannelRecord[] = [
    { t: 'f', file, flow: FLOW, steps: ['getUser', null, 'createNote', 'formatNote'] },
    eff('1', save, 'getUser', 'models.Account.findOneAndUpdate', 'write'),
    { t: 'r', file, name: save, inst: 'i1' },
    eff('2', save, 'createNote', 'models.Note.save', 'write'),
    eff('3', save, 'createNote', 'models.Note.new', 'read'),
    eff('4', save, 'createNote', 'models.Note.save', 'write'),
    eff('5', save, 'createNote', 'idempotency.claim', 'write', { wrapper: 'withIdempotency' }),
    eff('6', save, 'createNote', 'state.note', 'write'),
    eff('7', 'createNote when saving fails loudly', 'createNote', 'models.Note.save', 'write'),
    { t: 'o', id: '7', outcome: 'threw' },
    { t: 'c', file, name: 'formatNote shapes the note', tag: '@writes data.response' },
    { t: 'c', file, name: save, tag: '@writes state.note' },
    eff('8', `${FLOW} creates the note`, 'unknown', 'log.info', 'read'),
    { t: 'e', id: '9', file: actionFile, name: 'getUser creates the account on first sight', inst: 'i2', action: 'getUser', kind: 'port', target: 'models.Account.findOneAndUpdate', access: 'write', outcome: 'ok' },
  ];
  return { cases, records };
}

describe('buildReports', () => {
  it('writes one report per flow and per action file, in the format of the spec', () => {
    const root = project();
    const { cases, records } = sample(root);
    const reports = buildReports({ root, cases, records, joiner: ' ' });

    expect([...reports.keys()]).toEqual(['tests/skuld-effects/actions/account/getUser.json', 'tests/skuld-effects/note/create_note.json']);

    const text = reports.get('tests/skuld-effects/note/create_note.json') as string;
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    expect(JSON.parse(text)).toEqual({
      schema: 1,
      helper: `@skuldai/test ${VERSION}`,
      flow: FLOW,
      sources: {
        flow: hashContent('export default [];\n'),
        tests: [hashContent('// flow test\n')],
      },
      suites: [
        { name: 'getUser', kind: 'action', cases: [{ name: 'finds the user', covers: [], status: 'passed', effects: [] }] },
        {
          name: 'createNote',
          kind: 'action',
          cases: [
            {
              name: '@effect models.Note.save - writes the note once',
              covers: ['@effect models.Note.save', '@writes state.note'],
              status: 'passed',
              effects: [
                { action: 'createNote', kind: 'port', target: 'idempotency.claim', access: 'write', outcome: 'ok', count: 1, wrapper: 'withIdempotency' },
                { action: 'createNote', kind: 'port', target: 'models.Note.new', access: 'read', outcome: 'ok', count: 1 },
                { action: 'createNote', kind: 'port', target: 'models.Note.save', access: 'write', outcome: 'ok', count: 2 },
                { action: 'createNote', kind: 'state', target: 'state.note', access: 'write', outcome: 'ok', count: 1 },
              ],
            },
            {
              name: 'when saving > fails loudly',
              covers: [],
              status: 'failed',
              effects: [{ action: 'createNote', kind: 'port', target: 'models.Note.save', access: 'write', outcome: 'threw', count: 1 }],
            },
          ],
        },
        { name: 'formatNote', kind: 'action', cases: [{ name: 'shapes the note', covers: ['@writes data.response'], status: 'passed', effects: [] }] },
        {
          name: FLOW,
          kind: 'flow',
          cases: [
            { name: 'a skipped one', covers: [], status: 'skipped', effects: [] },
            { name: 'creates the note', covers: [], status: 'passed', effects: [{ action: 'unknown', kind: 'port', target: 'log.info', access: 'read', outcome: 'ok', count: 1 }] },
          ],
        },
        { name: `${FLOW}: errors`, kind: 'flow', cases: [{ name: 'answers 400', covers: [], status: 'passed', effects: [] }] },
      ],
    });

    // fixed key order
    expect(Object.keys(JSON.parse(text))).toEqual(['schema', 'helper', 'flow', 'sources', 'suites']);
    expect(text).toContain('{\n              "action": "createNote",\n              "kind": "port",\n              "target": "idempotency.claim",\n              "access": "write",\n              "outcome": "ok",\n              "count": 1,\n              "wrapper": "withIdempotency"\n            }');
    // no wrapper: the key is left out
    expect(text).toContain('"target": "models.Note.save",\n              "access": "write",\n              "outcome": "ok",\n              "count": 2\n            }');

    expect(JSON.parse(reports.get('tests/skuld-effects/actions/account/getUser.json') as string)).toEqual({
      schema: 1,
      helper: HELPER,
      action: 'account/getUser',
      sources: { action: hashContent('export function getUser() {}\n'), tests: [hashContent('// action test\n')] },
      suites: [{
        name: 'getUser',
        kind: 'action',
        cases: [{ name: 'creates the account on first sight', covers: [], status: 'passed', effects: [{ action: 'getUser', kind: 'port', target: 'models.Account.findOneAndUpdate', access: 'write', outcome: 'ok', count: 1 }] }],
      }],
    });
  });

  it('is byte-identical whatever the order of the cases and of the channel files', () => {
    const root = project();
    const { cases, records } = sample(root);
    const a = buildReports({ root, cases, records, joiner: ' ' });
    // another worker split: effects of other cases arrive in another order (per-case order of reset is kept)
    const shuffled = [...records.filter((r) => r.t !== 'e' || r.id > '6'), ...records.filter((r) => r.t === 'e' && r.id <= '6')];
    const resetSafe = [records[0] as ChannelRecord, ...records.slice(1, 3), ...shuffled.filter((r) => !records.slice(0, 3).includes(r))];
    const b = buildReports({ root, cases: [...cases].reverse(), records: resetSafe, joiner: ' ' });
    expect([...b.entries()]).toEqual([...a.entries()]);
  });

  it('holds no timestamps, durations, ids, paths or argument values', () => {
    const root = project();
    const { cases, records } = sample(root);
    for (const text of buildReports({ root, cases, records, joiner: ' ' }).values()) {
      expect(text).not.toContain(root);
      expect(text).not.toContain(os.tmpdir());
      expect(text).not.toMatch(/"(args|duration|time|timestamp|runId|id|file|inst)"/);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    }
  });

  it('uses the vitest joiner to find a case\'s effects', () => {
    const root = project();
    const file = path.join(root, 'tests/flows/note/create_note.test.ts');
    const reports = buildReports({
      root,
      cases: [{ file, titles: ['createNote', 'nested', 'saves'], status: 'passed' }],
      records: [
        { t: 'f', file, flow: FLOW, steps: ['createNote'] },
        { t: 'e', id: 'a', file, name: 'createNote > nested > saves', inst: 'i', action: 'createNote', kind: 'port', target: 'models.Note.save', access: 'write', outcome: 'ok' },
      ],
      joiner: ' > ',
    });
    expect(JSON.parse([...reports.values()][0] as string).suites[0].cases[0].effects).toHaveLength(1);
  });

  it('hashes contents with line endings normalised to \\n, and says when a source is missing', () => {
    expect(hashContent('a\r\nb\rc\n')).toBe(hashContent('a\nb\nc\n'));
    expect(hashContent('a\n')).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashContent('a\n')).not.toBe(hashContent('b\n'));

    const root = project();
    const file = path.join(root, 'tests/flows/gone/flow.test.ts');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    const reports = buildReports({ root, cases: [{ file, titles: ['gone/flow', 'runs'], status: 'passed' }], records: [], joiner: ' ' });
    expect(JSON.parse(reports.get('tests/skuld-effects/gone/flow.json') as string).sources).toEqual({ flow: 'missing', tests: [hashContent('x')] });
  });

  it('honours the root, srcDir, testsDir and outDir options', () => {
    const root = project();
    fs.renameSync(path.join(root, 'src'), path.join(root, 'app'));
    fs.renameSync(path.join(root, 'tests'), path.join(root, 'spec'));
    const file = path.join(root, 'spec/flows/note/create_note.test.ts');
    const reports = buildReports({
      root,
      options: { srcDir: 'app', testsDir: 'spec', outDir: 'reports' },
      cases: [{ file, titles: [FLOW, 'runs'], status: 'passed' }],
      records: [],
      joiner: ' ',
    });
    expect([...reports.keys()]).toEqual(['reports/note/create_note.json']);
    expect(JSON.parse(reports.get('reports/note/create_note.json') as string).sources.flow).toBe(hashContent('export default [];\n'));
    expect(buildReports({ root, options: { testsDir: 'spec' }, cases: [{ file, titles: [FLOW, 'runs'], status: 'passed' }], records: [], joiner: ' ' }).has('spec/skuld-effects/note/create_note.json')).toBe(true);
  });

  it('reads the tag line from the start of a case name', () => {
    expect(tagOfCaseName('@effect models.Note.save - writes the note once')).toBe('@effect models.Note.save');
    expect(tagOfCaseName('@throws {HttpError} 400 - rejects')).toBe('@throws {HttpError} 400');
    expect(tagOfCaseName('@writes state.account')).toBe('@writes state.account');
    expect(tagOfCaseName('writes the note once')).toBeUndefined();
    expect(tagOfCaseName('@ not a tag')).toBeUndefined();
  });
});

describe('the wrapper field', () => {
  const build = (root: string, records: ChannelRecord[]) => {
    const file = path.join(root, 'tests/flows/note/create_note.test.ts');
    const text = buildReports({ root, cases: [{ file, titles: ['createNote', 'saves'], status: 'passed' }], records, joiner: ' ' }).get('tests/skuld-effects/note/create_note.json') as string;
    return { text, effects: JSON.parse(text).suites[0].cases[0].effects as Array<Record<string, unknown>> };
  };
  const records = (root: string): ChannelRecord[] => {
    const file = path.join(root, 'tests/flows/note/create_note.test.ts');
    const eff = (id: string, target: string, access: string, wrapper?: string): ChannelRecord =>
      ({ t: 'e', id, file, name: 'createNote saves', inst: 'i', action: 'createNote', kind: 'port', target, access, outcome: 'ok', ...(wrapper ? { wrapper } : {}) });
    return [
      { t: 'f', file, flow: FLOW, steps: ['createNote'] },
      eff('1', 'clock.now', 'read', 'withRetry'),
      eff('2', 'clock.now', 'read'),
      eff('3', 'clock.now', 'read', 'withIdempotency'),
      eff('4', 'clock.now', 'read', 'withRetry'),
      eff('5', 'idempotency.claim', 'write', 'withIdempotency'),
      eff('6', 'models.Note.save', 'write'),
    ];
  };

  it('is the last key of an effect a wrapper made, and is left out of an effect the action made', () => {
    const root = project();
    const { effects } = build(root, records(root));

    // the same target is counted per wrapper; the action's own calls come first, then the wrappers by name
    expect(effects).toEqual([
      { action: 'createNote', kind: 'port', target: 'clock.now', access: 'read', outcome: 'ok', count: 1 },
      { action: 'createNote', kind: 'port', target: 'clock.now', access: 'read', outcome: 'ok', count: 1, wrapper: 'withIdempotency' },
      { action: 'createNote', kind: 'port', target: 'clock.now', access: 'read', outcome: 'ok', count: 2, wrapper: 'withRetry' },
      { action: 'createNote', kind: 'port', target: 'idempotency.claim', access: 'write', outcome: 'ok', count: 1, wrapper: 'withIdempotency' },
      { action: 'createNote', kind: 'port', target: 'models.Note.save', access: 'write', outcome: 'ok', count: 1 },
    ]);
    expect(effects.map((e) => Object.keys(e))).toEqual([
      ['action', 'kind', 'target', 'access', 'outcome', 'count'],
      ['action', 'kind', 'target', 'access', 'outcome', 'count', 'wrapper'],
      ['action', 'kind', 'target', 'access', 'outcome', 'count', 'wrapper'],
      ['action', 'kind', 'target', 'access', 'outcome', 'count', 'wrapper'],
      ['action', 'kind', 'target', 'access', 'outcome', 'count'],
    ]);
  });

  it('gives the same bytes on a second run and whatever the order of the records', () => {
    const root = project();
    const list = records(root);
    const first = build(root, list).text;

    expect(build(root, list).text).toBe(first);
    expect(build(root, [list[0] as ChannelRecord, ...list.slice(1).reverse()]).text).toBe(first);
    expect(first).not.toContain('"wrapper": null');
    expect(first).not.toContain('"wrapper": ""');
  });
});

describe('writeReports', () => {
  it('writes the files and leaves an unchanged file alone', () => {
    const root = project();
    const { cases, records } = sample(root);
    const reports = buildReports({ root, cases, records, joiner: ' ' });
    expect(writeReports(root, reports)).toEqual([...reports.keys()]);
    const file = path.join(root, 'tests/skuld-effects/note/create_note.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(reports.get('tests/skuld-effects/note/create_note.json'));
    expect(writeReports(root, reports)).toEqual([]);
  });
});

describe('version', () => {
  it('is the same in package.json, the VERSION file and the helper field', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    expect(pkg.name).toBe('@skuldai/test');
    expect(pkg.version).toBe(VERSION);
    expect(fs.readFileSync(path.join(process.cwd(), 'VERSION'), 'utf8')).toBe(`${VERSION}\n`);
    expect(HELPER).toBe('@skuldai/test 0.1.1');
  });

  it('has no runtime dependency, and the engine and the runners are optional peers', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    expect(pkg.dependencies).toBeUndefined();
    for (const name of ['@skuldai/flows', '@skuldai/flows-hoa', 'jest', 'vitest']) {
      expect(pkg.peerDependenciesMeta[name]).toEqual({ optional: true });
    }
    const sources = fs.readdirSync(path.join(process.cwd(), 'src')).map((f) => fs.readFileSync(path.join(process.cwd(), 'src', f), 'utf8')).join('\n');
    expect(sources).not.toMatch(/\b(jest|vi)\.fn\b/);
    expect(sources).not.toMatch(/from '(vitest|jest|@jest\/globals|@(?:skuldai|codeinkit)\/[a-z-]+)'/);
  });
});
