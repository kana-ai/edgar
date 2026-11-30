import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  CHAT_OUTSIDE,
  CHAT_QUESTION,
  CHAT_REPLY_FAILED,
  CHAT_STREAMING,
  FOOTER_STREAMING,
} from '#ui/screens/fixtures/index';
import type { ChatThread } from '#ui/screens/chat/index';
import { type ChatActions, ThreadView } from '#ui/screens/chat/thread-view';

const quiet = () => undefined;

const actions: ChatActions = {
  onSend: quiet,
  onAttach: quiet,
  onAskInWorkspace: quiet,
  onRerun: quiet,
  onOpenUsage: quiet,
  onRaiseLimit: quiet,
  onOpenThread: quiet,
  onOpenRun: quiet,
  onOpenTicket: quiet,
  onCopy: quiet,
  onRetryLoad: quiet,
  onReconnect: quiet,
};

const draw = (thread: ChatThread, streaming = false, newBelow = 0) =>
  render(
    <ThreadView
      row={undefined}
      thread={{ state: 'loaded', result: { ok: true, value: thread } }}
      footer={FOOTER_STREAMING}
      mentions={[]}
      canAct
      streaming={streaming}
      newBelow={newBelow}
      actions={actions}
    />,
  );

describe('ThreadView without the run controls', () => {
  test('a reply being written shows no Stop', () => {
    draw(CHAT_STREAMING, true);
    expect(screen.queryByRole('button', { name: /^Stop\b/ })).toBeNull();
  });

  test('a failed answer offers no Retry', () => {
    draw(CHAT_REPLY_FAILED);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('a question and outside work read only, with no answer or decision buttons', () => {
    const { unmount } = draw(CHAT_QUESTION);
    expect(screen.queryByRole('button', { name: /^Send / })).toBeNull();
    unmount();
    draw(CHAT_OUTSIDE);
    expect(screen.queryByRole('button', { name: /Keep it out/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Let it in/ })).toBeNull();
  });

  test('Jump to latest still scrolls the log when the app is not told', () => {
    draw(CHAT_STREAMING, false, 2);
    fireEvent.click(screen.getByRole('button', { name: /Jump to latest/ }));
    expect(screen.getByRole('log', { name: 'Messages' })).toBeInTheDocument();
  });
});
