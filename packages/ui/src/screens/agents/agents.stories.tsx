import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { createToastStore, Toaster } from '#ui/feedback/index';
import {
  AGENTS,
  AGENTS_MANY,
  AGENTS_NONE,
  AGENTS_RETIRED,
  IMPLEMENTER_FAILING,
  MEMORY_DEGRADED,
  MEMORY_NONE,
  MEMORY_PROJECTS,
  MEMORY_RESULTS,
  MIGRATION_CHECKER_PAGE,
  QUEUE_LOAD_TESTER_RETIRE,
  REVIEWER,
  REVIEWER_EDIT,
  REVIEWER_REFUSED,
  REVIEWER_SAVING,
  storyNav,
} from '#ui/screens/fixtures/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { AgentScreen, type AgentScreenProps } from './agent-screen';
import { AgentsScreen, type AgentsScreenProps } from './agents-screen';
import { RetireDialog } from './retire-dialog';
import type { AgentsData } from './types';

const ok = <T,>(value: T) => ({ state: 'loaded', result: { ok: true, value } }) as const;

const failed = { state: 'loaded', result: { ok: false, error: 'unavailable' } } as const;

const done = (): ConfirmationOutcome => ({ ok: true });

const alreadyProposed = (): ConfirmationOutcome => ({
  ok: false,
  message: 'This memory is already proposed.',
});

/** Fresh spies for each story; the play reads them from `props`. */
const listProps = (over: Partial<AgentsScreenProps> = {}): AgentsScreenProps => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  access: 'admin',
  tab: 'agents',
  onTabChange: fn<AgentsScreenProps['onTabChange']>(),
  query: '',
  onQueryChange: fn<AgentsScreenProps['onQueryChange']>(),
  agents: ok(AGENTS),
  memory: undefined,
  onSearchMemory: fn<AgentsScreenProps['onSearchMemory']>(),
  onClearMemory: fn<AgentsScreenProps['onClearMemory']>(),
  projects: MEMORY_PROJECTS,
  onProposeMemory: fn(done),
  onOpenAgent: fn<AgentsScreenProps['onOpenAgent']>(),
  onOpenRuns: fn<AgentsScreenProps['onOpenRuns']>(),
  onRetry: fn<AgentsScreenProps['onRetry']>(),
  ...over,
});

/** Keeps the tab and the search, and answers a memory search with the story's results. */
const ListFlow = (props: AgentsScreenProps) => {
  const [tab, setTab] = useState(props.tab);
  const [query, setQuery] = useState(props.query);
  const [memory, setMemory] = useState(props.memory);
  return (
    <AgentsScreen
      {...props}
      tab={tab}
      query={query}
      memory={memory}
      onTabChange={(next) => {
        setTab(next);
        setQuery('');
        props.onTabChange(next);
      }}
      onQueryChange={(next) => {
        setQuery(next);
        props.onQueryChange(next);
      }}
      onSearchMemory={(words) => {
        setMemory(ok({ ...MEMORY_RESULTS, query: words }));
        props.onSearchMemory(words);
      }}
      onClearMemory={() => {
        setMemory(undefined);
        props.onClearMemory();
      }}
    />
  );
};

const list = (over: Partial<AgentsScreenProps> = {}) => {
  const props = listProps(over);
  return { props, render: () => <ListFlow {...props} /> };
};

const agentProps = (over: Partial<AgentScreenProps> = {}): AgentScreenProps => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  access: 'admin',
  agent: REVIEWER,
  instructions: {
    onEdit: fn<() => void>(),
    onDraftChange: fn<(text: string) => void>(),
    onCancelEdit: fn<() => void>(),
    onSaveEdit: fn<() => void>(),
  },
  onKeep: fn<() => void>(),
  onRetire: fn(done),
  onMore: fn<AgentScreenProps['onMore']>(),
  onOpenRuns: fn<AgentScreenProps['onOpenRuns']>(),
  onOpenIntegrations: fn<AgentScreenProps['onOpenIntegrations']>(),
  onRetryRuns: fn<() => void>(),
  ...over,
});

