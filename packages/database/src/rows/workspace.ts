import { memberId, projectId, reviewLevels } from '@edgar/core';
import { z } from 'zod';
import { jsonValue, timestamp } from './parse';

/** A row of `projects`. */
export const projectRow = z.strictObject({
  id: projectId,
  slug: z.string(),
  name: z.string(),
  path: z.string(),
  config_digest: z.string(),
  created_at: timestamp,
  archived_at: timestamp.nullable(),
});

/** A row of `members`. */
export const memberRow = z.strictObject({
  id: memberId,
  identity: z.string(),
  email: z.string(),
  display_name: z.string(),
  name: z.string().nullable(),
  chat_user: z.string().nullable(),
  chat_handle: z.string().nullable(),
  role: z.enum(['none', 'viewer', 'operator', 'admin']).nullable(),
  created_at: timestamp,
  archived_at: timestamp.nullable(),
  last_seen_at: timestamp.nullable(),
  review_level: z.enum(reviewLevels).nullable(),
});

/** A row of `config_generations`. */
export const configGenerationRow = z.strictObject({
  id: z.uuid(),
  hash: z.string(),
  files: jsonValue,
  extensions: jsonValue,
  loaded_at: timestamp,
  loaded_by: z.string(),
});

/** A row of `settings_changes`. */
export const settingsChangeRow = z.strictObject({
  id: z.uuid(),
  member_id: memberId,
  file: z.string(),
  before_hash: z.string(),
  after_hash: z.string(),
  diff: z.string(),
  created_at: timestamp,
});
