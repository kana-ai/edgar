import {
  EvidenceImageName,
  evidenceSectionLimit,
  runId,
  upstreamId,
  type CallFailure,
  type ErrorKind,
  type Problem,
} from '@edgar/core';
import { cardStage, PullWatch } from '@edgar/engine';
import { z } from 'zod';
import { FactRef } from '@edgar/agents';
import { OptionNeeds, Plan, planWaitLimit, type Json } from '../card/plan';
import { reviewLimits, statPathLimit } from '../verdicts/review';
import { ProposedClose, waitLimit } from '../verdicts/triage';
import { prose } from './messages';

const json: z.ZodType<Json> = z.json();

/** A full commit id. */
export const commitId = z.string().regex(/^[0-9a-f]{40}$/);

/** A check's verdict. */
export const checkVerdict = z.enum(['passed', 'failed', 'pending', 'unavailable']);

/** A CI check's verdict as the forge reports it, which may also be skipped: finished without running, so it proves nothing. */
const ciVerdict = z.enum([...checkVerdict.options, 'skipped']);

/** The card a feeder run carries, as the engine's poll builds it, with where and when it was seen, and what stays the same across its sightings, when it is a sighting.; `comments` are its newest comments, newest first, `links` its attachment and linked-card links, and `findings` the stable keys of the findings a scanner card holds, `fixable` whether a fixed version exists for what it names, unknown when absent, `places` the repository paths a scanner finding names, `owner` the person the card belongs to in its tracker, `request` what asked for the run, such as a pull request's head commit or the comment that mentioned Edgar, and `branch` the branch a pull request's change is on, each absent on a card with none and on a run stored before they existed. */
const CardItem = z.strictObject({
  upstreamId,
  key: z.string().min(1).max(100).exactOptional(),
  version: z.string(),
  authorId: z.string(),
  requestedBy: z
    .strictObject({ name: z.string().min(1).max(200), email: z.string().max(320).exactOptional() })
    .exactOptional(),
  owner: z
    .strictObject({ name: z.string().min(1).max(200), role: z.enum(['assignee', 'creator']) })
    .exactOptional(),
  title: z.string(),
  body: z.string(),
  labels: z.array(z.string()),
  url: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  seenAt: z.iso.datetime({ offset: true }).exactOptional(),
  seenCommit: commitId.exactOptional(),
  environment: z.string().min(1).max(100).exactOptional(),
  fingerprint: z.string().min(1).max(200).exactOptional(),
  comments: z.array(z.string()).max(50).exactOptional(),
  links: z.array(z.string()).max(50).exactOptional(),
  findings: z.array(z.string().max(500)).max(100).exactOptional(),
  targets: z.array(z.string().max(500)).max(100).exactOptional(),
  fixable: z.boolean().exactOptional(),
  places: z.array(z.string().max(500)).max(100).exactOptional(),
  request: z.string().min(1).max(200).exactOptional(),
  branch: z.string().max(300).exactOptional(),
});

/** A run that is one part of a change across repositories: the run that planned the change, triage's reason, this repository's plan, and the repositories of the other parts. */
const PartOf = z.strictObject({
  of: runId,
  reason: z.string(),
  plan: Plan,
  siblings: z.array(PullWatch.shape.repository).min(1).max(3),
});

/** The most moves one finding makes in all, each to a project that never ran it. */
export const moveLimit = 3;

/** Where a moved finding came from: the run that moved it, its project's repository, triage's reason there, and how many moves the finding made so far, one for a run stored before moves were counted. */
const MovedFrom = z.strictObject({
  of: runId,
  repository: PullWatch.shape.repository,
  reason: z.string().max(1000),
  hops: z.int().min(1).default(1),
});

/** The input a card.to-pr run starts with; `base` replays the run from an older commit when given, and `riders` are the other findings of a batch the same change fixes, none for a run stored before batches; `recurrenceOf` names the run whose fix did not hold, when the card was seen again on a build that holds it; `part` is set on a run that is one part of a change another run planned, and `moved` on a run of a finding another project's run moved here; `instruction` is what a team member wrote on the card when they asked Edgar to work on it again after a run ended without a merged change, and `instructedAt` when they wrote its newest part, absent on a run stored before it was kept. */
export const RunInput = z.strictObject({
  trust: z.enum(['team', 'outside']),
  item: CardItem,
  riders: z.array(CardItem).max(19).default([]),
  base: commitId.nullable().default(null),
  recurrenceOf: runId.exactOptional(),
  part: PartOf.exactOptional(),
  moved: MovedFrom.exactOptional(),
  instruction: z.string().min(1).max(4000).exactOptional(),
  instructedAt: z.iso.datetime({ offset: true }).exactOptional(),
});
/** The input a card.to-pr run starts with. */
export type RunInput = z.infer<typeof RunInput>;

/**
 * Tells whether a run's finding may still move: it was never moved, or moved fewer than `moveLimit` times.
 * @param input The run input.
 * @returns True when it may.
 */
export function movesLeft(input: Pick<RunInput, 'moved'>): boolean {
  return (input.moved?.hops ?? 0) < moveLimit;
}

/** One stage's settings as a run keeps them from the project's `[stages]`: the agent that runs it in place of the workflow's own, the minutes one turn may run, absent on a run kept before timeouts were, whose sessions read the project file, whether a person approves before it starts, and whether it runs at all. */
export const StageSettings = z.strictObject({
  agent: z.string().min(1).max(40).exactOptional(),
  timeoutMinutes: z.int().min(1).max(240).exactOptional(),
  approval: z.enum(['none', 'before']).default('none'),
  enabled: z.boolean().default(true),
});
/** One stage's settings as a run keeps them. */
export type StageSettings = z.infer<typeof StageSettings>;

/** What the workflow needs to know about the run's project: its forge, repository, checks, CI, whether its commits are signed off, the labels its pull requests get, the path globs a change to which the person who merges approves, the path globs no change may touch, the lines its announcements carry when a change touches some paths, the labels that mark a card a bug, the gates a person clears before the branch, whether its repository is private, so its pull requests may link the card, non-secret configuration, the workspace's other projects with their first repository and every repository they work on, which a change may also need, a state stored before the full list read as the first alone, where its releases are read when it waits for a merged fix to run, what it sets for each mounted extension, its stage settings and its `[workflows."card.to-pr"]` knobs, which the first step keeps for the whole run; a state stored before sign-off, labels, protected paths, never_edit paths, notices, privacy, stage settings or knobs existed reads as not signed off, unlabeled, protecting and barring nothing, with no notices, public, running every stage as the workflow does and with the workflow's own knobs. */
export const ProjectFacts = z.strictObject({
  mount: z.string().min(1),
  repository: PullWatch.shape.repository,
  defaultBranch: z.string().min(1),
  checks: z.array(
    z.strictObject({
      name: z.string().min(1),
      run: z.string().min(1),
      required: z.boolean().optional(),
      timeoutSeconds: z.int().positive().optional(),
      paths: z.array(z.string().min(1)).max(20).optional(),
      cwd: z.string().min(1).optional(),
    }),
  ),
  ci: z.enum(['expected', 'none']),
  signOff: z.boolean().default(false),
  labels: z.array(z.string().min(1).max(50)).max(10).default([]),
  protected: z.array(z.string().min(1).max(200)).max(50).default([]),
  neverEdit: z.array(z.string().min(1).max(200)).max(50).default([]),
  notices: z
    .array(
      z.strictObject({
        paths: z.array(z.string().min(1).max(200)).min(1).max(20),
        text: z.string().min(1).max(100),
      }),
    )
    .max(10)
    .default([]),
  bugLabels: z.array(z.string().min(1).max(50)).max(10).default(['bug']),
  approvals: z
    .array(z.enum(['push_branch', 'open_pr']))
    .max(2)
    .default([]),
  private: z.boolean().default(false),
  configuration: json,
  analyze: z.boolean().default(false),
  allowInstalls: z.boolean().default(false),
  neighbours: z
    .array(
      z.strictObject({
        project: z.string().min(1),
        repository: PullWatch.shape.repository,
        repositories: z.array(PullWatch.shape.repository).min(1).max(20).exactOptional(),
      }),
    )
    .max(50)
    .default([]),
  releases: z
    .strictObject({
      mount: z.string().min(1),
      service: z.string().min(1),
      environment: z.string().min(1),
      waitDays: z.int().min(1),
    })
    .optional(),
  extensions: z.record(z.string(), z.record(z.string(), json)).exactOptional(),
  stages: z.record(z.string().min(1).max(40), StageSettings).default({}),
  knobs: z
    .strictObject({
      growthRatio: z.number().min(1).max(10),
      extraFiles: z.int().min(0).max(50),
      bounceWithoutFindings: z.boolean().default(true),
      bounceReadsFirst: z.boolean().default(false),
      fullFirstReview: z.boolean().default(false),
    })
    .default({
      growthRatio: reviewLimits.maxGrowthRatio,
      extraFiles: reviewLimits.maxExtraFiles,
      bounceWithoutFindings: true,
      bounceReadsFirst: false,
      fullFirstReview: false,
    }),
});
/** What the workflow needs to know about the run's project. */
export type ProjectFacts = z.infer<typeof ProjectFacts>;