/** Keeps the editor's draft and where its save got, as the app would. */
const AgentFlow = (props: AgentScreenProps) => {
  const [edit, setEdit] = useState(props.edit);
  const on = props.instructions;
  return (
    <AgentScreen
      {...props}
      edit={edit}
      instructions={
        on === undefined
          ? undefined
          : {
              onEdit: () => {
                if (props.agent.kind === 'standing')
                  setEdit({ draft: props.agent.instructions, state: 'ready' });
                on.onEdit();
              },
              onDraftChange: (draft) => {
                setEdit({ draft, state: 'ready' });
                on.onDraftChange(draft);
              },
              onCancelEdit: () => {
                setEdit(undefined);
                on.onCancelEdit();
              },
              onSaveEdit: () => {
                if (edit !== undefined) setEdit({ draft: edit.draft, state: 'saving' });
                on.onSaveEdit();
              },
            }
      }
    />
  );
};

const agent = (over: Partial<AgentScreenProps> = {}) => {
  const props = agentProps(over);
  return { props, render: () => <AgentFlow {...props} /> };
};

/** A clock that never moves keeps the toast on screen for as long as the story is open. */
const stillStore = () => createToastStore(() => 0);

/** Retire from the dialog, then the list with the agent under Retired and Undo in the toast. */
const RetireFlow = ({
  props,
  retired,
  onRetire,
  onUndo,
}: {
  props: AgentsScreenProps;
  /** Starts after the retire, with the toast up; else with the dialog open. */
  retired: boolean;
  onRetire: () => void;
  onUndo: () => void;
}) => {
  const [data, setData] = useState<AgentsData>(retired ? AGENTS_RETIRED : AGENTS);
  const [open, setOpen] = useState(!retired);
  const [store] = useState(() => {
    const s = stillStore();
    const show = () => {
      s.show({
        id: 'retired',
        kind: 'done',
        title: 'Retired Queue load tester',
        action: {
          label: 'Undo',
          onAction: () => {
            setData(AGENTS);
            onUndo();
          },
        },
      });
    };
    if (retired) show();
    return { s, show };
  });
  return (
    <>
      <ListFlow {...props} agents={ok(data)} />
      <RetireDialog
        open={open}
        onOpenChange={setOpen}
        name={QUEUE_LOAD_TESTER_RETIRE.name}
        stops={QUEUE_LOAD_TESTER_RETIRE.stops}
        stays={QUEUE_LOAD_TESTER_RETIRE.stays}
        onRetire={() => {
          setData(AGENTS_RETIRED);
          store.show();
          onRetire();
          return { ok: true };
        }}
      />
      <Toaster store={store.s} />
    </>
  );
};

const meta = {
  title: 'Screens/Agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

const groupOf = (canvasElement: HTMLElement, name: RegExp) =>
  within(canvasElement).getByRole('button', { name });

const light = list();
export const Light: Story = {
  render: light.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('7 agents · $412.80 estimated in the last 7 days')).toBeVisible();
    await expect(canvas.getByRole('columnheader', { name: 'Est. cost' })).toBeVisible();
    await expect(canvas.getByText('22 completed, 5 failed, 1 still working')).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: /^Reviewer/ }));
    await expect(light.props.onOpenAgent).toHaveBeenCalledWith('reviewer');
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search agents' }), 'queue');
    await expect(canvas.queryByRole('button', { name: /^Planner/ })).toBeNull();
    await expect(canvas.getByRole('button', { name: /^Queue load tester/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }));
    await expect(canvas.getByRole('button', { name: /^Planner/ })).toBeVisible();
  },
};

const costless = list({
  access: 'viewer',
  agents: ok({ agents: AGENTS.agents.map((row) => ({ ...row, costCents: undefined })) }),
});
export const WithoutCosts: Story = {
  name: 'Without costs, as a person who is no Admin sees them',
  render: costless.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('7 agents')).toBeVisible();
    await expect(canvas.queryByRole('columnheader', { name: /cost/i })).toBeNull();
    await expect(canvas.getByRole('table', { name: 'Agents' })).not.toHaveTextContent('$');
  },
};

