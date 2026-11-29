import { builtInExtensions, builtInNames, type BuiltInName } from '@edgar/extensions';
import type { Preset } from './definition';

const optIn: ReadonlySet<BuiltInName> = new Set([
  'google-iap',
  'slack',
  'claude-sdk',
  'edgar-self',
  'aikido',
  'vanta',
  'uptimerobot',
  'google-cloud-logging',
  'docker',
]);

/** A workspace with one example project and every extension this Edgar ships, except the ones a workspace opts in to. */
export const starterPreset: Preset = {
  workspace: 'starter',
  projects: [{ name: 'example', repositories: [{ url: 'https://github.com/example/example' }] }],
  extensions: builtInNames
    .filter((name) => !optIn.has(name))
    .map((name) => ({
      extension: builtInExtensions[name],
      call: `${builtInExtensions[name].exportName}()`,
    })),
};
