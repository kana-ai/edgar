import { describe, expect, test } from 'bun:test';
import { isMultiplexed, linesOf } from '../../src/logs/frames';
import { frame } from '../fixtures/engine';

const encode = (text: string) => new TextEncoder().encode(text);

describe('isMultiplexed', () => {
  test.each([
    ['application/vnd.docker.multiplexed-stream', encode('hello'), true],
    ['application/vnd.docker.raw-stream', frame(1, 'x'), false],
    [null, frame(2, 'x'), true],
    [null, encode('2026-11-28T05:00:00Z hello'), false],
    [null, encode('abc'), false],
  ])('reads %p over its body as %p', (type, bytes, expected) => {
    expect(isMultiplexed(type, bytes)).toBe(expected);
  });
});

describe('linesOf', () => {
  test('splits frames into lines with their streams', () => {
    const bytes = new Uint8Array([...frame(1, 'one\n'), ...frame(2, 'two\nthree\n')]);
    expect(linesOf(bytes, true, false)).toEqual([
      { stream: 'stdout', text: 'one' },
      { stream: 'stderr', text: 'two' },
      { stream: 'stderr', text: 'three' },
    ]);
  });

  test('joins a line split over frames of one stream', () => {
    const bytes = new Uint8Array([...frame(1, 'lo'), ...frame(2, 'err\n'), ...frame(1, 'ng\n')]);
    expect(linesOf(bytes, true, false)).toEqual([
      { stream: 'stderr', text: 'err' },
      { stream: 'stdout', text: 'long' },
    ]);
  });

  test('drops a frame and a line the budget cut, for the next read to take whole', () => {
    const whole = new Uint8Array([...frame(1, 'one\n'), ...frame(1, 'two\n')]);
    expect(linesOf(whole.subarray(0, whole.length - 2), true, true)).toEqual([
      { stream: 'stdout', text: 'one' },
    ]);
    expect(linesOf(new Uint8Array(frame(1, 'one\npart')), true, true)).toEqual([
      { stream: 'stdout', text: 'one' },
    ]);
  });

  test('keeps a last line without a newline when the body is whole', () => {
    expect(linesOf(frame(1, 'one\nlast'), true, false)).toEqual([
      { stream: 'stdout', text: 'one' },
      { stream: 'stdout', text: 'last' },
    ]);
  });

  test('splits a TTY raw stream into stdout lines, dropping carriage returns', () => {
    expect(linesOf(encode('a\r\nb\nc'), false, false)).toEqual([
      { stream: 'stdout', text: 'a' },
      { stream: 'stdout', text: 'b' },
      { stream: 'stdout', text: 'c' },
    ]);
    expect(linesOf(encode('a\nb'), false, true)).toEqual([{ stream: 'stdout', text: 'a' }]);
  });
});
