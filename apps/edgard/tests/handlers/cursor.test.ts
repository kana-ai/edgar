import { describe, expect, test } from 'bun:test';
import {
  decodeCursor,
  decodeSequenced,
  encodeCursor,
  encodeSequenced,
} from '../../src/handlers/cursor';

const position = {
  createdAt: new Date('2026-01-01T10:00:00.123Z'),
  id: '0195f0a0-0000-7000-8000-00000000ffff',
};

describe('cursor', () => {
  test('reads back the place it wrote, in 55 digits', () => {
    const cursor = encodeCursor(position);
    expect([cursor.length, /^[0-9]+$/.test(cursor), decodeCursor(cursor)]).toEqual([
      55,
      true,
      { ok: true, value: position },
    ]);
  });

  test('refuses digits of another length', () => {
    expect(decodeCursor('123')).toMatchObject({
      ok: false,
      error: { code: 'error_cursor_invalid', kind: 'invalid' },
    });
  });

  test('refuses an id past 128 bits', () => {
    expect(decodeCursor(`${'0'.repeat(16)}${'9'.repeat(39)}`)).toMatchObject({
      ok: false,
      error: { code: 'error_cursor_invalid' },
    });
  });

  test('refuses a time past the last date', () => {
    expect(decodeCursor(`${'9'.repeat(16)}${'0'.repeat(39)}`)).toMatchObject({
      ok: false,
      error: { code: 'error_cursor_invalid' },
    });
  });
});

describe('sequenced cursor', () => {
  test('reads back the place and number it wrote, in 64 digits', () => {
    const cursor = encodeSequenced({ ...position, n: 42 });
    expect([cursor.length, decodeSequenced(cursor)]).toEqual([
      64,
      { ok: true, value: { ...position, n: 42 } },
    ]);
  });

  test.each([
    ['a run list cursor', encodeCursor(position)],
    ['too few digits', '123'],
    ['one digit too many', `${encodeSequenced({ ...position, n: 1 })}0`],
  ])('refuses %s', (_case, cursor) => {
    expect(decodeSequenced(cursor)).toMatchObject({
      ok: false,
      error: { code: 'error_cursor_invalid' },
    });
  });
});
