import { KindTile } from '#ui/data-display/index';
import {
  AiBrain01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Icon,
  UserBlock01Icon,
} from '#ui/icon/index';
import { type BlockActions, BlockView } from './blocks';
import { Attachment } from './attachment';
import { Thinking } from './thinking';
import type { ChatMessage, Receipt } from './types';

const BUBBLE = 'rounded-[16px] bg-wash px-3.5 py-2 text-toast leading-[21px] text-ink';

/** The steer receipt: when the agent read a message sent into a running turn. */
const ReceiptLine = ({ receipt }: { receipt: Receipt }) => (
  <span className="inline-flex items-center gap-1.5 text-meta text-muted">
    {receipt.kind === 'read' ? (
      <Icon icon={CheckmarkCircle02Icon} size={14} className="size-[13px] text-ok" />
    ) : null}
    {receipt.kind === 'waiting' ? (
      <Icon icon={Clock01Icon} size={14} className="size-[13px]" />
    ) : null}
    {receipt.kind === 'sending' ? (
      <span
        aria-hidden="true"
        className="size-[11px] rounded-full border-[1.5px] border-run border-e-transparent motion-safe:animate-spin"
      />
    ) : null}
    {receipt.text}
  </span>
);

export type MessageViewProps = {
  message: ChatMessage;
  actions: Omit<BlockActions, 'onRetry'>;
  onRetry?: ((id: string) => void) | undefined;
};

/** One message in a thread: yours on the right, a person or an agent on the left. */
export const MessageView = ({ message, actions, onRetry }: MessageViewProps) => {
  switch (message.kind) {
    case 'mine':
      return (
        <div className="flex max-w-[80%] flex-col items-end gap-1.5 self-end">
          {message.image === undefined ? null : <Attachment image={message.image} />}
          {message.text === '' ? null : <p className={`m-0 ${BUBBLE}`}>{message.text}</p>}
          <span className="text-meta text-muted">{message.time}</span>
          {message.receipt === undefined ? null : <ReceiptLine receipt={message.receipt} />}
        </div>
      );
    case 'peer':
      return (
        <div className="flex max-w-[80%] flex-col gap-1.5 self-start">
          <p className="m-0 flex items-center gap-2 text-body font-medium text-ink">
            {message.name}
            {message.outside === true ? (
              <span className="inline-flex h-[18px] items-center gap-1 rounded-[5px] bg-wash px-1.5 text-[11px] leading-none font-medium text-text">
                <Icon icon={UserBlock01Icon} size={14} className="size-[11px]" />
                Outside the team
              </span>
            ) : null}
            <span className="text-meta font-normal text-muted">{message.meta}</span>
          </p>
          <p className={`m-0 self-start ${BUBBLE}`}>{message.text}</p>
          {message.receipt === undefined ? null : <ReceiptLine receipt={message.receipt} />}
        </div>
      );
    case 'agent': {
      const last = message.blocks.length - 1;
      const tail = message.blocks[last];
      const running = tail?.kind === 'tool' && tail.running === true;
      return (
        <article
          aria-label={message.meta === '' ? message.name : `${message.name}, ${message.meta}`}
          className="flex flex-col gap-2"
        >
          <p className="m-0 flex items-center gap-2 text-body font-medium text-ink">
            <KindTile tone="model">
              <Icon icon={AiBrain01Icon} size={14} />
            </KindTile>
            {message.name}
            <span className="text-meta font-normal text-muted">{message.meta}</span>
            {message.state === 'writing' ? (
              <span className="text-meta font-normal text-run">writing</span>
            ) : null}
          </p>
          <div className="flex flex-col gap-2.5 ps-[26px] text-toast leading-[22px] text-ink">
            {message.blocks.map((block, i) => (
              <BlockView
                /* A message's blocks never reorder. */
                key={i}
                block={block}
                writing={message.state === 'writing' && i === last}
                actions={{
                  ...actions,
                  onRetry:
                    onRetry === undefined
                      ? undefined
                      : () => {
                          onRetry(message.id);
                        },
                }}
              />
            ))}
            {message.state === 'working' && !running ? <Thinking /> : null}
          </div>
        </article>
      );
    }
    case 'divider':
      return (
        <p className="m-0 flex items-center gap-3 text-meta text-muted before:flex-1 before:border-t before:border-dashed before:border-rule after:flex-1 after:border-t after:border-dashed after:border-rule">
          {message.text}
        </p>
      );
    default:
      message satisfies never;
      throw new Error('unreachable');
  }
};
