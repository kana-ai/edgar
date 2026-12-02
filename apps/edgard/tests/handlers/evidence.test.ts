import { describe, expect, test } from 'bun:test';
import { saidOf } from '../../src/handlers/evidence';

const section = [
  '### Screenshots',
  '',
  '1 of 2 pages looks different.',
  '',
  '`/about.html` changed',
  '',
  '| Before | After |',
  '| --- | --- |',
  '| ![Before: /about.html](evidence:before-1.png) | ![After: /about.html](evidence:after-1.png) |',
  '',
  '- `/broken.html` had a picture before and has none now: it answered 500.',
].join('\n');

describe('saidOf', () => {
  test('keeps the words of each image in the order shown, and the lines a reader reads beside them', () => {
    const said = saidOf([{ mount: 'screens', section }]);
    expect([...said.labels]).toEqual([
      ['evidence/screens/before-1.png', 'Before: /about.html'],
      ['evidence/screens/after-1.png', 'After: /about.html'],
    ]);
    expect(said.notes).toEqual([
      '1 of 2 pages looks different.',
      '/about.html changed',
      '/broken.html had a picture before and has none now: it answered 500.',
    ]);
  });

  test('says which provider gave none, and leaves an image without words to its file name', () => {
    const said = saidOf([
      { mount: 'late', failure: 'error_evidence_late' },
      { mount: 'screens', section: '![ ](evidence:a.png)' },
    ]);
    expect(said.labels.size).toBe(0);
    expect(said.notes).toEqual([
      'The evidence from late could not be collected: error_evidence_late.',
    ]);
  });

  test('cuts long lines and labels, and many lines', () => {
    const long = `${'w'.repeat(900)}\n![${'l'.repeat(900)}](evidence:a.png)\n${'x\n'.repeat(90)}`;
    const said = saidOf([{ mount: 'screens', section: long }]);
    expect(said.notes).toHaveLength(60);
    expect(said.notes[0]).toBe('w'.repeat(300));
    expect(said.labels.get('evidence/screens/a.png')).toBe('l'.repeat(200));
  });
});
