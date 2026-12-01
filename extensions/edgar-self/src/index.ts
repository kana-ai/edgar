import { defineExtension, incidentFeeder } from '@edgar/core';
import { z } from 'zod';

/** How long a kind of failure stays one incident after it was last seen, and how long it must stay quiet to close. */
const windowMinutes = 60;

/** Edgar's own failures: failed runs whose failure is a bug, read from Edgar's database by the host, as evidence and as incidents Edgar can fix. */
export const edgarSelf = defineExtension({
  name: 'edgar-self',
  title: 'EDGAR',
  version: '0.1.0',
  options: z
    .strictObject({
      dailyCap: z.int().min(1).max(1000).default(5),
    })
    .prefault({}),
  environment: z.object({}),
  logs: ({ failures }) => failures,
  feeder: ({ mountId, options, failures, log }) =>
    incidentFeeder(failures, {
      source: mountId,
      name: 'EDGAR',
      minSeverity: 'error',
      dailyCap: options.dailyCap,
      windowMinutes,
      resolve: true,
      log,
    }),
});
