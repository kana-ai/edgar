import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';
import { docker } from '@edgar/extension-docker';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [
    github({ repos: ['acme/api'] }),
    docker({ containers: { label: 'com.example.watch=true' }, minSeverity: 'error', dailyCap: 10 }),
    claudeCode(),
  ],
});
