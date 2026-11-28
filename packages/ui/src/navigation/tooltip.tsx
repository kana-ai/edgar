import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import type { ReactElement } from 'react';
import { Kbd } from '#ui/button/index';

export type TooltipProps = {
  /** The words the tooltip shows; the trigger carries its own accessible name. */
  label: string;
  /** Shortcut keys shown after the label, e.g. "⌘K". */
  keys?: string | undefined;
  /** Where it opens beside the control; right by default, as along the sidebar. */
  side?: 'top' | 'bottom' | 'left' | 'right' | undefined;
  /** The control it describes; it is rendered as the trigger. */
  children: ReactElement<Record<string, unknown>>;
};

/** Lets tooltips in one place share a delay, so moving along a rail shows each at once. */
export const TooltipGroup = BaseTooltip.Provider;

/**
 * A small label beside a control on hover or focus, on the side asked for.
 * @param props The label, its shortcut keys, its side and the control.
 * @returns The control with its tooltip.
 */
export const Tooltip = ({ label, keys, side = 'right', children }: TooltipProps) => (
  <BaseTooltip.Root>
    <BaseTooltip.Trigger render={children} />
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner side={side} sideOffset={8} className="z-[60]">
        <BaseTooltip.Popup className="flex h-7 items-center gap-2 rounded-[8px] bg-panel px-2 text-meta whitespace-nowrap text-ink shadow-pop transition-opacity duration-140 ease-arrive data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none">
          {label}
          {keys === undefined ? null : <Kbd className="h-4.5 rounded-[4px] text-muted">{keys}</Kbd>}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  </BaseTooltip.Root>
);
