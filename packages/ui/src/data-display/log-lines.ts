import { hasAnsi, stripAnsi } from './log-ansi';
import type { ShownState } from './status';
import { prettyJson } from './transcript-text';

export type Turn = {
  id: string;
  kind: 'model' | 'tool';
  /** The agent or tool, e.g. "Claude Code" or "Run". */
  who: string;
  /** The step it ran in, e.g. "implement"; turns group by it. */
  stage: string;
  text: string;
  /** A clock time with seconds, already in the viewer's zone, e.g. "09:24:05". */
  time: string;
  /** How a tool call ended; a failed call opens by itself. */
  outcome?: 'ok' | 'failed' | 'unknown' | undefined;
  /** How long a tool call ran, already written, e.g. "1.4s". */
  took?: string | undefined;
  /** What a tool call worked on, one redacted line, e.g. "src/audit/export.ts". */
  summary?: string | undefined;
};

/** What the log knows of a stage beyond its turns: its name to show, how far it got and how long it took. */
export type LogStage = {
  readonly label?: string | undefined;
  readonly state: ShownState;
  readonly took?: string | undefined;
};

/** How a line is drawn: an agent's line, its heading, laid-out JSON, output with colour codes, or plain output. */
export type LineFormat = 'text' | 'heading' | 'json' | 'ansi' | 'plain';

/** One numbered line inside a stage; `id` is its anchor, the stage's slug and number. */
export type LogLine = {
  readonly kind: 'line';
  readonly id: string;
  readonly n: number;
  readonly stage: string;
  /** The tool call it belongs to, when it is that call's output. */
  readonly tool: string | undefined;
  readonly format: LineFormat;
  /** The text search reads and the download writes, without escapes. */
  readonly text: string;
  /** The text as drawn, escapes kept for a colour line. */
  readonly raw: string;
  readonly time: string;
};

/** The numbered line that opens a tool call's output, like a step's group. */
export type ToolLine = {
  readonly kind: 'tool';
  readonly id: string;
  readonly n: number;
  readonly stage: string;
  readonly turn: Turn;
  readonly text: string;
  readonly time: string;
};

/** One stage of the run, its lines numbered from one. */
export type StageGroup = {
  readonly name: string;
  readonly slug: string;
  readonly label: string;
  readonly state: ShownState | undefined;
  readonly took: string | undefined;
  readonly lines: readonly (LogLine | ToolLine)[];
};

/** One row of the pane: a stage's header, a tool call, or a line. */
export type LogRow =
  | { readonly kind: 'stage'; readonly id: string; readonly group: StageGroup }
  | LogLine
  | ToolLine;

const HEADING = /^#{1,6}\s/;

/** How a stage's state reads in the downloaded log. */
const STATE_WORDS = {
  pending: 'queued',
  claimed: 'starting',
  running: 'running',
  waiting: 'waiting',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'stopped',
  parked: 'parked',
  declined: 'declined',
} as const satisfies Record<ShownState, string>;

/**
 * The key a stage's open state is kept under.
 * @param name The stage's name.
 * @returns The key.
 */
export const stageKey = (name: string): string => `s:${name}`;

/**
 * The key a tool call's open state is kept under.
 * @param id The tool turn's id.
 * @returns The key.
 */
export const toolKey = (id: string): string => `t:${id}`;

/**
 * Makes a stage name into an anchor part that no earlier stage took.
 * @param name The stage's name.
 * @param taken The slugs already given; the new one is added.
 * @returns The slug, e.g. "review-round-1".
 */
const slugOf = (name: string, taken: Set<string>): string => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'stage';
  let slug = base;
  for (let i = 2; taken.has(slug); i += 1) slug = `${base}-${i}`;
  taken.add(slug);
  return slug;
};

/**
 * Keeps what a terminal would show of a line a progress bar rewrote with carriage returns.
 * @param line The line.
 * @returns The part after the last carriage return that has text after it.
 */
const lastWrite = (line: string): string => {
  const parts = line.split('\r').filter((part) => part !== '');
  return parts.at(-1) ?? '';
};

