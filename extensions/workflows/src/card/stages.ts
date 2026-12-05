import { pullReviewWorkflow } from '../pull/workflow';
import { cardWorkflow } from './catalog';

/** Each workflow's stages in plain words, by workflow name, in stage order from zero; the one place the server and the web read them from. */
const stageLabels: ReadonlyMap<string, readonly string[]> = new Map([
  [
    cardWorkflow,
    [
      'Triage',
      'Plan',
      'Checkout',
      'Implement',
      'Verify',
      'Review',
      'Pull request',
      'CI',
      'Merge and deploy',
    ],
  ],
  ['card.revise', ['Checkout', 'Revise', 'Check and push', 'Reply']],
  ['card.answer', ['Checkout', 'Answer']],
  ['window.file', ['Evidence', 'File']],
  ['window.investigate', ['Evidence', 'Investigate', 'File']],
  [
    pullReviewWorkflow,
    ['Checkout', 'Checkout', 'Checkout', 'Checkout', 'Verify', 'Review', 'Reply'],
  ],
]);

/**
 * Names a stage of a workflow in plain words.
 * @param workflow The workflow's name.
 * @param stage The zero-based stage.
 * @returns The stage's label, or undefined when the workflow declares none for it.
 */
export function stageLabel(workflow: string, stage: number): string | undefined {
  return stageLabels.get(workflow)?.[stage];
}
