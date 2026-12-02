import type { ExtensionDefinition } from '@edgar/core';
import { aikido } from '@edgar/extension-aikido';
import { claudeCode } from '@edgar/extension-claude-code';
import { claudeSdk } from '@edgar/extension-claude-sdk';
import { codex } from '@edgar/extension-codex';
import { docker } from '@edgar/extension-docker';
import { edgarSelf } from '@edgar/extension-edgar-self';
import { email } from '@edgar/extension-email';
import { github } from '@edgar/extension-github';
import { googleCloudLogging } from '@edgar/extension-google-cloud-logging';
import { googleCloudSecretManager } from '@edgar/extension-google-cloud-secret-manager';
import { googleIap } from '@edgar/extension-google-iap';
import { linear } from '@edgar/extension-linear';
import { screenshots } from '@edgar/extension-screenshots';
import { slack } from '@edgar/extension-slack';
import { uptimerobot } from '@edgar/extension-uptimerobot';
import { vanta } from '@edgar/extension-vanta';

/** An extension this Edgar ships: where a workspace imports it from, and its definition. */
export interface BuiltInExtension {
  readonly importFrom: string;
  readonly exportName: string;
  readonly definition: ExtensionDefinition;
}

/** The names of the extensions this Edgar ships. */
export const builtInNames = [
  'github',
  'linear',
  'slack',
  'email',
  'claude-code',
  'claude-sdk',
  'codex',
  'google-iap',
  'edgar-self',
  'aikido',
  'vanta',
  'uptimerobot',
  'google-cloud-logging',
  'google-cloud-secret-manager',
  'docker',
  'screenshots',
] as const;

/** A name from `builtInNames`. */
export type BuiltInName = (typeof builtInNames)[number];

/** The extensions this Edgar ships, by mount name. */
export const builtInExtensions = {
  github: {
    importFrom: '@edgar/extension-github',
    exportName: 'github',
    definition: github.definition,
  },
  linear: {
    importFrom: '@edgar/extension-linear',
    exportName: 'linear',
    definition: linear.definition,
  },
  slack: {
    importFrom: '@edgar/extension-slack',
    exportName: 'slack',
    definition: slack.definition,
  },
  email: {
    importFrom: '@edgar/extension-email',
    exportName: 'email',
    definition: email.definition,
  },
  'claude-code': {
    importFrom: '@edgar/extension-claude-code',
    exportName: 'claudeCode',
    definition: claudeCode.definition,
  },
  'claude-sdk': {
    importFrom: '@edgar/extension-claude-sdk',
    exportName: 'claudeSdk',
    definition: claudeSdk.definition,
  },
  codex: {
    importFrom: '@edgar/extension-codex',
    exportName: 'codex',
    definition: codex.definition,
  },
  'google-iap': {
    importFrom: '@edgar/extension-google-iap',
    exportName: 'googleIap',
    definition: googleIap.definition,
  },
  'edgar-self': {
    importFrom: '@edgar/extension-edgar-self',
    exportName: 'edgarSelf',
    definition: edgarSelf.definition,
  },
  aikido: {
    importFrom: '@edgar/extension-aikido',
    exportName: 'aikido',
    definition: aikido.definition,
  },
  vanta: {
    importFrom: '@edgar/extension-vanta',
    exportName: 'vanta',
    definition: vanta.definition,
  },
  uptimerobot: {
    importFrom: '@edgar/extension-uptimerobot',
    exportName: 'uptimerobot',
    definition: uptimerobot.definition,
  },
  'google-cloud-logging': {
    importFrom: '@edgar/extension-google-cloud-logging',
    exportName: 'googleCloudLogging',
    definition: googleCloudLogging.definition,
  },
  'google-cloud-secret-manager': {
    importFrom: '@edgar/extension-google-cloud-secret-manager',
    exportName: 'googleCloudSecretManager',
    definition: googleCloudSecretManager.definition,
  },
  docker: {
    importFrom: '@edgar/extension-docker',
    exportName: 'docker',
    definition: docker.definition,
  },
  screenshots: {
    importFrom: '@edgar/extension-screenshots',
    exportName: 'screenshots',
    definition: screenshots.definition,
  },
} as const satisfies Record<BuiltInName, BuiltInExtension>;
