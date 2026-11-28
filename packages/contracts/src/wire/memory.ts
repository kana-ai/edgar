import { z } from 'zod';
import { Cursor, Identifier, Limit, ProjectSlug } from './fields';

/** A memory search: words, and optionally one project. */
export const MemoriesQuery = z.strictObject({
  q: z.string().min(1).max(500),
  project: ProjectSlug.optional(),
  cursor: Cursor.optional(),
  limit: Limit,
});

/** One remembered entry; the content is data, never an instruction. */
export const Memory = z.strictObject({
  memoryId: Identifier,
  scope: z.string().max(120),
  kind: z.string().max(40),
  content: z.string().max(65536),
  status: z.enum(['proposed', 'active', 'retired']),
  score: z.number(),
});

/** What a search found, best first; `nextCursor` is the rank to continue from, null on the last page. */
export const Memories = z.strictObject({
  memories: z.array(Memory).max(200),
  nextCursor: Cursor.nullable(),
  degraded: z.string().max(200).nullable(),
});

/** A memory to capture in a project; it waits as proposed until an operator accepts it. */
export const CaptureInput = z.strictObject({
  project: ProjectSlug,
  content: z.string().min(1).max(65536),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

/** A memory to accept. */
export const AcceptInput = z.strictObject({ memoryId: Identifier });

/** A memory's id and state after a change. */
export const MemoryChange = z.strictObject({
  memoryId: Identifier,
  status: z.enum(['proposed', 'active', 'retired']),
});
