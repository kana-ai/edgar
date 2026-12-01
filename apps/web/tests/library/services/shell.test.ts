import { describe, expect, test } from 'bun:test';
import { DashboardSquare01Icon, Rocket01Icon } from '@hugeicons/core-free-icons';
import { createClient } from '@edgar/contracts';
import { accountOf, findRuns, profileOf, shellOf, signedInOf } from '#web/library/services/shell';
import { detail, listItem, runId, runPage } from '#tests/fixtures/runs';

/**
 * A client on a fake edgard that answers every call with one body and records each path asked for.
 * @param body The answer body.
 * @param status The answer status.
 * @returns The client and the paths it asked for.
 */
function fakeClient(body: unknown, status = 200) {
  const asked: string[] = [];
  const send = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    asked.push(`${url.pathname}${url.search}`);
    return Response.json(body, { status });
  };
  const client = createClient({
    origin: 'http://edgard.test',
    fetch: Object.assign(send, { preconnect: fetch.preconnect }),
  });
  return { client, asked };
}

const refusal = { ok: false, error: { code: 'not_authenticated', message: 'Sign in.' } };

describe('shellOf', () => {
  test('marks only an Admin as one who sees costs', async () => {
    const roles = ['viewer', 'operator', 'admin'] as const;
    const shells = await Promise.all(
      roles.map((role) => {
        const account = {
          email: 'lena@example.com',
          name: null,
          role,
          waitingOnYou: 0,
          running: 0,
          projects: [],
          screens: [],
        };
        return shellOf(fakeClient({ ok: true, value: account }).client);
      }),
    );
    expect(
      shells.map((shell) => (shell.ok ? [shell.value.viewer, shell.value.admin] : [])),
    ).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
  });
});

describe('signedInOf', () => {
  test('takes the email IAP vouched for, without its prefix', () => {
    const incoming = new Headers({
      'x-goog-authenticated-user-email': 'accounts.google.com:lena@example.com',
    });
    expect(signedInOf(incoming)).toBe('lena@example.com');
  });

  test('says nobody is signed in without it', () => {
    expect(signedInOf(new Headers())).toBe('Not signed in');
  });
});

describe('profileOf', () => {
  test('names Google and the email domain when IAP signed the person in', () => {
    const incoming = new Headers({
      'x-goog-authenticated-user-email': 'accounts.google.com:sam@acme.dev',
    });
    expect(
      profileOf({ email: 'sam@acme.dev', name: 'Sam Ortiz', role: 'operator' }, incoming),
    ).toEqual({
      email: 'sam@acme.dev',
      name: 'Sam Ortiz',
      role: 'operator',
      signIn: { method: 'Google', domain: 'acme.dev' },
    });
  });

  test('leaves the sign-in out when nothing signed the person in', () => {
    expect(
      profileOf({ email: 'ada@example.com', name: null, role: 'admin' }, new Headers()),
    ).toEqual({
      email: 'ada@example.com',
      role: 'admin',
    });
  });
});

