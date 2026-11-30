import { Button } from '#ui/button/index';
import { type HistoryRun, RunHistory } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Cancel01Icon, Icon } from '#ui/icon/index';
import { usePaged } from '#ui/navigation/index';
import { Figure } from '#ui/screens/figures/index';

export type HistoryPanelProps = {
  ticket: string;
  /** "3 runs · $10.37 in all". */
  title: string;
  /** Where the chain started, e.g. who opened the ticket. */
  note: string;
  runs: readonly HistoryRun[];
  /** Set when the ticket's runs did not load: the panel says so and offers Try again in place of the runs. */
  failed?: { readonly onRetry: () => void } | undefined;
  onClose: () => void;
};

/**
 * Every run of one ticket beside the run page, linked in a chain, a page at a time.
 * @param props The ticket, the title, the note, the runs and the close handler.
 * @returns The panel.
 */
export const HistoryPanel = ({ ticket, title, note, runs, failed, onClose }: HistoryPanelProps) => {
  const [shown, pager] = usePaged(
    runs,
    runs.length === 1 ? 'run' : 'runs',
    'ps-0 pe-0',
    'Pages of this ticket’s runs',
  );
  return (
    <aside
      aria-label={`Runs of ${ticket}`}
      className="flex w-92 min-h-0 shrink-0 flex-col overflow-hidden rounded-card bg-panel inset-ring inset-ring-line"
    >
      <header className="flex h-12 shrink-0 items-center gap-1.5 ps-4 pe-2">
        <span className="font-mono text-meta text-muted">{ticket}</span>
        <h2 className="m-0 min-w-0 flex-1 truncate text-body font-medium text-ink">{title}</h2>
        <Button
          variant="quiet"
          iconOnly={{ label: 'Close' }}
          startIcon={<Icon icon={Cancel01Icon} className="text-muted" />}
          onClick={onClose}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-1 pb-6">
        {failed === undefined ? (
          <>
            <p className="m-0 text-body text-text">{note}</p>
            <RunHistory runs={shown} />
            {runs.length === 0 ? null : pager}
          </>
        ) : (
          <StatePage
            size="section"
            heading="h3"
            figure={<Figure name="plug" label="A plug pulled from its socket" />}
            title="History didn’t load"
            action={<Button onClick={failed.onRetry}>Try again</Button>}
          >
            The server didn’t answer. The run keeps going without this panel.
          </StatePage>
        )}
      </div>
    </aside>
  );
};
