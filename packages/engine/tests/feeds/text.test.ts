import { describe, expect, test } from 'bun:test';
import { cleanedText, readableTitle, sameText } from '../../src/feeds/text';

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
