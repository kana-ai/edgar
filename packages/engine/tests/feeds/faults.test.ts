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
  test('answers a clear or a count the database refused as a trouble fault', async () => {
    const run = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const options = { release: 'release', seconds: 60 };
    const fault = { kind: 'failed', stage: 'placement' } as const;
    const judged = await troubled(unreachable, run, 'deploy', undefined, options);
    const failed = await troubled(unreachable, run, 'deploy', fault, options);
    expect([judged?.stage, failed?.stage]).toEqual(['trouble', 'trouble']);
  });
});
