import { describe, expect, test } from 'bun:test';
import { defineExtension, ok, upstreamId, type Forge, type Tracker } from '@edgar/core';
import { z } from 'zod';
import {
  linkHostsOf,
  publicForge,
  publicText,
  publicTracker,
  type LinkHosts,
} from '../../src/delivery/public';

const signal = new AbortController().signal;

/** A forge's mount, whose own links are on code.example.com, in a workspace whose tracker's links are on board.example.com. */
const hosts: LinkHosts = { own: ['code.example.com'], others: ['board.example.com'] };

const agent =
  'Fixed as ABC-123 asked, see https://board.example.com/acme/issue/ABC-123/save and [the card](https://board.example.com/acme/issue/ABC-124), as acme/app#7 says at https://code.example.com/acme/app/issues/7.';

const scrubbed =
  'Fixed as  asked, see  and the card, as acme/app#7 says at https://code.example.com/acme/app/issues/7.';

describe('publicText', () => {
  test("drops another mount's key and links, a markdown link keeping its label, and keeps the forge's own reference and link", () => {
    expect(publicText(agent, hosts)).toBe(scrubbed);
  });

  test("drops a link that holds a key on a host no mount declares, and keeps one on the mount's own host whole", () => {
    expect(
      publicText(
        'See https://tracker.example.org/browse/OPS-9, then https://code.example.com/acme/app/blob/main/ADR-12.md.',
        hosts,
      ),
    ).toBe('See , then https://code.example.com/acme/app/blob/main/ADR-12.md.');
  });

  test('keeps standard names of a key shape, plain links and every line', () => {
    const text = 'Read UTF-8 and SHA-256, see CVE-2024-3094\nand https://docs.example.net/guide.';
    expect(publicText(text, hosts)).toBe(text);
  });

  test('drops a link under a declared wildcard host', () => {
    expect(
      publicText('Thread: https://acme.chat.example.com/archives/1', {
        own: [],
        others: ['*.chat.example.com'],
      }),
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

/** Every request the recording forge and tracker were sent, in order. */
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

const recorded: Forge = {
  ...required,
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

describe('publicForge', () => {
  test('scrubs every text the forge posts and leaves suggested code as it is', async () => {
    sent.length = 0;
    const forge = publicForge(recorded, hosts);
    const repository = 'acme/app';
    const files = [{ path: 'a.ts', contents: null }];
    const history = [{ message: agent, files }];
    await forge.commit(
      { repository, branch: 'b', expectedHead: 'h', message: agent, files, history },
      signal,
    );
    await forge.openDraft(
      { repository, head: 'b', base: 'main', title: agent, body: agent },
      signal,
    );
    await forge.editBody?.({ repository, pull: 1, body: agent, operationId: 'o' }, signal);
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
      expect.objectContaining({ title: scrubbed, body: scrubbed }),
      expect.objectContaining({ body: scrubbed }),
      expect.objectContaining({ body: scrubbed, notes: [{ ...note, body: scrubbed }] }),
      expect.objectContaining({ body: scrubbed }),
      expect.objectContaining({ replies: [{ ...replies[0], body: scrubbed }] }),
      expect.objectContaining({ message: scrubbed }),
    ]);
  });

  test('offers only the optional writes the forge has', () => {
    const forge = publicForge(required, hosts);
    expect(forge.editBody).toBeUndefined();
    expect(forge.review).toBeUndefined();
    expect(publicForge(recorded, hosts).replyNote).toBeDefined();
  });
});

describe('publicTracker', () => {
  const tracker: Tracker = {
    write: async (write) => {
      sent.push(write.desired);
      return ok({ remoteId: 'c' });
    },
    find: async () => ok('absent'),
  };
  const write = { operationId: 'o', target: upstreamId.parse('acme/app#7'), queuedAt: new Date(0) };

  test('scrubs a comment and leaves a write with no free text as it is', async () => {
    sent.length = 0;
    const issues = publicTracker(tracker, hosts);
    await issues.write({ ...write, slot: 'comment:question', desired: agent }, signal);
    await issues.write({ ...write, slot: 'status', desired: 'ABC-123' }, signal);
    expect(sent).toEqual([scrubbed, 'ABC-123']);
  });
});
