import { describe, expect, test } from 'bun:test';
import { answerText } from '../../src/handlers/questions';

const options = [{ optionId: 'stop', label: 'Stop' }];

describe('answerText', () => {
  test('says the chosen option, the text, or both joined', () => {
    expect([
      answerText(options, { answer: 'stop' }),
      answerText(options, { text: ' later ' }),
      answerText(options, { answer: 'stop', text: 'enough' }),
    ]).toEqual(['Stop', 'later', 'Stop: enough']);
  });

  test('says nothing for an unknown option without text, or a payload it cannot read', () => {
    expect([
      answerText(options, { answer: 'other' }),
      answerText(options, { text: '  ' }),
      answerText('broken', 'broken'),
    ]).toEqual([undefined, undefined, undefined]);
  });
});
