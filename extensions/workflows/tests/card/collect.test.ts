import {
  err,
  ok,
  type EvidenceProvider,
  type EvidenceRequest,
  type ProviderError,
  type SandboxProgram,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { collectSeconds, evidenceSeconds } from '../../src/card/catalog';
import { collected, retaken, seenOf } from '../../src/card/collect';
import { cardToPr } from '../../src/card/workflow';
import { Drafted, Vetted } from '../../src/shared/state';
import { base, drive, made, ports, run, wholeDiff, world } from '../shared/world';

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

const program: SandboxProgram = {
  name: 'look',
  copy: 'change',
  network: 'none',
  interpreter: ['node'],
  main: 'look.mjs',
  files: [{ name: 'look.mjs', contents: '' }],
  arguments: [],
  timeoutSeconds: 60,
};

/** What a checkout that cannot be read answers. */
const lost: ProviderError = {
  code: 'error_unexpected',
  kind: 'unavailable',
  message: 'no checkout',
  fix: 'none',
  retry: 'permanent',
  progress: 'refused',
  provider: 'fake',
  operation: 'checkout.read',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/** A provider that ignores its signal and never answers. */
const stuck: EvidenceProvider = { collect: () => new Promise(() => undefined) };

/**
 * Asks providers for the evidence of a vetted change that has none.
 * @param providers The providers, by mount id.
 * @param seconds How long they may take together.
 * @param signal Stops the step.
 * @param missed Hears why each missing evidence is missing.
 * @param opened Hears what each provider's sandbox is asked.
 * @returns What each provider gave.
 */
async function evidenceOf(
  providers: Readonly<Record<string, EvidenceProvider>>,
  seconds: number = collectSeconds,
  signal: AbortSignal = new AbortController().signal,
  missed: string[] = [],
  opened: string[] = [],
) {
  const state = world();
  const flow = cardToPr(ports(state));
  if (!flow.ok) throw new Error(flow.error.code);
  await drive(flow.value, state, team);
  const vetted = Vetted.parse(state.stored.get('evidence'));
  const answer = await collected(
    {
      evidence: new Map(Object.entries(providers)),
      keep: async () => ok({}),
      sandbox: (slot, changedPaths, ended) => ({
        run: async () => {
          opened.push(`run ${slot.base.slice(0, 4)} ${changedPaths.join(' ')}`);
          return ok({ exitCode: 0, timedOut: ended.aborted, output: '', files: [] });
        },
        [Symbol.asyncDispose]: async () => {
          opened.push('closed');
        },
      }),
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

describe('retaken', () => {
  /**
   * Takes the evidence again of a ready pull request.
   * @param change What the state says otherwise, and whether the checkout can be read.
   * @returns The answer, and how often the provider was asked.
   */
  async function again(change: {
    readonly repairs: number;
    readonly shown?: string;
    readonly unreadable?: boolean;
    readonly seen?: Readonly<Record<string, string>>;
    readonly draws?: boolean | 'throws' | 'hangs';
    readonly seconds?: number;
  }) {
    const state = world();
    const flow = cardToPr(ports(state));
    if (!flow.ok) throw new Error(flow.error.code);
    state.evidence.set('plain', plain);
    state.tree = { ...state.tree, text: wholeDiff };
    await drive(flow.value, state, team);
    const { seen: _seen, ...ready } = Drafted.parse(state.stored.get('ready'));
    const { unreadable = false, draws, seconds = collectSeconds, ...facts } = change;
    const asked: string[] = [];
    const provider: EvidenceProvider = {
      collect: async () => {
        asked.push('asked');
        return ok({ section: 'Seen again.', files: [] });
      },
      ...(draws === undefined
        ? {}
        : {
            draws: async ({ paths }) => {
              asked.push(`draws ${paths.join(' ')}`);
              if (draws === 'throws') throw new Error('broken');
              if (draws === 'hangs') await new Promise(() => undefined);
              return draws === true;
            },
          }),
    };
    const from = ports(state);
    const tree: typeof from.tree = async (slot, signal) =>
      unreadable ? err(lost) : from.tree(slot, signal);
    const answer = await retaken(
      { ...from, tree, evidence: new Map([['plain', provider]]) },
      { runId: run, step: 'retake' },
      { ...ready, ...facts },
      new AbortController().signal,
      seconds,
    );
    return { answer, asked, missed: state.log.filter((entry) => entry.startsWith('missed:')) };
  }

  test('asks again only when a push since the last time changed what the pull request holds', async () => {
    const entries = { first: [shown], newer: [{ ...shown, section: 'Seen again.', take: made }] };
    const untouched = await again({ repairs: 0 });
    expect([untouched.asked, untouched.answer]).toMatchObject([
      [],
      { value: { evidence: entries.first } },
    ]);
    const repaired = await again({ repairs: 1, shown: base });
    expect([repaired.asked, repaired.answer]).toMatchObject([
      ['asked'],
      { value: { evidence: entries.newer, shown: made } },
    ]);
    const known = await again({ repairs: 1, shown: made });
    expect(known.asked).toEqual([]);
  });

  test('asks again only when a push since the pictures changed a file a provider draws with, and else marks the head as showing them', async () => {
    const now = seenOf({ ...world().tree, text: wholeDiff }, base) ?? {};
    const before = { ...now, 'src/button.ts': '0'.repeat(16) };
    const same = await again({ repairs: 1, shown: base, seen: now, draws: true });
    expect([same.asked, same.answer]).toMatchObject([
      [],
      { value: { evidence: [shown], shown: made } },
    ]);
    const quiet = await again({ repairs: 1, shown: base, seen: before, draws: false });
    expect([quiet.asked, quiet.answer]).toMatchObject([
      ['draws src/button.ts'],
      { value: { evidence: [shown], shown: made, seen: now } },
    ]);
    const drawing = await again({ repairs: 1, shown: base, seen: before, draws: true });
    expect(drawing.asked).toEqual(['draws src/button.ts', 'asked']);
  });

  test('a provider that cannot tell what it draws, by a throw or no answer in time, is asked again', async () => {
    const before = {
      ...seenOf({ ...world().tree, text: wholeDiff }, base),
      'src/button.ts': '0'.repeat(16),
    };
    const broken = await again({ repairs: 1, shown: base, seen: before, draws: 'throws' });
    expect(broken.asked).toEqual(['draws src/button.ts', 'asked']);
    const late = await again({ repairs: 1, shown: base, seen: before, draws: 'hangs', seconds: 1 });
    expect(late.asked).toEqual(['draws src/button.ts', 'asked']);
  });

  test('a change that cannot be read asks no provider and leaves its code in place of an older image', async () => {
    const { answer, asked, missed } = await again({ repairs: 1, shown: base, unreadable: true });
    const evidence = [{ mount: 'plain', failure: 'error_evidence_unread' }];
    expect([answer, asked]).toMatchObject([{ value: { evidence, shown: made } }, []]);
    expect(missed).toEqual(['missed:plain:error_evidence_unread']);
  });
});

describe('collected', () => {
  test('a change that has its evidence asks no provider again', async () => {
    const state = world();
    const flow = cardToPr(ports(state));
    if (!flow.ok) throw new Error(flow.error.code);
    state.evidence.set('plain', plain);
    await drive(flow.value, state, team);
    const vetted = Vetted.parse(state.stored.get('evidence'));
    const asked = ports(state);
    const answer = await collected(
      { ...asked, evidence: new Map([['again', stuck]]) },
      { runId: run, step: 'evidence' },
      vetted,
      new AbortController().signal,
    );
    expect(answer.ok ? answer.value.evidence : undefined).toEqual([shown]);
  });

  test('each provider gets what the project sets for its mount, and nothing of another', async () => {
    const state = world();
    const flow = cardToPr(ports(state));
    if (!flow.ok) throw new Error(flow.error.code);
    await drive(flow.value, state, team);
    const vetted = Vetted.parse(state.stored.get('evidence'));
    const extensions = { one: { folder: 'app' } };
    const heard: unknown[] = [];
    const provider: EvidenceProvider = {
      collect: async (request) => {
        heard.push(request.settings);
        return ok({ section: '', files: [] });
      },
    };
    for (const project of [{ ...vetted.project, extensions }, vetted.project])
      await collected(
        {
          ...ports(state),
          evidence: new Map([
            ['one', provider],
            ['two', provider],
          ]),
        },
        { runId: run, step: 'evidence' },
        { ...vetted, project },
        new AbortController().signal,
      );
    expect(heard).toEqual([{ folder: 'app' }, {}, {}, {}]);
  });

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

  test("a provider runs programs on its run's change in a sandbox of its own, closed whatever becomes of it, before the next one is asked", async () => {
    const opened: string[] = [];
    const uses: EvidenceProvider = {
      collect: async (request) => {
        const answer = await request.sandbox.run(program, request.signal);
        return answer.ok
          ? ok({ section: `Ended ${answer.value.exitCode}.`, files: [] })
          : err(answer.error);
      },
    };
    const broken: EvidenceProvider = { collect: () => Promise.reject(new Error('broken')) };
    const evidence = await evidenceOf({ uses, broken, stuck }, 0.2, undefined, undefined, opened);
    expect(evidence?.[0]).toEqual({ mount: 'uses', section: 'Ended 0.', files: [] });
    expect(opened[0]).toMatch(/^run [0-9a-f]{4} \S+/);
    expect(opened.slice(1)).toEqual(['closed', 'closed', 'closed']);
  });

  test('the providers end before the step does, so the step always answers', () => {
    expect([collectSeconds, evidenceSeconds]).toEqual([20 * 60, 25 * 60]);
  });
});

describe('seenOf', () => {
  /**
   * A tree whose diff holds a section for each path, as git writes it.
   * @param sections The diff's sections.
   * @param changed The changed paths.
   * @returns The tree.
   */
  const tree = (sections: readonly string[], changed: readonly string[]) => ({
    ...world().tree,
    changed,
    text: sections.join(''),
  });

  test('finds the section of a quoted path and of a path that holds " b/"', () => {
    const quoted = 'src/caf\u00e9.ts';
    const spaced = 'a b/c.ts';
    const seen = seenOf(
      tree(
        [
          'diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"\n+one\n',
          'diff --git a/a b/c.ts b/a b/c.ts\n--- a/a b/c.ts\n+++ b/a b/c.ts\n+two\n',
        ],
        [quoted, spaced],
      ),
      base,
    );
    expect(Object.keys(seen ?? {})).toEqual([quoted, spaced]);
    expect(seen?.[quoted]).not.toBe(seen?.[spaced]);
  });

  test('keeps no digest it cannot prove: a path with no section, a path too long to keep, or too many paths', () => {
    expect(seenOf(tree([], ['src/a.ts']), base)).toBeUndefined();
    const long = `${'a'.repeat(1001)}.ts`;
    expect(seenOf(tree([`diff --git a/${long} b/${long}\n+x\n`], [long]), base)).toBeUndefined();
    const many = Array.from({ length: 201 }, (_, index) => `f${index}.ts`);
    const sections = many.map((path) => `diff --git a/${path} b/${path}\n+x\n`);
    expect(seenOf(tree(sections, many), base)).toBeUndefined();
  });
});
