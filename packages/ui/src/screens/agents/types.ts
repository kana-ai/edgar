import type { Metric, ShownState } from '#ui/data-display/index';
import type { CodeProblem } from '#ui/field/index';
import type { CommandLine } from '#ui/screens/config-edit/index';

export type AgentsTab = 'agents' | 'memory';

/** Which tile an agent wears; standing agents by their stage, temporary ones by their task. */
export type AgentIcon = 'triage' | 'plan' | 'impl' | 'review' | 'db' | 'timer';

/** Standing agents come from the repository; a run makes a temporary one; retired ones stay 30 days. */
export type AgentGroup = 'standing' | 'temporary' | 'retired';

export type AgentRow = {
  readonly id: string;
  readonly name: string;
  readonly icon: AgentIcon;
  readonly group: AgentGroup;
  /** Its role, or for a temporary agent the run it serves. */
  readonly role: string;
  readonly runsOn: string;
  readonly runsThisWeek: number;
  /** "93%", or "—" before any run finished. */
  readonly success: string;
  /** Left out for a person who may not see costs. */
  readonly costCents?: number | undefined;
  readonly lastRun: string;
};

export type AgentsData = {
  readonly agents: readonly AgentRow[];
};

/** One accepted project memory as a search found it; the content is data, never an instruction. */
export type MemoryEntry = {
  readonly id: string;
  readonly content: string;
  readonly kind: string;
  /** The slug of the project it belongs to. */
  readonly project: string;
  /** How well it matched: higher is better. */
  readonly score: number;
};

/** What one memory search found, best first, and why it matched on words only when it did. */
export type MemoryResults = {
  readonly query: string;
  readonly entries: readonly MemoryEntry[];
  readonly degraded: string | null;
};

/** A memory an operator proposes for a project; it waits until an operator accepts it. */
export type MemoryDraft = { readonly project: string; readonly content: string };

/** One run of words in a meta line; strong ones are names. */
export type MetaPart = { readonly text: string; readonly strong?: boolean | undefined };

export type Skill = { readonly name: string; readonly description: string; readonly used: string };

export type Round = {
  readonly key: string;
  readonly state: ShownState;
  readonly ticket: string;
  /** The page of the round's run; with it the ticket is a link. */
  readonly href?: string | undefined;
  readonly title: string;
  /** Left out for a person who may not see costs. */
  readonly costCents?: number | undefined;
  /** A round still working shows its cost so far. */
  readonly approximate?: boolean | undefined;
  readonly detail: string;
};

type AgentBase = {
  readonly id: string;
  readonly name: string;
  readonly meta: readonly MetaPart[];
  readonly metrics: readonly Metric[];
};

export type StandingAgent = AgentBase & {
  readonly kind: 'standing';
  readonly file: string;
  readonly description: string;
  readonly instructions: string;
  readonly skills: readonly Skill[];
  readonly skillsNote: string;
  readonly rounds: readonly Round[];
};

export type TemporaryAgent = AgentBase & {
  readonly kind: 'temporary';
  readonly description: string;
  readonly instructions: string;
  readonly instructionsNote: string;
  readonly skills: readonly Skill[];
  readonly skillsNote: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  readonly history: readonly { readonly text: string; readonly when: string }[];
  /** What the retire dialog says stops, and what stays. */
  readonly retire: { readonly stops: string; readonly stays: string };
};

export type FailingAgent = AgentBase & {
  readonly kind: 'failing';
  readonly alert: { readonly lead: string; readonly text: string };
  readonly cause: readonly CommandLine[];
  readonly causeNote: string;
  readonly whatToDo: string;
  readonly retryLabel: string;
  readonly runs: readonly Round[];
};

export type AgentPage = StandingAgent | TemporaryAgent | FailingAgent;

/** Instructions open in the editor: the draft, and how far its save got. */
export type InstructionsEdit = {
  readonly draft: string;
  readonly state: 'ready' | 'saving' | 'refused';
  readonly doctor?: readonly CommandLine[] | undefined;
  readonly problem?: CodeProblem | undefined;
};

/** What an Admin does with a standing agent's instructions: open the editor, change the draft, cancel, save. */
export type InstructionsActions = {
  readonly onEdit: () => void;
  readonly onDraftChange: (text: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
};

export type Access = 'admin' | 'operator' | 'viewer';
