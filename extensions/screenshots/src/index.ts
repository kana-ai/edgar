import { defineExtension } from '@edgar/core';
import { z } from 'zod';
import { screenshots as provider } from './evidence/provider';
import { Settings } from './evidence/settings';

/** The path of a program on the host, named whole so that nothing a project leaves is run in its place. */
const program = z
  .string()
  .max(300)
  .regex(/^(?:\/[A-Za-z0-9._+-]+)+$/, 'use an absolute path');

/** Screenshots: pictures of the pages a change reaches, before and after, on its pull request. */
export const screenshots = defineExtension({
  name: 'screenshots',
  title: 'Screenshots',
  version: '0.1.0',
  options: z
    .strictObject({
      node: program.default('/usr/bin/node'),
      browser: program.default('/usr/bin/google-chrome'),
    })
    .prefault({}),
  environment: z.object({}),
  project: Settings,
  evidence: ({ options, log }) => provider(options, log),
});
