import { describe, expect, test } from 'bun:test';
import { importLineOf, mountChange } from '#web/library/rules/mount';

const github = { exportName: 'github', importFrom: '@edgar/extension-github', call: 'github()' };

const generated = [
  "import { defineConfig } from '@edgar/core';",
  "import { linear } from '@edgar/extension-linear';",
  '',
  'export default defineConfig({',
  '  extensions: [',
  "    linear({ teams: ['PLAT'] }),",
  '  ],',
  '});',
  '',
].join('\n');

describe('mountChange', () => {
  test('adds the import after the last import and the call last in the list, as edgar init writes them', () => {
    expect(mountChange(generated, github)).toEqual({
      added: 2,
      lines: [
        { kind: 'context', number: 2, text: "import { linear } from '@edgar/extension-linear';" },
        { kind: 'add', number: 3, text: "import { github } from '@edgar/extension-github';" },
        { kind: 'context', number: 4, text: '' },
        { kind: 'context', number: 7, text: "    linear({ teams: ['PLAT'] })," },
        { kind: 'add', number: 8, text: '    github(),' },
        { kind: 'context', number: 9, text: '  ],' },
      ],
    });
  });

  test('gives nothing for a file with no extensions list, or with the list on one line', () => {
    expect([
      mountChange(
        "import { defineConfig } from '@edgar/core';\nexport default defineConfig({});",
        github,
      ),
      mountChange('export default defineConfig({ extensions: [] });', github),
      mountChange('export default defineConfig({\n  extensions: [\n', github),
    ]).toEqual([undefined, undefined, undefined]);
  });

  test('adds only the call when the name is already imported, and nothing when both are there', () => {
    const imported = generated.replace(
      "import { linear } from '@edgar/extension-linear';",
      "import { linear } from '@edgar/extension-linear';\nimport { github } from '@edgar/extension-github';",
    );
    const mounted = imported.replace(
      "    linear({ teams: ['PLAT'] }),",
      "    linear({ teams: ['PLAT'] }),\n    github({ repos: ['acme/api'] }),",
    );
    expect([mountChange(imported, github), mountChange(mounted, github)]).toEqual([
      {
        added: 1,
        lines: [
          { kind: 'context', number: 7, text: "    linear({ teams: ['PLAT'] })," },
          { kind: 'add', number: 8, text: '    github(),' },
          { kind: 'context', number: 9, text: '  ],' },
        ],
      },
      { added: 0, lines: [] },
    ]);
  });

  test('puts the import first in a file without imports, and closes the list at its own indent', () => {
    const bare = 'export default {\n  extensions: [\n    other({ list: [\n    ] }),\n  ],\n};';
    expect(mountChange(bare, github)).toEqual({
      added: 2,
      lines: [
        { kind: 'add', number: 1, text: "import { github } from '@edgar/extension-github';" },
        { kind: 'context', number: 2, text: 'export default {' },
        { kind: 'context', number: 5, text: '    ] }),' },
        { kind: 'add', number: 6, text: '    github(),' },
        { kind: 'context', number: 7, text: '  ],' },
      ],
    });
  });

  test('writes the import line as edgar init does', () => {
    expect(importLineOf(github)).toBe("import { github } from '@edgar/extension-github';");
  });
});
