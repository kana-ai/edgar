import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  CHAT_ANSWERED,
  CHAT_CODE,
  CHAT_DAYS,
  CHAT_EXPIRED,
  CHAT_FINISHED,
  CHAT_FIRST_VISIT,
  CHAT_LIMIT,
  CHAT_MENTIONS,
  CHAT_OFFLINE,
  CHAT_OUTSIDE,
  CHAT_QUESTION,
  CHAT_REPLY,
  CHAT_RUN_EMPTY,
  CHAT_REPLY_FAILED,
  CHAT_SCREENSHOT,
  CHAT_STEER,
  CHAT_STEER_WAITING,
  CHAT_STOPPED,
  CHAT_STREAMING,
  CHAT_THINKING,
  CHAT_THREADS,
  CHAT_THREADS_ANSWERED,
  CHAT_THREADS_FAILED,
  CHAT_THREADS_FIRST,
  CHAT_THREADS_LIMIT,
  CHAT_THREADS_NO_MATCH,
  CHAT_THREADS_QUESTION,
  CHAT_THREADS_RETENTION,
  CHAT_THREADS_STEER,
  CHAT_THREADS_STOPPED,
  CHAT_THREADS_STREAMING,
  CHAT_TOOLS,
  CHAT_VIEWER,
  CHAT_WORKSPACE,
  CHAT_WORKSPACE_WITHOUT_COSTS,
  FOOTER_ANSWERED,
  FOOTER_FINISHED,
  FOOTER_LIMIT,
  FOOTER_MENTION,
  FOOTER_NONE,
  FOOTER_OFFLINE,
  FOOTER_QUESTION,
  FOOTER_REVIEW,
  FOOTER_RUN,
  FOOTER_SCREENSHOT,
  FOOTER_STEER,
  FOOTER_STEER_MENTION,
  FOOTER_STEER_WAITING,
  FOOTER_STREAMING,
  FOOTER_VIEWER,
  FOOTER_WORKSPACE,
  storyNav,
} from '#ui/screens/fixtures/index';
import { ChatScreen, type ChatScreenProps } from './chat-screen';
import type { ChatMessage, ChatThread, ThreadList, ThreadRow } from './types';

const threads = (value: ThreadList): ChatScreenProps['threads'] => ({
  state: 'loaded',
  result: { ok: true, value },
});
const thread = (value: ChatThread): ChatScreenProps['thread'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** Keeps the thread search in the story, as the app's router would. */
const Stateful = (args: ChatScreenProps) => {
  const [query, setQuery] = useState(args.query);
  return (
    <ChatScreen
      {...args}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        args.onQueryChange(next);
      }}
    />
  );
};

/** A recorded handler; the screen only calls it, so it returns nothing. */
const spy = (name: string) => fn<(...args: unknown[]) => void>().mockName(name);

/** The rows of the # picker, in both of its groups. */
const mentionRows = (canvasElement: HTMLElement): HTMLElement[] =>
  ['Tickets', 'Runs'].flatMap((name) =>
    within(canvasElement)
      .queryAllByRole('list', { name })
      .flatMap((list: HTMLElement) => within(list).queryAllByRole('button')),
  );

const actions = (): ChatScreenProps['actions'] => ({
  onOpenThread: spy('onOpenThread'),
  onOpenRun: spy('onOpenRun'),
  onOpenTicket: spy('onOpenTicket'),
  onSend: spy('onSend'),
  onStop: spy('onStop'),
  onRetry: spy('onRetry'),
  onAnswer: spy('onAnswer'),
  onDecideOutside: spy('onDecideOutside'),
  onCopy: spy('onCopy'),
  onAttach: spy('onAttach'),
  onRerun: spy('onRerun'),
  onAskInWorkspace: spy('onAskInWorkspace'),
  onOpenUsage: spy('onOpenUsage'),
  onRaiseLimit: spy('onRaiseLimit'),
  onRetryLoad: spy('onRetryLoad'),
  onReconnect: spy('onReconnect'),
  onJumpToLatest: spy('onJumpToLatest'),
});

