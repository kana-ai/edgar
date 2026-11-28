/** Where one step of a save stands. */
export type SaveMark = 'todo' | 'go' | 'done' | 'fail' | 'skip';

export type SaveStep = {
  readonly label: string;
  readonly mark: SaveMark;
  /** The short right-hand note: "passed", "10:14:02", "7 of 11", "not run". */
  readonly note?: string | undefined;
};

/** One line of CLI output; a refusal is red, a comment muted. */
export type CommandLine = { readonly text: string; readonly tone?: 'muted' | 'bad' | undefined };
