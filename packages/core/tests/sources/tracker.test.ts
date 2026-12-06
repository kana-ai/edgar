import { describe, expect, test } from 'bun:test';
import {
  assigneeOf,
  cardIdOf,
  cardRequestOf,
  groupChange,
  incidentMarker,
  labelGroupOf,
  handBackAssignee,
  markedIncident,
  personAssignee,
} from '../../src/sources/tracker';

describe('assigneeOf', () => {
  test('reads Edgar, nobody, and a member by the email a person write names', () => {
    expect(assigneeOf('self')).toEqual({ kind: 'self' });
    expect(assigneeOf('none')).toEqual({ kind: 'nobody' });
    expect(assigneeOf(personAssignee('ana@acme.dev'))).toEqual({
      kind: 'person',
      email: 'ana@acme.dev',
    });
  });

  test('reads a hand back to Edgar that holds only while the card is with the member an EDGAR run handed it to', () => {
    expect(assigneeOf(handBackAssignee('ana@acme.dev'))).toEqual({
      kind: 'back',
      email: 'ana@acme.dev',
    });
    expect(assigneeOf('back:ana')).toBeUndefined();
  });

  test.each(['', 'ana@acme.dev', 'person:', 'person:ana', 'user:ana@acme.dev'])(
    'names nobody it can assign for %j',
    (desired) => {
      expect(assigneeOf(desired)).toBeUndefined();
    },
  );
});

describe('groupChange', () => {
  test('puts the one stage label on and takes every other stage label off, leaving labels outside the group', () => {
    const group = { on: ['edgar:stage:review'], off: [], prefix: 'edgar:stage:' };
    expect(groupChange(group, ['bug', 'edgar:stage:implement', 'edgar:working'])).toEqual({
      add: ['edgar:stage:review'],
      remove: ['edgar:stage:implement'],
    });
  });

  test('takes the named labels of the group off and keeps the one it wears', () => {
    const group = { on: ['edgar:needs-human'], off: ['edgar:working', 'edgar:needs-human'] };
    expect(groupChange(group, ['edgar:working', 'edgar:needs-human', 'p1'])).toEqual({
      add: [],
      remove: ['edgar:working'],
    });
  });

  test('changes nothing when the card already says the right thing', () => {
    const group = { on: [], off: ['edgar:working'], prefix: 'edgar:stage:' };
    expect(groupChange(group, ['bug'])).toEqual({ add: [], remove: [] });
  });
});

describe('labelGroupOf', () => {
  test('reads a group and refuses anything else', () => {
    expect(labelGroupOf('{"on":["a"],"off":["b"]}')).toEqual({ on: ['a'], off: ['b'] });
    expect(labelGroupOf('["a"]')).toBeUndefined();
    expect(labelGroupOf('{"on":["a"],"off":[],"extra":1}')).toBeUndefined();
    expect(labelGroupOf('not json')).toBeUndefined();
  });
});

describe('cardRequestOf', () => {
  test('reads a card under its own key, else the key it is given, and nothing from a value that is no card', () => {
    const card = { title: 'Timeouts', body: 'Seen.', labels: ['incident'], assign: false };
    expect(cardRequestOf(JSON.stringify(card), 'op-1')).toEqual({ ...card, key: 'op-1' });
    expect(cardRequestOf(JSON.stringify({ ...card, key: 'other' }), 'op-1')?.key).toBe('other');
    expect(cardRequestOf(JSON.stringify({ ...card, title: '' }), 'op-1')).toBeUndefined();
    expect(cardRequestOf(JSON.stringify({ ...card, extra: 1 }), 'op-1')).toBeUndefined();
    expect(cardRequestOf('not json', 'op-1')).toBeUndefined();
  });
});

describe('cardIdOf', () => {
  test('gives a card filed under a key one version 4 UUID, the same every time', () => {
    const id = cardIdOf('finding-1');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(cardIdOf('finding-1')).toBe(id);
    expect(cardIdOf('finding-2')).not.toBe(id);
  });
});

describe('markedIncident', () => {
  test('reads the fingerprint a body names by its marker, and none from a body without one', () => {
    expect(markedIncident(`Seen again.\n\n${incidentMarker('0123456789abcdef')}`)).toBe(
      '0123456789abcdef',
    );
    const quoted = `${incidentMarker('f'.repeat(16))}\n\n${incidentMarker('0123456789abcdef')}`;
    expect(markedIncident(quoted)).toBe('0123456789abcdef');
    expect(markedIncident('<!-- edgar:incident=not-hex -->')).toBeUndefined();
    expect(markedIncident('No marker.')).toBeUndefined();
  });
});
