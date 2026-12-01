import { FeederView } from '#web/components/screens/feeder';
import { Refused, Unfed } from '#web/components/shell/states';
import { requestClient, requestZone } from '#web/library/api/client';
import { firstOf, pagingOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadFeeder } from '#web/library/services/feeder';
import { shellOf } from '#web/library/services/shell';

/**
 * One feeder: what it brought in to a project, `?project=` or its first, or that it feeds none, a page at a time by `?page=` and `?size=`, what came of each item, and its pause switch; only an Admin may read it.
 * @param props The mount id and the address's query.
 * @returns The feeder page.
 */
export default async function Page(props: {
  readonly params: Promise<{ readonly mountId: string }>;
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, params, query] = await Promise.all([
    requestClient(),
    props.params,
    props.searchParams,
  ]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="integrations"
        title="Integrations"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const { waitingCount, admin } = shell.value;
  if (!admin) {
    return (
      <Refused
        current="integrations"
        title="Integrations"
        waitingCount={waitingCount}
        state="denied"
        sentence="Only an Admin sees the integrations."
      />
    );
  }
  const asked = firstOf(query['project']);
  const feeder = await loadFeeder(
    client,
    params.mountId,
    asked,
    pagingOf(query),
    new Date(),
    await requestZone(),
  );
  if (feeder.kind === 'unfed') return <Unfed mount={feeder.mount} waitingCount={waitingCount} />;
  if (feeder.kind === 'refused') {
    return (
      <Refused
        current="integrations"
        title={`The ${params.mountId} feeder`}
        waitingCount={waitingCount}
        state={refusalStateOf(feeder.refusal)}
        sentence={sentenceOf(feeder.refusal)}
        back={{ label: 'Back to Integrations', href: '/integrations' }}
      />
    );
  }
  return <FeederView key={asked ?? ''} feeder={feeder.feeder} waitingCount={waitingCount} />;
}
