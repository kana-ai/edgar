import { describe, expect, test } from 'bun:test';
import { builtInOwedTarget } from '../../src/workflows/builtin';
import type { OwedWrite } from '../../src/delivery/owed';

const write: OwedWrite = {
  id: '01900000-0000-7000-8000-000000000002',
  extension: 'github',
  target: 'octo/example#12',
  slot: 'comment:opened',
  desired: 'Opened.',
  version: 1,
  runId: null,
  attempts: 1,
  possiblySent: false,
  lease: { epoch: 1, tokenHash: Buffer.from('hash') },
};

describe('builtInOwedTarget', () => {
  test('fails a write for a mount no tracker serves with a code and a message naming the mount and slot', async () => {
    const sent = await builtInOwedTarget.write(write, new AbortController().signal);
    expect(sent).toMatchObject({
      ok: false,
      error: {
        code: 'error_owed_unroutable',
        kind: 'not_found',
        retry: 'permanent',
        progress: 'not_sent',
        message:
          'No mounted tracker takes writes for github, so the comment:opened write had nowhere to go.',
      },
    });
    expect(await builtInOwedTarget.find(write, new AbortController().signal)).toMatchObject({
      ok: false,
      error: { code: 'error_owed_unroutable' },
    });
  });
});
