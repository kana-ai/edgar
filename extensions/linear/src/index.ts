import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { linearFeeder } from './issues/poll';
import { linearTracker } from './issues/write';

export { linearFeeder } from './issues/poll';
export { type LinearFeedContext } from './issues/shapes';
export { type LinearTrackerContext } from './issues/find';
export { linearTracker } from './issues/write';

/** Linear: cards as work, comments and status written back. */
export const linear = defineExtension({
  name: 'linear',
  title: 'Linear',
  version: '0.1.0',
  options: z
    .strictObject({
      teams: z
        .array(
          z
            .string()
            .max(10)
            .regex(/^[A-Z0-9]+$/, 'use Linear team keys, such as ENG'),
        )
        .min(1)
        .max(20)
        .optional(),
      label: z.string().min(1).max(80).optional(),
      assigned: z
        .literal('me', 'use "me" to take only the cards assigned to the account of LINEAR_API_KEY')
        .optional(),
      excludeAssigneeEmails: z.array(z.email().max(320)).max(50).optional(),
    })
    .default({}),
  environment: z.object({ LINEAR_API_KEY: z.string().max(200).pipe(secret) }),
  hosts: ['api.linear.app'],
  links: ['linear.app'],
  feeder: linearFeeder,
  tracker: linearTracker,
});
