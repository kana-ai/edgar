import {
  cardAnswer,
  cardRevise,
  cardToPr,
  dependencyHosts,
  documentWrite,
  pullReview,
  type AnswerPorts,
  type CardPorts,
  type RevisePorts,
  type RunLimits,
  type ThreadPorts,
} from '@edgar/extension-workflows';
import type { Workspace } from '@edgar/configuration';
import {
  describeThrown,
  err,
  guardedFetch,
  ok,
  problem,
  type Environment,
  type EvidenceProvider,
  type Forge,
  type Problem,
  type Result,
  type SilenceReason,
} from '@edgar/core';
import type { Database } from '@edgar/database';
import type { Workflow } from '@edgar/engine';
import {
  gitPortFor,
  readHostFacts,
  slots,
  type Slots,
  type GitPortOptions,
  type HostFacts,
} from '@edgar/runtime';
import { join } from 'node:path';
import type { SessionSettings } from '../configuration';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import { mirrorsOf, repositoryOf } from '../process/sessions';
import { hostEffects, releaseSlot } from '../sessions/host';
import {
  borrowOf,
  historyOf,
  mergeOf,
  placeOf,
  readOf,
  saveOf,
  scanOf,
  slotOf,
  treeOf,
  type CheckoutContext,
} from './checkout';
import { baselineOf, checksOf, onBaseOf } from './checks';
import { keepOf, recordOf } from './evidence';
import type { RunEnvironments } from './environments';
import { sandboxOf } from './sandbox';
import { prepareOf, setupOf } from './setup';
import { closingOf, silenceOf } from './silence';
import { download } from './mise';
import { goModCache, projectCaches, toolchainsOf, type Toolchain } from './toolchains';
import {
  adminOf,
  askOf,
  claimsOf,
  familyOf,
  decideOf,
  commentOf,
  failure,
  cardNamingOf,
  claimWriterOf,
  pullHeldOf,
  releaseWriterOf,
  handOverOf,
  notifyOf,
  toldReadyOf,
  othersOf,
  oweOf,
  paceOf,
  parentOf,
  projectOf,
  replayOf,
  reviewedOf,
  reviewLevelOf,
  storedOf,
  unfinishedOf,
} from './records';
import { movableOf, moveOf } from './move';
import { partPortsOf } from './parts';

/** What the card.to-pr ports are built from, all of which the worker already holds: the database, the loaded workspace and its variables, the session settings, the forges and the evidence providers by mount, the mounts whose feeder can close findings in their scanner and, for each, the reasons it takes a close Edgar decides itself on proof, the git options, the logger, the registry tunnel's URL, the runs' slot environments, and the address pull requests link kept images under, when it is set. */
export interface CardContext {
  readonly database: Database;
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly settings: SessionSettings;
  readonly forges: ReadonlyMap<string, Forge>;
  readonly evidence: ReadonlyMap<string, EvidenceProvider>;
  readonly silences: ReadonlySet<string>;
  readonly provenReasons: ReadonlyMap<string, ReadonlySet<SilenceReason>>;
  readonly git: GitPortOptions;
  readonly logger: Logger;
  readonly registryProxyUrl: string;
  readonly environments: RunEnvironments;
  readonly publicAddress?: string | undefined;
}

/** Variable names whose values are credentials the push scan looks for. */
const secretName = /TOKEN|SECRET|PASSWORD|KEY|DATABASE_URL/;

/**
 * Lists the values of the workspace's credential variables, which the push scan refuses to see in a change.
 * @param environment The workspace's variables.
 * @returns The values of the set variables whose names mark a credential.
 */
export function secretsOf(environment: Environment): readonly string[] {
  return Object.entries(environment).flatMap(([name, value]) =>
    secretName.test(name) && value !== undefined && value !== '' ? [value] : [],
  );
}

/**
 * Finds the workspace scripts folder that `[checks] scripts` names, inside the workspace root.
 * @param workspace The loaded workspace.
 * @returns The folder, or undefined when the workspace names none.
 */
function scriptsOf(workspace: Workspace): string | undefined {
  const scripts = workspace.file.checks?.scripts;
  return scripts === undefined ? undefined : join(workspace.root, scripts);
}

