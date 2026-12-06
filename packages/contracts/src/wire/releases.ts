import { z } from 'zod';
import { Cursor, Identifier, Instant, ProjectSlug } from './fields';

/** Which project's releases to read, in which environment, and which page of them, newest first: 10 releases by default, 50 at most. */
export const ReleasesQuery = z.strictObject({
  project: ProjectSlug,
  environment: z.string().min(1).max(40).optional(),
  cursor: Cursor.optional(),
  limit: z.coerce.number<string | number>().int().min(1).max(50).default(10),
});

/** One card of a release's notes: why it changed (the card's title), what changed, its impact, and whether it breaks existing use with what a user does to move to it. `changed` and `impact` are null when the run kept no plan; the card's `key` and `url` are null when it may show neither, such as a machine finding whose card is not filed yet. */
export const ReleaseNote = z.strictObject({
  runId: Identifier,
  why: z.string().max(500),
  card: z.strictObject({
    key: z.string().max(100).nullable(),
    url: z.string().max(2000).nullable(),
  }),
  pull: z.strictObject({ number: z.number().int().min(1), url: z.string().max(2000) }),
  mergedAt: Instant,
  changed: z.string().max(4000).nullable(),
  impact: z
    .strictObject({ risk: z.enum(['low', 'medium', 'high']), reason: z.string().max(500) })
    .nullable(),
  breaking: z.boolean(),
  migration: z.string().max(2000).nullable(),
});

/** A page of a project's releases, newest first: each commit seen running in an environment, a full sha or the short id its deployer recorded, when it was first deployed, and its notes with breaking changes first; `nextCursor` is null on the last page. */
export const Releases = z.strictObject({
  releases: z
    .array(
      z.strictObject({
        environment: z.string().max(40),
        commit: z.string().regex(/^[0-9a-f]{7,40}$/),
        deployedAt: Instant,
        notes: z.array(ReleaseNote).max(1000),
      }),
    )
    .max(50),
  nextCursor: Cursor.nullable(),
});
