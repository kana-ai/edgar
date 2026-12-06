import {
  defineExtension,
  fingerprint,
  incidentFeeder,
  ok,
  type LogEntry,
  type LogSource,
} from '@edgar/core';
import { z } from 'zod';

/** How long a kind of failure stays one incident after it was last seen, and how long it must stay quiet to close. */
const windowMinutes = 60;

const Options = z
  .strictObject({
    dailyCap: z.int().min(1).max(1000).default(10),
    knownDecisions: z.array(z.string().min(1).max(200)).max(200).default([]),
    team: z.string().min(1).max(100).optional(),
    assignee: z.email().max(320).optional(),
    label: z.string().min(1).max(200).optional(),
  })
  .prefault({});

/**
 * Tells whether a failure is a known decision, not a defect: the register names its error code, the first line of its text, its incident fingerprint, or the key of a ticket Edgar filed for its incident, such as ENG-412, which the host labels the line with as `cards`.
 * @param entry The failure's log line.
 * @param known The register of known decisions.
 * @returns True when the register names it.
 */
function knownDecision(entry: LogEntry, known: readonly string[]): boolean {
  const code = entry.text.split('\n', 1)[0] ?? '';
  const cards = entry.labels['cards']?.split(' ') ?? [];
  return (
    known.includes(code) ||
    known.includes(fingerprint(entry)) ||
    cards.some((card) => known.includes(card))
  );
}

/**
 * Wraps the host's failures as the source this mount reads and files: every failure the register of known decisions names is left out, and the source says how its findings are filed, with the daily cap, team, assignee and label of the options.
 * @param failures The host's failures.
 * @param options The mount's options.
 * @returns The log source.
 */
function ownFaults(failures: LogSource, options: z.output<typeof Options>): LogSource {
  const { dailyCap, knownDecisions, team, assignee, label } = options;
  return {
    read: async (query) => {
      const page = await failures.read(query);
      if (!page.ok || knownDecisions.length === 0) return page;
      const entries = page.value.entries.filter((entry) => !knownDecision(entry, knownDecisions));
      return ok({ ...page.value, entries });
    },
    filing: { dailyCap, team, assignee, label },
  };
}

/** Edgar's own failures: failed runs whose failure is Edgar's own fault, read from Edgar's database by the host, less the known decisions, as evidence, as incidents Edgar can fix, and as tickets filed as the options say. */
export const edgarSelf = defineExtension({
  name: 'edgar-self',
  title: 'EDGAR',
  version: '0.1.0',
  options: Options,
  environment: z.object({}),
  logs: ({ failures, options }) => ownFaults(failures, options),
  feeder: ({ mountId, options, failures, log }) =>
    incidentFeeder(ownFaults(failures, options), {
      source: mountId,
      name: 'EDGAR',
      minSeverity: 'error',
      dailyCap: options.dailyCap,
      windowMinutes,
      resolve: true,
      log,
    }),
});
