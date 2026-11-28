import { describe, expect, test } from 'bun:test';
import { parseProposal } from '../../src/orchestrator/proposal';

const commit = { kind: 'commit', repository: 'example/web', sha: 'a'.repeat(40) };
const options = [
  { id: 'ship', label: 'Ship as is' },
  { id: 'stop', label: 'Stop' },
];

const valid = [
  { kind: 'advance', to: 'plan', reason: 'The card asks for work.', facts: [commit] },
  { kind: 'ask', question: 'Ship it?', options, recommended: 'ship' },
  { kind: 'delegate', agent: 'reviewer', message: 'Review the diff.', reply: 'review-verdict' },
  {
    kind: 'create_agent',
    spec: { name: 'helper', description: 'Helps.', instructions: 'Help.', tools: ['fs.read'] },
  },
  { kind: 'retire_agent', agent: 'helper' },
  { kind: 'capture', scope: 'project', title: 'Tests', body: 'Run bun test before a commit.' },
  { kind: 'finish', outcome: 'nothing', facts: [] },
] as const;

const invalid = [
  { name: 'an extra key', value: { kind: 'retire_agent', agent: 'helper', force: true } },
  { name: 'an unknown kind', value: { kind: 'merge' } },
  {
    name: 'an advance with no fact',
    value: { kind: 'advance', to: 'plan', reason: 'r', facts: [] },
  },
  {
    name: 'an ask with one option',
    value: { kind: 'ask', question: 'q', options: options.slice(0, 1), recommended: 'ship' },
  },
  {
    name: 'an ask with six options',
    value: {
      kind: 'ask',
      question: 'q',
      options: [...options, ...options, ...options],
      recommended: 'ship',
    },
  },
  {
    name: 'a recommendation outside the options',
    value: { kind: 'ask', question: 'q', options, recommended: 'wait' },
  },
  {
    name: 'a tool that does not exist',
    value: {
      kind: 'create_agent',
      spec: { name: 'h', description: 'd', instructions: 'i', tools: ['net'] },
    },
  },
] as const;

describe('parseProposal', () => {
  test.each(valid)('parses a $kind proposal', (value) => {
    expect(parseProposal(value)).toMatchObject({ ok: true, value: { kind: value.kind } });
  });

  test.each(invalid)('refuses $name', ({ value }) => {
    expect(parseProposal(value)).toMatchObject({
      ok: false,
      error: [{ code: 'error_proposal_invalid' }],
    });
  });
});
