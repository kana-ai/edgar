'use client';

import { DocumentScreen, DocumentSkeleton, type ScreenDocument } from '@edgar/ui/screens';
import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { callScreen } from '#web/library/actions/screens/call';
import { screenItemId, screenTitleOf } from '#web/library/rules/address';
import { confirmationOf } from '#web/library/rules/outcome';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';

/** One extension screen as its route answered it, where it sits in the sidebar, and the frame's facts. */
export type ExtensionViewProps = {
  readonly mountId: string;
  readonly current: string;
  readonly document: ScreenDocument;
  /** The page's query, without its `?`. */
  readonly query: string;
  readonly waitingCount: number;
};

/**
 * An extension screen wired to the router and its mount's routes: links move the address, buttons call the mount through a server action, and a document that asks for it reloads every so many seconds.
 * @param props The document and the frame's facts.
 * @returns The screen.
 */
export function ExtensionView(props: ExtensionViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const seconds = props.document.refresh;
  useEffect(() => {
    if (seconds === undefined) return undefined;
    const timer = setTimeout(() => {
      router.refresh();
    }, seconds * 1_000);
    return () => {
      clearTimeout(timer);
    };
  }, [props.document, seconds, router]);
  return (
    <DocumentScreen
      frame={{ current: props.current, waitingCount: props.waitingCount, accountName, nav }}
      document={props.document}
      query={props.query}
      onNavigate={(href) => {
        router.push(href);
      }}
      onCall={async (path, input) => confirmationOf(await callScreen(props.mountId, path, input))}
    />
  );
}

/**
 * An extension screen while its route answers: its sidebar name in the header over grey lines.
 * @returns The loading screen.
 */
export function ExtensionLoading() {
  const nav = useScreenNav();
  const { accountName, screens } = useShell();
  const params = useParams<{ mount: string; screen: string }>();
  const current = screenItemId(params.mount, params.screen);
  const title = screens.find((item) => item.id === current)?.label ?? screenTitleOf(params.screen);
  return <DocumentSkeleton frame={{ current, waitingCount: 0, accountName, nav }} title={title} />;
}
