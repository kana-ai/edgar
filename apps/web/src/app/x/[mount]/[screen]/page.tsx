import { ExtensionView } from '#web/components/screens/extension';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { screenItemId, screenTitleOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadScreen, screenQueryOf } from '#web/library/services/screen';
import { shellOf } from '#web/library/services/shell';

/**
 * One screen a mounted extension adds: the mount's GET route at `/<screen>` answers what it shows, with the page's query; the extension's role check decides who sees it, so anyone else sees its refusal.
 * @param props The mount and screen in the address, and its query.
 * @returns The extension's screen.
 */
export default async function Page(props: {
  readonly params: Promise<{ readonly mount: string; readonly screen: string }>;
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, params, searchParams] = await Promise.all([
    requestClient(),
    props.params,
    props.searchParams,
  ]);
  const current = screenItemId(params.mount, params.screen);
  const title = screenTitleOf(params.screen);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current={current}
        title={title}
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const query = screenQueryOf(searchParams);
  const screen = await loadScreen(client, params.mount, params.screen, query);
  if (screen.kind === 'refused') {
    return (
      <Refused
        current={current}
        title={title}
        waitingCount={shell.value.waitingCount}
        state={refusalStateOf(screen.refusal)}
        sentence={sentenceOf(screen.refusal)}
      />
    );
  }
  return (
    <ExtensionView
      mountId={params.mount}
      current={current}
      document={screen.document}
      query={new URLSearchParams(query).toString()}
      waitingCount={shell.value.waitingCount}
    />
  );
}
