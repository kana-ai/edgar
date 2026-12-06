import { err, ok, problem, type Problem, type Problems, type Result } from '@edgar/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import { prose } from '../shared/messages';
import { CitedFact, MoveProof, PersonNeeds, ProposedClose } from '../verdicts/triage';

/** A path relative to the repository root, as a plan names it. */
export const repositoryPath = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (path) => path.split('/').every((part) => part !== '..' && part !== '.git' && part !== ''),
    'a path is relative to the repository root, with no empty, .. or .git segment',
  );

/** The most paths a plan names, those the review loop adds included. */
export const planPathLimit = 200;

/** The kinds of change a plan picks one of. */
const changeTypes = ['bug-fix', 'improvement', 'security-fix', 'performance-fix'] as const;

/** One more part of a change, in the repository of another project of the workspace: the project, the paths there and what changes there. */
export const PlanPart = z.strictObject({
  project: z.string().min(1).max(100),
  paths: z.array(repositoryPath).min(1).max(200),
  summary: prose(4000),
});
/** One more part of a change, in another project's repository. */
export type PlanPart = z.infer<typeof PlanPart>;

/** The saved plan: the pull request's title, the kind of change, the paths it expects to touch, the tests to add, the risk with its reason, a summary, for release notes whether it breaks existing use and what a user does to move to it, and the parts of the change in other projects' repositories, when it spans several; a plan stored before those has none. */
export const Plan = z.strictObject({
  title: z.string().min(1).max(200),
  type: z.enum(changeTypes),
  paths: z.array(repositoryPath).min(1).max(planPathLimit),
  tests: z.array(prose(300)).max(50),
  risk: z.enum(['low', 'medium', 'high']),
  riskReason: prose(500),
  summary: prose(4000),
  breaking: z.boolean().exactOptional(),
  migration: prose(2000).exactOptional(),
  parts: z.array(PlanPart).min(1).max(3).exactOptional(),
});
/** The saved plan. */
export type Plan = z.infer<typeof Plan>;

/** What a planner answers instead of a plan when the card should get no code change: the reason people read, whether it declines because the work belongs in another project, how to close the finding the card is in its scanner, with the lines of code that prove it, and the commits that already fixed it, a flag, close or fact that cannot be read being left out. */
export const PlanDecline = z.strictObject({
  decline: prose(1000),
  elsewhere: z.union([z.boolean(), z.unknown().transform(() => undefined)]).optional(),
  close: z.union([ProposedClose, z.unknown().transform(() => undefined)]).optional(),
  facts: z.array(CitedFact).max(20).optional(),
});

/** What a planner answers instead of a plan when the card's work belongs to another project of the workspace: the project's name, the reason the card is told, and the file and line that prove the code is there, a proof that cannot be read being left out, so it never sinks the answer. */
export const PlanMove = z.strictObject({
  move: z.strictObject({
    project: z.string().min(1).max(100),
    reason: prose(1000),
    proof: z.union([MoveProof, z.unknown().transform(() => undefined)]).optional(),
  }),
});

/** The furthest ahead a planner's wait may reach, in days; a later time ends the run declined. */
export const planWaitDays = 3;

/** The most times one run waits for a time its planner named; a planner that asks to wait again after that ends the run declined. */
export const planWaitLimit = 3;

/** How long one timed wait for the planner's time lasts, in seconds; the run waits again while the time is still ahead. */
export const planWaitSeconds = 3600;

/** What a planner answers instead of a plan when only time blocks the change, such as a release that must be a day old, a cooldown, or a stated date or hour: why, and the ISO time, with its offset, from which it can plan. */
export const PlanWait = z.strictObject({
  wait: prose(1000),
  until: z.iso.datetime({ offset: true }),
});
/** What a planner answers when only time blocks the change. */
export type PlanWait = z.infer<typeof PlanWait>;

/** What carrying out an option needs beyond Edgar's own work: `nothing`, a value a person types (`input`), or an authority only a person holds. */
export const OptionNeeds = z.enum(['nothing', ...PersonNeeds.options]);

