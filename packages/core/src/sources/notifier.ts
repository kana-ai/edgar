import type { ProviderError } from '../errors/provider';
import type { ChatAsk } from './chat';
import type { Result } from '../result/value';
import type { RepositoryName } from './forge';

/** What kind of change a card asks for, as its headline names it. */
export type ChangeKind = 'bug_fix' | 'improvement' | 'security_fix' | 'performance_fix';

/** The words a headline uses for a kind of change. */
export const changeWords = {
  bug_fix: 'Bug-fix',
  improvement: 'Improvement',
  security_fix: 'Security-fix',
  performance_fix: 'Performance-fix',
} as const satisfies Record<ChangeKind, string>;

/** The card a notice is about: the short key people know it by, such as ENG-412, when it has one, its link when it has one, its title, where it came from, such as a feeder's label, and the link to the original finding when a feeder wrote one; a notice queued before the finding was kept has none. */
export interface NoticeCard {
  readonly id: string | undefined;
  readonly url: string | undefined;
  readonly title: string;
  readonly source: string | undefined;
  readonly finding?: string | undefined;
}

/** A person a notice names: a chat extension mentions the chat account they linked, else the account their address finds, and shows the name otherwise; the engine adds the linked account of the member who signed in with that address when it sends the notice. */
export interface NoticePerson {
  readonly name: string;
  readonly email: string | undefined;
  /** The chat account the person linked in EDGAR, which a chat extension mentions without looking anybody up. */
  readonly chatUser?: string | undefined;
}

/** One pull request a notice lists, in merge order. */
export interface NoticePull {
  readonly repository: RepositoryName;
  readonly number: number;
  readonly url: string;
  readonly title: string;
}

/** How risky a merge is (unrated when nobody judged it), why, and what a reviewer must know whatever the level; a low risk with no notice is not shown. */
export interface MergeRisk {
  readonly level: 'low' | 'moderate' | 'high' | undefined;
  readonly reasons: readonly string[];
  readonly notices: readonly string[];
}

/** What became of a question, said in its thread; an ending may carry the sentence its card comment says and the name of its run page link. */
export type QuestionUpdate =
  | {
      readonly kind: 'asked_again';
      readonly question: string;
      /** The question in one sentence for a chat thread; an update stored before this existed has none. */
      readonly brief?: string | undefined;
      readonly by: NoticePerson | undefined;
    }
  | {
      readonly kind: 'answered';
      readonly by: NoticePerson;
      /** The person's words, on one line and cut short, when the answer had any. */
      readonly answer?: string | undefined;
    }
  | { readonly kind: 'taken'; readonly by: NoticePerson }
  | {
      readonly kind: 'ended';
      readonly outcome: 'closed' | 'cancelled' | 'duplicate' | 'deleted' | 'failed' | 'timed_out';
      readonly said?: string | undefined;
      readonly link?: string | undefined;
      /** What the ending means for people, in one plain sentence for a chat thread. */
      readonly brief?: string | undefined;
    };

/** What a question's thread says when its run ended with nothing more to say, by how it ended, in the words earlier versions used. */
export const endedSaid = {
  closed: 'No longer needed. Now closed.',
  cancelled: 'No longer needed. Now cancelled.',
  duplicate: 'No longer needed. Now closed as duplicate.',
  deleted: 'No longer needed. The card was deleted.',
  failed: 'I stopped: the run hit a problem I could not get past.',
  timed_out: 'I stopped: the run ran out of time.',
} as const satisfies Record<Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'], string>;

/** The sentence a question ends with to say how it is answered: a person may answer wherever the question was asked, on the card, the pull request, chat or the web app, and the first answer counts; it names no one place, and a channel whose replies are not read, such as mail, says its own line instead. */
export const answerWhere = 'Answer wherever I asked this; I use the first answer.';

