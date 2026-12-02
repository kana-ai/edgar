import {
  callKey,
  epoch,
  memberId,
  microUsd,
  projectId,
  runId,
  stepId,
  workerId,
} from '@edgar/core';
import { z } from 'zod';
import {
  actorKinds,
  artifactKinds,
  deliveries,
  eventTypes,
  leaseKinds,
  runStatuses,
  runWaits,
  signalStatuses,
  stepDisplays,
  stepKinds,
  stepStatuses,
} from '../../tables';
import { bytes, integer, jsonValue, timestamp } from './parse';

/** A row of `runs`. */
export const runRow = z.strictObject({
  id: runId,
  project_id: projectId,
  workflow: z.string(),
  workflow_fingerprint: z.string(),
  release: z.string(),
  trigger_key: z.string(),
  title: z.string(),
  ticket: z.string().nullable(),
  requested_by: memberId.nullable(),
  retry_of: runId.nullable(),
  retry_from_stage: integer.nullable(),
  status: z.enum(runStatuses),
  epoch,
  event_count: integer,
  internal_retries: integer,
  waiting_on: z.enum(runWaits).nullable(),
  wait_signal: z.string().nullable(),
  wake_at: timestamp.nullable(),
  ready_at: timestamp,
  cancel_requested_at: timestamp.nullable(),
  budget_micro_usd: microUsd,
  spent_micro_usd: microUsd,
  deadline_at: timestamp,
  deadline_seconds: integer.nullable(),
  settings: jsonValue,
  input: jsonValue,
  failure: jsonValue.nullable(),
  park_reason: z.string().nullable(),
  priority: integer,
  created_at: timestamp,
  started_at: timestamp.nullable(),
  finished_at: timestamp.nullable(),
  updated_at: timestamp,
});

/** A row of `steps`. */
export const stepRow = z.strictObject({
  id: stepId,
  run_id: runId,
  name: z.string(),
  seq: integer,
  iteration: integer,
  stage: integer,
  kind: z.enum(stepKinds),
  display: z.enum(stepDisplays),
  status: z.enum(stepStatuses),
  attempt: integer,
  max_attempts: integer,
  delivery: z.enum(deliveries).nullable(),
  call_key: callKey.nullable(),
  possibly_sent: z.boolean(),
  ready_at: timestamp,
  input: jsonValue.nullable(),
  output: jsonValue.nullable(),
  failure: jsonValue.nullable(),
  jump_to: z.string().nullable(),
  started_at: timestamp.nullable(),
  finished_at: timestamp.nullable(),
  created_at: timestamp,
});

/** A row of `questions`: what a run asked a person before its wait, with the options the wait accepts. */
export const questionRow = z.strictObject({
  id: z.uuid(),
  run_id: runId,
  wait_step: z.string(),
  prompt: z.string(),
  options: jsonValue,
  recommendation: z.string().nullable(),
  asked_at: timestamp,
});

/** A row of `step_events`. */
export const stepEventRow = z.strictObject({
  run_id: runId,
  n: integer,
  step_id: stepId.nullable(),
  epoch,
  type: z.enum(eventTypes),
  actor_kind: z.enum(actorKinds),
  actor_id: z.string(),
  release: z.string(),
  data: jsonValue,
  at: timestamp,
});

/** A row of `signals`. */
export const signalRow = z.strictObject({
  id: z.uuid(),
  run_id: runId,
  name: z.string(),
  dedupe_key: z.string(),
  payload: jsonValue,
  sent_by: z.string(),
  answered: jsonValue.nullable(),
  status: z.enum(signalStatuses),
  consumed_by: stepId.nullable(),
  created_at: timestamp,
});

/** A row of `workers`. */
export const workerRow = z.strictObject({
  id: workerId,
  release: z.string(),
  pid: integer,
  slots: integer,
  started_at: timestamp,
  heartbeat_at: timestamp,
  stopped_at: timestamp.nullable(),
});

/** A row of `leases`. */
export const leaseRow = z.strictObject({
  kind: z.enum(leaseKinds),
  subject_id: z.uuid(),
  worker_id: workerId,
  epoch,
  token_hash: bytes,
  expires_at: timestamp,
  acquired_at: timestamp,
});

/** A row of `artifacts`. */
export const artifactRow = z.strictObject({
  id: z.uuid(),
  run_id: runId,
  step_id: stepId.nullable(),
  kind: z.enum(artifactKinds),
  path: z.string(),
  sha256: bytes,
  bytes: z.int().min(0),
  public_name: z.string().nullable(),
  created_at: timestamp,
});
