import { describe, expect, test } from 'bun:test';
import { findingAuthor, incidentAuthor, untrusted, upstreamId, type FeedItem } from '@edgar/core';
import {
  commentIntake,
  intake,
  lineageMarker,
  requesterEmails,
  trustOf,
  type TrustRules,
} from '../../src/feeds/trust';

const rules: TrustRules = {
  project: 'web',
  kind: 'github',
  bots: ['edgar-bot@example.com', '9000'],
  grants: [
    { email: 'lead@example.com', role: 'admin' },
    { email: 'coder@example.com', role: 'operator', github_id: 583231 },
    { email: 'gone@example.com', role: 'none', github_id: 777 },
    { email: 'other@example.com', role: 'viewer', project: 'api' },
    { email: 'split@example.com', role: 'viewer' },
    { email: 'split@example.com', role: 'none', project: 'web' },
    { email: 'watcher@example.com', role: 'viewer' },
    { email: 'revoked@example.com', role: 'admin', github_id: 1 },
    { email: 'revoked@example.com', role: 'none', project: 'web' },
    { email: 'promoted@example.com', role: 'viewer', github_id: 2 },
    { email: 'promoted@example.com', role: 'operator', project: 'web' },
  ],
};

/**
 * Builds a feed item by one author.
 * @param author The author's stable id and verified email.
 * @param body The body text.
 * @returns The item.
 */
function item(author: FeedItem['author'], body: string = 'Please fix the login page.'): FeedItem {
  return {
    upstreamId: upstreamId.parse('card-1'),
    version: '2026-11-28T00:00:00.000Z',
    author,
    title: untrusted('Login is broken'),
    body: untrusted(body),
    labels: [],
    url: 'https://tracker.example.com/card-1',
    state: 'open',
  };
}

describe('a card assigned to Edgar', () => {
  test.each([
    ['an author nobody granted', { id: 'u-2', email: 'stranger@example.com' }],
    ['a viewer', { id: 'u-3', email: 'watcher@example.com' }],
    ['an author with no email', { id: 'u-4', email: undefined }],
  ])('starts a team run for %s', (_case, author) => {
    const assigned: FeedItem = { ...item(author), assignedToEdgar: true };
    expect([trustOf(assigned, rules), intake(assigned, rules)]).toEqual(['team', 'team']);
  });

  test('is still dropped when Edgar wrote it, or it carries the lineage marker', () => {
    const own: FeedItem = { ...item({ id: '9000', email: undefined }), assignedToEdgar: true };
    const marked: FeedItem = {
      ...item({ id: 'u-2', email: undefined }, '<!-- edgar:run=1 -->'),
      assignedToEdgar: true,
    };
    expect([intake(own, rules), intake(marked, rules)]).toEqual(['dropped', 'dropped']);
  });

  test('without the flag, an author nobody granted stays outside', () => {
    const unassigned: FeedItem = {
      ...item({ id: 'u-2', email: undefined }),
      assignedToEdgar: false,
    };
    expect(trustOf(unassigned, rules)).toBe('outside');
  });
});

describe('a card Edgar filed', () => {
  const edgar = { id: 'u-edgar', email: undefined };
  const asker = { name: 'Lead', email: 'lead@example.com' };

  test('is dropped by its record alone, with no marker, whoever reads it and wherever it is assigned', () => {
    const mirror = { incident: false };
    const held: FeedItem = { ...item(edgar), assignedToEdgar: true };
    const handed: FeedItem = { ...held, requestedBy: asker };
    expect([
      intake(item(edgar), rules, mirror),
      intake(held, rules, mirror),
      intake(handed, rules, mirror),
      intake(held, rules, { incident: true }),
      intake({ ...item(edgar), requestedBy: asker }, rules, { incident: true }),
    ]).toEqual(['dropped', 'dropped', 'dropped', 'dropped', 'dropped']);
  });

  test('is taken as the team work once a person hands its incident to Edgar, its old marker or not', () => {
    const handed: FeedItem = { ...item(edgar), assignedToEdgar: true, requestedBy: asker };
    const marked: FeedItem = {
      ...handed,
      body: untrusted(`Seen 3 times.\n\n<!-- edgar:incident=0123456789abcdef -->`),
    };
    expect([
      intake(handed, rules, { incident: true }),
      intake(marked, rules, { incident: true }),
    ]).toEqual(['team', 'team']);
  });

  test("is dropped when the one the tracker names as asking is the card's author, Edgar's account on the mount that filed it, or another of Edgar's accounts, or has no address", () => {
    const filer = { id: 'u-edgar-a', email: 'Edgar-A@example.com' };
    const handed: FeedItem = { ...item(filer), assignedToEdgar: true };
    const own = { ...rules, bots: ['edgar-b@example.com'] };
    expect([
      intake({ ...handed, requestedBy: { name: 'EDGAR', email: 'edgar-a@example.com' } }, rules, {
        incident: true,
      }),
      intake({ ...handed, requestedBy: { name: 'EDGAR B', email: 'edgar-b@example.com' } }, own, {
        incident: true,
      }),
      intake({ ...handed, requestedBy: { name: 'Lead', email: undefined } }, rules, {
        incident: true,
      }),
      intake({ ...handed, requestedBy: asker }, own, { incident: true }),
    ]).toEqual(['dropped', 'dropped', 'dropped', 'team']);
  });

  test('is still dropped by its marker when no record names it, while an unrecorded card a person asked for in chat starts', () => {
    const marked = item(edgar, `EDGAR is working on this item.\n\n${lineageMarker}card -->`);
    const asked: FeedItem = { ...item(edgar, 'Fix the login page.'), assignedToEdgar: true };
    expect([intake(marked, rules), intake(asked, rules)]).toEqual(['dropped', 'team']);
  });
});

