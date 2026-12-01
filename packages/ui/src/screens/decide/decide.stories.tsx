import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  DEPLOY_GATE,
  DEPLOY_HAPPENED,
  go,
  MERGE_DONE_HAPPENED,
  MERGE_DONE_RESULT,
  MERGE_GATE,
  MERGE_HAPPENED,
  PAYMENTS_MERGED_RUN,
  PAYMENTS_RUN,
  PAYMENTS_SECRET_RUN,
  QUESTION_RUN,
  QUESTION_RUN_ANSWERED,
  RELEASE_RUN,
  SECRET_GATE,
  SECRET_HAPPENED,
  STAGING_QUESTION,
  STUCK_QUESTION,
  storyNav,
} from '#ui/screens/fixtures/index';
import type { RunPage } from '#ui/screens/run/index';
import { RunScreen, type RunScreenProps } from '#ui/screens/run/index';
import type { Happened } from '#ui/screens/summary/index';
import { AnswerScreen, type AnswerScreenProps } from './answer-screen';
import { AnswerSkeleton } from './answer-skeleton';
import { ApprovalPanel, type ApprovalPanelProps } from './approval-panel';
import type { Gate, GateResult } from './types';

type ApprovalStoryProps = {
  page: RunPage;
  /** The gate's row, marked on the timeline. */
  step: string;
  gate: Gate;
  result?: GateResult | undefined;
  happened: readonly Happened[];
  onApprove: ApprovalPanelProps['onApprove'];
  onDeny: ApprovalPanelProps['onDeny'];
};

/** The run page with the approval in its side panel, as the app shows a gate. */
const Approval = ({ page, step, ...panel }: ApprovalStoryProps) => {
  const [open, setOpen] = useState(true);
  return (
    <RunScreen
      nav={storyNav()}
      waitingCount={4}
      accountName="Ada Park"
      run={{ state: 'loaded', result: { ok: true, value: page } }}
      initialStep={step}
      side={
        open ? (
          <ApprovalPanel
            {...panel}
            onClose={() => {
              setOpen(false);
            }}
          />
        ) : undefined
      }
      onStop={() => ({ ok: true })}
      onRerun={() => ({ ok: true })}
      onRetry={fn<RunScreenProps['onRetry']>()}
      onResume={fn<RunScreenProps['onResume']>()}
      onShare={fn<RunScreenProps['onShare']>()}
      onCancel={fn<RunScreenProps['onCancel']>()}
      onHistory={fn<RunScreenProps['onHistory']>()}
      onStepAction={fn<RunScreenProps['onStepAction']>()}
      onCopy={fn<RunScreenProps['onCopy']>()}
      onDownloadTranscript={fn<RunScreenProps['onDownloadTranscript']>()}
      onReload={fn<RunScreenProps['onReload']>()}
    />
  );
};

const meta = {
  title: 'Screens/Decide',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const answerArgs = (): AnswerScreenProps => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  question: STAGING_QUESTION,
  summary: QUESTION_RUN,
  onAnswer: fn(() => ({ ok: true, value: null }) as const),
  onLater: fn<AnswerScreenProps['onLater']>(),
  onPrevious: fn<AnswerScreenProps['onPrevious']>(),
  onNext: fn<AnswerScreenProps['onNext']>(),
  onOpenRun: fn(() => {
    go('/runs/R-2489');
  }),
});

const mergeArgs = (): ApprovalStoryProps => ({
  page: PAYMENTS_RUN,
  step: 'stage-6',
  gate: MERGE_GATE,
  happened: MERGE_HAPPENED,
  onApprove: fn(() => ({ ok: true, value: null }) as const),
  onDeny: fn<ApprovalStoryProps['onDeny']>(),
});

/** Fresh spies per story; the play reads them from `props`. */
const answer = (over: Partial<AnswerScreenProps> = {}) => {
  const props: AnswerScreenProps = { ...answerArgs(), ...over };
  return { props, render: () => <AnswerScreen {...props} /> };
};

const approval = (over: Partial<ApprovalStoryProps> = {}) => {
  const props: ApprovalStoryProps = { ...mergeArgs(), ...over };
  return { props, render: () => <Approval {...props} /> };
};

