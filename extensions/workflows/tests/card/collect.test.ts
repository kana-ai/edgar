import { err, ok, type EvidenceProvider, type EvidenceRequest } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { collectSeconds, evidenceSeconds } from '../../src/card/catalog';
import { collected } from '../../src/card/collect';
import { cardToPr } from '../../src/card/workflow';
import { Vetted } from '../../src/shared/state';
import { drive, ports, run, world } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'The button submits twice',
    body: 'Clicking it once sends two requests.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

const plain: EvidenceProvider = {
  collect: async () => ok({ section: 'Checked by hand.', files: [] }),
};

const shown = { mount: 'plain', section: 'Checked by hand.', files: [] };

/** A provider that ignores its signal and never answers. */
const stuck: EvidenceProvider = { collect: () => new Promise(() => undefined) };

/**
 * Asks providers for the evidence of a vetted change.
 * @param providers The providers, by mount id.
 * @param seconds How long they may take together.
 * @param signal Stops the step.
 * @param missed Hears why each missing evidence is missing.
 * @returns What each provider gave.
 */
async function evidenceOf(
  providers: Readonly<Record<string, EvidenceProvider>>,
  seconds: number = collectSeconds,
  signal: AbortSignal = new AbortController().signal,
  missed: string[] = [],
) {
  const state = world();
  const flow = cardToPr(ports(state));
  if (!flow.ok) throw new Error(flow.error.code);
  state.evidence.set('first', plain);
  await drive(flow.value, state, team);
  const vetted = Vetted.parse(state.stored.get('evidence'));
  const answer = await collected(
    {
      evidence: new Map(Object.entries(providers)),
      keep: async () => ok({}),
      missed: (_context, mount, failure) => {
        missed.push(`${mount} ${failure.code}`);
      },
    },
    { runId: run, step: 'evidence' },
    vetted,
    signal,
    seconds,
  );
  if (!answer.ok) throw new Error(answer.error.kind);
  return answer.value.evidence;
}

describe('collected', () => {
  test('a provider that throws, at once or later, leaves its code, and the next one still shows', async () => {
    const evidence = await evidenceOf({
      now: {
        collect: () => {
          throw new Error('broken');
        },
      },
      later: { collect: () => Promise.reject(new Error('broken')) },
      plain,
    });
    expect(evidence).toEqual([
      { mount: 'now', failure: 'error_evidence_threw' },
      { mount: 'later', failure: 'error_evidence_threw' },
      shown,
    ]);
  });

  test('a provider that ignores its signal is left behind at its share of the time, and the next one still shows', async () => {
    const evidence = await evidenceOf({ stuck, plain }, 0.1);
    expect(evidence).toEqual([{ mount: 'stuck', failure: 'error_evidence_late' }, shown]);
  });

  test('a provider that answers past its time is never shown', async () => {
    const late: EvidenceProvider = {
      collect: async (request) => {
        await new Promise((resolve) => request.signal.addEventListener('abort', resolve));
        await Bun.sleep(500);
        return ok({ section: 'Too late.', files: [] });
      },
    };
    const evidence = await evidenceOf({ late, plain }, 0.1);
    expect(evidence).toEqual([{ mount: 'late', failure: 'error_evidence_late' }, shown]);
  });

  test('a provider told to stop can still hand over what it has', async () => {
    const partial: EvidenceProvider = {
      collect: async (request) => {
        await new Promise((resolve) => request.signal.addEventListener('abort', resolve));
        return ok({ section: 'One of two.', files: [] });
      },
    };
    const evidence = await evidenceOf({ partial, plain }, 1);
    expect(evidence).toEqual([{ mount: 'partial', section: 'One of two.', files: [] }, shown]);
  });

  test('a provider hears that its time is over', async () => {
    const heard: EvidenceRequest[] = [];
    await evidenceOf(
      {
        stuck: {
          collect: (request) => {
            heard.push(request);
            return new Promise(() => undefined);
          },
        },
      },
      0.05,
    );
    expect(heard.map((request) => request.signal.aborted)).toEqual([true]);
  });

  test('a stopped step asks no provider', async () => {
    const asked: string[] = [];
    const evidence = await evidenceOf(
      {
        screens: {
          collect: async () => {
            asked.push('screens');
            return err({
              code: 'error_unexpected',
              kind: 'unavailable',
              message: 'no answer',
              fix: 'none',
              retry: 'permanent',
              progress: 'refused',
              provider: 'fake',
              operation: 'collect',
              vendorCode: undefined,
              target: undefined,
              cause: undefined,
            });
          },
        },
      },
      collectSeconds,
      AbortSignal.abort(),
    );
    expect(asked).toEqual([]);
    expect(evidence).toEqual([{ mount: 'screens', failure: 'error_evidence_late' }]);
  });

  test('the host hears why each missing evidence is missing, and nothing of one that shows', async () => {
    const missed: string[] = [];
    await evidenceOf(
      {
        broken: { collect: () => Promise.reject(new Error('broken')) },
        wrong: { collect: async () => ok({ section: 'x'.repeat(10_001), files: [] }) },
        plain,
        stuck,
      },
      0.2,
      undefined,
      missed,
    );
    expect(missed).toEqual([
      'broken error_evidence_threw',
      'wrong error_evidence_invalid',
      'stuck error_evidence_late',
    ]);
  });

  test('the providers end before the step does, so the step always answers', () => {
    expect([collectSeconds, evidenceSeconds]).toEqual([20 * 60, 25 * 60]);
  });
});
