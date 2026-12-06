import { describe, expect, test } from 'bun:test';
import {
  defineExtension,
  err,
  notSentError,
  ok,
  providerError,
  problem,
  upstreamId,
  type Feeder,
  type Forge,
  type RepositoryName,
  type Tracker,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../../src/error';
import {
  keyPattern,
  linkHostsOf,
  publicFeeder,
  publicForge,
  publicText,
  publicTracker,
  scrubberOf,
  type KeySource,
  type LinkHosts,
} from '../../src/delivery/public';

const signal = new AbortController().signal;

/** A forge's mount, whose own links are on code.example.com, in a workspace whose tracker's links are on board.example.com. */
const hosts: LinkHosts = { own: ['code.example.com'], others: ['board.example.com'] };

const agent =
  'Fixed as ABC-123 asked, see https://board.example.com/acme/issue/ABC-123/save and [the card](https://board.example.com/acme/issue/ABC-124), as acme/app#7 says at https://code.example.com/acme/app/issues/7.';

const scrubbed =
  'Fixed as  asked, see  and the card, as acme/app#7 says at https://code.example.com/acme/app/issues/7.';

/** The keys of the workspace's other tracker, whose mount declares the prefix ABC. */
const key = keyPattern(['ABC']);

/** The other tracker's key prefixes, read from its mount's settings with no call. */
const declared: KeySource = async () => ok(['ABC']);

describe('publicText', () => {
  test("drops another mount's key and links, a markdown link keeping its label, and keeps the forge's own reference and link", () => {
    expect(publicText(agent, hosts, key)).toBe(scrubbed);
  });

  test("drops a link that holds a declared key on a host no mount declares, and keeps one on the mount's own host whole", () => {
    expect(
      publicText(
        'See https://tracker.example.org/browse/ABC-9, then https://code.example.com/acme/app/blob/main/ABC-12.md.',
        hosts,
        key,
      ),
    ).toBe('See , then https://code.example.com/acme/app/blob/main/ABC-12.md.');
  });

  test('leaves names of a key shape no tracker declares, plain links and every line as they are', () => {
    const text =
      'Use AES-256-GCM, not AES-128-CBC (CWE-327); TLS-1.3 only. `OPS-9` stays\nand https://docs.example.net/OPS-9.';
    expect(publicText(text, hosts, key)).toBe(text);
  });

  test('drops a declared key in prose and in inline code', () => {
    expect(
      publicText('Fixes ABC-123, see `ABC-124` and `npm run ABC-125-check`.', hosts, key),
    ).toBe('Fixes , see `` and `npm run -check`.');
  });

  test('drops no key when no tracker declares a prefix', () => {
    expect(keyPattern([])).toBeUndefined();
    expect(publicText('Fixes ABC-123.', hosts, keyPattern([]))).toBe('Fixes ABC-123.');
  });

  test('leaves a fenced code block as it is, such as a suggestion quoted in a comment', () => {
    const text = 'See ABC-123:\n\n```ts\nconst card = "ABC-123";\n```\nDone ABC-124.';
    expect(publicText(text, hosts, key)).toBe(
      'See :\n\n```ts\nconst card = "ABC-123";\n```\nDone .',
    );
  });

  test('drops a link under a declared wildcard host', () => {
    expect(
      publicText(
        'Thread: https://acme.chat.example.com/archives/1',
        { own: [], others: ['*.chat.example.com'] },
        key,
      ),
    ).toBe('Thread: ');
  });
});

/**
 * Defines an extension that declares the hosts its links are on.
 * @param name The extension's name.
 * @param links The hosts.
 * @returns The extension's factory.
 */
function linked(name: string, links: readonly string[]) {
  return defineExtension({
    name,
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    links,
  });
}

describe('linkHostsOf', () => {
  test("gives a mount its own hosts and every other mount's that is not also its own", () => {
    const mounts = [
      linked('board', ['board.example.com'])({}, { id: 'cards' }),
      linked('code', ['code.example.com'])({}, { id: 'public' }),
      linked('code', ['code.example.com'])({}, { id: 'private' }),
    ];
    expect(linkHostsOf(mounts, 'public')).toEqual({
      own: ['code.example.com'],
      others: ['board.example.com'],
    });
    expect(linkHostsOf(mounts, 'cards')).toEqual({
      own: ['board.example.com'],
      others: ['code.example.com'],
    });
  });
});

/** A pull request title and body that name the run's card by its key and link, as a private repository's pull request does on purpose. */
const titled = 'ABC-123: Upgrade tar';

const linkedCard = '[ABC-123](https://board.example.com/acme/issue/ABC-123)';

/** The repositories the forge below knows: one private, one public, and one it cannot tell. */
const repositories = {
  hidden: 'acme/hidden',
  open: 'acme/app',
  unknown: 'acme/unknown',
} as const satisfies Record<string, RepositoryName>;

/** Every request the recording forge, tracker and feeder were sent, in order. */
const sent: unknown[] = [];

const required: Forge = {
  head: async () => ok(undefined),
  branch: async () => ok(undefined),
  commit: async (request) => {
    sent.push(request);
    return ok({ sha: 'a'.repeat(40) });
  },
  pull: async () =>
    ok({ number: 1, url: 'u', head: 'h', headSha: 's', draft: false, state: 'open' }),
  findPull: async () => ok(undefined),
  openDraft: async (request) => {
    sent.push(request);
    return ok({ number: 1, url: 'u', head: 'h', headSha: 's', draft: true, state: 'open' });
  },
  checks: async () => ok([]),
  rerun: async () => ok(undefined),
  ready: async () => ok(undefined),
};

/** The failure of a call the forge could not answer. */
const unanswered = notSentError(
  'forge',
  problem(errors, 'error_owed_unroutable', { mount: 'code', slot: 'comment' }),
  { operation: 'repos.get', target: 'acme/unknown' },
);

/** How often the forge was asked whether a repository is private. */
let asked = 0;

const recorded: Forge = {
  ...required,
  repositoryPrivate: async (repository) => {
    asked += 1;
    if (repository === repositories.unknown) return err(unanswered);
    return ok(repository === repositories.hidden);
  },
  repositoryOf: (item) => {
    const [owner, name] = item.split('#')[0]?.split('/') ?? [];
    return owner === undefined || name === undefined ? undefined : `${owner}/${name}`;
  },
  editBody: async (edit) => {
    sent.push(edit);
    return ok(undefined);
  },
  review: async (request) => {
    sent.push(request);
    return ok({ id: 'r', url: 'u', notes: [] });
  },
  replyNote: async (reply) => {
    sent.push(reply);
    return ok({ id: 'n', url: 'u' });
  },
  replyNotes: async (batch) => {
    sent.push(batch);
    return ok(undefined);
  },
  dismissReview: async (dismissal) => {
    sent.push(dismissal);
    return ok(undefined);
  },
};

/** The same forge with no word on any repository's visibility. */
const { repositoryPrivate: _visibility, ...blind } = recorded;

/**
 * Opens a draft, edits its body and commits through the wrapped forge, to one repository.
 * @param forge The wrapped forge.
 * @param repository The repository.
 * @returns Once every write was sent.
 */
async function draftAndCommit(forge: Forge, repository: RepositoryName): Promise<void> {
  const body = `${linkedCard} (Bug-fix)`;
  await forge.openDraft({ repository, head: 'b', base: 'main', title: titled, body }, signal);
  await forge.editBody?.({ repository, pull: 1, body, operationId: 'o' }, signal);
  await forge.commit(
    { repository, branch: 'b', expectedHead: 'h', message: titled, files: [] },
    signal,
  );
}

describe('publicForge', () => {
  test("keeps the card's key and link in a private repository's pull request and commit", async () => {
    sent.length = 0;
    await draftAndCommit(
      publicForge(recorded, scrubberOf(recorded, hosts, [declared])),
      repositories.hidden,
    );
    const body = `${linkedCard} (Bug-fix)`;
    expect(sent).toEqual([
      expect.objectContaining({ title: titled, body }),
      expect.objectContaining({ body }),
      expect.objectContaining({ message: titled }),
    ]);
  });

  test.each([
    ['a public repository', recorded, repositories.open],
    ['a repository the forge cannot tell', recorded, repositories.unknown],
    ['a forge that cannot tell visibility at all', blind, repositories.hidden],
  ] as const)('drops the key and link in %s', async (_case, forge, repository) => {
    sent.length = 0;
    await draftAndCommit(publicForge(forge, scrubberOf(forge, hosts, [declared])), repository);
    expect(sent).toEqual([
      expect.objectContaining({ title: ': Upgrade tar', body: ' (Bug-fix)' }),
      expect.objectContaining({ body: ' (Bug-fix)' }),
      expect.objectContaining({ message: ': Upgrade tar' }),
    ]);
  });

  test('scrubs every text it posts to a public repository and leaves suggested code as it is', async () => {
    sent.length = 0;
    const forge = publicForge(recorded, scrubberOf(recorded, hosts, [declared]));
    const repository = repositories.open;
    const files = [{ path: 'a.ts', contents: null }];
    const history = [{ message: agent, files }];
    await forge.commit(
      { repository, branch: 'b', expectedHead: 'h', message: agent, files, history },
      signal,
    );
    const note = { path: 'a.ts', start: 1, end: 1, body: agent, suggestion: 'ABC-123' };
    const verdict = 'changes';
    const review = {
      repository,
      pull: 1,
      commit: 'c',
      verdict,
      body: agent,
      notes: [note],
    } as const;
    await forge.review?.({ ...review, operationId: 'o' }, signal);
    await forge.replyNote?.(
      { repository, pull: 1, note: 'n', body: agent, operationId: 'o' },
      signal,
    );
    const replies = [{ note: 'n', body: agent, operationId: 'o' }];
    await forge.replyNotes?.({ repository, pull: 1, replies }, signal);
    await forge.dismissReview?.({ repository, pull: 1, review: 'r', message: agent }, signal);
    expect(sent).toEqual([
      expect.objectContaining({ message: scrubbed, history: [{ message: scrubbed, files }] }),
      expect.objectContaining({ body: scrubbed, notes: [{ ...note, body: scrubbed }] }),
      expect.objectContaining({ body: scrubbed }),
      expect.objectContaining({ replies: [{ ...replies[0], body: scrubbed }] }),
      expect.objectContaining({ message: scrubbed }),
    ]);
  });

  test("asks the forge once for a repository's visibility, not on every write", async () => {
    const scrubber = scrubberOf(recorded, hosts, [declared]);
    asked = 0;
    await draftAndCommit(publicForge(recorded, scrubber), repositories.hidden);
    expect(asked).toBe(1);
  });

  test('offers only the optional writes the forge has', () => {
    const forge = publicForge(required, scrubberOf(required, hosts, [declared]));
    expect(forge.editBody).toBeUndefined();
    expect(forge.review).toBeUndefined();
    expect(publicForge(recorded, scrubberOf(recorded, hosts, [declared])).replyNote).toBeDefined();
  });
});

/** A failure the forge says retrying can help with. */
const busy = providerError(
  'forge',
  problem(errors, 'error_owed_unroutable', { mount: 'code', slot: 'comment' }),
  { operation: 'repos.get', target: 'acme/hidden' },
  { retry: 'temporary', progress: 'sent_without_answer', vendorCode: undefined, cause: undefined },
);

/**
 * Builds a forge whose word on visibility comes from a list of answers, one per ask, the last repeated, and counts the asks.
 * @param answers The answers, in order: private, or a failure.
 * @returns The forge and how often it was asked.
 */
function answering(answers: readonly ('private' | 'busy' | 'refused')[]) {
  const calls = { count: 0 };
  const forge: Forge = {
    ...required,
    repositoryPrivate: async () => {
      const answer = answers[Math.min(calls.count, answers.length - 1)];
      calls.count += 1;
      if (answer === 'busy') return err(busy);
      return answer === 'refused' ? err(unanswered) : ok(true);
    },
  };
  return { forge, calls };
}

describe('the forge word on visibility', () => {
  const draft = {
    repository: repositories.hidden,
    head: 'b',
    base: 'main',
    title: titled,
    body: '',
  };

  test.each([
    [
      'one temporary failure, then private: kept, after a second ask',
      ['busy', 'private'],
      titled,
      2,
    ],
    ['two temporary failures: scrubbed', ['busy', 'busy'], ': Upgrade tar', 2],
    ['a permanent failure: scrubbed, with no retry', ['refused', 'private'], ': Upgrade tar', 1],
  ] as const)('%s', async (_case, answers, title, count) => {
    sent.length = 0;
    const { forge, calls } = answering(answers);
    await publicForge(forge, scrubberOf(forge, hosts, [declared])).openDraft(draft, signal);
    expect(sent).toEqual([expect.objectContaining({ title })]);
    expect(calls.count).toBe(count);
  });

  test('asks again on the next write after a failed lookup, keeping no failure', async () => {
    sent.length = 0;
    const { forge, calls } = answering(['refused', 'private']);
    const wrapped = publicForge(forge, scrubberOf(forge, hosts, [declared]));
    await wrapped.openDraft(draft, signal);
    await wrapped.openDraft(draft, signal);
    expect(sent).toEqual([
      expect.objectContaining({ title: ': Upgrade tar' }),
      expect.objectContaining({ title: titled }),
    ]);
    expect(calls.count).toBe(2);
  });
});

describe('the key prefixes of the other trackers', () => {
  const draft = { repository: repositories.open, head: 'b', base: 'main', body: '' } as const;
  const sentence = 'ABC-123 and OPS-9: use AES-256';

  test('drops no key when every other tracker declares an empty list, as one whose cards take no key does', async () => {
    sent.length = 0;
    const none: KeySource = async () => ok([]);
    const forge = publicForge(recorded, scrubberOf(recorded, hosts, [none]));
    await forge.openDraft({ ...draft, title: sentence }, signal);
    expect(sent).toEqual([expect.objectContaining({ title: sentence })]);
  });

  test('drops only the keys of the prefixes another tracker declares', async () => {
    sent.length = 0;
    const fromSettings: KeySource = async () => ok(['OPS']);
    const forge = publicForge(recorded, scrubberOf(recorded, hosts, [fromSettings]));
    await forge.openDraft({ ...draft, title: sentence }, signal);
    expect(sent).toEqual([expect.objectContaining({ title: 'ABC-123 and : use AES-256' })]);
  });

  test('keeps prefixes read from the tracker, and asks again after a failure, which drops any key shape for that write', async () => {
    sent.length = 0;
    const answers = ['failed', 'ok', 'ok'];
    const calls = { count: 0 };
    const lazy: KeySource = async () => {
      const answer = answers[calls.count];
      calls.count += 1;
      return answer === 'failed' ? err(unanswered) : ok(['ABC']);
    };
    const forge = publicForge(recorded, scrubberOf(recorded, hosts, [lazy]));
    for (let write = 0; write < 3; write += 1)
      await forge.openDraft({ ...draft, title: sentence }, signal);
    expect(sent).toEqual([
      expect.objectContaining({ title: ' and : use ' }),
      expect.objectContaining({ title: ' and OPS-9: use AES-256' }),
      expect.objectContaining({ title: ' and OPS-9: use AES-256' }),
    ]);
    expect(calls.count).toBe(2);
  });
});

describe('the age of the prefixes read from a tracker', () => {
  const draft = { repository: repositories.open, head: 'b', base: 'main', body: '' } as const;
  const hour = 60 * 60 * 1000;
  const title = 'ABC-1 NEW-2 AES-256';

  /**
   * Opens a draft at each time given through a scrubber whose tracker answers in turn, and counts its reads.
   * @param answers The tracker's answers, in order.
   * @param times The clock at each write.
   * @returns How often the tracker was read.
   */
  async function writes(
    answers: readonly ('first' | 'grown' | 'failed')[],
    times: readonly number[],
  ): Promise<number> {
    sent.length = 0;
    const calls = { count: 0 };
    const lazy: KeySource = async () => {
      const answer = answers[calls.count] ?? 'failed';
      calls.count += 1;
      if (answer === 'failed') return err(unanswered);
      return ok(answer === 'first' ? ['ABC'] : ['ABC', 'NEW']);
    };
    const clock = { now: 0 };
    const forge = publicForge(
      recorded,
      scrubberOf(recorded, hosts, [lazy], () => clock.now),
    );
    for (const time of times) {
      clock.now = time;
      await forge.openDraft({ ...draft, title }, signal);
    }
    return calls.count;
  }

  test("reads again after an hour, so a newly added team's key is dropped", async () => {
    expect(await writes(['first', 'grown'], [0, hour - 1, hour])).toBe(2);
    expect(sent).toEqual([
      expect.objectContaining({ title: ' NEW-2 AES-256' }),
      expect.objectContaining({ title: ' NEW-2 AES-256' }),
      expect.objectContaining({ title: '  AES-256' }),
    ]);
  });

  test('keeps the last good list through a failed refresh, with no fallback to any key shape', async () => {
    await writes(['grown', 'failed'], [0, hour]);
    expect(sent.at(-1)).toEqual(expect.objectContaining({ title: '  AES-256' }));
  });

  test('reads again on the next write after a failed refresh', async () => {
    expect(await writes(['first', 'failed', 'grown'], [0, hour, hour])).toBe(3);
    expect(sent.at(-1)).toEqual(expect.objectContaining({ title: '  AES-256' }));
  });
});

describe('publicTracker', () => {
  const tracker: Tracker = {
    keyPrefixes: async () => ok([]),
    write: async (write) => {
      sent.push(write.desired);
      return ok({ remoteId: 'c' });
    },
    find: async () => ok('absent'),
    file: async (card) => {
      sent.push(card);
      return ok({ key: 'acme/app#9', url: 'https://code.example.com/acme/app/issues/9' });
    },
  };

  test('scrubs the title and body of a card it files, whose repository is not known, keeping a title', async () => {
    sent.length = 0;
    const issues = publicTracker(tracker, scrubberOf(recorded, hosts, [declared]));
    await issues.file?.({ key: 'k', title: 'ABC-123', body: agent }, signal);
    expect(sent).toEqual([{ key: 'k', title: 'A card EDGAR filed', body: scrubbed }]);
  });

  const write = { operationId: 'o', queuedAt: new Date(0), slot: 'comment:question' } as const;
  const issues = publicTracker(tracker, scrubberOf(recorded, hosts, [declared]));

  test("keeps the card's key and link in a comment on a private repository's issue", async () => {
    sent.length = 0;
    const target = upstreamId.parse(`${repositories.hidden}#7`);
    await issues.write({ ...write, target, desired: `${titled} ${linkedCard}` }, signal);
    expect(sent).toEqual([`${titled} ${linkedCard}`]);
  });

  test('scrubs a comment on a public, unknown or unplaced issue, and leaves a write with no free text as it is', async () => {
    sent.length = 0;
    for (const target of [`${repositories.open}#7`, `${repositories.unknown}#7`, 'card-7'])
      await issues.write({ ...write, target: upstreamId.parse(target), desired: agent }, signal);
    const status = { ...write, slot: 'status', desired: 'ABC-123' } as const;
    await issues.write({ ...status, target: upstreamId.parse(`${repositories.open}#7`) }, signal);
    expect(sent).toEqual([scrubbed, scrubbed, scrubbed, 'ABC-123']);
  });
});

describe('publicFeeder', () => {
  const feeder: Feeder = {
    poll: async () => err(unanswered),
    silence: async (closing) => {
      sent.push(closing.note);
      return ok(undefined);
    },
  };
  const alerts = publicFeeder(feeder, scrubberOf(recorded, hosts, [declared]));
  const closing = { note: agent, reason: 'accepted', decidedAt: '2026-12-06T00:00:00Z' } as const;

  test('scrubs the note a finding is closed with in a public repository, and keeps it in a private one', async () => {
    sent.length = 0;
    await alerts.silence?.(
      { ...closing, upstreamId: upstreamId.parse(`${repositories.open}#3`) },
      signal,
    );
    await alerts.silence?.(
      { ...closing, upstreamId: upstreamId.parse(`${repositories.hidden}#3`) },
      signal,
    );
    expect(sent).toEqual([scrubbed, agent]);
  });

  test('leaves a feeder that closes nothing as it is', () => {
    const { silence: _silence, ...reading } = feeder;
    expect(publicFeeder(reading, scrubberOf(recorded, hosts, [declared]))).toBe(reading);
  });
});
