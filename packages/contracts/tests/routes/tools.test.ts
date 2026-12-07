import { describe, expect, it } from 'bun:test';
import { routes } from '../../src/routes/table';
import { routeOfTool, toolListings } from '../../src/routes/tools';

describe('tool listings', () => {
  it('lists one tool per route with an mcp entry, each with an object input schema', () => {
    const expected = Object.values(routes).filter((route) => route.mcp !== false).length;
    expect(toolListings).toHaveLength(expected);
    for (const tool of toolListings) expect(tool.inputSchema['type']).toBe('object');
  });

  it('marks reads read-only and maps a tool back to its route', () => {
    expect(toolListings.find((tool) => tool.name === 'runs_list')?.annotations.readOnlyHint).toBe(
      true,
    );
    expect(toolListings.find((tool) => tool.name === 'runs_cancel')?.annotations.readOnlyHint).toBe(
      false,
    );
    expect(toolListings.find((tool) => tool.name === 'logs_query')?.annotations.readOnlyHint).toBe(
      true,
    );
    expect(routeOfTool('runs_list')).toBe('runsList');
    expect(routeOfTool('logs_query')).toBe('logsQuery');
    expect(routeOfTool('nothing')).toBeUndefined();
  });
});
