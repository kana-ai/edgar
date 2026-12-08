import { describe, expect, test } from 'bun:test';
import { endedText, type Ending } from '../../src/delivery/endings';

describe('endedText', () => {
  test.each<readonly [Ending, string]>([
    [
      'failed',
      "This is a fault in me, not in this card, and it is recorded with EDGAR's own errors. If it looks like a one-off, retry the run from its page and I will pick it up again.",
    ],
    [
      'deadline',
      'If it was just a slow day, retry the run from its page and I will try again with a fresh deadline.',
    ],
    [
      'budget',
      'If it is worth more, retry the run from its page and it starts with a fresh budget.',
    ],
    ['unanswered', 'Once it has come, retry the run from its page and I will pick it up again.'],
    ['changed', 'Retry it to start again.'],
    [
      { stage: 'plan' },
      "If it needs longer, raise timeout_minutes under [stages.plan] in the project's edgar.toml, then retry the run from its page.",
    ],
  ])('hands a %p run back with what a person does next: a retry', (ending, next) => {
    expect(endedText(ending)).toStartWith('I stopped: ');
    expect(endedText(ending)).toEndWith(next);
  });

  test.each<readonly [Ending, string]>([
    [
      'crashed',
      'This is a fault in me, not in this card, and its run page shows where it broke off.',
    ],
    ['unknown', 'Look at the branch and the pull request before you decide on its run page.'],
  ])('hands a %s run back to a person, never with a retry it cannot take', (ending, next) => {
    expect(endedText(ending)).toEndWith(next);
    expect(endedText(ending)).not.toContain('retry');
  });

  test('says a step that reached its stage limit ran out of time, never that it was a fault in EDGAR', () => {
    expect(endedText({ stage: 'plan' })).toStartWith('I stopped: the plan stage ran out of time.');
    expect(endedText({ stage: 'plan' })).not.toContain('fault');
  });
});
