import { defineExtension, incidentFeeder, projectName, secret, severity } from '@edgar/core';
import { z } from 'zod';
import { tokenSource } from './auth/token';
import { commitPattern } from './logs/entry';
import { searchLogs } from './logs/search';
import { cloudSource } from './logs/source';

export { loggingScope, signAssertion, tokenSource, type TokenSource } from './auth/token';
export { cloudSource, type CloudContext, type CloudOptions } from './logs/source';

/** How long a kind of error stays one incident after it was last seen. */
const windowMinutes = 60;

/** Google Cloud Logging: the log entries of one project, read with a service account key, as evidence, as incidents, and through a search tool for agents. */
export const googleCloudLogging = defineExtension({
  name: 'google-cloud-logging',
  title: 'Cloud Logging',
  version: '0.1.0',
  options: z.strictObject({
    projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'use a Google Cloud project id'),
    filter: z.string().min(1).max(2000).optional(),
    minSeverity: severity.default('error'),
    dailyCap: z.int().min(1).max(1000).default(10),
    services: z
      .record(z.string().trim().min(1).max(500), projectName)
      .refine((map) => Object.keys(map).length <= 200, 'map at most 200 services')
      .default({}),
    defaultProject: projectName.optional(),
    commitPattern: commitPattern.optional(),
  }),
  environment: z.object({ GOOGLE_APPLICATION_CREDENTIALS_JSON: secret }),
  hosts: ['logging.googleapis.com', 'oauth2.googleapis.com'],
  logs: ({ options, environment, fetch }) =>
    cloudSource({
      options,
      fetch,
      tokens: tokenSource(environment.GOOGLE_APPLICATION_CREDENTIALS_JSON, fetch, Date.now),
      now: Date.now,
    }),
  feeder: ({ options, environment, fetch, log }) =>
    incidentFeeder(
      cloudSource({
        options,
        fetch,
        tokens: tokenSource(environment.GOOGLE_APPLICATION_CREDENTIALS_JSON, fetch, Date.now),
        now: Date.now,
      }),
      {
        source: 'google-cloud-logging',
        name: 'Cloud Logging',
        minSeverity: options.minSeverity,
        dailyCap: options.dailyCap,
        windowMinutes,
        placement: { places: options.services, defaultProject: options.defaultProject },
        log,
        link: `https://console.cloud.google.com/logs/query?project=${options.projectId}`,
      },
    ),
  tools: [searchLogs()],
});
