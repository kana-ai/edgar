import { z } from 'zod';

/** A run, step, question, approval or memory id. */
export const Identifier = z.uuid();

/** A project's name in `edgar.toml`. */
export const ProjectSlug = z
  .string()
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** A role a member holds; the least role a route needs. */
export const Role = z.enum(['viewer', 'operator', 'admin']);

/** A parsed role. */
export type Role = z.output<typeof Role>;

/** An ISO time with an offset. */
export const Instant = z.iso.datetime({ offset: true });

/** A list position from a query string; lists fetch one more row than they return. */
export const Cursor = z
  .string()
  .max(64)
  .regex(/^[0-9]+$/);

/** How many rows a list returns: 50 by default, 200 at most. */
export const Limit = z.coerce.number<string | number>().int().min(1).max(200).default(50);

/** A web address a page may link to: https only, so no script or data address reaches an href. */
export const WebLink = z.url({ protocol: /^https$/ }).max(2000);

/** A version an action expects, so a repeated click is refused as stale. */
export const Version = z.number().int().min(0);
