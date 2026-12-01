import { defineExtension } from '@edgar/core';
import { z } from 'zod';
import { iapAuthentication } from './verify/assertion';
import { createKeySet } from './verify/keys';

const domain = z
  .string()
  .max(253)
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'use a Google Workspace domain, such as example.com');

/** Google IAP: proves who sends each request from the assertion IAP signs, for the browser, the CLI and MCP alike. */
export const googleIap = defineExtension({
  name: 'google-iap',
  title: 'Google IAP',
  version: '0.1.0',
  hosts: ['www.gstatic.com'],
  options: z.strictObject({ domains: z.array(domain).min(1).max(10).optional() }).default({}),
  environment: z.object({
    GOOGLE_IAP_AUDIENCE: z
      .string()
      .regex(
        /^\/projects\/\d+\/global\/backendServices\/\d+$/,
        'use /projects/<project number>/global/backendServices/<backend service id>',
      ),
  }),
  authentication: ({ options, environment, fetch }) =>
    iapAuthentication({
      audience: environment.GOOGLE_IAP_AUDIENCE,
      domains: options.domains,
      keys: createKeySet({ fetch, now: Date.now }),
      now: Date.now,
    }),
});
