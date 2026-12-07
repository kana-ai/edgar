'use client';

import type { InputOf, OutputOf } from '@edgar/contracts';
import { Button } from '@edgar/ui/button';
import { StatePage } from '@edgar/ui/feedback';
import { RadioList } from '@edgar/ui/field';
import { Figure, PageHeader, ScreenFrame } from '@edgar/ui/screens';
import { useState } from 'react';
import { allowConnection } from '#web/library/actions/settings/keys';
import { sentenceOf } from '#web/library/rules/outcome';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

const accessChoices = [
  { value: 'read', label: 'Read', description: 'Reads runs, timelines, checks and memory' },
  {
    value: 'write',
    label: 'Write',
    description: 'Also retries and stops runs, as your role allows; never answers',
  },
] as const;

/** The checked request of an MCP client, what the consent page shows of it, and the count on Home. */
export type ConnectViewProps = {
  readonly request: InputOf<'connectionsCheck'>;
  readonly check: OutputOf<'connectionsCheck'>;
  readonly waitingCount: number;
};

/**
 * The consent page: which app asks to call EDGAR's tools as you and where it returns you, read only or with your roles; Allow sends the browser back to the app with a one-time code, Deny tells the app you said no.
 * @param props The request, what the page shows of it, and the count on Home.
 * @returns The Connect screen.
 */
export function ConnectView(props: ConnectViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [sending, setSending] = useState(false);
  const { clientName, returnsTo, denied } = props.check;
  const allow = () => {
    setSending(true);
    allowConnection({ ...props.request, access }).then(
      (outcome) => {
        if (outcome.ok) {
          window.location.assign(outcome.value.redirect);
          return;
        }
        setSending(false);
        say(sentenceOf(outcome.error), true);
      },
      (failure: unknown) => {
        reportError(failure);
        setSending(false);
        say('EDGAR did not answer. Try again.', true);
      },
    );
  };
  return (
    <ScreenFrame
      current="settings"
      waitingCount={props.waitingCount}
      accountName={accountName}
      nav={nav}
    >
      <PageHeader>
        <h1 className="m-0 text-body font-medium text-ink">Connect an app</h1>
      </PageHeader>
      <StatePage
        figure={<Figure name="plug" label="A plug beside its socket" />}
        title={`Connect ${clientName} to EDGAR?`}
        action={
          <div className="flex w-80 flex-col gap-3">
            <RadioList
              label="Access"
              value={access}
              choices={accessChoices}
              onValueChange={(next) => {
                if (next === 'read' || next === 'write') setAccess(next);
              }}
            />
            <div className="flex justify-center gap-2">
              <Button
                variant="quiet"
                disabled={sending}
                onClick={() => {
                  window.location.assign(denied);
                }}
              >
                Deny
              </Button>
              <Button variant="primary" busy={sending} onClick={allow}>
                Allow
              </Button>
            </div>
          </div>
        }
      >
        {clientName} asks to call EDGAR’s tools on /mcp as you. EDGAR then sends you back to{' '}
        {returnsTo}. Allow it only if you started this connection yourself.
      </StatePage>
    </ScreenFrame>
  );
}
