import { describe, expect, test } from 'bun:test';
import { planPrompt, triagePrompt } from '../../src/flows/prompts';
import { Seen, Triaged } from '../../src/flows/state';

const item = {
  upstreamId: 'acme/web#7',
  version: '1',
  authorId: 'member-1',
  title: 'The page is blank',
  body: 'Since this morning.',
  labels: [],
  url: 'https://example.com/acme/web/issues/7',
  state: 'open',
};

/**
 * Builds the seen and triaged states of a run, its item seen on a commit or not.
 * @param seenCommit The commit the item was seen on, if any.
 * @returns The states.
 */
function states(seenCommit?: string) {
  const seen = Seen.parse({
    input: { trust: 'team', item: seenCommit === undefined ? item : { ...item, seenCommit } },
    project: {
      mount: 'github',
      repository: 'acme/web',
      defaultBranch: 'main',
      checks: [],
      ci: 'none',
      configuration: {},
    },
  });
  return { seen, triaged: Triaged.parse({ ...seen, reason: 'A bug.', replan: null }) };
}

/**
 * Replaces the random boundary of each fence, so two prompts built from the same state compare equal.
 * @param prompt The prompt.
 * @returns The prompt with fixed boundaries.
 */
function steady(prompt: string): string {
  return prompt.replaceAll(/data-[0-9a-f]{32}/g, 'data-fence');
}

const pinned =
  "The code you read is commit abc1234, which was running when the problem was seen; the change itself will be made on the project's current branch, so a plan must name paths that still exist there.";

describe('the triage and plan prompts', () => {
  test('tell the agent it reads the commit the problem was seen on, and change nothing else', () => {
    const before = states();
    const after = states(`abc1234${'0'.repeat(33)}`);
    const pairs: readonly (readonly [string, string])[] = [
      [triagePrompt(after.seen), triagePrompt(before.seen)],
      [planPrompt(after.triaged), planPrompt(before.triaged)],
    ];
    for (const [prompt, earlier] of pairs) {
      expect(prompt).toContain(pinned);
      expect(steady(prompt.replace(`${pinned}\n\n`, ''))).toBe(steady(earlier));
    }
  });

  test('keep the prompt of a run with no seen commit free of it', () => {
    const { seen, triaged } = states();
    expect(triagePrompt(seen)).not.toContain('was running when the problem was seen');
    expect(planPrompt(triaged)).not.toContain('was running when the problem was seen');
  });
});