const dark = list();
export const AgentsDark: Story = {
  name: 'Agents, dark',
  globals: { colorScheme: 'dark' },
  render: dark.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const standing = groupOf(canvasElement, /^Standing/);
    await userEvent.click(standing);
    await expect(standing).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.queryByRole('button', { name: /^Triage/ })).toBeNull();
    await userEvent.click(standing);
    await expect(canvas.getByRole('button', { name: /^Triage/ })).toBeVisible();
  },
};

const many = list({ agents: ok(AGENTS_MANY) });
export const ManyAgents: Story = {
  name: 'Many agents, paged',
  render: many.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('1–10 of 65 agents')).toBeVisible();
    await expect(groupOf(canvasElement, /^Temporary 60/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: /^Checker 5\b/ })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Checker 6\b/ })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Next page' }));
    await expect(canvas.getByText('11–20 of 65 agents')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Triage/ })).toBeNull();
    await expect(canvas.getByRole('button', { name: /^Checker 15\b/ })).toBeVisible();
  },
};

const manyDark = list({ agents: ok(AGENTS_MANY) });
export const ManyAgentsDark: Story = {
  name: 'Many agents, paged, dark',
  globals: { colorScheme: 'dark' },
  render: manyDark.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Rows per page' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: '50' }));
    await expect(canvas.getByText('1–50 of 65 agents')).toBeVisible();
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Page 2' }));
    await expect(canvas.getByText('51–65 of 65 agents')).toBeVisible();
  },
};

const narrow = list();
export const NarrowWindow: Story = {
  name: 'Narrow window',
  render: narrow.render,
  decorators: [
    (Story) => (
      <div style={{ width: 760, height: 640 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole('columnheader', { name: 'Success' })).toBeNull());
    await expect(canvas.queryByRole('columnheader', { name: 'Last run' })).toBeNull();
    const agent = canvas.getByRole('columnheader', { name: 'Agent' });
    await expect(agent.getBoundingClientRect().width).toBeGreaterThan(300);
  },
};

const filtered = list();
export const FilterAgents: Story = {
  name: 'Filter by model and activity',
  render: filtered.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Model' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Model' }));
    await userEvent.click(await page.findByRole('option', { name: 'sonnet · 3' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(canvas.queryByRole('button', { name: /^Planner/ })).toBeNull());
    await expect(canvas.getByRole('button', { name: /^Answerer/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Activity' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Activity' }));
    await userEvent.click(await page.findByRole('option', { name: 'Idle this week' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(canvas.queryByRole('button', { name: /^Migration checker/ })).toBeNull(),
    );
    await expect(canvas.getByRole('button', { name: /^Answerer/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(canvas.getByRole('button', { name: /^Planner/ })).toBeVisible();
  },
};

const filteredEmpty = list();
export const FilteredEmpty: Story = {
  name: 'Nothing left after the filters',
  globals: { colorScheme: 'dark' },
  render: filteredEmpty.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Runs on' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Runs on' }));
    await userEvent.click(await page.findByRole('option', { name: 'codex · 1' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Activity' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Activity' }));
    await userEvent.click(await page.findByRole('option', { name: 'Idle this week' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(
      await canvas.findByRole('heading', { name: 'No agent matches these filters' }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Show every agent' }));
    await expect(canvas.getByRole('button', { name: /^Reviewer/ })).toBeVisible();
  },
};

const none = list({ agents: ok(AGENTS_NONE) });
export const NoAgentsYet: Story = {
  name: 'No agents yet',
  render: none.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No agents yet' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Open Runs' }));
    await expect(none.props.onOpenRuns).toHaveBeenCalledTimes(1);
  },
};

const noneDark = list({ agents: ok(AGENTS_NONE) });
export const NoAgentsYetDark: Story = {
  name: 'No agents yet, dark',
  globals: { colorScheme: 'dark' },
  render: noneDark.render,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('heading', { name: 'No agents yet' }),
    ).toBeVisible();
  },
};

