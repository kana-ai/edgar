import { errors } from '../error';
import type { ProviderError } from '../errors/provider';
import { Secret } from '../extension/secret';
import type { Environment } from '../extension/types';
import { problem, type Problem } from '../result/problem';
import { err, ok, type Result } from '../result/value';
import type { SecretStore } from './store';

const secretName = /^[A-Z][A-Z0-9_]{0,127}$/;

/**
 * Turns a refused read into a store failure, naming the secret, never a value.
 * @param found What went wrong.
 * @param provider The store's provider.
 * @param name The secret asked for, or undefined when the name was refused, so a value passed by mistake never shows.
 * @returns A permanent failure that sent nothing.
 */
function failure(found: Problem, provider: string, name: string | undefined): ProviderError {
  return {
    ...found,
    retry: 'permanent',
    progress: 'not_sent',
    provider,
    operation: 'secrets.read',
    vendorCode: undefined,
    target: name,
    cause: undefined,
  };
}

/**
 * Reads one value by key; an absent or empty value is not found.
 * @param provider The store's provider.
 * @param values The values by key.
 * @param name The secret asked for.
 * @param key The key the secret is kept under.
 * @returns The secret, or a not-found failure.
 */
function readValue(
  provider: string,
  values: Environment,
  name: string,
  key: string,
): Result<Secret, ProviderError> {
  const value = Object.hasOwn(values, key) ? values[key] : undefined;
  if (value !== undefined && value !== '') return ok(new Secret(value));
  return err(
    failure(problem(errors, 'error_secret_not_found', { provider, name: key }), provider, name),
  );
}

/**
 * Builds a secret store over fixed values, each kept under its own name.
 * @param provider The name the store gives for the doctor and for logs.
 * @param values The values by secret name.
 * @returns The store.
 */
export function valueSecrets(provider: string, values: Environment): SecretStore {
  return Object.freeze({
    provider,
    read: async (name: string) => readValue(provider, values, name, name),
  });
}

/**
 * Builds the default secret store: a secret named `ACME_TOKEN` is the host variable `EDGAR_SECRET_ACME_TOKEN`, so a mount never reads another variable through it.
 * @param environment The host's variables.
 * @returns The store, with provider `environment`; a name that is not upper snake case of at most 128 characters is refused before any lookup.
 */
export function environmentSecrets(environment: Environment): SecretStore {
  const provider = 'environment';
  return Object.freeze({
    provider,
    read: async (name: string) =>
      secretName.test(name)
        ? readValue(provider, environment, name, `EDGAR_SECRET_${name}`)
        : err(failure(problem(errors, 'error_secret_name_invalid'), provider, undefined)),
  });
}
