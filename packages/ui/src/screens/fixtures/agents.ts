import type {
  AgentRow,
  AgentsData,
  FailingAgent,
  InstructionsEdit,
  MemoryEntry,
  MemoryResults,
  Round,
  Skill,
  StandingAgent,
  TemporaryAgent,
} from '#ui/screens/agents/index';

const STANDING: readonly AgentRow[] = [
  {
    id: 'triage',
    name: 'Triage',
    icon: 'triage',
    group: 'standing',
    role: 'Decides if a ticket is worth doing and how big it is',
    runtime: 'claude-code',
    model: 'opus',
    week: { sessions: 34, finished: 34, completed: 34 },
    costCents: 610,
    lastRun: '09:44',
  },
  {
    id: 'planner',
    name: 'Planner',
    icon: 'plan',
    group: 'standing',
    role: 'Writes the plan and splits work across repositories',
    runtime: 'claude-code',
    model: 'opus',
    week: { sessions: 29, finished: 29, completed: 28 },
    costCents: 4780,
    lastRun: '09:41',
  },
  {
    id: 'implementer',
    name: 'Implementer',
    icon: 'impl',
    group: 'standing',
    role: 'Writes the change and its tests on a branch',
    runtime: 'claude-code',
    model: 'opus',
    week: { sessions: 28, finished: 27, completed: 22 },
    costCents: 25_096,
    lastRun: '09:41',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    icon: 'review',
    group: 'standing',
    role: 'Checks each change against the plan and house rules',
    runtime: 'codex',
    model: 'gpt-5-codex',
    week: { sessions: 41, finished: 40, completed: 37 },
    costCents: 10_420,
    lastRun: '09:32',
  },
  {
    id: 'answerer',
    name: 'Answerer',
    icon: 'answer',
    group: 'standing',
    role: 'Answers a question asked on a ticket or in chat, read-only, and cites what it read',
    runtime: 'claude-code',
    model: 'sonnet',
    week: { sessions: 0, finished: 0, completed: 0 },
    costCents: 0,
    lastRun: '—',
  },
];

const MIGRATION_CHECKER: AgentRow = {
  id: 'migration-checker',
  name: 'Migration checker',
  icon: 'db',
  group: 'temporary',
  role: 'For R-2489 · PLAT-418, made by Planner',
  runtime: 'claude-code',
  model: 'sonnet',
  week: { sessions: 1, finished: 0, completed: 0 },
  costCents: 84,
  lastRun: '09:33',
};

const QUEUE_LOAD_TESTER: AgentRow = {
  id: 'queue-load-tester',
  name: 'Queue load tester',
  icon: 'timer',
  group: 'temporary',
  role: 'For R-2483 · API-29, made by Implementer',
  runtime: 'claude-code',
  model: 'sonnet',
  week: { sessions: 2, finished: 2, completed: 0 },
  costCents: 290,
  lastRun: '09:20',
};

export const AGENTS: AgentsData = {
  agents: [...STANDING, MIGRATION_CHECKER, QUEUE_LOAD_TESTER],
};

export const AGENTS_RETIRED: AgentsData = {
  ...AGENTS,
  agents: [
    ...STANDING,
    MIGRATION_CHECKER,
    { ...QUEUE_LOAD_TESTER, group: 'retired', role: 'Retired by Ada Park, for R-2483 · API-29' },
  ],
};

/** A workspace with no agent yet. */
export const AGENTS_NONE: AgentsData = { agents: [] };

/** Sixty temporary agents behind the standing ones: more than one page. */
export const AGENTS_MANY: AgentsData = {
  ...AGENTS,
  agents: [
    ...STANDING,
    ...Array.from({ length: 60 }, (_unused, index) => ({
      ...MIGRATION_CHECKER,
      id: `checker-${index + 1}`,
      name: `Checker ${index + 1}`,
      role: `For R-${2400 + index} · API-${index + 1}, made by Planner`,
    })),
  ],
};