const reviewer = agent();
export const AnAgent: Story = {
  name: 'An agent',
  render: reviewer.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('list', { name: 'Recent runs' })).toBeVisible();
    await expect(canvas.getByText('≈ $0.71')).toBeVisible();
    await expect(canvas.getByText('Est. cost, last 7 days')).toBeVisible();
    await expect(canvas.getByText('codex · gpt-5-codex')).toBeVisible();
    await expect(canvas.getByText('memory.recall')).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: 'Instructions' }));
    await expect(canvas.getByLabelText('Reviewer instructions')).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: /^Skills/ }));
    await expect(canvas.getByRole('list', { name: 'Skills' })).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: /^Recent runs/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'All in Runs' }));
    await expect(reviewer.props.onOpenRuns).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Edit instructions' }));
    await expect(reviewer.props.instructions?.onEdit).toHaveBeenCalledTimes(1);
    await expect(canvas.getByRole('textbox', { name: 'Reviewer instructions' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(reviewer.props.instructions?.onCancelEdit).toHaveBeenCalledTimes(1);
  },
};

const reviewerWithoutCosts = agent({
  access: 'viewer',
  agent: {
    ...REVIEWER,
    metrics: REVIEWER.metrics.slice(0, 2),
    rounds: REVIEWER.rounds.map((round) => ({ ...round, costCents: undefined })),
  },
});
export const AnAgentWithoutCosts: Story = {
  name: 'An agent without costs, as a person who is no Admin sees it',
  render: reviewerWithoutCosts.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('list', { name: 'Recent runs' })).toBeVisible();
    await expect(canvas.queryByText(/cost/i)).toBeNull();
    await expect(canvas.getByRole('list', { name: 'Recent runs' })).not.toHaveTextContent('$');
  },
};

const editing = agent({ edit: REVIEWER_EDIT });
export const EditInstructions: Story = {
  name: 'Edit instructions',
  globals: { colorScheme: 'dark' },
  render: editing.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const panel = within(canvas.getByRole('complementary', { name: 'Review the change' }));
    await expect(panel.getByText('+3')).toBeVisible();
    await userEvent.type(canvas.getByRole('textbox', { name: 'Reviewer instructions' }), ' ');
    await expect(editing.props.instructions?.onDraftChange).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(editing.props.instructions?.onSaveEdit).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: /Save/ })).toHaveAttribute('aria-busy', 'true'),
    );
  },
};

const editingPhone = agent({ edit: REVIEWER_EDIT, nav: storyNav({ collapsed: true }) });
/** On a phone the editor keeps the screen; the review, which cannot be closed, steps aside. */
export const EditInstructionsPhone: Story = {
  name: 'Edit instructions, phone 375',
  render: () => <div style={{ width: 375, height: 812 }}>{editingPhone.render()}</div>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const editor = canvas.getByRole('textbox', { name: 'Reviewer instructions' });
    await expect(editor.getBoundingClientRect().width).toBeGreaterThan(200);
    await expect(canvas.queryByRole('complementary', { name: 'Review the change' })).toBeNull();
  },
};

const saving = agent({ edit: REVIEWER_SAVING });
export const Saving: Story = {
  name: 'Saving, the check runs',
  render: saving.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: /Save/ })).toHaveAttribute('aria-busy', 'true');
    await expect(canvas.getByRole('button', { name: /Cancel/ })).toBeDisabled();
    await expect(canvas.getByText('checking')).toBeVisible();
  },
};

const refused = agent({ edit: REVIEWER_REFUSED });
export const Refused: Story = {
  name: 'Check refused',
  globals: { colorScheme: 'dark' },
  render: refused.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Reviewer instructions' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(
      canvas.getByText(/skill “test-coverge” not found/, { selector: 'pre *' }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Cancel/ }));
    await expect(refused.props.instructions?.onCancelEdit).toHaveBeenCalledTimes(1);
  },
};

const temporary = agent({ agent: MIGRATION_CHECKER_PAGE });
export const Temporary: Story = {
  name: 'A temporary agent',
  render: temporary.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Keep as standing agent' }));
    await expect(temporary.props.onKeep).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Retire' }));
    const dialog = within(await body(canvasElement).findByRole('alertdialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Retire agent' }));
    await expect(temporary.props.onRetire).toHaveBeenCalledWith('migration-checker');
  },
};