/**
 * Splits a tool's output into its lines: JSON laid out, colour lines kept for drawing, a final empty line dropped.
 * @param text The output.
 * @returns Each line's format, drawn text and plain text.
 */
const outputLines = (text: string): readonly Pick<LogLine, 'format' | 'raw' | 'text'>[] => {
  const json = prettyJson(text);
  if (json !== undefined)
    return json.split('\n').map((raw) => ({ format: 'json', raw, text: raw }));
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => {
    const raw = lastWrite(line);
    return hasAnsi(raw)
      ? { format: 'ansi', raw, text: stripAnsi(raw) }
      : { format: 'plain', raw, text: raw };
  });
};

/**
 * Adds one turn's lines to a stage: an agent's message line by line, or a tool call's group line and its output.
 * @param lines The stage's lines so far; the turn's are pushed.
 * @param turn The turn.
 * @param slug The stage's slug.
 */
const addTurn = (lines: (LogLine | ToolLine)[], turn: Turn, slug: string): void => {
  const base = { stage: turn.stage, time: turn.time };
  const next = () => ({ id: `${slug}-${lines.length + 1}`, n: lines.length + 1 });
  if (turn.kind === 'model') {
    for (const raw of turn.text.split('\n')) {
      const format = HEADING.test(raw) ? 'heading' : 'text';
      lines.push({ kind: 'line', ...next(), ...base, tool: undefined, format, raw, text: raw });
    }
    return;
  }
  const head = [turn.who, turn.summary].filter((part) => part !== undefined).join(' ');
  lines.push({ kind: 'tool', ...next(), ...base, turn, text: head });
  for (const line of outputLines(turn.text)) {
    lines.push({ kind: 'line', ...next(), ...base, tool: turn.id, ...line });
  }
};

/**
 * Groups turns by stage in the order stages first appear, numbering each stage's lines from one.
 * @param turns The turns, oldest first.
 * @param stages What is known of each stage, by name.
 * @returns The stages.
 */
export const groupsOf = (
  turns: readonly Turn[],
  stages: Readonly<Record<string, LogStage>> = {},
): readonly StageGroup[] => {
  const byName = new Map<string, Turn[]>();
  for (const turn of turns) {
    const list = byName.get(turn.stage);
    if (list === undefined) byName.set(turn.stage, [turn]);
    else list.push(turn);
  }
  const taken = new Set<string>();
  return [...byName].map(([name, list]) => {
    const slug = slugOf(name, taken);
    const lines: (LogLine | ToolLine)[] = [];
    for (const turn of list) addTurn(lines, turn, slug);
    const stage = Object.hasOwn(stages, name) ? stages[name] : undefined;
    return {
      name,
      slug,
      label: stage?.label ?? name,
      state: stage?.state,
      took: stage?.took,
      lines,
    };
  });
};

/**
 * Says which stages and tool calls start open: the running stage and a failed one, or the last stage when none says how far it got; a failed tool call.
 * @param groups The stages.
 * @returns The keys that start open.
 */
export const openByDefault = (groups: readonly StageGroup[]): ReadonlySet<string> => {
  const open = new Set<string>();
  const known = groups.some((group) => group.state !== undefined);
  groups.forEach((group, i) => {
    const opens = known
      ? group.state === 'running' || group.state === 'failed'
      : i === groups.length - 1;
    if (opens) open.add(stageKey(group.name));
    for (const line of group.lines) {
      if (line.kind === 'tool' && line.turn.outcome === 'failed') open.add(toolKey(line.turn.id));
    }
  });
  return open;
};

/**
 * Says whether a line holds the search, ignoring case.
 * @param line The line.
 * @param needle The search, lower case.
 * @returns True on a match.
 */
const holds = (line: LogLine | ToolLine, needle: string): boolean =>
  line.text.toLowerCase().includes(needle);

/**
 * Lists a stage's rows while searching: the lines that match, under their tool call and stage.
 * @param rows The rows so far; the stage's are pushed.
 * @param group The stage.
 * @param needle The search, lower case.
 */