const meta = {
  title: 'Screens/Chat',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  /* The board's frames are 1440 wide; below 1000 the thread list folds. */
  decorators: [
    (Story) => (
      <div style={{ minWidth: 1440 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    threads: threads(CHAT_THREADS),
    selected: 'workspace',
    query: '',
    onQueryChange: spy('onQueryChange'),
    thread: thread(CHAT_WORKSPACE),
    footer: FOOTER_WORKSPACE,
    mentions: CHAT_MENTIONS,
    canAct: true,
    actions: actions(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Puts the caret at the end of the composer, as the focused frames draw it. */
const focusComposer = async (canvasElement: HTMLElement) => {
  const field = within(canvasElement).getByRole('textbox', { name: 'Message' });
  await userEvent.click(field);
  await userEvent.keyboard('{End}');
  return field;
};

export const Light: Story = {
  name: 'Light',
  args: { actions: actions() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/This thread, est\./)).toBeVisible();
    await expect(canvas.getAllByText('$16.77', { selector: 'b' })).toHaveLength(2);
    await userEvent.click(canvas.getByRole('button', { name: /Read 3 runs and the usage ledger/ }));
    await expect(canvas.getByText('runs/R-2483')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Read 3 runs and the usage ledger/ }));
    await expect(canvas.queryByText('runs/R-2483')).toBeNull();
    const field = canvas.getByRole('textbox', { name: 'Message' });
    await userEvent.type(field, 'What did PLAT-409 cost?');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(args.actions.onSend).toHaveBeenCalledWith('What did PLAT-409 cost?');
    await expect(field).toHaveValue('');
    await userEvent.click(document.body);
  },
};

export const WithoutCosts: Story = {
  name: 'Without costs, as a person who is no Admin sees them',
  args: { thread: thread(CHAT_WORKSPACE_WITHOUT_COSTS), canAct: true, actions: actions() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Is anything waiting on me?')).toBeVisible();
    await expect(canvas.queryByText(/This thread/)).toBeNull();
    const replies = canvas
      .getAllByRole('article')
      .filter((reply) => reply.getAttribute('aria-label') === 'EDGAR');
    await expect(replies.length).toBeGreaterThan(0);
  },
};

export const WorkspaceDark: Story = {
  name: 'Workspace thread, dark',
  globals: { colorScheme: 'dark' },
  args: { actions: actions() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.keyboard('jj');
    const row = canvas.getByRole('button', { name: /Add an audit log export/ });
    await waitFor(() => expect(row).toHaveFocus());
    await userEvent.keyboard('k');
    await expect(canvas.getByRole('button', { name: /^Workspace/ })).toHaveFocus();
    await userEvent.keyboard('j');
    await userEvent.keyboard('{Enter}');
    await expect(args.actions.onOpenThread).toHaveBeenCalledWith('PLAT-409');
  },
};

export const FirstVisit: Story = {
  name: 'First visit',
  args: {
    threads: threads(CHAT_THREADS_FIRST),
    thread: thread(CHAT_FIRST_VISIT),
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Each run gets a thread when it starts.')).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Why did the last run of API-29 fail?' }),
    );
    await expect(args.actions.onSend).toHaveBeenCalledWith('Why did the last run of API-29 fail?');
    await focusComposer(canvasElement);
  },
};

export const ReplyStreaming: Story = {
  name: 'Reply streaming',
  globals: { colorScheme: 'dark' },
  args: {
    threads: threads(CHAT_THREADS_STREAMING),
    thread: thread(CHAT_STREAMING),
    footer: FOOTER_STREAMING,
    streaming: true,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('writing')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(args.actions.onStop).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: /^Stop\b/ }));
    await expect(args.actions.onStop).toHaveBeenCalledTimes(2);
    await focusComposer(canvasElement);
  },
};

export const SteeringALiveRun: Story = {
  name: 'Steering a live run',
  args: {
    threads: threads(CHAT_THREADS_STEER),
    selected: 'PLAT-409',
    thread: thread(CHAT_STEER),
    footer: FOOTER_STEER,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Read by the agent at 09:31, during Implement')).toBeVisible();
    const field = canvas.getByRole('textbox', { name: 'Message' });
    await userEvent.type(field, 'Sort the rows by time');
    await userEvent.click(canvas.getByRole('button', { name: 'Send' }));
    await expect(args.actions.onSend).toHaveBeenCalledWith('Sort the rows by time');
    await expect(field).toHaveValue('');
    await userEvent.click(canvas.getByRole('button', { name: 'Open run' }));
    await expect(args.actions.onOpenRun).toHaveBeenCalledWith('R-2488');
    await userEvent.click(document.body);
  },
};

