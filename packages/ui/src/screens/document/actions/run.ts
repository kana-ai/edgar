import { toast } from '#ui/feedback/index';
import { resolveHref } from '#ui/screens/document/links';
import type { ScreenAction, ScreenContext } from '#ui/screens/document/types';

/** A call action: one of the kinds a button can carry. */
type CallAction = Extract<ScreenAction, { kind: 'call' }>;

/** What starting an action may need from the button that started it. */
export type ActionHandlers = {
  /** Opens the action's dialog: its confirmation or its form. */
  readonly open: () => void;
  /** Shows or ends the button's busy state while a call runs. */
  readonly setBusy: (busy: boolean) => void;
};

/**
 * Copies text to the clipboard and says so in a toast.
 * @param text The text.
 * @returns Nothing.
 */
const copyText = (text: string): void => {
  navigator.clipboard.writeText(text).then(
    () => toast({ kind: 'done', title: 'Copied' }),
    () => toast({ kind: 'failed', title: 'The browser refused to copy. Select the text instead.' }),
  );
};

/**
 * Saves text as a file in the browser's downloads.
 * @param filename The file's name.
 * @param text Its content.
 * @returns Nothing.
 */
const downloadText = (filename: string, text: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
};

/**
 * Calls an action's route and toasts the outcome: its `done` line on success, the route's words on a refusal.
 * @param action The call.
 * @param context The route caller.
 * @param setBusy Shows the button busy until the route answers.
 * @returns Nothing.
 */
const callRoute = (
  action: CallAction,
  context: ScreenContext,
  setBusy: (busy: boolean) => void,
): void => {
  setBusy(true);
  context.onCall(action.path, action.input).then(
    (outcome) => {
      setBusy(false);
      if (!outcome.ok) toast({ kind: 'failed', title: outcome.message });
      else if (action.done !== undefined) toast({ kind: 'done', title: action.done });
    },
    (bug: unknown) => {
      setBusy(false);
      reportError(bug);
    },
  );
};

/**
 * Starts what a button does: follows a link, copies, downloads, calls a route, or opens the confirmation or form first.
 * @param action The button's action.
 * @param context The page's query, router and route caller.
 * @param handlers How to open the action's dialog and show the button busy.
 * @returns Nothing.
 */
export const startAction = (
  action: ScreenAction,
  context: ScreenContext,
  handlers: ActionHandlers,
): void => {
  switch (action.kind) {
    case 'link':
      if (action.href.startsWith('https://')) window.open(action.href, '_blank', 'noreferrer');
      else context.onNavigate(resolveHref(action.href, context.query));
      return;
    case 'copy':
      copyText(action.text);
      return;
    case 'download':
      downloadText(action.filename, action.text);
      return;
    case 'call':
      if (action.confirm === undefined) callRoute(action, context, handlers.setBusy);
      else handlers.open();
      return;
    case 'form':
      handlers.open();
      return;
    default:
      action satisfies never;
      throw new Error('unreachable');
  }
};
