import { ConnectView } from '#web/components/screens/connect';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { connectionRequestOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { shellOf } from '#web/library/services/shell';

/**
 * The consent page of an MCP client's OAuth sign-in: the signed-in member reads which app asks and where it returns them, and allows or denies it.
 * @param props The address's query, as the app built it.
 * @returns The Connect page, or why the request is refused.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const shell = await shellOf(client);
  const frame = { current: 'settings', title: 'Connect an app' } as const;
  if (!shell.ok) {
    return (
      <Refused {...frame} state={refusalStateOf(shell.error)} sentence={sentenceOf(shell.error)} />
    );
  }
  const { waitingCount } = shell.value;
  const request = connectionRequestOf(query);
  if (request === undefined) {
    return (
      <Refused
        {...frame}
        waitingCount={waitingCount}
        state="missing"
        sentence="The app sent a sign-in request EDGAR cannot read. Start the connection again from your app."
      />
    );
  }
  const check = await client.call('connectionsCheck', request);
  if (!check.ok) {
    return (
      <Refused
        {...frame}
        waitingCount={waitingCount}
        state={refusalStateOf(check.error)}
        sentence={sentenceOf(check.error)}
      />
    );
  }
  return <ConnectView request={request} check={check.value} waitingCount={waitingCount} />;
}
