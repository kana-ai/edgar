import type { StatePageSize } from '#ui/feedback/index';
import { Crumb, PageHeader, ScreenFrame, type ScreenFrameProps } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { ActionButton } from './actions/button';
import { ActionMenu } from './actions/menu';
import { CompareBlock } from './blocks/compare';
import { EditorBlock } from './blocks/editor';
import { MarkdownBlock } from './blocks/markdown';
import { NoticeBlock } from './blocks/notice';
import { SplitBlock } from './blocks/split';
import { StateBlock } from './blocks/state';
import { TableBlock } from './blocks/table';
import { TabsBlock } from './blocks/tabs';
import { ToolbarBlock } from './blocks/toolbar';
import type {
  ScreenAction,
  ScreenCallOutcome,
  ScreenContext,
  ScreenDocument,
  ScreenInner,
  ScreenInput,
} from './types';

/** The app around the screen: the sidebar's selected item, its counts, the account and the navigation. */
export type DocumentFrame = Omit<ScreenFrameProps, 'children' | 'detail'>;

export type DocumentScreenProps = {
  frame: DocumentFrame;
  /** What the extension's screen shows, as its route answered it. */
  document: ScreenDocument;
  /** The current query, without its `?`; links that start with `?` merge into it. */
  query: string;
  /** Goes to a page of the app or a new query of this screen. */
  onNavigate: (href: string) => void;
  /** Calls one of the extension's routes with its input. */
  onCall: (path: string, input: ScreenInput) => Promise<ScreenCallOutcome>;
};

/**
 * One block of a main column: tabs, a toolbar, a notice, a table, markdown, an editor, a compare or a state.
 * @param props The block, how large a state draws and the page's context.
 * @returns The block.
 */
const InnerBlock = ({
  block,
  size,
  context,
}: {
  block: ScreenInner;
  size: StatePageSize;
  context: ScreenContext;
}) => {
  switch (block.kind) {
    case 'tabs':
      return <TabsBlock tabs={block} context={context} />;
    case 'toolbar':
      return <ToolbarBlock toolbar={block} context={context} />;
    case 'notice':
      return <NoticeBlock notice={block} />;
    case 'table':
      return <TableBlock table={block} context={context} />;
    case 'markdown':
      return <MarkdownBlock markdown={block} context={context} />;
    case 'editor':
      return <EditorBlock editor={block} context={context} />;
    case 'compare':
      return <CompareBlock compare={block} context={context} />;
    case 'state':
      return <StateBlock state={block} size={size} context={context} />;
    default:
      block satisfies never;
      throw new Error('unreachable');
  }
};

/** More than this many buttons and the rest go in the More menu, as the canvas draws four and More. */
const SHOWN = 5;

/**
 * The header's buttons: up to five as buttons, past five the first four and a More menu with the rest; on a phone, all of them in More.
 * @param props The actions and the page's context.
 * @returns The buttons.
 */
const HeaderActions = ({
  actions,
  context,
}: {
  actions: readonly ScreenAction[];
  context: ScreenContext;
}) => {
  if (actions.length === 0) return null;
  const shown = actions.length > SHOWN ? actions.slice(0, SHOWN - 1) : actions;
  const rest = actions.slice(shown.length);
  return (
    <>
      <span className="flex items-center gap-1 max-md:hidden">
        {shown.map((action) => (
          <ActionButton key={action.label} action={action} context={context} />
        ))}
        {rest.length === 0 ? null : <ActionMenu actions={rest} context={context} />}
      </span>
      <span className="md:hidden">
        <ActionMenu actions={actions} context={context} />
      </span>
    </>
  );
};

/** A page under another one names itself again over its body, with its line under it. */
const Heading = ({ title, meta }: { title: string; meta: string | undefined }) => (
  <div className="flex flex-col gap-1 pt-2">
    <h2 className="m-0 text-[22px] leading-[30px] font-medium tracking-[-0.02em] break-words text-ink">
      {title}
    </h2>
    {meta === undefined ? null : <p className="m-0 max-w-155 text-body text-muted">{meta}</p>}
  </div>
);

