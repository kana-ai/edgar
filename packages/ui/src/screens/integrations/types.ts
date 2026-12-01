import type { DiffLine } from '#ui/data-display/index';

/** What an extension does; the list groups by it, in this order. */
export type ExtensionKind =
  | 'tracker'
  | 'repository'
  | 'modelKey'
  | 'channel'
  | 'feeder'
  | 'signIn'
  | 'other';

export type ExtensionLogo =
  | 'linear'
  | 'github'
  | 'claude'
  | 'openai'
  | 'slack'
  | 'mail'
  | 'bug'
  | 'inbox';

/** An extension's live status, from the same checks as `edgar doctor`. */
export type Health =
  | { readonly kind: 'healthy' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'paused' }
  | {
      readonly kind: 'problem';
      readonly tone: 'bad' | 'wait';
      /** "Token expired", "No webhooks for 2h". */
      readonly label: string;
      readonly icon: 'alert' | 'clock';
      /** Counted on Integrations in the sidebar; a rate limit that clears itself is not. */
      readonly attention: boolean;
    };

/** What sits at a row's end: the one fix, or nothing. */
export type RowEnd =
  | { readonly kind: 'fix'; readonly id: string; readonly label: string; readonly primary: boolean }
  | { readonly kind: 'none' };

export type Extension = {
  readonly id: string;
  readonly name: string;
  /** "Tracker · Acme · teams PLAT, API, WEB". */
  readonly sub: string;
  readonly logo: ExtensionLogo;
  readonly kind: ExtensionKind;
  readonly health: Health;
  /** The last thing heard from it: "Webhook 3m ago", "14 today · 3 runs". */
  readonly lastSignal: string;
  readonly end: RowEnd;
};

export type CheckState = 'ok' | 'bad' | 'wait' | 'run' | 'queue' | 'stop' | 'skip';

/** One `edgar doctor` check; a failing one carries the answer it got. */
export type DoctorCheck = {
  readonly name: string;
  readonly state: CheckState;
  /** The doctor check the line belongs to, such as environment; General shows one row per group. */
  readonly group?: string | undefined;
  /** "120ms", "3m ago", "not run"; left out when it ran just now. */
  readonly time?: string | undefined;
  readonly output?:
    | { readonly error?: string | undefined; readonly detail?: string | undefined }
    | undefined;
};

export type PanelAction = {
  readonly id: string;
  readonly label: string;
  readonly primary: boolean;
};

/** The panel behind a row: the facts, the checks, what it means, and the one fix. */
export type ExtensionDetail = {
  readonly health: Health;
  readonly properties: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean | undefined;
  }[];
  /** The command the checks match, e.g. "edgar doctor linear". */
  readonly command: string;
  readonly checks: readonly DoctorCheck[];
  readonly lately?: readonly { readonly text: string; readonly time: string }[] | undefined;
  /** Plain paragraphs; one may start with "What to do:". */
  readonly notes?: readonly string[] | undefined;
  /** A muted closing line. */
  readonly aside?: string | undefined;
  readonly actions?: readonly PanelAction[] | undefined;
  /** What a Viewer reads in place of the actions. */
  readonly viewerNote?: string | undefined;
};

/** A built-in extension the workspace has not mounted, and the change that mounts it. */
export type AddChoice = {
  /** The extension's name, such as "github". */
  readonly id: string;
  /** "@edgar/extension-github 1.4.0". */
  readonly package: string;
  /** "import { github } from '@edgar/extension-github';". */
  readonly importLine: string;
  /** "github()", the call that goes in the extensions list. */
  readonly call: string;
  /** The call takes options, listed in the extension's guide. */
  readonly optionsRequired: boolean;
  /** The change against the workspace's edgar.config.ts; left out when the page cannot read the file or find its extensions list. */
  readonly diff?: { readonly lines: readonly DiffLine[]; readonly added: number } | undefined;
  /** The variables it reads, by name; `set` is left out when no check said. */
  readonly variables: readonly { readonly name: string; readonly set?: boolean | undefined }[];
  readonly hosts: readonly string[];
};

/** What Check found after the doctor ran again: the picked extension mounted with its checks, or still missing. */
export type AddCheck =
  | { readonly kind: 'checking' }
  | { readonly kind: 'mounted'; readonly checks: readonly DoctorCheck[] }
  | { readonly kind: 'missing' };

/** Adding an extension: what is left to add, the one picked, and what the last Check found. */
export type AddExtension = {
  readonly choices: readonly AddChoice[];
  readonly picked?: AddChoice | undefined;
  readonly check?: AddCheck | undefined;
};

export type IntegrationsData = {
  readonly extensions: readonly Extension[];
  /** Check all is running. */
  readonly checking?: boolean | undefined;
  readonly details: Readonly<Record<string, ExtensionDetail>>;
};

/** Each first-run step: what it connects and the CLI line that does the same. */
export type SetupStep = {
  readonly id: string;
  readonly title: string;
  readonly optional?: boolean | undefined;
  readonly help: string;
  readonly cli: string;
  readonly action: string;
  readonly primary: boolean;
};

/** What came of an item a feeder brought in: a run under way, a run done, nothing to do, a run waiting on a person, or no run yet. */
export type TriageKind = 'run' | 'merged' | 'ignored' | 'asked' | 'held';

export type Triage = { readonly kind: TriageKind; readonly label: string };

export type FeedItem = {
  readonly id: string;
  /** "10:21", or "2 Dec" for an older one. */
  readonly cameIn: string;
  readonly title: string;
  /** "acme · incidents". */
  readonly sub: string;
  readonly triage: Triage;
  /** The run it started, "R-2492", or what keeps it waiting. */
  readonly result: string;
};

/** The panel behind an item: its facts, the text it came with, and the run it started. */
export type FeedItemDetail = {
  readonly sub: string;
  readonly properties: readonly { readonly label: string; readonly value: string }[];
  readonly text: string;
  readonly runId?: string | undefined;
};

export type FeederData = {
  /** The mount id, such as uptimerobot. */
  readonly id: string;
  readonly name: string;
  /** "Feeder · project `acme` · read 2 minutes ago". */
  readonly meta: string;
  readonly title: string;
  readonly tiles: readonly { readonly label: string; readonly value: string }[];
  readonly items: readonly FeedItem[];
  /** The page on screen from 1, its size, and how many items there are in all. */
  readonly page: { readonly index: number; readonly size: number; readonly total: number };
  /** Set while the feeder is paused: who, when, why, and what happens on Resume. */
  readonly paused?: string | undefined;
  readonly details: Readonly<Record<string, FeedItemDetail>>;
  /** The project shown, and every project the mount feeds when it feeds several. */
  readonly project: string;
  readonly projects: readonly string[];
};

/** One error on the screen the Sentry extension adds. */
export type ErrorRow = {
  readonly id: string;
  readonly title: string;
  readonly file: string;
  readonly events: number;
  readonly users: number;
  readonly lastSeen: string;
  readonly triage: Triage;
};

export type ErrorsData = {
  readonly rows: readonly ErrorRow[];
  /** "From the Sentry extension · acme-api · last 24 hours". */
  readonly meta: string;
};