/** How much of an agent's unreadable reply is kept to show it again, in characters. */
export const reaskReplyLimit = 20_000;

/** An agent's reply that did not match its schema, sent back to its step once: the step, each problem with its path, and the reply, cut to the limit; the state carries it, so a restart still counts the attempt. */
export const Reask = z.strictObject({
  step: z.string().min(1),
  problems: z.array(z.string().min(1).max(300)).min(1).max(20),
  reply: z.string().max(reaskReplyLimit),
});
/** An agent's reply that did not match its schema, sent back to its step once. */
export type Reask = z.infer<typeof Reask>;

/** The optional field every state an agent step reads carries for its one second try. */
export const reask = Reask.optional();

/** Another open card of the project that Edgar has a run for: its title, untrusted, its key and its link as the engine's `namedCard` names it, each when it may be shown, so a machine finding not filed yet has neither, the title and link of the pull request its run opened, absent before one opened and on a card read before pull requests were listed, and, when known, the fix targets its run carries and the paths its plan changes. */
const OtherCard = z.strictObject({
  title: z.string(),
  key: z.string().exactOptional(),
  url: z.string().exactOptional(),
  pull: z.strictObject({ title: z.string(), url: z.string() }).exactOptional(),
  targets: z.array(z.string().max(500)).max(100).exactOptional(),
  paths: z.array(z.string().max(500)).max(200).exactOptional(),
});
/** Another open card of the project that Edgar has a run for. */
export type OtherCard = z.infer<typeof OtherCard>;

/** The most pull requests merged or closed lately that triage reads. */
export const landedLimit = 10;

/** A pull request of the project's repository merged, or closed without merging, lately: its title, untrusted, its link, whether it merged, when it closed, the account that merged or closed it, when the forge names one, and up to 20 of the files it changes. */
export const LandedPull = z.strictObject({
  title: z.string().max(1000),
  url: z.string().max(2000),
  state: z.enum(['merged', 'closed']),
  closedAt: z.iso.datetime(),
  closedBy: z.string().max(100).exactOptional(),
  paths: z.array(z.string().max(1000)).max(20),
});
/** A pull request of the project's repository merged or closed lately. */
export type LandedPull = z.infer<typeof LandedPull>;

/** The most open pull requests triage reads. */
export const openLimit = 30;

/** An open pull request of a repository of the workspace: the repository, the branch it goes into, its title and the start of its description, both untrusted and the description empty for one from a fork, its link, whether its head branch is in another repository, such as a fork, whether Edgar opened it, by the branch prefix of a run in the same repository, when it was last updated, and up to 20 of the files it changes. */
export const OpenChange = z.strictObject({
  repository: z.string().max(200),
  base: z.string().max(1000),
  title: z.string().max(1000),
  url: z.string().max(2000),
  fork: z.boolean(),
  byEdgar: z.boolean(),
  updatedAt: z.iso.datetime(),
  body: z.string().max(500),
  paths: z.array(z.string().max(1000)).max(20),
});
/** An open pull request of a repository of the workspace. */
export type OpenChange = z.infer<typeof OpenChange>;

/** The most runs and pull requests one wait names. */
export const holdersLimit = 10;

/** Why a run or pull request holds a waiting run: triage named it, its plan changes a path this plan changes, its cards fix a target this card fixes, it may make this change, it changes some of the same lines differently, or it already makes this change and the card follows it; and, for a review's push, the run that opened the pull request, a revision of it, or another review of it still writes to it. */
export const HoldReason = z.enum([
  'named',
  'paths',
  'targets',
  'change',
  'lines',
  'covers',
  'opener',
  'revision',
  'review',
]);
/** Why a run or pull request holds a waiting run. */
export type HoldReason = z.infer<typeof HoldReason>;

/** The longest title a holder keeps. */
export const holderTitleLimit = 1000;

/** The longest link a holder keeps. */
export const holderLinkLimit = 2000;

/** One run or pull request a wait waits for: a run by its card's title and link, or its key when it has no link, a pull request by its title and link, and why it holds the run. */
export const Holder = z.strictObject({
  title: z.string().max(holderTitleLimit),
  link: z.string().max(holderLinkLimit).exactOptional(),
  why: HoldReason,
});
/** One run or pull request a wait waits for. */
export type Holder = z.infer<typeof Holder>;

/** What a timed wait on other work waits for, which the run page shows on the wait: each run or pull request that holds it, the first `holdersLimit` of them, how many held it when that cut any, and when it checks again. */
export const Held = z.strictObject({
  until: z.iso.datetime(),
  by: z.array(Holder).max(holdersLimit),
  total: z.int().min(1).exactOptional(),
});

/** After the card was marked seen: the run input, the project, and the project's other open cards Edgar has runs for, so triage can spot a duplicate, the project's pull requests merged or closed lately that touch what the card fixes, and the open pull requests of the workspace's repositories, each read after it, and the other projects a finding can be moved to; a state stored before any was read has none. `waits` counts the times triage waited for an earlier run to plan, absent before the first, and `retriaged` is set once triage was sent back about a scanner finding's close or a "person" Edgar should not hand on, absent before, so it is sent back at most once a run, with `retriage` holding what triage hears that time, apart from `reask`, so the format and elsewhere send-backs keep their own once. `rebased` is the merged pull request a run waited for and then started again from on a fresh checkout of the new base, kept through every later jump so that happens at most once a run; `reslotted` is set once a run whose checkout did not hold its base commit went back to a fresh checkout of the base, kept the same way, so that happens at most once a run too. `holding` is what the timed wait the run is in waits for, set only on the jump into a wait on other work and dropped by the step after it; `overlapWaited` is how many seconds the run has spent in its overlap waits so far, at triage, before its checkout, before review and before its claim, which share one 3-day limit, kept through a plan made again, absent before the first; and `overlapFrom` is when the overlap wait the run is in, or coming back from, began, absent once it goes on. */
export const Seen = z.strictObject({
  input: RunInput,
  project: ProjectFacts,
  others: z.array(OtherCard).max(50).default([]),
  recent: z.array(LandedPull).max(landedLimit).default([]),
  open: z.array(OpenChange).max(openLimit).default([]),
  movable: z.array(z.string().min(1)).max(50).default([]),
  waits: z.int().min(1).max(waitLimit).exactOptional(),
  retriaged: z.int().min(1).max(1).exactOptional(),
  retriage: Reask.omit({ step: true }).exactOptional(),
  reask,
  rebased: LandedPull.exactOptional(),
  reslotted: z.literal(true).exactOptional(),
  holding: Held.exactOptional(),
  overlapWaited: z.int().min(0).exactOptional(),
  overlapFrom: z.iso.datetime().exactOptional(),
});

