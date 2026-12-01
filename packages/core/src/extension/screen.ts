import { z } from 'zod';

/** A link a screen may follow: its own query (`?…`), a page of the app (`/…`), or an outside page over https; never another scheme, a protocol-relative address, or `/\` that a browser reads as one. */
const Href = z
  .string()
  .max(2_000)
  .regex(/^(\?|\/(?![/\\])|https:\/\/)/, 'use ?query, /path or https://');

/** A short line of text, such as a label or a cell. */
const Line = z.string().max(300);

/** A long text, such as notes in markdown; the largest a screen carries. */
const Long = z.string().max(400_000);

/** The tone of a status: the run states' colours, muted for none. */
const ScreenTone = z.enum(['muted', 'run', 'wait', 'ok', 'bad']);

/** The Hairline figure a state draws. */
const ScreenFigure = z.enum([
  'drawer',
  'sieve',
  'plug',
  'basket',
  'query',
  'loupe',
  'padlock',
  'plot',
  'door',
]);

/** A Hugeicons name, such as `Copy01Icon`. */
const Icon = z
  .string()
  .max(64)
  .regex(/^[A-Z][A-Za-z0-9]*Icon$/, 'use a Hugeicons name');

/** What a person confirms before an action runs; `danger` draws the confirm button red. */
const ScreenConfirm = z.strictObject({
  title: Line,
  text: z.string().max(1_000),
  confirm: Line,
  danger: z.boolean(),
});

/** One value a call sends, as JSON. */
const Value = z.union([z.string().max(100_000), z.number(), z.boolean(), z.null()]);

/** The fixed input a call sends with what a person typed. */
const Input = z.record(z.string().max(64), Value);

/** One option of a select; a disabled option says why. */
const ScreenOption = z.strictObject({
  value: Line,
  label: Line,
  detail: Line.optional(),
  disabled: Line.optional(),
});

/** A field of a form: a select, a text area or a switch, sent under its name. */
export const ScreenField = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('select'),
    name: z.string().max(64),
    label: Line,
    value: Line,
    options: z.array(ScreenOption).min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal('text'),
    name: z.string().max(64),
    label: Line,
    value: z.string().max(20_000),
    placeholder: Line.optional(),
    hint: Line.optional(),
  }),
  z.strictObject({
    kind: z.literal('switch'),
    name: z.string().max(64),
    label: Line,
    value: z.boolean(),
    hint: Line.optional(),
  }),
]);

/** A form posted to one of the mount's routes: its fields' values on top of a fixed input. */
const ScreenForm = z.strictObject({
  title: Line,
  path: z.string().max(200).startsWith('/'),
  input: Input,
  fields: z.array(ScreenField).max(20),
  submit: Line,
  notice: Line.optional(),
});

/** What a button does: follow a link, call a route (asking first when it has a confirm), copy or download text, or open a form in a dialog. */
export const ScreenAction = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('link'),
    label: Line,
    href: Href,
    icon: Icon.optional(),
  }),
  z.strictObject({
    kind: z.literal('call'),
    label: Line,
    path: z.string().max(200).startsWith('/'),
    input: Input,
    confirm: ScreenConfirm.optional(),
    done: Line.optional(),
    tone: z.enum(['primary', 'plain', 'danger']).optional(),
    icon: Icon.optional(),
  }),
  z.strictObject({
    kind: z.literal('copy'),
    label: Line,
    text: Long,
    icon: Icon.optional(),
  }),
  z.strictObject({
    kind: z.literal('download'),
    label: Line,
    filename: z.string().regex(/^[\w.-]{1,120}$/, 'use a plain file name'),
    text: Long,
    icon: Icon.optional(),
  }),
  z.strictObject({
    kind: z.literal('form'),
    label: Line,
    form: ScreenForm,
    tone: z.enum(['primary', 'plain']).optional(),
    icon: Icon.optional(),
  }),
]);

/** One cell of a table or one value of a rail: text (with a muted second line and tags when it needs them), a link, a status or a time the viewer reads in their own zone. */
export const ScreenCell = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    text: Line,
    muted: z.boolean().optional(),
    mono: z.boolean().optional(),
    detail: Line.optional(),
    tags: z
      .array(z.strictObject({ text: z.string().max(40), tone: ScreenTone }))
      .max(3)
      .optional(),
  }),
  z.strictObject({ kind: z.literal('link'), text: Line, href: Href }),
  z.strictObject({ kind: z.literal('status'), text: Line, tone: ScreenTone }),
  z.strictObject({ kind: z.literal('time'), at: z.iso.datetime({ offset: true }) }),
]);

/** A state that takes a page's or a section's place: empty, filtered empty, failed or denied, with its Hairline figure. */
const ScreenState = z.strictObject({
  kind: z.literal('state'),
  figure: ScreenFigure,
  title: Line,
  text: z.string().max(1_000),
  action: ScreenAction.optional(),
});

/** A page of a list; the pager links to `page` and `size` in the screen's query, and names its rows by `noun`, such as `changes`. */
const Pager = z.strictObject({
  page: z.int().min(1),
  size: z.union([z.literal(10), z.literal(20), z.literal(50)]),
  total: z.int().min(0),
  noun: z.string().max(40).optional(),
});

