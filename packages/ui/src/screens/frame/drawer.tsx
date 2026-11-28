import { Dialog } from '@base-ui/react/dialog';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '#ui/button/index';
import { Icon, Menu01Icon } from '#ui/icon/index';

type Drawer = {
  readonly expanded: boolean;
  /** Opens the drawer from a menu button, which gets focus back when it closes. */
  readonly open: (button: HTMLElement) => void;
};

const DrawerContext = createContext<Drawer | undefined>(undefined);

/** At this width and up the sidebar sits beside the page, so the drawer has no use. */
const DESKTOP = '(min-width: 768px)';

/**
 * Closes the drawer when the window grows to the desktop layout, so no hidden dialog keeps the page locked.
 * @param open Whether the drawer is open.
 * @param close Closes it.
 */
const useCloseOnDesktop = (open: boolean, close: () => void) => {
  useEffect(() => {
    if (!open) return undefined;
    const query = window.matchMedia(DESKTOP);
    const onChange = () => {
      if (query.matches) close();
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, [open, close]);
};

/**
 * The menu button at the start of a page header that opens the sidebar drawer below 768px; outside a ScreenFrame there is no drawer, so it draws nothing.
 * @returns The button, or nothing.
 */
export const MenuButton = () => {
  const drawer = useContext(DrawerContext);
  if (drawer === undefined) return null;
  return (
    <Button
      variant="quiet"
      iconOnly={{ label: 'Open menu' }}
      aria-haspopup="dialog"
      aria-expanded={drawer.expanded}
      startIcon={<Icon icon={Menu01Icon} size={16} />}
      onClick={(event) => {
        drawer.open(event.currentTarget);
      }}
      className="-ms-1.5 text-muted md:hidden"
    />
  );
};

export type FrameDrawerProps = {
  /** The sidebar the drawer holds, given the way to close the drawer. */
  sidebar: (close: () => void) => ReactNode;
  /** The app, whose page headers carry the menu button. */
  children: ReactNode;
};

/**
 * The sidebar as an off-canvas drawer for phones: the menu button opens it, and Escape, an outside click or a link inside close it, giving focus back to the button.
 * @param props The sidebar and the app.
 * @returns The app with its drawer.
 */
export const FrameDrawer = ({ sidebar, children }: FrameDrawerProps) => {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLElement>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  const drawer = useMemo(
    () => ({
      expanded: open,
      open: (element: HTMLElement) => {
        button.current = element;
        setOpen(true);
      },
    }),
    [open],
  );
  useCloseOnDesktop(open, close);
  return (
    <DrawerContext value={drawer}>
      {children}
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim transition-opacity duration-220 ease-arrive data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none md:hidden" />
          <Dialog.Popup
            aria-label="Menu"
            finalFocus={button}
            className="fixed inset-y-0 start-0 z-50 flex w-68 max-w-[calc(100vw-48px)] flex-col bg-canvas shadow-pop outline-none transition-transform duration-220 ease-arrive data-[ending-style]:-translate-x-full data-[starting-style]:-translate-x-full motion-reduce:transition-none md:hidden"
          >
            {sidebar(close)}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </DrawerContext>
  );
};
