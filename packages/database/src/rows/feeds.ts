import { projectId, runId } from '@edgar/core';
import { z } from 'zod';
import { feedItemStates, feedStatuses, feedTrusts } from '../../tables';
import { integer, jsonValue, timestamp } from './parse';

/** A row of `feeds`. */
export const feedRow = z.strictObject({
  id: z.uuid(),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  settings: jsonValue,
  status: z.enum(feedStatuses),
  poll_seconds: integer,
  created_at: timestamp,
  archived_at: timestamp.nullable(),
  paused_by: z.uuid().nullable(),
  paused_at: timestamp.nullable(),
  pause_reason: z.string().nullable(),
});

/** A row of `cursors`. */
export const cursorRow = z.strictObject({
  feed_id: z.uuid(),
  position: z.string().nullable(),
  version: integer,
  advanced_at: timestamp,
  due_at: timestamp,
  failures: integer,
  last_failure: jsonValue.nullable(),
});

/** A row of `feed_items`. */
export const feedItemRow = z.strictObject({
  id: z.uuid(),
  feed_id: z.uuid(),
  upstream_id: z.string(),
  upstream_version: z.string(),
  author_id: z.string(),
  trust: z.enum(feedTrusts),
  title: z.string(),
  body: z.string(),
  run_id: runId.nullable(),
  received_at: timestamp,
  state: z.enum(feedItemStates).nullable(),
  assigned_to_edgar: z.boolean().nullable(),
  assignee_email: z.string().nullable(),
  fingerprint: z.string().nullable(),
  seen_count: integer.nullable(),
  first_seen_at: timestamp.nullable(),
  last_seen_at: timestamp.nullable(),
});
