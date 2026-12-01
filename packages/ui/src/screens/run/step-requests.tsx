import { type ReactNode, useId } from 'react';
import { CELL_RULE } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { usePaged } from '#ui/navigation/index';
import { Figure } from '#ui/screens/figures/index';
import { cn } from '#ui/styling/index';
import type { RequestPayer, StepRequest } from './types';

const TOKENS = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const COUNT = new Intl.NumberFormat('en-US');
const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/** Micro-dollars to dollars, down to a hundredth of a cent: 12_300 → "$0.0123", 2_500_000 → "$2.50". */
export const formatMicroUsd = (micro: number): string => USD.format(micro / 1_000_000);

const PAYER = { own: 'Own key', lent: 'Shared', workspace: 'Workspace' } as const satisfies Record<
  RequestPayer['kind'],
  string
>;

const MONO = 'font-mono text-meta';
const CELL = 'py-1.5 align-top px-1.5 first:ps-2.5 last:pe-2.5';

const Payer = ({ payer }: { payer: RequestPayer }) => (
  <span
    title={payer.owner === undefined ? undefined : `${PAYER[payer.kind]}, ${payer.owner}`}
    className="inline-flex h-4 max-w-full items-center truncate rounded-chip bg-wash px-1.5 text-[11px] font-medium text-text"
  >
    {payer.kind === 'lent' && payer.owner !== undefined
      ? `Shared · ${payer.owner.split('@')[0] ?? payer.owner}`
      : PAYER[payer.kind]}
  </span>
);

const Lines = ({ top, bottom, end }: { top: ReactNode; bottom: ReactNode; end?: boolean }) => (
  <div className={cn('flex min-w-0 flex-col', end === true && 'items-end')}>
    <div className="flex h-4 max-w-full min-w-0 items-center gap-1.5">{top}</div>
    <div className="flex h-4 max-w-full min-w-0 items-center">{bottom}</div>
  </div>
);

const tokenTitle = (tokens: StepRequest['tokens']): string =>
  `${COUNT.format(tokens.input)} in, ${COUNT.format(tokens.output)} out, ${COUNT.format(tokens.cacheRead)} cache read, ${COUNT.format(tokens.cacheWrite)} cache written`;

const Request = ({ request, ruled }: { request: StepRequest; ruled: boolean }) => {
  const { tokens } = request;
  const cached = tokens.cacheRead + tokens.cacheWrite;
  return (
    <tr>
      <td className={cn(CELL, ruled && CELL_RULE)}>
        <Lines
          top={
            <>
              <span title={request.model} className={cn(MONO, 'min-w-0 truncate text-ink')}>
                {request.model}
              </span>
              {request.complete ? null : (
                <span className="shrink-0 text-[11px] text-wait">incomplete</span>
              )}
            </>
          }
          bottom={
            <span className={cn(MONO, 'truncate text-muted')}>
              {cached === 0 ? request.time : `${request.time} · ${TOKENS.format(cached)} cache`}
            </span>
          }
        />
      </td>
      <td title={tokenTitle(tokens)} className={cn(CELL, ruled && CELL_RULE, MONO, 'text-end')}>
        <Lines
          end
          top={`${TOKENS.format(tokens.input)} in`}
          bottom={<span className="text-muted">{`${TOKENS.format(tokens.output)} out`}</span>}
        />
      </td>
      <td className={cn(CELL, ruled && CELL_RULE, 'text-end')}>
        <Lines
          end
          top={
            request.costMicroUsd === undefined ? null : (
              <span className={MONO}>{formatMicroUsd(request.costMicroUsd)}</span>
            )
          }
          bottom={<Payer payer={request.paidBy} />}
        />
      </td>
    </tr>
  );
};

const Total = ({ requests }: { requests: readonly StepRequest[] }) => {
  const sum = (pick: (request: StepRequest) => number) =>
    requests.reduce((total, request) => total + pick(request), 0);
  const priced = requests.every((request) => request.costMicroUsd !== undefined);
  const tokens = {
    input: sum((request) => request.tokens.input),
    output: sum((request) => request.tokens.output),
    cacheRead: sum((request) => request.tokens.cacheRead),
    cacheWrite: sum((request) => request.tokens.cacheWrite),
  };
  return (
    <tr>
      <td className={cn(CELL, CELL_RULE)}>
        <Lines
          top={<span className="text-meta font-medium text-ink">Total</span>}
          bottom={
            <span className="text-meta text-muted">
              {requests.length === 1 ? '1 request' : `${requests.length} requests`}
            </span>
          }
        />
      </td>
      <td title={tokenTitle(tokens)} className={cn(CELL, CELL_RULE, MONO, 'text-end')}>
        <Lines
          end
          top={`${TOKENS.format(tokens.input)} in`}
          bottom={<span className="text-muted">{`${TOKENS.format(tokens.output)} out`}</span>}
        />
      </td>
      <td className={cn(CELL, CELL_RULE, 'text-end')}>
        <Lines
          end
          top={
            priced ? (
              <span className={cn(MONO, 'font-medium text-ink')}>
                {formatMicroUsd(sum((request) => request.costMicroUsd ?? 0))}
              </span>
            ) : null
          }
          bottom={null}
        />
      </td>
    </tr>
  );
};

const HEAD =
  'h-7 px-1.5 text-label font-medium tracking-[0.5px] text-muted uppercase first:ps-2.5 last:pe-2.5';

export type StepRequestsProps = {
  /** Newest last. */
  requests: readonly StepRequest[];
};

/** The model requests one step made through EDGAR's proxy: model, when, tokens, estimated cost when the person may see costs, and whose key paid, with a total row. */
export const StepRequests = ({ requests }: StepRequestsProps) => {
  const heading = useId();
  const [shown, pager] = usePaged(
    requests,
    requests.length === 1 ? 'request' : 'requests',
    'ps-0 pe-0',
    'Pages of requests',
  );
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1.5">
      <h3 id={heading} className="m-0 text-meta font-medium text-muted">
        Requests
      </h3>
      {requests.length === 0 ? (
        <StatePage
          size="section"
          figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
          title="No model requests"
        >
          Each request this step makes through EDGAR shows here as it happens.
        </StatePage>
      ) : (
        <>
          <table
            aria-label="Model requests"
            className="-mx-2.5 w-[calc(100%+20px)] table-fixed border-collapse text-ink tabular-nums"
          >
            <thead>
              <tr>
                <th scope="col" className={cn(HEAD, 'text-start')}>
                  Request
                </th>
                <th scope="col" className={cn(HEAD, 'w-21 text-end')}>
                  Tokens
                </th>
                <th scope="col" className={cn(HEAD, 'w-27 text-end')}>
                  {requests.every((request) => request.costMicroUsd !== undefined)
                    ? 'Est. cost, paid by'
                    : 'Paid by'}
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((request, index) => (
                <Request key={index} request={request} ruled={index > 0} />
              ))}
              <Total requests={requests} />
            </tbody>
          </table>
          {pager}
        </>
      )}
    </section>
  );
};
