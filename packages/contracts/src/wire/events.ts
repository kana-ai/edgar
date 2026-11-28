import { z } from 'zod';
import { Cursor, Identifier, Version } from './fields';

/** Where to read the feed from, and how long to wait for news; 25 seconds at most. */
export const EventsQuery = z.strictObject({
  after: Cursor.optional(),
  wait: z.coerce
    .number<string | number>()
    .int()
    .min(0)
    .default(0)
    .transform((seconds) => Math.min(seconds, 25)),
});

/** Something changed; the client fetches again what it shows. */
export const Invalidation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('run'), runId: Identifier, version: Version }),
  z.strictObject({ kind: z.literal('config'), generationHash: z.string().max(128) }),
  z.strictObject({ kind: z.literal('members') }),
]);

/** The news after a position, and the position to ask from next. */
export const Events = z.strictObject({
  cursor: Cursor,
  events: z.array(Invalidation).max(500),
});
