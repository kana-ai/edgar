import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type TabsProps = {
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  children: ReactNode;
  className?: string | undefined;
};

export const Tabs = ({ value, defaultValue, onValueChange, children, className }: TabsProps) => (
  <BaseTabs.Root
    {...(value === undefined ? {} : { value })}
    {...(defaultValue === undefined ? {} : { defaultValue })}
    onValueChange={(next: unknown) => {
      if (typeof next === 'string') onValueChange?.(next);
    }}
    className={cn('flex min-w-0 flex-col', className)}
  >
    {children}
  </BaseTabs.Root>
);

export type TabListProps = {
  /** Names the row for screen readers, e.g. "Run views". */
  label: string;
  children: ReactNode;
  className?: string | undefined;
};

export const TabList = ({ label, children, className }: TabListProps) => (
  <BaseTabs.List aria-label={label} className={cn('flex min-w-0 items-center gap-0.5', className)}>
    {children}
  </BaseTabs.List>
);

export type TabProps = {
  value: string;
  /** Muted text after the label, e.g. "6 files" or 42. */
  count?: ReactNode | undefined;
  children: ReactNode;
  className?: string | undefined;
};

export const Tab = ({ value, count, children, className }: TabProps) => (
  <BaseTabs.Tab
    value={value}
    className={cn(
      'group/tab inline-flex h-7 shrink-0 cursor-pointer items-center gap-[5px] rounded-control border-0 bg-transparent px-2 text-body whitespace-nowrap text-muted',
      'transition-colors duration-140 ease-arrive motion-reduce:transition-none hover-fine:hover:text-ink',
      'outline-none focus-visible:ring-2 focus-visible:ring-focus',
      'data-[active]:bg-selected data-[active]:font-medium data-[active]:text-ink',
      className,
    )}
  >
    {children}
    {count === undefined ? null : <span className="text-meta font-normal text-muted">{count}</span>}
  </BaseTabs.Tab>
);

export type TabPanelProps = {
  value: string;
  children: ReactNode;
  className?: string | undefined;
};

export const TabPanel = ({ value, children, className }: TabPanelProps) => (
  <BaseTabs.Panel
    value={value}
    className={cn('outline-none focus-visible:ring-2 focus-visible:ring-focus', className)}
  >
    {children}
  </BaseTabs.Panel>
);
