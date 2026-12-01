import { describe, expect, test } from 'bun:test';
import { isZone, originOf, zoneOf } from '#web/library/api/configuration';

describe('originOf', () => {
  test('reads the http or https origin edgard answers on', () => {
    expect(originOf({ EDGAR_API_ORIGIN: 'http://127.0.0.1:7070' })).toBe('http://127.0.0.1:7070');
    expect(originOf({ EDGAR_API_ORIGIN: 'https://edgar.example.com' })).toBe(
      'https://edgar.example.com',
    );
  });

  test('a missing or non-web origin is a deploy mistake and throws', () => {
    expect(() => originOf({})).toThrow('EDGAR_API_ORIGIN');
    expect(() => originOf({ EDGAR_API_ORIGIN: 'file:///etc' })).toThrow('EDGAR_API_ORIGIN');
  });
});

describe('zoneOf', () => {
  test('reads the zone clocks are shown in, UTC when unset', () => {
    expect(zoneOf({ EDGAR_TIME_ZONE: 'Europe/Paris' })).toBe('Europe/Paris');
    expect(zoneOf({})).toBe('UTC');
  });

  test('an unknown zone is a deploy mistake and throws', () => {
    expect(() => zoneOf({ EDGAR_TIME_ZONE: 'Mars/Olympus' })).toThrow('EDGAR_TIME_ZONE');
  });
});

describe('isZone', () => {
  test('knows UTC and the runtime zones, and nothing else', () => {
    expect([isZone('UTC'), isZone('Asia/Tokyo'), isZone('Mars/Olympus'), isZone('')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