export const SteerWaiting: Story = {
  name: 'Steer waiting for a command',
  globals: { colorScheme: 'dark' },
  args: {
    threads: threads(CHAT_THREADS_STEER),
    selected: 'PLAT-409',
    thread: thread(CHAT_STEER_WAITING),
    footer: FOOTER_STEER_WAITING,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('Sent 09:28 · read when the unit tests finish, still in this turn'),
    ).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /Running the unit tests/ })).toBeNull();
  },
};

export const AgentAsks: Story = {
  name: 'The agent asks in the thread',
  args: {
    threads: threads(CHAT_THREADS_QUESTION),
    selected: 'PLAT-418',
    thread: thread(CHAT_QUESTION),
    footer: FOOTER_QUESTION,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.keyboard('2');
    await expect(canvas.getByRole('button', { name: /Send staging-us-1/ })).toBeVisible();
    await userEvent.keyboard('1');
    await expect(canvas.getByRole('radio', { name: /staging-eu-2/ })).toBeChecked();
    await userEvent.keyboard('{Enter}');
    await expect(args.actions.onAnswer).toHaveBeenCalledWith('staging-eu-2');
    await userEvent.click(canvas.getByRole('button', { name: /Send staging-eu-2/ }));
    await expect(args.actions.onAnswer).toHaveBeenCalledTimes(2);
    await userEvent.click(document.body);
  },
};

export const Answered: Story = {
  name: 'Answered in the thread',
  globals: { colorScheme: 'dark' },
  args: {
    waitingCount: 3,
    threads: threads(CHAT_THREADS_ANSWERED),
    selected: 'PLAT-418',
    thread: thread(CHAT_ANSWERED),
    footer: FOOTER_ANSWERED,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('answered by you, just now');
    await expect(canvas.queryByRole('radiogroup')).toBeNull();
  },
};

export const FinishedReadOnly: Story = {
  name: 'Finished run, read-only',
  args: {
    selected: 'WEB-77',
    thread: thread(CHAT_FINISHED),
    footer: FOOTER_FINISHED,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('textbox', { name: 'Message' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Re-run with a note' }));
    await expect(args.actions.onRerun).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Ask in Workspace' }));
    await expect(args.actions.onAskInWorkspace).toHaveBeenCalledOnce();
    await userEvent.click(document.body);
  },
};

export const ToolCallsExpanded: Story = {
  name: 'Tool calls expanded',
  globals: { colorScheme: 'dark' },
  args: { selected: 'PLAT-409', thread: thread(CHAT_TOOLS), footer: FOOTER_REVIEW },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('pnpm test audit')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Read 6 files/, expanded: true }));
    const folded = canvas.getByRole('button', { name: /Read 6 files · Ran the unit tests/ });
    await expect(folded).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.queryByText('pnpm test audit')).toBeNull();
    await userEvent.click(folded);
    await expect(canvas.getByText('src/audit/types.ts')).toBeVisible();
    /* The reader was at the newest message, so the log stays there as the call opens. */
    const log = canvas.getByRole('log', { name: 'Messages' }).parentElement;
    if (log === null) throw new Error('the message log has no scroller');
    await waitFor(() =>
      expect(log.scrollHeight - log.scrollTop - log.clientHeight).toBeLessThan(4),
    );
    await userEvent.click(document.body);
  },
};

export const LongReplyWithCode: Story = {
  name: 'Long reply with code',
  args: {
    selected: 'PLAT-409',
    thread: thread(CHAT_CODE),
    footer: FOOTER_RUN,
    newBelow: 2,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy' }));
    await expect(args.actions.onCopy).toHaveBeenCalledWith(
      expect.stringContaining('export async function exportLog'),
    );
    const log = canvas.getByRole('log', { name: 'Messages' }).parentElement;
    if (log === null) throw new Error('the message log has no scroller');
    await expect(log.scrollTop).toBe(0);
    await userEvent.click(canvas.getByRole('button', { name: /Jump to latest/ }));
    await expect(args.actions.onJumpToLatest).toHaveBeenCalledOnce();
    await expect(log.scrollTop).toBeGreaterThan(0);
    /* Back to where the frame is drawn: scrolled up, with the pill still counting. */
    log.scrollTop = 0;
    await userEvent.click(document.body);
  },
};

