import { KindTile, PropertyList } from '#ui/data-display/index';
import { AiBrain01Icon, Icon } from '#ui/icon/index';
import type { MemoryEntry } from '#ui/screens/agents/types';
import { DetailPanel } from '#ui/surfaces/index';

export type MemoryPanelProps = {
  entry: MemoryEntry;
  onClose: () => void;
};

/**
 * One memory entry: its whole content as plain text, then its kind, project and score.
 * @param props The entry and the close handler.
 * @returns The panel.
 */
export const MemoryPanel = ({ entry, onClose }: MemoryPanelProps) => (
  <DetailPanel
    open
    onClose={onClose}
    label="Memory entry"
    closeLabel="Close the entry"
    tile={
      <KindTile tone="stage" className="size-7 rounded-lg [&_svg]:size-3.5">
        <Icon icon={AiBrain01Icon} size={14} />
      </KindTile>
    }
    title="Project memory"
    sub={entry.project}
  >
    <p className="m-0 text-[15px] leading-[22px] break-words whitespace-pre-wrap text-ink">
      {entry.content}
    </p>
    <PropertyList
      className="grid-cols-[76px_minmax(0,1fr)]"
      items={[
        { label: 'Kind', value: entry.kind },
        { label: 'Project', value: entry.project },
        { label: 'Score', value: <span className="tabular-nums">{entry.score.toFixed(3)}</span> },
      ]}
    />
  </DetailPanel>
);
