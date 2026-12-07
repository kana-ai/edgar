import { describe, expect, test } from 'bun:test';
import {
  connectionRequestOf,
  errorsAddressOf,
  errorsHref,
  feederHref,
  firstOf,
  firstPage,
  homeAddressOf,
  homeHref,
  runsAddressOf,
  runsHref,
  screenItemId,
  screenTitleOf,
  seeAllHref,
  usageHref,
  pagingOf,
  withFilter,
  type RunsAddress,
} from '#web/library/rules/address';

/**
 * Reads an address back the way the Runs page does.
 * @param href The path with its query.
 * @returns The address.
 */
function readBack(href: string): RunsAddress {
  return runsAddressOf(Object.fromEntries(new URL(href, 'http://web.test').searchParams));
}

describe('runsHref', () => {
  test('keeps default and empty values out of the address', () => {
    expect(runsHref({ tab: 'all', ticket: '', page: 1, size: 10 })).toBe('/runs');
    expect(runsHref({ tab: 'failed', ticket: 'OCT-12', page: 3, size: 50 })).toBe(
      '/runs?tab=failed&ticket=OCT-12&page=3&size=50',
    );
  });

  test('every filter goes into the address and reads back the same', () => {
    const address = {
      tab: 'running',
      ticket: 'OCT-12',
      project: 'payments',
      startedBy: 'lena+ops@example.com',
      ticketOwner: 'Mei Chen',
      stage: 'running',
      repository: 'acme/web',
      when: '7d',
      page: 4,
      size: 20,
    } as const satisfies RunsAddress;
    expect(readBack(runsHref(address))).toEqual(address);
    expect(readBack(runsHref({ tab: 'all', ticket: '', startedBy: 'me', ...firstPage }))).toEqual({
      tab: 'all',
      ticket: '',
      startedBy: 'me',
      page: 1,
      size: 10,
    });
  });
});

describe('runsAddressOf', () => {
  test('drops a filter value the run list would refuse', () => {
    expect(
      runsAddressOf({
        project: 'Not A Slug',
        startedBy: 'someone',
        ticketOwner: ' ',
        stage: 'done',
        repository: 'no-slash',
        when: 'forever',
      }),
    ).toEqual({ tab: 'all', ticket: '', page: 1, size: 10 });
  });

  test('reads a whole page number from 1 and an offered size, else the first page of 10', () => {
    expect(runsAddressOf({ page: '3', size: '50' })).toMatchObject({ page: 3, size: 50 });
    for (const [page, size] of [
      ['0', '100'],
      ['-2', 'all'],
      ['1.5', '1000'],
      ['two', undefined],
    ] as const) {
      expect(runsAddressOf({ page, size })).toMatchObject({ page: 1, size: 10 });
    }
  });
});

describe('withFilter', () => {
  test('sets one filter and clears another, leaving the rest', () => {
    const set = withFilter({ project: 'payments' }, 'when', '30d');
    expect(set).toEqual({ project: 'payments', when: '30d' });
    expect(withFilter(set, 'project', undefined)).toEqual({ when: '30d' });
  });
});

describe('pagingOf and usageHref', () => {
  test('starts on the first page of ten and keeps the defaults out of the address', () => {
    expect([pagingOf({}), usageHref({ page: 1, size: 10 })]).toEqual([
      { page: 1, size: 10 },
      '/usage',
    ]);
  });

  test('reads a page and an offered size back, and drops a size not offered', () => {
    expect([
      pagingOf({ page: '3', size: '50' }),
      pagingOf({ page: '0', size: '40' }),
      usageHref({ page: 3, size: 50 }),
    ]).toEqual([{ page: 3, size: 50 }, { page: 1, size: 10 }, '/usage?page=3&size=50']);
  });

  test('keeps the project of a feeder and only the page and size that differ from the first', () => {
    expect([
      feederHref('uptimerobot', 'acme', { page: 1, size: 10 }),
      feederHref('log source', 'billing', { page: 2, size: 20 }),
    ]).toEqual([
      '/integrations/feeders/uptimerobot?project=acme',
      '/integrations/feeders/log%20source?project=billing&page=2&size=20',
    ]);
  });
});

