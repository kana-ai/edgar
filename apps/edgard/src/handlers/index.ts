import type { Handlers } from '../http/pipeline';
import {
  createAccount,
  createAccountName,
  createMembers,
  type AccountDependencies,
} from './account';
import {
  createRunsCancel,
  createRunsDelete,
  createRunsReplay,
  createRunsRetry,
  createRunsReturn,
  createWritesResend,
  type ActionDependencies,
  type RetryDependencies,
} from './actions';
import { createAgentsGet, createAgentsList, type AgentsDependencies } from './agents';
import { createQuestionsAnswer } from './answers';
import { createRunsChanges, createRunsDiff } from './changes';
import { createRunsScreenshots } from './screenshots';
import { createChatSend, type ChatDependencies } from './chat';
import { createRunsChecks } from './checks';
import {
  createCredentialsAdd,
  createCredentialsList,
  createCredentialsRemove,
  createCredentialsTest,
  type CredentialsDependencies,
} from './credentials';
import { createDoctor } from './doctor';
import {
  createWorkspaceKeys,
  createWorkspaceKeysTest,
  type WorkspaceKeysDependencies,
} from './keys';
import { createHealth } from './health';
import { feederHandlers } from './feeder';
import { cardHandlers, type RetextDependencies } from './feeds';
import { createClaims, createClaimsHold, createClaimsRelease } from './claims';
import { auditKeeper, createAudit, type AuditKeeping } from './audit';
import {
  createPause,
  createPauseAllow,
  createPauseDisallow,
  createPauseEnd,
  createPauseStart,
} from './pause';
import { createEvents } from './events';
import { createExtensions, type ExtensionsDependencies } from './extensions';
import type { RunFiles } from './folder';
import {
  createMemoriesAccept,
  createMemoriesCapture,
  createMemoriesSearch,
  type MemoryDependencies,
} from './memories';
import { createInvitationCreate, createInvitationRevoke, createInvitations } from './invitations';
import { createAccountLeave, createMemberRemove, createMemberRole } from './membership';
import {
  createAccountNotifications,
  createAccountNotificationsTest,
  createAccountNotificationsWhen,
  createAccountReviewLevel,
  createAccountChatLink,
  createMemberChatLink,
  createAccountChatUnlink,
  type NotificationsDependencies,
} from './notifications';
import { createLogsQuery, type LogsDependencies } from './logs';
import { createChatMessages } from './messages';
import { createReleases } from './releases';
import { createRunsGet, createRunsList } from './runs';
import {
  createSettings,
  createSettingsChange,
  createSettingsPreview,
  type DeploymentFacts,
  type SettingsDependencies,
} from './settings';
import { titlesOf } from './format';
import { createChatThreads } from './threads';
import { createTokensCreate, createTokensList, createTokensRevoke } from './tokens';
import { createRunsStep, createRunsTimeline } from './timeline';
import { createRunsTranscript } from './transcript';
import { createUsage, type UsageDependencies } from './usage';

/** What the handlers need: the database, `[access]` as the seed of roles, the runs folder the run files are read from, the release the action handlers journal, the workspace root and doctor the settings read, the mounted extensions, the agent registry, the key that seals members' provider credentials and the fetch that tests them, the workspace's model variables and their last tests, the personal senders of the mounted notifiers, the feeders that tell who has a card, the trackers whose filed cards' text is refreshed with the credential values that text is redacted of, the memory store, the log sources of each project with the redactor of their answers, the cap of one Chat answer, and the money caps of the UTC day and month. */
export type HandlerDependencies = AccountDependencies &
  RunFiles &
  ActionDependencies &
  SettingsDependencies &
  DeploymentFacts &
  ExtensionsDependencies &
  AgentsDependencies &
  CredentialsDependencies &
  WorkspaceKeysDependencies &
  NotificationsDependencies &
  MemoryDependencies &
  LogsDependencies &
  ChatDependencies &
  UsageDependencies &
  Pick<RetryDependencies, 'feeders'> &
  Pick<RetextDependencies, 'trackers' | 'outwardSecrets'>;

/**
 * Builds the handlers of model keys: members' own credentials and the workspace's keys.
 * @param dependencies The database, the sealing key, the fetch, the model variables, their last tests and the audit keeper.
 * @returns Those handlers, by route.
 */
function keyHandlers(
  dependencies: CredentialsDependencies & WorkspaceKeysDependencies & AuditKeeping,
): Pick<
  Handlers,
  | 'credentialsList'
  | 'credentialsAdd'
  | 'credentialsRemove'
  | 'credentialsTest'
  | 'workspaceKeys'
  | 'workspaceKeysTest'
> {
  return {
    credentialsList: createCredentialsList(dependencies),
    credentialsAdd: createCredentialsAdd(dependencies),
    credentialsRemove: createCredentialsRemove(dependencies),
    credentialsTest: createCredentialsTest(dependencies),
    workspaceKeys: createWorkspaceKeys(dependencies),
    workspaceKeysTest: createWorkspaceKeysTest(dependencies),
  };
}

/**
 * Builds the handlers of notifications: the caller's choices, their review level, their chat link and a test email, and an Admin's chat link of another member.
 * @param dependencies The database and the personal senders.
 * @returns Those handlers, by route.
 */
function notificationHandlers(
  dependencies: NotificationsDependencies,
): Pick<
  Handlers,
  | 'accountNotifications'
  | 'accountNotificationsWhen'
  | 'accountReviewLevel'
  | 'accountChatLink'
  | 'accountChatUnlink'
  | 'accountNotificationsTest'
  | 'memberChatLink'
