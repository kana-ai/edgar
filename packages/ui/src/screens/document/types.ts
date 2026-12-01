/** The tone of a status: the run states' colours, muted for none. */
export type ScreenTone = 'muted' | 'run' | 'wait' | 'ok' | 'bad';

/** The Hairline figure a state draws. */
export type ScreenFigure =
  | 'drawer'
  | 'sieve'
  | 'plug'
  | 'basket'
  | 'query'
  | 'loupe'
  | 'padlock'
  | 'plot'
  | 'door';

/** One value a call sends, as JSON. */
export type ScreenValue = string | number | boolean | null;

/** The fixed input a call sends with what a person typed. */
export type ScreenInput = Readonly<Record<string, ScreenValue>>;

/** What a person confirms before an action runs; `danger` draws the confirm button red. */
export type ScreenConfirm = {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly danger: boolean;
};

/** One option of a select; a disabled option says why. */
export type ScreenOption = {
  readonly value: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly disabled?: string | undefined;
};

/** A field of a form: a select, a text area or a switch, sent under its name. */
export type ScreenField =
  | {
      readonly kind: 'select';
      readonly name: string;
      readonly label: string;
      readonly value: string;
      readonly options: readonly ScreenOption[];
    }
  | {
      readonly kind: 'text';
      readonly name: string;
      readonly label: string;
      readonly value: string;
      readonly placeholder?: string | undefined;
      readonly hint?: string | undefined;
    }
  | {
      readonly kind: 'switch';
      readonly name: string;
      readonly label: string;
      readonly value: boolean;
      readonly hint?: string | undefined;
    };

/** A form posted to one of the mount's routes: its fields' values on top of a fixed input. */
export type ScreenForm = {
  readonly title: string;
  readonly path: string;
  readonly input: ScreenInput;
  readonly fields: readonly ScreenField[];
  readonly submit: string;
  readonly notice?: string | undefined;
};

/** What a button does: follow a link, call a route (asking first when it has a confirm), copy or download text, or open a form in a dialog. */
export type ScreenAction =
  | {
      readonly kind: 'link';
      readonly label: string;
      readonly href: string;
      readonly icon?: string | undefined;
    }
  | {
      readonly kind: 'call';
      readonly label: string;
      readonly path: string;
      readonly input: ScreenInput;
      readonly confirm?: ScreenConfirm | undefined;
      readonly done?: string | undefined;
      readonly tone?: 'primary' | 'plain' | 'danger' | undefined;
      readonly icon?: string | undefined;
    }
  | {
      readonly kind: 'copy';
      readonly label: string;
      readonly text: string;
      readonly icon?: string | undefined;
    }
  | {
      readonly kind: 'download';
      readonly label: string;
      readonly filename: string;
      readonly text: string;
      readonly icon?: string | undefined;
    }
  | {
      readonly kind: 'form';
      readonly label: string;
      readonly form: ScreenForm;
      readonly tone?: 'primary' | 'plain' | undefined;
      readonly icon?: string | undefined;
    };

/** One cell of a table or one value of a rail: text, a link, a status or a time the viewer reads in their own zone. */
export type ScreenCell =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly muted?: boolean | undefined;
      readonly mono?: boolean | undefined;
      readonly detail?: string | undefined;
      readonly tags?: readonly { readonly text: string; readonly tone: ScreenTone }[] | undefined;
    }
  | { readonly kind: 'link'; readonly text: string; readonly href: string }
  | { readonly kind: 'status'; readonly text: string; readonly tone: ScreenTone }
  | { readonly kind: 'time'; readonly at: string };

/** A state that takes a page's or a section's place: empty, filtered empty, failed or denied. */
export type ScreenState = {
  readonly kind: 'state';
  readonly figure: ScreenFigure;
  readonly title: string;
  readonly text: string;
  readonly action?: ScreenAction | undefined;
};

/** A page of a list; the pager links to `page` and `size` in the screen's query. */
export type ScreenPager = {
  readonly page: number;
  readonly size: 10 | 20 | 50;
  readonly total: number;
  /** What the rows are, such as `changes`. */
  readonly noun?: string | undefined;
};

/** One column of a table. */
export type ScreenColumn = {
  readonly label: string;
  readonly width?: number | undefined;
  readonly align?: 'start' | 'end' | undefined;
};

