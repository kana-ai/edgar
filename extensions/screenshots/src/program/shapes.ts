/** What the program is asked to do: find the pages a change reaches, or look at them. */
export type Plan =
  | { readonly task: 'find'; readonly changed: readonly string[] }
  | {
      readonly task: 'look';
      readonly browser: string;
      readonly root: string;
      readonly entries: readonly string[];
    };

/** What was found: a folder of pages to look at with the pages to start from, a folder that must be built first, or nothing that draws a page. */
export type Found =
  | { readonly kind: 'site'; readonly root: string; readonly entries: readonly string[] }
  | { readonly kind: 'build'; readonly folder: string }
  | { readonly kind: 'none' };

/** Why a page has no picture: its status is not 200, it shows nothing, it is a template no server filled, it took too long, the browser could not draw it, or its picture or text is too large. */
export type Withheld = 'status' | 'blank' | 'template' | 'late' | 'failed' | 'large';

/** One page as it was seen: its path, the status it answered, its picture's file or why it has none, the files it asked for and did not get, and how many errors its scripts threw. */
export interface Seen {
  readonly path: string;
  readonly status: number;
  readonly picture: string | null;
  readonly withheld: Withheld | null;
  readonly lost: readonly string[];
  readonly errors: number;
}

/** What one look saw: the pages in the order they were walked, the text of each by path, and whether pages were left out. */
export interface Look {
  readonly pages: readonly Seen[];
  readonly texts: Readonly<Record<string, string>>;
  readonly full: boolean;
}