describe('errorsAddressOf and errorsHref', () => {
  test('keeps the log feeder, the project and only the page and size that differ from the first', () => {
    expect([
      errorsHref({ page: 1, size: 10 }),
      errorsHref({ page: 2, size: 20, source: 'docker', project: 'acme' }),
    ]).toEqual(['/errors', '/errors?source=docker&project=acme&page=2&size=20']);
  });

  test('reads the address back, dropping a log feeder or project the errors route refuses', () => {
    expect(errorsAddressOf({ source: 'docker', project: 'acme', page: '2', size: '20' })).toEqual({
      page: 2,
      size: 20,
      source: 'docker',
      project: 'acme',
    });
    expect(errorsAddressOf({ source: 'Not A Mount!', project: '../etc' })).toEqual({
      page: 1,
      size: 10,
      source: undefined,
      project: undefined,
    });
  });
});

describe('homeAddressOf and homeHref', () => {
  test('keeps the project and the selected run, and drops a project the run list refuses', () => {
    expect(homeHref({})).toBe('/');
    expect(homeHref({ project: 'payments', run: 'r 1' })).toBe('/?project=payments&run=r+1');
    expect(homeAddressOf({ project: 'payments', run: 'r1' })).toEqual({
      project: 'payments',
      run: 'r1',
    });
    expect(homeAddressOf({ project: 'Not a slug!' })).toEqual({
      project: undefined,
      run: undefined,
    });
  });
});

describe('seeAllHref', () => {
  test('opens Runs on the same group, project and starter as Home', () => {
    expect(seeAllHref('waiting', undefined, 'everyone')).toBe('/runs?tab=waiting');
    expect(seeAllHref('queued', 'payments', 'mine')).toBe(
      '/runs?project=payments&startedBy=me&stage=queued',
    );
    expect(readBack(seeAllHref('finished', undefined, 'mine'))).toMatchObject({
      tab: 'all',
      stage: 'finished',
      startedBy: 'me',
    });
  });
});

describe('firstOf', () => {
  test('reads a single value, the first of a repeated one, and nothing', () => {
    expect(firstOf('a')).toBe('a');
    expect(firstOf(['b', 'c'])).toBe('b');
    expect(firstOf(undefined)).toBeUndefined();
  });
});

describe('screenItemId and screenTitleOf', () => {
  test('name the sidebar item and the title of an extension screen from its address', () => {
    expect(screenItemId('kana', 'releases')).toBe('x:kana:releases');
    expect(screenTitleOf('release-notes')).toBe('Release notes');
    expect(screenTitleOf('Releases')).toBe('Edgar');
    expect(screenTitleOf('x'.repeat(64))).toBe('Edgar');
  });
});

describe('connectionRequestOf', () => {
  const query = {
    client_id: '0195f0a0-0000-7000-8000-0000000000c1',
    redirect_uri: 'http://127.0.0.1:33418/callback',
    response_type: 'code',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'read',
  };

  test('reads the OAuth parameters under the route names and leaves any other out', () => {
    expect(connectionRequestOf(query)).toEqual({
      clientId: '0195f0a0-0000-7000-8000-0000000000c1',
      redirectUri: 'http://127.0.0.1:33418/callback',
      responseType: 'code',
      codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      codeChallengeMethod: 'S256',
      state: 'xyz',
    });
  });

  test('refuses a plain challenge, a repeated parameter, a missing one and a return address off loopback', () => {
    const refused = [
      { ...query, code_challenge_method: 'plain' },
      { ...query, state: ['a', 'b'] },
      { ...query, client_id: undefined },
      { ...query, redirect_uri: 'http://example.com/callback' },
    ].map((asked) => connectionRequestOf(asked));
    expect(refused).toEqual([undefined, undefined, undefined, undefined]);
  });
});
