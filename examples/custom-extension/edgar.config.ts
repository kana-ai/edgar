import { defineConfig } from '@edgar/core';
import { statusPage } from './extensions/status/index';

export default defineConfig({
  extensions: [statusPage()],
});