/** One row of a table, with the line that folds out under it. */
export type ScreenRow = {
  readonly cells: readonly ScreenCell[];
  readonly href?: string | undefined;
  readonly footer?: readonly ScreenCell[] | undefined;
};

/** A table: columns, rows of one height with an optional footer line, its pager and its empty state. */
export type ScreenTable = {
  readonly kind: 'table';
  readonly columns: readonly ScreenColumn[];
  readonly rows: readonly ScreenRow[];
  readonly pager?: ScreenPager | undefined;
  readonly empty: ScreenState;
};

/** Tabs that link within the screen, each with an optional count. */
export type ScreenTabs = {
  readonly kind: 'tabs';
  readonly items: readonly {
    readonly label: string;
    readonly href: string;
    readonly count?: number | undefined;
    readonly selected: boolean;
  }[];
};

/** One filter menu of a toolbar. */
export type ScreenFilter = {
  readonly name: string;
  readonly label: string;
  readonly value?: string | undefined;
  readonly options: readonly ScreenOption[];
};

/** A search box and filter menus over a list; each sets its name in the screen's query, and `clear` drops them all. */
export type ScreenToolbar = {
  readonly kind: 'toolbar';
  readonly search?:
    | { readonly name: string; readonly value: string; readonly placeholder: string }
    | undefined;
  readonly filters: readonly ScreenFilter[];
  readonly clear?: string | undefined;
};

/** One plain line above a list, such as a warning; never a box. */
export type ScreenNotice = {
  readonly kind: 'notice';
  readonly text: string;
  readonly tone: ScreenTone;
};

/** One text of a markdown block or an editor. */
export type ScreenText = { readonly label: string; readonly text: string };

/** Texts in markdown, as tabs when more than one, opened clamped with Show more when long, with their buttons. */
export type ScreenMarkdown = {
  readonly kind: 'markdown';
  readonly sets: readonly ScreenText[];
  readonly clamp?: number | undefined;
  readonly actions?: readonly ScreenAction[] | undefined;
  readonly caption?: string | undefined;
};

/** Texts a person edits in place and saves through one route: each set is sent under its name with the fixed input. */
export type ScreenEditor = {
  readonly kind: 'editor';
  readonly path: string;
  readonly input: ScreenInput;
  readonly sets: readonly (ScreenText & { readonly name: string })[];
  readonly cancel: string;
};

/** Two texts side by side, what was written first and what is shown now, with what the second adds marked. */
export type ScreenCompare = {
  readonly kind: 'compare';
  readonly before: ScreenText;
  readonly after: ScreenText;
};

/** A titled group of the rail: label and value rows, then its buttons. */
export type ScreenRailSection = {
  readonly title?: string | undefined;
  readonly rows: readonly { readonly label: string; readonly value: ScreenCell }[];
  readonly actions?: readonly ScreenAction[] | undefined;
};

/** The blocks a section may hold beside a rail. */
export type ScreenInner =
  | ScreenTabs
  | ScreenToolbar
  | ScreenNotice
  | ScreenTable
  | ScreenMarkdown
  | ScreenEditor
  | ScreenCompare
  | ScreenState;

/** A main column with a rail of details and buttons beside it, under it on a phone. */
export type ScreenSplit = {
  readonly kind: 'split';
  readonly main: readonly ScreenInner[];
  readonly rail: readonly ScreenRailSection[];
};

/** One block of a screen. */
export type ScreenBlock = ScreenInner | ScreenSplit;

/** What an extension screen shows: a header with its buttons and a way back, then blocks top to bottom. */
export type ScreenDocument = {
  readonly title: string;
  readonly meta?: string | undefined;
  readonly back?: { readonly label: string; readonly href: string } | undefined;
  readonly actions?: readonly ScreenAction[] | undefined;
  readonly blocks: readonly ScreenBlock[];
  readonly refresh?: number | undefined;
};

/** What a call's route answered: done, or refused with words a person reads. */
export type ScreenCallOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** What blocks and buttons need from the page: the query they merge into, the router and the route caller. */
export type ScreenContext = {
  /** The current query, without its `?`. */
  readonly query: string;
  readonly onNavigate: (href: string) => void;
  readonly onCall: (path: string, input: ScreenInput) => Promise<ScreenCallOutcome>;
};