/** The composer's input box and the # menu, as the screen lays them out. */
const menuAndInput = (canvasElement: HTMLElement) => {
  const menu = canvasElement.querySelector('[data-mention-menu]');
  const input = canvasElement.querySelector('[data-composer-input]');
  if (menu === null || input === null)
    throw new Error('the # menu or the composer input is missing');
  return { menu: menu.getBoundingClientRect(), input: input.getBoundingClientRect() };
};

/** The # menu spans the composer's input exactly, edge to edge. */
const expectMenuOnInput = async (canvasElement: HTMLElement) => {
  const { menu, input } = menuAndInput(canvasElement);
  await expect(Math.abs(menu.width - input.width)).toBeLessThan(0.5);
  await expect(Math.abs(menu.left - input.left)).toBeLessThan(0.5);
  await expect(Math.abs(menu.right - input.right)).toBeLessThan(0.5);
};

/** The coloured parts the composer draws under its text. */
const tokens = (canvasElement: HTMLElement, look: string): string[] =>
  [...canvasElement.querySelectorAll(`[data-draft-mirror] span.${look}`)].map(
    (part) => part.textContent,
  );

export const Mention: Story = {
  name: 'Mention a ticket or run',
  globals: { colorScheme: 'dark' },
  args: { footer: FOOTER_MENTION, actions: actions() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = await focusComposer(canvasElement);
    const tickets = () => within(canvas.getByRole('list', { name: 'Tickets' }));
    await expect(mentionRows(canvasElement)).toHaveLength(7);
    await expectMenuOnInput(canvasElement);
    await userEvent.keyboard('{ArrowDown}');
    await expect(tickets().getByRole('button', { name: /PLAT-418 Move sessions/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(canvas.getByText(/^PLAT-418 Move sessions.*, 2 of 7$/)).toBeInTheDocument();
    await userEvent.keyboard('{ArrowUp}{Escape}');
    await expect(mentionRows(canvasElement)).toHaveLength(0);
    await userEvent.keyboard('0');
    await expect(mentionRows(canvasElement)).toHaveLength(5);
    await userEvent.keyboard('{Enter}');
    await expect(field).toHaveValue('Compare the cost of #PLAT-409 ');
    await expect(tokens(canvasElement, 'bg-run-soft')).toEqual(['#PLAT-409']);
    await userEvent.keyboard('and R-2488');
    await expect(tokens(canvasElement, 'text-run')).toEqual(['#PLAT-409', 'R-2488']);
    await userEvent.keyboard('{Backspace>11/}');
    await expect(field).toHaveValue('Compare the cost of #PLAT-409');
    await userEvent.keyboard('{Backspace}');
    await expect(field).toHaveValue('Compare the cost of ');
    await expect(tokens(canvasElement, 'bg-run-soft')).toEqual([]);
    await userEvent.clear(field);
    await userEvent.type(field, 'Compare the cost of #PLAT-4');
    await userEvent.click(
      within(canvas.getByRole('list', { name: 'Runs' })).getByRole('button', { name: /R-2488/ }),
    );
    await expect(field).toHaveValue('Compare the cost of #R-2488 ');
    await expect(field).toHaveFocus();
    await userEvent.clear(field);
    await userEvent.type(field, 'Compare the cost of #PLAT-4');
    await expectMenuOnInput(canvasElement);
    await expect(tickets().getByRole('button', { name: /PLAT-409 Add an audit/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  },
};

export const MentionNarrow: Story = {
  name: 'Mention in a narrow window, 760',
  decorators: [
    (Story) => (
      <div style={{ width: 760 }}>
        <Story />
      </div>
    ),
  ],
  args: { footer: FOOTER_MENTION, actions: actions() },
  play: async ({ canvasElement }) => {
    await focusComposer(canvasElement);
    await waitFor(() => expect(mentionRows(canvasElement)).toHaveLength(7));
    await expectMenuOnInput(canvasElement);
  },
};

export const MentionUnderARunLine: Story = {
  name: 'Mention under the run line',
  args: {
    threads: threads(CHAT_THREADS_STEER),
    selected: 'PLAT-409',
    thread: thread(CHAT_STEER),
    footer: FOOTER_STEER_MENTION,
    actions: actions(),
  },
  play: async ({ canvasElement }) => {
    await focusComposer(canvasElement);
    await expect(mentionRows(canvasElement)).toHaveLength(7);
    await expectMenuOnInput(canvasElement);
  },
};

export const ScreenshotSending: Story = {
  name: 'Screenshot sending',
  args: { thread: thread(CHAT_SCREENSHOT), footer: FOOTER_SCREENSHOT, actions: actions() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('progressbar', { name: 'Upload' })).toHaveValue(0.64);
    await userEvent.click(canvas.getByRole('button', { name: 'Attach a screenshot' }));
    await expect(args.actions.onAttach).toHaveBeenCalledOnce();
    const thumbnail = canvas.getByRole('button', { name: /^Open Screenshot: a date picker/ });
    await expect(thumbnail.getBoundingClientRect().width).toBe(240);
    await userEvent.click(thumbnail);
    const viewer = await within(document.body).findByRole('dialog');
    const link = within(viewer).getByRole('link', { name: 'Open in a new tab' });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link.getAttribute('href')).toMatch(/^data:image\/svg\+xml/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());
    await userEvent.click(document.body);
  },
};

export const ReplyFailed: Story = {
  name: 'Reply failed',
  globals: { colorScheme: 'dark' },
  args: {
    threads: threads(CHAT_THREADS_FAILED),
    thread: thread(CHAT_REPLY_FAILED),
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.actions.onRetry).toHaveBeenCalledWith('a3');
    await userEvent.click(document.body);
  },
};

export const ConnectionLost: Story = {
  name: 'Connection lost mid-reply',
  args: {
    selected: 'PLAT-409',
    thread: thread(CHAT_OFFLINE),
    footer: FOOTER_OFFLINE,
    connectionLost: true,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Connection lost.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry now' }));
    await expect(args.actions.onReconnect).toHaveBeenCalledOnce();
    const field = await focusComposer(canvasElement);
    await expect(field).toHaveValue('And include who deleted each one');
    await expect(canvas.getByRole('button', { name: 'Send' })).toBeDisabled();
  },
};

export const BudgetReached: Story = {
  name: 'Budget reached',
  globals: { colorScheme: 'dark' },
  args: {
    threads: threads(CHAT_THREADS_LIMIT),
    thread: thread(CHAT_LIMIT),
    footer: FOOTER_LIMIT,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Message' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Open Usage' }));
    await expect(args.actions.onOpenUsage).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Raise the limit' }));
    await expect(args.actions.onRaiseLimit).toHaveBeenCalledOnce();
    await userEvent.click(document.body);
  },
};

