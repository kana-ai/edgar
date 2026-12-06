import { operationId, upstreamId } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { Confirmed } from '../../src/card/triage';
import {
  parseTriage,
  ProposedClose,
  seenWrite,
  otherName,
  waitable,
  waitLimit,
} from '../../src/verdicts/triage';

const commit = { kind: 'commit', repository: 'octo/example', sha: 'a'.repeat(40) } as const;

describe('parseTriage', () => {
  test("keeps what a person's act takes, and drops a value it does not know, so it never sinks the answer", () => {
    const answer = { decision: 'person', reason: 'A setting.', facts: [], ask: 'Turn it on.' };
    expect(parseTriage({ ...answer, needs: 'risk' })).toMatchObject({ needs: 'risk' });
    expect(parseTriage({ ...answer, needs: 'later' })).not.toHaveProperty('needs');
    expect(parseTriage({ ...answer, needs: 'later' }).decision).toBe('person');
  });

  test('a well-formed answer keeps its decision, reason and facts', () => {
    const answer = { decision: 'work' as const, reason: 'The button is broken.', facts: [commit] };
    expect(parseTriage(answer)).toEqual({ ...answer, unreadable: 0, issues: [] });
  });

  test('an answer without facts cites none, and its decision stands', () => {
    const verdict = parseTriage({ decision: 'nothing', reason: 'Already fixed.' });
    expect(verdict).toEqual({
      decision: 'nothing',
      reason: 'Already fixed.',
      facts: [],
      unreadable: 0,
      issues: [],
    });
  });

  test('a malformed answer is worked, so the planner decides and nobody is asked, with the issue paths and never the values', () => {
    const verdict = parseTriage({ decision: 'hidden-value', reason: '', facts: [] });
    expect(verdict.decision).toBe('work');
    expect(verdict.reason).toStartWith('The triage answer could not be read (');
    expect(verdict.reason).toEndWith(
      '), so Edgar plans the card and the plan decides whether it needs a change.',
    );
    expect(verdict.facts).toEqual([]);
    expect(verdict.issues.map((issue) => issue.path).toSorted()).toEqual(['decision', 'reason']);
    expect(JSON.stringify(verdict)).not.toContain('hidden-value');
  });

  test('a fact that matches no kind is left out and counted, and the decision stands', () => {
    const verdict = parseTriage({
      decision: 'nothing',
      reason: 'Already fixed.',
      facts: [commit, { kind: 'pull', number: 12 }, 'a commit'],
    });
    expect(verdict).toEqual({
      decision: 'nothing',
      reason: 'Already fixed.',
      facts: [commit],
      unreadable: 2,
      issues: [],
    });
  });

  test('a reason past 1000 characters is cut at a word, never refused', () => {
    const verdict = parseTriage({ decision: 'work', reason: 'word '.repeat(400), facts: [] });
    expect(verdict.decision).toBe('work');
    expect(verdict.issues).toEqual([]);
    expect(verdict.reason.length).toBeLessThanOrEqual(1000);
  });

  test('an unknown key and a non-object answer are malformed too', () => {
    const extra = parseTriage({ decision: 'work', reason: 'r', facts: [], secret: 'hidden-key' });
    expect(extra.decision).toBe('work');
    expect(extra.issues).toEqual([{ path: 'the top level', code: 'unrecognized_keys' }]);
    expect(JSON.stringify(extra)).not.toContain('hidden-key');
    const bare = parseTriage('work');
    expect(bare.decision).toBe('work');
    expect(bare.issues).toEqual([{ path: 'the top level', code: 'invalid_type' }]);
    expect(bare.reason).toBe(
      'The triage answer could not be read (the top level), so Edgar plans the card and the plan decides whether it needs a change.',
    );
  });

  test.each(['work', 'nothing'] as const)('%p keeps its reason', (decision) => {
    const answer = {
      decision,
      reason: 'Which form should it submit? 1. Login 2. Signup',
      facts: [],
    };
    expect(parseTriage(answer)).toEqual({ ...answer, unreadable: 0, issues: [] });
  });

  test('a review with its pull request keeps the pull request', () => {
    const verdict = parseTriage({
      decision: 'review',
      reason: 'Review it.',
      facts: [],
      pull: { repository: 'octo/example', number: 7 },
    });
    expect(verdict).toEqual({
      decision: 'review',
      reason: 'Review it.',
      facts: [],
      pull: { repository: 'octo/example', number: 7 },
      unreadable: 0,
      issues: [],
    });
  });

  test.each([
    ['no pull request', {}],
    ['a pull request with no number', { pull: { repository: 'octo/example' } }],
    ['a pull request in a malformed repository', { pull: { repository: 'example', number: 7 } }],
  ])('a review with %s is malformed, so a person', (_name, extra) => {
    const verdict = parseTriage({ decision: 'review', reason: 'Review it.', facts: [], ...extra });
    expect(verdict.decision).toBe('work');
    expect(verdict.pull).toBeUndefined();
    expect(verdict.issues.some((issue) => issue.path.startsWith('pull'))).toBe(true);
  });

  test.each(['decline', 'ask'])(
    '%p is not a decision: it is unreadable, so a person',
    (decision) => {
      const verdict = parseTriage({
        decision,
        reason: 'It asks for a meeting.',
        facts: [],
      });
      expect(verdict.decision).toBe('work');
      expect(verdict.issues).toEqual([{ path: 'decision', code: 'invalid_value' }]);
    },
  );
  test('a move keeps the file it names as its proof, and leaves out a proof it cannot read', () => {
    const move = { decision: 'move', reason: 'It is in api.', project: 'api' } as const;
    const proof = { repository: 'octo/api', path: 'src/stats.go', quote: 'func ingest()' } as const;
    expect(parseTriage({ ...move, proof }).proof).toEqual(proof);
    const bad = parseTriage({ ...move, proof: { repository: 'not a repository', path: '' } });
    expect([bad.decision, bad.proof, bad.issues]).toEqual(['move', undefined, []]);
  });

  test('a wait keeps the run it names', () => {
    const run = 'https://example.com/octo/example/issues/9';
    const verdict = parseTriage({ decision: 'wait', reason: 'Its run has not planned.', run });
    expect(verdict).toMatchObject({ decision: 'wait', run, issues: [] });
  });

  test('a wait that names no run is malformed, so the card is worked', () => {
    const verdict = parseTriage({ decision: 'wait', reason: 'Its run has not planned.' });
    expect(verdict.decision).toBe('work');
    expect(verdict.issues.map((issue) => issue.path)).toEqual(['run']);
  });
});

