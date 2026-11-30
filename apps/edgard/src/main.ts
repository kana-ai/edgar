import { readWorkspaceEnvironment } from '@edgar/configuration';
import { checkWorkspace } from '@edgar/doctor';
import { secretsOf } from './cards/ports';
import { parseConfiguration } from './configuration';
import { exitOnFatal, stopOnSignals } from './process/lifecycle';
import { createLogger } from './process/logger';
import { watchdogOf } from './process/watchdog';
import { parseRole, startRole, workerCount } from './process/roles';

const logger = createLogger();
const fatal = exitOnFatal(logger);
const role = parseRole(process.argv.slice(2));
const configuration = parseConfiguration(process.env);
if (!role.ok || !configuration.ok) {
  const problems = [
    ...(role.ok ? [] : [role.error]),
    ...(configuration.ok ? [] : configuration.error),
  ];
  logger.log('fatal', 'invalid configuration', { codes: problems.map((entry) => entry.message) });
  process.exit(2);
}
const { root } = configuration.value;
const environment = await readWorkspaceEnvironment(root, process.env);
logger.hide(secretsOf(environment));
const workspace = await checkWorkspace(root);
if (role.value === 'workers') {
  console.log(String(workerCount({ workspace })));
  process.exit(0);
}
if (workspace.workspace === undefined) {
  logger.log('warn', 'workspace did not load', {
    details: workspace.checks.map((check) => check.detail),
  });
}
const watchdog = watchdogOf(process.env, logger);
const context = {
  configuration: configuration.value,
  environment,
  workspace,
  logger,
  fatal,
  watchdog,
};
const started = await startRole(role.value, context);
if (!started.ok) {
  logger.log('fatal', `${started.error.part} did not start`, { details: started.error.details });
  process.exit(1);
}
stopOnSignals(started.value.stop, logger);
logger.log('info', 'started', { role: role.value, root, url: started.value.url });
