import { defineExtension, incidentFeeder, severity } from '@edgar/core';
import { z } from 'zod';
import { defaultSocket, maximumContainers, unixFetch } from './client/engine';
import { dockerSource } from './logs/source';

export { defaultSocket, unixFetch, type DockerFetch } from './client/engine';
export { dockerSource, type DockerOptions } from './logs/source';

/** How long a kind of error stays one incident after it was last seen. */
const windowMinutes = 60;

const name = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'use a container name');

/** Docker: the logs of containers on this host, read through a read-only proxy socket, as evidence and as incidents. */
export const docker = defineExtension({
  name: 'docker',
  title: 'Docker',
  version: '0.1.0',
  options: z
    .strictObject({
      socket: z
        .string()
        .max(200)
        .regex(/^\/[A-Za-z0-9._/-]+$/, 'use an absolute socket path')
        .default(defaultSocket),
      containers: z
        .union([
          z.strictObject({ names: z.array(name).min(1).max(maximumContainers) }),
          z.strictObject({
            label: z
              .string()
              .max(200)
              .regex(/^[^=\s]+=\S*$/, 'use key=value'),
          }),
        ])
        .optional(),
      minSeverity: severity.default('error'),
      dailyCap: z.int().min(1).max(1000).default(10),
    })
    .prefault({}),
  environment: z.object({}),
  logs: ({ options }) => dockerSource(options, unixFetch(options.socket)),
  feeder: ({ options, log }) =>
    incidentFeeder(dockerSource(options, unixFetch(options.socket)), {
      source: 'docker',
      name: 'Docker',
      minSeverity: options.minSeverity,
      dailyCap: options.dailyCap,
      windowMinutes,
      log,
    }),
});
