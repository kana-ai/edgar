import { parseInline } from './text';
import type { RichText as Text } from './types';

/** A reference inside a message: a ticket, run, file or symbol, in mono. */
const Ref = ({ children }: { children: string }) => (
  <code className="rounded-[5px] bg-wash px-[5px] py-px font-mono text-meta leading-[18px] whitespace-nowrap text-ink">
    {children}
  </code>
);

/** Renders `ref` and **bold** marks; bold takes the ink colour. */
export const RichText = ({ text }: { text: Text }) =>
  parseInline(text).map((part, i) => {
    /* The parts are a fixed reading of the text; their order is their identity. */
    const key = i;
    switch (part.kind) {
      case 'plain':
        return <span key={key}>{part.text}</span>;
      case 'ref':
        return <Ref key={key}>{part.text}</Ref>;
      case 'bold':
        return (
          <b key={key} className="font-medium text-ink">
            {part.text}
          </b>
        );
      default:
        part satisfies never;
        throw new Error('unreachable');
    }
  });