/** A run's checkout: its folder, the commit it was made at, when that commit was read as the head of the default branch, absent for a pinned base and a checkout stored before it was kept, and the local commit the last review round saved the change in, which the push lays on the branch with the commits before it, with how many review fix passes it saved, so a pass number is never used twice, across a plan made again or a retry too; a checkout no round saved yet, or one stored before rounds were saved, has neither. */
export const slotFacts = z.strictObject({
  path: z.string().min(1),
  base: commitId,
  at: z.iso.datetime().exactOptional(),
  saved: commitId.exactOptional(),
  passes: z.int().min(0).exactOptional(),
});

/**
 * Which person wait each question so far was for, oldest first, so a repeat of a wait's question goes under the first one's notice.
 * shortcut: `blocked`, `park` and `hold` stay for runs waiting at the upgrade, remove once no unfinished run has one; no new question names `blocked` or `park`, and `hold` now only asks for a protected path or an approval.
 */
const asked = z.array(
  z.enum([
    'blocked',
    'park',
    'hold',
    'ci-park',
    'catch-up-park',
    'approve-implement',
    'approve-review',
    'approve-bounce',
    'approve-vet',
    'apply',
    'held',
  ]),
);

/** The instructions people gave with their answers, oldest first, for every later round; a state stored before they existed reads as none. */
const instructions = z.array(z.string()).default([]);

/** The most times a run plans its change again, for every reason together: a plan the implementer found wrong, an empty change, spent refusals and a review loop that stopped short of clean. */
export const maxReplans = 2;

/** Why the plan went back to the planner and what was learned, the plan it found wrong, the checkout and questions the next attempt keeps, the work already in that checkout included, how many times the run planned again so far, and how many review rounds the plans before it ran; a replan stored before the count was kept is the first, and one stored before the rounds were kept counts none. */
const Replan = z.strictObject({
  reason: z.string().min(1),
  previous: z.string(),
  slot: slotFacts,
  asked,
  instructions,
  count: z.int().min(1).max(maxReplans).default(1),
  rounds: z.int().min(0).exactOptional(),
});

/** What the analyst found before the plan: why the problem happens, where in the code, and what shows it. */
export const Analysis = z.strictObject({
  cause: prose(2000),
  locations: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(500),
        line: z.int().min(1),
        why: prose(500),
      }),
    )
    .max(20),
  evidence: prose(2000),
});
/** What the analyst found before the plan. */
export type Analysis = z.infer<typeof Analysis>;

/** A decision made before the plan: the planner's question and the answer, the option's label first; `by` is `edgar` when Edgar took its own recommendation because the option needed nothing from a person, and absent for a person's answer. */
const Decision = z.strictObject({
  question: z.string(),
  answer: z.string(),
  by: z.literal('edgar').exactOptional(),
});

/** The lines a finding is about, 1-based on the new side of the change, first to last. */
const FindingLines = z
  .strictObject({ start: z.int().min(1), end: z.int().min(1) })
  .refine((lines) => lines.end >= lines.start, { message: 'end is before start' });

/** One review finding: its id, the file and what is wrong; a reviewer that places it also gives the lines, how much it matters, why, and the exact text that replaces those lines, an empty one deleting them, and a bouncer that upholds it says how it reproduced it. `personCheck` marks a finding whose only demand is a proof the session cannot give, such as a live run against a real database server, so a person runs that check and it never blocks the change; `personNeeds` says what only a person has for it: `access`, such as credentials, money or production, or an `environment` Edgar cannot reach, such as a physical device, and a mark without it is no person check, since a choice between behaviours never is one. A finding stored before these existed has none of them. */
export const Finding = z.strictObject({
  id: z.string().min(1).max(100),
  path: z.string().min(1).max(500),
  line: FindingLines.exactOptional(),
  severity: z.enum(['blocker', 'major', 'minor', 'suggestion']).exactOptional(),
  summary: prose(1000),
  why: prose(1000).exactOptional(),
  suggestion: z.string().max(20_000).exactOptional(),
  evidence: prose(2000).exactOptional(),
  personCheck: z.literal(true).exactOptional(),
  personNeeds: z.enum(['access', 'environment']).exactOptional(),
});

/** After triage decided to work; `replan` is set once the plan went back to the planner, at most `maxReplans` times a run; `analysis` is the analyst's, when the project turns analysis on; `facts` are the facts triage cited, absent on a state stored before they were kept and on a run that skipped triage; `decisions` are what was decided when the planner asked, oldest first, absent before the first; `typedValueRefused` is set once a question was sent back for offering an option that needs a person to type a value; `askLimitReached` once a question was sent back because people had already answered as many as a run may ask; `moveRefused` says why Edgar could not move the card where the planner said, once it sent the planner back for it; `declineRefused` why Edgar did not take the planner's decline of a scanner finding, once it sent the planner back for it; `personChecks` are the checks only a person can run that a review upheld before the plan went back, so a new plan's review loop still holds the change for them, absent before any; `outsideDefects` are the real defects outside the change the bouncer found before the plan went back, so the card and the pull request still name them, absent before any; `planWaits` how many times the run waited for a time its planner named, and `planWaitFrom` when its first such wait was decided, which the waits' days count from, both absent before the first; `namedRun` is the earlier run triage named in its own "run" when it decided "wait" and the card was worked instead, which the run waits for before its checkout until it opens its pull request, absent otherwise. */
export const Triaged = Seen.extend({
  reason: z.string(),
  replan: Replan.nullable(),
  analysis: Analysis.optional(),
  facts: z.array(FactRef).max(20).exactOptional(),
  decisions: z.array(Decision).exactOptional(),
  typedValueRefused: z.literal(true).exactOptional(),
  askLimitReached: z.literal(true).exactOptional(),
  moveRefused: z.string().exactOptional(),
  declineRefused: z.string().exactOptional(),
  personChecks: z.array(Finding).max(50).exactOptional(),
  outsideDefects: z.array(Finding).max(50).exactOptional(),
  planWaits: z.int().min(1).max(planWaitLimit).exactOptional(),
  planWaitFrom: z.iso.datetime({ offset: true }).exactOptional(),
  namedRun: z.string().min(1).max(600).exactOptional(),
});

/** While the run waits for the time its planner named before planning again: that time, as an ISO time with its offset. */
export const PlanWaiting = Triaged.extend({ until: z.iso.datetime({ offset: true }) });

/** After triage asked a person first: its reason or question, and, when it asks to close the scanner finding the card is, the note and why; a question stored before it could has none. */
export const Asking = Seen.extend({
  question: z.string(),
  close: ProposedClose.exactOptional(),
});

/** After the planner asked a person to decide before it plans: its question in its own words, and the options it offers, each with what it needs when the planner said; a question stored before that has none. */
export const Deciding = Triaged.extend({
  question: z.strictObject({
    text: z.string(),
    options: z.array(
      z.strictObject({
        optionId: z.string(),
        label: z.string(),
        needs: OptionNeeds.exactOptional(),
      }),
    ),
  }),
});

