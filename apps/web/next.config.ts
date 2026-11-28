import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

/** The web app's Next.js settings: a standalone server traced from the repository root, the workspace packages it compiles from source, and no framework banner. */
const configuration: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@edgar/ui', '@edgar/contracts', '@edgar/core', '@edgar/configuration'],
};

export default configuration;
