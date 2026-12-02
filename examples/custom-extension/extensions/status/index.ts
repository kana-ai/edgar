import { defineExtension, ok } from '@edgar/core';
import { z } from 'zod';
import { pollIncidents, readIncidents, statusHost } from './incidents';

/** A status page: its incidents as work items, and a tool that lists the open ones. */
export const statusPage = defineExtension({
  name: 'status-page',
  version: '0.1.0',
  options: z
    .strictObject({
      path: z
        .string()
        .regex(/^\/[A-Za-z0-9._/-]*$/, 'use a path such as /api/incidents.json')
        .default('/api/incidents.json'),
    })
    .prefault({}),
  environment: z.object({}),
  hosts: [statusHost],
  feeder: ({ fetch, options }) => ({
    poll: (position, signal) => pollIncidents(fetch, options.path, position, signal),
  }),
  tools: [
    {
      name: 'open_incidents',
      description: 'List the incidents on the status page that are not resolved yet.',
      reads: true,
      input: z.strictObject({}),
      run: async (_input, { fetch, options }, call) => {
        const read = await readIncidents(fetch, options.path, call.signal);
        if (!read.ok) return read;
        return ok(
          read.value
            .filter((incident) => !incident.resolved)
            .map(({ id, name, url }) => ({ id, name, url })),
        );
      },
    },
  ],
});
