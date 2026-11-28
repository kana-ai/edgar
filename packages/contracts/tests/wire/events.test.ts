import { describe, expect, it } from 'bun:test';
import { EventsQuery } from '../../src/wire/events';

describe('event feed query', () => {
  it('waits 25 seconds at most', () => {
    expect(EventsQuery.parse({ wait: '90' }).wait).toBe(25);
  });

  it('answers at once without a wait', () => {
    expect(EventsQuery.parse({}).wait).toBe(0);
  });

  it('refuses a cursor that is not a position', () => {
    expect(EventsQuery.safeParse({ after: 'abc' }).success).toBe(false);
  });
});
