import { epoch, runId } from '@edgar/core';
import { z } from 'zod';
import { outboxStatuses, owedWriteStatuses } from '../../tables';
import { bytes, integer, jsonValue, timestamp } from './parse';

/** A row of `outbox`. */
export const outboxRow = z.strictObject({
  id: z.uuid(),
  subscriber: z.string(),
  run_id: runId.nullable(),
  dedupe_key: z.string(),
  payload: jsonValue,
  status: z.enum(outboxStatuses),
  attempts: integer,
  max_attempts: integer,
  ready_at: timestamp,
  lease_epoch: epoch,
  lease_token_hash: bytes.nullable(),
  lease_expires_at: timestamp.nullable(),
  last_failure: jsonValue.nullable(),
  created_at: timestamp,
  delivered_at: timestamp.nullable(),
  thread: z.string().nullable(),
});

/** A row of `owed_writes`. */
export const owedWriteRow = z.strictObject({
  id: z.uuid(),
  extension: z.string(),
  target: z.string(),
  slot: z.string(),
  desired: jsonValue,
  version: integer,
  delivered_version: integer,
  run_id: runId.nullable(),
  status: z.enum(owedWriteStatuses),
  attempts: integer,
  possibly_sent: z.boolean(),
  ready_at: timestamp,
  lease_epoch: epoch,
  lease_token_hash: bytes.nullable(),
  lease_expires_at: timestamp.nullable(),
  last_failure: jsonValue.nullable(),
  updated_at: timestamp,
  parent_id: z.string().nullable(),
});
