import { artifactId, microUsd, projectId, runId, stepId } from '@edgar/core';
import { z } from 'zod';
import { sessionEventTypes, sessionOutcomes, sessionRuntimes, sessionStatuses } from '../../tables';
import { bytes, integer, jsonValue, timestamp } from './parse';

const tokens = z.int().min(0);

/** A row of `prices`. */
export const priceRow = z.strictObject({
  id: z.uuid(),
  model: z.string(),
  effective_at: timestamp,
  input_micro_usd_per_mtok: microUsd,
  cache_read_micro_usd_per_mtok: microUsd,
  cache_write_micro_usd_per_mtok: microUsd,
  output_micro_usd_per_mtok: microUsd,
  source: z.url(),
  created_at: timestamp,
});

/** A row of `sessions`. */
export const sessionRow = z.strictObject({
  id: z.uuid(),
  run_id: runId,
  step_id: stepId,
  parent_session_id: z.uuid().nullable(),
  agent_id: z.uuid().nullable(),
  runtime: z.enum(sessionRuntimes),
  model: z.string(),
  provider_session: z.string().nullable(),
  prefix_sha256: bytes,
  definition_sha256: bytes,
  cap_micro_usd: microUsd.nullable(),
  status: z.enum(sessionStatuses),
  outcome: z.enum(sessionOutcomes).nullable(),
  transcript_id: artifactId.nullable(),
  opened_at: timestamp,
  closed_at: timestamp.nullable(),
});

/** A row of `session_events`. */
export const sessionEventRow = z.strictObject({
  session_id: z.uuid(),
  n: integer,
  type: z.enum(sessionEventTypes),
  data: jsonValue,
  at: timestamp,
});

/** A row of `usage`. */
export const usageRow = z.strictObject({
  session_id: z.uuid(),
  request_key: z.string(),
  run_id: runId,
  project_id: projectId,
  model: z.string(),
  input_tokens: tokens,
  output_tokens: tokens,
  cache_read_tokens: tokens,
  cache_write_tokens: tokens,
  price_id: z.uuid().nullable(),
  cost_micro_usd: microUsd,
  complete: z.boolean(),
  recorded_at: timestamp,
});
