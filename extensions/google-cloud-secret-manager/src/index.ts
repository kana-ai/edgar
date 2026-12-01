import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { secretManager } from './store/reader';

/** Google Cloud Secret Manager: the workspace's secret store, read with a service account key. */
export const googleCloudSecretManager = defineExtension({
  name: 'google-cloud-secret-manager',
  title: 'Secret Manager',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ GOOGLE_APPLICATION_CREDENTIALS_JSON: secret }),
  hosts: ['oauth2.googleapis.com', 'secretmanager.googleapis.com'],
  secrets: ({ environment, fetch }) =>
    secretManager({
      fetch,
      credentials: environment.GOOGLE_APPLICATION_CREDENTIALS_JSON,
      now: Date.now,
    }),
});