/** Accepted project memory as a search finds it, best first. */
export const MEMORY_ENTRIES: readonly MemoryEntry[] = [
  {
    id: '0195f0a0-0000-7000-8000-0000000000e1',
    content:
      'Session migrations use staging-eu-2 for the dry run.\n\nstaging-us-1 is empty and has no sessions table.',
    kind: 'fact',
    project: 'platform',
    score: 0.0328,
  },
  {
    id: '0195f0a0-0000-7000-8000-0000000000e2',
    content:
      'The staging database is shared with the payments team until 14:00 on weekdays; run heavy migrations after that.',
    kind: 'fact',
    project: 'platform',
    score: 0.0317,
  },
  {
    id: '0195f0a0-0000-7000-8000-0000000000e3',
    content:
      'Integration tests read DATABASE_URL from .env.staging, not .env; CI sets it for each job on the staging database.',
    kind: 'fix',
    project: 'api',
    score: 0.0161,
  },
];

/** A search for "staging database" that found three entries. */
export const MEMORY_RESULTS: MemoryResults = {
  query: 'staging database',
  entries: MEMORY_ENTRIES,
  degraded: null,
};

/** The same search, matched on words only because the embedder did not answer. */
export const MEMORY_DEGRADED: MemoryResults = {
  ...MEMORY_RESULTS,
  degraded: 'embedding_unavailable: error_embedder_unavailable',
};

/** A search that found nothing. */
export const MEMORY_NONE: MemoryResults = { query: 'kafka retention', entries: [], degraded: null };

/** The projects a memory can be proposed in. */
export const MEMORY_PROJECTS: readonly string[] = ['platform', 'api'];

const SKILLS: readonly Skill[] = [
  {
    name: 'review-against-plan',
    description: 'Compare the change with the approved plan',
    used: '41 rounds',
  },
  {
    name: 'house-rules',
    description: 'acme’s TypeScript, naming and error rules',
    used: '41 rounds',
  },
  {
    name: 'security-checklist',
    description: 'Secrets, SQL built from strings, missing auth checks',
    used: '17 rounds',
  },
  { name: 'test-coverage', description: 'Ask for a test for every new branch', used: '29 rounds' },
];

const round = (
  key: string,
  state: Round['state'],
  ticket: string,
  title: string,
  detail: string,
  costCents: number,
): Round => ({ key, state, ticket, title, detail, costCents });

export const REVIEWER_MD = [
  '# Reviewer',
  '',
  'Read the change, the plan and the ticket before',
  'writing anything. Send it back only for:',
  '',
  '- a bug, or a case the plan names that is missing',
  '- a house rule broken (see skill house-rules)',
  '- a new branch of logic with no test',
  '',
  '## Never',
  '- push, merge or change files; you are read-only',
  '- ask for style changes the formatter makes',
  '',
  '## Skills',
  'review-against-plan, house-rules, security-checklist',
].join('\n');

