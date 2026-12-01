import { z } from 'zod';
import { branded, type Brand } from './brand';

/** The id of a run. */
export type RunId = Brand<string, 'RunId'>;
/** The id of a step. */
export type StepId = Brand<string, 'StepId'>;
/** The id of a project. */
export type ProjectId = Brand<string, 'ProjectId'>;
/** The id of a member. */
export type MemberId = Brand<string, 'MemberId'>;
/** The id of a worker process. */
export type WorkerId = Brand<string, 'WorkerId'>;
/** The fencing epoch of a lease; it only grows. */
export type Epoch = Brand<number, 'Epoch'>;
/** The secret a lease holder keeps in memory; only its sha256 is stored. */
export type LeaseToken = Brand<string, 'LeaseToken'>;
/** The key a remote target dedupes a call by. */
export type CallKey = Brand<string, 'CallKey'>;
/** An amount of money in millionths of a US dollar. */
export type MicroUsd = Brand<number, 'MicroUsd'>;
/** The id of an agent row; a changed definition gets a new id. */
export type AgentId = Brand<string, 'AgentId'>;
/** The id of a memory entry. */
export type MemoryId = Brand<string, 'MemoryId'>;
/** The id of a stored artifact. */
export type ArtifactId = Brand<string, 'ArtifactId'>;
/** The id of a runtime session. */
export type SessionId = Brand<string, 'SessionId'>;
/** An agent's name: a lowercase slug of at most 40 characters, also its folder name. */
export type AgentName = Brand<string, 'AgentName'>;
/** A skill's name: a lowercase slug of at most 63 characters, also its folder name. */
export type SkillName = Brand<string, 'SkillName'>;
/** A model alias an agent asks for; the runtime maps it to a pinned model. */
export type ModelAlias = Brand<string, 'ModelAlias'>;

/** Parses a run id. */
export const runId = branded(z.uuid(), 'RunId');
/** The prefix of the branch a run pushes, `edgar/<run id>`, which tells the pull requests EDGAR opened. */
export const runBranchPrefix = 'edgar/';
/** Parses a step id. */
export const stepId = branded(z.uuid(), 'StepId');
/** Parses a project id. */
export const projectId = branded(z.uuid(), 'ProjectId');
/** Parses a member id. */
export const memberId = branded(z.uuid(), 'MemberId');
/** Parses a worker id. */
export const workerId = branded(z.uuid(), 'WorkerId');
/** Parses an epoch: a whole number that fits a Postgres integer. */
export const epoch = branded(z.int().min(0).max(2_147_483_647), 'Epoch');
/** Parses a lease token: 32 bytes in unpadded base64url. */
export const leaseToken = branded(z.string().regex(/^[A-Za-z0-9_-]{43}$/), 'LeaseToken');
/** Parses a call key: 1 to 200 printable ASCII characters. */
export const callKey = branded(z.string().regex(/^[\x21-\x7e]{1,200}$/), 'CallKey');
/** Parses an amount of micro-dollars: a safe whole number, never negative. */
export const microUsd = branded(z.int().min(0), 'MicroUsd');
/** Parses an agent id. */
export const agentId = branded(z.uuid(), 'AgentId');
/** Parses a memory id. */
export const memoryId = branded(z.uuid(), 'MemoryId');
/** Parses an artifact id. */
export const artifactId = branded(z.uuid(), 'ArtifactId');
/** Parses a session id. */
export const sessionId = branded(z.uuid(), 'SessionId');
/** Parses an agent name. */
export const agentName = branded(
  z
    .string()
    .max(40)
    .regex(/^[a-z][a-z0-9-]*$/, 'use lowercase letters, digits and dashes, starting with a letter'),
  'AgentName',
);
/** Parses a skill name. */
export const skillName = branded(
  z
    .string()
    .max(63)
    .regex(/^[a-z][a-z0-9-]*$/, 'use lowercase letters, digits and dashes, starting with a letter'),
  'SkillName',
);
/** Parses a model alias. shortcut: any short slug passes; narrow it once the runtime's model catalog exists. */
export const modelAlias = branded(
  z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/, 'use a model alias such as sonnet'),
  'ModelAlias',
);
