import { Identifier, type Client, type Outcome, type RunListItem } from '@edgar/contracts';

/** What the frame around every screen shows: who is signed in and how much waits on them. */
export type Shell = {
  readonly waitingCount: number;
  readonly accountName: string;
  readonly email: string;
  readonly viewer: boolean;
};

/** Who the sidebar's account button and menu name: the account, its workspace role when edgard read it, where Sign out goes when IAP signed the person in, and the running counts of Runs and each project. */
export type Account = {
  readonly name: string;
  readonly detail?: string | undefined;
  readonly signOut?: string | undefined;
  readonly running?: number | undefined;
  readonly projects?: readonly { readonly name: string; readonly running: number }[] | undefined;
};

/** The address that clears IAP's sign-in cookie for this app, so the next page asks the person to sign in again. */
const iapSignOut = '/?gcp-iap-mode=CLEAR_LOGIN_COOKIE';

/** The words each workspace role shows under the account in its menu. */
const roleWords = { admin: 'Admin', operator: 'Operator', viewer: 'Viewer' } as const;

/** A run the command menu found: what it opens, matches and shows. */
export type RunHit = Pick<
  RunListItem,
  'runId' | 'ticket' | 'ticketKey' | 'ticketUrl' | 'source' | 'revision' | 'title'
>;

/** The header IAP adds to each request with the person it signed in, as `accounts.google.com:<email>`. */
const emailHeader = 'x-goog-authenticated-user-email';

/**
 * Reads the signed-in person for the frame.
 * @param client The client for this request.
 * @returns The frame's facts, or why edgard refused.
 */
export async function shellOf(client: Client): Promise<Outcome<Shell>> {
  const account = await client.call('account', {});
  if (!account.ok) return account;
  const { email, role, waitingOnYou } = account.value;
  return {
    ok: true,
    value: { waitingCount: waitingOnYou, accountName: email, email, viewer: role === 'viewer' },
  };
}

/**
 * Names the person IAP signed in for this request, for a frame whose account edgard refused.
 * @param incoming The page request's headers.
 * @returns Their email, or "Not signed in" when IAP named nobody.
 */
export function signedInOf(incoming: Pick<Headers, 'get'>): string {
  const vouched = incoming.get(emailHeader);
  if (vouched === null || vouched === '') return 'Not signed in';
  return vouched.slice(vouched.indexOf(':') + 1);
}

/**
 * Names the signed-in person at the foot of the sidebar on every page, with their workspace role for the account menu, and offers Sign out when IAP signed them in; without IAP there is no sign-in to end.
 * @param client The client for this request.
 * @param incoming The page request's headers.
 * @returns The account's email, role and running counts, or who the request names when edgard refuses, and IAP's sign-out address.
 */
export async function accountOf(client: Client, incoming: Pick<Headers, 'get'>): Promise<Account> {
  const account = await client.call('account', {});
  const vouched = incoming.get(emailHeader);
  const signOut = vouched === null || vouched === '' ? {} : { signOut: iapSignOut };
  if (!account.ok) return { name: signedInOf(incoming), ...signOut };
  return {
    name: account.value.email,
    detail: roleWords[account.value.role],
    running: account.value.running,
    projects: account.value.projects,
    ...signOut,
  };
}

/**
 * Finds runs for the command menu: one run by its id, or the runs of a ticket as typed and in capitals. A run id no run has finds nothing; any other refusal is passed on, so the menu never reads a failed search as no runs.
 * shortcut: a ticket matches only whole; search part of a ticket or a title once runsList takes free text.
 * @param client The client for this request.
 * @param query The typed text.
 * @returns The runs found, each once, or why edgard refused.
 */
export async function findRuns(client: Client, query: string): Promise<Outcome<readonly RunHit[]>> {
  const wanted = query.trim();
  if (wanted === '') return { ok: true, value: [] };
  if (Identifier.safeParse(wanted).success) {
    const run = await client.call('runsGet', { runId: wanted });
    if (run.ok) return { ok: true, value: [hitOf(run.value)] };
    return run.error.code === 'not_found' ? { ok: true, value: [] } : run;
  }
  const tickets = [...new Set([wanted, wanted.toUpperCase()])];
  const pages = await Promise.all(
    tickets.map(async (ticket) => client.call('runsList', { ticket, limit: 10 })),
  );
  const refused = pages.find((page) => !page.ok);
  if (refused !== undefined && !refused.ok) return refused;
  const runs = pages.flatMap((page) => (page.ok ? page.value.runs : []));
  return { ok: true, value: [...new Map(runs.map((run) => [run.runId, hitOf(run)])).values()] };
}

/**
 * Keeps what the command menu needs of a run.
 * @param run The run as edgard sent it.
 * @returns Its id, ticket, source and title, and the card's key, page and revision when it has them.
 */
function hitOf({ runId, ticket, ticketKey, ticketUrl, source, revision, title }: RunHit): RunHit {
  return {
    runId,
    ticket,
    source,
    title,
    ...(ticketKey === undefined ? {} : { ticketKey }),
    ...(ticketUrl === undefined ? {} : { ticketUrl }),
    ...(revision === undefined ? {} : { revision }),
  };
}