/** After the plan was saved and the input and configuration frozen. */
export const Planned = Triaged.extend({
  plan: Plan,
  frozen: z.strictObject({ input: json, configuration: json, digest: z.string() }),
});

/** The bouncer's risk of the change as it will ship once the upheld findings are fixed, with its reason. */
export const BouncerRisk = z.strictObject({
  level: z.enum(['low', 'medium', 'high']),
  reason: prose(1000),
});

/** The most characters of the fixer's own account of a round's changes that the round keeps. */
export const roundChangedLimit = 2000;

/** The most files a round keeps the changed lines of. */
export const changedFilesLimit = 100;

/** The most changed line ranges a round keeps for one file; a file with more is kept whole. */
export const changedRangesLimit = 200;

/** The lines one file's change replaces against the run's base, as a diff with no context gives them: each range is its first base line, how many base lines it replaces, 0 for lines inserted after that line, and the first 16 hex characters of the sha256 of the lines it adds joined by newlines, empty when it adds none; a file with no range stands for the whole file. */
export const ChangedLines = z.strictObject({
  path: z.string().min(1),
  ranges: z
    .array(
      z.strictObject({
        start: z.int().min(0),
        count: z.int().min(0),
        added: z.string().regex(/^(?:[0-9a-f]{16})?$/),
      }),
    )
    .max(changedRangesLimit),
});
/** The lines one file's change replaces against the run's base. */
export type ChangedLines = z.infer<typeof ChangedLines>;

/** One line of a review fix's commit message: the finding fixed, by its id, and what the fix does, in one line. */
export const FixLine = z.strictObject({ id: z.string().min(1).max(100), message: prose(72) });

/** The paths of the files the last review fix changed, against the commit the round before saved, at most 100; a fix that changed more, or a path longer than 500 characters, keeps none. */
export const FixedPaths = z.array(z.string().min(1).max(500)).max(100);

/** Why the bouncer dropped a finding: the code or a run shows it is no defect, it tried and could not show it, a matter of taste, the same as another finding, a real defect in code the change neither touches nor calls, or one the base commit already has the same way, which may be in a file the change touches. A finding the bouncer reproduced is never dropped for how small it is. */
export const DropKind = z.enum([
  'disproved',
  'unreproduced',
  'taste',
  'duplicate',
  'unrelated',
  'preexisting',
]);

/** A finding the bouncer dropped, with why and the kind of drop; one stored before kinds existed has none and reads as before. */
export const Dropped = z.strictObject({
  finding: Finding,
  reason: z.string(),
  kind: DropKind.exactOptional(),
});

/** The recorded facts of one review round: the whole diff against the base after it, the lines it replaces in each file, the tree's fingerprint, the findings upheld and dropped, why the reviewer could not read the change, if it could not, the bouncer's risk, what the fixer said it changed for the round and the line it gave each finding it fixed, and the upheld findings only a person can check, which never count as upheld, so they never reach the fixer nor hold the loop open, and the paths the fix before the round changed, which a first round, a round with no saved commit or whose fix could not be read or changed too many files, and a round stored before them lack. */
export const RoundFacts = z.strictObject({
  round: z.int().min(1),
  changedPaths: z.array(z.string()),
  diffLines: z.int().min(0),
  fingerprint: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('computed'), value: z.string() }),
    z.strictObject({ kind: z.literal('failed') }),
  ]),
  upheld: z.array(Finding),
  dropped: z.array(Dropped),
  reReviewed: z.boolean(),
  unreviewed: z.string().nullable().default(null),
  risk: BouncerRisk.exactOptional(),
  changed: prose(roundChangedLimit).exactOptional(),
  fixes: z.array(FixLine).exactOptional(),
  left: z.array(z.string().min(1).max(100)).max(100).exactOptional(),
  hunks: z.array(ChangedLines).max(changedFilesLimit).exactOptional(),
  personChecks: z.array(Finding).exactOptional(),
  fixedPaths: FixedPaths.exactOptional(),
});

/** A refusal the implementer can act on: the problem's code, its sentence, and for work left undone how many parts were listed, which refusals stored before it was kept lack. */
const Failure = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  undone: z.int().min(1).max(20).optional(),
});

/** The commit message, the notes for the pull request and why no test fails on the base commit, as the implementer's last reply gave them; a state stored before they existed reads as none. */
const work = z
  .strictObject({
    commitMessage: z.string().min(1).max(72).nullable(),
    notes: z.string().min(1).max(2000).nullable(),
    proofSkipped: z.string().min(1).max(300).nullable().default(null),
  })
  .default({ commitMessage: null, notes: null, proofSkipped: null });

/** No commit message, notes or reason yet. */
export const noWork = { commitMessage: null, notes: null, proofSkipped: null } as const;

/** How many of a pull request's newest comments its review reads, and how much of each, in characters. */
export const conversationLimits = { comments: 30, characters: 1000 };

/** What a review of a person's pull request reads besides its diff, all untrusted: the forge's checks on its head that did not pass, with their verdicts, its newest comments, oldest first, and the names of Edgar's own checks it failed before any fix, which a fix may not add to; while its checks run on a head the review caught up with, the fingerprint of the tree there, empty until they ran or when it cannot be read. */
export const PullContext = z.strictObject({
  checks: z.array(z.strictObject({ name: z.string().max(200), verdict: ciVerdict })).max(50),
  conversation: z
    .array(z.string().max(conversationLimits.characters))
    .max(conversationLimits.comments),
  failing: z.array(z.string()).default([]),
  baseline: z.string().max(200).exactOptional(),
});
/** What a review of a person's pull request reads besides its diff. */
export type PullContext = z.infer<typeof PullContext>;

/** Another change that touches lines the run changes, differently: its title and its pull request's link once it has one. */
export const NearChange = z.strictObject({
  title: z.string().max(1000),
  url: z.string().max(2000).exactOptional(),
});

/** The most other changes a waiting run names. */
export const nearLimit = 5;

/** When a run began to wait for other open runs that change some of the same lines differently, and which they are. */
const Waiting = z.strictObject({
  since: z.iso.datetime(),
  near: z.array(NearChange).max(nearLimit),
});

/** The open change that already makes the run's change, which the run follows instead of repeating it: its title, its pull request once one is open, and when the run began to follow it. */
export const Covering = z.strictObject({
  title: z.string().max(1000),
  pull: z.string().max(2000).exactOptional(),
  since: z.iso.datetime(),
});

/** After the run's checkout was made at its base commit, with the loops' history: the implementer's refusals and the review rounds, and what its last reply said for the commit and the pull request; `context` is what pr.review read of the pull request, which card.to-pr has none of; `basePassed` names the checks that passed on the base commit, which verify does not run there again in the run; `extraRound` is set once a review that could not read the change got its one more round, so the next such review plans the change again; `stopped` is why a review loop stopped short of clean: a revision's checks then run once more on the tree it pushes and it goes straight to the verifier, and a card run whose loop stopped with no blocker left after it planned again as often as it may goes on to the verifier with what is left held open; `recheck` is what an earlier revision's review left open, which the bouncer of a revision's first review round upholds or drops beside the reviewer's findings; `waiting` is when the run began to wait for other open runs that change some of the same lines differently and which they are, kept through the review loop once the check before review waited, so the waits before review and before the claim share one 3-day limit, and kept past the wait before the claim only when it ran out, so the pull request names them; `covering` is the open change the run follows while it makes the same change, kept through its waits and dropped once the run goes on to make the change itself; `followed` is then that change's pull request, kept through every later step, so it never covers the run again once it closed without merging. */
export const Slotted = Planned.extend({
  slot: slotFacts,
  failures: z.array(Failure),
  rounds: z.array(RoundFacts),
  extraRound: z.literal(true).exactOptional(),
  asked,
  instructions,
  work,
  context: PullContext.exactOptional(),
  basePassed: z.array(z.string().min(1)).max(50).exactOptional(),
  stopped: z.string().min(1).max(2000).exactOptional(),
  recheck: z.array(Finding).max(50).exactOptional(),
  waiting: Waiting.exactOptional(),
  covering: Covering.exactOptional(),
  followed: z.string().max(2000).exactOptional(),
});

