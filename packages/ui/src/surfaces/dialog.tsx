import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import type { ComponentPropsWithRef } from 'react';
import { cn, type Styled } from '#ui/styling/index';

export type DialogPopupProps = Styled<ComponentPropsWithRef<typeof BaseDialog.Popup>>;

/** Portal, scrim and the 384px card in one; works under `Dialog.Root` and `AlertDialog.Root`. */
const DialogPopup = ({ className, ...props }: DialogPopupProps) => (
  <BaseDialog.Portal>
    <BaseDialog.Backdrop className="fixed inset-0 z-40 bg-scrim transition-opacity duration-200 ease-arrive motion-reduce:transition-none data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
    <BaseDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <BaseDialog.Popup
        className={cn(
          'flex w-96 max-w-full flex-col rounded-card bg-panel text-ink shadow-pop outline-none',
          'transition-[opacity,scale] duration-200 ease-arrive motion-reduce:transition-none',
          'data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0',
          className,
        )}
        {...props}
      />
    </BaseDialog.Viewport>
  </BaseDialog.Portal>
);

export type DialogTitleProps = Styled<ComponentPropsWithRef<typeof BaseDialog.Title>>;

const DialogTitle = ({ className, ...props }: DialogTitleProps) => (
  <BaseDialog.Title
    className={cn('m-0 px-5 pt-4 pb-1 text-toast font-semibold text-ink text-balance', className)}
    {...props}
  />
);

export type DialogDescriptionProps = Styled<ComponentPropsWithRef<typeof BaseDialog.Description>>;

const DialogDescription = ({ className, ...props }: DialogDescriptionProps) => (
  <BaseDialog.Description className={cn('m-0', className)} {...props} />
);

export type DialogSectionProps = ComponentPropsWithRef<'div'>;

const DialogBody = ({ className, ...props }: DialogSectionProps) => (
  <div
    className={cn('flex flex-col gap-3 px-5 pt-2 pb-3 text-body text-text', className)}
    {...props}
  />
);

const DialogFooter = ({ className, ...props }: DialogSectionProps) => (
  <div className={cn('flex items-center gap-2 px-5 pt-2 pb-4', className)} {...props} />
);

export const Dialog = {
  Root: BaseDialog.Root,
  Trigger: BaseDialog.Trigger,
  Close: BaseDialog.Close,
  Popup: DialogPopup,
  Title: DialogTitle,
  Description: DialogDescription,
  Body: DialogBody,
  Footer: DialogFooter,
};