/**
 * Reads the run limits card.to-pr keeps from the workspace's `[limits]`.
 * @param workspace The loaded workspace.
 * @returns The limits.
 */
function limitsOf(workspace: Workspace): RunLimits {
  const limits = workspace.file.limits;
  return {
    maxAttempts: limits.max_attempts,
    maxRepairs: limits.max_repairs,
    ciWaitMinutes: limits.ci_wait_minutes,
    prsPerHour: limits.prs_per_hour,
    prsPerDay: limits.prs_per_day,
    reviewPasses: limits.review_passes,
    largeDiffLines: limits.large_diff_lines,
  };
}

/**
 * Builds the step that readies a slot's toolchains, fetching the workspace mirrors its private Go modules need.
 * @param context What the worker holds.
 * @param slotService The slot service, which fetches each mirror once at a time.
 * @returns The step.
 */
function toolPrepareOf(context: CardContext, slotService: Slots): Toolchain {
  const { settings } = context;
  return toolchainsOf({
    toolchains: settings.toolchains,
    read: hostEffects.read,
    download,
    logger: context.logger,
    projects: context.workspace.projects,
    searchPath: settings.searchPath,
    scripts: scriptsOf(context.workspace),
    runsRoot: settings.runsRoot,
    mirrors: mirrorsOf(context.workspace, settings.mirrorsRoot),
    refresh: async (mirror) => (await slotService.fetchMirror(mirror)).ok,
  });
}

/**
 * What every session unit a check runs in is given: where sessions and tools live, the workspace's scripts, the host's effects and facts, the credential values the units keep out of their output, and the runs' slot environments.
 * @param context What the worker holds.
 * @returns The units' settings.
 */
function unitsOf(context: CardContext) {
  const { workspace, settings } = context;
  const { toolchains } = settings;
  let facts: Promise<HostFacts> | undefined;
  return {
    sessionRoot: settings.sessionRoot,
    searchPath: settings.searchPath,
    registryProxyUrl: context.registryProxyUrl,
    goModCache: toolchains === undefined ? undefined : goModCache(toolchains.cacheRoot),
    projectCaches: toolchains === undefined ? undefined : projectCaches(toolchains.cacheRoot),
    scripts: scriptsOf(workspace),
    effects: hostEffects,
    secrets: secretsOf(context.environment),
    facts: () => (facts ??= readHostFacts()),
    logger: context.logger,
    environments: context.environments,
  };
}

/**
 * Builds what a run's checkout is made and readied with.
 * shortcut: the slot service is a second one beside the sessions' own, so a mirror can be fetched by both at once; git's lock fails one, and the slot step retries it.
 * @param context What the worker holds.
 * @param units The worker's units.
 * @returns The checkout context.
 */
function checkoutOf(context: CardContext, units: ReturnType<typeof unitsOf>): CheckoutContext {
  const { database, workspace, settings } = context;
  const git = gitPortFor(context.git);
  const slotService = slots(
    { slots: settings.slotsRoot, mirrors: settings.mirrorsRoot },
    git,
    releaseSlot,
    hostEffects.sandbox,
  );
  return {
    slots: slotService,
    git,
    repositoryOf: repositoryOf(database, workspace.projects, hostEffects.sandbox),
    runsRoot: settings.runsRoot,
    logger: context.logger,
    prepare: prepareOf(
      toolPrepareOf(context, slotService),
      setupOf(units, workspace.projects, git),
      context.environments,
    ),
  };
}

/**
 * Builds the ports of the review rounds' history in the run's checkout, which the card workflow uses only when the sandbox of the worker's host effects protects that history.
 * @param checkout The checkout context.
 * @returns The ports.
 */
function historyPortsOf(
  checkout: CheckoutContext,
): Pick<CardPorts, 'protectsCheckoutHistory' | 'borrow' | 'save' | 'history'> {
  return {
    protectsCheckoutHistory: hostEffects.sandbox?.protectsCheckoutHistory === true,
    borrow: borrowOf(checkout),
    save: saveOf(checkout),
    history: historyOf(checkout),
  };
}

