import { describe, expect, test } from 'bun:test';
import { inlineParts, jsonLine, prettyJson } from '#ui/data-display/transcript-text';

describe('prettyJson', () => {
  test('lays an object out two spaces to a level, empty ones kept on one line', () => {
    expect(prettyJson('{"path":"src/a.ts","lines":[1,2],"meta":{}}')).toBe(
      '{\n  "path": "src/a.ts",\n  "lines": [\n    1,\n    2\n  ],\n  "meta": {}\n}',
    );
  });

  test('still lays out JSON the server cut short', () => {
    expect(prettyJson('{"a":{"b":"cu')).toBe('{\n  "a": {\n    "b": "cu');
  });

  test('leaves text that only starts with a bracket alone', () => {
    expect([prettyJson('[output unavailable]'), prettyJson('plain words')]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe('jsonLine', () => {
  test('tells keys from string values', () => {
    expect(jsonLine('  "path": "src/a.ts", 3').map((part) => part.tone)).toEqual([
      'plain',
      'key',
      'mark',
      'plain',
      'string',
      'mark',
      'plain',
      'value',
    ]);
  });
});

describe('inlineParts', () => {
  test('splits inline code and bold out, and leaves an unclosed mark plain', () => {
    expect(inlineParts('Run \x60bun test\x60 then **ship** it *now')).toEqual([
      { kind: 'plain', text: 'Run ' },
      { kind: 'code', text: 'bun test' },
      { kind: 'plain', text: ' then ' },
      { kind: 'bold', text: 'ship' },
      { kind: 'plain', text: ' it *now' },
    ]);
  });
});
