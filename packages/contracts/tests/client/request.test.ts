import { describe, expect, it } from 'bun:test';
import { requestOf } from '../../src/client/request';

describe('request building', () => {
  it('puts path parameters in the path and the rest in the query for a read', () => {
    const request = requestOf('https://edgar.test', 'runsTranscript', {
      runId: '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1',
      cursor: '12',
    });
    expect(request.method).toBe('GET');
    expect(request.url).toBe(
      'https://edgar.test/v1/runs/0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1/transcript?cursor=12',
    );
    expect(request.body).toBeUndefined();
  });

  it('sends the rest as a JSON body for a write', () => {
    const request = requestOf('https://edgar.test', 'runsCancel', {
      runId: '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1',
      expectedVersion: 4,
    });
    expect(request.method).toBe('POST');
    expect(request.url).toBe(
      'https://edgar.test/v1/runs/0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1/cancellations',
    );
    expect(request.body).toBe('{"expectedVersion":4}');
  });

  it('sends a JSON body with the route method for a PATCH and a DELETE', () => {
    expect([
      requestOf('https://edgar.test', 'accountName', { name: 'Ada' }),
      requestOf('https://edgar.test', 'accountLeave', {}),
    ]).toEqual([
      { method: 'PATCH', url: 'https://edgar.test/v1/account', body: '{"name":"Ada"}' },
      { method: 'DELETE', url: 'https://edgar.test/v1/account/membership', body: '{}' },
    ]);
  });

  it('ignores a trailing slash on the origin', () => {
    const request = requestOf('https://edgar.test/', 'account', {});
    expect(request.url).toBe('https://edgar.test/v1/account');
  });

  it('drops many trailing slashes, and reads a long origin in linear time', () => {
    const started = performance.now();
    expect(requestOf(`https://edgar.test${'/'.repeat(100_000)}`, 'account', {}).url).toBe(
      'https://edgar.test/v1/account',
    );
    const slashes = `https://edgar.test/${'/'.repeat(100_000)}x`;
    expect(requestOf(slashes, 'account', {}).url).toBe(`${slashes}/v1/account`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('encodes a path parameter so it cannot leave its segment', () => {
    const request = requestOf('https://edgar.test', 'memoriesAccept', { memoryId: '../x' });
    expect(request.url).toBe('https://edgar.test/v1/memories/..%2Fx/acceptances');
  });
});