export const ViewerReadOnly: Story = {
  name: 'Viewer, read only',
  args: {
    waitingCount: 0,
    accountName: 'Theo Grant',
    canAct: false,
    selected: 'PLAT-409',
    thread: thread(CHAT_VIEWER),
    footer: FOOTER_VIEWER,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Theo Grant')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Message' })).toBeNull();
    await expect(canvas.getByText(/Sam Ortiz and Lena Roy have it/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Ask in Workspace' }));
    await expect(args.actions.onAskInWorkspace).toHaveBeenCalledOnce();
    await userEvent.click(document.body);
  },
};

export const OutsideTheTeam: Story = {
  name: 'Message from outside the team',
  globals: { colorScheme: 'dark' },
  args: {
    selected: 'PLAT-409',
    thread: thread(CHAT_OUTSIDE),
    footer: FOOTER_REVIEW,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Outside the team')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(args.actions.onDecideOutside).toHaveBeenCalledWith('out');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(args.actions.onDecideOutside).toHaveBeenLastCalledWith('in');
    await userEvent.click(canvas.getByRole('button', { name: /Keep it out/ }));
    await expect(args.actions.onDecideOutside).toHaveBeenLastCalledWith('out');
    await userEvent.click(canvas.getByRole('button', { name: /Let it in/ }));
    await expect(args.actions.onDecideOutside).toHaveBeenLastCalledWith('in');
    await userEvent.click(document.body);
  },
};

