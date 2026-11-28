import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Icon, SidebarLeftIcon, WifiDisconnected01Icon } from '#ui/icon/index';
import { type Remote, ScreenFrame, type ScreenNav, useWidth } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { ThreadList } from './thread-list';
import { type ChatActions, ThreadView } from './thread-view';
import type { ChatThread, Mention, ThreadFooter, ThreadList as Threads, ThreadRow } from './types';

export type ChatScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  threads: Remote<Threads, 'unavailable'>;
  /** The open thread: `workspace`, or a run thread's ticket. */
  selected: string;
  query: string;
  onQueryChange: (query: string) => void;
  thread: Remote<ChatThread, 'unavailable'>;
  footer: ThreadFooter;
  mentions: readonly Mention[];
  /** Operators answer, steer and let work in; a Viewer reads. */
  canAct: boolean;
  /** A reply is being written; Stop and Esc end it. */
  streaming?: boolean | undefined;
  /** Replies that arrived below a reader who scrolled up. */
  newBelow?: number | undefined;
  connectionLost?: boolean | undefined;
  actions: ChatActions;
};

/** Below this the thread list folds behind a button, so the thread keeps its 680 column. */
const NARROW_PX = 1000;

const findRow = (threads: Remote<Threads, 'unavailable'>, ticket: string): ThreadRow | undefined =>
  threads.state === 'loaded' && threads.result.ok
    ? threads.result.value.days.flatMap((day) => day.rows).find((row) => row.ticket === ticket)
    : undefined;

/** Chat: the thread list on the left, one thread on the right in a 680 column. */
export const ChatScreen = (props: ChatScreenProps) => {
  const [box, width] = useWidth();
  const narrow = width < NARROW_PX;
  const [listOpen, setListOpen] = useState(false);
  const { threads, selected, actions } = props;
  const list = (
    <ThreadList
      threads={threads}
      selected={selected}
      query={props.query}
      onQueryChange={props.onQueryChange}
      onOpen={(id) => {
        setListOpen(false);
        actions.onOpenThread(id);
      }}
      onRetry={actions.onRetryLoad}
    />
  );
  return (
    <ScreenFrame
      current="chat"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      notice={
        props.connectionLost === true
          ? {
              status: 'warning',
              icon: WifiDisconnected01Icon,
              message: (
                <>
                  <b>Connection lost.</b> Retrying in 4 s. The reply resumes where it stopped.
                </>
              ),
              action: { label: 'Retry now', onClick: actions.onReconnect },
            }
          : undefined
      }
    >
      <div
        ref={box}
        className={cn(
          'relative grid min-h-0 flex-1',
          narrow ? 'grid-cols-[minmax(0,1fr)]' : 'grid-cols-[288px_minmax(0,1fr)]',
        )}
      >
        {narrow ? null : <div className="flex min-h-0 flex-col border-e border-line">{list}</div>}
        {narrow && listOpen ? (
          <div className="absolute inset-y-0 start-0 z-20 flex w-72 flex-col bg-panel shadow-pop">
            {list}
          </div>
        ) : null}
        <section aria-label="Thread" className="relative flex min-h-0 min-w-0 flex-col">
          <ThreadView
            key={selected}
            row={findRow(threads, selected)}
            thread={props.thread}
            footer={props.footer}
            mentions={props.mentions}
            canAct={props.canAct}
            streaming={props.streaming === true}
            newBelow={props.newBelow ?? 0}
            lead={
              narrow ? (
                <Button
                  variant="quiet"
                  iconOnly={{ label: listOpen ? 'Hide threads' : 'Show threads' }}
                  aria-expanded={listOpen}
                  startIcon={<Icon icon={SidebarLeftIcon} size={16} className="text-muted" />}
                  className="-ms-2 me-1"
                  onClick={() => {
                    setListOpen(!listOpen);
                  }}
                />
              ) : undefined
            }
            actions={actions}
          />
        </section>
      </div>
    </ScreenFrame>
  );
};
