import { writePromptLimit } from '@edgar/core';
import { z } from 'zod';
import { ProjectFacts, reask, slotFacts } from '../shared/state';

/** The input a document.write run starts with: what the mount that started it asks the writer to write, which is that extension's own instruction, never a person's or a card's text, and the writer agent to ask, `writer` or a variant such as `writer-opus` that the workspace ships, when not the stage's own. */
export const DocumentInput = z.strictObject({
  prompt: z.string().trim().min(1).max(writePromptLimit),
  agent: z
    .string()
    .regex(/^writer(-[a-z0-9]+)*$/)
    .max(40)
    .exactOptional(),
});
/** The input a document.write run starts with. */
export type DocumentInput = z.infer<typeof DocumentInput>;

/** After the order was taken: the order and the project. */
export const Heard = z.strictObject({ input: DocumentInput, project: ProjectFacts, reask });

/** Ready to write: a read-only checkout of the default branch's head. */
export const Ready = Heard.extend({ slot: slotFacts });

/** What the run keeps once written: the writer's last reply, the document. */
export const Written = z.strictObject({ text: z.string() });

/**
 * The writer's prompt: what the checkout holds, then the order.
 * @param state The ready state.
 * @returns The prompt.
 */
export function writePrompt(state: z.infer<typeof Ready>): string {
  return [
    `The checkout holds ${state.project.repository} at the head of ${state.project.defaultBranch}. Read it as you need; change nothing.`,
    state.input.prompt,
    'Reply with the document alone, in markdown, with no note before or after it.',
  ].join('\n\n');
}
