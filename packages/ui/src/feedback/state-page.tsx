import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type StatePageSize = 'page' | 'section';

const LOOKS = {
  page: {
    box: 'flex-1 justify-center p-6',
    figure: 'w-60',
  },
  section: {
    box: 'pt-2 pb-5',
    figure: 'w-40',
  },
} as const satisfies Record<StatePageSize, { box: string; figure: string }>;

export type StatePageProps = {
  /** A Hairline figure, labelled by the caller; never an icon in its place. */
  figure: ReactNode;
  title: string;
  /** One plain line saying what happened and what comes next. */
  children: ReactNode;
  action?: ReactNode | undefined;
  size?: StatePageSize | undefined;
  /** The title's level, when the page around it needs another than the size gives. */
  heading?: 'h2' | 'h3' | undefined;
  className?: string | undefined;
};

/** Every empty, filtered-empty, failed, denied or not-found state. */
export const StatePage = ({
  figure,
  title,
  children,
  action,
  size = 'page',
  heading,
  className,
}: StatePageProps) => {
  const look = LOOKS[size];
  const Heading = heading ?? (size === 'page' ? 'h2' : 'h3');
  return (
    <div className={cn('flex flex-col items-center gap-1 text-center', look.box, className)}>
      <div className={cn(look.figure, '[&_svg]:h-auto [&_svg]:w-full')}>{figure}</div>
      {/* 13px at both sizes, as every board draws `.empty h3`. */}
      <Heading className="m-0 mt-2 text-body font-medium text-ink text-balance">{title}</Heading>
      <p className="m-0 max-w-96 text-body text-muted text-balance">{children}</p>
      {action !== undefined ? <div className="mt-4 flex gap-2">{action}</div> : null}
    </div>
  );
};