/** After the implementer named the test it added, or none. */
export const Implemented = Slotted.extend({
  test: z.strictObject({ name: z.string().min(1), run: z.string().min(1) }).nullable(),
});

/** After the bug's test was shown to fail on the base commit, or the card is not a bug; the implementer's test stays for the verifier. */
export const Proved = Implemented.extend({ proof: z.enum(['fails_on_base', 'not_a_bug']) });

/** The redacted end of a failed check's output, at most 60 lines and 8 KiB, and how many seconds the check ran, which outputs stored before durations were kept lack. */
const CheckOutput = z.strictObject({
  check: z.string(),
  tail: z.string().max(8192),
  seconds: z.int().nonnegative().optional(),
});

/** One check's verdict, exit code and seconds, whether it fails the same way on the base commit, or fails there another way, so its environment is broken, the first lines that fail there quoted, which a result stored before they were kept lacks, and whether it is advisory. */
const CheckResult = z.strictObject({
  name: z.string(),
  verdict: checkVerdict,
  exitCode: z.int().nullable(),
  failsOnBase: z.literal(true).optional(),
  failsOnBaseDifferently: z.literal(true).optional(),
  baseLines: z.string().max(400).optional(),
  advisory: z.literal(true).optional(),
  seconds: z.int().nonnegative().optional(),
});

/** After the base proof or Edgar's checks refused the change, with the refusal for the implementer, the end of each failed check's output, and each check's result when the checks refused it; a refusal stored before outputs or results were kept has none. */
export const Refused = Slotted.extend({
  refusal: Failure,
  outputs: z.array(CheckOutput).max(20).default([]),
  verify: z.strictObject({ verdict: checkVerdict, checks: z.array(CheckResult) }).optional(),
});

/** What Edgar's own checks ran on a change: the verdict, passed, none to run, unproved when checks ran and none proves the change, or failed for a pull request a review reads with the checks it failed before any fix, and each check's result. */
export const VerifyFacts = z.strictObject({
  verdict: z.enum(['passed', 'no_checks', 'unproved', 'failed']),
  checks: z.array(CheckResult),
});

/** After Edgar's own checks passed, or the project lists none. */
const Verified = Proved.extend({ verify: VerifyFacts });

/** How much of the change's diff the reviewer's prompt carries, in characters. */
export const diffLimit = 60_000;

/** A diff for the reviewer, cut at a line within the limit. */
const ReviewDiff = z.strictObject({ text: z.string().max(diffLimit), cut: z.boolean() });

/** What a check for another change that already makes the run's change keeps on the state, before the first review round and again before the claim: `landed` is a pull request merged since the run's base, or closed without merging lately, that provably makes the same change, `touched` one closed without merging that changed some of the same lines differently, `moved` one the run waited for that merged with another change, and `pending` what the open pull requests of the run's repository hold, whoever opened them: the first that provably makes the same change, and those that change some of the same lines differently. */
const covers = {
  landed: LandedPull.exactOptional(),
  touched: LandedPull.exactOptional(),
  moved: LandedPull.exactOptional(),
  pending: z
    .strictObject({ same: NearChange.exactOptional(), near: z.array(NearChange).max(nearLimit) })
    .exactOptional(),
};

/** After the checks, with the change's diff against the base for the reviewer, cut at a line within the limit, and, for a round after a fix when the project turns `full_first_review` on, the diff against the commit the last round saved, which a state from before it lacks, and `fixedPaths`, the paths the last fix changed against that commit, which the round keeps; before the first review round, `hunks` holds the lines the change replaces, as a round records them, and the check before review keeps what it found, both dropped once the run goes on to review. */
export const Reviewable = Verified.extend({
  diff: ReviewDiff,
  delta: ReviewDiff.exactOptional(),
  fixedPaths: FixedPaths.exactOptional(),
  hunks: z.array(ChangedLines).max(changedFilesLimit).exactOptional(),
  ...covers,
});

/** The most findings a reviewer lists in one round. */
export const reviewerFindingLimit = 50;

/** The most problems a bouncer adds of its own in one round. */
export const bouncerFindingLimit = 20;

/** The most findings one round upholds: every finding the reviewer listed and every problem the bouncer added, so a review that posts them all can always store them. */
export const upheldLimit = reviewerFindingLimit + bouncerFindingLimit;

/** The size of the change's whole diff against the base, which a round that reviews only a fix keeps too: the files it changes, the lines it adds and removes, whether it was cut, so the counts cover only its first part, and the paths of the files it changes, up to a limit, which a size stored before they were kept lacks. */
export const DiffStat = z.strictObject({
  files: z.int().min(0),
  added: z.int().min(0),
  removed: z.int().min(0),
  cut: z.boolean(),
  paths: z.array(z.string().min(1)).max(statPathLimit).exactOptional(),
});

/** After the reviewer listed its findings, with the size of the change's whole diff against the base, which a state stored before the size was kept lacks, and the paths the last fix changed, as verify read them, for the bouncer and then the round. */
export const Findings = Verified.extend({
  findings: z.array(Finding).max(reviewerFindingLimit),
  diffStat: DiffStat.exactOptional(),
  fixedPaths: FixedPaths.exactOptional(),
});

/** After the bouncer upheld every defect it reproduced, whatever its severity, and dropped the rest, with a reason and a kind each, and rated the risk of the change as it will ship; `unreviewed` is why the reviewer could not read the change, which no bouncer sees, drops or rates, a round stored before the risk has none, and `personChecks` are the upheld findings only a person can check, kept apart from `upheld`, which a state stored before them lacks. */
export const Bounced = Findings.extend({
  upheld: z.array(Finding),
  dropped: z.array(Dropped.extend({ reason: z.string().min(1) })),
  unreviewed: z.string().nullable(),
  risk: BouncerRisk.exactOptional(),
  personChecks: z.array(Finding).max(upheldLimit).exactOptional(),
});

/** What one evidence provider gave the run, by its mount: the markdown section for the pull request body with the names of its files kept in the run's folder and the public name of each image among them, and the head it was taken again at when a later push changed the pull request, or the code of the failure that leaves only a note; an entry from before public names has none. */
export const EvidenceEntry = z.union([
  z.strictObject({
    mount: z.string().min(1).max(64),
    section: z.string().max(evidenceSectionLimit),
    files: z.array(z.string().min(1).max(100)).max(20),
    images: z.record(z.string().min(1).max(100), EvidenceImageName).exactOptional(),
    take: commitId.exactOptional(),
  }),
  z.strictObject({ mount: z.string().min(1).max(64), failure: z.string().min(1).max(100) }),
]);
/** What one evidence provider gave the run. */
export type EvidenceEntry = z.infer<typeof EvidenceEntry>;

/** The most characters of why another part of a change ended that a run keeps. */
export const partReasonLimit = 2000;

