import { hostResolver } from '@edgar/configuration';
import * as core from '@edgar/core';
import * as aikido from '@edgar/extension-aikido';
import * as claudeCode from '@edgar/extension-claude-code';
import * as claudeSdk from '@edgar/extension-claude-sdk';
import * as codex from '@edgar/extension-codex';
import * as docker from '@edgar/extension-docker';
import * as edgarSelf from '@edgar/extension-edgar-self';
import * as email from '@edgar/extension-email';
import * as github from '@edgar/extension-github';
import * as googleCloudLogging from '@edgar/extension-google-cloud-logging';
import * as googleCloudSecretManager from '@edgar/extension-google-cloud-secret-manager';
import * as googleIap from '@edgar/extension-google-iap';
import * as linear from '@edgar/extension-linear';
import * as screenshots from '@edgar/extension-screenshots';
import * as slack from '@edgar/extension-slack';
import * as uptimerobot from '@edgar/extension-uptimerobot';
import * as vanta from '@edgar/extension-vanta';

/** Resolves an `@edgar/*` import of a workspace's edgar.config.ts to the module this Edgar has loaded: core and every built-in extension. */
export const resolveHostModule = hostResolver({
  '@edgar/core': core,
  '@edgar/extension-aikido': aikido,
  '@edgar/extension-claude-code': claudeCode,
  '@edgar/extension-claude-sdk': claudeSdk,
  '@edgar/extension-codex': codex,
  '@edgar/extension-docker': docker,
  '@edgar/extension-edgar-self': edgarSelf,
  '@edgar/extension-email': email,
  '@edgar/extension-github': github,
  '@edgar/extension-google-cloud-logging': googleCloudLogging,
  '@edgar/extension-google-cloud-secret-manager': googleCloudSecretManager,
  '@edgar/extension-google-iap': googleIap,
  '@edgar/extension-linear': linear,
  '@edgar/extension-screenshots': screenshots,
  '@edgar/extension-slack': slack,
  '@edgar/extension-uptimerobot': uptimerobot,
  '@edgar/extension-vanta': vanta,
});