const retireProps = listProps();
const onRetire = fn<() => void>();
export const RetireConfirm: Story = {
  name: 'Retire, confirm',
  globals: { colorScheme: 'dark' },
  render: () => (
    <RetireFlow props={retireProps} retired={false} onRetire={onRetire} onUndo={fn<() => void>()} />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(await body(canvasElement).findByRole('alertdialog'));
    await expect(dialog.getByRole('heading', { name: 'Retire Queue load tester?' })).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Retire agent' }));
    await expect(onRetire).toHaveBeenCalledTimes(1);
    await expect(await within(canvasElement).findByText(/^6 agents/)).toBeVisible();
  },
};

const retiredProps = listProps();
const onUndoRetired = fn<() => void>();
export const Retired: Story = {
  name: 'Retired, with Undo',
  render: () => (
    <RetireFlow props={retiredProps} retired onRetire={fn<() => void>()} onUndo={onUndoRetired} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(groupOf(canvasElement, /^Retired/)).toBeVisible();
    await expect(canvas.getByText(/^6 agents · \$412\.80/)).toBeVisible();
    await userEvent.click(await body(canvasElement).findByRole('button', { name: 'Undo' }));
    await expect(onUndoRetired).toHaveBeenCalledTimes(1);
    await expect(await canvas.findByText(/^7 agents/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Retired/ })).toBeNull();
  },
};

const failing = agent({ agent: IMPLEMENTER_FAILING });
export const Failing: Story = {
  name: 'Failing lately',
  globals: { colorScheme: 'dark' },
  render: failing.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/3 of its last 4 runs in acme\/web failed/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry 3 runs from Implement' }));
    await expect(failing.props.onRetryRuns).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Open Integrations' }));
    await expect(failing.props.onOpenIntegrations).toHaveBeenCalledTimes(1);
  },
};

const intro = list({ tab: 'memory' });
export const MemoryBeforeSearch: Story = {
  name: 'Memory, before a search',
  render: intro.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Search project memory' })).toBeVisible();
    const field = canvas.getByRole('textbox', { name: 'Search memory' });
    await userEvent.type(field, '   {Enter}');
    await expect(intro.props.onSearchMemory).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.type(field, ' staging database {Enter}');
    await expect(intro.props.onSearchMemory).toHaveBeenCalledWith('staging database');
    await expect(
      await canvas.findByText('3 found for “staging database”, best first'),
    ).toBeVisible();
  },
};

const memory = list({ tab: 'memory', query: 'staging database', memory: ok(MEMORY_RESULTS) });
export const MemorySearch: Story = {
  name: 'Memory search',
  render: memory.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const entries = within(canvas.getByRole('list', { name: 'Memory entries' }));
    await expect(entries.getAllByRole('button')).toHaveLength(3);
    await expect(canvas.queryByText(/Matched on words only/)).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Load more' })).toBeNull();
    await userEvent.click(entries.getByRole('button', { name: /^The staging database/ }));
    const panel = within(canvas.getByRole('complementary', { name: 'Memory entry' }));
    await waitFor(() => expect(panel.getByText('0.032')).toBeVisible());
    await expect(panel.getByText(/payments team/)).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Close the entry' }));
    await waitFor(() =>
      expect(canvas.queryByRole('complementary', { name: 'Memory entry' })).toBeNull(),
    );
  },
};

const noMatch = list({ tab: 'memory', query: 'kafka retention', memory: ok(MEMORY_NONE) });
export const MemoryNoMatch: Story = {
  name: 'Memory, no match',
  globals: { colorScheme: 'dark' },
  render: noMatch.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('heading', { name: 'Nothing in memory matches “kafka retention”' }),
    ).toBeVisible();
    const clear = canvas.getAllByRole('button', { name: 'Clear search' }).at(-1);
    await expect(clear).toBeDefined();
    if (clear !== undefined) await userEvent.click(clear);
    await expect(noMatch.props.onQueryChange).toHaveBeenLastCalledWith('');
    await expect(noMatch.props.onClearMemory).toHaveBeenCalled();
    await expect(canvas.queryByRole('heading', { name: /Nothing in memory matches/ })).toBeNull();
  },
};