/** How another part of a change across repositories ended: declined, covered by another change, failed, with why and what a person can do, its pull request closed without a merge, or merged. */
const PartEnding = z.strictObject({
  ending: z.enum(['declined', 'covered', 'failed', 'closed', 'merged']),
  reason: z.string().max(partReasonLimit),
  fix: z.string().max(partReasonLimit).exactOptional(),
});

/** Another part of a change across repositories as the verifier reads it: its repository, the pull request it opened, with its number and the forge mount it is on, how it ended without one, and whether it told the run that planned the change that its pull request is ready for review. */
export const PartOutcome = z.strictObject({
  repository: PullWatch.shape.repository,
  url: z.string().min(1).nullable(),
  ending: PartEnding.nullable(),
  number: PullWatch.shape.number.exactOptional(),
  mount: PullWatch.shape.mount.exactOptional(),
  ready: z.literal(true).exactOptional(),
});

/** After a review round was recorded, with what the evidence providers gave once it was collected, how the other parts of a change across repositories stood when the verifier was started, and, for a review of a pull request, the level of its author as read once for its pictures and its plan; a state from before either, a workspace that mounts no provider, or a change in one repository, has none. */
export const Reviewed = Verified.extend({
  rounds: z.array(RoundFacts).min(1),
  evidence: z.array(EvidenceEntry).max(32).exactOptional(),
  partOutcomes: z.array(PartOutcome).max(3).exactOptional(),
  reviewLevel: z
    .enum(['just_fix_it', 'ask_blockers', 'ask_everything', 'review_only'])
    .exactOptional(),
});

/** The options of a change that waits for a person before the branch, for a protected path or an approval: open the pull request, or stop. */
export const HoldOption = z.enum(['ship', 'stop']);

/** One thing no check proved, and why. */
const Untested = z.strictObject({ what: prose(300), why: prose(1000) });

/** One thing a review left open: what and why, as the hold lists it, with the path of the finding it came from, which an entry stored before paths were kept lacks. */
const LeftOpen = Untested.extend({ path: z.string().min(1).max(500).exactOptional() });

/** A choice between behaviours an agent met and decided itself, never a person's to make: what it chose and why in one line. */
const MadeDecision = z.strictObject({ what: prose(300), why: prose(600) });

/** What the verifier answers: what no check proved, the risk with its reason, whether the change ships or is held with what is open before merge, what the diff does in its words, and for a hold what a person reviewing the draft must check, as a question, with the answer it recommends; a reply from before those last fields has none. `unjudged` is never the verifier's either: Edgar sets it on the hold a push nobody judged carries, kept while that hold holds, so a person's mark-ready never lifts it; `leftOpen` is never the verifier's: Edgar sets it on a change pushed with what its review still upholds, which holds the change until a later revision's review clears it or a person answers the held draft's question that they checked it on that head, whatever a second look says; an empty list is a revision's review that left nothing open, and none is a verdict that did not review the change; each entry keeps the path of the finding it came from, so a later revision's review finds it again. `personChecks` is never the verifier's either: Edgar sets it on a change whose review upheld checks only a person can run, each with the path it is about, which holds the change for proof only, so its pull request is still marked ready, as `proofOnly` says; a verdict from before it, or with none, has none. `partEndings` is never the verifier's either: Edgar sets it on a change another part of whose change across repositories was declined, each with its repository and reason, which holds the change, named as open before merge, whatever a second look says. `decisions` are the choices between behaviours the verifier met and decided itself, which the body lists and which never hold the change; a verdict from before them has none. `lifted` names each check only a person can run that a run recorded on the same tree already covers, by the finding's id and the run's id, as `recordedRuns` lists them; Edgar keeps only lifts that cite one of its own checks that passed there and that the check names by command or whose command covers its path, never one for a check that needs a person's access, and a check no kept lift names stays held. */
export const Vetting = z.strictObject({
  untested: z.array(Untested).max(50),
  risk: z.enum(['low', 'medium', 'high']),
  riskReason: prose(1000),
  verdict: z.enum(['ship', 'hold']),
  changed: z.string().trim().pipe(prose(2000)).optional(),
  question: z.string().trim().pipe(prose(300)).optional(),
  recommendation: HoldOption.optional(),
  leftOpen: z.array(LeftOpen).max(50).exactOptional(),
  unjudged: z.literal(true).exactOptional(),
  personChecks: z.array(prose(600)).max(50).exactOptional(),
  partEndings: z.array(prose(600)).max(3).exactOptional(),
  decisions: z.array(MadeDecision).max(20).exactOptional(),
  lifted: z
    .array(z.strictObject({ finding: z.string().min(1).max(100), run: z.string().min(1).max(200) }))
    .max(50)
    .exactOptional(),
});

/**
 * Tells whether a hold asks only for proof no check of this run can give, such as a check only a person can run or what the verifier found untested: nothing the review left open, no push nobody judged, and no other part of the change declined. Such a hold still marks the pull request ready, and its body lists what a reviewer must check.
 * @param vetting The verdict.
 * @returns True for a hold that asks only for proof.
 */
export function proofOnly(vetting: z.infer<typeof Vetting>): boolean {
  const { leftOpen = [], partEndings = [] } = vetting;
  return (
    vetting.verdict === 'hold' &&
    leftOpen.length === 0 &&
    partEndings.length === 0 &&
    vetting.unjudged !== true
  );
}

/** After the verifier read the change, with what the check before the claim found, and `claimed`, set once the run claimed its branch, so no other run's change of the same lines pushes after it. */
export const Vetted = Reviewed.extend({
  vetting: Vetting,
  ...covers,
  claimed: z.literal(true).exactOptional(),
});

/** After the run's branch was created at the base commit, or, for a retry that takes over an open pull request an ended run of its card opened, chosen as that pull request's head branch, with the pull request and the head the branch was at, which the run's first push starts from. */
export const Branched = Vetted.extend({
  branch: z.string().min(1),
  takeover: z
    .strictObject({ number: z.int().min(1), url: z.string().min(1), head: commitId })
    .exactOptional(),
});

/** After the recorded paths were committed on the branch: its head, and the paths it changes against the checkout's commit, which a later push sends too, none for a state stored before they were kept. */
export const Committed = Branched.extend({
  head: commitId,
  held: z.array(z.string().min(1)).default([]),
});

const CheckRun = z.strictObject({ id: z.string(), name: z.string(), verdict: ciVerdict });

/** The most check names the CI progress keeps of one head, and the characters it keeps of each. */
const nameLimits = { count: 200, length: 500 };

/** Check names, as a head reported them. */
const checkNames = z.array(z.string().max(nameLimits.length)).max(nameLimits.count).default([]);

/**
 * One check's name as the CI progress keeps it, so names compare the same however long the forge's were.
 * @param name The name the forge gave.
 * @returns The name, cut to the length kept.
 */
export function keptName(name: string): string {
  return name.slice(0, nameLimits.length);
}

/**
 * Check names as the CI progress keeps them: each once, cut to the length kept, at most the count kept, so a head with a large matrix of jobs still fits.
 * @param names The names the forge gave.
 * @returns The names kept.
 */
export function keptNames(names: readonly string[]): string[] {
  return [...new Set(names.map(keptName))].slice(0, nameLimits.count);
}

