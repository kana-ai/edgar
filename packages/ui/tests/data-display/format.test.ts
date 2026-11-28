import { describe, expect, test } from 'bun:test';
import { formatAdded, formatCents, formatDuration, formatRemoved } from '#ui/data-display/format';

describe('formatCents', () => {
  test.each([
    [405, '$4.05'],
    [1200, '$12.00'],
    [0, '$0.00'],
    [99999, '$999.99'],
    [100000, '$1K'],
    [123456, '$1.2K'],
    [4567890, '$45.7K'],
    [900719925474, '$9B'],
  ] as const)('%d cents reads %s', (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });
});

describe('formatDuration', () => {
  test.each([
    [0, '0s'],
    [36, '36s'],
    [60, '1m'],
    [66, '1m 06s'],
    [156, '2m 36s'],
    [21 * 60, '21m'],
    [3600, '1h'],
    [3720, '1h 02m'],
    [3725, '1h 02m'],
    [-5, '0s'],
  ] as const)('%d seconds reads %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});

test('line counts use a true minus sign', () => {
  expect(formatAdded(118)).toBe('+118');
  expect(formatRemoved(12)).toBe('−12');
});