const degraded = list({ tab: 'memory', query: 'staging database', memory: ok(MEMORY_DEGRADED) });
export const MemoryDegraded: Story = {
  name: 'Memory, matched on words only',
  render: degraded.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Matched on words only/)).toBeVisible();
    await expect(canvas.queryByText(/embedding_unavailable/)).toBeNull();
  },
};

const searching = list({ tab: 'memory', query: 'staging', memory: { state: 'loading' } });
export const MemorySearching: Story = {
  name: 'Memory, searching',
  render: searching.render,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Searching memory' }),
    ).toBeVisible();
  },
};

const searchRefused = list({
  tab: 'memory',
  query: 'staging',
  memory: { state: 'loaded', result: { ok: false, error: 'You may not read this.' } },
});
export const MemorySearchRefused: Story = {
  name: 'Memory, search refused',
  globals: { colorScheme: 'dark' },
  render: searchRefused.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('heading', { name: 'Memory search didn’t answer' }),
    ).toBeVisible();
    await expect(canvas.getByText('You may not read this.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(searchRefused.props.onSearchMemory).toHaveBeenCalledWith('staging');
  },
};

const memoryViewer = list({
  tab: 'memory',
  access: 'viewer',
  query: 'staging database',
  memory: ok(MEMORY_RESULTS),
});
export const MemoryViewer: Story = {
  name: 'Memory, viewer',
  render: memoryViewer.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('list', { name: 'Memory entries' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Propose a memory' })).toBeNull();
  },
};

const propose = list({ tab: 'memory' });
export const ProposeMemory: Story = {
  name: 'Propose a memory',
  render: propose.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Propose a memory' }));
    const dialog = within(await body(canvasElement).findByRole('alertdialog'));
    await waitFor(() =>
      expect(dialog.getByText('An operator must accept it before agents read it.')).toBeVisible(),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Propose' }));
    await expect(await dialog.findByText('Write what agents should remember.')).toBeVisible();
    await expect(propose.props.onProposeMemory).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('combobox', { name: 'Project' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: 'api' }));
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'What agents should remember' }),
      'Run the api tests with --runInBand.',
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Propose' }));
    await expect(propose.props.onProposeMemory).toHaveBeenCalledWith({
      project: 'api',
      content: 'Run the api tests with --runInBand.',
    });
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

const proposeRefused = list({
  tab: 'memory',
  onProposeMemory: fn(alreadyProposed),
});
export const ProposeRefused: Story = {
  name: 'Propose a memory, refused',
  globals: { colorScheme: 'dark' },
  render: proposeRefused.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Propose a memory' }));
    const dialog = within(await body(canvasElement).findByRole('alertdialog'));
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'What agents should remember' }),
      'Staging is shared until 14:00.',
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Propose' }));
    await expect(await dialog.findByText('This memory is already proposed.')).toBeVisible();
    await expect(proposeRefused.props.onProposeMemory).toHaveBeenCalledWith({
      project: 'platform',
      content: 'Staging is shared until 14:00.',
    });
  },
};

const noProjects = list({ tab: 'memory', projects: [] });
export const ProposeNoProject: Story = {
  name: 'Memory, no project to propose in',
  render: noProjects.render,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).queryByRole('button', { name: 'Propose a memory' }),
    ).toBeNull();
  },
};

const viewer = agent({ access: 'viewer', accountName: 'Theo Grant' });
export const Viewer: Story = {
  name: 'Viewer, read only',
  globals: { colorScheme: 'dark' },
  render: viewer.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/You can read instructions and skills/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Edit instructions' })).toBeNull();
  },
};

const loading = list({ agents: { state: 'loading' } });
export const Loading: Story = {
  render: loading.render,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading agents' }),
    ).toBeVisible();
  },
};

const loadFailed = list({ agents: failed });
export const LoadFailed: Story = {
  name: 'Load failed',
  globals: { colorScheme: 'dark' },
  render: loadFailed.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Agents didn’t load' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(loadFailed.props.onRetry).toHaveBeenCalledTimes(1);
  },
};