/** A table: columns, each named so a screen reader can say it, rows that keep one height with an optional footer line under them, its pager and what shows when it has no rows. */
const ScreenTable = z.strictObject({
  kind: z.literal('table'),
  columns: z
    .array(
      z.strictObject({
        label: Line.min(1),
        width: z.int().min(24).max(640).optional(),
        align: z.enum(['start', 'end']).optional(),
      }),
    )
    .min(1)
    .max(12),
  rows: z
    .array(
      z.strictObject({
        cells: z.array(ScreenCell).max(12),
        href: Href.optional(),
        footer: z.array(ScreenCell).max(8).optional(),
      }),
    )
    .max(50),
  pager: Pager.optional(),
  empty: ScreenState,
});

/** Tabs that link within the screen, each with an optional count. */
const ScreenTabs = z.strictObject({
  kind: z.literal('tabs'),
  items: z
    .array(
      z.strictObject({
        label: Line,
        href: Href,
        count: z.int().min(0).optional(),
        selected: z.boolean(),
      }),
    )
    .min(1)
    .max(8),
});

/** A search box and filter menus over a list; each sets its name in the screen's query, and `clear` drops them all. */
const ScreenToolbar = z.strictObject({
  kind: z.literal('toolbar'),
  search: z.strictObject({ name: z.string().max(64), value: Line, placeholder: Line }).optional(),
  filters: z
    .array(
      z.strictObject({
        name: z.string().max(64),
        label: Line,
        value: Line.optional(),
        options: z.array(ScreenOption).min(1).max(200),
      }),
    )
    .max(6),
  clear: Href.optional(),
});

/** One plain line above a list, such as a warning; never a box. */
const ScreenNotice = z.strictObject({
  kind: z.literal('notice'),
  text: Line,
  tone: ScreenTone,
});

/** Texts in markdown, as tabs when more than one, opened clamped with Show more when long, with their buttons. */
const ScreenMarkdown = z.strictObject({
  kind: z.literal('markdown'),
  sets: z
    .array(z.strictObject({ label: Line, text: Long }))
    .min(1)
    .max(4),
  clamp: z.int().min(4).max(200).optional(),
  actions: z.array(ScreenAction).max(8).optional(),
  caption: Line.optional(),
});

/** Texts a person edits in place and saves through one route: each set is sent under its name with the fixed input. */
const ScreenEditor = z.strictObject({
  kind: z.literal('editor'),
  path: z.string().max(200).startsWith('/'),
  input: Input,
  sets: z
    .array(z.strictObject({ name: z.string().max(64), label: Line, text: Long }))
    .min(1)
    .max(4),
  cancel: Href,
});

/** Two texts side by side, what was written first and what is shown now, with what the second adds marked. */
const ScreenCompare = z.strictObject({
  kind: z.literal('compare'),
  before: z.strictObject({ label: Line, text: Long }),
  after: z.strictObject({ label: Line, text: Long }),
});

/** A titled group of the rail: label and value rows, then its buttons. */
const RailSection = z.strictObject({
  title: Line.optional(),
  rows: z.array(z.strictObject({ label: Line, value: ScreenCell })).max(20),
  actions: z.array(ScreenAction).max(8).optional(),
});

/** The blocks a section may hold beside a rail. */
const Inner = z.discriminatedUnion('kind', [
  ScreenTabs,
  ScreenToolbar,
  ScreenNotice,
  ScreenTable,
  ScreenMarkdown,
  ScreenEditor,
  ScreenCompare,
  ScreenState,
]);

/** A main column with a rail of details and buttons beside it, under it on a phone. */
const ScreenSplit = z.strictObject({
  kind: z.literal('split'),
  main: z.array(Inner).max(12),
  rail: z.array(RailSection).max(8),
});

/** One block of a screen. */
export const ScreenBlock = z.discriminatedUnion('kind', [
  ScreenTabs,
  ScreenToolbar,
  ScreenNotice,
  ScreenTable,
  ScreenMarkdown,
  ScreenEditor,
  ScreenCompare,
  ScreenState,
  ScreenSplit,
]);

/**
 * What an extension screen shows, drawn by the app with its own parts: a header with its buttons and a way back, then blocks top to bottom; `refresh` reloads it every so many seconds while something is being written.
 */
export const ScreenDocument = z.strictObject({
  title: Line,
  meta: Line.optional(),
  back: z.strictObject({ label: Line, href: Href }).optional(),
  actions: z.array(ScreenAction).max(6).optional(),
  blocks: z.array(ScreenBlock).max(16),
  refresh: z.int().min(2).max(600).optional(),
});

/** What an extension screen shows; see `ScreenDocument`. */
export type ScreenDocument = z.output<typeof ScreenDocument>;
/** One block of a screen. */
export type ScreenBlock = z.output<typeof ScreenBlock>;
/** What a button does. */
export type ScreenAction = z.output<typeof ScreenAction>;
/** One cell of a table or value of a rail. */
export type ScreenCell = z.output<typeof ScreenCell>;
/** A field of a form. */
export type ScreenField = z.output<typeof ScreenField>;
