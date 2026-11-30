import { afterAll, describe, expect, test } from 'bun:test';
import { createDatabase, defaultSessionLimits, parseDatabaseURL } from '@edgar/database';
import { troubled } from '../../src/feeds/faults';

const url = parseDatabaseURL('postgres://edgar:edgar@127.0.0.1:1/edgar', 'test URL');
if (!url.ok) throw new Error('the unreachable test URL does not parse');
const unreachable = createDatabase({ ...defaultSessionLimits, url: url.value, poolSize: 1 });

afterAll(async () => {
  await unreachable.destroy();
});

describe('troubled', () => {
  test('answers a clear the database refused as a trouble fault, and tries again on the next good pass', async () => {
    const run = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const streaks = new Map<string, number>([[run, 3]]);
    const options = { streaks, release: 'release' };
    const first = await troubled(unreachable, run, 'deploy', undefined, options);
    const second = await troubled(unreachable, run, 'deploy', undefined, options);
    expect([first?.stage, second?.stage, streaks.get(run)]).toEqual(['trouble', 'trouble', 3]);
  });
});
