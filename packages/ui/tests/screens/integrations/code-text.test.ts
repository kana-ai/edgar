import { describe, expect, test } from 'bun:test';
import { splitCode } from '#ui/screens/integrations/index';

describe('splitCode', () => {
  test('marks the parts between backticks as code', () => {
    expect(splitCode('From `edgar.config.ts` · checked 10:20')).toEqual([
      { text: 'From ', code: false },
      { text: 'edgar.config.ts', code: true },
      { text: ' · checked 10:20', code: false },
    ]);
  });

  test('leaves text without backticks whole', () => {
    expect(splitCode('Nothing connected yet')).toEqual([
      { text: 'Nothing connected yet', code: false },
    ]);
  });
});
