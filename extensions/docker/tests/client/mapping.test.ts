import { describe, expect, test } from 'bun:test';
import { dockerFailure, unanswered } from '../../src/client/mapping';

const call = { operation: 'logs.read', target: 'api', socket: '/run/edgar/docker.sock' };

/**
 * Builds a socket error as Bun throws it.
 * @param code The system error code.
 * @returns The error.
 */
function socketError(code: string): Error {
  return Object.assign(new TypeError(`${code}: Was there a typo in the url or port?`), { code });
}

describe('dockerFailure', () => {
  test.each([
    [400, 'error_docker_invalid', 'permanent', 'refused'],
    [403, 'error_docker_denied', 'permanent', 'refused'],
    [500, 'error_docker_unavailable', 'temporary', 'bad_answer'],
    [502, 'error_docker_unavailable', 'temporary', 'bad_answer'],
    [503, 'error_docker_unavailable', 'temporary', 'bad_answer'],
    [504, 'error_docker_unavailable', 'temporary', 'sent_without_answer'],
  ])('maps status %p to %s, %s', (status, code, retry, progress) => {
    expect(dockerFailure(call, status, { status })).toMatchObject({
      code,
      retry,
      progress,
      vendorCode: String(status),
      provider: 'docker',
      operation: 'logs.read',
      target: 'api',
      cause: { status },
    });
  });

  test.each([301, 404, 409, 418])(
    'maps an unlisted status %p to unexpected and permanent',
    (status) => {
      expect(dockerFailure(call, status, undefined)).toMatchObject({
        code: 'error_docker_unexpected',
        kind: 'internal',
        retry: 'permanent',
      });
    },
  );
});

describe('unanswered', () => {
  test.each([
    ['ENOENT', 'error_docker_unavailable', 'temporary'],
    ['ECONNREFUSED', 'error_docker_unavailable', 'temporary'],
    ['EACCES', 'error_docker_socket_denied', 'permanent'],
  ])('maps a socket %s to %s, %s, never sent', (vendorCode, code, retry) => {
    expect(unanswered(call, socketError(vendorCode))).toMatchObject({
      code,
      retry,
      vendorCode,
      progress: 'not_sent',
    });
  });

  test('maps any other failure to unavailable and temporary, since every call only reads', () => {
    expect(unanswered(call, new DOMException('timed out', 'TimeoutError'))).toMatchObject({
      code: 'error_docker_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
      vendorCode: undefined,
    });
  });

  test('names the installer in the fix of a missing proxy', () => {
    expect(unanswered(call, socketError('ENOENT')).fix).toContain('edgar system install');
  });
});
