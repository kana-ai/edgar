'use client';

import { ChatScreen, type ChatActions, type ThreadFooter } from '@edgar/ui/screens';
import { toast } from '@edgar/ui/feedback';
import { useRouter } from 'next/navigation';
import { type Dispatch, type SetStateAction, useCallback, useState } from 'react';
import { sendMessage } from '#web/library/actions/chat/send';
import { withSending, type Sending } from '#web/library/services/chat/live';
import type { ChatLoad } from '#web/library/services/chat/load';
import { aboutOf } from '#web/library/services/chat/mentions';
import { matchingThreads } from '#web/library/services/chat/threads';
import { copyText, useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';
import { useLiveThread } from './live';

/** Chat's data, the count on Home, and whether the person only reads. */
export type ChatViewProps = ChatLoad & {
  readonly waitingCount: number;
  readonly viewer: boolean;
};

/** Opens a page. */
type Open = (href: string) => void;

/**
 * Writes Chat's address for a thread.
 * @param threadId The thread, or undefined for the workspace thread.
 * @returns The address.
 */
function chatHref(threadId: string | undefined): string {
  return threadId === undefined ? '/chat' : `/chat?thread=${encodeURIComponent(threadId)}`;
}

/**
 * Builds the send: the browser picks the message id, the question goes to the open run's thread or the one run it mentions with #, and it shows at once as sending with Edgar thinking until the page holds it. The action's revalidation draws the open thread again with the question in it; a question that went to another thread opens that thread. A refusal says the server's sentence, and a send that never reached the server says it was not sent.
 * @param props Chat's data.
 * @param setSending Sets the messages being sent.
 * @param open Opens a page.
 * @returns The send.
 */
function senderOf(
  props: ChatViewProps,
  setSending: Dispatch<SetStateAction<readonly Sending[]>>,
  open: Open,
): (text: string) => void {
  return (text) => {
    if (props.viewer) return;
    const messageId = crypto.randomUUID();
    const runId = props.runId ?? aboutOf(text, props.mentions.runIds);
    setSending((current) => [...current, { id: messageId, text, threadId: props.threadId }]);
    const settle = (outcome: Awaited<ReturnType<typeof sendMessage>>) => {
      if (!outcome.ok) {
        say(outcome.message, true);
        setSending((current) => current.filter((message) => message.id !== messageId));
      } else if (outcome.threadId !== props.threadId) open(chatHref(outcome.threadId));
    };
    sendMessage({ messageId, text, runId }).then(settle, (failure: unknown) => {
      reportError(failure);
      settle({ ok: false, message: 'Your message was not sent. Send it again.' });
    });
  };
}

/**
 * Builds what a person can do in Chat; Chat answers questions only, so the run controls of a run thread open the run.
 * shortcut: no screenshots, and no Stop, Retry, question answer or outside decision in a thread, so the kit hides them: the chat routes carry no run version for the cancel and retry routes and no question or outside work; send the question again meanwhile, and answer a run's question on Home. Jump to latest scrolls in the kit and needs nothing here.
 * @param props Chat's data.
 * @param onSend The send.
 * @param open Opens a page.
 * @param refresh Draws Chat again.
 * @returns The actions.
 */
function actionsOf(
  props: ChatViewProps,
  onSend: (text: string) => void,
  open: Open,
  refresh: () => void,
): ChatActions {
  const openRun = (run: string) => {
    open(`/runs/${encodeURIComponent(run)}`);
  };
  return {
    onSend,
    onAttach: () => {
      toast({ kind: 'plain', title: 'Chat takes text for now.' });
    },
    onAskInWorkspace: () => {
      open('/chat');
    },
    onRerun: () => {
      if (props.runId !== undefined) openRun(props.runId);
    },
    onOpenUsage: () => {
      open('/usage');
    },
    onRaiseLimit: () => {
      open('/settings');
    },
    onOpenThread: (id) => {
      open(chatHref(props.threadIds[id]));
    },
    onOpenRun: openRun,
    onOpenTicket: (ticket) => {
      open(`/runs?ticket=${encodeURIComponent(ticket)}`);
    },
    onCopy: (code) => {
      copyText(code, 'Copied', say);
    },
    onRetryLoad: refresh,
    onReconnect: refresh,
  };
}

/**
 * Chat wired to the router: the open thread lives in the address, a question starts Edgar's read-only answer run, and the thread is drawn again when that run changes. A viewer reads and cannot ask.
 * @param props Chat's data.
 * @returns The Chat screen.
 */
export function ChatView(props: ChatViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const refresh = useCallback(() => {
    router.refresh();
  }, [router]);
  const open = (href: string) => {
    router.push(href);
  };
  useLiveThread(props.pending, props.runId);
  const footer: ThreadFooter = props.viewer
    ? { kind: 'viewer', text: '**You can read Chat.** Asking Edgar needs the Operator role.' }
    : {
        kind: 'compose',
        placeholder:
          props.runId === undefined
            ? 'Ask Edgar about your workspace, or # a run'
            : 'Ask Edgar about this run',
        banner: props.banner,
        hint: true,
      };
  return (
    <ChatScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      threads={matchingThreads(props.threads, query)}
      selected={props.selected}
      query={query}
      onQueryChange={setQuery}
      thread={withSending(
        props.thread,
        sending.filter((message) => message.threadId === props.threadId),
      )}
      footer={footer}
      mentions={props.mentions.items}
      canAct={!props.viewer}
      actions={actionsOf(props, senderOf(props, setSending, open), open, refresh)}
    />
  );
}
