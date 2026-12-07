import { describe, expect, test } from 'bun:test';
import {
  cleanedText,
  markdownNeutral,
  readableTitle,
  sameText,
  sameWords,
} from '../../src/feeds/text';

describe('readableTitle', () => {
  test('keeps a lone surrogate out of a cut summary', () => {
    const title = readableTitle(JSON.stringify({ ab: '🔥'.repeat(60) }));
    expect(title.isWellFormed()).toBe(true);
    expect(title.endsWith('…')).toBe(true);
  });

  test('looks one level down for the named string', () => {
    expect(readableTitle('{"error":{"message":"x"}}')).toBe('x');
    expect(readableTitle('{"title":"top","error":{"message":"x"}}')).toBe('top');
  });
});

describe('cleanedText', () => {
  test('bounds the original title that leads the body, so a huge title never pushes the real body out', () => {
    const huge = JSON.stringify({ message: 'short', filler: 'a'.repeat(70_000) });
    const text = cleanedText(huge, 'The real body.');
    expect(text.title).toBe('short');
    expect(text.body.endsWith('\n\nThe real body.')).toBe(true);
    expect(Buffer.byteLength(text.body)).toBeLessThan(4096 + 100);
  });
});

describe('sameText', () => {
  const raw = '{"message":"Disk is almost full"}';
  const today = cleanedText(raw, 'Body.');

  test('matches a text stored before the cleaning, as it is and as cleaned today', () => {
    expect(sameText({ title: raw, body: 'Body.' }, today)).toBe(true);
    expect(sameText(today, today)).toBe(true);
  });

  test('tells a real edit, and a missing stored text', () => {
    expect(sameText({ title: raw, body: 'Body changed.' }, today)).toBe(false);
    expect(sameText({ title: '{"message":"Other"}', body: 'Body.' }, today)).toBe(false);
    expect(sameText({ title: null, body: null }, today)).toBe(false);
  });
});

describe('markdownNeutral', () => {
  const sent =
    'EDGAR is working on this item from app-reports: https://u.example.com/a_1\n\n* first\n+ second';

  test('reads a text a tracker stored in its own markdown as the text sent', () => {
    const stored =
      'EDGAR is working on this item from app\\-reports: [https://u.example.com/a\\_1](<https://u.example.com/a_1>)  \n\n\n\n- first\n- second\n';
    expect(markdownNeutral(stored)).toBe(markdownNeutral(sent));
    expect(markdownNeutral('[https://u.example.com](https://u.example.com)')).toBe(
      'https://u.example.com',
    );
  });

  test('drops the angle brackets a tracker puts around every link target, and keeps the link text', () => {
    const filed = '[actions/setup-node](https://github.com/actions/setup-node)';
    const stored = '[actions/setup-node](<https://github.com/actions/setup-node>)';
    expect(markdownNeutral(stored)).toBe(filed);
    expect(sameWords({ title: 'Bump', body: stored }, cleanedText('Bump', filed))).toBe(true);
  });

  test('keeps a link whose text is not its target, and words a person added', () => {
    expect(markdownNeutral('[the report](<https://u.example.com>)')).toBe(
      '[the report](https://u.example.com)',
    );
    expect(markdownNeutral(`${sent}\n\nOnly on Safari.`)).not.toBe(markdownNeutral(sent));
  });

  test('tells the same words apart from a changed title through sameWords', () => {
    const item = cleanedText('Checkout fails', '- first');
    expect(sameWords({ title: 'Checkout fails', body: '* first' }, item)).toBe(true);
    expect(sameWords({ title: 'Checkout broke', body: '* first' }, item)).toBe(false);
  });
});
