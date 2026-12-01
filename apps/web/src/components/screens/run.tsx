'use client';

import { type DiffLine, groupsOf, logText } from '@edgar/ui/data-display';
import {
  ApprovalPanel,
  HistoryPanel,
  type MoreTurns,
  RunScreen,
  type RunPage,
  type RunTab,
} from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from 'react';
import { decideApproval } from '#web/library/actions/runs/decide';
import { retryRun } from '#web/library/actions/runs/retry';
import { stopRun } from '#web/library/actions/runs/stop';
import {
  allTurns,
  readFrom,
  readOnly,
  readPages,
  type TurnsRead,
  withPage,
} from '#web/library/rules/run';
import type { FileLines, RunLoad, TurnsPage } from '#web/library/services/run';
import { copyText, useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

/** The run page's data, the run id from the address, the count on Home, whether the person only views, and the server actions that load more in place, which the loading page has none of. */
export type RunViewProps = Extract<RunLoad, { kind: 'page' }> & {
  readonly runId: string;
  readonly waitingCount: number;
  readonly viewer: boolean;
  /** The tab the address asks for, as the Runs footer's Logs link does; the timeline otherwise. */
  readonly initialTab?: RunTab | undefined;
  readonly turnsAfter?: ((runId: string, cursor: string) => Promise<TurnsPage>) | undefined;
  readonly linesOf?: ((runId: string, path: string) => Promise<FileLines>) | undefined;
};

/** What the run page loaded in place after it was drawn: the transcript's later pages, whether one is being read, and the lines of files opened past the first ones. */
type Later = {
  readonly pages: readonly TurnsRead[];
  readonly busy: boolean;
  readonly lines: Readonly<Record<string, readonly DiffLine[]>>;
};

/**
 * Adds what loaded in place to the run page.
 * @param run The run page as the server drew it.
 * @param later What loaded since.
 * @returns The run page with the later turns after the first ones, each once, and every file's lines.
 */
function mergedRun(run: RunViewProps['run'], later: Later): RunViewProps['run'] {
  if (run.state !== 'loaded' || !run.result.ok) return run;
  const page = run.result.value;
  const { transcript, changes } = page;
  const value: RunPage = {
    ...page,
    transcript:
      transcript === undefined
        ? undefined
        : { ...transcript, turns: allTurns(transcript.turns, later.pages) },
    changes:
      changes === undefined
        ? undefined
        : { ...changes, lines: { ...changes.lines, ...later.lines } },
  };
  return { state: 'loaded', result: { ok: true, value } };
}

/** Sets what loaded in place. */
type SetLater = Dispatch<SetStateAction<Later>>;

/**
 * Reads the transcript's later pages in the background until it is complete: when the page opens, and again on each live refresh for the turns a running run added since; a refusal shows in a toast, and a newer refresh stops the older reader.
 * @param props The run page's data.
 * @param setLater Sets what loaded.
 * @param pages The pages read so far, kept current as each lands.
 */
function useLaterTurns(
  props: RunViewProps,
  setLater: SetLater,
  pages: RefObject<readonly TurnsRead[]>,
): void {
  const { run, turnsCursor, turnsAfter, runId } = props;
  useEffect(() => {
    const from = readFrom(pages.current, turnsCursor);
    if (turnsAfter === undefined || from === null || run.state !== 'loaded') return undefined;
    let stopped = false;
    const rereadsTail = pages.current.at(-1)?.next === null;
    if (!rereadsTail) setLater((current) => ({ ...current, busy: true }));
    const onPage = (page: TurnsRead) => {
      setLater((current) => {
        const next = withPage(current.pages, page);
        pages.current = next;
        return { ...current, pages: next };
      });
    };
    readPages(
      async (cursor) => turnsAfter(runId, cursor),
      from,
      onPage,
      () => stopped,
    ).then((message) => {
      if (stopped) return;
      setLater((current) => ({ ...current, busy: false }));
      if (message !== undefined) say(message, true);
    }, reportError);
    return () => {
      stopped = true;
      setLater((current) => ({ ...current, busy: false }));
    };
  }, [run, turnsCursor, turnsAfter, runId, setLater, pages]);
}

/**
 * Builds the handler of an opened file: a file whose lines the page lacks asks for them, or says the refusal in a toast.
 * @param linesOf The server action, absent on the loading page.
 * @param runId The run.
 * @param run The run page with what loaded so far.
 * @param setLater Sets what loaded.
 * @returns The handler.
 */
function fileOpenerOf(
  linesOf: RunViewProps['linesOf'],
  runId: string,
  run: RunViewProps['run'],
  setLater: SetLater,
): (path: string) => void {
  return (path) => {
    const lines =
      run.state === 'loaded' && run.result.ok ? run.result.value.changes?.lines : undefined;
    if (linesOf === undefined || lines === undefined || Object.hasOwn(lines, path)) return;
    linesOf(runId, path).then((file) => {
      if (file.ok) {
        setLater((current) => ({ ...current, lines: { ...current.lines, [path]: file.lines } }));
      } else say(file.message, true);
    }, reportError);
  };
}

/**
 * Keeps what the run page loads in place: the transcript's later pages, read in the background, and the lines of files opened past the first ones.
 * @param props The run page's data.
 * @returns The run page with what loaded, whether later pages are still being read, and the handler of an opened file.
 */
function useLater(props: RunViewProps) {
  const [later, setLater] = useState<Later>({ pages: [], busy: false, lines: {} });
  const pages = useRef<readonly TurnsRead[]>([]);
  useLaterTurns(props, setLater, pages);
  const run = mergedRun(props.run, later);
  const moreTurns: MoreTurns | undefined = later.busy ? { busy: true } : undefined;
  return {
    run,
    moreTurns,
    openFile: fileOpenerOf(props.linesOf, props.runId, run, setLater),
  };
}

/**
 * The side panel: the approval the run waits on, else the ticket's history when it is open.
 * @param props The run page's data.
 * @param onClose Sets whether the panel is open; the panel's close button sets it shut.
 * @param onRetry Reads the page again, when the history did not load.
 * @returns The panel, or undefined for the step panel.
 */
function Side({
  props,
  onClose: setOpen,
  onRetry,
}: {
  readonly props: RunViewProps;
  readonly onClose: (open: boolean) => void;
  readonly onRetry: () => void;
}) {
  const onClose = () => {
    setOpen(false);
  };
  const { approval, history } = props;
  if (approval !== undefined && !props.viewer) {
    return (
      <ApprovalPanel
        gate={approval.gate}
        happened={approval.happened}
        onApprove={async () => decideApproval(approval.approvalId, approval.version, 'approve', '')}
        onDeny={(note) => {
          decideApproval(approval.approvalId, approval.version, 'deny', note).then((outcome) => {
            say(outcome.ok ? 'Sent back' : outcome.error, !outcome.ok);
          }, reportError);
        }}
        onClose={onClose}
      />
    );
  }
  if (history === undefined) return undefined;
  if ('unloaded' in history) {
    return (
      <HistoryPanel
        ticket={history.unloaded}
        title="History"
        note=""
        runs={[]}
        failed={{ onRetry }}
        onClose={onClose}
      />
    );
  }
  return <HistoryPanel {...history} onClose={onClose} />;
}

/**
 * Saves the whole run log as a text file: each stage with its state and time, then its lines with their clock.
 * @param page The run page, once loaded.
 */
function download(page: RunPage | undefined): void {
  const transcript = page?.transcript;
  const text = logText(groupsOf(transcript?.turns ?? [], transcript?.stages));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  link.download = `${page?.ticket ?? 'run'}-run.log`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/**
 * Builds the retry handler: it starts the new run and opens it, or hands back the server's sentence.
 * @param runId The run to retry.
 * @param version The version shown.
 * @param open Opens a page.
 * @returns The handler, taking the stage to start from or undefined for the start.
 */
function retrier(runId: string, version: number, open: (href: string) => void) {
  return async (stage: number | undefined) => {
    const outcome = await retryRun(runId, version, stage);
    if (outcome.ok) open(`/runs/${encodeURIComponent(outcome.runId)}`);
    return outcome.ok ? { ok: true as const } : { ok: false as const, message: outcome.message };
  };
}

/**
 * Builds the handler of an opened row: a step goes in the address as `?step=`, so its model requests load and stay live with the page; a stage clears it.
 * @param replace Swaps the address without a new history entry or a scroll.
 * @param page The run page, once loaded.
 * @returns The handler.
 */
function stepOpener(replace: (href: string) => void, page: RunPage | undefined) {
  return (id: string) => {
    const query = new URLSearchParams(window.location.search);
    if (page?.stages.some((stage) => stage.id === id) === true) query.delete('step');
    else query.set('step', id);
    replace(`?${query.toString()}`);
  };
}

/**
 * The run page wired to the router and the run actions; each refusal shows the server's sentence.
 * A viewer gets Share alone and no approval panel, since the server refuses them every other action. Resume is never offered: Retry covers a parked run.
 * @param props The run page's data.
 * @returns The Run screen.
 */
export function RunView(props: RunViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [sideOpen, setSideOpen] = useState(true);
  const { runId, version } = props;
  const later = useLater(props);
  const run =
    props.viewer && later.run.state === 'loaded' && later.run.result.ok
      ? { ...later.run, result: { ok: true as const, value: readOnly(later.run.result.value) } }
      : later.run;
  const page = run.state === 'loaded' && run.result.ok ? run.result.value : undefined;
  const retry = retrier(runId, version, (href) => {
    router.push(href);
  });
  return (
    <RunScreen
      nav={nav}
      accountName={accountName}
      waitingCount={props.waitingCount}
      run={run}
      moreTurns={later.moreTurns}
      onOpenFile={later.openFile}
      initialTab={props.initialTab}
      initialStep={
        page === undefined
          ? undefined
          : (Object.keys(page.requests ?? {})[0] ?? Object.keys(page.steps)[0])
      }
      onSelectStep={stepOpener((href) => {
        router.replace(href, { scroll: false });
      }, page)}
      side={
        sideOpen &&
        ((props.approval !== undefined && !props.viewer) || props.history !== undefined) ? (
          <Side
            props={props}
            onClose={setSideOpen}
            onRetry={() => {
              router.refresh();
            }}
          />
        ) : undefined
      }
      onStop={async (reason) => stopRun(runId, version, reason)}
      onRerun={async () => retry(undefined)}
      onRetry={(stage) => {
        retry(stage).then((outcome) => {
          if (!outcome.ok) say(outcome.message, true);
        }, reportError);
      }}
      onResume={() => undefined}
      onShare={() => {
        copyText(window.location.href, 'Link copied', say);
      }}
      onCancel={() => {
        stopRun(runId, version, '').then((outcome) => {
          say(outcome.ok ? 'Cancelled' : outcome.message, !outcome.ok);
        }, reportError);
      }}
      onHistory={() => {
        setSideOpen(true);
        router.push(`/runs/${encodeURIComponent(runId)}?panel=history`);
      }}
      onStepAction={(id) => {
        if (id === 'answer') router.push(`/runs/${encodeURIComponent(runId)}/answer`);
        if (id === 'approval') setSideOpen(true);
      }}
      onCopy={(text) => {
        copyText(text, 'Copied', say);
      }}
      onDownloadTranscript={() => {
        download(page);
      }}
      onReload={() => {
        router.refresh();
      }}
    />
  );
}
