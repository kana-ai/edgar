import {
  ok,
  problem,
  RunEvidence,
  type CallFailure,
  type EvidenceProvider,
  type EvidenceRequest,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '@edgar/agents';
import type { CardPorts } from '../shared/ports';
import type { EvidenceEntry, Vetted } from '../shared/state';

/**
 * Asks one provider for its evidence and keeps its files with the public names of its images; a failure, an answer outside the contract, or files that cannot be kept leave only the failure's code.
 * @param ports The ports.
 * @param context The step's context.
 * @param mount The provider's mount.
 * @param answer The provider's answer.
 * @returns The provider's entry.
 */
async function entryOf(
  ports: Pick<CardPorts, 'keep'>,
  context: StepContext,
  mount: string,
  answer: Awaited<ReturnType<EvidenceProvider['collect']>>,
): Promise<EvidenceEntry> {
  if (!answer.ok) return { mount, failure: answer.error.code };
  const parsed = RunEvidence.safeParse(answer.value);
  if (!parsed.success) {
    const found = problem(errors, 'error_evidence_invalid', {
      mount,
      reason: parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || '(value)'}: ${issue.message}`)
        .join('; '),
    });
    return { mount, failure: found.code };
  }
  const kept = await ports.keep(context, mount, parsed.data.files);
  if (!kept.ok) return { mount, failure: kept.error.code };
  const files = parsed.data.files.map((entry) => entry.name);
  const images = Object.keys(kept.value).length === 0 ? {} : { images: kept.value };
  return { mount, section: parsed.data.section, files, ...images };
}

/**
 * Asks every mounted evidence provider what it shows about the change, after the checks passed and before the branch: each one's files go to the run's folder and its section to the pull request body. A provider that fails, answers outside the contract, or whose files cannot be kept leaves a one-line note instead, and never stops the pull request.
 * shortcut: the providers run one after another within one short call, with no variables; give the step its own limit when a provider runs builds or a browser, and the slot's variables once a slot carries them.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The vetted state.
 * @param signal Stops the providers.
 * @returns The state with each provider's entry, or the state as it was when no provider is mounted.
 */
export async function collected(
  ports: Pick<CardPorts, 'evidence' | 'keep'>,
  context: StepContext,
  state: z.infer<typeof Vetted>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Vetted>, CallFailure>> {
  if (ports.evidence.size === 0) return ok(state);
  const request: EvidenceRequest = {
    runId: context.runId,
    repository: state.project.repository,
    checkout: state.slot.path,
    changedPaths: state.rounds.at(-1)?.changedPaths ?? state.plan.paths,
    variables: {},
    signal,
  };
  const evidence: EvidenceEntry[] = [];
  for (const [mount, provider] of ports.evidence)
    evidence.push(await entryOf(ports, context, mount, await provider.collect(request)));
  return ok({ ...state, evidence });
}