export const REVIEWER: StandingAgent = {
  kind: 'standing',
  id: 'reviewer',
  name: 'Reviewer',
  file: 'agents/reviewer/AGENT.md',
  setup: [
    { label: 'Runs on', value: 'codex · gpt-5-codex' },
    { label: 'Tools', value: ['fs.read', 'fs.search', 'memory.recall'] },
    { label: 'Memory', value: 'Project: recall · agent: none' },
    { label: 'Defined in', value: 'agents/reviewer/AGENT.md' },
    { label: 'Version', value: '4be1c09d2a7f' },
  ],
  description:
    'Reads each change, checks it against the plan and the house rules, then approves it or sends it back with notes.',
  metrics: [
    { label: 'Rounds, last 7 days', value: '41' },
    { label: 'Approved', value: '93%', suffix: '· 63% first time' },
    { label: 'Est. cost, last 7 days', value: '$104.20' },
    { label: 'Per round', value: '$2.54', suffix: 'average' },
  ],
  instructions: REVIEWER_MD,
  skills: SKILLS,
  skillsNote: '4, from .edgar/skills',
  rounds: [
    {
      ...round(
        'r-7',
        'running',
        'PLAT-409',
        'Add an audit log export',
        'Today 09:32 · round 2, working',
        71,
      ),
      approximate: true,
    },
    round(
      'r-6',
      'failed',
      'PLAT-409',
      'Add an audit log export',
      'Today 09:28 · round 1, sent back with 2 notes',
      62,
    ),
    round(
      'r-5',
      'succeeded',
      'PLAT-405',
      'Upgrade the payments SDK',
      'Today 08:58 · round 2, approved',
      48,
    ),
    round(
      'r-4',
      'succeeded',
      'WEB-77',
      'Fix the date picker in Safari',
      'Today 08:25 · round 2, approved',
      51,
    ),
    round(
      'r-3',
      'failed',
      'WEB-77',
      'Fix the date picker in Safari',
      'Today 08:18 · round 1, sent back with 1 note',
      44,
    ),
    round(
      'r-2',
      'succeeded',
      'API-29',
      'Move the billing job to the new queue',
      'Today 08:12 · round 1, approved',
      57,
    ),
    round(
      'r-1',
      'succeeded',
      'API-31',
      'Add request ids to every log line',
      'Yesterday 16:40 · round 1, approved',
      39,
    ),
  ],
};

const REVIEWER_DRAFT = REVIEWER_MD.replace(
  '- a new branch of logic with no test',
  '- a new branch of logic with no test\n- a change under billing/ with no test-coverage check',
).replace(
  'review-against-plan, house-rules, security-checklist',
  'review-against-plan, house-rules,\nsecurity-checklist, test-coverage',
);

export const REVIEWER_EDIT: InstructionsEdit = { draft: REVIEWER_DRAFT, state: 'ready' };

export const REVIEWER_SAVING: InstructionsEdit = { ...REVIEWER_EDIT, state: 'saving' };

export const REVIEWER_REFUSED: InstructionsEdit = {
  draft: REVIEWER_DRAFT.replace(
    'security-checklist, test-coverage',
    'security-checklist, test-coverge',
  ),
  state: 'refused',
  problem: {
    line: 17,
    from: 20,
    to: 32,
    message: 'skill “test-coverge” not found. Name it “test-coverage”.',
  },
  doctor: [
    { text: '✕ agents/reviewer/AGENT.md:17  skill “test-coverge” not found', tone: 'bad' },
    { text: '  fix: name it “test-coverage”, or add' },
    { text: '       .edgar/skills/test-coverge.md' },
    { text: '1 problem · file put back', tone: 'muted' },
  ],
};

