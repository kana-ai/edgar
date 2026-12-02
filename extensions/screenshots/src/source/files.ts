import { programFiles } from './read' with { type: 'macro' };

/** The files of the program the sandbox runs. */
export const programSources: readonly { readonly name: string; readonly contents: string }[] =
  programFiles();