/**
 * Builds the ports that put the run's checkout where a step needs it: at a commit, exactly at a pull request's head, or at a head with the base merged in.
 * @param checkout The checkout context.
 * @returns The ports.
 */
function checkoutPortsOf(checkout: CheckoutContext): Pick<CardPorts, 'slot' | 'place' | 'merge'> {
  return { slot: slotOf(checkout), place: placeOf(checkout), merge: mergeOf(checkout) };
}

/**
 * Builds the port that logs an evidence provider's failure as a warning, with the run, the mount and why.
 * @param logger The worker's logger.
 * @returns The port.
 */
function missedOf(logger: CardContext['logger']): CardPorts['missed'] {
  return (step, mount, failure) => {
    const fields = { run: step.runId, mount, code: failure.code, reason: failure.message };
    logger.log('warn', 'evidence missing', fields);
  };
}

/**
 * Builds a port that logs, with the run and why, something the run went on after: as a warning, what it went on without, such as another change it could not compare with its own or a note it could not post on its pull request, and as info, a run it waited on that stopped holding it.
 * @param logger The worker's logger.
 * @param level The log level.
 * @param what What happened, the line's message.
 * @returns The port.
 */
function loggedOf(
  logger: CardContext['logger'],
  level: 'info' | 'warn',
  what: string,
): CardPorts['unchecked'] {
  return (step, failure) => {
    const fields = {
      run: step.runId,
      step: step.step,
      code: failure.code,
      reason: failure.message,
    };
    logger.log(level, what, fields);
  };
}

/**
 * Builds the ports a run compares its change with other changes through: the other open runs' claims, the pull requests its own card's runs opened, and the log of a change it could not compare and of a run or pull request it waited on that stopped holding it, with the log of a wait end it could not read and of a note it could not post on its pull request.
 * @param context What the worker holds.
 * @returns The ports.
 */
function comparingOf(
  context: CardContext,
): Pick<CardPorts, 'claims' | 'family' | 'unchecked' | 'unheld' | 'unkept' | 'unposted'> {
  return {
    claims: claimsOf(context.logger),
    family: familyOf(context.database),
    unchecked: loggedOf(context.logger, 'warn', 'change not compared'),
    unheld: loggedOf(
      context.logger,
      'info',
      'a run or pull request this one waited on stopped holding it',
    ),
    unkept: loggedOf(context.logger, 'warn', 'kept wait end not read'),
    unposted: loggedOf(context.logger, 'warn', 'pull request note not posted'),
  };
}

/**
 * Builds the port that logs, as a warning, a registry answer the dependency check left a package unjudged on, with the run, the code, the provider, the vendor's raw code and the cause.
 * @param logger The worker's logger.
 * @returns The port.
 */
function unjudgedOf(logger: CardContext['logger']): CardPorts['unjudged'] {
  return (step, failure) => {
    logger.log('warn', 'dependency not judged', {
      run: step.runId,
      step: step.step,
      code: failure.code,
      provider: failure.provider,
      vendorCode: failure.vendorCode ?? null,
      reason: failure.message,
      cause:
        typeof failure.cause === 'object' && !(failure.cause instanceof Error)
          ? JSON.stringify(failure.cause)
          : describeThrown(failure.cause),
    });
  };
}

/**
 * Builds the ports a run reads through beyond its checkout's tree: one file of the checkout, the package registries the dependency check asks, through the hosts its registry table names and no other, and the log of a package it left unjudged.
 * @param logger The worker's logger.
 * @returns The ports.
 */
function readingOf(
  logger: CardContext['logger'],
): Pick<CardPorts, 'read' | 'registry' | 'unjudged'> {
  return {
    unjudged: unjudgedOf(logger),
    read: readOf(),
    registry: guardedFetch([...dependencyHosts], (url, init) => fetch(url, init)),
  };
}

/**
 * Builds every outside effect of card.to-pr from the worker's real effects.
 * @param context What the worker holds.
 * @returns The ports.
 */
