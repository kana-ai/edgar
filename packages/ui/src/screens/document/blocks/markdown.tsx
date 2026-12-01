import { Fragment, type ReactNode } from 'react';
import { ShowMore } from '#ui/data-display/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import { ActionRow } from '#ui/screens/document/actions/button';
import { ScreenLink } from '#ui/screens/document/cell';
import type { ScreenContext, ScreenMarkdown } from '#ui/screens/document/types';
import { cn } from '#ui/styling/index';

/** One line of a markdown block, with its place in the source so a compare can mark it. */
type Line = { readonly text: string; readonly at: number };

/** A block of markdown: a heading, a list, a paragraph or a fenced code sample. */
export type MarkdownPart =
  | { readonly kind: 'heading'; readonly line: Line }
  | { readonly kind: 'list'; readonly items: readonly Line[] }
  | { readonly kind: 'paragraph'; readonly lines: readonly Line[] }
  | { readonly kind: 'code'; readonly text: string };

const HEADING = /^#{1,6}\s+/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const FENCE = /^\s*```/;

/**
 * Adds one line to the parts: a heading, an item that joins the list before it, or text that joins the paragraph before it; a blank line ends a paragraph or a list.
 * @param parts The parts so far, changed in place.
 * @param raw The line.
 * @param at Its place in the source.
 * @returns Nothing.
 */
const addLine = (parts: MarkdownPart[], raw: string, at: number): void => {
  const last = parts.at(-1);
  if (raw.trim() === '') {
    parts.push({ kind: 'paragraph', lines: [] });
  } else if (HEADING.test(raw)) {
    parts.push({ kind: 'heading', line: { text: raw.replace(HEADING, ''), at } });
  } else if (ITEM.test(raw)) {
    const item = { text: raw.replace(ITEM, ''), at };
    if (last?.kind === 'list') parts.splice(-1, 1, { kind: 'list', items: [...last.items, item] });
    else parts.push({ kind: 'list', items: [item] });
  } else {
    const line = { text: raw.trim(), at };
    if (last?.kind === 'paragraph') {
      parts.splice(-1, 1, { kind: 'paragraph', lines: [...last.lines, line] });
    } else parts.push({ kind: 'paragraph', lines: [line] });
  }
};

/**
 * Reads the markdown a release note uses: headings, lists, paragraphs and fenced code; anything else is a paragraph's text.
 * @param text The markdown.
 * @returns Its parts in order.
 */
export const parseMarkdown = (text: string): readonly MarkdownPart[] => {
  const parts: MarkdownPart[] = [];
  let code: string[] | undefined;
  text.split('\n').forEach((raw, at) => {
    if (FENCE.test(raw)) {
      if (code !== undefined) parts.push({ kind: 'code', text: code.join('\n') });
      code = code === undefined ? [] : undefined;
    } else if (code === undefined) addLine(parts, raw, at);
    else code.push(raw);
  });
  if (code !== undefined) parts.push({ kind: 'code', text: code.join('\n') });
  return parts.filter((part) => part.kind !== 'paragraph' || part.lines.length > 0);
};

const INLINE =
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|(?<![\w])_([^_]+)_(?![\w])|\[([^\]]+)\]\(((?:https:\/\/|\/(?![/\\]))[^)\s]*)\)/g;

/**
 * Draws a line's marks: `code`, **bold** and *bold* in ink, _italic_, and links to the app or over https; anything else stays text.
 * @param text The line.
 * @param context The page's context, for links.
 * @returns The line's parts.
 */
const inline = (text: string, context: ScreenContext): ReactNode[] => {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    const [whole, code, strong, bold, italic, label, href] = match;
    const key = match.index;
    if (code !== undefined) {
      parts.push(
        <code
          key={key}
          className="rounded-[5px] bg-wash px-[5px] py-px font-mono text-meta text-ink"
        >
          {code}
        </code>,
      );
    } else if (strong !== undefined || bold !== undefined) {
      parts.push(
        <b key={key} className="font-medium text-ink">
          {strong ?? bold}
        </b>,
      );
    } else if (italic !== undefined) parts.push(<i key={key}>{italic}</i>);
    else if (label !== undefined && href !== undefined) {
      parts.push(
        <ScreenLink key={key} href={href} context={context} className="underline">
          {label}
        </ScreenLink>,
      );
    } else parts.push(whole);
    at = match.index + whole.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
};

