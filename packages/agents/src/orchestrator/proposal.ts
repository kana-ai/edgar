import { artifactId, err, memoryId, ok, problem, type Problems, type Result } from '@edgar/core';
import { z } from 'zod';
import { instructionsLimit } from '../definitions/agent';
import { agentName, skillName, ToolName } from '../definitions/names';
import { errors } from '../error';

/** The stages of a card's run, in order. */
export const stageNames = [
  'triage',
  'plan',
  'slot',
  'implement',
  'verify',
  'review',
  'draft_pr',
  'ci',
  'ready',
] as const;

/** Parses a stage name. */
export const StageName = z.enum(stageNames);
/** One stage of a card's run. */
export type StageName = z.infer<typeof StageName>;

export { artifactId, memoryId, type ArtifactId, type MemoryId } from '@edgar/core';

/** A fact a proposal rests on; each kind is checked by a deterministic checker before the engine decides. */
export const FactRef = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('commit'),
    repository: z.string().regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
  z.strictObject({ kind: z.literal('check'), checkRunId: z.string().min(1).max(80) }),
  z.strictObject({
    kind: z.literal('quote'),
    artifactId,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({ kind: z.literal('memory'), id: memoryId }),
]);
/** A fact a proposal rests on. */
export type FactRef = z.infer<typeof FactRef>;

/** What a dynamic agent may choose; approval and limits stay global. */
export const DynamicAgentSpec = z.strictObject({
  name: agentName,
  description: z.string().min(1).max(300),
  instructions: z
    .string()
    .refine(
      (text) => Buffer.byteLength(text) <= instructionsLimit,
      'the instructions are above 32 KB',
    ),
  tools: z.array(ToolName).max(32).default([]),
  skills: z.array(skillName).max(32).default([]),
});

const option = z.strictObject({ id: z.string().min(1).max(40), label: z.string().min(1).max(200) });

const ask = z
  .strictObject({
    kind: z.literal('ask'),
    question: z.string().min(1).max(1000),
    options: z.array(option).min(2).max(5),
    recommended: z.string().min(1).max(40),
  })
  .refine((value) => value.options.some((entry) => entry.id === value.recommended), {
    message: 'recommended must be the id of one of the options',
    path: ['recommended'],
  })
  .refine(
    (value) => new Set(value.options.map((entry) => entry.id)).size === value.options.length,
    {
      message: 'every option needs its own id',
      path: ['options'],
    },
  );

/** What the orchestrator model may propose; the engine decides whether it happens. */
export const Proposal = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('advance'),
    to: StageName,
    reason: z.string().min(1).max(500),
    facts: z.array(FactRef).min(1).max(20),
  }),
  ask,
  z.strictObject({
    kind: z.literal('delegate'),
    agent: agentName,
    message: z.string().min(1).max(8000),
    reply: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  }),
  z.strictObject({ kind: z.literal('create_agent'), spec: DynamicAgentSpec }),
  z.strictObject({ kind: z.literal('retire_agent'), agent: agentName }),
  z.strictObject({
    kind: z.literal('capture'),
    scope: z.enum(['project', 'agent']),
    title: z.string().min(1).max(200),
    body: z.string().refine((text) => Buffer.byteLength(text) <= 65_536, 'the body is above 64 KB'),
  }),
  z.strictObject({
    kind: z.literal('finish'),
    outcome: z.enum(['done', 'nothing', 'blocked']),
    facts: z.array(FactRef).max(20),
  }),
]);
/** What the orchestrator model may propose. */
export type Proposal = z.infer<typeof Proposal>;

/**
 * Parses a model's reply as a proposal.
 * @param value The reply, already decoded from JSON.
 * @returns The proposal, or one problem per schema issue for the model to act on.
 */
export function parseProposal(value: unknown): Result<Proposal, Problems> {
  const parsed = Proposal.safeParse(value);
  if (parsed.success) return ok(parsed.data);
  return err(
    parsed.error.issues.map((issue) =>
      problem(errors, 'error_proposal_invalid', {
        where: issue.path.length === 0 ? 'the top level' : issue.path.map(String).join('.'),
        reason: issue.message,
      }),
    ),
  );
}
