import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AnswerScreen,
  type AnswerOutcome,
  type AnswerScreenProps,
} from '#ui/screens/decide/answer-screen';
import type { Answer } from '#ui/screens/decide/types';
import { QUESTION_RUN, STAGING_QUESTION, storyNav } from '#ui/screens/fixtures/index';

const props = (over: Partial<AnswerScreenProps> = {}): AnswerScreenProps => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  question: STAGING_QUESTION,
  summary: QUESTION_RUN,
  onAnswer: () => ({ ok: true, value: null }),
  onLater: () => undefined,
  onPrevious: () => undefined,
  onNext: () => undefined,
  onOpenRun: () => undefined,
  ...over,
});

/**
 * Draws the answer screen over the staging question, answering with what the test gives.
 * @param outcome What the answer comes back with.
 * @returns The mock that records each answer sent.
 */
function drawn(outcome: AnswerOutcome) {
  const onAnswer = mock((_answer: Answer): AnswerOutcome => outcome);
  render(<AnswerScreen {...props({ onAnswer })} />);
  return onAnswer;
}

/**
 * Types an instruction and sends the answer.
 * @param text The instruction.
 */
function sendWith(text: string): void {
  fireEvent.change(screen.getByRole('textbox', { name: 'Instruction' }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: /Send/ }));
}

const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(name) });

describe('AnswerScreen', () => {
  test('the recommended answer starts picked, with what speaks for and against it', () => {
    render(<AnswerScreen {...props()} />);
    expect(radio('staging-eu-2').getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByRole('list', { name: 'For and against staging-eu-2' }).children,
    ).toHaveLength(3);
  });

  test('sends the picked option with the instruction typed beside it, and keeps the option picked', () => {
    const onAnswer = drawn({ ok: true, value: null });
    fireEvent.click(radio('staging-us-1'));
    sendWith('  Take a snapshot first ');
    expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual([
      { kind: 'option', id: 'staging-us-1', text: 'Take a snapshot first' },
    ]);
    expect(screen.getByText(/staging-us-1: Take a snapshot first/)).toBeInTheDocument();
  });

  test('sends the option alone when no instruction is typed', () => {
    const onAnswer = drawn({ ok: true, value: null });
    fireEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual([
      { kind: 'option', id: 'staging-eu-2' },
    ]);
  });

  test("shows the server's refusal and leaves the question open", () => {
    const refusal =
      'Question 7 cannot take this answer. Choose one of its options: "Ship as it is", "Stop".';
    drawn({ ok: false, error: refusal });
    sendWith('Open it anyway');
    expect(screen.getByRole('alert').textContent).toBe(refusal);
    expect(screen.getByRole('textbox', { name: 'Instruction' })).toHaveValue('Open it anyway');
    expect(screen.getByRole('radiogroup', { name: 'Answers' })).toBeTruthy();
  });

  test('the last question offers no next question, however much else waits on you', () => {
    render(
      <AnswerScreen
        {...props({
          waitingCount: 4,
          question: { ...STAGING_QUESTION, position: { index: 3, total: 3 } },
        })}
        answered="staging-eu-2"
      />,
    );
    expect(screen.queryByRole('button', { name: /Next question J/ })).toBeNull();
    expect(screen.getByText('2 left waiting on you')).toBeTruthy();
  });

  test('an answer before the last offers the next question', () => {
    render(<AnswerScreen {...props({ waitingCount: 0 })} answered="staging-eu-2" />);
    expect(screen.getByRole('button', { name: /Next question J/ })).toBeTruthy();
  });
});

describe('AnswerScreen ticket links', () => {
  test('the question, its run and the answered card link the ticket to its tracker in a new tab', () => {
    const ticketHref = 'https://linear.app/acme/issue/PLAT-418';
    const question = { ...STAGING_QUESTION, ticketHref };
    const opened = (link: HTMLElement) => [
      link.getAttribute('href'),
      link.getAttribute('target'),
      link.getAttribute('rel'),
    ];
    const { unmount } = render(
      <AnswerScreen {...props({ question, summary: { ...QUESTION_RUN, ticketHref } })} />,
    );
    expect(screen.getAllByRole('link', { name: 'PLAT-418' }).map(opened)).toEqual([
      [ticketHref, '_blank', 'noreferrer'],
      [ticketHref, '_blank', 'noreferrer'],
    ]);
    unmount();
    render(<AnswerScreen {...props({ question })} answered="staging-eu-2" />);
    expect(screen.getAllByRole('link', { name: 'PLAT-418' })).toHaveLength(2);
  });
});