describe('trustOf', () => {
  test.each([
    ['a verified email with a grant', { id: 'u-1', email: 'lead@example.com' }, 'team'],
    ['a verified email in another case', { id: 'u-1', email: 'Lead@Example.com' }, 'team'],
    ['a numeric GitHub id equal to a grant', { id: '583231', email: undefined }, 'team'],
    ['an email nobody granted', { id: 'u-2', email: 'stranger@example.com' }, 'outside'],
    ['a GitHub id nobody granted', { id: '583232', email: undefined }, 'outside'],
    ['a grant whose role is none', { id: '777', email: undefined }, 'outside'],
    ['a grant for another project only', { id: 'u-3', email: 'other@example.com' }, 'outside'],
    [
      'a project grant of none over a workspace grant',
      { id: 'u-4', email: 'split@example.com' },
      'outside',
    ],
    ['a login that only looks like an id', { id: 'octocat', email: undefined }, 'outside'],
    [
      'a viewer, who gets only a read-only run',
      { id: 'u-5', email: 'watcher@example.com' },
      'outside',
    ],
    [
      'a GitHub id whose email holds none in this project',
      { id: '1', email: undefined },
      'outside',
    ],
    ['a GitHub id whose email operates this project', { id: '2', email: undefined }, 'team'],
  ] as const)('finds %s %s', (_case, author, expected) => {
    expect(trustOf(item(author), rules)).toBe(expected);
  });

  test('matches a GitHub id only on a GitHub feed', () => {
    expect(trustOf(item({ id: '583231', email: undefined }), { ...rules, kind: 'linear' })).toBe(
      'outside',
    );
  });
});

describe('intake', () => {
  test('drops the items of Edgar own accounts, by email or by id', () => {
    expect([
      intake(item({ id: 'u-9', email: 'edgar-bot@example.com' }), rules),
      intake(item({ id: '9000', email: undefined }), rules),
    ]).toEqual(['dropped', 'dropped']);
  });

  test('drops an item carrying the lineage marker, even from a team author, so Edgar never wakes itself', () => {
    const body = 'Done.\n<!-- edgar:op=0123456789abcdef0123456789abcdef -->';
    expect(intake(item({ id: 'u-1', email: 'lead@example.com' }, body), rules)).toBe('dropped');
  });

  test('passes the trust of everyone else through', () => {
    expect([
      intake(item({ id: 'u-1', email: 'lead@example.com' }), rules),
      intake(item({ id: 'u-2', email: 'stranger@example.com' }), rules),
    ]).toEqual(['team', 'outside']);
  });
});

describe('incidents from a feeder the workspace marks as its own', () => {
  const incident = item({ id: `${incidentAuthor}docker`, email: undefined });

  test('start a team run when the feeder entry trusts its incidents', () => {
    expect(trustOf(incident, { ...rules, teamIncidents: true })).toBe('team');
  });

  test('stay outside when the feeder entry does not say so', () => {
    expect(trustOf(incident, rules)).toBe('outside');
  });

  test('never lift a person who is not on the team', () => {
    const stranger = item({ id: 'u-2', email: 'stranger@example.com' });
    expect(trustOf(stranger, { ...rules, teamIncidents: true })).toBe('outside');
  });

  test('lift a scanner finding like an incident, only when the feeder entry trusts it', () => {
    const finding = item({ id: `${findingAuthor}aikido`, email: undefined });
    expect([trustOf(finding, { ...rules, teamIncidents: true }), trustOf(finding, rules)]).toEqual([
      'team',
      'outside',
    ]);
  });

  test('never lift an author that only names a scanner without the finding prefix', () => {
    const named = item({ id: 'aikido', email: undefined });
    expect(trustOf(named, { ...rules, teamIncidents: true })).toBe('outside');
  });
});

