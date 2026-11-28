/** The dashed rule drawn above a row; rows get it from `ruledAt`, so the first row never has one. */
export const DASHED_RULE =
  'before:pointer-events-none before:absolute before:inset-x-2.5 before:top-0 before:border-t before:border-dashed before:border-rule';

/** A rule sits between rows only, and gives way next to the selected row, which has its own fill. */
export const ruledAt = (index: number, selectedIndex: number): boolean =>
  index > 0 && index !== selectedIndex && index - 1 !== selectedIndex;

/** The full-width row button under the list, table and timeline rows; callers add layout and the fill. */
export const ROW_BUTTON =
  'w-full cursor-pointer rounded-control border-0 bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset';
