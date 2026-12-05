import { err, ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import {
  defaultRetryPolicy,
  defineLocalStep,
  defineRemoteStep,
  defineWorkflow,
  type LocalContext,
  type StepContext,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  Evidence,
  Investigated,
  investigated,
  readWindow,
  WindowInput,
  windowPrompt,
} from './evidence';
import type { WindowPorts } from '../shared/ports';
import { stop } from '../shared/state';
import { unreadFindings } from './lines';
import { carried, Reply } from '../shared/reply';
import { agentStep } from '../shared/define';

/** The agents window.investigate runs, by role; each names an AGENT.md in the workspace. */
export const windowAgents = { investigate: 'investigator' } as const satisfies Record<
  string,
  string
>;

/** How many open incidents the investigator is shown at most. */
const openShown = 100;

/** What filing ended with: how many findings became new cards and how many were open incidents seen again, the summary and the gaps. */
const Filed = z.strictObject({
  raised: z.int().min(0),
  seenAgain: z.int().min(0),
  summary: Investigated.shape.summary,
  gaps: Investigated.shape.gaps,
});
type Filed = z.infer<typeof Filed>;

/**
 * Reads how many new cards the window's day still allows its source: none counted when the source sets no daily cap, else the cap less the cards filed that day.
 * @param ports The ports.
 * @param context The step's context.
 * @param input The window.
 * @param cap The source's daily cap, if any.
 * @param signal Cancels the read.
 * @returns The room, undefined with no cap, or the failure.
 */
async function roomOf(
  ports: WindowPorts,
  context: StepContext,
  input: WindowInput,
  cap: number | undefined,
  signal: AbortSignal,
): Promise<Result<number | undefined, CallFailure>> {
  if (cap === undefined) return ok(undefined);
  const filed = await ports.filedToday(context, input, signal);
  return filed.ok ? ok(Math.max(0, cap - filed.value)) : filed;
}

/**
 * Reads the window on the host: the log lines within their byte caps and gaps, the tracker's open incidents, and the room the source's daily cap leaves.
 * @param ports The ports.
 * @param context The step's context.
 * @param input The window.
 * @param signal Cancels the reads.
 * @returns The evidence, or the failure; a source that is not mounted stops the run.
 */
async function gathered(
  ports: WindowPorts,
  context: StepContext,
  input: WindowInput,
  signal: AbortSignal,
): Promise<Result<Evidence, CallFailure>> {
  const source = ports.logs.get(input.source);
  if (source === undefined)
    return err(stop(problem(errors, 'error_window_source_unknown', { source: input.source })));
  const read = await readWindow(source, input, signal);
  if (!read.ok) return read;
  const open = await ports.incidents(context, input.tracker, signal);
  if (!open.ok) return open;
  const room = await roomOf(ports, context, input, source.filing?.dailyCap, signal);
  if (!room.ok) return room;
  const evidence = { ...read.value, open: open.value.slice(0, openShown) };
  return ok(room.value === undefined ? evidence : { ...evidence, room: room.value });
}

/**
 * Queues every finding for the tracker and counts the new ones and the open incidents seen again.
 * @param ports The ports.
 * @param context The step's context.
 * @param found The checked findings.
 * @returns The counts, the summary and the gaps, or the tracker's failure, which files none of them.
 */
async function filed(
  ports: WindowPorts,
  context: LocalContext,
  found: Investigated,
): Promise<Result<Filed, CallFailure>> {
  for (const finding of found.findings) {
    const queued = await ports.file(context, found.input.tracker, finding);
    if (!queued.ok) return queued;
  }
  const again = found.findings.filter((finding) => finding.status === 'seen_again').length;
  return ok({
    raised: found.findings.length - again,
    seenAgain: again,
    summary: found.summary,
    gaps: found.gaps,
  });
}

/**
 * The step both window workflows start with: it reads the window's lines and the incidents still open.
 * @param ports The ports.
 * @returns The step.
 */
function evidenceStep(ports: WindowPorts) {
  return defineRemoteStep({
    name: 'evidence',
    stage: 0,
    kind: 'remote',
    delivery: 'idempotent',
    retry: defaultRetryPolicy,
    input: WindowInput,
    output: Evidence,
    target: (input) => `${input.source}:${input.since}:${input.until}`,
    call: (context, input, _key, signal) => gathered(ports, context, input, signal),
  });
}

/**
 * The window.file workflow: each kind of error in one window of a log source becomes a new tracker card, assigned to nobody, or a note on its open incident, with no agent.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function windowFile(ports: WindowPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: 'window.file',
    steps: [
      evidenceStep(ports),
      defineLocalStep({
        name: 'filed',
        stage: 1,
        kind: 'local',
        show: true,
        input: Evidence,
        output: Filed,
        run: (context, evidence) => filed(ports, context, unreadFindings(evidence)),
      }),
    ],
  });
}

/**
 * The window.investigate workflow: a read-only investigator reads one window of a log source, fenced as untrusted text, and each finding, one per incident fingerprint, becomes a new tracker card or a note on its open incident.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function windowInvestigate(ports: WindowPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: 'window.investigate',
    steps: [
      evidenceStep(ports),
      agentStep('investigate', 1, windowAgents.investigate, Evidence, windowPrompt),
      defineLocalStep({
        name: 'investigated',
        stage: 1,
        kind: 'local',
        show: true,
        jumps: ['investigate'],
        input: Reply,
        output: z.union([Investigated, Evidence]),
        run: async (context, reply) => {
          const evidence = await carried(ports, context, 'investigate', Evidence);
          return evidence.ok ? investigated(evidence.value, reply) : evidence;
        },
      }),
      defineLocalStep({
        name: 'filed',
        stage: 2,
        kind: 'local',
        show: true,
        input: Investigated,
        output: Filed,
        run: (context, found) => filed(ports, context, found),
      }),
    ],
  });
}
