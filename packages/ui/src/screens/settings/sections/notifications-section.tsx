import { useState } from 'react';
import { Button } from '#ui/button/index';
import { type Column, Table } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Switch } from '#ui/field/index';
import { Icon, type IconSvgElement, Mail01Icon, SlackIcon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Editing, PageTitle, Row, Section } from '#ui/screens/settings/sections/settings-rows';
import type { NotificationsData, NotifyChannel, NotifyEvent } from '#ui/screens/settings/types';

const CHANNEL_NAMES = { slack: 'Slack', email: 'Email' } as const satisfies Record<
  NotifyChannel,
  string
>;

type Event = readonly [NotifyEvent, string];

/** The events in the table's order, as people read them. */
const EVENTS = [
  ['waiting', 'A run waits for your answer'],
  ['finished', 'A run you started finishes'],
  ['failed', 'A run you started fails or stops'],
  ['keyRefused', 'A model key of yours is refused or limited'],
  ['dailySummary', 'Daily summary at 09:00'],
] as const satisfies readonly Event[];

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
  onSlackLink: () => void;
  onSlackUnlink: () => void;
  onEmailTest: () => Promise<void>;
  onRetry: () => void;
};

/**
 * What EDGAR tells you and where: your Slack account and email, then a switch per event and place; Slack's switches stay off until Slack is linked.
 * @param props Your choices, the editing state, read only for the title's locked line, and what changes each.
 * @returns The Notifications page.
 */
export const NotificationsSection = ({
  data,
  editing,
  onNotify,
  onSlackLink,
  onSlackUnlink,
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
  const switchOf =
    (channel: NotifyChannel) =>
    ([event, label]: Event) => (
      <Switch
        aria-label={`${CHANNEL_NAMES[channel]}: ${label}`}
        checked={data.when[event][channel]}
        disabled={channel === 'slack' && !data.slack.linked}
        onCheckedChange={(on: boolean) => {
          onNotify(event, channel, on);
        }}
      />
    );
  const columns: readonly Column<Event>[] = [
    { id: 'event', header: 'Event', cell: ([, label]) => label },
    { id: 'slack', header: CHANNEL_NAMES.slack, width: '84px', cell: switchOf('slack') },
    { id: 'email', header: CHANNEL_NAMES.email, width: '84px', cell: switchOf('email') },
  ];
  return (
    <>
      {title}
      <Section title="Where">
        <Row
          lead={<Tile icon={SlackIcon} />}
          label="Slack"
          help={
            data.slack.linked
              ? `Direct messages from the EDGAR app, as @${data.slack.handle}`
              : 'Direct messages from the EDGAR app, once you link your Slack account'
          }
        >
          {data.slack.linked ? (
            <>
              <span className="inline-flex h-5 items-center rounded-chip bg-ok-soft px-1.5 text-meta font-medium text-ok">
                Linked
              </span>
              <Button variant="quiet" onClick={onSlackUnlink}>
                Unlink
              </Button>
            </>
          ) : (
            <Button onClick={onSlackLink}>Link</Button>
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
