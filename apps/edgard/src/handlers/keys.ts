import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type Environment, type Problem, type Result } from '@edgar/core';
import type { Mark, ModelProvider } from '@edgar/runtime';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import type { AuditKeeping } from './audit';
import { checkWith, type CredentialsDependencies } from './credentials';
import { memberOf } from './pause';

/** A workspace key as the API shows it. */
type WorkspaceKey = OutputOf<'workspaceKeysTest'>;

/** The variable a workspace key is read from. */
type Variable = WorkspaceKey['variable'];

/**
 * The last test of each workspace key, by its variable.
 * shortcut: kept in the API process's memory only, so a restart forgets it, as it does the worker's rests of workspace tokens; store it when a test must outlive a restart.
 */
export type KeyChecks = Map<Variable, NonNullable<WorkspaceKey['check']>>;

/** What the workspace key handlers need: the model variables as the proxy resolves them, the fetch that tests a key, and the last tests. */
export interface WorkspaceKeysDependencies {
  readonly modelVariables: Environment;
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
  readonly providers: readonly (CredentialsDependencies['providers'][number] &
    Pick<ModelProvider, 'labels' | 'variables'>)[];
  readonly keyChecks: KeyChecks;
}

/** A workspace key as its provider declares it: the variable it is read from, its label, the provider and the kind. */
type KeySpec = Pick<WorkspaceKey, 'variable' | 'label' | 'provider' | 'kind'>;

/**
 * Lists the workspace keys the mounted model providers read, in mount order: each provider's subscription variables, then its API key.
 * @param providers The mounted model providers.
 * @returns Each key's variable, label, provider and kind.
 */
export function workspaceKeysOf(
  providers: readonly Pick<ModelProvider, 'id' | 'labels' | 'variables'>[],
): readonly KeySpec[] {
  return providers.flatMap((provider): KeySpec[] => [
    ...provider.variables.subscriptions.map((variable): KeySpec => ({
      variable,
      label: provider.labels.subscription,
      provider: provider.id,
      kind: 'subscription',
    })),
    {
      variable: provider.variables.apiKey,
      label: provider.labels.api_key,
      provider: provider.id,
      kind: 'api_key',
    },
  ]);
}

/**
 * Reads the values a variable holds, as the proxy reads them: a subscription variable holds tokens separated by commas or newlines, each once; an API key variable holds one key.
 * @param environment The model variables.
 * @param key The key.
 * @returns The values, none when it is not set.
 */
function valuesOf(environment: Environment, key: KeySpec): readonly string[] {
  const text = environment[key.variable] ?? '';
  if (key.kind === 'api_key') return text === '' ? [] : [text];
  return [...new Set(text.split(/[,\n]/).map((token) => token.trim()))].filter(
    (token) => token !== '',
  );
}

/**
 * Shapes a workspace key for the API: whether it is set and its last test, never its value.
 * @param dependencies The model variables and the last tests.
 * @param key The key.
 * @returns The route's key.
 */
function shown(
  dependencies: Pick<WorkspaceKeysDependencies, 'modelVariables' | 'keyChecks'>,
  key: KeySpec,
): WorkspaceKey {
  return {
    ...key,
    set: valuesOf(dependencies.modelVariables, key).length > 0,
    check: dependencies.keyChecks.get(key.variable) ?? null,
  };
}

/**
 * Builds the handler that lists the workspace's model keys for an admin: each variable the mounted providers read, whether .env sets it, and its last test.
 * @param dependencies The model variables, the mounted providers and the last tests.
 * @returns The handler.
 */
export function createWorkspaceKeys(
  dependencies: Pick<WorkspaceKeysDependencies, 'modelVariables' | 'keyChecks' | 'providers'>,
): Handler<'workspaceKeys'> {
  return async () =>
    ok({ keys: workspaceKeysOf(dependencies.providers).map((key) => shown(dependencies, key)) });
}

/**
 * Tests each value of a variable in turn with one tiny model call, and keeps the worst: refused, then limited, then working.
 * @param dependencies The fetch that sends the call and the mounted providers.
 * @param key The key.
 * @param values Its values.
 * @returns What the tests found, or why a test could not be made.
 */
async function checkEach(
  dependencies: Pick<WorkspaceKeysDependencies, 'upstream' | 'providers'>,
  key: KeySpec,
  values: readonly string[],
): Promise<Result<Mark, Problem>> {
  const { provider, kind } = key;
  let worst: Mark = { state: 'active' };
  for (const value of values) {
    const checked = await checkWith(dependencies, provider, { kind, value });
    if (!checked.ok && checked.error.code !== 'error_credential_refused') return checked;
    if (!checked.ok) return ok({ state: 'broken' });
    if (checked.value.state === 'limited' && worst.state === 'active') worst = checked.value;
  }
  return ok(worst);
}

/** What a test found, as the audit log words it. */
const results = {
  active: 'works',
  limited: 'limited',
  broken: 'refused',
} as const satisfies Record<Mark['state'], string>;

/**
 * Builds the handler that tests one workspace key for an admin with one tiny model call per value, keeps what it found until edgard restarts, and keeps a `key.tested` entry in the audit log with the variable and what the test found, never a value; a key .env does not set is not found.
 * @param dependencies The model variables, the fetch, the last tests and the audit keeper.
 * @returns The handler.
 */
export function createWorkspaceKeysTest(
  dependencies: WorkspaceKeysDependencies & AuditKeeping,
): Handler<'workspaceKeysTest'> {
  return async (input, context) => {
    const variable = input.keyId;
    const key = workspaceKeysOf(dependencies.providers).find(
      (entry) => entry.variable === variable,
    );
    const values = key === undefined ? [] : valuesOf(dependencies.modelVariables, key);
    if (key === undefined || values.length === 0)
      return err(problem(errors, 'error_workspace_key_unset', { variable }));
    const mark = await checkEach(dependencies, key, values);
    if (!mark.ok) return mark;
    dependencies.keyChecks.set(variable, {
      state: mark.value.state,
      limitedUntil: mark.value.state === 'limited' ? mark.value.until.toISOString() : null,
      checkedAt: new Date().toISOString(),
    });
    const kept = await dependencies.keepAudit([
      {
        actor: memberOf(context.scope),
        action: 'key.tested',
        target: variable,
        detail: { result: results[mark.value.state] },
      },
    ]);
    return kept.ok ? ok(shown(dependencies, key)) : kept;
  };
}
