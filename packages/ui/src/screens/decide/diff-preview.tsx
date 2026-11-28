import { DiffBody, type DiffLine } from '#ui/data-display/index';

export type DiffPreviewProps = {
  path: string;
  added: number;
  removed: number;
  lines: readonly DiffLine[];
  /** The closing line, e.g. "8 more files". */
  more: string;
};

/** The first lines of one changed file, as an approval card shows them. */
export const DiffPreview = ({ path, added, removed, lines, more }: DiffPreviewProps) => (
  <figure className="m-0 overflow-hidden rounded-[10px] font-mono text-meta leading-5 ring-[0.5px] ring-line ring-inset">
    <figcaption className="flex h-8 items-center gap-2 border-b border-line px-2.5 text-ink">
      <span className="min-w-0 flex-1 truncate">{path}</span>
      <span className="font-sans font-medium text-add">{`+${added}`}</span>
      <span className="font-sans font-medium text-del">{`−${removed}`}</span>
    </figcaption>
    <DiffBody lines={lines} />
    <p className="m-0 flex h-7 items-center border-t border-line px-2.5 font-sans text-meta text-muted">
      {more}
    </p>
  </figure>
);
