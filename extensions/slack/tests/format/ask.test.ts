import { describe, expect, test } from 'bun:test';
import { askBlocks, askText, buttons } from '../../src/format/ask';

const card = { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined };

describe('buttons', () => {
  test('offers at most five answers, marking the recommended one', () => {
    const options = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, label: id.toUpperCase() }));
    const shown = buttons({ kind: 'question', questionId: 'q-1', options, recommended: 'b' });
    expect(shown).toHaveLength(5);
    expect(shown[1]).toEqual({
      type: 'button',
      action_id: 'edgar_1',
      text: { type: 'plain_text', text: 'B (recommended)' },
      value: '{"k":"answer","q":"q-1","o":"b"}',
      style: 'primary',
    });
    expect(shown[0]).not.toHaveProperty('style');
  });

  test('asks for an approval of one version with Approve and Deny', () => {
    expect(buttons({ kind: 'approval', approvalId: 'deploy-7', version: 3 })).toMatchObject([
      { value: '{"k":"approval","a":"deploy-7","v":3,"d":"approve"}', style: 'primary' },
      { value: '{"k":"approval","a":"deploy-7","v":3,"d":"deny"}', style: 'danger' },
    ]);
  });
});

describe('askText and askBlocks', () => {
  test('tags who can act, then shows the card and the question', () => {
    const people = [
      [{ name: 'Ada', email: 'ada@example.com' }, 'U0ADA00001'],
      [{ name: 'bob@example.com', email: undefined }, undefined],
    ] as const;
    expect(askText(card, 'Ship <it>?', 'The long question.', people)).toBe(
      'For <@U0ADA00001>, *bob*:\nENG-1 - Fix it\nRequires a human: Ship &lt;it&gt;?',
    );
  });

  test('says any other answer goes in the thread, for a question only', () => {
    const question = {
      kind: 'question',
      questionId: 'q',
      options: [],
      recommended: undefined,
    } as const;
    expect(askBlocks('text', question)).toMatchObject([
      { type: 'section' },
      { type: 'actions' },
      { type: 'context' },
    ]);
    expect(askBlocks('text', { kind: 'approval', approvalId: 'a', version: 1 })).toHaveLength(2);
  });
});
