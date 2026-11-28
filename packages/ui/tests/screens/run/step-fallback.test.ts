import { describe, expect, test } from 'bun:test';
import { AUDIT_RUN, STEP_REQUESTS } from '#ui/screens/fixtures/index';
import { detailOf } from '#ui/screens/run/step-fallback';

describe('detailOf', () => {
  test('adds the model requests of a step that loaded them, and none to the others', () => {
    const page = { ...AUDIT_RUN, requests: { 'review-1': STEP_REQUESTS } };
    expect(detailOf(page, 'review-1')?.requests).toBe(STEP_REQUESTS);
    const stage = page.stages[0]?.id;
    expect(stage === undefined ? undefined : detailOf(page, stage)?.requests).toBeUndefined();
    expect(detailOf(page, undefined)).toBeUndefined();
  });

  test('adds the blocks a step loaded after its own, and none to the others', () => {
    const well = {
      kind: 'well',
      label: 'unit output',
      lines: [{ text: 'FAIL' }],
      copy: true,
    } as const;
    const page = { ...AUDIT_RUN, blocks: { 'review-1': [well] } };
    expect(detailOf(page, 'review-1')?.blocks.at(-1)).toBe(well);
    const stage = page.stages[0]?.id;
    expect(stage === undefined ? undefined : detailOf(page, stage)?.blocks).not.toContain(well);
  });
});
