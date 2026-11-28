import { describe, expect, test } from 'bun:test';
import { CloudEntry, logEntryOf } from '../../src/logs/entry';

const base = { insertId: 'abc123', timestamp: '2026-11-28T05:00:01.123456789Z' };

describe('logEntryOf', () => {
  test.each([
    [{ textPayload: 'boom' }, 'boom'],
    [{ jsonPayload: { message: 'from message', level: 'x' } }, 'from message'],
    [{ jsonPayload: { msg: 'from msg' } }, 'from msg'],
    [{ jsonPayload: { code: 7 } }, '{"code":7}'],
    [
      {
        protoPayload: {
          methodName: 'storage.objects.delete',
          resourceName: 'b/o',
          status: { message: 'PERMISSION_DENIED' },
        },
      },
      'storage.objects.delete b/o PERMISSION_DENIED',
    ],
    [{}, ''],
  ])('reads the text of %o as %p', (payload, text) => {
    expect(String(logEntryOf(CloudEntry.parse({ ...base, ...payload })).text)).toBe(text);
  });

  test.each([
    ['DEFAULT', 'debug'],
    ['DEBUG', 'debug'],
    ['INFO', 'info'],
    ['NOTICE', 'info'],
    ['WARNING', 'warning'],
    ['ERROR', 'error'],
    ['CRITICAL', 'critical'],
    ['ALERT', 'critical'],
    ['EMERGENCY', 'critical'],
    ['SOMETHING', 'info'],
  ] as const)('maps severity %s to %s', (severity, expected) => {
    expect(logEntryOf(CloudEntry.parse({ ...base, severity })).severity).toBe(expected);
  });

  test.each([
    [{ type: 'cloud_run_revision', labels: { service_name: 'checkout' } }, 'checkout'],
    [{ type: 'gae_app', labels: { module_id: 'default' } }, 'default'],
    [{ type: 'cloud_function', labels: { function_name: 'resize' } }, 'resize'],
    [{ type: 'k8s_container', labels: { container_name: 'payments' } }, 'payments'],
    [{ type: 'gce_instance', labels: { instance_id: '1' } }, 'gce_instance'],
  ])('names the service of %o as %p', (resource, service) => {
    expect(logEntryOf(CloudEntry.parse({ ...base, resource })).service).toBe(service);
  });

  test('keeps the time to the millisecond and the insert id as a label', () => {
    const entry = logEntryOf(CloudEntry.parse(base));
    expect(entry.timestamp).toBe('2026-11-28T05:00:01.123Z');
    expect(entry.labels['insertId']).toBe('abc123');
  });
});
