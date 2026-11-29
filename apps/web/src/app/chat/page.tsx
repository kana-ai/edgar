import { ChatView } from '#web/components/screens/chat';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { firstOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadChat } from '#web/library/services/chat/load';
import { shellOf } from '#web/library/services/shell';

/**
 * Chat: the person's threads with Edgar, the one the address opens, and the composer that asks Edgar; a new person sees the first visit.
 * @param props The address's query.
 * @returns The Chat page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const address = { thread: firstOf(query['thread']) };
  const [shell, chat] = await Promise.all([
    shellOf(client),
    loadChat(client, address, new Date(), zoneOf(process.env)),
  ]);
  if (!shell.ok) {
    return (
      <Refused
        current="chat"
        title="Chat"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  return <ChatView {...chat} waitingCount={shell.value.waitingCount} viewer={shell.value.viewer} />;
}