/** A state of EDGAR's own health that people hear about: a worker started or stopped, a feed is unhealthy or paused, a run spent its whole budget, the daily summary, a test a person sent themselves from Settings, or a model key of a person's own that a provider refused or limited. */
export type HealthState =
  | 'started'
  | 'stopped'
  | 'unhealthy'
  | 'paused'
  | 'budget'
  | 'daily'
  | 'test'
  | 'key';

/** Every health state, in the order the guide lists them. */
export const healthStates = [
  'started',
  'stopped',
  'unhealthy',
  'paused',
  'budget',
  'daily',
  'test',
  'key',
] as const satisfies readonly HealthState[];

/** What a notice may add about its run: the run's page in the web console, and its open pull requests in order; a notice stored before this existed has none. */
export interface NoticeContext {
  readonly run?: string;
  readonly pulls?: readonly NoticePull[];
}

/** A message for people: pull requests ready for review, a review done, a question on a card, a card only a person can resolve, how a run that never opened a thread ended, what became of a question, or a state of EDGAR's own health in plain sentences, each with what is known of its run. A question, a decline and an ending may carry a brief, one sentence a chat channel shows instead of the full text: for a question, what a person decides; for a decline, what a person must do; for an ending, what happened; a notice stored before briefs existed has none. */
export type Notice = { readonly context?: NoticeContext } & (
  | {
      readonly kind: 'pulls_ready';
      readonly card: NoticeCard | undefined;
      readonly change: ChangeKind | undefined;
      readonly summary: string;
      readonly source: string | undefined;
      readonly behalf: NoticePerson | undefined;
      readonly pulls: readonly NoticePull[];
      readonly risk: MergeRisk | undefined;
      /** True when the pull request stays a draft, false when it is ready for review; a notice stored before this existed does not say. */
      readonly draft?: boolean;
    }
  | {
      readonly kind: 'review_done';
      readonly card: NoticeCard | undefined;
      /** What the review did, the last line or lines of its message: never more than was done. */
      readonly summary: string;
      readonly behalf: NoticePerson | undefined;
      readonly pulls: readonly NoticePull[];
      readonly risk: MergeRisk | undefined;
      /** The kind of change the pull request makes, for the same headline as its announcement; a notice stored before this existed, or of a person's pull request, has none. */
      readonly change?: ChangeKind | undefined;
      /** Where the card came from, as for a ready pull request; a notice stored before this existed has none. */
      readonly source?: string | undefined;
      /** The thread of this notifier's announcement or earlier review done of the pull request, its latest announcement first, which the engine finds when it sends the notice, so it replies there; none when there is no such post, so it is posted on its own. */
      readonly thread?: string | undefined;
    }
  | {
      readonly kind: 'question';
      readonly card: NoticeCard;
      readonly question: string;
      readonly brief?: string | undefined;
      /** Set on a question only the person who asked for its run answers, such as a pull request's author at their own review level: it reaches them by direct message and never a channel. */
      readonly personal?: true;
    }
  | {
      readonly kind: 'declined';
      readonly card: NoticeCard;
      readonly reason: string;
      readonly brief?: string | undefined;
    }
  | {
      readonly kind: 'ended';
      /** How the run ended: it did its work, it hit a problem, or it was cancelled. */
      readonly outcome: 'finished' | 'stopped' | 'cancelled';
      readonly card: NoticeCard;
      readonly text: string;
      readonly link?: string | undefined;
      readonly brief?: string | undefined;
    }
  | {
      readonly kind: 'ask';
      readonly card: NoticeCard;
      readonly question: string;
      readonly brief?: string | undefined;
      readonly ask: ChatAsk;
      readonly people: readonly NoticePerson[];
      readonly thread: string | undefined;
      /** Whoever answered in the thread last, when the run asks again there: a chat channel then says it asks again, in one message with the buttons, instead of the card. An ask stored before this existed has none. */
      readonly again?: NoticePerson | undefined;
    }
  | { readonly kind: 'question_update'; readonly thread: string; readonly update: QuestionUpdate }
  | { readonly kind: 'health'; readonly state: HealthState; readonly summary: string }
);

