import { describe, expect, test } from 'bun:test';
import { builtInExtensions } from '../../src/registry/builtin';

const entries = Object.values(builtInExtensions);

describe('builtInExtensions', () => {
  test('each entry names the module and export that hold its definition', async () => {
    const found = await Promise.all(
      entries.map(async (entry) => {
        const module: unknown = await import(entry.importFrom);
        const factory: unknown =
          typeof module === 'object' && module !== null
            ? Reflect.get(module, entry.exportName)
            : undefined;
        return (
          typeof factory === 'function' &&
          'definition' in factory &&
          factory.definition === entry.definition
        );
      }),
    );
    expect(found).toEqual(entries.map(() => true));
  });

  test('every extension but google-cloud-logging mounts with no options', () => {
    const plain = entries.filter((entry) => entry !== builtInExtensions['google-cloud-logging']);
    expect(plain.map((entry) => entry.definition.options.safeParse(undefined).success)).toEqual(
      plain.map(() => true),
    );
  });

  test('google-cloud-logging needs the project it reads', () => {
    const options = builtInExtensions['google-cloud-logging'].definition.options;
    expect(options.safeParse(undefined).success).toBe(false);
    expect(options.safeParse({ projectId: 'demo-project' }).success).toBe(true);
  });

  test('claude-code needs one of its sign-in variables', () => {
    const variables = builtInExtensions['claude-code'].definition.environment;
    expect(variables.safeParse({}).success).toBe(false);
    expect(variables.safeParse({ ANTHROPIC_API_KEY: 'demo' }).success).toBe(true);
    expect(variables.safeParse({ CLAUDE_CODE_OAUTH_TOKEN: 'demo' }).success).toBe(true);
    expect(variables.safeParse({ CLAUDE_CODE_OAUTH_TOKENS: 'demo-1,demo-2' }).success).toBe(true);
  });
});
