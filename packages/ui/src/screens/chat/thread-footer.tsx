import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { Alert02Icon, Icon, RepeatIcon, SquareLock02Icon } from '#ui/icon/index';
import { BannerLine, Composer } from './composer';
import { RichText } from './rich-text';
import type { Mention, RichText as Text, ThreadFooter as Footer } from './types';

export type FooterActions = {
  readonly onSend: (text: string) => void;
  readonly onAttach: () => void;
  readonly onAskInWorkspace: () => void;
  readonly onRerun: () => void;
  readonly onOpenUsage: () => void;
  readonly onRaiseLimit: () => void;
};

export type ThreadFooterProps = {
  footer: Footer;
  mentions: readonly Mention[];
  /** A pill over the composer: Stop while a reply streams, Jump to latest when scrolled up. */
  above?: ReactNode | undefined;
  /** While the thread loads, the composer waits. */
  disabled?: boolean | undefined;
  actions: FooterActions;
};

/** One plain line where the composer would be, saying why it is closed. */
const Closed = ({ text, children }: { text: Text; children: ReactNode }) => (
  <div className="flex min-h-10 w-full items-center gap-2 border-t border-dashed border-rule px-1 py-2 text-body text-text">
    <Icon icon={SquareLock02Icon} size={16} className="text-muted" />
    <p className="m-0 min-w-0 flex-1">
      <RichText text={text} />
    </p>
    {children}
  </div>
);

const Body = ({ footer, mentions, disabled, actions }: Omit<ThreadFooterProps, 'above'>) => {
  switch (footer.kind) {
    case 'compose':
      return (
        <>
          <Composer
            disabled={disabled}
            offline={footer.banner?.tone === 'offline'}
            placeholder={footer.placeholder}
            banner={footer.banner === undefined ? undefined : <BannerLine banner={footer.banner} />}
            initialDraft={footer.draft}
            hint={footer.hint}
            mentions={mentions}
            onSend={actions.onSend}
            onAttach={actions.onAttach}
          />
          {footer.caption === undefined ? null : (
            <p className="m-0 text-meta text-muted">{footer.caption}</p>
          )}
        </>
      );
    case 'limit':
      return (
        <Composer
          disabled
          placeholder={footer.placeholder}
          banner={
            <>
              <Icon icon={Alert02Icon} size={14} className="text-muted" />
              <span className="min-w-0 flex-1">
                <RichText text={footer.text} />
              </span>
              <Button
                variant="quiet"
                className="h-6.5 px-2.5 text-[12.5px]"
                onClick={actions.onOpenUsage}
              >
                Open Usage
              </Button>
              <Button
                variant="primary"
                className="h-6.5 px-2.5 text-[12.5px]"
                onClick={actions.onRaiseLimit}
              >
                Raise the limit
              </Button>
            </>
          }
          mentions={mentions}
          onSend={actions.onSend}
          onAttach={actions.onAttach}
        />
      );
    case 'finished':
      return (
        <Closed text="**This run is finished,** so its thread is read-only. A re-run starts a linked run.">
          <Button onClick={actions.onAskInWorkspace}>Ask in Workspace</Button>
          <Button
            variant="primary"
            startIcon={<Icon icon={RepeatIcon} size={14} />}
            onClick={actions.onRerun}
          >
            Re-run with a note
          </Button>
        </Closed>
      );
    case 'viewer':
      return (
        <Closed text={footer.text}>
          <Button onClick={actions.onAskInWorkspace}>Ask in Workspace</Button>
        </Closed>
      );
    case 'none':
      return null;
    default:
      footer satisfies never;
      throw new Error('unreachable');
  }
};

/** The foot of a thread, in the same 680 column as the messages. */
export const ThreadFooter = ({ above, ...props }: ThreadFooterProps) =>
  props.footer.kind === 'none' ? null : (
    <div className="flex shrink-0 flex-col items-center px-6 pb-4">
      <div className="flex w-full max-w-[680px] flex-col items-center gap-2">
        {above}
        <Body {...props} />
      </div>
    </div>
  );
