import { describe, expect, test } from 'bun:test';
import { escapeHtml, renderMarkdown } from '../../src/http/markdown';

describe('renderMarkdown', () => {
  test('escapes every character HTML gives a meaning, so a script tag stays text', () => {
    expect(renderMarkdown('<script>alert("x")</script> & \'y\'')).toBe(
      '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</p>',
    );
    expect(escapeHtml('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  test('links only https addresses, never javascript: or http:', () => {
    expect(renderMarkdown('[docs](https://example.com/a_b?c=1&d=2)')).toBe(
      '<p><a href="https://example.com/a_b?c=1&amp;d=2" rel="noopener noreferrer nofollow">docs</a></p>',
    );
    expect(renderMarkdown('[x](javascript:alert(1))')).toBe('<p>[x](javascript:alert(1))</p>');
    expect(renderMarkdown('[x](http://example.com)')).toBe('<p>[x](http://example.com)</p>');
    expect(renderMarkdown('[x](https://example.com/"onmouseover=alert(1))')).not.toContain('"on');
  });

  test('writes headings, paragraphs, bold, italic and code', () => {
    expect(renderMarkdown('# Notes\n## Fixed\n### Small\nOne\nline\n\n**a** *b* _c_ `*d*`')).toBe(
      [
        '<h1>Notes</h1>',
        '<h2>Fixed</h2>',
        '<h3>Small</h3>',
        '<p>One line</p>',
        '<p><strong>a</strong> <strong>b</strong> <em>c</em> <code>*d*</code></p>',
      ].join('\n'),
    );
    expect(renderMarkdown('#### Four')).toBe('<p>#### Four</p>');
  });

  test('writes bullets with one level of nesting by a two-space indent', () => {
    expect(renderMarkdown('- one\n  - one.a\n    - one.b\n* two\nafter')).toBe(
      [
        '<ul><li>one<ul><li>one.a</li><li>one.b</li></ul></li><li>two</li></ul>',
        '<p>after</p>',
      ].join('\n'),
    );
    expect(renderMarkdown('  - alone')).toBe('<ul><li>alone</li></ul>');
  });
});