const ask = answer();
const askDark = answer();
const askPhone = answer({ nav: storyNav({ collapsed: true }) });
const stuck = answer({ question: STUCK_QUESTION });
const sending = answer({ onAnswer: fn(() => new Promise<never>(() => {})) });
const done = answer({ waitingCount: 3, summary: QUESTION_RUN_ANSWERED, answered: 'staging-eu-2' });
const refused = answer({
  onAnswer: fn(
    () => ({ ok: false, error: 'The run has stopped, so it no longer takes answers' }) as const,
  ),
});
const last = answer({
  summary: QUESTION_RUN_ANSWERED,
  answered: 'staging-eu-2',
  question: { ...STAGING_QUESTION, position: { index: 3, total: 3 } },
});
const merge = approval();
const merging = approval({ onApprove: fn(() => new Promise<never>(() => {})) });
const merged = approval({
  page: PAYMENTS_MERGED_RUN,
  result: MERGE_DONE_RESULT,
  happened: MERGE_DONE_HAPPENED,
});
const deny = approval();
const deploy = approval({
  page: RELEASE_RUN,
  step: 'stage-4',
  gate: DEPLOY_GATE,
  happened: DEPLOY_HAPPENED,
});
const secret = approval({
  page: PAYMENTS_SECRET_RUN,
  step: 'stage-5',
  gate: SECRET_GATE,
  happened: SECRET_HAPPENED,
});

export const AnswerAQuestion: Story = {
  name: 'Answer a question',
  render: ask.render,
  play: async ({ canvasElement }) => {
    const args = ask.props;
    const canvas = within(canvasElement);
    const pick = (name: string) => canvas.getByRole('radio', { name: new RegExp(name) });
    await expect(pick('staging-eu-2')).toHaveAttribute('aria-checked', 'true');
    await expect(canvas.getByRole('list', { name: 'For and against staging-eu-2' })).toBeVisible();
    for (const [index, radio] of canvas.getAllByRole('radio').entries()) {
      const key = String(index + 1);
      await expect(radio.closest('label')?.querySelector('kbd')).toHaveTextContent(key);
      await userEvent.keyboard(key);
      await expect(radio).toHaveAttribute('aria-checked', 'true');
    }
    await userEvent.keyboard('2');
    await expect(pick('staging-us-1')).toHaveAttribute('aria-checked', 'true');
    await expect(canvas.queryByRole('list', { name: /For and against/ })).toBeNull();
    await userEvent.keyboard('1');
    await expect(pick('staging-eu-2')).toHaveAttribute('aria-checked', 'true');
    /* Arrow keys move the pick inside the group, as the kit's radio list does. */
    pick('staging-eu-2').focus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(pick('staging-us-1')).toHaveAttribute('aria-checked', 'true');
    await expect(pick('staging-us-1')).toHaveFocus();
    await userEvent.keyboard('l');
    await expect(args.onLater).toHaveBeenCalledOnce();
    await userEvent.keyboard('j');
    await expect(args.onNext).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Enter}');
    await expect(args.onAnswer).toHaveBeenCalledWith({ kind: 'option', id: 'staging-us-1' });
    await expect(await canvas.findByText(/The run is working again/)).toBeVisible();
  },
};

export const AnswerDark: Story = {
  name: 'Answer, dark',
  globals: { colorScheme: 'dark' },
  render: askDark.render,
};

/** On a phone the question keeps the screen; the run's summary, which cannot be closed here, steps aside. */
export const AnswerPhone: Story = {
  name: 'Answer, phone 375',
  render: () => <div style={{ width: 375, height: 812 }}>{askPhone.render()}</div>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const option = canvas.getByRole('radio', { name: /staging-eu-2/ }).closest('label');
    await expect(option?.getBoundingClientRect().width).toBeGreaterThan(200);
    await expect(canvas.queryByRole('complementary', { name: 'Run details' })).toBeNull();
  },
};

