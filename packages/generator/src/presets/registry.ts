import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { errors } from '../error';
import type { Preset } from './definition';
import { parsePresetFile } from './file';
import { starterPreset } from './starter';

const presets: ReadonlyMap<string, Preset> = new Map([['starter', starterPreset]]);

/**
 * Finds a preset: a built-in one by name, or a preset file by its `.toml` path.
 * @param name A built-in preset's name, or a path ending in `.toml`.
 * @returns The preset, or why it cannot be used.
 */
export async function findPreset(name: string): Promise<Result<Preset, Problems>> {
  const builtIn = presets.get(name);
  if (builtIn !== undefined) return ok(builtIn);
  if (!name.endsWith('.toml')) {
    return err([
      problem(errors, 'error_preset_unknown', {
        preset: name,
        known: [...presets.keys()].join(', '),
      }),
    ]);
  }
  const text = await fromPromise(
    () => Bun.file(name).text(),
    (thrown) => [
      problem(errors, 'error_preset_unreadable', { file: name, reason: describeThrown(thrown) }),
    ],
  );
  return text.ok ? parsePresetFile(name, text.value) : text;
}
