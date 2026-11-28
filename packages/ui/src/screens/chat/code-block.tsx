import { Button } from '#ui/button/index';
import { CodeWell } from '#ui/data-display/index';
import { Copy01Icon, Icon } from '#ui/icon/index';
import { type CodeTone, highlightCode } from './text';

const TONE_CLASS = {
  plain: '',
  keyword: 'text-model-ink',
  string: 'text-add',
  comment: 'text-muted',
} as const satisfies Record<CodeTone, string>;

/** A file excerpt with its path, a Copy button and coloured keywords. */
export const Code = ({
  path,
  code,
  onCopy,
}: {
  path: string;
  code: string;
  onCopy: () => void;
}) => (
  <figure className="m-0 overflow-hidden rounded-[10px] inset-ring-[0.5px] inset-ring-line">
    <figcaption className="flex h-8 items-center gap-2 border-b border-line ps-3 pe-1 font-mono text-meta text-text">
      <span className="flex-1 truncate">{path}</span>
      <Button
        variant="quiet"
        startIcon={<Icon icon={Copy01Icon} size={14} className="size-[13px]" />}
        className="h-6 px-2 text-meta text-text"
        onClick={onCopy}
      >
        Copy
      </Button>
    </figcaption>
    <CodeWell label={path} className="rounded-none">
      {highlightCode(code).map((part, i) => (
        /* The parts are a fixed reading of the code; their order is their identity. */
        <span key={i} className={TONE_CLASS[part.tone]}>
          {part.text}
        </span>
      ))}
    </CodeWell>
  </figure>
);
