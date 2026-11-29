import type { Gate, GateResult, Question } from '#ui/screens/decide/index';
import type { Happened, RunSummary } from '#ui/screens/summary/index';
import { SESSIONS, SESSIONS_ANSWERED } from './summaries';

/** PLAT-418's question, the first of three waiting. */
export const STAGING_QUESTION: Question = {
  key: 'R-2489',
  ticket: 'PLAT-418',
  runTitle: 'Move sessions to the new store',
  asked: '14m ago',
  text: 'Which staging database should the migration use?',
  context: [
    {
      kind: 'prose',
      text: 'The migration copies 2.1 million sessions and needs a database with the sessions table. It runs a dry run there before touching production.',
    },
  ],
  options: [
    {
      id: 'staging-eu-2',
      title: 'staging-eu-2',
      description: 'Last night’s copy of production',
      recommended: true,
      points: [
        { sign: '+', text: 'Same schema as production' },
        { sign: '+', text: 'Already has the sessions table' },
        { sign: '−', text: 'Shared with the payments team until 14:00' },
      ],
    },
    { id: 'staging-us-1', title: 'staging-us-1', description: 'Empty, rebuilt every Monday' },
    {
      id: 'new',
      title: 'A new database for this run',
      description: 'Created now, deleted when the run ends',
    },
  ],
  position: { index: 1, total: 3 },
};

/** A run stuck on the same failed check twice, asking whether to try again, with the end of the check's log. */
export const STUCK_QUESTION: Question = {
  key: 'R-2502',
  ticket: 'acme/workers#20',
  runTitle: 'Send worker problems to the alert pipe',
  asked: 'in stage 5 of 5',
  text: 'Should I try one more round, or stop?',
  context: [
    {
      kind: 'prose',
      text: 'My change failed the same way twice in a row. These checks did not pass: root-tests (failed).',
    },
    {
      kind: 'code',
      label: 'The last lines of root-tests',
      lines: [
        '/usr/bin/ld: cannot find -lstore_index: No such file or directory',
        'collect2: error: ld returned 1 exit status',
        'ok   example.com/acme/workers/common/storage                         0.441s',
        'ok   example.com/acme/workers/common/worker                          27.773s',
        'FAIL example.com/acme/workers/workers/persister [build failed]',
        'ok   example.com/acme/workers/workers/persister/crashwrap            (cached)',
        'FAIL',
      ].join('\n'),
    },
  ],
  options: [
    { id: 'one_more_round', title: 'One more round', description: '' },
    { id: 'stop', title: 'Stop', description: '' },
  ],
  position: { index: 1, total: 1 },
};

/** The run beside its question; earlier decisions stay on the run page. */
export const QUESTION_RUN: RunSummary = { ...SESSIONS, decided: undefined };
export const QUESTION_RUN_ANSWERED: RunSummary = { ...SESSIONS_ANSWERED, decided: undefined };

/** Merging PLAT-405's pull request. */
export const MERGE_GATE: Gate = {
  kind: 'merge',
  title: 'Merge pull request #1182',
  description: 'Upgrade the payments SDK into main',
  risk: 'Medium risk',
  facts: [
    { label: 'Branch', value: 'edgar/plat-405-payments-sdk', mono: true },
    { label: 'Changes', value: '9 files', changes: { added: 214, removed: 38, files: 9 } },
    { label: 'Checks', value: '18 passed', state: 'succeeded' },
    { label: 'Review', value: 'Round 2 approved' },
  ],
  diff: {
    path: 'src/payments/client.ts',
    added: 42,
    removed: 17,
    lines: [
      { kind: 'context', number: 18, text: 'import { Payments } from "@acme/payments";' },
      { kind: 'remove', number: 19, text: 'import { withRetry } from "./retry";' },
      { kind: 'add', number: 19, text: 'const client = new Payments({ retries: 3 });' },
      { kind: 'context', number: 20, text: '' },
      { kind: 'remove', number: 21, text: 'export const charge = withRetry(oldCharge);' },
      { kind: 'add', number: 21, text: 'export const charge = client.charges.create;' },
    ],
    more: '8 more files',
  },
  footnote: 'Reminder at 11:00 if no one answers',
};

export const MERGE_DONE_RESULT: GateResult = {
  title: 'Merged #1182 into main',
  lines: ['Ada Park, for Sam Ortiz · just now', 'Written to PLAT-405; the ticket moved to Done.'],
};

export const MERGE_HAPPENED: readonly Happened[] = [
  { text: 'Opened pull request #1182', ago: '32m' },
  { text: 'Fixed 2 review notes in round 2', ago: '41m' },
];

export const MERGE_DONE_HAPPENED: readonly Happened[] = [
  { text: 'Merged by Ada Park', ago: 'now' },
  { text: 'Opened pull request #1182', ago: '33m' },
];

/** Releasing api 4.2.0 to production. */
export const DEPLOY_GATE: Gate = {
  kind: 'deploy',
  title: 'Deploy api 4.2.0 to production',
  description: 'Release from main, built 09:11',
  risk: 'High risk',
  facts: [
    { label: 'Release', value: 'api@4.2.0 · 8f3c2e1', mono: true },
    { label: 'Includes', value: 'API-33, API-31, PLAT-401' },
    { label: 'Staging', value: '31 smoke tests passed', state: 'succeeded' },
    { label: 'Rollback', value: 'One step back to 4.1.3; 3 releases kept' },
  ],
  footnote: 'Production deploys always need a person',
};

export const DEPLOY_HAPPENED: readonly Happened[] = [
  { text: 'Smoke tests passed on staging', ago: '8m' },
  { text: 'Deployed 4.2.0 to staging', ago: '12m' },
];

/** PLAT-405 asking for the payments test key. */
export const SECRET_GATE: Gate = {
  kind: 'secret',
  title: 'Let PLAT-405 use the payments test key',
  description: 'For the sandbox tests in Checks',
  risk: 'High risk',
  facts: [
    { label: 'Access', value: 'Read, added at the proxy' },
    { label: 'Scope', value: 'This run only' },
    { label: 'Ends', value: 'When the run ends, or in 2 hours' },
    { label: 'Model sees it', value: 'No; the value never enters a prompt' },
  ],
  footnote: 'Secrets and access always need a person',
};

export const SECRET_HAPPENED: readonly Happened[] = [
  { text: 'Asked for the payments test key', ago: '2m' },
  { text: 'Review round 2 approved', ago: '6m' },
];