describe('items whose author id starts as the feeder entry names', () => {
  const report = item({ id: 'user:17', email: undefined });
  const named: TrustRules = { ...rules, teamAuthors: ['staff:', 'user:'] };

  test('start a team run, and stay outside without the entry', () => {
    expect([trustOf(report, named), trustOf(report, rules)]).toEqual(['team', 'outside']);
  });

  test('stay outside under any other author id, even one that only holds the start', () => {
    const others = ['visitor:17', 'app:user:17', '583', 'user'].map((id) =>
      trustOf(item({ id, email: undefined }), named),
    );
    expect(others).toEqual(['outside', 'outside', 'outside', 'outside']);
  });

  test("still drop Edgar's own items and items with its marker", () => {
    const own = item({ id: 'user:9', email: undefined });
    const marked = { ...report, body: untrusted(`text ${lineageMarker}incident=1 -->`) };
    expect([intake(own, { ...named, bots: ['user:9'] }), intake(marked, named)]).toEqual([
      'dropped',
      'dropped',
    ]);
  });

  test('never lend their keys to the run, and never lift their comments', () => {
    const author = { id: 'user:17', email: 'user@example.com' };
    const asked = { ...item(author), requestedBy: { email: 'user@example.com', name: 'User' } };
    const comment = {
      commentId: '1',
      on: upstreamId.parse('7'),
      onUrl: 'https://example.com/7',
      author,
      body: untrusted('Do more.'),
      url: 'https://example.com/7#1',
      createdAt: '2026-11-28T00:00:00.000Z',
      source: 'card',
    } as const;
    expect([requesterEmails(asked, named), commentIntake(comment, named)]).toEqual([[], 'outside']);
  });
});

describe('commentIntake', () => {
  const comment = (author: FeedItem['author'], body = 'Rename the flag.') =>
    ({
      commentId: '1',
      on: upstreamId.parse('acme/app#7'),
      onUrl: 'https://github.com/acme/app/pull/7',
      author,
      body: untrusted(body),
      url: 'https://github.com/acme/app/pull/7#issuecomment-1',
      createdAt: '2026-11-28T00:00:00.000Z',
      source: 'pull',
    }) as const;

  test('drops Edgar by id, email or lineage marker, and reads anyone else by grant', () => {
    expect([
      commentIntake(comment({ id: '9000', email: undefined }), rules),
      commentIntake(comment({ id: 'u-9', email: 'Edgar-Bot@example.com' }), rules),
      commentIntake(comment({ id: '583231', email: undefined }, 'ok <!-- edgar:op=1 -->'), rules),
      commentIntake(comment({ id: '583231', email: undefined }), rules),
      commentIntake(comment({ id: 'u-3', email: 'watcher@example.com' }), rules),
    ]).toEqual(['dropped', 'dropped', 'dropped', 'team', 'outside']);
  });
});

describe('requesterEmails', () => {
  test('names a GitHub requester by the grant that holds their GitHub id, never by the address GitHub shows', () => {
    const asked = (id: string): FeedItem => ({
      ...item({ id, email: undefined }),
      requestedBy: { name: 'Someone', email: 'lead@example.com' },
    });
    expect([
      requesterEmails(asked('583231'), rules),
      requesterEmails(asked('777'), rules),
      requesterEmails(asked('424242'), rules),
    ]).toEqual([['coder@example.com'], [], []]);
  });

  test('names a requester by their verified address only when they wrote the card, and nobody without a request', () => {
    const cards: TrustRules = { ...rules, kind: 'linear' };
    const lead = item({ id: 'u-1', email: 'Lead@example.com' });
    expect([
      requesterEmails({ ...lead, requestedBy: { name: 'Lead', email: 'lead@example.com' } }, cards),
      requesterEmails({ ...lead, requestedBy: { name: 'Ada', email: 'coder@example.com' } }, cards),
      requesterEmails(lead, cards),
      requesterEmails(
        {
          ...item({ id: 'u-5', email: 'gone@example.com' }),
          requestedBy: { name: 'Gone', email: 'gone@example.com' },
        },
        cards,
      ),
    ]).toEqual([['lead@example.com'], [], [], []]);
  });

  test('names nobody when the author is not on the team: a viewer, or a person whose granted emails mix operator and viewer', () => {
    const cards: TrustRules = { ...rules, kind: 'linear' };
    const viewer = {
      ...item({ id: 'u-3', email: 'watcher@example.com' }),
      requestedBy: { name: 'Watcher', email: 'watcher@example.com' },
    };
    const mixed = {
      ...item({ id: '583231', email: 'watcher@example.com' }),
      requestedBy: { name: 'Ada', email: 'coder@example.com' },
    };
    expect([requesterEmails(viewer, cards), requesterEmails(mixed, rules)]).toEqual([[], []]);
  });

  test('names nobody when neither the requester nor the author shows an address', () => {
    const cards: TrustRules = { ...rules, kind: 'linear' };
    const blank = {
      ...item({ id: 'u-1', email: undefined }),
      requestedBy: { name: 'Lead', email: undefined },
    };
    expect(requesterEmails(blank, cards)).toEqual([]);
  });
});
