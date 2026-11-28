import { Button } from '#ui/button/index';
import { StatusIcon } from '#ui/data-display/index';
import { Icon, PauseCircleIcon, PlayCircleIcon } from '#ui/icon/index';
import {
  type Editing,
  Mono,
  PageTitle,
  Row,
  Section,
  Value,
} from '#ui/screens/settings/sections/settings-rows';
import type { PauseData } from '#ui/screens/settings/types';

export type PauseSectionProps = {
  data: PauseData;
  editing: Editing;
  onPause: () => void;
  onResume: () => void;
};

/** Stops new runs from every source until an Admin resumes; who paused, why, what waits. */
export const PauseSection = ({ data, editing, onPause, onResume }: PauseSectionProps) => (
  <>
    <PageTitle title="Pause new work" editing={editing}>
      Stops new runs from starting, from every source, until an Admin resumes. Nothing is dropped.
      Pausing isn’t saved in a file; it is kept in history.
    </PageTitle>
    <Section title="Intake">
      {data.paused === undefined ? (
        <Row label="Pause new work" help="New runs wait in the queue; running work carries on">
          {editing.readOnly ? null : (
            <Button startIcon={<Icon icon={PauseCircleIcon} size={14} />} onClick={onPause}>
              Pause new work
            </Button>
          )}
        </Row>
      ) : (
        <Row
          label={
            <>
              <StatusIcon state="parked" />
              New work is paused
            </>
          }
          help={`By ${data.paused.by} at ${data.paused.at} · “${data.paused.reason}” · ${data.paused.waiting} waiting in the queue`}
        >
          {editing.readOnly ? null : (
            <Button
              variant="primary"
              startIcon={<Icon icon={PlayCircleIcon} size={14} />}
              onClick={onResume}
            >
              Resume
            </Button>
          )}
        </Row>
      )}
      <Row label="Also from" help="Anyone who is an Admin, from anywhere">
        <Value>
          ⌘K › Pause new work · <Mono>edgar pause</Mono>
        </Value>
      </Row>
    </Section>
    <Section title="Lately">
      {data.lately.map((entry) => (
        <Row key={`${entry.title}-${entry.when}`} label={entry.title} help={entry.note}>
          <Value>{entry.when}</Value>
        </Row>
      ))}
    </Section>
  </>
);
