import type { DatabaseTransaction } from '@edgar/database';
import { enqueuePersonal } from '@edgar/engine';
import type { CredentialKind, MarkedCredential, Vendor } from '@edgar/runtime';

/** How a notice names a person's own credential, by its provider and kind. */
const credentialNames = {
  anthropic: { api_key: 'Anthropic API key', subscription: 'Claude subscription' },
  openai: { api_key: 'OpenAI API key', subscription: 'ChatGPT login' },
} as const satisfies Record<Vendor, Record<CredentialKind, string>>;

/**
 * Writes what a person reads when a provider refused or limited a credential of theirs, never with its value.
 * @param marked The credential's provider and kind, and the mark.
 * @returns The plain sentences, or undefined for a credential that works again.
 */
function refusedText(
  marked: Pick<MarkedCredential, 'provider' | 'kind' | 'mark'>,
): string | undefined {
  const name = credentialNames[marked.provider][marked.kind];
  const mark = marked.mark;
  switch (mark.state) {
    case 'active':
      return undefined;
    case 'broken':
      return `Your ${name} was refused, so EDGAR stopped using it for your runs. Replace it, or test it again, in Settings › Model keys.`;
    case 'limited': {
      const until = `${mark.until.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
      return `Your ${name} reached its limit, so EDGAR rests it until ${until} and then uses it again for your runs. Settings › Model keys shows its state.`;
    }
    default:
      mark satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Tells a person, on the channels they chose for a model key of theirs that is refused or limited, that a provider refused or limited one, in the transaction that marked it; its dedupe key names the person, the provider, the state and the UTC day, so one bad key is told once a day.
 * @param open The transaction that wrote the mark.
 * @param marked Whose credential it is, what it is, and the mark.
 * @param now The time of the mark, which names the day.
 * @returns Once queued, or at once for a credential that works again.
 */
export async function tellRefused(
  open: DatabaseTransaction,
  marked: MarkedCredential,
  now: Date = new Date(),
): Promise<void> {
  const summary = refusedText(marked);
  if (summary === undefined) return;
  const day = now.toISOString().slice(0, 10);
  await enqueuePersonal(open, {
    runId: null,
    event: 'keyRefused',
    dedupeKey: `key:${marked.member}:${marked.provider}:${marked.mark.state}:${day}`,
    notice: { kind: 'health', state: 'key', summary },
    people: [marked.member],
  });
}
