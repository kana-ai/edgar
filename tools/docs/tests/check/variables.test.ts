import { describe, expect, test } from 'bun:test';
import { undocumentedVariables } from '../../src/check/variables';

const doc = '| `EDGAR_PORT` | 4100 |\n`EDGAR_SECRET_<NAME>` holds a secret.';

describe('undocumentedVariables', () => {
  test('passes listed names, and a prefix the page names a variable for', () => {
    const source = {
      path: 'apps/edgard/src/main.ts',
      text: "env['EDGAR_PORT'];\nconst name = `EDGAR_SECRET_${key}`;",
    };
    expect(undocumentedVariables([source], doc)).toEqual([]);
  });

  test('names each missing variable once, at its first use', () => {
    const first = {
      path: 'packages/runtime/src/a.ts',
      text: "\nenv.EDGAR_GIT_TOKEN;\nenv['EDGAR_GIT_TOKEN'];",
    };
    const second = { path: 'packages/runtime/src/b.ts', text: 'EDGAR_GIT_TOKEN EDGAR_PORTS' };
    expect(undocumentedVariables([first, second], doc)).toMatchObject([
      {
        message:
          'packages/runtime/src/a.ts:2 names EDGAR_GIT_TOKEN, which docs/reference/environment.md does not list.',
      },
      {
        message:
          'packages/runtime/src/b.ts:1 names EDGAR_PORTS, which docs/reference/environment.md does not list.',
      },
    ]);
  });
});