/** What a person may choose to hear about: a run waits for their answer, a run they started finishes, a model key of theirs is refused or limited, and their daily summary. A run that failed or was cancelled is told on its card, never to a person. */
export type NotifyEvent = 'waiting' | 'finished' | 'keyRefused' | 'dailySummary';

/** Every event a person may choose to hear about, in the order Settings lists them. */
export const notifyEvents = [
  'waiting',
  'finished',
  'keyRefused',
  'dailySummary',
] as const satisfies readonly NotifyEvent[];

/** Where a person hears about an event: a direct message from the chat extension, or an email, which the email extension sends to its own list unless it is set to mail the address they signed in with. */
export type NotifyChannel = 'chat' | 'email';

/** Every channel, in the order Settings lists them. */
export const notifyChannels = ['chat', 'email'] as const satisfies readonly NotifyChannel[];

/** What a person hears about, and where, for each event. */
export type NotifyChoices = Readonly<Record<NotifyEvent, Readonly<Record<NotifyChannel, boolean>>>>;

/** What a person hears and where, before they change anything. */
export const notifyDefaults = {
  waiting: { chat: true, email: false },
  finished: { chat: true, email: false },
  keyRefused: { chat: false, email: true },
  dailySummary: { chat: false, email: false },
} as const satisfies NotifyChoices;

/** One notice to deliver once, under the operation id derived from its outbox row; `to` is the one person it goes to instead of a channel, given only to a notifier whose personal sender has `holds`. */
export interface NoticeDelivery {
  readonly operationId: string;
  readonly notice: Notice;
  readonly to?: NoticeRecipient;
}

/** Where one person hears a notice: the chat account they linked, if any, and the address they signed in with. */
export interface NoticeRecipient {
  readonly chatUser: string | undefined;
  readonly email: string;
}

/** A person's account on a channel, as a lookup by their sign-in address finds it: the user id notices go to, and the handle people know them by. */
export interface PersonalAccount {
  readonly user: string;
  readonly handle: string;
}

/** Sends a notice to one person on the channel it serves, under the service name people know it by (such as the chat product's name); `find` says whether a send whose answer was lost went out, when the channel can tell; `lookup` finds a person's account on the channel by their sign-in address, when the channel can; `holds` says whether a thread is a conversation with one person, on a notifier that can post a notice to one person and follow it in that thread; `listed` names the fixed addresses every personal notice goes to instead of the person, on a sender that never sends to anyone else. */
export interface PersonalSender {
  readonly channel: NotifyChannel;
  readonly service: string;
  readonly listed?: readonly string[];
  readonly send: (
    delivery: NoticeDelivery,
    to: NoticeRecipient,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  readonly find?: (
    delivery: NoticeDelivery,
    signal: AbortSignal,
  ) => Promise<Result<boolean, ProviderError>>;
  readonly lookup?: (
    email: string,
    signal: AbortSignal,
  ) => Promise<Result<PersonalAccount | undefined, ProviderError>>;
  readonly holds?: (thread: string) => boolean;
}

/** Posts notices where people read them, and reads back a post whose answer was lost; the thread a post returns is where its updates go; `personal` sends a notice to one person, on a notifier that can. */
export interface Notifier {
  readonly personal?: PersonalSender;
  /** The topics the mount's options name that send nothing any more, which the doctor warns about. */
  readonly retired?: readonly string[];
  /** The channel options the mount needs to post that are unset, which the doctor warns about. */
  readonly unset?: readonly string[];
  readonly post: (
    delivery: NoticeDelivery,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly thread: string }, ProviderError>>;
  /** Counts only posts made by Edgar's own account that carry the operation id. */
  readonly find: (
    delivery: NoticeDelivery,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly thread: string } | 'absent', ProviderError>>;
}
