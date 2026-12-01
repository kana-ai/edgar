import type { Triage } from '#ui/screens/integrations/types';

/** One kind of error a log feeder brought in, its sightings added up. */
export type ErrorRow = {
  readonly id: string;
  readonly title: string;
  /** "acme · google-cloud-logging". */
  readonly sub: string;
  /** How many times it was seen in all. */
  readonly seen: number;
  /** Already in the reader's words: "09:44", "Yesterday 14:02", "Nov 3". */
  readonly firstSeen: string;
  readonly lastSeen: string;
  /** What EDGAR did about its newest sighting. */
  readonly triage: Triage;
};

/** The panel behind one kind of error: its facts, its newest sighting's text, and the run it started, if any. */
export type ErrorDetail = {
  readonly sub: string;
  readonly properties: readonly { readonly label: string; readonly value: string }[];
  readonly text: string;
  /** The clock it came in at, beside each line when timestamps are on. */
  readonly time: string;
  readonly runId?: string | undefined;
};

/** Which errors show: from one source, one project, or both; every error when neither is set. */
export type ErrorFilters = {
  readonly source?: string | undefined;
  readonly project?: string | undefined;
};

/** The Errors page: one page of kinds of error, newest sighting first, their panels, the filters set, and what each filter offers. */
export type ErrorsData = {
  readonly rows: readonly ErrorRow[];
  readonly details: Readonly<Record<string, ErrorDetail>>;
  /** The page on screen from 1, its size, and how many kinds of error the filters keep. */
  readonly page: { readonly index: number; readonly size: number; readonly total: number };
  readonly filters: ErrorFilters;
  /** The log feeders' mounts, and the projects they feed. */
  readonly sources: readonly string[];
  readonly projects: readonly string[];
};