/** Where the CI stage stands: when it started waiting, reruns spent, the check runs asked to run again whose newer run has not replaced them yet, the base checks once re-run, the ready decision once made with the head's checks it read and the checks the head before reported that had not reported on this one when CI decided, the real failure the fixer gets with the end of its log, null when the log could not be read, the names of the checks the head before reported, which this head waits a while for, and the names this head reported when CI decided; a state drafted before the start was kept has none, one drafted before repairs has no failure, a decision made before its checks were kept has none, and a state from before the names were kept waits for none. */
const CiProgress = z.strictObject({
  startedAt: z.iso.datetime().nullable().default(null),
  reruns: z.record(z.string(), z.int().min(0)),
  rerunning: z.array(z.string().max(40)).max(200).default([]),
  base: z.array(CheckRun).nullable(),
  baseRerun: z.boolean(),
  ready: z
    .strictObject({
      kind: z.literal('ready'),
      basis: z.enum(['forge', 'edgar_verify']),
      flaky: z.array(z.string()),
      baseFailing: z.array(z.string()),
      checks: z.array(z.strictObject({ name: z.string(), verdict: ciVerdict })).exactOptional(),
      unreported: z.array(z.string().max(nameLimits.length)).max(nameLimits.count).exactOptional(),
    })
    .nullable(),
  stopped: z
    .strictObject({
      reason: z.enum(['real_failures', 'unverified', 'unproved', 'timed_out']),
      checks: z.array(z.string()),
    })
    .nullable(),
  failing: z
    .strictObject({ check: z.string(), tail: z.string().max(8192).nullable() })
    .nullable()
    .default(null),
  expected: checkNames,
  reported: checkNames,
});

/** What CI reported about one check on a head, as the verifier reads it: its name and verdict, its own report, its annotations, the end of its test job's log, null when the forge served none, and, when the change edits files that define the check, that mark, since what it printed then proves nothing. */
const CheckReport = z.strictObject({
  name: z.string().max(500),
  verdict: ciVerdict,
  report: z.string().max(2000),
  annotations: z.array(z.string().max(1200)).max(20),
  log: z.string().max(6000).nullable(),
  edited: z.literal(true).exactOptional(),
});

/** What CI reported on one head, read once per head for the verifier's second look: the head, and each check's report, none when the forge serves only pass or fail. */
export const CiEvidence = z.strictObject({
  head: commitId,
  checks: z.array(CheckReport).max(40),
});

/** No catch-up begun or failed, and none under way. */
export const noCatchUp = { count: 0, failures: 0, merging: null, conflicts: [], failure: null };

/** The catch-ups of a pull request that conflicted with its base: how many began and failed, and for the one under way the base commit it merges, the paths git could not merge, and why it failed, if it did; a state drafted before catch-ups has none. */
const CatchUp = z
  .strictObject({
    count: z.int().min(0),
    failures: z.int().min(0),
    merging: commitId.nullable(),
    conflicts: z.array(z.string().min(1)).max(1000),
    failure: z.string().max(2000).nullable(),
  })
  .default(noCatchUp);

/** What a person asked in a comment that Edgar's workflow does itself, for the run that opened the pull request to act on once its gates pass: mark it ready or back to a draft, ask for a review, run the checks again, move the card; and what a person answered the question a held draft asks: `checked`, that they ran what holds it, so a mark ready lifts what review left open too, or `close`, to close the pull request. */
export const Asks = z.strictObject({
  mark: z.enum(['draft', 'ready']).exactOptional(),
  checked: z.literal(true).exactOptional(),
  close: z.literal(true).exactOptional(),
  review: z.literal(true).exactOptional(),
  checks: z.literal(true).exactOptional(),
  stage: cardStage.exclude(['review']).exactOptional(),
});

/** The most review rounds a revision hands over, and a drafted state keeps of every revision's, the newest kept. */
export const handedRoundLimit = 20;

/** The most changed paths whose digests a drafted state keeps to tell what a later push changed. */
export const seenLimit = 200;

/** After the draft pull request was opened, whether the forge said its repository is private, false for a state stored before it did, with the CI stage's progress, the fixes pushed for real CI failures, none for a state drafted before repairs, its catch-ups with the base, the head the verifier judged again with CI's result, absent before it did, how many pushes revisions handed over, absent before the first, whether the last push handed over came with no check of Edgar's run on it, whether Edgar last left the pull request a draft or ready and the head it decided on, absent before it first decided, so a person's later choice holds on that head and every new head gets a fresh decision, and the choice a person had made that the last decision overrode, which the card hears, what CI reported on the head the verifier's second look read, absent before it read any, whether nobody was told of the pull request yet, true when it opens as a draft and false once it is announced ready for review, absent for a state stored before this was kept, which is settled once from what was sent and decided, and what the comment of the last push handed over asked Edgar to do itself, on the head it was handed over at, which holds only while that head stands; the newest head whose pictures the body shows are known to still show, as taken there or checked against what later pushes changed, absent for a state stored before this was kept, the head the first pictures were taken at, a digest of what the change does to each path at the head last checked, absent when it changes too many, whether the run ends once it took the pictures of a stopped repair again, and the review rounds of the revisions that handed pushes over, numbered after the run's own and newest kept, which the verifier's second look reads, absent before the first such round. */
export const Drafted = Committed.extend({
  pull: z.strictObject({
    number: z.int().min(1),
    url: z.string(),
    private: z.boolean().default(false),
  }),
  ci: CiProgress,
  repairs: z.int().min(0).default(0),
  catchUp: CatchUp,
  revetted: commitId.exactOptional(),
  handed: z.int().min(1).exactOptional(),
  unchecked: z.literal(true).exactOptional(),
  marked: z.enum(['draft', 'ready']).exactOptional(),
  markedAt: commitId.exactOptional(),
  overrode: z.enum(['draft', 'ready']).exactOptional(),
  reports: CiEvidence.exactOptional(),
  unannounced: z.boolean().exactOptional(),
  asks: Asks.extend({ head: commitId }).exactOptional(),
  shown: commitId.exactOptional(),
  pictured: commitId.exactOptional(),
  seen: z
    .record(z.string().min(1).max(1000), z.string().length(16))
    .refine((paths) => Object.keys(paths).length <= seenLimit)
    .exactOptional(),
  stopping: z.literal(true).exactOptional(),
  handedRounds: z.array(RoundFacts).max(handedRoundLimit).exactOptional(),
});

/** A person's instruction for the next round, given beside an option or alone. */
const instruction = z.string().trim().min(1).max(4000);

/** Who answered: the forge or tracker account id of the comment that carried the answer, or for an answer from the web app or chat the forge account id the person's grant links, absent when it links none; a wait that does not ask who answered ignores it. */
const answeredBy = z.string().min(1).max(300).exactOptional();

/**
 * An answer that picks one of a wait's options, with an optional instruction beside it and who answered.
 * @param options The wait's options.
 * @returns The answer's schema.
 */
function picked<T extends z.ZodType<string>>(options: T) {
  return z.strictObject({ answer: options, text: instruction.optional(), by: answeredBy });
}

/**
 * An instruction with no option, read as the wait's choice to go on, with who answered passed through; a stop always needs its option.
 * @param go The option an instruction alone stands for.
 * @returns The answer's schema, which fills in the option.
 */
function instructed<A extends string>(go: A) {
  return z
    .strictObject({ text: instruction, by: answeredBy })
    .transform(({ text, by }) => ({ answer: go, text, ...(by === undefined ? {} : { by }) }));
}

/**
 * The options of a parked review loop.
 * shortcut: kept for runs waiting at the upgrade, remove once no unfinished run has one; no review loop parks on a person any more.
 */
export const ParkOption = z.enum(['one_more_round', 'ship', 'stop']);

/**
 * What a person answers a parked review loop: one of its options with an optional instruction, or an instruction alone, which means one more round.
 * shortcut: kept for runs waiting at the upgrade, remove once no unfinished run has one.
 */