export const SearchNoMatch: Story = {
  name: 'Thread search, no match',
  args: { threads: threads(CHAT_THREADS_NO_MATCH), query: 'rate limiter' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('heading', { name: 'No threads match “rate limiter”' }),
    ).toBeVisible();
    const [, clear] = canvas.getAllByRole('button', { name: 'Clear search' });
    if (clear === undefined) throw new Error('the empty state has no Clear search');
    await userEvent.click(clear);
    await expect(args.onQueryChange).toHaveBeenCalledWith('');
    const search = canvas.getByRole('textbox', { name: 'Search threads' });
    await expect(search).toHaveValue('');
    await userEvent.keyboard('/');
    await expect(search).toHaveFocus();
    await userEvent.keyboard('rate limiter');
    await expect(
      canvas.getByRole('heading', { name: 'No threads match “rate limiter”' }),
    ).toBeVisible();
    await userEvent.click(document.body);
  },
};

export const Loading: Story = {
  globals: { colorScheme: 'dark' },
  args: {
    threads: { state: 'loading' },
    thread: { state: 'loading' },
    selected: 'PLAT-409',
    footer: FOOTER_RUN,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status', { name: 'Loading threads' })).toBeVisible();
    await expect(canvas.getByRole('status', { name: 'Loading messages' })).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  },
};

export const PastRetention: Story = {
  name: 'Past retention',
  args: {
    threads: threads(CHAT_THREADS_RETENTION),
    selected: 'PLAT-301',
    thread: thread(CHAT_EXPIRED),
    footer: FOOTER_NONE,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Open run' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Open PLAT-301' }));
    await expect(args.actions.onOpenTicket).toHaveBeenCalledWith('PLAT-301');
    await userEvent.click(document.body);
  },
};

export const ThreadDidntLoad: Story = {
  name: 'Thread didn’t load',
  globals: { colorScheme: 'dark' },
  args: {
    selected: 'PLAT-409',
    thread: { state: 'loaded', result: { ok: false, error: 'unavailable' } },
    footer: FOOTER_NONE,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.actions.onRetryLoad).toHaveBeenCalledOnce();
    await userEvent.click(document.body);
  },
};