export const MIGRATION_CHECKER_PAGE: TemporaryAgent = {
  kind: 'temporary',
  id: 'migration-checker',
  name: 'Migration checker',
  meta: [
    { text: 'Made by ' },
    { text: 'Planner', strong: true },
    { text: ' for ' },
    { text: 'R-2489 · PLAT-418', strong: true },
    { text: ', Ada Park’s run · today 09:18' },
  ],
  description: 'Checks each step of the session migration against staging-eu-2 before it runs.',
  metrics: [
    { label: 'Runs', value: '1', suffix: '· this run only' },
    { label: 'Steps checked', value: '12 of 14' },
    { label: 'Est. cost', value: '$0.84', suffix: '· part of R-2489’s $3.12' },
    { label: 'Ends', value: 'With R-2489' },
  ],
  instructions: [
    '# Migration checker (made by Planner)',
    '',
    'Before each step of the session migration runs,',
    'read it and check it against staging-eu-2:',
    '',
    '- the table and columns it touches exist there',
    '- it can be undone by the rollback file',
    '- it never deletes a session younger than 30 days',
    '',
    'Report each step as safe or not, with why.',
    'Never run a step yourself.',
  ].join('\n'),
  instructionsNote: 'written by Planner, kept with the run, not in the repository',
  skills: [
    {
      name: 'house-rules',
      description: 'acme’s TypeScript, naming and error rules',
      used: 'this run',
    },
  ],
  skillsNote: '1, borrowed',
  facts: [
    { label: 'Made by', value: 'Planner, during Plan' },
    { label: 'For', value: 'R-2489 · PLAT-418' },
    { label: 'Runs on', value: 'Claude Code, read-only' },
    { label: 'Ends', value: 'When R-2489 merges or stops, or after 7 days with no work' },
    { label: 'Memory', value: '2 entries, kept after it ends' },
  ],
  history: [
    { text: 'Checked step 12 of 14: safe', when: '2m' },
    { text: 'Flagged step 9: no rollback for the index; Implementer added one', when: '9m' },
    { text: 'Made by Planner to keep checks out of Implement', when: '29m' },
  ],
  retire: {
    stops: 'It stops working for R-2489 now. The Planner checks the remaining steps itself.',
    stays:
      'Its 2 memory entries stay, each with the run it came from. You can undo for a few seconds; after that it is final.',
  },
};

/** What the list's Retire dialog says for the Queue load tester. */
export const QUEUE_LOAD_TESTER_RETIRE = {
  id: 'queue-load-tester',
  name: 'Queue load tester',
  stops:
    'It stops working for R-2483 now. If someone retries API-29 from Checks, the Implementer runs the load test instead.',
  stays:
    'Its 3 memory entries stay, each with the run it came from. You can undo for a few seconds; after that it is final.',
};

export const IMPLEMENTER_FAILING: FailingAgent = {
  kind: 'failing',
  id: 'implementer',
  name: 'Implementer',
  meta: [
    { text: 'agents/implementer/AGENT.md', strong: true },
    { text: ' · runs on Claude Code · writes to edgar/* branches' },
  ],
  alert: {
    lead: '3 of its last 4 runs in acme/web failed,',
    text: 'all at the same step since 09:10. Runs in acme/api are fine.',
  },
  metrics: [
    { label: 'Runs, last 7 days', value: '28' },
    { label: 'Success', value: '71%', suffix: '· 82% last week', tone: 'bad' },
    { label: 'Est. cost, last 7 days', value: '$250.96' },
    { label: 'Per run', value: '$8.96', suffix: 'average' },
  ],
  cause: [
    { text: 'pnpm install · acme/web', tone: 'muted' },
    { text: 'ERR 401 Unauthorized: npm.acme.dev/@acme/ui', tone: 'bad' },
    { text: 'the registry key for acme/web ended on Nov 26', tone: 'muted' },
  ],
  causeNote: 'the same in all 3',
  whatToDo:
    'an Admin sets a new npm registry key in Integrations. Then retry the 3 runs from Implement; nothing they did is lost, and no agent change is needed.',
  retryLabel: 'Retry 3 runs from Implement',
  runs: [
    round(
      'i-5',
      'failed',
      'WEB-81',
      'Show the invoice total in the header',
      'Today 09:38 · failed at Implement · install refused',
      31,
    ),
    round(
      'i-4',
      'failed',
      'WEB-80',
      'Remember the last report filter',
      'Today 09:24 · failed at Implement · install refused',
      28,
    ),
    round(
      'i-3',
      'failed',
      'WEB-79',
      'Fix the tooltip on the usage chart',
      'Today 09:10 · failed at Implement · install refused',
      30,
    ),
    round(
      'i-2',
      'succeeded',
      'PLAT-409',
      'Add an audit log export',
      'Today 09:21 · acme/api · done, now in Review',
      274,
    ),
    round(
      'i-1',
      'succeeded',
      'WEB-77',
      'Fix the date picker in Safari',
      'Today 08:07 · acme/web · merged',
      112,
    ),
  ],
};
