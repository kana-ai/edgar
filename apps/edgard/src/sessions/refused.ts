import type { DatabaseTransaction } from '@edgar/database';
import { enqueuePersonal } from '@edgar/engine';
import type { CredentialKind, MarkedCredential, ModelProvider } from '@edgar/runtime';

/** The model providers a notice names credentials by. */
type Labelled = readonly Pick<ModelProvider, 'id' | 'labels'>[];

/** How a credential's kind is named when no mounted provider labels it. */
const kindNames = {
  api_key: 'API key',
  subscription: 'subscription',
} as const satisfies Record<CredentialKind, string>;

/**
 * Names a person's credential as its provider labels its kind, or by the provider's id when no mounted runtime uses it.
 * @param providers The mounted model providers.
 * @param marked The credential's provider and kind.
 * @returns The name, such as "Claude subscription".
 */
export function credentialName(
  providers: Labelled,
  marked: Pick<MarkedCredential, 'provider' | 'kind'>,
): string {
  const labels = providers.find((provider) => provider.id === marked.provider)?.labels;
  return labels?.[marked.kind] ?? `${marked.provider} ${kindNames[marked.kind]}`;
}

/**
 * Writes what a person reads when a provider refused or limited a credential of theirs, never with its value.
 * @param marked The credential's provider and kind, and the mark.
 * @param name What the credential is called.
 * @returns The plain sentences, or undefined for a credential that works again.
 */
function refusedText(
  marked: Pick<MarkedCredential, 'provider' | 'kind' | 'mark'>,
  name: string,
): string | undefined {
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
 * @param providers The mounted model providers, which name the credential.
 * @param now The time of the mark, which names the day.
 * @returns Once queued, or at once for a credential that works again.
 */
export async function tellRefused(
  open: DatabaseTransaction,
  marked: MarkedCredential,
  providers: Labelled,
  now: Date = new Date(),
): Promise<void> {
  const summary = refusedText(marked, credentialName(providers, marked));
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
