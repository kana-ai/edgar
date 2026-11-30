import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { AgentScreen } from '#ui/screens/agents/agent-screen';
import type { AgentPage, InstructionsEdit } from '#ui/screens/agents/index';
import {
  IMPLEMENTER_FAILING,
  MIGRATION_CHECKER_PAGE,
  REVIEWER,
  REVIEWER_EDIT,
  storyNav,
} from '#ui/screens/fixtures/index';

const draw = (agent: AgentPage, edit?: InstructionsEdit) =>
  render(
    <AgentScreen
      nav={storyNav()}
      waitingCount={0}
      accountName="Ada Park"
      access="admin"
      agent={agent}
      edit={edit}
      onRetire={() => ({ ok: true })}
      onMore={() => undefined}
      onOpenRuns={() => undefined}
      onOpenIntegrations={() => undefined}
    />,
  );

describe('AgentScreen without the handlers the server cannot serve', () => {
  test('an Admin sees no Edit instructions, and an open edit shows no editor or Save', () => {
    const { unmount } = draw(REVIEWER);
    expect(screen.queryByRole('button', { name: 'Edit instructions' })).toBeNull();
    unmount();
    draw(REVIEWER, REVIEWER_EDIT);
    expect(screen.queryByRole('textbox', { name: 'Reviewer instructions' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });

  test('a temporary agent offers no Keep as standing agent, and Retire stays', () => {
    draw(MIGRATION_CHECKER_PAGE);
    expect(screen.queryByRole('button', { name: 'Keep as standing agent' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retire' })).toBeInTheDocument();
  });

  test('a failing agent offers no retry, and Open Integrations stays', () => {
    draw(IMPLEMENTER_FAILING);
    expect(screen.queryByRole('button', { name: 'Retry 3 runs from Implement' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Integrations' })).toBeInTheDocument();
  });
});
