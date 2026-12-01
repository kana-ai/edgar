import { ErrorsView } from '#web/components/screens/errors';
import { Refused } from '#web/components/shell/states';
import { requestClient, requestZone } from '#web/library/api/client';
import { errorsAddressOf, errorsHref } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadErrors } from '#web/library/services/errors';
import { shellOf } from '#web/library/services/shell';

/**
 * Errors: the kinds of error log feeders brought in, newest sighting first, kept to `?source=` and `?project=`, a page at a time by `?page=` and `?size=`, with what EDGAR did about each; only an Admin may read it.
 * @param props The address's query.
 * @returns The Errors page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="errors"
        title="Errors"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const { waitingCount, admin } = shell.value;
  if (!admin) {
    return (
      <Refused
        current="errors"
        title="Errors"
        waitingCount={waitingCount}
        state="denied"
        sentence="Only an Admin sees the errors log feeders bring in."
      />
    );
  }
  const address = errorsAddressOf(query);
  const errors = await loadErrors(client, address, new Date(), await requestZone());
  if (errors.kind === 'refused') {
    return (
      <Refused
        current="errors"
        title="Errors"
        waitingCount={waitingCount}
        state={refusalStateOf(errors.refusal)}
        sentence={sentenceOf(errors.refusal)}
      />
    );
  }
  return (
    <ErrorsView key={errorsHref(address)} errors={errors.errors} waitingCount={waitingCount} />
  );
}
