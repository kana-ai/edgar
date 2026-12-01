import { useState } from 'react';
import { Input, Switch } from '#ui/field/index';
import { type Editing, PageTitle, Row } from '#ui/screens/settings/sections/settings-rows';
import { pauseNote } from '#ui/screens/settings/settings-logic';
import type { PauseData } from '#ui/screens/settings/types';

export type PauseSectionProps = {
  data: PauseData;
  editing: Editing;
  /** Settles once the pause request is done; the screen says a refusal. */
  onPause: (reason: string) => Promise<void>;
  /** Settles once the resume request is done; the screen says a refusal. */
  onResume: () => Promise<void>;
};

/** One switch that holds new runs, with who paused it and what waits, and the reason members see. */
export const PauseSection = ({ data, editing, onPause, onResume }: PauseSectionProps) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const paused = data.paused !== undefined;
  const send = (work: Promise<void>) => {
    setBusy(true);
    work.then(
      () => {
        setBusy(false);
      },
      (bug: unknown) => {
        setBusy(false);
        reportError(bug);
      },
    );
  };
  return (
    <>
      <PageTitle title="Pause new work" editing={editing}>
        Runs already going keep going. New runs wait until you resume.
      </PageTitle>
      <div className="mt-5">
        <Row
          label="Pause new work"
          help={
            data.paused === undefined
              ? 'Switch it on to hold new runs until you switch it off.'
              : pauseNote(data.paused)
          }
          settingKey="pause.enabled"
        >
          <Switch
            aria-label="Pause new work"
            aria-busy={busy}
            checked={paused}
            disabled={editing.readOnly || busy}
            onCheckedChange={(on: boolean) => {
              send(on ? onPause(reason.trim()) : onResume());
            }}
          />
        </Row>
        <Row
          label={
            <>
              Reason <span className="font-normal text-muted">(optional)</span>
            </>
          }
          help="Shown to members on Home and Runs."
        >
          <Input
            aria-label="Reason"
            className="h-8 w-60 rounded-lg px-2.5"
            value={data.paused?.reason ?? reason}
            disabled={editing.readOnly || busy}
            readOnly={paused}
            onValueChange={(value: string) => {
              setReason(value);
            }}
          />
        </Row>
      </div>
    </>
  );
};