describe('accountOf', () => {
  test('shows the account edgard reads, with its role for the account menu and its running count', async () => {
    const { client } = fakeClient({
      ok: true,
      value: {
        email: 'lena@example.com',
        name: null,
        role: 'operator',
        waitingOnYou: 2,
        running: 1,
        projects: [{ name: 'web-app', running: 1 }],
        screens: [],
      },
    });
    expect(await accountOf(client, new Headers())).toEqual({
      name: 'lena@example.com',
      detail: 'Operator',
      running: 1,
      costs: false,
      screens: [],
    });
  });

  test('lists the extension screens it may open, each at its mount with its icon', async () => {
    const { client } = fakeClient({
      ok: true,
      value: {
        email: 'ada@example.com',
        name: null,
        role: 'admin',
        waitingOnYou: 0,
        running: 0,
        projects: [],
        screens: [
          {
            mountId: 'kana',
            id: 'releases',
            label: 'Releases',
            icon: 'Rocket01Icon',
            role: 'admin',
          },
          { mountId: 'kana', id: 'board', label: 'Board', icon: 'NoSuchIcon', role: 'viewer' },
        ],
      },
    });
    const { screens } = await accountOf(client, new Headers());
    expect(screens.map(({ id, label, href }) => ({ id, label, href }))).toEqual([
      { id: 'x:kana:releases', label: 'Releases', href: '/x/kana/releases' },
      { id: 'x:kana:board', label: 'Board', href: '/x/kana/board' },
    ]);
    expect(screens.map((screen) => ('icon' in screen ? screen.icon : undefined))).toEqual([
      Rocket01Icon,
      DashboardSquare01Icon,
    ]);
  });

  test('lets only an Admin see costs, and so Usage', async () => {
    const { client } = fakeClient({
      ok: true,
      value: {
        email: 'ada@example.com',
        name: null,
        role: 'admin',
        waitingOnYou: 0,
        running: 0,
        projects: [],
        screens: [],
      },
    });
    expect((await accountOf(client, new Headers())).costs).toBe(true);
  });

  test('offers Sign out through IAP only when IAP signed the person in', async () => {
    const { client } = fakeClient({
      ok: true,
      value: {
        email: 'lena@example.com',
        name: null,
        role: 'operator',
        waitingOnYou: 2,
        running: 0,
        projects: [],
        screens: [],
      },
    });
    const incoming = new Headers({
      'x-goog-authenticated-user-email': 'accounts.google.com:lena@example.com',
    });
    expect((await accountOf(client, incoming)).signOut).toBe('/?gcp-iap-mode=CLEAR_LOGIN_COOKIE');
    expect(await accountOf(client, new Headers())).not.toHaveProperty('signOut');
  });

  test('falls back to the request when edgard refuses', async () => {
    const { client } = fakeClient(refusal, 401);
    const incoming = new Headers({
      'x-goog-authenticated-user-email': 'accounts.google.com:sam@example.com',
    });
    expect(await accountOf(client, incoming)).toEqual({
      name: 'sam@example.com',
      costs: false,
      screens: [],
      signOut: '/?gcp-iap-mode=CLEAR_LOGIN_COOKIE',
    });
    expect(await accountOf(client, new Headers())).toEqual({
      name: 'Not signed in',
      costs: false,
      screens: [],
    });
  });
});

describe('findRuns', () => {
  test('finds nothing and asks nothing for blank text', async () => {
    const { client, asked } = fakeClient(refusal, 401);
    expect(await findRuns(client, '   ')).toEqual({ ok: true, value: [] });
    expect(asked).toEqual([]);
  });

  test('reads a run by its id', async () => {
    const { client, asked } = fakeClient({ ok: true, value: detail() });
    const found = await findRuns(client, ` ${runId} `);
    expect(asked).toEqual([`/v1/runs/${runId}`]);
    expect(found).toEqual({
      ok: true,
      value: [
        {
          runId,
          ticket: 'OCT-12',
          ticketKey: 'OCT-12',
          source: 'linear',
          title: 'Add the export button',
        },
      ],
    });
  });

  test('lists the runs whose ticket, card key or title holds the text, with the name of their source', async () => {
    const { client, asked } = fakeClient({
      ok: true,
      value: runPage([listItem({ sourceName: 'Linear' })]),
    });
    const found = await findRuns(client, ' oct-1 ');
    expect(asked).toEqual(['/v1/runs?search=oct-1&limit=10']);
    expect(found).toEqual({
      ok: true,
      value: [
        {
          runId,
          ticket: 'OCT-12',
          ticketKey: 'OCT-12',
          source: 'linear',
          sourceName: 'Linear',
          title: 'Add the export button',
        },
      ],
    });
  });

  test('passes a refused search on, so the menu never reads it as no runs', async () => {
    const { client } = fakeClient(refusal, 401);
    expect(await findRuns(client, 'OCT-12')).toMatchObject({
      ok: false,
      error: { code: 'not_authenticated' },
    });
    expect(await findRuns(client, runId)).toMatchObject({
      ok: false,
      error: { code: 'not_authenticated' },
    });
  });

  test('a run id no run has finds nothing', async () => {
    const { client } = fakeClient(
      { ok: false, error: { code: 'not_found', message: 'No such run.' } },
      404,
    );
    expect(await findRuns(client, runId)).toEqual({ ok: true, value: [] });
  });
});
