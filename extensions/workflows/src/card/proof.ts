import {
  ok,
  type CallFailure,
  type Forge,
  type ProviderError,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { carried, Reply, replyJson } from '../shared/reply';
import { Triaged, type ProjectFacts, type RunInput } from '../shared/state';
import type { MoveProof, ProposedClose } from '../verdicts/triage';
import { PlanDecline, PlanMove } from './plan';
import { forgeOf } from './push';

/** A planner's reply, with why the proof of the move it answered did not hold, absent when it held, could not be checked, was no move, or was stored before the check, and, for a decline that proposes a close, whether the close's proof held, absent when it did not or the reply was stored before the check. */
export const PlanChecked = Reply.extend({
  disproved: z.string().min(1).max(300).optional(),
  proven: z.boolean().optional(),
});

/** What a move's proof is checked against: the run's project, whose forge reads the file, and the projects the card can go to. */
export interface ProofFacts {
  readonly project: ProjectFacts;
  readonly movable: readonly string[];
}

/** The fewest characters besides white space a quote holds, so a few common letters never prove a file. */
const quoteMinimum = 12;

/** The most characters a reason a proof did not hold takes, so it fits the reply it is kept with. */
const reasonLimit = 280;

/**
 * Puts a path a model wrote in the form a forge reads: no leading slash or `./`, no doubled or trailing slash.
 * @param path The path as written.
 * @returns The path from the repository's root.
 */
function rootPath(path: string): string {
  return path
    .trim()
    .replace(/\/{2,}/g, '/')
    .replace(/^(?:\.?\/)+/, '')
    .replace(/\/+$/, '');
}

/**
 * Collapses every run of white space to one space, so a quote matches the file whatever its indentation or line breaks.
 * @param text The text.
 * @returns The text with single spaces, trimmed.
 */
function spaced(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Tells an outage from a refusal: only a failure that may pass, or a forge that is down or rate limited, leaves the proof unknown.
 * @param failure The forge's failure.
 * @returns True for an outage.
 */
function outage(failure: ProviderError): boolean {
  return (
    failure.retry === 'temporary' ||
    failure.kind === 'unavailable' ||
    failure.kind === 'rate_limited'
  );
}

/**
 * Lists every repository of a project the card can go to, first one first; a state stored before the full list was kept has only the first.
 * @param facts The run's project, with the workspace's other projects.
 * @param target The project the card moves to.
 * @returns The repositories, empty when the project is not listed.
 */
function repositoriesOf(facts: ProofFacts, target: string): readonly RepositoryName[] {
  const entry = facts.project.neighbours.find((neighbour) => neighbour.project === target);
  return entry === undefined ? [] : (entry.repositories ?? [entry.repository]);
}

/** What reading a proof's file found: the quoted line, an outage that left it unknown, or why it does not show the code. */
type QuoteRead = 'held' | 'out' | { readonly why: string };

/**
 * Reads the proof's file through the forge and says whether it holds the quoted line: held, out when the forge is down, or why not: missing, a folder, too large, refused, or without the line.
 * @param reader The forge's file reader.
 * @param repository The repository, as the workspace names it.
 * @param proof The proof.
 * @param signal Stops the forge call.
 * @returns What the read found.
 */
async function quoteRead(
  reader: NonNullable<Forge['fileText']>,
  repository: RepositoryName,
  proof: MoveProof,
  signal: AbortSignal,
): Promise<QuoteRead> {
  const path = rootPath(proof.path);
  if (path === '') return { why: 'The proof names no file.' };
  if (proof.quote.replace(/\s/g, '').length < quoteMinimum)
    return {
      why: `The quote is too short to prove anything: quote one whole, distinctive line of at least ${quoteMinimum} characters besides spaces.`,
    };
  const read = await reader(repository, path, signal);
  if (!read.ok)
    return outage(read.error) ? 'out' : { why: `Edgar could not read ${path} in ${repository}.` };
  if (read.value === undefined)
    return {
      why: `${path} is not a file of at most 1 MiB on the default branch of ${repository}.`,
    };
  if (spaced(read.value).includes(spaced(proof.quote))) return 'held';
  return { why: `${path} in ${repository} does not hold the quoted line.` };
}

/**
 * Checks the proof of a move, by triage or the planner: it must name a file in a repository of the project the card moves to, and a line that file holds on the default branch, read through the forge. A move to a project the card cannot go to is left to the move itself; a forge that cannot read files, or is out, lets the move go, so an outage never holds a card.
 * shortcut: the target's repository is read through the run project's forge mount, since the project facts carry no mount for it; add the mount to the neighbours when a workspace mixes forges.
 * @param ports The ports, for the forge.
 * @param facts The run's project and the projects the card can go to.
 * @param target The project the move names.
 * @param proof The proof the move names.
 * @param signal Stops the forge call.
 * @returns Why the proof did not hold, or undefined when it held or could not be checked.
 */
export async function disproof(
  ports: Pick<CardPorts, 'forges'>,
  facts: ProofFacts,
  target: string | undefined,
  proof: MoveProof | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (target === undefined || !facts.movable.includes(target)) return undefined;
  if (proof === undefined)
    return `The move names no proof. Add "proof": {"repository", "path", "quote"}: a file in ${target}'s repository and one line of it that shows the code.`;
  const repositories = repositoriesOf(facts, target);
  if (repositories.length === 0) return undefined;
  const named = proof.repository.toLowerCase();
  const repository = repositories.find((entry) => entry.toLowerCase() === named);
  if (repository === undefined)
    return `The proof names ${proof.repository}, but ${target} works on ${repositories.join(', ')}.`.slice(
      0,
      reasonLimit,
    );
  const forge = forgeOf(ports, facts.project.mount);
  const reader = forge.ok ? forge.value.fileText : undefined;
  if (reader === undefined) return undefined;
  const read = await quoteRead(reader, repository, proof, signal);
  return typeof read === 'string' ? undefined : read.why.slice(0, reasonLimit);
}

/**
 * Tells what a close rests on: its proof lines, for a finding that is wrong or names what the code does not use; for a risk to tolerate, which needs every finding the run carries to have no fixed version, the owner's recorded acceptance when they accepted every one, else its proof lines; and nothing for a risk to tolerate any finding with a fix or no word on one, which the run fixes instead, whatever the owner accepted.
 * @param input The run input, with the findings it carries.
 * @param close The close proposed.
 * @returns What the close rests on.
 */
function closeGround(input: RunInput, close: ProposedClose): 'proof' | 'accepted' | 'refused' {
  if (close.reason !== 'tolerable') return 'proof';
  const items = [input.item, ...input.riders];
  if (!items.every((item) => item.fixable === false)) return 'refused';
  return items.every((item) => item.riskAccepted === true) ? 'accepted' : 'proof';
}

/** Why a risk to tolerate is not taken. */
const fixedText =
  'A finding of this card has a fixed version, or its scanner does not say: a risk to tolerate is closed only when no fix exists, so work the card.';

/**
 * Checks the proof of a close, by triage or the planner: it names from 1 to `closeProofLimit` lines, each in the run's own repository, and the file of each holds its line on the default branch, read through the forge; a risk to tolerate needs none when the owner accepted every finding, and is never proven when one has a fix, or no word on one. Unlike a move, a check that cannot be made fails the close: no proof, a forge that cannot read files, one that is out, or a file it refuses, since closing a finding on a reading nothing proved could hide a real one.
 * @param ports The ports, for the forge.
 * @param state The run's project and input.
 * @param close The close proposed.
 * @param signal Stops the forge calls.
 * @returns Why the close is not proven, in one sentence, or undefined when it is.
 */
export async function closeUnproven(
  ports: Pick<CardPorts, 'forges'>,
  state: { readonly project: ProjectFacts; readonly input: RunInput },
  close: ProposedClose,
  signal: AbortSignal,
): Promise<string | undefined> {
  const ground = closeGround(state.input, close);
  if (ground === 'accepted') return undefined;
  if (ground === 'refused') return fixedText;
  const { project } = state;
  if (close.proof.length === 0)
    return 'The close names no proof lines: quote the lines of code you checked.';
  const forge = forgeOf(ports, project.mount);
  const reader = forge.ok ? forge.value.fileText : undefined;
  if (reader === undefined)
    return "This project's forge cannot read files, so no proof can be checked.";
  for (const line of close.proof) {
    if (line.repository.toLowerCase() !== project.repository.toLowerCase())
      return `A proof line names ${line.repository}, not this project's repository ${project.repository}.`.slice(
        0,
        reasonLimit,
      );
    const read = await quoteRead(reader, project.repository, line, signal);
    if (read === 'out')
      return 'The forge could not be reached, so the proof lines could not be checked.';
    if (read !== 'held') return read.why.slice(0, reasonLimit);
  }
  return undefined;
}

/**
 * Checks the proof of a move the planner answered before the reply is read, as triage's moves are checked, and the proof of a close a decline proposes, as triage's closes are checked; any other reply passes as it is.
 * shortcut: the projects the card can go to are those the plan's state was stored with, so a state stored before they were read checks none; read them again here when that matters.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The planner's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with why its move's proof did not hold or whether its close's proof held, or the failure to read the stored state.
 */
export async function checkedPlan(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof PlanChecked>, CallFailure>> {
  const json = replyJson(reply.text);
  const value = json.ok ? json.value : undefined;
  const moving = PlanMove.safeParse(value);
  const declining = PlanDecline.safeParse(value);
  const close = declining.success ? declining.data.close : undefined;
  if (!moving.success && close === undefined) return ok(reply);
  const stored = await carried(ports, context, 'plan', Triaged);
  if (!stored.ok) return stored;
  if (!moving.success)
    return ok({
      ...reply,
      proven:
        close !== undefined &&
        (await closeUnproven(ports, stored.value, close, signal)) === undefined,
    });
  const { project, proof } = moving.data.move;
  const why = await disproof(ports, stored.value, project, proof, signal);
  return ok(why === undefined ? reply : { ...reply, disproved: why });
}
