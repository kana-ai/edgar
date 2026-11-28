import { describe, expect, it } from 'bun:test';
import { matchRoute } from '../../src/http/match';

describe('route matching', () => {
  it('finds a route and its path parameters', () => {
    expect(matchRoute('GET', '/v1/runs/abc/timeline')).toEqual({
      name: 'runsTimeline',
      params: { runId: 'abc' },
    });
  });

  it('decodes a parameter once', () => {
    expect(matchRoute('GET', '/v1/runs/a%2Fb')?.params).toEqual({ runId: 'a/b' });
  });

  it('tells two routes on one path apart by method', () => {
    expect(matchRoute('GET', '/v1/memories')?.name).toBe('memoriesSearch');
    expect(matchRoute('POST', '/v1/memories')?.name).toBe('memoriesCapture');
  });

  it('finds nothing for an unknown path or method', () => {
    expect(matchRoute('GET', '/v1/nothing')).toBeUndefined();
    expect(matchRoute('DELETE', '/v1/runs')).toBeUndefined();
    expect(matchRoute('GET', '/v1/runs/%E0%A4%A')).toBeUndefined();
  });
});
