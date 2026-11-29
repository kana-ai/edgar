import { describe, expect, test } from 'bun:test';
import { EvidenceImageName, RunEvidence } from '../../src/sources/evidence';

const shot = { name: 'desktop-light.png', contents: new Uint8Array([137, 80, 78, 71]) };

describe('RunEvidence', () => {
  test('takes a section and files with plain names', () => {
    const parsed = RunEvidence.safeParse({
      section: '### Screens\n![desktop](desktop-light.png)',
      files: [shot],
    });
    expect(parsed.success).toBe(true);
  });

  test('refuses a file name that leaves its folder, hides, or repeats', () => {
    for (const files of [
      [{ ...shot, name: '../escape.png' }],
      [{ ...shot, name: 'nested/shot.png' }],
      [{ ...shot, name: '.hidden' }],
      [shot, shot],
    ]) {
      expect(RunEvidence.safeParse({ section: '', files }).success).toBe(false);
    }
  });

  test('refuses a file over 5 MiB, text in place of bytes, and an unknown key', () => {
    const large = { ...shot, contents: new Uint8Array(5 * 1024 * 1024 + 1) };
    expect(RunEvidence.safeParse({ section: '', files: [large] }).success).toBe(false);
    expect(
      RunEvidence.safeParse({ section: '', files: [{ ...shot, contents: 'png' }] }).success,
    ).toBe(false);
    expect(RunEvidence.safeParse({ section: '', files: [], extra: true }).success).toBe(false);
  });

  test('refuses a section over 10000 characters', () => {
    expect(RunEvidence.safeParse({ section: 'a'.repeat(10_001), files: [] }).success).toBe(false);
  });
});

describe('EvidenceImageName', () => {
  test('takes 32 lowercase hex characters and an image extension, and nothing else', () => {
    const hex = '0123456789abcdef'.repeat(2);
    expect(
      ['png', 'jpg', 'webp'].map((kind) => EvidenceImageName.safeParse(`${hex}.${kind}`).success),
    ).toEqual([true, true, true]);
    for (const name of [
      `${hex}.svg`,
      `${hex.toUpperCase()}.png`,
      `${hex}a.png`,
      `../${hex}.png`,
      hex,
    ])
      expect(EvidenceImageName.safeParse(name).success).toBe(false);
  });
});
