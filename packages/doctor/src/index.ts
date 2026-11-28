export { checkAgents, type LoadRegistry } from './checks/agents';
export {
  checkConnections,
  connectionBudget,
  workerPoolSize,
  type ConnectionLimits,
  type InspectConnections,
} from './checks/connections';
export {
  checkApplicationDatabase,
  checkDatabase,
  databaseURLs,
  type DatabaseURLs,
  type InspectDatabase,
} from './checks/database';
export { runDoctor, type DoctorDependencies } from './checks/run';
export { checkWorkspace, type WorkspaceCheck } from './checks/workspace';
export { errors } from './error';
export type { Check, CheckStatus, DoctorReport } from './report/check';
export { formatReport } from './report/format';
