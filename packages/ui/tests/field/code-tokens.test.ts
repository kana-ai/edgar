import { describe, expect, test } from 'bun:test';
import { codeTokens } from '#ui/field/code-tokens';

describe('codeTokens', () => {
  test('colours TOML comments and headers whole, and strings inside a line', () => {
    expect(codeTokens('# EDGAR settings', 'toml')).toEqual([
      { text: '# EDGAR settings', tone: 'comment' },
    ]);
    expect(codeTokens('[budgets]', 'toml')).toEqual([{ text: '[budgets]', tone: 'heading' }]);
    expect(codeTokens('name = "Acme" # x', 'toml')).toEqual([
      { text: 'name = ' },
      { text: '"Acme"', tone: 'string' },
      { text: ' # x' },
    ]);
  });

  test('keeps an unclosed string coloured to the end of the line', () => {
    expect(codeTokens('a = "open', 'toml')).toEqual([
      { text: 'a = ' },
      { text: '"open', tone: 'string' },
    ]);
  });

  test('marks Markdown headings and leaves plain text alone', () => {
    expect(codeTokens('## Skills', 'markdown')).toEqual([{ text: '## Skills', tone: 'comment' }]);
    expect(codeTokens('"quoted"', 'plain')).toEqual([{ text: '"quoted"' }]);
    expect(codeTokens('', 'toml')).toEqual([]);
  });
});
