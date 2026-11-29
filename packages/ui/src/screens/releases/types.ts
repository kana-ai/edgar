/** A card or a pull request as a note links it: its words, and the web page it opens, when it has one. */
export type ReleaseLink = { readonly label: string; readonly href?: string | undefined };

/** One card a release shipped, all plain text from outside: it is drawn as text, never as markup. */
export type ReleaseNoteRow = {
  readonly key: string;
  /** Why it changed: the card's title. */
  readonly why: string;
  readonly card: ReleaseLink;
  readonly pull: ReleaseLink;
  /** When the pull request was merged, e.g. "Yesterday 14:02". */
  readonly merged: string;
  /** What changed; left out when the run kept no plan. */
  readonly changed?: string | undefined;
  /** The risk and its reason, e.g. "Low risk: Only adds a button."; left out when the run kept no plan. */
  readonly impact?: string | undefined;
  /** It breaks existing use; breaking cards come first. */
  readonly breaking: boolean;
  /** What a user changes to move to it. */
  readonly migration?: string | undefined;
};

/** One commit seen running in an environment, with the cards it shipped. */
export type Release = {
  readonly key: string;
  readonly commit: { readonly short: string; readonly full: string };
  readonly environment: string;
  /** When it was first deployed, e.g. "09:44". */
  readonly deployed: string;
  /** "2 cards, 1 breaking". */
  readonly summary: string;
  readonly notes: readonly ReleaseNoteRow[];
};

/** A project's releases loaded so far, newest first. */
export type ReleasesData = { readonly releases: readonly Release[] };