/** A stuck run asks one short question; why it is stuck reads under it, and the check's log keeps its lines whole in a well that scrolls. */
export const StuckWithALog: Story = {
  name: 'Stuck, with a check log',
  render: stuck.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('heading', { name: 'Should I try one more round, or stop?' }),
    ).toBeVisible();
    await expect(canvas.getByText(/My change failed the same way twice in a row/)).toBeVisible();
    const log = canvas.getByLabelText('The last lines of root-tests');
    await expect(within(log).getByText(/cannot find -lstore_index/)).toBeInTheDocument();
    await expect(canvas.queryByText(/```/)).toBeNull();
  },
};

export const OwnAnswerSending: Story = {
  name: 'Answer with an instruction, sending',
  /* onAnswer never settles, so the story holds the sending state. */
  render: sending.render,
  play: async ({ canvasElement }) => {
    const args = sending.props;
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Instruction' }),
      'Take a snapshot first',
    );
    await expect(canvas.getByRole('radio', { name: /staging-eu-2/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await userEvent.click(canvas.getByRole('button', { name: /Send/ }));
    await expect(args.onAnswer).toHaveBeenCalledWith({
      kind: 'option',
      id: 'staging-eu-2',
      text: 'Take a snapshot first',
    });
    await expect(canvas.getByRole('button', { name: /Send/ })).toHaveAttribute('aria-busy', 'true');
  },
};

export const Answered: Story = {
  globals: { colorScheme: 'dark' },
  render: done.render,
  play: async ({ canvasElement }) => {
    const args = done.props;
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/The run is working again/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Next question J/ }));
    await expect(args.onNext).toHaveBeenCalledOnce();
  },
};

export const AnswerRefused: Story = {
  name: 'Answer refused',
  render: refused.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /Send/ }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'The run has stopped, so it no longer takes answers',
    );
    await expect(canvas.getByRole('radiogroup', { name: 'Answers' })).toBeVisible();
  },
};

export const LastQuestionAnswered: Story = {
  name: 'Last question, answered',
  render: last.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('2 left waiting on you')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /Next question J/ })).toBeNull();
  },
};

export const AnswerLoading: Story = {
  name: 'Answer, loading',
  render: () => <AnswerSkeleton nav={storyNav()} waitingCount={4} accountName="Ada Park" />,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading the question' }),
    ).toHaveAttribute('aria-busy', 'true');
  },
};

export const ApproveAPullRequest: Story = {
  name: 'Approve a pull request',
  render: merge.render,
  play: async ({ canvasElement }) => {
    const args = merge.props;
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await userEvent.click(panel.getByRole('button', { name: /Approve/ }));
    await expect(args.onApprove).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(args.onApprove).toHaveBeenCalledTimes(2);
  },
};

export const Approving: Story = {
  globals: { colorScheme: 'dark' },
  render: merging.render,
  play: async ({ canvasElement }) => {
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await userEvent.click(panel.getByRole('button', { name: /Approve/ }));
    await expect(panel.getByRole('button', { name: /Approve/ })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await expect(panel.getByRole('button', { name: /Deny/ })).toBeDisabled();
    await expect(panel.getByText('Merging…')).toBeVisible();
  },
};

export const Approved: Story = {
  render: merged.render,
  play: async ({ canvasElement }) => {
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await expect(panel.getByRole('heading', { name: 'Approved' })).toBeVisible();
    await expect(panel.getByText('Merged #1182 into main')).toBeVisible();
  },
};

export const DenyWithANote: Story = {
  name: 'Deny with a note',
  globals: { colorScheme: 'dark' },
  render: deny.render,
  play: async ({ canvasElement }) => {
    const args = deny.props;
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await userEvent.click(panel.getByRole('button', { name: /Deny/ }));
    const note = 'Keep the old retry wrapper for refunds until the payments team signs off.';
    await userEvent.type(await panel.findByRole('textbox', { name: 'What should change?' }), note);
    await userEvent.click(panel.getByRole('button', { name: /Send back/ }));
    await expect(args.onDeny).toHaveBeenCalledWith(note);
  },
};

export const ApproveAProductionDeploy: Story = {
  name: 'Approve a production deploy',
  render: deploy.render,
  play: async ({ canvasElement }) => {
    const args = deploy.props;
    await userEvent.keyboard('{Escape}');
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await waitFor(() =>
      expect(panel.getByRole('textbox', { name: 'What should change?' })).toBeVisible(),
    );
    await userEvent.click(panel.getByRole('button', { name: /Cancel/ }));
    await expect(args.onDeny).not.toHaveBeenCalled();
  },
};

export const ApproveSecretAccess: Story = {
  name: 'Approve secret access',
  globals: { colorScheme: 'dark' },
  render: secret.render,
  play: async ({ canvasElement }) => {
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Approval' }));
    await expect(panel.getByText('No; the value never enters a prompt')).toBeVisible();
  },
};
