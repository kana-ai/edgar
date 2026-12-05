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

  test.each([
    [{ type: 'cloud_run_revision', labels: { location: 'europe-west1' } }, 'europe-west1'],
    [
      { type: 'k8s_container', labels: { namespace_name: 'production', location: 'europe-west1' } },
      'production',
    ],
    [{ type: 'gce_instance', labels: { instance_id: '1' } }, undefined],
    [undefined, undefined],
  ])('names the environment of %o as %p', (resource, environment) => {
    expect(logEntryOf(CloudEntry.parse({ ...base, resource })).environment).toBe(environment);
  });

  test.each([
    [
      { 'commit-sha': '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c' },
      '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c',
    ],
    [
      { 'k8s-pod/commit-sha': '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c' },
      '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c',
    ],
    [{ 'commit-sha': '3f2a9c1' }, undefined],
    [{ 'commit-sha': '3F2A9C1E5B7D4086A1C2E3F4B5A69788796A5B4C' }, undefined],
    [{ revision: '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c' }, undefined],
    [undefined, undefined],
  ])('reads the commit of the labels %o as %p', (labels, commit) => {
    expect(logEntryOf(CloudEntry.parse({ ...base, labels })).commit).toBe(commit);
  });

  test.each([
    ['a short id', { textPayload: 'cache flush failed | git: 3f2a9c1' }, '3f2a9c1'],
    ['an upper case id', { textPayload: 'git: 3F2A9C1' }, '3f2a9c1'],
    ['a full id', { jsonPayload: { message: `git: ${'d'.repeat(40)}` } }, 'd'.repeat(40)],
    ['an id shorter than 7', { textPayload: 'git: 3f2a9' }, undefined],
    ['no id', { textPayload: 'cache flush failed' }, undefined],
  ])('reads %s from the text with the commit pattern', (_name, payload, commit) => {
    const entry = CloudEntry.parse({ ...base, ...payload });
    expect(logEntryOf(entry, /git: ([0-9A-Fa-f]+)/u).commit).toBe(commit);
  });

  test('takes the commit label over the text, and reads no text without a pattern', () => {
    const label = '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c';
    const entry = CloudEntry.parse({
      ...base,
      textPayload: 'git: 3f2a9c1',
      labels: { 'commit-sha': label },
    });
    expect(logEntryOf(entry, /git: ([0-9a-f]+)/u).commit).toBe(label);
    expect(logEntryOf(CloudEntry.parse({ ...base, textPayload: 'git: 3f2a9c1' })).commit).toBe(
      undefined,
    );
  });

  test('keeps the time to the millisecond and the insert id as a label', () => {
    const entry = logEntryOf(CloudEntry.parse(base));
    expect(entry.timestamp).toBe('2026-11-28T05:00:01.123Z');
    expect(entry.labels['insertId']).toBe('abc123');
  });
});
