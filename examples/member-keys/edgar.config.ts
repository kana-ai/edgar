import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';

export default defineConfig({
  extensions: [claudeCode()],
});