describe('seenWrite', () => {
  test('builds the seen reaction owed before the model runs', () => {
    const target = upstreamId.parse('octo/example#12');
    const operation = operationId('row-1', 1);
    const queuedAt = new Date('2026-01-02T03:04:05Z');
    expect(seenWrite(target, operation, queuedAt)).toEqual({
      operationId: operation,
      target,
      slot: 'reaction:seen',
      desired: 'eyes',
      queuedAt,
    });
  });
});

describe('waitable', () => {
  const others = [{ title: 'Bump tar', url: 'https://tracker.example/card/7' }];

  test('names a waiting card whatever its case, spaces or trailing slash', () => {
    expect(waitable({ others }, ' HTTPS://tracker.example/card/7/ ')).toBe(true);
  });

  test('refuses a card that is not listed, no card, or a run that waited its limit', () => {
    expect(waitable({ others }, 'https://tracker.example/card/8')).toBe(false);
    expect(waitable({ others }, undefined)).toBe(false);
    expect(waitable({ others, waits: waitLimit }, 'https://tracker.example/card/7')).toBe(false);
  });

  test('names a card with no link by its key, else by its title, as triage lists it', () => {
    const named = [
      { title: 'Errors on checkout', key: 'ABC-123' },
      { title: 'Timeouts on search' },
    ];
    expect(waitable({ others: named }, 'abc-123')).toBe(true);
    expect(waitable({ others: named }, 'Timeouts on search')).toBe(true);
    expect(waitable({ others: named }, 'Errors on checkout')).toBe(false);
  });

  test('names a card by its title cut to the 600 characters triage may name it with', () => {
    const title = 'x'.repeat(700);
    expect(otherName({ title })).toBe('x'.repeat(600));
    expect(waitable({ others: [{ title }] }, 'x'.repeat(600))).toBe(true);
  });

  test('refuses a card whose run has planned', () => {
    const planned = [
      { title: 'Bump tar', url: 'https://tracker.example/card/7', paths: ['yarn.lock'] },
    ];
    expect(waitable({ others: planned }, 'https://tracker.example/card/7')).toBe(false);
  });
});

describe('a proposed close', () => {
  const note = 'Every caller passes a constant';
  const line = { repository: 'octo/example', path: 'src/query.ts', quote: 'return run(QUERY)' };

  test('stored before proofs were asked for still parses, with no proof lines, so it is never taken', () => {
    expect(ProposedClose.parse({ note, reason: 'unused' })).toEqual({
      note,
      reason: 'unused',
      proof: [],
    });
  });

  test('a reply stored before closes were checked still parses, and proves no close', () => {
    expect(Confirmed.parse({ text: '{}' }).proven).toBeUndefined();
  });

  test.each([
    ['a risk someone must accept', { note, reason: 'accepted', proof: [line] }],
    [
      'six proof lines',
      { note, reason: 'inaccurate', proof: Array.from({ length: 6 }, () => line) },
    ],
  ])('is left out of the answer for %s, and the decision stands', (_case, close) => {
    const verdict = parseTriage({ decision: 'person', reason: 'Wrong.', facts: [], close });
    expect(verdict.decision).toBe('person');
    expect(verdict.close).toBeUndefined();
  });

  test('keeps from one to five proof lines', () => {
    const proof = Array.from({ length: 5 }, () => line);
    const verdict = parseTriage({
      decision: 'person',
      reason: 'Wrong.',
      close: { note, reason: 'unused', proof },
    });
    expect(verdict.close?.proof).toHaveLength(5);
  });
});
