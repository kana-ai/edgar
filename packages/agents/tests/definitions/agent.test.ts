import { describe, expect, test } from 'bun:test';
import { parseAgent } from '../../src/definitions/agent';

const frontmatter = [
  'name: assistant',
  'description: Answers questions about the workspace.',
  'runtime: claude-code',
  'model: sonnet',
  'memory: {}',
];

/**
 * Builds an AGENT.md from front matter lines and a body.
 * @param lines The front matter lines.
 * @param body The instruction text.
 * @returns The file's text.
 */
function agentText(lines: readonly string[], body = '# Assistant\n\nBe brief.\n'): string {
  return ['---', ...lines, '---', body].join('\n');
}

describe('parseAgent', () => {
  test('parses plain YAML front matter, keeps the body, and defaults tools, skills and memory', () => {
    const parsed = parseAgent('agents/assistant/AGENT.md', 'assistant', agentText(frontmatter));
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        frontmatter: {
          name: 'assistant',
          tools: [],
          skills: [],
          memory: { project: 'recall', agent: 'none' },
        },
        instructions: '# Assistant\n\nBe brief.\n',
      },
    });
    expect(parsed.ok ? parsed.value.definitionSha256 : '').toMatch(/^[0-9a-f]{64}$/);
  });

  test('takes any runtime name, and refuses one that is not a name', () => {
    const runtimes = ['acme-agent', 'Claude Code', '', 'x'].map((runtime) => {
      const lines = frontmatter.map((line) =>
        line.startsWith('runtime:') ? `runtime: "${runtime}"` : line,
      );
      const parsed = parseAgent('a', 'assistant', agentText(lines));
      return parsed.ok ? parsed.value.frontmatter.runtime : 'refused';
    });
    expect(runtimes).toEqual(['acme-agent', 'refused', 'refused', 'refused']);
  });

  test('keeps an effort the agent sets, and leaves it unset otherwise', () => {
    const efforts = [[], ['effort: max']].map((lines) => {
      const parsed = parseAgent('a', 'assistant', agentText([...frontmatter, ...lines]));
      return parsed.ok ? parsed.value.frontmatter.effort : 'refused';
    });
    expect(efforts).toEqual([undefined, 'max']);
  });

  test('keeps a fallback model the agent sets, and leaves it unset otherwise', () => {
    const models: readonly (string | undefined)[] = [[], ['fallback_model: haiku']].map((lines) => {
      const parsed = parseAgent('a', 'assistant', agentText([...frontmatter, ...lines]));
      return parsed.ok ? parsed.value.frontmatter.fallback_model : 'refused';
    });
    expect(models).toEqual([undefined, 'haiku']);
  });

  test('a changed file gets a new definition hash', () => {
    const before = parseAgent('a', 'assistant', agentText(frontmatter));
    const after = parseAgent('a', 'assistant', agentText(frontmatter, 'Be thorough.\n'));
    const hashes = [before, after].map((result) =>
      result.ok ? result.value.definitionSha256 : '',
    );
    expect(new Set(hashes).size).toBe(2);
  });

  test('an unknown key names the keys accepted where it was found', () => {
    const top = parseAgent('a', 'assistant', agentText([...frontmatter, 'colour: blue']));
    const nested = parseAgent(
      'a',
      'assistant',
      agentText([
        ...frontmatter.filter((line) => line !== 'memory: {}'),
        'memory:',
        '  shared: true',
      ]),
    );
    const accepted = [top, nested].map((result) =>
      result.ok
        ? []
        : result.error.map((entry) => [entry.code, entry.fix.split('Accepted keys: ')[1]]),
    );
    expect(accepted).toEqual([
      [
        [
          'error_unknown_key',
          'name, description, runtime, model, fallback_model, effort, tools, skills, memory.',
        ],
      ],
      [['error_unknown_key', 'project, agent.']],
    ]);
  });

  const refused = [
    {
      name: 'no front matter',
      folder: 'assistant',
      text: '# Assistant\n',
      code: 'error_frontmatter_missing',
    },
    {
      name: 'executable front matter',
      folder: 'assistant',
      text: agentText(frontmatter).replace(/^---/, '---js'),
      code: 'error_frontmatter_executable',
    },
    {
      name: 'front matter that is not YAML',
      folder: 'assistant',
      text: agentText(['name: [assistant']),
      code: 'error_frontmatter_unreadable',
    },
    {
      name: 'a reserved name prefix',
      folder: 'edgar-helper',
      text: agentText(['name: edgar-helper', ...frontmatter.slice(1)]),
      code: 'error_name_reserved',
    },
    {
      name: 'a name that differs from its folder',
      folder: 'helper',
      text: agentText(frontmatter),
      code: 'error_name_mismatch',
    },
    {
      name: 'a body over 32 KB',
      folder: 'assistant',
      text: agentText(frontmatter, 'x'.repeat(32_769)),
      code: 'error_instructions_too_large',
    },
    {
      name: 'an unknown tool',
      folder: 'assistant',
      text: agentText([...frontmatter, 'tools: [browser]']),
      code: 'error_invalid_value',
    },
    {
      name: 'an unknown effort',
      folder: 'assistant',
      text: agentText([...frontmatter, 'effort: ultra']),
      code: 'error_invalid_value',
    },
    {
      name: 'a missing model',
      folder: 'assistant',
      text: agentText(frontmatter.filter((line) => !line.startsWith('model'))),
      code: 'error_invalid_value',
    },
  ] as const;

  test.each(refused)('refuses $name', ({ folder, text, code }) => {
    expect(parseAgent('a', folder, text)).toMatchObject({ ok: false, error: [{ code }] });
  });
});
