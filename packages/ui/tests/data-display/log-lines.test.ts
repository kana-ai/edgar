import { describe, expect, test } from 'bun:test';
import {
  anchorOf,
  groupsOf,
  hitsIn,
  logText,
  openByDefault,
  rowsOf,
  stageKey,
  toolKey,
  type Turn,
} from '#ui/data-display/log-lines';

const TURNS: readonly Turn[] = [
  {
    id: 'm1',
    kind: 'model',
    who: 'Claude Code',
    stage: 'plan',
    text: '## Plan\nStream it.',
    time: '09:12',
  },
  {
    id: 't1',
    kind: 'tool',
    who: 'read_file',
    stage: 'build',
    text: '{"path":"src/a.ts","lines":2}',
    summary: 'src/a.ts',
    time: '09:14',
    outcome: 'ok',
    took: '320ms',
  },
  {
    id: 't2',
    kind: 'tool',
    who: 'bash',
    stage: 'build',
    text: '\x1b[31m1 failed\x1b[0m\nprogress 10%\rprogress 100%\n',
    time: '09:19',
    outcome: 'failed',
    took: '3.8s',
  },
  {
    id: 'm2',
    kind: 'model',
    who: 'Claude Code',
    stage: 'plan',
    text: 'Back to the plan.',
    time: '09:20',
  },
];

describe('groupsOf', () => {
  test('groups turns by stage in the order stages first appear, lines numbered from one in each', () => {
    const groups = groupsOf(TURNS);
    expect(groups.map((group) => [group.slug, group.lines.map((line) => line.n)])).toEqual([
      ['plan', [1, 2, 3]],
      ['build', [1, 2, 3, 4, 5, 6, 7, 8]],
    ]);
  });

  test('a tool call opens a group line, its JSON laid out and its colour line kept for drawing', () => {
    const build = groupsOf(TURNS)[1];
    const lines = build?.lines ?? [];
    expect(lines.map((line) => [line.kind, line.text])).toEqual([
      ['tool', 'read_file src/a.ts'],
      ['line', '{'],
      ['line', '  "path": "src/a.ts",'],
      ['line', '  "lines": 2'],
      ['line', '}'],
      ['tool', 'bash'],
      ['line', '1 failed'],
      ['line', 'progress 100%'],
    ]);
    expect(lines[6]).toMatchObject({ format: 'ansi', raw: '\x1b[31m1 failed\x1b[0m', tool: 't2' });
  });

  test('a heading of an agent message is marked, and stage names and states come from what is known', () => {
    const groups = groupsOf(TURNS, { build: { label: 'Build', state: 'failed', took: '2m 05s' } });
    expect([
      groups[0]?.lines[0]?.kind === 'line' && groups[0].lines[0].format,
      groups[1]?.label,
      groups[1]?.state,
    ]).toEqual(['heading', 'Build', 'failed']);
  });

  test('two stage names that make the same anchor get distinct ones', () => {
    const base: Turn = {
      id: 'a',
      kind: 'model',
      who: 'Claude Code',
      stage: 'plan',
      text: 'one',
      time: '09:00',
    };
    const turns = [base, { ...base, id: 'b', stage: 'Plan' }];
    expect(groupsOf(turns).map((group) => group.slug)).toEqual(['plan', 'plan-2']);
  });
});

describe('openByDefault', () => {
  test('opens the running and failed stages and failed tool calls', () => {
    const groups = groupsOf(TURNS, {
      plan: { state: 'succeeded' },
      build: { state: 'running' },
    });
    expect([...openByDefault(groups)].toSorted()).toEqual([stageKey('build'), toolKey('t2')]);
  });

  test('opens the last stage when no stage says how far it got', () => {
    expect(openByDefault(groupsOf(TURNS)).has(stageKey('build'))).toBe(true);
  });
});

describe('rowsOf', () => {
  test('a folded stage shows only its header, and a folded tool call hides its output', () => {
    const groups = groupsOf(TURNS);
    const open = new Set([stageKey('build')]);
    const rows = rowsOf(groups, (key) => open.has(key), '');
    expect(rows.map((row) => (row.kind === 'stage' ? row.id : row.text))).toEqual([
      'plan',
      'build',
      'read_file src/a.ts',
      'bash',
    ]);
  });

  test('a search shows only matching lines, under their tool call and stage, whatever is folded', () => {
    const rows = rowsOf(groupsOf(TURNS), () => false, 'FAILED');
    expect(rows.map((row) => (row.kind === 'stage' ? row.id : row.text))).toEqual([
      'build',
      'bash',
      '1 failed',
    ]);
  });
});

describe('hitsIn', () => {
  test('marks each match ignoring case', () => {
    expect(hitsIn('Fail then fail', 'fail')).toEqual([
      { text: 'Fail', hit: true },
      { text: ' then ', hit: false },
      { text: 'fail', hit: true },
    ]);
  });
});

describe('anchorOf', () => {
  test('finds the keys that show a line, and nothing for a line not loaded yet', () => {
    const groups = groupsOf(TURNS);
    expect([
      anchorOf(groups, 'build-7'),
      anchorOf(groups, 'plan-1'),
      anchorOf(groups, 'build-99'),
    ]).toEqual([[stageKey('build'), toolKey('t2')], [stageKey('plan')], undefined]);
  });
});

describe('logText', () => {
  test('writes every stage with its state and time, tool calls and indented output, without escapes', () => {
    const text = logText(
      groupsOf(TURNS, { build: { label: 'Build', state: 'failed', took: '4s' } }),
    );
    expect(text).toBe(
      [
        '== plan',
        '09:12  ## Plan',
        '09:12  Stream it.',
        '09:20  Back to the plan.',
        '',
        '== Build (failed, 4s)',
        '09:14  >  read_file  src/a.ts  ok  320ms',
        '09:14      {',
        '09:14        "path": "src/a.ts",',
        '09:14        "lines": 2',
        '09:14      }',
        '09:19  >  bash  failed  3.8s',
        '09:19      1 failed',
        '09:19      progress 100%',
        '',
      ].join('\n'),
    );
  });
});
