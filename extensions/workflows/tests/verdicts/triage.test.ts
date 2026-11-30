import { operationId, upstreamId } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { defaultStreak, judge, parseTriage, seenWrite } from '../../src/verdicts/triage';

const commit = { kind: 'commit', repository: 'octo/example', sha: 'a'.repeat(40) } as const;

describe('parseTriage', () => {
  test('a well-formed answer keeps its decision, reason and facts', () => {
    const answer = { decision: 'work' as const, reason: 'The button is broken.', facts: [commit] };
    expect(parseTriage(answer)).toEqual({ ...answer, issues: [] });
  });

  test('a malformed answer goes to a person, with the issue paths and never the values', () => {
    const verdict = parseTriage({ decision: 'hidden-value', reason: '', facts: [{ kind: 'x' }] });
    expect(verdict.decision).toBe('person');
    expect(verdict.reason).toStartWith('The triage answer could not be read (');
    expect(verdict.reason).toEndWith(
      '), so a person should decide whether Edgar works on the card.',
    );
    expect(verdict.facts).toEqual([]);
    expect(verdict.issues.map((issue) => issue.path).toSorted()).toEqual([
      'decision',
      'facts.0.kind',
      'reason',
    ]);
    expect(JSON.stringify(verdict)).not.toContain('hidden-value');
  });

  test('an unknown key and a non-object answer are malformed too', () => {
    const extra = parseTriage({ decision: 'work', reason: 'r', facts: [], secret: 'hidden-key' });
    expect(extra.decision).toBe('person');
    expect(extra.issues).toEqual([{ path: 'the top level', code: 'unrecognized_keys' }]);
    expect(JSON.stringify(extra)).not.toContain('hidden-key');
    const bare = parseTriage('work');
    expect(bare.decision).toBe('person');
    expect(bare.issues).toEqual([{ path: 'the top level', code: 'invalid_type' }]);
    expect(bare.reason).toBe(
      'The triage answer could not be read (the top level), so a person should decide whether Edgar works on the card.',
    );
  });

  test.each(['work', 'nothing'] as const)('%p keeps its reason', (decision) => {
    const answer = {
      decision,
      reason: 'Which form should it submit? 1. Login 2. Signup',
      facts: [],
    };
    expect(parseTriage(answer)).toEqual({ ...answer, issues: [] });
  });

  test.each(['decline', 'ask'])(
    '%p is not a decision: it is unreadable, so a person',
    (decision) => {
      const verdict = parseTriage({
        decision,
        reason: 'It asks for a meeting.',
        facts: [],
      });
      expect(verdict.decision).toBe('person');
      expect(verdict.issues).toEqual([{ path: 'decision', code: 'invalid_value' }]);
    },
  );
});

describe('judge', () => {
  test('stops after the default number of cards in a row that changed nothing', () => {
    const nothing = Array.from({ length: defaultStreak }, () => 'nothing' as const);
    expect(judge(nothing)).toEqual({ stop: true, streak: 5 });
    expect(judge(['changed', ...nothing.slice(1)])).toEqual({ stop: false, streak: 4 });
  });

  test('a card that changed something resets the streak', () => {
    expect(judge(['nothing', 'nothing', 'nothing', 'nothing', 'nothing', 'changed'])).toEqual({
      stop: false,
      streak: 0,
    });
    expect(judge([])).toEqual({ stop: false, streak: 0 });
  });

  test('the limit is configurable, and a limit below one is a bug', () => {
    expect(judge(['changed', 'nothing', 'nothing'], 2)).toEqual({ stop: true, streak: 2 });
    expect(() => judge([], 0)).toThrow(RangeError);
    expect(() => judge([], 1.5)).toThrow(RangeError);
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