export const NarrowWindow: Story = {
  name: 'Narrow window, 1180',
  decorators: [
    (Story) => (
      <div style={{ width: 1180 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    threads: threads(CHAT_THREADS_STEER),
    selected: 'PLAT-409',
    thread: thread(CHAT_STEER),
    footer: FOOTER_STEER,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const show = await waitFor(() => canvas.getByRole('button', { name: 'Show threads' }));
    await expect(canvas.queryByRole('textbox', { name: 'Search threads' })).toBeNull();
    await userEvent.click(show);
    await expect(canvas.getByRole('textbox', { name: 'Search threads' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Fix the flaky checkout test/ }));
    await expect(args.actions.onOpenThread).toHaveBeenCalledWith('PLAT-412');
    await expect(canvas.queryByRole('textbox', { name: 'Search threads' })).toBeNull();
    await userEvent.click(document.body);
  },
};

export const ReplyStopped: Story = {
  name: 'Reply stopped',
  globals: { colorScheme: 'dark' },
  args: { threads: threads(CHAT_THREADS_STOPPED), thread: thread(CHAT_STOPPED) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Stopped by you at 09:45.')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Stop\b/ })).toBeNull();
  },
};

export const Days: Story = {
  name: 'Days in the list and the thread',
  args: { thread: thread(CHAT_DAYS), actions: actions() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const days = canvas
      .getAllByRole('list')
      .flatMap((list) => list.getAttribute('aria-label') ?? []);
    await expect(days).toEqual(['Today', 'Yesterday', 'Tuesday']);
    const [first] = within(canvas.getByRole('region', { name: 'Threads' })).getAllByRole('button', {
      name: /Workspace|Add an audit/,
    });
    await expect(first).toHaveAccessibleName(/^Workspace/);
    const log = within(canvas.getByRole('log', { name: 'Messages' }));
    await expect(log.getAllByText(/^(Yesterday|Today)$/).map((day) => day.textContent)).toEqual([
      'Yesterday',
      'Today',
    ]);
  },
};

/** Chat as the app runs it: a sent question shows at once with Edgar thinking, and the answer replaces the thinking line when it arrives. */
const Live = (args: ChatScreenProps) => {
  const [messages, setMessages] = useState<readonly ChatMessage[]>(
    CHAT_THINKING.kind === 'workspace' ? CHAT_THINKING.messages.slice(0, -2) : [],
  );
  const send = (text: string) => {
    args.actions.onSend(text);
    const id = `live-${messages.length}`;
    const question: ChatMessage = { kind: 'mine', id, text, time: '09:44' };
    setMessages((now) => [
      ...now,
      { ...question, receipt: { kind: 'sending', text: 'Sending' } },
      { kind: 'agent', id: `${id}:answer`, name: 'EDGAR', meta: '', state: 'working', blocks: [] },
    ]);
    setTimeout(() => {
      setMessages((now) => [
        ...now.slice(0, -2),
        question,
        { kind: 'agent', id: `${id}:answer`, name: 'EDGAR', meta: '$0.02', blocks: CHAT_REPLY },
      ]);
    }, 1200);
  };
  return (
    <Stateful
      {...args}
      thread={thread({
        kind: 'workspace',
        spend: 'This thread today **$0.40**',
        messages,
        examples: [],
      })}
      actions={{ ...args.actions, onSend: send }}
    />
  );
};

export const Thinking: Story = {
  name: 'Edgar thinking',
  args: { thread: thread(CHAT_THINKING), actions: actions() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Thinking');
    await expect(canvas.getByRole('article', { name: 'EDGAR' })).toBeVisible();
  },
};

export const ThinkingDark: Story = {
  name: 'Edgar thinking, dark',
  globals: { colorScheme: 'dark' },
  args: { thread: thread(CHAT_THINKING) },
};

export const SendThenReply: Story = {
  name: 'Send, think, then the reply',
  render: (args) => <Live {...args} />,
  args: { actions: actions() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole('textbox', { name: 'Message' });
    await userEvent.type(field, 'Which runs cost the most today?');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(args.actions.onSend).toHaveBeenCalledWith('Which runs cost the most today?');
    const log = within(canvas.getByRole('log', { name: 'Messages' }));
    await expect(log.getByText('Which runs cost the most today?', { selector: 'p' })).toBeVisible();
    await expect(log.getByText('Sending')).toBeVisible();
    await expect(log.getByRole('status')).toHaveTextContent('Thinking');
    await waitFor(() => expect(log.getByText(/top three by cost are/)).toBeVisible(), {
      timeout: 4000,
    });
    await expect(log.queryByRole('status')).toBeNull();
    await expect(log.queryByText('Sending')).toBeNull();
    await expect(log.getByRole('button', { name: /Read the usage ledger/ })).toBeVisible();
    await userEvent.click(document.body);
  },
};

export const RunNothingAsked: Story = {
  name: 'Run thread, nothing asked yet',
  globals: { colorScheme: 'dark' },
  args: {
    threads: threads(CHAT_THREADS_STEER),
    selected: 'PLAT-409',
    thread: thread(CHAT_RUN_EMPTY),
    footer: FOOTER_STEER,
    actions: actions(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Ask about this run' })).toBeVisible();
    const thread = canvas.getByRole('region', { name: 'Thread' });
    await expect(thread.querySelectorAll('header')).toHaveLength(1);
    await expect(within(thread).queryByText('R-2488')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'What is it waiting for?' }));
    await expect(args.actions.onSend).toHaveBeenCalledWith('What is it waiting for?');
    await userEvent.click(document.body);
  },
};

/** Ten finished run threads that moved on one day. */
const manyRows = (label: string): readonly ThreadRow[] =>
  Array.from({ length: 10 }, (_unused, i) => ({
    ticket: `${label.slice(0, 3).toUpperCase()}-${i + 1}`,
    run: `R-${label}-${i + 1}`,
    state: 'succeeded',
    title: `Thread ${i + 1} of ${label}`,
    line: 'Merged',
    time: '09:00',
  }));

/** More run threads than a page: one page under their days, and the pager under the list. */
export const ManyThreads: Story = {
  name: 'Many threads',
  args: {
    threads: threads({
      ...CHAT_THREADS,
      days: ['Today', 'Yesterday', 'Mon', 'Sun', 'Sat', 'Fri'].map((label) => ({
        label,
        rows: manyRows(label),
      })),
    }),
    actions: actions(),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('1–10 of 60 threads')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Next page' }));
    await expect(canvas.getByText('11–20 of 60 threads')).toBeVisible();
    await expect(canvas.queryByRole('list', { name: 'Today' })).toBeNull();
  },
};