/**
 * The way back and the title, as a crumb. The way back is taken as written, never merged into the query, since it leaves this view; the frame routes a page link, and a query link goes through the router here.
 * @param props The way back, the title and the page's context.
 * @returns The crumb.
 */
const BackCrumb = ({
  back,
  title,
  context,
}: {
  back: NonNullable<ScreenDocument['back']>;
  title: string;
  context: ScreenContext;
}) => (
  <span
    role="presentation"
    className="flex min-w-0"
    onClick={(event) => {
      if (!back.href.startsWith('?') || !(event.target instanceof Element)) return;
      if (event.target.closest('a') === null || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      context.onNavigate(back.href);
    }}
  >
    <Crumb parent={back.label} parentHref={back.href} current={title} />
  </span>
);

/**
 * The 48px header: the title, or the way back and the title as a crumb; the line at the end when there is no way back; then the buttons.
 * @param props The document and the page's context.
 * @returns The header.
 */
const DocumentHeader = ({
  document,
  context,
}: {
  document: ScreenDocument;
  context: ScreenContext;
}) => (
  <PageHeader
    end={
      <>
        {document.back !== undefined || document.meta === undefined ? null : (
          <span className="me-1 text-meta whitespace-nowrap text-muted max-md:hidden">
            {document.meta}
          </span>
        )}
        <HeaderActions actions={document.actions ?? []} context={context} />
      </>
    }
  >
    {document.back === undefined ? (
      <h1 className="m-0 truncate text-body font-medium text-ink">{document.title}</h1>
    ) : (
      <BackCrumb back={document.back} title={document.title} context={context} />
    )}
  </PageHeader>
);

/**
 * The body: the blocks top to bottom, a state alone at a page's size; under a way back the title and its line come first, inside a split's main column when the body opens with one. A page that is one split fills the window on a wide screen, so its title and rail stay put while its main blocks scroll.
 * @param props The document and the page's context.
 * @returns The body, which scrolls on its own.
 */
const DocumentBody = ({
  document,
  context,
}: {
  document: ScreenDocument;
  context: ScreenContext;
}) => {
  const heading =
    document.back === undefined ? null : <Heading title={document.title} meta={document.meta} />;
  const opensWithSplit = document.blocks[0]?.kind === 'split';
  const fill = opensWithSplit && document.blocks.length === 1;
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-6 max-md:px-3 [&>*]:shrink-0',
        fill && 'md:overflow-hidden',
      )}
    >
      {opensWithSplit ? null : heading}
      {document.blocks.map((block, index) =>
        block.kind === 'split' ? (
          <SplitBlock
            key={index}
            heading={index === 0 ? heading : null}
            rail={block.rail}
            fill={fill}
            context={context}
          >
            {block.main.map((inner, place) => (
              <InnerBlock key={place} block={inner} size="section" context={context} />
            ))}
          </SplitBlock>
        ) : (
          <InnerBlock key={index} block={block} size="page" context={context} />
        ),
      )}
    </div>
  );
};

/**
 * An extension's screen, drawn from its document with the house parts: the header with its way back and buttons, then its blocks. It holds no data of its own; links, calls and the query go through its props. The app reloads the document when it asks for `refresh`.
 * @param props The frame, the document, the query and the router and route caller.
 * @returns The screen.
 */
export const DocumentScreen = ({
  frame,
  document,
  query,
  onNavigate,
  onCall,
}: DocumentScreenProps) => {
  const context: ScreenContext = { query, onNavigate, onCall };
  return (
    <ScreenFrame {...frame}>
      <DocumentHeader document={document} context={context} />
      <DocumentBody document={document} context={context} />
    </ScreenFrame>
  );
};
