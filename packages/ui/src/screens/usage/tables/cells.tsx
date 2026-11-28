import type { ReactNode } from 'react';
import { formatCents } from '#ui/data-display/index';

export const MUTED = 'text-meta text-muted';
export const DASH = '—';

/** A still-running amount: "≈ $5.60", muted with a dashed underline. */
export const Estimate = ({ cents }: { cents: number }) => (
  <span className="text-muted underline decoration-faint decoration-dashed underline-offset-3">
    ≈ {formatCents(cents)}
  </span>
);

/** Each row's part of the biggest, as a thin bar. */
export const Share = ({ cents, max }: { cents: number; max: number }) => (
  <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-[3px] bg-wash">
    <i
      className="block h-full rounded-[3px] bg-ink/48"
      style={{ width: `${(cents / max) * 100}%` }}
    />
  </span>
);

export const maxOf = (rows: readonly { cents: number }[]): number =>
  Math.max(1, ...rows.map((r) => r.cents));

export const sumOf = (rows: readonly { cents: number }[]): number =>
  rows.reduce((total, r) => total + r.cents, 0);

export const Foot = ({ children }: { children: ReactNode }) => (
  <p className="m-0 mt-1.5 ps-5 text-meta text-muted">{children}</p>
);
