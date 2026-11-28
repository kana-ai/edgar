import type { HomeNeed } from '#ui/screens/home/index';
import type { RunSummary } from '#ui/screens/summary/index';

export const STAGE_NAMES = ['Triage', 'Plan', 'Implement', 'Review', 'Checks', 'Merge'] as const;

/** PLAT-418, asking which staging database to use. */
export const SESSIONS: RunSummary = {
  key: 'R-2489',
  ticket: 'PLAT-418',
  title: 'Move sessions to the new store',
  goal: 'Move user sessions from the cache to the new database store, with no forced sign-outs.',
  status: { state: 'waiting', label: 'Waiting on you', stage: '3/6' },
  startedBy: 'Ada Park, from Linear',
  started: 'Today, 09:12',
  cost: '$3.12 so far',
  stages: { names: STAGE_NAMES, current: 2, tone: 'wait', note: 'Asked a question' },
  happened: [
    { text: 'Asked which staging database to use', ago: '14m' },
    { text: 'Wrote the migration and its rollback', ago: '22m' },
    { text: 'Planned 4 changes in 2 repositories', ago: '31m' },
  ],
  decided: { question: 'Keep sessions for 30 days?', answer: 'Yes, as today · Ada Park · 1h ago' },
};

/** The same run once answered: working again. */
export const SESSIONS_ANSWERED: RunSummary = {
  ...SESSIONS,
  status: { state: 'running', label: 'Implement', stage: '3/6' },
  stages: { names: STAGE_NAMES, current: 2, tone: 'run', note: 'Working again' },
  happened: [{ text: 'Got the answer: staging-eu-2', ago: 'now' }, ...SESSIONS.happened.slice(1)],
};

export const SESSIONS_QUESTION: HomeNeed = {
  kind: 'question',
  question: 'Which staging database should the migration use?',
  waiting: '14m',
};

export const SESSIONS_ANSWER: HomeNeed = {
  ...SESSIONS_QUESTION,
  answered: { answer: 'staging-eu-2', ticket: 'PLAT-418' },
};

/** PLAT-405, its pull request waiting for approval. */
export const PAYMENTS: RunSummary = {
  key: 'R-2484',
  ticket: 'PLAT-405',
  title: 'Upgrade the payments SDK',
  goal: 'Move the payments client to the new major version and drop the old retry wrapper.',
  status: { state: 'waiting', label: 'Waiting on you', stage: '6/6' },
  startedBy: 'Linear, label added by Sam Ortiz',
  started: 'Today, 08:40',
  cost: '$6.40 so far',
  stages: { names: STAGE_NAMES, current: 5, tone: 'wait', note: 'Needs approval' },
  happened: [
    { text: 'Opened pull request #1182', ago: '32m' },
    { text: 'Fixed 2 review notes in round 2', ago: '41m' },
    { text: 'Updated 9 files to the new client', ago: '1h' },
  ],
};

export const PAYMENTS_VIEWER: RunSummary = {
  ...PAYMENTS,
  status: { ...PAYMENTS.status, label: 'Waiting on an operator' },
};

export const PAYMENTS_APPROVAL: HomeNeed = {
  kind: 'approval',
  question: 'Merge pull request #1182 into main?',
  waiting: '32m',
  changes: { added: 214, removed: 38, files: 9 },
  checksPassed: 18,
};
