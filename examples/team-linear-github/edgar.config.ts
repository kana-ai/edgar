import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';
import { github } from '@edgar/extension-github';
import { linear } from '@edgar/extension-linear';

export default defineConfig({
  extensions: [
    linear({ teams: ['ENG'], label: 'edgar' }),
    github({ repos: ['acme/api'] }),
    claudeCode(),
  ],
});
