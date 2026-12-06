import { describe, expect, test } from 'bun:test';
import { untrusted, upstreamId, type FeedItem } from '@edgar/core';
import { cleanedOf, itemInput } from '../../src/feeds/items';

/**
 * Builds an item a feeder read, with the given title.
 * @param title The title as the feeder gave it.
 * @returns The item.
 */
function itemTitled(title: string): FeedItem {
  return {
    upstreamId: upstreamId.parse('item-1'),
    version: '2026-01-01T00:00:00Z',
    author: { id: 'acme-scanner', email: undefined },
    title: untrusted(title),
    body: untrusted('The body.'),
    labels: [],
    url: 'https://scanner.example.com/findings/41',
    state: 'open',
  };
}

describe('cleanedOf titles', () => {
  test('replaces a JSON object title by its message and keeps the original in the body', () => {
    const raw = '{"code":7,"message":"Disk is almost full"}';
    const item = cleanedOf(itemTitled(raw));
    expect(item.title).toBe('Disk is almost full');
    expect(item.body).toBe(`${raw}\n\nThe body.`);
  });

  test('takes the first of title, summary, message and name', () => {
    expect(cleanedOf(itemTitled('{"name":"n","summary":"s"}')).title).toBe('s');
    expect(cleanedOf(itemTitled('{"name":"n","title":"t","message":"m"}')).title).toBe('t');
    expect(cleanedOf(itemTitled('{"name":"n"}')).title).toBe('n');
  });

  test('cuts the compact text of a JSON array at a word within 80 characters', () => {
    const raw = JSON.stringify(Array.from({ length: 30 }, (_, index) => `entry ${index}`));
    const title = cleanedOf(itemTitled(raw)).title;
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.startsWith('["entry 0","entry 1"')).toBe(true);
  });

  test('keeps a short object with no named string field as its compact text', () => {
    expect(cleanedOf(itemTitled('{ "code": 7 }')).title).toBe('{"code":7}');
  });

  test('keeps invalid JSON, a bracketed bug title and a plain title as they are', () => {
    for (const title of ['{"message": "cut off', '[Bug] Export fails', 'Plain title']) {
      const item = cleanedOf(itemTitled(title));
      expect(item.title).toBe(title);
      expect(item.body).toBe('The body.');
    }
  });
});

describe('cleanedOf and itemInput fix versions', () => {
  test("keeps a fix version only for one of the item's fix targets, and the run carries it", () => {
    const item = cleanedOf({
      ...itemTitled('Upgrade minimatch'),
      targets: ['acme/web|npm|minimatch'],
      fixVersions: { 'acme/web|npm|minimatch': ' 3.1.2 ', 'acme/web|npm|tar': '6.2.1' },
    });
    expect(item.fixVersions).toEqual({ 'acme/web|npm|minimatch': '3.1.2' });
    expect(itemInput(item).fixVersions).toEqual({ 'acme/web|npm|minimatch': '3.1.2' });
  });

  test('keeps none for an item with no fix target, and the run carries none', () => {
    const item = cleanedOf({
      ...itemTitled('Upgrade minimatch'),
      fixVersions: { 'acme/web|npm|minimatch': '3.1.2' },
    });
    expect(item.fixVersions).toBeUndefined();
    expect('fixVersions' in itemInput(item)).toBe(false);
  });
});
