import { describe, expect, test } from 'bun:test';
import { levelOf } from '../../src/logs/level';

describe('levelOf', () => {
  test.each([
    ['{"level":"error","msg":"boom"}', 'stdout', 'error'],
    ['{"severity":"WARNING","message":"slow"}', 'stdout', 'warning'],
    ['{"level":50,"msg":"pino error"}', 'stdout', 'error'],
    ['{"level":60,"msg":"pino fatal"}', 'stdout', 'critical'],
    ['{"level":30,"msg":"ERROR in text but info level"}', 'stderr', 'info'],
    ['{"lvl":"crit"}', 'stdout', 'critical'],
    ['time=now level=error msg="db down"', 'stdout', 'error'],
    ['level="warn" msg=slow', 'stdout', 'warning'],
    ['2026/11/28 05:00:00 [error] 7#7: connect() failed', 'stderr', 'error'],
    ['ERROR: relation "users" does not exist', 'stderr', 'error'],
    ['FATAL: the database system is shutting down', 'stderr', 'critical'],
    ['panic: runtime error: index out of range', 'stderr', 'critical'],
    ['Traceback (most recent call last):', 'stderr', 'error'],
    ['TypeError: cannot read properties of undefined', 'stderr', 'error'],
    ['WARN pool almost full', 'stdout', 'warning'],
    ['DEBUG cache hit', 'stdout', 'debug'],
    ['INFO listening on 8080', 'stderr', 'info'],
    ['GET /health 200', 'stdout', 'info'],
    ['something went to stderr', 'stderr', 'warning'],
    ['{not json', 'stdout', 'info'],
    ['an error happened in lower case', 'stdout', 'info'],
  ] as const)('reads %p on %s as %s', (text, stream, expected) => {
    expect(levelOf(text, stream)).toBe(expected);
  });
});
