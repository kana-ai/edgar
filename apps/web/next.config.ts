import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

/** The web app's Next.js settings: a standalone server traced from the repository root, the workspace packages it compiles from source, no framework banner, and a consent page no other site may frame, so no one can trick a click on Allow. */
const configuration: NextConfig = {
  headers: () =>
    Promise.resolve([
      {
        source: '/authorize',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
    ]),
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@edgar/ui', '@edgar/contracts', '@edgar/core', '@edgar/configuration'],
};

export default configuration;
