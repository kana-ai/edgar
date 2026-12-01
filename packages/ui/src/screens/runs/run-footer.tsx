import { useEffect, useRef, useState } from 'react';
import { Kbd } from '#ui/button/index';
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  GitBranchIcon,
  GithubIcon,
  Icon,
  Link01Icon,
  TerminalIcon,
  UserIcon,
} from '#ui/icon/index';
import { StopDialog } from '#ui/screens/run/run-dialogs';
import { HREF } from '#ui/screens/frame/nav';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import type { RunRow } from './runs-table';

/** What the shortcuts under a run do; the app wires them to its router and the run actions. */
export type RunActions = {
  /** Opens a page of the app: the run, its answer page or its log. */
  readonly onNavigate: (href: string) => void;
  /** Stops the run after the person confirms, with their reason. */
  readonly onStop: (run: RunRow, reason: string) => Promise<ConfirmationOutcome>;
  /** Starts a new run that retries this one from the start. */
  readonly onRetry: (run: RunRow) => void;
  /** Copies the run's address. */
  readonly onCopyLink: (run: RunRow) => void;
  /** False for a viewer: Answer, Stop and Retry are left out, since the server refuses them. */
  readonly canAct: boolean;
};

/** One shortcut: what it does, the key cap it shows, the keys as assistive technology names them, and its name. */
type Shortcut = {
  readonly id: 'open' | 'answer' | 'stop' | 'retry' | 'logs' | 'copy';
  readonly cap: string;
  readonly keys: string;
  readonly label: string;
};

const OPEN: Shortcut = { id: 'open', cap: '↵', keys: 'Enter', label: 'Open' };
const ANSWER: Shortcut = { id: 'answer', cap: 'A', keys: 'A', label: 'Answer' };
const STOP: Shortcut = { id: 'stop', cap: 'S', keys: 'S', label: 'Stop' };
const RETRY: Shortcut = { id: 'retry', cap: 'R', keys: 'R', label: 'Retry' };
const LOGS: Shortcut = { id: 'logs', cap: 'L', keys: 'L', label: 'Logs' };
const COPY: Shortcut = { id: 'copy', cap: '⌘C', keys: 'Meta+C Control+C', label: 'Copy link' };

const runHref = (run: RunRow) => `${HREF.runs}/${encodeURIComponent(run.id)}`;

/**
 * The shortcuts a run offers in its state, as the canvas lists them: a waiting run can be answered (when it asked a question) or stopped, a queued or running one stopped and read in its log, a failed or parked one retried and read in its log, any other read in its log; every run opens and copies its link.
 * @param run The run.
 * @param canAct Whether the person may answer, stop and retry.
 * @returns The shortcuts, in the order the footer shows them.
 */
export const shortcutsOf = (run: RunRow, canAct: boolean): readonly Shortcut[] => {
  const acts = (() => {
    switch (run.status.state) {
      case 'waiting':
        return { acts: run.needs === 'question' ? [ANSWER, STOP] : [STOP], logs: false };
      case 'pending':
      case 'claimed':
      case 'running':
        return { acts: [STOP], logs: true };
      case 'failed':
      case 'parked':
        return { acts: [RETRY], logs: true };
      case 'succeeded':
      case 'cancelled':
      case 'declined':
        return { acts: [], logs: true };
      default:
        run.status.state satisfies never;
        throw new Error('unreachable');
    }
  })();
  return [OPEN, ...(canAct ? acts.acts : []), ...(acts.logs ? [LOGS] : []), COPY];
};

/** The letter of each shortcut a key runs alone. */
const LETTERS: ReadonlyMap<string, Shortcut['id']> = new Map([
  ['a', 'answer'],
  ['s', 'stop'],
  ['r', 'retry'],
  ['l', 'logs'],
]);

/** Which shortcut a key press asks for, if any: a letter alone, Enter on a run's title, or ⌘C / Ctrl+C with no text selected. */
const pressed = (event: KeyboardEvent): Shortcut['id'] | undefined => {
  if (event.altKey || event.shiftKey) return undefined;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    const selected = window.getSelection()?.toString() ?? '';
    return key === 'c' && selected === '' ? 'copy' : undefined;
  }
  // A click on the title opens the run's line; Enter on it opens the run, as the line's ↵ cap says.
  if (key === 'enter')
    return event.target instanceof HTMLElement && event.target.hasAttribute('data-row-target')
      ? 'open'
      : undefined;
  return LETTERS.get(key);
};

/** Typing in a field never runs a shortcut. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * The run shortcuts for a table: a key pressed while focus is in a run's row or its line runs that run's shortcut, if its state offers it; Stop asks first.
 * @param rows The runs on the page.
 * @param actions What each shortcut does.
 * @returns The ref for the element around the table, which listens for the keys, the Stop dialog it may open and the shortcuts' runner.
 */
