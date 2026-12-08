import { readWorkspaceEnvironment, type ResolveHostModule } from '@edgar/configuration';
import type { Environment } from '@edgar/core';
import { report, type DoctorReport } from '../report/check';
import { checkAccess } from './access';
import { checkAgents, checkModes, checkRuntimes, type LoadRegistry } from './agents';
import { checkBaseFailures, type ReadBaseFailures } from './base';
import { checkChatAccounts, type ReadUnlinkedMembers } from './chat';
import { checkApplicationDatabase, checkDatabase, type InspectDatabase } from './database';
import { checkEnvironment } from './environment';
import { checkExtensions, type LoadConfiguration } from './extensions';
import { checkHost, type HostProbes } from './host';
import { checkNotifiers } from './notifiers';
import { checkPrices, type ReadPricedModels } from './prices';
import { checkUnproved, type ReadUnproved } from './proof';
import { checkForges, checkProjects, checkSettings, stacked } from './projects';
import { checkReplies } from './replies';
import { checkScripts, checkWorkspace, type LoadWorkspace } from './workspace';

/** What `runDoctor` calls out to; each defaults to the real one. */
export interface DoctorDependencies {
  readonly loadWorkspace?: LoadWorkspace;
  readonly loadConfiguration?: LoadConfiguration;
  readonly inspect?: InspectDatabase;
  readonly loadRegistry?: LoadRegistry;
  readonly probes?: HostProbes;
  readonly readPrices?: ReadPricedModels;
  readonly readMembers?: ReadUnlinkedMembers;
  readonly readBaseFailures?: ReadBaseFailures;
  readonly readUnproved?: ReadUnproved;
}

/**
 * Checks a workspace folder: its data files, project checks and scripts folder, its agents and skills, its extensions, the variables they read and who they admit, where notices go, what agent sessions need on this host, then its database, the prices of the models its agents name, whether the chat service finds each member, the project checks that failed on their base commit lately, and the projects whose recent runs their checks mostly did not prove. A bad setup is a report, never a throw.
 * @param root The workspace root.
 * @param processEnvironment The process's own variables.
 * @param resolveHost Resolves an `@edgar/*` import to the host's own module.
 * @param dependencies Replacements for tests.
 * @returns The report.
 */
export async function runDoctor(
  root: string,
  processEnvironment: Environment,
  resolveHost: ResolveHostModule,
  dependencies: DoctorDependencies = {},
): Promise<DoctorReport> {
  const { loadConfiguration, inspect, probes } = dependencies;
  const workspace = await checkWorkspace(root, dependencies.loadWorkspace);
  const agents = await checkAgents(workspace.workspace, dependencies.loadRegistry);
  const environment = await readWorkspaceEnvironment(root, processEnvironment);
  const extensions = await checkExtensions(root, environment, resolveHost, loadConfiguration);
  const variables = await checkEnvironment(
    root,
    workspace.workspace,
    extensions.extensions,
    processEnvironment,
  );
  const database = await checkDatabase(workspace.workspace, environment, inspect);
  return report(root, [
    ...workspace.checks,
    ...checkProjects(workspace.workspace),
    ...(await checkScripts(workspace.workspace)),
    ...agents.checks,
    ...extensions.checks,
    ...checkRuntimes(agents.agents, extensions.mounts),
    ...checkModes(workspace.workspace, agents.agents),
    ...checkForges(workspace.workspace, extensions.forges),
    ...checkSettings(workspace.workspace, extensions.mounts),
    ...variables,
    ...checkAccess(workspace.workspace, extensions.extensions, environment),
    ...checkReplies(extensions.mounts ?? [], environment),
    ...checkNotifiers(extensions.mounts ?? [], environment),
    ...(await checkHost(extensions.mounts, environment, stacked(workspace.workspace), probes)),
    ...database,
    ...(await checkPrices(
      workspace.workspace,
      agents.agents,
      extensions.mounts,
      environment,
      dependencies.readPrices,
    )),
    ...(await checkChatAccounts(
      workspace.workspace,
      extensions.mounts,
      environment,
      dependencies.readMembers,
    )),
    ...(await checkBaseFailures(workspace.workspace, environment, dependencies.readBaseFailures)),
    ...(await checkUnproved(workspace.workspace, environment, dependencies.readUnproved)),
    ...checkApplicationDatabase(workspace.workspace, environment),
  ]);
}
