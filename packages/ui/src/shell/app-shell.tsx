import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';
import { type FrameNotice, NotificationFrame } from './notification-frame';

export type AppShellProps = {
  /** Usually a <Sidebar />; it sits on the page canvas, outside the panels. */
  sidebar?: ReactNode | undefined;
  /** Narrows the sidebar's column to an icon rail; the width glides unless motion is reduced. */
  collapsed?: boolean | undefined;
  /** An optional right-hand panel that brings its own chrome, e.g. a <DetailPanel />, which covers the page where the two cannot sit side by side. */
  detail?: ReactNode | undefined;
  /** A page-wide notice frames the whole shell, sidebar included. */
  notice?: FrameNotice | undefined;
  children: ReactNode;
  className?: string | undefined;
};

/**
 * The app around a page: the sidebar on the canvas, the page panel and an optional side panel, framed by a page-wide notice.
 * @param props The sidebar, whether it is a rail, the side panel, the notice and the page.
 * @returns The shell.
 */
export const AppShell = ({
  sidebar,
  collapsed = false,
  detail,
  notice,
  children,
  className,
}: AppShellProps) => (
  <NotificationFrame notice={notice} className={className}>
    <div className="flex min-h-0 flex-1 bg-canvas text-ink">
      {sidebar === undefined ? null : (
        <div
          data-collapsed={collapsed}
          className="flex w-68 shrink-0 flex-col overflow-hidden transition-[width] max-md:hidden duration-220 ease-resize motion-reduce:transition-none data-[collapsed=true]:w-13"
        >
          {sidebar}
        </div>
      )}
      <div
        className={cn(
          '@container relative my-2 me-2 flex min-w-0 flex-1 gap-1.5',
          sidebar === undefined ? 'ms-2' : 'max-md:ms-2',
        )}
      >
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-panel inset-ring inset-ring-line">
          {children}
        </main>
        {detail}
      </div>
    </div>
  </NotificationFrame>
);
