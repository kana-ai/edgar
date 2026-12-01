'use client';

import { Button } from '@edgar/ui/button';
import { StatePage } from '@edgar/ui/feedback';
import { Figure, PageHeader, ScreenFrame, type FigureName } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import type { RefusalState } from '#web/library/rules/outcome';
import { copyText, useScreenNav } from './navigation';
import { useShell } from './provider';
import { say } from './toasts';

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
 * Puts a page's title inside a sentence: "This run" reads "this run", a screen's name stays as it is.
 * @param title The page's title.
 * @returns The title as a sentence says it.
 */
function inSentence(title: string): string {
  return title.startsWith('This ') ? `this ${title.slice(5)}` : title;
}

/**
 * The page edgard refused: a closed door with Copy the link when the person may not see it, a query that found nothing with the way back when it does not exist, and a pulled plug with Retry when edgard is not answering.
 * @param props The frame's facts, how the refusal reads, the server's sentence, and the list to go back to when the page does not exist.
 * @returns The framed state page.
 */
export function Refused(
  props: FrameFacts & {
    readonly state: RefusalState;
    readonly sentence: string;
    readonly back?: { readonly label: string; readonly href: string } | undefined;
  },
) {
  const router = useRouter();
  const nav = useScreenNav();
  switch (props.state) {
    case 'denied':
      return (
        <Framed
          {...props}
          figure="door"
          label="A locked door in its frame"
          heading={`You have no access to ${inSentence(props.title)}`}
          action={
            <Button
              onClick={() => {
                copyText(window.location.href, 'Link copied. Send it to an admin.', say);
              }}
            >
              Copy the link
            </Button>
          }
        >
          {props.sentence}
        </Framed>
      );
    case 'missing':
      return (
        <Framed
          {...props}
          figure="query"
          label="A query that found nothing"
          heading={`${props.title} doesn’t exist`}
          action={
            props.back === undefined ? undefined : (
              <Button
                onClick={() => {
                  if (props.back !== undefined) nav.onNavigate(props.back.href);
                }}
              >
                {props.back.label}
              </Button>
            )
          }
        >
          {props.sentence}
        </Framed>
      );
    case 'failed':
      return (
        <Framed
          {...props}
          figure="plug"
          label="A plug pulled from its socket"
          heading={`${props.title} didn’t load`}
          action={
            <Button
              onClick={() => {
                router.refresh();
              }}
            >
              Retry
            </Button>
          }
        >
          {props.sentence}
        </Framed>
      );
    default:
      props.state satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * The page of a feeder mount no project the reader sees reads from: an empty basket, how a project starts reading it, and the way back to Integrations.
 * @param props The mount id and how many runs wait on the reader.
 * @returns The framed state page.
 */
export function Unfed(props: {
  readonly mount: string;
  readonly waitingCount?: number | undefined;
}) {
  const nav = useScreenNav();
  return (
    <Framed
      current="integrations"
      title={props.mount}
      waitingCount={props.waitingCount}
      figure="basket"
      label="An empty basket"
      heading={`${props.mount} feeds no project`}
      action={
        <Button
          onClick={() => {
            nav.onNavigate('/integrations');
          }}
        >
          Back to Integrations
        </Button>
      }
    >
      No project you can see reads from {props.mount}. A project reads from {props.mount} once its
      file has a <code className="font-mono text-meta">[[feeders]]</code> entry with{' '}
      <code className="font-mono text-meta">mount = &quot;{props.mount}&quot;</code>.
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
      action={<Button onClick={props.onRetry}>Retry</Button>}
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
