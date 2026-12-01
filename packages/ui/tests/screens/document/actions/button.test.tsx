import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { toastStore } from '#ui/feedback/toast-store';
import { ActionButton } from '#ui/screens/document/actions/button';
import type {
  ScreenAction,
  ScreenCallOutcome,
  ScreenContext,
  ScreenInput,
} from '#ui/screens/document/types';

type Sent = { readonly path: string; readonly input: ScreenInput };

const contextOf = (outcome: ScreenCallOutcome) => {
  const sent: Sent[] = [];
  const went: string[] = [];
  const context: ScreenContext = {
    query: 'view=notes&draft=2',
    onNavigate: (href) => {
      went.push(href);
    },
    onCall: (path, input) => {
      sent.push({ path, input });
      return Promise.resolve(outcome);
    },
  };
  return { context, sent, went };
};

const latestToast = () => toastStore.getSnapshot()[0];

const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};

const REWRITE: ScreenAction = {
  kind: 'call',
  label: 'Rewrite',
  path: '/notes/4f9c/rewrite',
  input: { draft: '4f9c' },
  done: 'Rewriting the summary',
};

describe('ActionButton', () => {
  test('a link merges its query into the page’s and goes through the router', () => {
    const { context, went } = contextOf({ ok: true });
    render(
      <ActionButton
        action={{ kind: 'link', label: 'Edit', href: '?mode=edit' }}
        context={context}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(went).toEqual(['?view=notes&draft=2&mode=edit']);
  });

  test('a call sends its input and toasts its done line', async () => {
    const { context, sent } = contextOf({ ok: true });
    render(<ActionButton action={REWRITE} context={context} />);
    await press('Rewrite');
    expect(sent).toEqual([{ path: '/notes/4f9c/rewrite', input: { draft: '4f9c' } }]);
    expect(latestToast()).toMatchObject({ kind: 'done', title: 'Rewriting the summary' });
  });

  test('a refused call toasts the route’s words', async () => {
    const { context } = contextOf({ ok: false, message: 'Slack refused the post' });
    render(<ActionButton action={REWRITE} context={context} />);
    await press('Rewrite');
    expect(latestToast()).toMatchObject({ kind: 'failed', title: 'Slack refused the post' });
  });

  test('a call with a confirm asks first, and a refusal stays in the dialog', async () => {
    const { context, sent } = contextOf({ ok: false, message: 'Already deleted' });
    const action: ScreenAction = {
      ...REWRITE,
      label: 'Delete',
      confirm: {
        title: 'Delete these notes?',
        text: 'Gone for good.',
        confirm: 'Delete now',
        danger: true,
      },
    };
    render(<ActionButton action={action} context={context} />);
    await press('Delete');
    expect(sent).toEqual([]);
    expect(screen.getByRole('alertdialog', { name: 'Delete these notes?' })).toBeInTheDocument();
    await press('Delete now');
    expect(sent).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Already deleted');
  });

  test('a form sends its fields on top of its input, and a refusal shows in the dialog', async () => {
    const { context, sent } = contextOf({ ok: false, message: 'EDGAR is not in that channel' });
    const action: ScreenAction = {
      kind: 'form',
      label: 'Post to Slack',
      form: {
        title: 'Post to Slack',
        path: '/notes/4f9c/slack',
        input: { draft: '4f9c' },
        fields: [
          { kind: 'text', name: 'first', label: 'First line', value: 'Deployed!' },
          { kind: 'switch', name: 'attach', label: 'Attach the full notes', value: true },
        ],
        submit: 'Post',
      },
    };
    render(<ActionButton action={action} context={context} />);
    await press('Post to Slack');
    fireEvent.change(screen.getByRole('textbox', { name: 'First line' }), {
      target: { value: 'Out now' },
    });
    await press('Post');
    expect(sent).toEqual([
      { path: '/notes/4f9c/slack', input: { draft: '4f9c', first: 'Out now', attach: true } },
    ]);
    expect(screen.getByRole('alert')).toHaveTextContent('EDGAR is not in that channel');
  });
});
