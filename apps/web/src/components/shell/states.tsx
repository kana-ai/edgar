'use client';

import { Button } from '@edgar/ui/button';
import { StatePage } from '@edgar/ui/feedback';
import { Figure, PageHeader, ScreenFrame, type FigureName } from '@edgar/ui/screens';
import type { ReactNode } from 'react';
import { useScreenNav } from './navigation';
import { useShell } from './provider';

/** What the frame shows around a state page. */
type FrameFacts = {
  readonly current: string;
  readonly title: string;
  readonly waitingCount?: number | undefined;
  /** The account the page read; the layout's account otherwise. */
  readonly accountName?: string | undefined;
};

/**
 * Draws one state page inside the app frame, under the page's title.
 * @param props The frame's facts, the figure and its label, the state's title, its sentence and its action.
 * @returns The framed state page.
 */
function Framed(
  props: FrameFacts & {
    readonly figure: FigureName;
    readonly label: string;
    readonly heading: string;
    readonly action?: ReactNode;
    readonly children: ReactNode;
  },
) {
  const nav = useScreenNav();
  const shell = useShell();
  return (
    <ScreenFrame
      current={props.current}
      waitingCount={props.waitingCount ?? 0}
      accountName={props.accountName ?? shell.accountName}
      nav={nav}
    >
      <PageHeader>
        <h1 className="m-0 text-body font-medium text-ink">{props.title}</h1>
      </PageHeader>
      <StatePage
        figure={<Figure name={props.figure} label={props.label} />}
        title={props.heading}
        action={props.action}
      >
        {props.children}
      </StatePage>
    </ScreenFrame>
  );
}

/**
 * The page edgard refused: a padlock when the person may not see it, a pulled plug when edgard is not answering.
 * @param props The frame's facts, whether the refusal denies the person, and the server's sentence.
 * @returns The framed state page.
 */
export function Refused(
  props: FrameFacts & { readonly denied: boolean; readonly sentence: string },
) {
  return props.denied ? (
    <Framed {...props} figure="padlock" label="A closed padlock" heading="You can’t open this page">
      {props.sentence}
    </Framed>
  ) : (
    <Framed
      {...props}
      figure="plug"
      label="A plug pulled from its socket"
      heading={`${props.title} didn’t load`}
    >
      {props.sentence}
    </Framed>
  );
}

/**
 * A page that broke while it was drawn, with a way to try again.
 * @param props The error's id when the server logged it, and the retry.
 * @returns The framed state page.
 */
export function Failure(props: {
  readonly digest: string | undefined;
  readonly onRetry: () => void;
}) {
  return (
    <Framed
      current=""
      title="Edgar"
      figure="plug"
      label="A plug pulled from its socket"
      heading="This page didn’t load"
      action={<Button onClick={props.onRetry}>Try again</Button>}
    >
      {props.digest === undefined
        ? 'Something broke while the page was drawn. Runs keep going without it.'
        : `Something broke while the page was drawn. Runs keep going without it. Error id ${props.digest}.`}
    </Framed>
  );
}

/**
 * A page that does not exist, with the way home.
 * @returns The framed state page.
 */
export function Missing() {
  const nav = useScreenNav();
  return (
    <Framed
      current=""
      title="Edgar"
      figure="query"
      label="A query that found nothing"
      heading="This page doesn’t exist"
      action={
        <Button
          onClick={() => {
            nav.onNavigate('/');
          }}
        >
          Go to Home
        </Button>
      }
    >
      The link may be wrong, or the page moved.
    </Framed>
  );
}