> {
  return {
    accountNotifications: createAccountNotifications(dependencies),
    accountNotificationsWhen: createAccountNotificationsWhen(dependencies),
    accountReviewLevel: createAccountReviewLevel(dependencies),
    accountChatLink: createAccountChatLink(dependencies),
    accountChatUnlink: createAccountChatUnlink(dependencies),
    accountNotificationsTest: createAccountNotificationsTest(dependencies),
    memberChatLink: createMemberChatLink(dependencies),
  };
}

/**
 * Builds the handlers of who is in the workspace: the members, their roles, leaving, and invitations.
 * @param dependencies The database and `[access]`.
 * @returns Those handlers, by route.
 */
function memberHandlers(
  dependencies: HandlerDependencies,
): Pick<
  Handlers,
  | 'accountLeave'
  | 'members'
  | 'memberRole'
  | 'memberRemove'
  | 'invitations'
  | 'invitationCreate'
  | 'invitationRevoke'
> {
  return {
    accountLeave: createAccountLeave(dependencies),
    members: createMembers(dependencies),
    memberRole: createMemberRole(dependencies),
    memberRemove: createMemberRemove(dependencies),
    invitations: createInvitations(dependencies),
    invitationCreate: createInvitationCreate(dependencies),
    invitationRevoke: createInvitationRevoke(dependencies),
  };
}

/**
 * Builds the handlers of what a run's page shows on its tabs: the timeline and a step, the checks, the changes and a file's diff, the screenshots and the transcript.
 * @param dependencies The database and the runs folder.
 * @returns Those handlers, by route.
 */
function runTabHandlers(
  dependencies: HandlerDependencies,
): Pick<
  Handlers,
  | 'runsTimeline'
  | 'runsStep'
  | 'runsChecks'
  | 'runsChanges'
  | 'runsDiff'
  | 'runsScreenshots'
  | 'runsTranscript'
> {
  return {
    runsTimeline: createRunsTimeline(dependencies),
    runsStep: createRunsStep(dependencies),
    runsChecks: createRunsChecks(dependencies),
    runsChanges: createRunsChanges(dependencies),
    runsDiff: createRunsDiff(dependencies),
    runsScreenshots: createRunsScreenshots(dependencies),
    runsTranscript: createRunsTranscript(dependencies),
  };
}

/**
 * Builds the handlers that name what started a run by the title its extension declares.
 * @param dependencies The database, the registry and the mounts.
 * @returns Those handlers, by route.
 */
function namedHandlers(
  dependencies: HandlerDependencies,
): Pick<Handlers, 'runsList' | 'runsGet' | 'agentsGet'> {
  const naming = { ...dependencies, titles: titlesOf(dependencies.mounts) };
  return {
    runsList: createRunsList(naming),
    runsGet: createRunsGet(naming),
    agentsGet: createAgentsGet(naming),
  };
}

/**
 * Builds the handlers edgard serves.
 * @param dependencies The database, `[access]`, the workspace and its mounts.
 * @returns The handlers, by route.
 */
export function createHandlers(dependencies: HandlerDependencies): Handlers {
  const keepAudit = auditKeeper(dependencies.database);
  return {
    account: createAccount(dependencies),
    accountName: createAccountName(dependencies),
    ...memberHandlers(dependencies),
    ...notificationHandlers(dependencies),
    ...namedHandlers(dependencies),
    ...runTabHandlers(dependencies),
    usage: createUsage(dependencies),
    releases: createReleases(dependencies),
    logsQuery: createLogsQuery(dependencies),
    events: createEvents(dependencies),
    runsRetry: createRunsRetry(dependencies),
    runsReplay: createRunsReplay(dependencies),
    runsReturn: createRunsReturn(dependencies),
    runsCancel: createRunsCancel(dependencies),
    runsDelete: createRunsDelete(dependencies),
    writesResend: createWritesResend(dependencies),
    questionsAnswer: createQuestionsAnswer(dependencies),
    pause: createPause(dependencies),
    pauseStart: createPauseStart(dependencies),
    pauseEnd: createPauseEnd(dependencies),
    pauseAllow: createPauseAllow(dependencies),
    pauseDisallow: createPauseDisallow(dependencies),
    audit: createAudit(dependencies),
    claims: createClaims(dependencies),
    claimsHold: createClaimsHold(dependencies),
    claimsRelease: createClaimsRelease(dependencies),
    ...feederHandlers(dependencies),
    ...cardHandlers(dependencies),
    settings: createSettings(dependencies),
    settingsPreview: createSettingsPreview(dependencies),
    settingsChange: createSettingsChange({ ...dependencies, keepAudit }),
    health: createHealth(dependencies),
    doctor: createDoctor(dependencies),
    extensions: createExtensions(dependencies),
    agentsList: createAgentsList(dependencies),
    memoriesSearch: createMemoriesSearch(dependencies),
    memoriesCapture: createMemoriesCapture(dependencies),
    memoriesAccept: createMemoriesAccept(dependencies),
    ...keyHandlers({ ...dependencies, keepAudit }),
    chatThreads: createChatThreads(dependencies),
    chatMessages: createChatMessages(dependencies),
    chatSend: createChatSend(dependencies),
    tokensList: createTokensList(dependencies),
    tokensCreate: createTokensCreate(dependencies),
    tokensRevoke: createTokensRevoke(dependencies),
  };
}
