import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { Select } from '#ui/field/index';
import { ArrowLeft01Icon, ArrowRight01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { pageCount, pageItems, rangeOf } from './pages';

/** The page sizes a list offers when the caller names none. */
const SIZES = [10, 20, 50] as const;

/** Where a list is among its pages, and how to move. */
export type PaginationProps = {
  /** The page on screen, from 1. */
  page: number;
  /** How many rows a page shows. */
  size: number;
  /** How many rows the whole list holds. */
  total: number;
  onPageChange: (page: number) => void;
  /** Picks another page size; without it there is no size picker. */
  onSizeChange?: ((size: number) => void) | undefined;
  /** The page sizes offered. */
  sizes?: readonly number[] | undefined;
  /** What the rows are, e.g. "runs". */
  noun: string;
  /** Names the page links for screen readers, "Pages" by default; each pager on one screen needs its own. */
  label?: string | undefined;
  className?: string | undefined;
};

const PAGE =
  'inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-control border-0 px-1.5 text-body tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus';

/**
 * The numbered pages with a gap for each run left out, between Previous and Next; in a pager narrower than 512px, "2 of 7" in place of the numbers.
 * @param props The page on screen, the page count, the change handler and the links' name.
 * @returns The page links.
 */
const Pages = ({
  page,
  count,
  onPageChange,
  label,
}: Pick<PaginationProps, 'page' | 'onPageChange'> & { count: number; label: string }) => (
  <nav aria-label={label} className="flex items-center gap-0.5">
    <Button
      variant="quiet"
      disabled={page <= 1}
      iconOnly={{ label: 'Previous page' }}
      startIcon={<Icon icon={ArrowLeft01Icon} className="text-muted" />}
      onClick={() => {
        onPageChange(page - 1);
      }}
    />
    <span className="px-1.5 text-meta text-muted tabular-nums @lg:hidden">{`${page} of ${count}`}</span>
    <span className="hidden items-center gap-0.5 @lg:flex">
      {pageItems(page, count).map((item, index) =>
        item === 'gap' ? (
          <span key={`gap-${index}`} aria-hidden="true" className="w-6 text-center text-muted">
            …
          </span>
        ) : (
          <button
            key={item}
            type="button"
            aria-label={`Page ${item}`}
            aria-current={item === page ? 'page' : undefined}
            onClick={() => {
              onPageChange(item);
            }}
            className={cn(
              PAGE,
              item === page
                ? 'bg-selected font-medium text-ink'
                : 'bg-transparent text-muted hover-fine:hover:bg-hover hover-fine:hover:text-ink',
            )}
          >
            {item}
          </button>
        ),
      )}
    </span>
    <Button
      variant="quiet"
      disabled={page >= count}
      iconOnly={{ label: 'Next page' }}
      startIcon={<Icon icon={ArrowRight01Icon} className="text-muted" />}
      onClick={() => {
        onPageChange(page + 1);
      }}
    />
  </nav>
);

/**
 * A list's footer: which rows show of how many, a page size picker, and the numbered pages. It stays at the bottom of the box that scrolls while the rows scroll under it.
 * @param props The page, its size, the total, the handlers, the sizes and what the rows are.
 * @returns The pager.
 */
export const Pagination = ({
  page,
  size,
  total,
  onPageChange,
  onSizeChange,
  sizes = SIZES,
  noun,
  label = 'Pages',
  className,
}: PaginationProps) => (
  <div
    className={cn(
      '@container sticky bottom-0 z-10 flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 bg-panel ps-4.5 pe-3 text-meta text-muted',
      className,
    )}
  >
    <span aria-live="polite" className="me-auto tabular-nums">
      {rangeOf(page, size, total, noun)}
    </span>
    {onSizeChange === undefined ? null : (
      <span className="flex items-center gap-2">
        <span aria-hidden="true">Show</span>
        <Select
          label="Rows per page"
          size="sm"
          value={String(size)}
          options={sizes.map((choice) => ({ value: String(choice), label: String(choice) }))}
          onValueChange={(next) => {
            onSizeChange(Number(next));
          }}
          className="w-17"
        />
      </span>
    )}
    <Pages page={page} count={pageCount(total, size)} onPageChange={onPageChange} label={label} />
  </div>
);

/**
 * Pages a list held whole on the page: the rows of the current page, and the pager to put under them.
 * @param rows Every row.
 * @param noun What the rows are, e.g. "stages".
 * @param className Classes for the pager, e.g. to line it up with its table.
 * @param label Names the page links, for a pager that shares its screen with another.
 * @returns The rows to show and the pager.
 */
export const usePaged = <Row,>(
  rows: readonly Row[],
  noun: string,
  className?: string,
  label?: string,
): readonly [readonly Row[], ReactNode] => {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const current = Math.min(page, pageCount(rows.length, size));
  const pager = (
    <Pagination
      page={current}
      size={size}
      total={rows.length}
      noun={noun}
      onPageChange={setPage}
      onSizeChange={(next) => {
        setSize(next);
        setPage(1);
      }}
      label={label}
      className={className}
    />
  );
  return [rows.slice((current - 1) * size, current * size), pager];
};