const pushMatches = (rows: LogRow[], group: StageGroup, needle: string): void => {
  const hits = group.lines.filter((line) => holds(line, needle));
  if (hits.length === 0) return;
  const tools = new Set(hits.flatMap((line) => (line.kind === 'line' ? (line.tool ?? []) : [])));
  rows.push({ kind: 'stage', id: group.slug, group });
  for (const line of group.lines) {
    const context = line.kind === 'tool' && tools.has(line.turn.id);
    if (context || holds(line, needle)) rows.push(line);
  }
};

/**
 * Lists the rows the pane draws: each stage's header, and while open its lines, a folded tool call hiding its output; a search shows only matching lines.
 * @param groups The stages.
 * @param isOpen Says whether a stage or tool call key is open.
 * @param query The search, empty for none.
 * @returns The rows in order.
 */
export const rowsOf = (
  groups: readonly StageGroup[],
  isOpen: (key: string) => boolean,
  query: string,
): readonly LogRow[] => {
  const needle = query.trim().toLowerCase();
  const rows: LogRow[] = [];
  for (const group of groups) {
    if (needle !== '') {
      pushMatches(rows, group, needle);
      continue;
    }
    rows.push({ kind: 'stage', id: group.slug, group });
    if (!isOpen(stageKey(group.name))) continue;
    for (const line of group.lines) {
      if (line.kind === 'line' && line.tool !== undefined && !isOpen(toolKey(line.tool))) continue;
      rows.push(line);
    }
  }
  return rows;
};

/**
 * Splits a text around each match of the search, ignoring case.
 * @param text The text.
 * @param query The search, empty for none.
 * @returns The pieces, matches marked.
 */
export const hitsIn = (
  text: string,
  query: string,
): readonly { readonly text: string; readonly hit: boolean }[] => {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const pieces: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (let found = lower.indexOf(needle); found !== -1; found = lower.indexOf(needle, at)) {
    if (found > at) pieces.push({ text: text.slice(at, found), hit: false });
    pieces.push({ text: text.slice(found, found + needle.length), hit: true });
    at = found + needle.length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), hit: false });
  return pieces;
};

/**
 * Finds the line an anchor names, with the keys that must be open to show it.
 * @param groups The stages.
 * @param id The anchor, e.g. "build-12".
 * @returns The keys to open, or undefined when no line has that anchor yet.
 */
export const anchorOf = (
  groups: readonly StageGroup[],
  id: string,
): readonly string[] | undefined => {
  for (const group of groups) {
    const line = group.lines.find((candidate) => candidate.id === id);
    if (line === undefined) continue;
    const tool = line.kind === 'line' ? line.tool : undefined;
    return tool === undefined ? [stageKey(group.name)] : [stageKey(group.name), toolKey(tool)];
  }
  return undefined;
};

/**
 * Writes one tool call's group line for the download.
 * @param turn The tool turn.
 * @returns The line, e.g. "> bash  bun test  failed  3.8s".
 */
const toolText = (turn: Turn): string =>
  ['>', turn.who, turn.summary, turn.outcome, turn.took]
    .filter((part) => part !== undefined)
    .join('  ');

/**
 * Writes the whole run as a plain text log: each stage's header with its state and time, then its lines with their clock, tool output indented.
 * @param groups The stages.
 * @returns The log's text, escapes removed.
 */
export const logText = (groups: readonly StageGroup[]): string =>
  groups
    .map((group) => {
      const facts = [group.state === undefined ? undefined : STATE_WORDS[group.state], group.took]
        .filter((part) => part !== undefined)
        .join(', ');
      const head = `== ${group.label}${facts === '' ? '' : ` (${facts})`}`;
      const lines = group.lines.map((line) =>
        line.kind === 'tool'
          ? `${line.time}  ${toolText(line.turn)}`
          : `${line.time}  ${line.tool === undefined ? '' : '    '}${line.text}`,
      );
      return [head, ...lines].join('\n');
    })
    .join('\n\n')
    .concat('\n');
