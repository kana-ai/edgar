/** Where the pages of a copy come from: a folder of files, whose one page draws every address when it is single, a folder of built stories with the names of those to look at, or what serves them: a script of a package, or a line of the shell. */
export type Source =
  | {
      readonly kind: 'files';
      readonly root: string;
      readonly entries: readonly string[];
      readonly single: boolean;
    }
  | { readonly kind: 'stories'; readonly root: string; readonly stories: readonly string[] }
  | {
      readonly kind: 'server';
      readonly folder: string;
      readonly program: string;
      readonly script: string;
    };

/** The lines of the shell a project sets: one that makes its pages ready, in place of its install and its build, and one that serves them, in place of what the build made. */
export interface Lines {
  readonly prepare: string | null;
  readonly serve: string | null;
}

/** What a build made, that the copy has no such package, or the step that failed and the program it ran: the program is not there, the packages come from a private registry or were not installed, the build or the line that prepares failed, or nothing makes or serves a page. */
export type Built =
  | Source
  | { readonly kind: 'gone' }
  | {
      readonly kind: 'failed';
      readonly step: 'program' | 'registry' | 'install' | 'prepare' | 'build' | 'page';
      readonly program: string;
    };

/** What the program is asked to do: find the pages a change reaches, build them or the stories of some files, or look at them, from some pages first. */
export type Plan =
  | { readonly task: 'find'; readonly changed: readonly string[] }
  | {
      readonly task: 'build';
      readonly folder: string;
      readonly stories: readonly string[];
      readonly lines: Lines;
    }
  | {
      readonly task: 'look';
      readonly browser: string;
      readonly source: Source;
      readonly pages: readonly string[];
    };

/** What was found: a folder of pages to look at with the pages to start from, a folder that must be built first, a folder whose stories must be with their files, or nothing that draws a page. */
export type Found =
  | { readonly kind: 'site'; readonly root: string; readonly entries: readonly string[] }
  | { readonly kind: 'build'; readonly folder: string }
  | { readonly kind: 'stories'; readonly folder: string; readonly stories: readonly string[] }
  | { readonly kind: 'none' };

/** Why a page has no picture: its status is not 200, it asks for a sign-in, it shows nothing, it is a template no server filled, it took too long, the browser could not draw it, or its picture or text is too large. */
export type Withheld = 'status' | 'login' | 'blank' | 'template' | 'late' | 'failed' | 'large';

/** One page as it was seen: its path, the status it answered, its picture's file or why it has none, the files it asked for and did not get, and how many errors its scripts threw. */
export interface Seen {
  readonly path: string;
  readonly status: number;
  readonly picture: string | null;
  readonly withheld: Withheld | null;
  readonly lost: readonly string[];
  readonly errors: number;
}

/** What one look saw: the pages in the order they were walked, the text of each by path, whether pages were left out, and whether the project's own server answered, true for files. */
export interface Look {
  readonly pages: readonly Seen[];
  readonly texts: Readonly<Record<string, string>>;
  readonly full: boolean;
  readonly served: boolean;
}
