import {
  Identifier,
  type Client,
  type Outcome,
  type Role,
  type RunListItem,
} from '@edgar/contracts';
import type { NavItem } from '@edgar/ui/navigation';
import type { ProfileData } from '@edgar/ui/screens';
import { screenItemsOf } from '#web/library/rules/screens';

/** What the frame around every screen shows: who is signed in and how much waits on them. */
export type Shell = {
  readonly waitingCount: number;
  readonly accountName: string;
  readonly email: string;
  /** The name the person gave themselves, or null until they set one. */
  readonly name: string | null;
  readonly role: Role;
  readonly viewer: boolean;
  /** Whether the person is a workspace Admin, the only role that sees costs. */
  readonly admin: boolean;
};

/** Who the sidebar's account button and menu name: the account, its workspace role when edgard read it, where Sign out goes when IAP signed the person in, and the running count of Runs. */
export type Account = {
  readonly name: string;
  readonly detail?: string | undefined;
  readonly signOut?: string | undefined;
  readonly running?: number | undefined;
  /** Whether the person may see costs, and so Usage, Agents and Integrations: only a workspace Admin. */
  readonly costs: boolean;
  /** The extension screens the person may open, at the end of Build. */
  readonly screens: readonly NavItem[];
};

/** The address that clears IAP's sign-in cookie for this app, so the next page asks the person to sign in again. */
const iapSignOut = '/?gcp-iap-mode=CLEAR_LOGIN_COOKIE';

/** The words each workspace role shows under the account in its menu. */
const roleWords = { admin: 'Admin', operator: 'Operator', viewer: 'Viewer' } as const;

/** A run the command menu found: what it opens, matches and shows. */
export type RunHit = Pick<
  RunListItem,
  'runId' | 'ticket' | 'ticketKey' | 'ticketUrl' | 'source' | 'sourceName' | 'revision' | 'title'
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
  const { email, name, role, waitingOnYou } = account.value;
  return {
    ok: true,
    value: {
      waitingCount: waitingOnYou,
      accountName: email,
      email,
      name,
      role,
      viewer: role === 'viewer',
      admin: role === 'admin',
    },
  };
}

/**
 * Reads the email IAP vouched for on this request.
 * @param incoming The page request's headers.
 * @returns The email, or undefined when IAP signed nobody in.
 */
function vouchedOf(incoming: Pick<Headers, 'get'>): string | undefined {
  const vouched = incoming.get(emailHeader);
  return vouched === null || vouched === '' ? undefined : vouched.slice(vouched.indexOf(':') + 1);
}

/**
 * Names the person IAP signed in for this request, for a frame whose account edgard refused.
 * @param incoming The page request's headers.
 * @returns Their email, or "Not signed in" when IAP named nobody.
 */
export function signedInOf(incoming: Pick<Headers, 'get'>): string {
  return vouchedOf(incoming) ?? 'Not signed in';
}

/**
 * Builds the Profile page from the account and how the request was signed in.
 * @param shell The signed-in email, name and role.
 * @param incoming The page request's headers.
 * shortcut: the domains IAP admits are in edgar.config.ts, which no route serves, so the domain is the one IAP vouched for this person; read the workspace's list when a sign-in route serves it.
 * @returns The email and role, with Google and the domain IAP signed the person in from.
 */
export function profileOf(
  shell: Pick<Shell, 'email' | 'name' | 'role'>,
  incoming: Pick<Headers, 'get'>,
): ProfileData {
  const { email, role } = shell;
  const own = shell.name === null ? { email, role } : { email, name: shell.name, role };
  const vouched = vouchedOf(incoming);
  if (vouched === undefined) return own;
  return { ...own, signIn: { method: 'Google', domain: vouched.slice(vouched.indexOf('@') + 1) } };
}

/**
 * Names the signed-in person at the foot of the sidebar on every page, with their workspace role for the account menu, and offers Sign out when IAP signed them in; without IAP there is no sign-in to end.
 * @param client The client for this request.
 * @param incoming The page request's headers.
 * @returns The account's email, role, running counts and extension screens, or who the request names when edgard refuses, and IAP's sign-out address.
 */
export async function accountOf(client: Client, incoming: Pick<Headers, 'get'>): Promise<Account> {
  const account = await client.call('account', {});
  const signOut = vouchedOf(incoming) === undefined ? {} : { signOut: iapSignOut };
  if (!account.ok) return { name: signedInOf(incoming), costs: false, screens: [], ...signOut };
  return {
    name: account.value.email,
    detail: roleWords[account.value.role],
    running: account.value.running,
    costs: account.value.role === 'admin',
    screens: screenItemsOf(account.value.screens),
    ...signOut,
  };
}

/**
 * Finds runs for the command menu: one run by its id, or the runs whose ticket, card key or title holds the text. A run id no run has finds nothing; any other refusal is passed on, so the menu never reads a failed search as no runs.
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
  const page = await client.call('runsList', { search: wanted.slice(0, 100), limit: 10 });
  if (!page.ok) return page;
  return { ok: true, value: page.value.runs.map(hitOf) };
}

/**
 * Keeps what the command menu needs of a run.
 * @param run The run as edgard sent it.
 * @returns Its id, ticket, source and title, and the card's key, page, source name and revision when it has them.
 */
function hitOf(run: RunHit): RunHit {
  const { runId, ticket, ticketKey, ticketUrl, source, sourceName, revision, title } = run;
  return {
    runId,
    ticket,
    source,
    title,
    ...(ticketKey === undefined ? {} : { ticketKey }),
    ...(ticketUrl === undefined ? {} : { ticketUrl }),
    ...(sourceName === undefined ? {} : { sourceName }),
    ...(revision === undefined ? {} : { revision }),
  };
}
