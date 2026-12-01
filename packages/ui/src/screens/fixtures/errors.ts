import type { ErrorRow, ErrorsData } from '#ui/screens/errors/index';

const SOURCE = 'google-cloud-logging';

const row = (overrides: Partial<ErrorRow> & Pick<ErrorRow, 'id' | 'title'>): ErrorRow => ({
  sub: `acme · ${SOURCE}`,
  seen: 1,
  firstSeen: '09:12',
  lastSeen: '10:21',
  triage: { kind: 'run', label: 'Running' },
  ...overrides,
});

const LONG_SAMPLE = [
  'Log incident from Cloud Logging, service api, severity ERROR.',
  'Seen 1,204 times from 2026-11-28T08:02:11Z to 2026-12-01T10:21:40Z.',
  'Sample lines:',
  'TypeError: Cannot read properties of undefined (reading "id")',
  '    at sessionOf (sessions/store.ts:88:21)',
  '    at handle (http/router.ts:142:9)',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
  'TypeError: Cannot read properties of undefined (reading "id")',
  '    at sessionOf (sessions/store.ts:88:21)',
].join('\n');

/** A log sample taller than a phone screen, its first line wider than one. */
export const LONG_LOG = [
  'Traceback (most recent call last): File "/srv/app/service/setup.py", line 232, in administrate_job_with_a_name_that_runs_past_the_screen',
  ...Array.from({ length: 80 }, (_, i) => `  at step ${i + 1} (worker/jobs.ts:${i + 10}:5)`),
].join('\n');

/** One page of kinds of error two log feeders brought in, the first with a run and a long sample. */
export const ERRORS: ErrorsData = {
  rows: [
    row({
      id: 'error-session',
      title: 'Cloud Logging · api: TypeError: Cannot read properties of undefined',
      seen: 1204,
      firstSeen: 'Nov 28',
    }),
    row({
      id: 'error-export',
      title: 'Cloud Logging · export: Rate limit exceeded on /v1/export',
      seen: 318,
      firstSeen: 'Yesterday 16:40',
      lastSeen: '10:05',
      triage: { kind: 'asked', label: 'Pull request to review' },
    }),
    row({
      id: 'error-billing',
      title: 'Cloud Logging · billing: Timeout calling the billing queue',
      sub: `billing · ${SOURCE}`,
      seen: 48,
      firstSeen: 'Nov 30',
      lastSeen: '09:58',
      triage: { kind: 'merged', label: 'Done' },
    }),
    row({
      id: 'error-nightly',
      title: 'Cloud Logging · nightly_sync: Container exited with code 1',
      seen: 3,
      firstSeen: '02:00',
      lastSeen: '02:04',
      triage: { kind: 'ignored', label: 'Nothing to do' },
    }),
    row({
      id: 'error-cdn',
      title: 'Cloud Logging · cdn: an error was logged',
      seen: 1,
      firstSeen: 'Nov 27',
      lastSeen: 'Nov 27',
      triage: { kind: 'held', label: 'No run' },
    }),
  ],
  details: {
    'error-session': {
      sub: `acme · ${SOURCE} · last seen 10:21`,
      properties: [
        { label: 'Seen', value: '1,204 times in 3 incidents' },
        { label: 'First seen', value: 'Nov 28, 08:02' },
        { label: 'Last seen', value: '10:21' },
        { label: 'Run', value: '0193a4f2 · Running' },
      ],
      text: LONG_SAMPLE,
      time: '10:21',
      runId: '0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50',
    },
    'error-cdn': {
      sub: `acme · ${SOURCE} · last seen Nov 27`,
      properties: [
        { label: 'Seen', value: 'Once' },
        { label: 'First seen', value: 'Nov 27, 23:14' },
        { label: 'Last seen', value: 'Nov 27, 23:14' },
        { label: 'Upstream', value: 'Closed' },
      ],
      text: 'Log incident from Cloud Logging, service cdn, severity ERROR.\nSeen 1 times from 2026-11-27T23:14:02Z to 2026-11-27T23:14:02Z.',
      time: '23:14',
    },
  },
  page: { index: 3, size: 10, total: 25 },
  filters: {},
  sources: [SOURCE, 'docker'],
  projects: ['acme', 'billing'],
};
