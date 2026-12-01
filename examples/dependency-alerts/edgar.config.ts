import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [
    github({ repos: ['acme/web'] }),
    github({ repos: ['acme/web'], feed: 'dependabot' }, { id: 'github-alerts' }),
    claudeCode(),
  ],
});
