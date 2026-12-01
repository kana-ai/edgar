import { describe, expect, test } from 'bun:test';
import { render } from '@testing-library/react';
import { MarkdownText, parseMarkdown } from '#ui/screens/document/blocks/markdown';
import type { ScreenContext } from '#ui/screens/document/types';

describe('parseMarkdown', () => {
  test('reads headings, lists and paragraphs, a blank line ending each', () => {
    const parts = parseMarkdown('## Payments\n- one\n* two\n\nPlain words\nrun on.\n\n- three');
    expect(parts.map((part) => part.kind)).toEqual(['heading', 'list', 'paragraph', 'list']);
    const [, list, paragraph] = parts;
    expect(list?.kind === 'list' && list.items.map((item) => item.text)).toEqual(['one', 'two']);
    expect(paragraph?.kind === 'paragraph' && paragraph.lines.map((line) => line.at)).toEqual([
      4, 5,
    ]);
  });

  test('a line that starts with a bold mark is text, not a list item', () => {
    expect(parseMarkdown('*Feature:* words').map((part) => part.kind)).toEqual(['paragraph']);
  });

  test('a fence keeps its lines as code, even when it is never closed', () => {
    expect(parseMarkdown('```\n- not a list\n```')).toEqual([
      { kind: 'code', text: '- not a list' },
    ]);
    expect(parseMarkdown('```\nopen')).toEqual([{ kind: 'code', text: 'open' }]);
  });
});

describe('MarkdownText', () => {
  test('links only to a page of the app or over https, never to another host by a protocol-relative address', () => {
    const context: ScreenContext = {
      query: '',
      onNavigate: () => undefined,
      onCall: () => Promise.resolve({ ok: true }),
    };
    const text =
      '[run](/runs/r1) [pr](https://github.com/o/r/pull/1) [away](//evil.example) [slash](/\\evil.example) [js](javascript:alert(1))';
    const { container } = render(<MarkdownText text={text} context={context} />);
    const hrefs = [...container.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href'));
    expect(hrefs).toEqual(['/runs/r1', 'https://github.com/o/r/pull/1']);
  });
});
