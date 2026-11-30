import { valueSecrets } from './environment';
import type { SecretStore } from './store';

/**
 * Builds a secret store over values held in memory, for tests of code that reads secrets.
 * @param values The values by secret name.
 * @returns The store, with provider `memory`.
 */
export function memorySecrets(values: Readonly<Record<string, string>>): SecretStore {
  return valueSecrets('memory', values);
}
