import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { Icon, SquareIcon } from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';
import type { Remote } from '#ui/screens/frame/index';
import { MessageView } from './message';
import { MessageLog, Pill, useMessageLog } from './message-log';
import { ThreadHeader } from './thread-header';
import { type FooterActions, ThreadFooter } from './thread-footer';
import { Expired, FirstVisit, RUN_START, ThreadFailed, ThreadSkeleton } from './thread-states';
import type { ChatMessage, ChatThread, Mention, ThreadFooter as Footer, ThreadRow } from './types';

/** Everything a person can do in Chat; the app routes and sends, stories record. */
export type ChatActions = FooterActions & {
  readonly onOpenThread: (id: string) => void;
  readonly onOpenRun: (run: string) => void;
  readonly onOpenTicket: (ticket: string) => void;
  readonly onStop: () => void;
  readonly onRetry: (messageId: string) => void;
  readonly onAnswer: (optionId: string) => void;
  readonly onDecideOutside: (decision: 'in' | 'out') => void;
  readonly onCopy: (code: string) => void;
  readonly onRetryLoad: () => void;
  readonly onReconnect: () => void;
  readonly onJumpToLatest: () => void;
};

export type ThreadViewProps = {
  /** The run thread's list row, or undefined for the workspace thread. */
  row: ThreadRow | undefined;
  thread: Remote<ChatThread, 'unavailable'>;
  footer: Footer;
  mentions: readonly Mention[];
  canAct: boolean;
  streaming: boolean;
  newBelow: number;
  /** The narrow window's button that shows the thread list. */
  lead?: ReactNode | undefined;
  actions: ChatActions;
};

/** Questions a run thread with nothing asked yet offers. */
const RUN_EXAMPLES = [
  'What has this run done so far?',
  'What is it waiting for?',
  'What has it cost so far?',
];

/** Esc stops a reply that is being written, unless something nearer took the key. */
const useStopKey = (active: boolean, onStop: () => void) => {
  const latest = useRef(onStop);
  useLayoutEffect(() => {
    latest.current = onStop;
  });
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [active]);
};

const Messages = ({
  messages,
  canAct,
  actions,
}: {
  messages: readonly ChatMessage[];
  canAct: boolean;
  actions: ChatActions;
}) =>
  messages.map((message) => (
    <MessageView
      key={message.id}
      message={message}
      actions={{
        canAct,
        onCopy: actions.onCopy,
        onAnswer: actions.onAnswer,
        onDecideOutside: actions.onDecideOutside,
      }}
      onRetry={actions.onRetry}
    />
  ));

/** The right side of Chat: one thread's header, run line, messages and composer. */
export const ThreadView = (props: ThreadViewProps) => {
  const { row, thread, footer, mentions, canAct, streaming, newBelow, lead, actions } = props;
  const { log, jump } = useMessageLog(newBelow, actions.onJumpToLatest);
  useStopKey(streaming, actions.onStop);
  const stop = streaming ? (
    <Pill onClick={actions.onStop}>
      <Icon icon={SquareIcon} size={14} />
      Stop
      <Kbd>Esc</Kbd>
    </Pill>
  ) : null;
  const foot = (
    <ThreadFooter footer={footer} mentions={mentions} above={stop ?? jump} actions={actions} />
  );

  if (thread.state === 'loading') {
    return (
      <>
        <ThreadSkeleton />
        <ThreadFooter footer={footer} mentions={mentions} disabled actions={actions} />
      </>
    );
  }
  if (!thread.result.ok) {
    return (
      <>
        <ThreadHeader row={row} lead={lead} onOpenRun={actions.onOpenRun} />
        <ThreadFailed onRetry={actions.onRetryLoad} />
      </>
    );
  }
  const data = thread.result.value;
  switch (data.kind) {
    case 'workspace':
      return (
        <>
          <ThreadHeader spend={data.spend} lead={lead} onOpenRun={actions.onOpenRun} />
          {data.messages.length === 0 ? (
            <FirstVisit examples={data.examples} onAsk={actions.onSend} />
          ) : (
            <MessageLog log={log} top={newBelow > 0}>
              <Messages messages={data.messages} canAct={canAct} actions={actions} />
            </MessageLog>
          )}
          {foot}
        </>
      );
    case 'run':
      return (
        <>
          <ThreadHeader row={row} line={data.line} lead={lead} onOpenRun={actions.onOpenRun} />
          {data.messages.length === 0 ? (
            <FirstVisit start={RUN_START} examples={RUN_EXAMPLES} onAsk={actions.onSend} />
          ) : (
            <MessageLog log={log} top={newBelow > 0}>
              <Messages messages={data.messages} canAct={canAct} actions={actions} />
            </MessageLog>
          )}
          {foot}
        </>
      );
    case 'expired':
      return (
        <>
          <ThreadHeader row={row} canOpenRun={false} lead={lead} onOpenRun={actions.onOpenRun} />
          {row === undefined ? null : (
            <Expired
              text={data.text}
              ticket={row.ticket}
              onOpenTicket={actions.onOpenTicket}
              onAskInWorkspace={actions.onAskInWorkspace}
            />
          )}
        </>
      );
    default:
      data satisfies never;
      throw new Error('unreachable');
  }
};