export const ParkAnswer = z.union([picked(ParkOption), instructed(ParkOption.enum.one_more_round)]);

/** What a person answers a change that waits before the branch: open the pull request, or stop, with an optional note; it has no choice to go on, so an instruction alone is refused. */
export const HoldAnswer = picked(HoldOption);

/** The options of the question a held draft asks: a person ran what holds it, so mark it ready, or close it. */
export const HeldOption = z.enum(['mark_ready', 'close_pull']);

/** What a person answers a held draft's question: one of its options, with an optional note, who answered and the thread a reply came in; any other reply revises the pull request instead. */
export const HeldAnswer = picked(HeldOption).extend({
  thread: z.string().min(1).max(300).exactOptional(),
});

/** The options of a parked CI repair or catch-up, and of a parked implementer a run waiting at the upgrade still holds. */
export const RetryOption = z.enum(['one_more_round', 'stop']);

/** What a person answers a parked CI repair, catch-up or implementer: one more attempt or stop with an optional instruction, or an instruction alone, which means one more attempt. */
export const RetryAnswer = z.union([
  picked(RetryOption),
  instructed(RetryOption.enum.one_more_round),
]);

/** The options of a stage a person approves before it starts. */
export const ApproveOption = z.enum(['go', 'stop']);

/** What a person answers before a stage the project asks approval for: go or stop with an optional instruction, or an instruction alone, which means go with it. */
export const ApproveAnswer = z.union([picked(ApproveOption), instructed(ApproveOption.enum.go)]);

/** The options of a question triage asked. */
export const AskOption = z.enum(['close', 'work', 'stop']);

/** What a person answers triage's question: close the finding in its scanner, work or stop, with their own words beside it; words alone are refused, so words that ask for a close never start work. */
export const AskAnswer = picked(AskOption);

/** What a person answers the planner's question: one of the options it offered, by id, with an optional instruction, or words alone. */
export const DecideAnswer = z.union([
  picked(z.string().min(1).max(40)),
  z.strictObject({ text: instruction, by: answeredBy }),
]);

/** The options of the question after a review of a person's pull request: apply every finding, apply the ones named, or apply none. */
export const ApplyOption = z.enum(['apply_all', 'apply', 'skip']);

/** The forge id of the comment a reply in a thread answers, such as a review note, absent for a reply outside any thread. */
const thread = z.string().min(1).max(100).exactOptional();

/** A reply to the question after a review that names no option: a discussion, with who wrote it and the thread it is in. */
const Discussing = z.strictObject({
  answer: z.literal('discuss'),
  text: instruction,
  by: answeredBy,
  thread,
});

/** Words alone in reply to the question after a review, read as a discussion, with who wrote them and the thread they are in. */
const Talking = z
  .strictObject({ text: instruction, by: answeredBy, thread })
  .transform((said) => ({ answer: Discussing.shape.answer.value, ...said }));

/** What a person answers the question after a review of a pull request: one of its options, `apply` with the finding ids as its text, or words alone, which are a discussion; each with who answered, when a comment carried it, and the thread it came in, when it is a reply under a note. */
export const ApplyAnswer = z.union([picked(ApplyOption).extend({ thread }), Discussing, Talking]);

/** What the merge wait ends with: the forge's word on the pull request, and the commit a merge put on the base branch when the forge names it. */
export const PullClosed = z.object({
  number: z.int(),
  state: z.enum(['merged', 'closed']),
  url: z.string(),
  mergeCommit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

/** What the merge wait ends with when a person marked ready for review a pull request nobody was told of yet: its number, link and the head the forge read. */
export const PullReadied = z.strictObject({
  number: z.int(),
  state: z.literal('ready'),
  url: z.string(),
  head: commitId,
});

/** What the merge wait ends with when another member of the change told the run that it ended declined or covered while the pull request stays open: its number, link, the head the forge read and whether it was a draft, absent from a word sent before the watch said. */
export const PullPartEnded = z.strictObject({
  number: z.int(),
  state: z.literal('part_ended'),
  url: z.string(),
  head: commitId,
  draft: z.boolean().exactOptional(),
});

/** What the merge wait ends with when its pull request is a draft its run has not asked about yet, as a watch kept before held drafts asked, once per head, or when the reminder of a held draft's question is due, saying whether it is still a draft: its number, link and the head the forge read. */
export const PullHeld = z.strictObject({
  number: z.int(),
  state: z.enum(['draft', 'remind']),
  url: z.string(),
  head: commitId,
  draft: z.boolean().exactOptional(),
});

/** What the run that planned a change across repositories waits with once its own pull request merged before the other members': the forge's word on that merge and how many times it read the members since. */
export const PartsMerging = z.strictObject({
  closed: PullClosed,
  polls: z.int().min(0),
});

/** What the merge wait ends with when the pull request conflicts with its base: its number, link and the head the forge read. */
export const PullConflict = z.strictObject({
  number: z.int(),
  state: z.literal('conflicting'),
  url: z.string(),
  head: commitId,
});

/** What the merge wait ends with when a revision pushed to the pull request and handed the push over: its repository, number, link, the head it pushed, or the head it read when it pushed nothing and only asks, its verifier's verdict on what it changed, what Edgar's own checks ran on the pushed tree, absent when none ran on it, as for a review's fixes, what the comment asked Edgar to do itself, and the revision's review rounds without their changed lines, so the run's second look reads what they upheld and dropped, absent when it reviewed nothing or was stored before rounds were handed over. */
export const PullPushed = z.strictObject({
  repository: z.string().min(1),
  number: z.int(),
  state: z.literal('pushed'),
  url: z.string(),
  head: commitId,
  vetting: Vetting,
  verify: VerifyFacts.exactOptional(),
  asks: Asks.exactOptional(),
  rounds: z.array(RoundFacts).max(handedRoundLimit).exactOptional(),
});
export type PullPushed = z.infer<typeof PullPushed>;

const errorKinds = [
  'invalid',
  'rejected',
  'unauthenticated',
  'denied',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
  'internal',
] as const satisfies readonly ErrorKind[];

/** A run that told the card why it ends and now stops with the problem; the step that owed the comment hands it to the last step, since a failing step's writes roll back; with `watch`, the run leaves a draft nobody was told of, which the pull watch keeps reading after the end, so a person marking it ready announces it. */
export const Halt = z.strictObject({
  halt: z.strictObject({
    code: z.templateLiteral(['error_', z.string()]),
    kind: z.enum(errorKinds),
    message: z.string(),
    fix: z.string(),
  }),
  watch: PullWatch.exactOptional(),
});

/** A card whose only ask was a review: Edgar asked for it and told the card, so the run ends done with the pull request's link. */
export const Handed = z.strictObject({
  handed: z.strictObject({ link: z.string().min(1).max(600) }),
});

/** A finding moved to another project, whose own run works it, so this run ends done. */
export const Moved = z.strictObject({ moved: z.strictObject({ project: z.string().min(1) }) });

/** A failure that ends the run: the problem a person reads, never retried. */
export type Stop = Problem & CallFailure;

/**
 * Ends the run with a problem, permanently.
 * @param found The problem.
 * @returns The failure the engine records.
 */
export function stop(found: Problem): Stop {
  return { ...found, retry: 'permanent', progress: 'not_sent' };
}

/**
 * Asks the engine to run the step again later without spending an attempt, until the run's deadline.
 * @param found The problem that says what is awaited.
 * @returns The failure the engine requeues.
 */
export function later(found: Problem): Problem & CallFailure {
  return { ...found, kind: 'unavailable', retry: 'temporary', progress: 'not_sent' };
}
