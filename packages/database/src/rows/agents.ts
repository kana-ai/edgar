import { projectId, runId } from '@edgar/core';
import { z } from 'zod';
import { agentKinds, agentStatuses, memoryKinds, memoryStatuses } from '../../tables';
import { bytes, integer, jsonValue, timestamp } from './parse';

/** A row of `agents`. */
export const agentRow = z.strictObject({
  id: z.uuid(),
  project_id: projectId.nullable(),
  name: z.string(),
  kind: z.enum(agentKinds),
  definition_path: z.string().nullable(),
  definition: jsonValue,
  definition_sha256: bytes,
  created_by_run: runId.nullable(),
  status: z.enum(agentStatuses),
  created_at: timestamp,
  retired_at: timestamp.nullable(),
});

/** A row of `memory_scopes`. */
export const memoryScopeRow = z.strictObject({
  id: z.uuid(),
  project_id: projectId,
  agent_id: z.uuid().nullable(),
  revision: z.int().min(0),
  entries: integer,
  bytes: z.int().min(0),
});

/** A row of `memories`. */
export const memoryRow = z.strictObject({
  id: z.uuid(),
  project_id: projectId,
  agent_id: z.uuid().nullable(),
  kind: z.enum(memoryKinds),
  status: z.enum(memoryStatuses),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  content_sha256: bytes,
  importance: integer,
  embedding: z.string().nullable(),
  embedding_model: z.string().nullable(),
  actor: jsonValue,
  source_run_id: runId.nullable(),
  created_at: timestamp,
  updated_at: timestamp,
});
