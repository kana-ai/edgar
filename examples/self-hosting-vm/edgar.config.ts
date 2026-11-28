import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';
import { github } from '@edgar/extension-github';
import { googleIap } from '@edgar/extension-google-iap';
import { linear } from '@edgar/extension-linear';
import { slack } from '@edgar/extension-slack';

export default defineConfig({
  extensions: [
    googleIap({ domains: ['example.com'] }),
    linear({ teams: ['ENG'], label: 'edgar' }),
    github({ repos: ['acme/api'] }),
    slack({ requests: 'C0123456789', questions: 'C0123456789', domains: ['example.com'] }),
    claudeCode(),
  ],
});
