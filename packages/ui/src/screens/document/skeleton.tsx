import { PageHeader, ScreenFrame, Skeleton } from '#ui/screens/frame/index';
import type { DocumentFrame } from './document-screen';

const PILLS = [
  [64, 56, 36],
  [148, 80, 48],
] as const;

const LINES = [600, 540, 570, 500, 590, 560, 520, 575, 545, 565];

export type DocumentSkeletonProps = {
  frame: DocumentFrame;
  /** The screen's name in the header while its document loads. */
  title: string;
};

/**
 * An extension's screen while its document loads: its name in the header, a row of tabs and a row of filters as grey pills, then ten grey lines.
 * @param props The frame and the screen's name.
 * @returns The screen.
 */
export const DocumentSkeleton = ({ frame, title }: DocumentSkeletonProps) => (
  <ScreenFrame {...frame}>
    <PageHeader>
      <h1 className="m-0 truncate text-body font-medium text-ink">{title}</h1>
    </PageHeader>
    <output
      aria-busy="true"
      aria-label={`Loading ${title}`}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 max-md:px-3"
    >
      {PILLS.map((widths, row) => (
        <div key={row} className="flex gap-2">
          {widths.map((width) => (
            <Skeleton key={width} width={width} className="h-7 rounded-control" />
          ))}
        </div>
      ))}
      <div className="flex flex-col gap-6 px-2.5 pt-3">
        {LINES.map((width, index) => (
          <Skeleton key={index} width={width} className="max-w-full" />
        ))}
      </div>
    </output>
  </ScreenFrame>
);
