import { describe, expect, test } from 'bun:test';
import { unofferedTools } from '../../src/sessions/desk';

describe('unofferedTools', () => {
  const agents = [
    { frontmatter: { name: 'planner', tools: ['fs.read', 'vendor__look'] } },
    { frontmatter: { name: 'reader', tools: ['vendor__look', 'gone__look'] } },
  ] as const;
  const modes = { feeder_team: ['fs.read', 'lost__look'], reviewer: ['vendor__look'] } as const;

  test('stops the start on each agent and mode that names a tool no mount offers', () => {
    const found = unofferedTools(agents, modes, [{ name: 'vendor__look' }]);
    expect(found.map((entry) => entry.code)).toEqual([
      'error_session_tool_unmounted',
      'error_session_tool_unmounted',
    ]);
    expect(found[0]?.message).toMatch(/agent reader .* gone__look/);
    expect(found[1]?.message).toMatch(/mode feeder_team .* lost__look/);
  });

  test("lets a workspace start that names EDGAR's own tools and offered ones", () => {
    const offered = ['vendor__look', 'gone__look', 'lost__look'].map((name) => ({ name }));
    expect(unofferedTools(agents, modes, offered)).toEqual([]);
  });
});
