import { describe, expect, test } from 'bun:test';
import { askedOf } from '#web/library/rules/prompt';

const stuck = [
  "My change failed the same way twice in a row. These checks did not pass: root-tests (failed). Should I try one more round, or stop? Answer in Edgar's web app.",
  '',
  'The last lines of root-tests:',
  '```',
  'collect2: error: ld returned 1 exit status',
  'FAIL example.com/acme/workers [build failed]',
  '```',
  '',
  'The last lines of lint:',
  '```',
  'src/index.ts: 2 problems',
  '```',
].join('\n');

describe('askedOf', () => {
  test('asks the question line alone, explains the rest, and puts each log under its name', () => {
    expect(askedOf(stuck)).toEqual({
      text: 'Should I try one more round, or stop?',
      context: [
        {
          kind: 'prose',
          text: 'My change failed the same way twice in a row. These checks did not pass: root-tests (failed).',
        },
        {
          kind: 'code',
          label: 'The last lines of root-tests',
          lines:
            'collect2: error: ld returned 1 exit status\nFAIL example.com/acme/workers [build failed]',
        },
        { kind: 'code', label: 'The last lines of lint', lines: 'src/index.ts: 2 problems' },
      ],
    });
  });

  test("drops today's answer line and the ones stored questions still carry", () => {
    const asked =
      'My change failed the same way twice in a row. Should I try one more round, or stop?';
    expect([
      askedOf(`${asked} Reply on the card, or answer in EDGAR's web app.`),
      askedOf(`${asked} Reply on the card, or answer in Edgar's web app.`),
      askedOf(`${asked} Answer in Edgar's web app.`),
    ]).toEqual([
      {
        text: 'Should I try one more round, or stop?',
        context: [{ kind: 'prose', text: 'My change failed the same way twice in a row.' }],
      },
      {
        text: 'Should I try one more round, or stop?',
        context: [{ kind: 'prose', text: 'My change failed the same way twice in a row.' }],
      },
      {
        text: 'Should I try one more round, or stop?',
        context: [{ kind: 'prose', text: 'My change failed the same way twice in a row.' }],
      },
    ]);
  });

  test("drops the answer line Slack links to the run's page", () => {
    const asked = 'Should I try one more round, or stop?';
    expect(
      askedOf(
        `My change failed. ${asked} Reply on the card, or <https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412|answer in EDGAR's web app>.`,
      ),
    ).toEqual({ text: asked, context: [{ kind: 'prose', text: 'My change failed.' }] });
  });

  test('a question of one sentence has nothing more to explain', () => {
    expect(askedOf('Which export format?')).toEqual({ text: 'Which export format?', context: [] });
  });

  test('without a question mark the first sentence is asked and the others explain it', () => {
    expect(askedOf('Pick a database. The copy needs the sessions table.')).toEqual({
      text: 'Pick a database.',
      context: [{ kind: 'prose', text: 'The copy needs the sessions table.' }],
    });
  });

  test('a log with no line naming it is called Output, and a prompt that opens on a log still asks', () => {
    expect(askedOf('```\nexit 1\n```\nShould I stop?')).toEqual({
      text: 'How should this run go on?',
      context: [
        { kind: 'code', label: 'Output', lines: 'exit 1' },
        { kind: 'prose', text: 'Should I stop?' },
      ],
    });
  });
});