const MARK = 'rounded-[3px] bg-ok-soft [box-decoration-break:clone]';

/**
 * Markdown drawn with the house type: headings in ink, lists and paragraphs in text, code in a well that scrolls on its own; marked lines in the ok wash.
 * @param props The markdown, the page's context and the lines to mark, by their place in the source.
 * @returns The text.
 */
export const MarkdownText = ({
  text,
  context,
  marked,
}: {
  text: string;
  context: ScreenContext;
  marked?: ReadonlySet<number> | undefined;
}) => {
  const line = ({ text: words, at }: Line) => (
    <span className={cn(marked?.has(at) === true && MARK)}>{inline(words, context)}</span>
  );
  return (
    <div className="text-body text-text [&>*:first-child]:mt-0">
      {parseMarkdown(text).map((part, index) => {
        switch (part.kind) {
          case 'heading':
            return (
              <h3 key={index} className="m-0 mt-4 mb-1 text-body font-medium text-ink">
                {line(part.line)}
              </h3>
            );
          case 'list':
            return (
              <ul key={index} className="m-0 list-disc ps-4.5 marker:text-ink">
                {part.items.map((item) => (
                  <li key={item.at} className="my-0.5">
                    {line(item)}
                  </li>
                ))}
              </ul>
            );
          case 'paragraph':
            return (
              <p key={index} className="m-0 my-2">
                {part.lines.map((item, place) => (
                  <Fragment key={item.at}>
                    {place > 0 ? ' ' : null}
                    {line(item)}
                  </Fragment>
                ))}
              </p>
            );
          case 'code':
            return (
              <pre
                key={index}
                className="m-0 my-2 overflow-x-auto rounded-[8px] bg-well px-3 py-2.5 font-mono text-meta leading-[18px] text-ink"
              >
                {part.text}
              </pre>
            );
          default:
            part satisfies never;
            throw new Error('unreachable');
        }
      })}
    </div>
  );
};

/**
 * One text, opened clamped to its line count with Show more under it when it runs longer.
 * @param props The text, the clamp in lines and the page's context.
 * @returns The text.
 */
const Clamped = ({
  text,
  clamp,
  context,
}: {
  text: string;
  clamp: number | undefined;
  context: ScreenContext;
}) => (
  <ShowMore long={clamp !== undefined && text.split('\n').length > clamp}>
    {(open) => (
      <div
        className={cn(
          !open &&
            'overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-48px),transparent)]',
        )}
        style={open || clamp === undefined ? undefined : { maxHeight: clamp * 20 }}
      >
        <MarkdownText text={text} context={context} />
      </div>
    )}
  </ShowMore>
);

/** Keeps a block's top or its buttons in view while the text between them scrolls. */
const STUCK = 'sticky z-10 bg-panel';

/**
 * Texts in markdown: the caption and the tabs when there is more than one text, stuck to the top; the text clamped with Show more; then its buttons, stuck to the bottom.
 * @param props The block and the page's context.
 * @returns The block.
 */
export const MarkdownBlock = ({
  markdown,
  context,
}: {
  markdown: ScreenMarkdown;
  context: ScreenContext;
}) => {
  const caption =
    markdown.caption === undefined ? null : (
      <p className="m-0 text-meta text-muted">{markdown.caption}</p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {markdown.sets.length === 1 ? (
        <>
          {caption === null ? null : <div className={cn(STUCK, 'top-0')}>{caption}</div>}
          <Clamped text={markdown.sets[0]?.text ?? ''} clamp={markdown.clamp} context={context} />
        </>
      ) : (
        <Tabs defaultValue="0" className="gap-3">
          <div className={cn(STUCK, 'top-0 flex flex-col gap-3')}>
            {caption}
            <TabList label="Texts">
              {markdown.sets.map((set, index) => (
                <Tab key={set.label} value={String(index)}>
                  {set.label}
                </Tab>
              ))}
            </TabList>
          </div>
          {markdown.sets.map((set, index) => (
            <TabPanel key={set.label} value={String(index)}>
              <Clamped text={set.text} clamp={markdown.clamp} context={context} />
            </TabPanel>
          ))}
        </Tabs>
      )}
      {markdown.actions === undefined || markdown.actions.length === 0 ? null : (
        <div className={cn(STUCK, 'bottom-0 py-2')}>
          <ActionRow actions={markdown.actions} context={context} />
        </div>
      )}
    </div>
  );
};
