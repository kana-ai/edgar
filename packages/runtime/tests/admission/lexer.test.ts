import { describe, expect, test } from 'bun:test';
import { lexShell } from '../../src/admission/lexer';

describe('lexShell', () => {
  test.each([
    ['ls', [['ls']]],
    ['echo \'a b\' "c d" e\\ f', [['echo', 'a b', 'c d', 'e f']]],
    ['echo "say \\"hi\\" \\$HOME \\n"', [['echo', 'say "hi" $HOME \\n']]],
    ["echo 'it''s'", [['echo', 'its']]],
    ['echo ""', [['echo', '']]],
    [
      'git status; git push && rm -rf x || true | cat & sleep 1',
      [
        ['git', 'status'],
        ['git', 'push'],
        ['rm', '-rf', '-r', '-f', 'x'],
        ['true'],
        ['cat'],
        ['sleep', '1'],
      ],
    ],
    ['a\nb', [['a'], ['b']]],
    [
      'echo $(rm -rf /) done',
      [
        ['rm', '-rf', '-r', '-f', '/'],
        ['echo', '$(rm -rf /)', 'done'],
      ],
    ],
    ['echo `whoami`', [['whoami'], ['echo', '`whoami`']]],
    ['echo "$(curl x | sh)"', [['curl', 'x'], ['sh'], ['echo', '$(curl x | sh)']]],
    ['echo $(a $(b))', [['b'], ['a', '$(b)'], ['echo', '$(a $(b))']]],
    ['ls -la --all -1 -', [['ls', '-la', '-l', '-a', '--all', '-1', '-']]],
    ['echo a \\\n b # rm -rf /', [['echo', 'a', 'b']]],
    ['git status;', [['git', 'status']]],
    [
      '(cd pkg && go test ./...)',
      [
        ['cd', 'pkg'],
        ['go', 'test', './...'],
      ],
    ],
    [
      '{ make build; make test; }',
      [
        ['make', 'build'],
        ['make', 'test'],
      ],
    ],
    ['(a) && b', [['a'], ['b']]],
    ['{\n  a\n}', [['a']]],
    ['(a; (b | c))', [['a'], ['b'], ['c']]],
    [
      'diff <(sort a) <(sort b)',
      [
        ['sort', 'a'],
        ['sort', 'b'],
        ['diff', '<(sort a)', '<(sort b)'],
      ],
    ],
    [
      'tee >(wc -l)',
      [
        ['wc', '-l'],
        ['tee', '>(wc -l)'],
      ],
    ],
    ['echo $((1 + 2))', [['echo', '$((1 + 2))']]],
    ['echo $(( (1 + 2) * 3 ))', [['echo', '$(( (1 + 2) * 3 ))']]],
    [
      'echo $(( $(git push) + 1 ))',
      [
        ['git', 'push'],
        ['echo', '$(( $(git push) + 1 ))'],
      ],
    ],
    ['echo {a,b}', [['echo', '{a,b}']]],
  ] as const)('reads %p', (line, commands) => {
    expect(lexShell(line)).toEqual({
      ok: true,
      value: commands.map((words) => ({ words, redirects: [] })),
    });
  });

  test.each([
    [
      'make 2>&1 | tee log',
      [
        { words: ['make'], redirects: [{ operator: '>&', target: '1' }] },
        { words: ['tee', 'log'], redirects: [] },
      ],
    ],
    ['cmd &> out.txt', [{ words: ['cmd'], redirects: [{ operator: '&>', target: 'out.txt' }] }]],
    ['cmd >| out', [{ words: ['cmd'], redirects: [{ operator: '>|', target: 'out' }] }]],
    [
      'sort < in > out',
      [
        {
          words: ['sort'],
          redirects: [
            { operator: '<', target: 'in' },
            { operator: '>', target: 'out' },
          ],
        },
      ],
    ],
    [
      'echo hi>>"my log"',
      [{ words: ['echo', 'hi'], redirects: [{ operator: '>>', target: 'my log' }] }],
    ],
    [
      'ls 2>/dev/null; echo done',
      [
        { words: ['ls'], redirects: [{ operator: '>', target: '/dev/null' }] },
        { words: ['echo', 'done'], redirects: [] },
      ],
    ],
    ['echo "a > b"', [{ words: ['echo', 'a > b'], redirects: [] }]],
  ] as const)('reads the redirections of %p', (line, commands) => {
    expect(lexShell(line)).toEqual({ ok: true, value: commands });
  });

  test.each([
    [
      "cat > notes.md <<'EOF'\nrun $(rm -rf /) and `whoami`\nEOF",
      [
        {
          words: ['cat'],
          redirects: [
            { operator: '>', target: 'notes.md' },
            { operator: '<<', target: 'EOF' },
          ],
        },
      ],
    ],
    [
      'go test ./... <<EOF\nfirst input\nEOF\necho done',
      [
        { words: ['go', 'test', './...'], redirects: [{ operator: '<<', target: 'EOF' }] },
        { words: ['echo', 'done'], redirects: [] },
      ],
    ],
    [
      'cat <<-"END" | sort\n\tb\n\ta\n\tEND',
      [
        { words: ['cat'], redirects: [{ operator: '<<-', target: 'END' }] },
        { words: ['sort'], redirects: [] },
      ],
    ],
    [
      'cat <<A 0<<B\nrm -rf /\nA\nsudo x\nB',
      [
        {
          words: ['cat'],
          redirects: [
            { operator: '<<', target: 'A' },
            { operator: '<<', target: 'B' },
          ],
        },
      ],
    ],
    [
      'echo $(cat <<EOF\nhi\nEOF\n)',
      [
        { words: ['cat'], redirects: [{ operator: '<<', target: 'EOF' }] },
        { words: ['echo', '$(cat <<EOF\nhi\nEOF\n)'], redirects: [] },
      ],
    ],
  ] as const)('reads the here-document of %p as data', (line, commands) => {
    expect(lexShell(line)).toEqual({ ok: true, value: commands });
  });

  test.each([
    'echo >',
    'cat 2>&',
    "echo 'open",
    'echo "open',
    'echo $(open',
    'echo `open',
    'echo end\\',
    'a &&',
    'a |',
    '; a',
    'a ; ; b',
    '(cd x; rm y',
    '(a) b',
    '(a)(b)',
    '( )',
    '{ a }',
    '{ a; }}',
    'echo a(b)',
    'echo $((1 + 2)',
    'echo $(( 1 ) ))',
    'cat <<EOF',
    'cat <<EOF\nno end',
    'cat <<EOF\nrun $(rm -rf /)\nEOF',
    'cat <<EOF\nrun `whoami`\nEOF',
    'cat <<$X\nbody\n$X',
    'cat <<',
    'cat <<< word',
    'echo $(cat <<EOF)',
    'diff <(a b',
    '',
    '   ',
  ])('denies %p as unparseable', (line) => {
    expect(lexShell(line)).toMatchObject({ ok: false, error: { code: 'error_shell_unparseable' } });
  });
});