export const useRunShortcuts = (rows: readonly RunRow[], actions: RunActions) => {
  const [stopping, setStopping] = useState<RunRow | undefined>(undefined);
  const area = useRef<HTMLDivElement>(null);
  const run = (target: RunRow, id: Shortcut['id']) => {
    switch (id) {
      case 'open':
        actions.onNavigate(runHref(target));
        return;
      case 'answer':
        actions.onNavigate(`${runHref(target)}/answer`);
        return;
      case 'stop':
        setStopping(target);
        return;
      case 'retry':
        actions.onRetry(target);
        return;
      case 'logs':
        actions.onNavigate(`${runHref(target)}?tab=transcript`);
        return;
      case 'copy':
        actions.onCopyLink(target);
        return;
      default:
        id satisfies never;
        throw new Error('unreachable');
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || typing(event.target)) return;
    const id = pressed(event);
    const key =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-row]')?.dataset['row']
        : undefined;
    const target = rows.find((row) => row.id === key);
    if (id === undefined || target === undefined) return;
    if (!shortcutsOf(target, actions.canAct).some((shortcut) => shortcut.id === id)) return;
    event.preventDefault();
    run(target, id);
  };
  // A DOM listener, not React's onKeyDown: keys typed in the Stop dialog, which React portals elsewhere, never reach it.
  useEffect(() => {
    const element = area.current;
    if (element === null) return undefined;
    element.addEventListener('keydown', onKeyDown);
    return () => {
      element.removeEventListener('keydown', onKeyDown);
    };
  });
  const dialog = (
    <StopDialog
      open={stopping !== undefined}
      onOpenChange={(open) => {
        if (!open) setStopping(undefined);
      }}
      note="Stop ends this run. What it already finished stays as it is."
      onStop={async (reason) =>
        stopping === undefined ? { ok: true } : actions.onStop(stopping, reason)
      }
    />
  );
  return { area, dialog, run };
};

/** A footer item: ink text beside a muted icon, as the canvas draws them. */
const ITEM = 'inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-ink';
const LINK = `${ITEM} no-underline hover-fine:hover:underline focus-visible:rounded-chip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus`;

/** The number in a pull request's address, as in `.../pull/409`. */
const pullNumber = (url: string) => /\/pull\/(\d+)(?:[/?#]|$)/.exec(url)?.[1];

/**
 * The line under an open run: its ticket, who owns the ticket, the pull request it opened, its branch and its log on the left; on the right the shortcuts its state offers, each a key cap and its name, also a button.
 * @param props The run, whether the person may act, how far the line starts in and the shortcuts' runner.
 * @returns The line.
 */
export const RunFooter = ({
  run,
  canAct,
  indent,
  onShortcut,
}: {
  run: RunRow;
  canAct: boolean;
  /** How far the line starts in, so its first link sits under the run's title. */
  indent: string;
  onShortcut: (run: RunRow, id: Shortcut['id']) => void;
}) => {
  const pull = run.pullUrl === undefined ? undefined : pullNumber(run.pullUrl);
  return (
    <span className="flex h-8 items-center gap-4" style={{ paddingInlineStart: indent }}>
      {run.ticket.href === undefined ? null : (
        <a href={run.ticket.href} target="_blank" rel="noreferrer" className={LINK}>
          <Icon icon={Link01Icon} size={14} className="text-muted" />
          {run.ticket.label}
        </a>
      )}
      {run.ticketOwner === undefined ? null : (
        <span className={ITEM}>
          <Icon icon={UserIcon} size={14} className="text-muted" />
          {`${run.ticketOwner.role === 'assignee' ? 'Assigned to' : 'Created by'} ${run.ticketOwner.name}`}
        </span>
      )}
      {run.pullUrl === undefined ? null : (
        <a href={run.pullUrl} target="_blank" rel="noreferrer" className={LINK}>
          <Icon icon={GithubIcon} size={14} className="text-muted" />
          {pull === undefined ? 'Pull request' : `Pull request #${pull}`}
        </a>
      )}
      {run.branch === undefined ? null : (
        <span className={`${ITEM} font-mono`}>
          <Icon icon={GitBranchIcon} size={14} className="text-muted" />
          {run.branch}
        </span>
      )}
      <a href={`${runHref(run)}?tab=transcript`} className={LINK}>
        <Icon icon={TerminalIcon} size={14} className="text-muted" />
        Logs
      </a>
      <span className="flex-1" />
      {shortcutsOf(run, canAct).map((shortcut) => (
        <button
          key={shortcut.id}
          type="button"
          aria-keyshortcuts={shortcut.keys}
          onClick={() => {
            onShortcut(run, shortcut.id);
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-chip border-0 bg-transparent p-0 text-meta text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        >
          {/* The key cap is named by aria-keyshortcuts, so the button's name is the label alone. */}
          <span aria-hidden="true" className="contents">
            <Kbd>{shortcut.cap}</Kbd>
          </span>
          {shortcut.label}
        </button>
      ))}
    </span>
  );
};

/**
 * The button at a row's end that shows or hides its line of links and shortcuts.
 * @param props The run, whether its line shows and what a press does.
 * @returns The button.
 */
export const FooterToggle = ({
  run,
  open,
  onToggle,
}: {
  run: RunRow;
  open: boolean;
  onToggle: (id: string) => void;
}) => (
  <button
    type="button"
    aria-expanded={open}
    aria-label={`${open ? 'Hide' : 'Show'} links and shortcuts for ${run.title}`}
    onClick={() => {
      onToggle(run.id);
    }}
    className="relative z-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-muted outline-none hover-fine:hover:bg-wash hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
  >
    <Icon icon={open ? ArrowUp01Icon : ArrowDown01Icon} size={14} />
  </button>
);
