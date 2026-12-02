import { useState } from 'react';
import { Button } from '#ui/button/index';
import { type Column, Table } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { type RadioChoice, RadioList, Switch } from '#ui/field/index';
import { BubbleChatIcon, Icon, type IconSvgElement, Mail01Icon, SlackIcon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Editing, PageTitle, Row, Section } from '#ui/screens/settings/sections/settings-rows';
import type {
  NotificationsData,
  NotifyChannel,
  NotifyEvent,
  ReviewLevel,
} from '#ui/screens/settings/types';

/** The brand icon of a chat service people know by name; any other service shows a chat bubble. */
const SERVICE_ICONS: ReadonlyMap<string, IconSvgElement> = new Map([['Slack', SlackIcon]]);

type Event = readonly [NotifyEvent, string];

/** The events in the table's order, as people read them. */
const EVENTS = [
  ['waiting', 'A run waits for your answer'],
  ['finished', 'A run you started finishes'],
  ['failed', 'A run you started fails or stops'],
  ['keyRefused', 'A model key of yours is refused or limited'],
  ['dailySummary', 'Daily summary at 09:00'],
] as const satisfies readonly Event[];

/** The review levels in the order people read them, each with what EDGAR does at it; the first is the default. */
const LEVELS = [
  {
    value: 'just_fix_it',
    label: 'Just fix it',
    description: 'EDGAR fixes what it finds and pushes, then tells you what it did.',
    badge: 'Default',
  },
  {
    value: 'ask_blockers',
    label: 'Ask me about blockers',
    description: 'EDGAR fixes the rest and asks you before it touches a blocker.',
  },
  {
    value: 'ask_everything',
    label: 'Ask me about everything',
    description: 'EDGAR asks you before every fix.',
  },
  {
    value: 'review_only',
    label: 'Review only',
    description: 'EDGAR reviews and pushes nothing.',
  },
] satisfies readonly (RadioChoice & { readonly value: ReviewLevel })[];

const isLevel = (value: string): value is ReviewLevel =>
  LEVELS.some((level) => level.value === value);

/**
 * The pull request reviews group: one review level from four, the default chosen while you picked none.
 * @param props Your level, null for none, and what picks another.
 * @returns The group.
 */
const ReviewLevels = ({
  level,
  onReviewLevel,
}: {
  level: ReviewLevel | null;
  onReviewLevel: (level: ReviewLevel) => void;
}) => (
  <Section
    title="Pull request reviews"
    description={
      level === null
        ? 'How much EDGAR may do on pull requests you write. You haven’t picked one, so the default applies.'
        : 'How much EDGAR may do on pull requests you write.'
    }
  >
    <RadioList
      label="Pull request reviews"
      value={level ?? 'just_fix_it'}
      choices={LEVELS}
      onValueChange={(next) => {
        if (isLevel(next)) onReviewLevel(next);
      }}
    />
  </Section>
);

const Tile = ({ icon }: { icon: IconSvgElement }) => (
  <span className="inline-flex h-7 w-5 shrink-0 items-center justify-center text-ink">
    <Icon icon={icon} size={16} />
  </span>
);

const EmailTest = ({ onEmailTest }: { onEmailTest: () => Promise<void> }) => {
  const [sending, setSending] = useState(false);
  return (
    <Button
      busy={sending}
      onClick={() => {
        setSending(true);
        onEmailTest().then(
          () => {
            setSending(false);
          },
          (bug: unknown) => {
            setSending(false);
            reportError(bug);
          },
        );
      }}
    >
      Send a test
    </Button>
  );
};

export type NotificationsSectionProps = {
  /** Your choices; left out when they did not load. */
  data: NotificationsData | undefined;
  editing: Editing;
  onNotify: (event: NotifyEvent, channel: NotifyChannel, on: boolean) => void;
  /** Picks your review level for pull requests you write. */
  onReviewLevel: (level: ReviewLevel) => void;
  onChatLink: () => void;
  onChatUnlink: () => void;
  onEmailTest: () => Promise<void>;
  onRetry: () => void;
};

/**
 * What EDGAR tells you and where: your chat account and email, how much EDGAR may do on your pull requests before it asks, then a switch per event and place; the chat switches stay off until a chat account is linked.
 * @param props Your choices, the editing state, read only for the title's locked line, and what changes each.
 * @returns The Notifications page.
 */
export const NotificationsSection = ({
  data,
  editing,
  onNotify,
  onReviewLevel,
  onChatLink,
  onChatUnlink,
  onEmailTest,
  onRetry,
}: NotificationsSectionProps) => {
  const title = (
    <PageTitle title="Notifications" editing={{ ...editing, readOnly: false }}>
      What EDGAR tells you, and where. Workspace reminders for waiting runs follow the same choices.
    </PageTitle>
  );
  if (data === undefined) {
    return (
      <>
        {title}
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Notifications didn’t load"
          action={<Button onClick={onRetry}>Retry</Button>}
        >
          The server didn’t answer. Nothing was changed.
        </StatePage>
      </>
    );
  }
  const chatName = data.chatService ?? 'Chat';
  const names: Readonly<Record<NotifyChannel, string>> = { chat: chatName, email: 'Email' };
  const switchOf =
    (channel: NotifyChannel) =>
    ([event, label]: Event) => (
      <Switch
        aria-label={`${names[channel]}: ${label}`}
        checked={data.when[event][channel]}
        disabled={channel === 'chat' && !data.chat.linked}
        onCheckedChange={(on: boolean) => {
          onNotify(event, channel, on);
        }}
      />
    );
  const columns: readonly Column<Event>[] = [
    { id: 'event', header: 'Event', cell: ([, label]) => label },
    { id: 'chat', header: names.chat, width: '84px', cell: switchOf('chat') },
    { id: 'email', header: names.email, width: '84px', cell: switchOf('email') },
  ];
  return (
    <>
      {title}
      <Section title="Where">
        <Row
          lead={<Tile icon={SERVICE_ICONS.get(chatName) ?? BubbleChatIcon} />}
          label={chatName}
          help={
            data.chat.linked
              ? `Direct messages from the EDGAR app, as ${data.chat.handle}`
              : `Direct messages from the EDGAR app, once you link your ${chatName} account`
          }
        >
          {data.chat.linked ? (
            <>
              <span className="inline-flex h-5 items-center rounded-chip bg-ok-soft px-1.5 text-meta font-medium text-ok">
                Linked
              </span>
              <Button variant="quiet" onClick={onChatUnlink}>
                Unlink
              </Button>
            </>
          ) : (
            <Button onClick={onChatLink}>Link</Button>
          )}
        </Row>
        <Row
          lead={<Tile icon={Mail01Icon} />}
          label="Email"
          help={`${data.email}, from your sign-in`}
        >
          <EmailTest onEmailTest={onEmailTest} />
        </Row>
      </Section>
      <ReviewLevels level={data.reviewLevel} onReviewLevel={onReviewLevel} />
      <Section
        title="When"
        description="Only runs you started or were asked about. Teammates’ runs stay quiet."
      >
        <Table
          label="When EDGAR tells you"
          columns={columns}
          rows={EVENTS}
          rowKey={([event]) => event}
          className="mt-3"
        />
      </Section>
    </>
  );
};
