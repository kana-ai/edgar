import { cn } from '#ui/styling/index';

/** The key inside a large button, e.g. Approve ⌘↵; it takes the button's colours. */
export const KeyCap = ({
  children,
  onPrimary = false,
}: {
  children: string;
  onPrimary?: boolean;
}) => (
  <kbd
    className={cn(
      'inline-flex h-5 min-w-5 items-center justify-center rounded-[6px] px-[5px] font-sans text-[11px] leading-none font-medium',
      onPrimary ? 'bg-white/16 text-on-primary dark:bg-black/10' : 'bg-selected text-text',
    )}
  >
    {children}
  </kbd>
);