export function cardPorts(context: CardContext): CardPorts {
  const { database, workspace, settings } = context;
  const units = unitsOf(context);
  const checkout = checkoutOf(context, units);
  const checks = { ...units, checkout };
  return {
    stored: storedOf(database),
    project: projectOf({
      database,
      projects: workspace.projects,
      forges: [...context.forges.keys()],
      knobs: workspace.file.workflows,
    }),
    owe: oweOf(),
    ask: askOf(),
    decide: decideOf(),
    handOver: handOverOf(),
    claimWriter: claimWriterOf(),
    pullHeld: pullHeldOf(database),
    releaseWriter: releaseWriterOf(),
    replay: replayOf(database),
    notify: notifyOf(),
    toldReady: toldReadyOf(),
    unfinished: unfinishedOf(),
    ...closingOf(context.silences, context.provenReasons),
    forges: context.forges,
    limits: limitsOf(workspace),
    others: othersOf(workspace.projects),
    ...comparingOf(context),
    ...partPortsOf(database, workspace.projects),
    movable: movableOf(),
    move: moveOf(),
    naming: cardNamingOf(database),
    pace: paceOf(),
    ...checkoutPortsOf(checkout),
    ...historyPortsOf(checkout),
    checks: checksOf(checks),
    onBase: onBaseOf(checks),
    baseline: baselineOf(checks),
    tree: treeOf(checkout),
    ...readingOf(context.logger),
    scan: scanOf(checkout, secretsOf(context.environment)),
    evidence: context.evidence,
    sandbox: sandboxOf(checks),
    keep: keepOf(settings.runsRoot, recordOf(database)),
    missed: missedOf(context.logger),
    publicAddress: context.publicAddress ?? null,
    now: () => new Date(),
    admin: adminOf(database, workspace.file.access),
    reviewLevel: reviewLevelOf(database, workspace.file.access),
  };
}

/**
 * Builds the ports of a run that replies in a comment's thread: card.to-pr's, plus the reply owed on the comment's own item.
 * @param context What the worker holds.
 * @returns The ports.
 */
function threadPorts(context: CardContext): ThreadPorts {
  return { ...cardPorts(context), comment: commentOf() };
}

/**
 * Builds the port that reads a failing check's log through the forge mount the repository is pushed through.
 * @param forges The forges by mount.
 * @returns The port; a mount that is not a forge, or a forge that reads no logs, is error_forge_unresolved.
 */
function logTailOf(forges: ReadonlyMap<string, Forge>): RevisePorts['logTail'] {
  return async (mount, repository, check, signal) => {
    const read = forges.get(mount)?.log;
    if (read === undefined)
      return err(failure(problem(errors, 'error_forge_unresolved', { count: 0 })));
    return read(repository, check.id, signal);
  };
}

/**
 * Builds the ports of card.revise: the thread's, plus the revised run's opened input and a failing check's log.
 * @param context What the worker holds.
 * @returns The ports.
 */
export function revisePorts(context: CardContext): RevisePorts {
  return {
    ...threadPorts(context),
    parent: parentOf(context.database),
    logTail: logTailOf(context.forges),
  };
}

/**
 * Builds the ports of card.answer: the thread's, plus closing a finding in its scanner on a team member's word, and reading Edgar's review of the pull request a question was asked on.
 * @param context What the worker holds.
 * @returns The ports.
 */
function answerPorts(context: CardContext): AnswerPorts {
  return {
    ...threadPorts(context),
    silence: silenceOf(context.silences),
    reviewed: reviewedOf(context.database),
  };
}

/**
 * Builds card.to-pr, card.revise, card.answer, pr.review and document.write on the worker's real effects, for the engine to register.
 * @param context What the worker holds.
 * @returns The workflows, or the first problem with a definition.
 */
export function cardWorkflows(context: CardContext): Result<readonly Workflow[], Problem> {
  const built = [
    cardToPr(cardPorts(context)),
    cardRevise(revisePorts(context)),
    cardAnswer(answerPorts(context)),
    pullReview(cardPorts(context)),
    documentWrite(cardPorts(context)),
  ];
  const workflows: Workflow[] = [];
  for (const workflow of built) {
    if (!workflow.ok) return workflow;
    workflows.push(workflow.value);
  }
  return ok(workflows);
}