const optionId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'is lowercase letters, digits and dashes');

/** One choice a planner's question offers a person: the id an answer names, the words a person reads, and what carrying it out needs, which a reply written before it was asked for leaves out. */
const PlanOption = z.strictObject({
  id: optionId,
  label: prose(200),
  needs: OptionNeeds.exactOptional(),
});

/** What a planner answers instead of a plan when a person must decide first: the question, two to six choices with distinct ids, and the id of the one it recommends, which a reply written before it was asked for leaves out. */
export const PlanAsk = z
  .strictObject({
    ask: prose(1600),
    options: z
      .array(PlanOption)
      .min(2)
      .max(6)
      .refine(
        (options) => new Set(options.map((option) => option.id)).size === options.length,
        'gives each option its own id',
      ),
    recommended: optionId.exactOptional(),
  })
  .refine(
    (asked) =>
      asked.recommended === undefined ||
      asked.options.some((option) => option.id === asked.recommended),
    { path: ['recommended'], message: 'names the id of one of the options' },
  );
/** What a planner answers when a person must decide first. */
export type PlanAsk = z.infer<typeof PlanAsk>;

/** A value JSON holds as it is. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

/** What a plan freezes: the parsed card input and the non-secret configuration. */
export type FrozenInputs = {
  readonly input: Json;
  readonly configuration: Json;
};

/** The frozen inputs and the sha256 of their canonical JSON. */
export type Frozen = FrozenInputs & { readonly digest: string };

/**
 * Parses a model's plan.
 * @param value The plan, already decoded from JSON.
 * @returns The plan, or one problem per schema issue.
 */
export function parsePlan(value: unknown): Result<Plan, Problems> {
  const parsed = Plan.safeParse(value);
  if (parsed.success) return ok(parsed.data);
  return err(
    parsed.error.issues.map((issue) =>
      problem(errors, 'error_plan_invalid', {
        where: issue.path.length === 0 ? 'the top level' : issue.path.map(String).join('.'),
        reason: issue.message,
      }),
    ),
  );
}

/**
 * Tells a list from an object.
 * @param value A JSON list or object.
 * @returns Whether it is a list.
 */
function isList(value: Json): value is readonly Json[] {
  return Array.isArray(value);
}

/**
 * Writes JSON with object keys sorted by code unit, so equal values give equal text.
 * @param value The value; a number JSON cannot hold is a bug and throws.
 * @returns The canonical JSON text.
 */
function canonical(value: Json): string {
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new RangeError('JSON cannot hold a number that is not finite');
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (isList(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value).toSorted(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
}

/**
 * Hashes the inputs a plan froze.
 * @param inputs The card input and non-secret configuration.
 * @returns The sha256 of their canonical JSON, in hex.
 */
function digestOf(inputs: FrozenInputs): string {
  const value = { input: inputs.input, configuration: inputs.configuration };
  return createHash('sha256').update(canonical(value)).digest('hex');
}

/**
 * Freezes the parsed card input and the non-secret configuration under one digest.
 * @param input The parsed card input.
 * @param configuration The non-secret configuration the run depends on.
 * @returns A copy of both and their digest.
 */
export function freeze(input: Json, configuration: Json): Frozen {
  const inputs = { input: structuredClone(input), configuration: structuredClone(configuration) };
  return { ...inputs, digest: digestOf(inputs) };
}

/**
 * Checks that the inputs a later stage sees are the ones the plan froze.
 * @param frozen What the plan froze.
 * @param current The card input and configuration as the later stage sees them.
 * @returns Nothing when they match, or a conflict that stops the run.
 */
export function verifyFrozen(frozen: Frozen, current: FrozenInputs): Result<void, Problem> {
  const found = digestOf(current);
  if (found === frozen.digest) return ok(undefined);
  return err(problem(errors, 'error_plan_drifted', { expected: frozen.digest, found }));
}
