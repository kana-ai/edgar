import { describe, expect, test } from 'bun:test';
import { summaryLimit, toolSummary } from '../../src/port/summary';

describe('toolSummary', () => {
  test.each([
    ['file_path', { file_path: '/work/note.txt' }, '/work/note.txt'],
    ['path', { path: 'src/index.ts' }, 'src/index.ts'],
    ['notebook_path', { notebook_path: 'analysis.ipynb' }, 'analysis.ipynb'],
    ['command', { command: 'bun test' }, 'bun test'],
    ['pattern', { pattern: 'TODO' }, 'TODO'],
    ['url', { url: 'https://example.com/docs' }, 'https://example.com/docs'],
    ['query', { query: 'rate limits' }, 'rate limits'],
    ['description', { description: 'Find the config' }, 'Find the config'],
  ])('reads the key argument %s', (_name, input, summary) => {
    expect(toolSummary(input)).toBe(summary);
  });

  test('takes the key arguments in order, whatever order the input holds them in', () => {
    expect([
      toolSummary({ description: 'List files', command: 'ls -la' }),
      toolSummary({ pattern: 'TODO', path: 'src' }),
      toolSummary({ command: 'cat a', file_path: 'a.txt' }),
    ]).toEqual(['ls -la', 'src', 'a.txt']);
  });

  test('falls back to the first short text field, never a long one or a blank one', () => {
    expect([
      toolSummary({ count: 3, body: 'x'.repeat(500), label: 'nightly', other: 'y' }),
      toolSummary({ command: '   ', name: 'build' }),
    ]).toEqual(['nightly', 'build']);
  });

  test('puts the argument on one line', () => {
    expect(toolSummary({ command: 'bun test\n\t  --randomize\n' })).toBe('bun test --randomize');
  });

  test.each([
    [
      'an Authorization header',
      { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://example.com' },
      'curl -H "Authorization: [redacted]" https://example.com',
    ],
    [
      'an Anthropic key',
      { command: `export KEY=sk-ant-${'a'.repeat(30)}` },
      'export KEY=[redacted]',
    ],
  ])('redacts %s with the transcript redactor', (_name, input, summary) => {
    expect(toolSummary(input)).toBe(summary);
  });

  test('cuts a long argument to the limit with an ellipsis', () => {
    const summary = toolSummary({ command: 'a'.repeat(300) }) ?? '';
    expect([
      summary.length,
      summary.endsWith('…'),
      toolSummary({ command: 'b'.repeat(summaryLimit) }),
    ]).toEqual([summaryLimit, true, 'b'.repeat(summaryLimit)]);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', 'ls'],
    ['a list', ['ls']],
    ['an empty object', {}],
    ['only numbers', { lines: 3 }],
    ['a blank key argument', { command: ' \n ' }],
  ])('gives no summary for %s', (_name, input) => {
    expect(toolSummary(input)).toBeUndefined();
  });
});
