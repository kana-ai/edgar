import { describe, expect, test } from 'bun:test';
import { parseTomlFile } from '../../src/workspace/toml';
import {
  DEFAULT_REGISTRY_HOSTS,
  type LimitsSection,
  ProjectFile,
  quietMinutes,
  waitMinutes,
  WorkspaceFile,
} from '../../src/schema/files';

const project = '[project]\nname = "qa"\n[[repositories]]\nurl = "https://example.com/qa"\n';

describe('feeders in a project file', () => {
  test('default a feeder name to its mount, polling every minute, writing back nowhere', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        feeders: [
          {
            mount: 'cards',
            name: 'cards',
            poll_seconds: 60,
            workflow: 'card.to-pr',
            tracker: 'none',
          },
        ],
      },
    });
  });

  test('keep a name, a poll interval and a separate private tracker mount', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nname = "team-cards"\npoll_seconds = 300\nworkflow = "card.to-pr"\ntracker = "private-cards"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        feeders: [{ name: 'team-cards', poll_seconds: 300, tracker: 'private-cards' }],
      },
    });
  });

  test('trust only the authors of a feeder by default, and its incidents when it says team', () => {
    const plain = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n`;
    const own = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\ntrust = "team"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', plain, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ trust: 'authors' }] },
    });
    expect(parseTomlFile('projects/qa/edgar.toml', own, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ trust: 'team' }] },
    });
  });

  test('keep the author starts a feeder counts as the team', () => {
    const text = `${project}[[feeders]]\nmount = "reports"\nworkflow = "card.to-pr"\nteam_authors = ["user:"]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ trust: 'authors', team_authors: ['user:'] }] },
    });
  });

  test.each(['""', '"user"', '"17"', '":"', '"User:"', '"user:17"', '"logs:"', '"finding:"'])(
    'refuse %s as an author start',
    (start) => {
      const text = `${project}[[feeders]]\nmount = "reports"\nworkflow = "card.to-pr"\nteam_authors = [${start}]\n`;
      expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
        ok: false,
      });
    },
  );

  test('refuse any other trust', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\ntrust = "everyone"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({ ok: false });
  });

  test('keep the tracker states a feeder moves its cards to, by stage', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\nstatuses = { working = "In Progress", review = "In Review", waiting = "Waiting/Blocked", testing = "In Testing", done = "Done" }\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        feeders: [
          {
            statuses: {
              working: 'In Progress',
              review: 'In Review',
              waiting: 'Waiting/Blocked',
              testing: 'In Testing',
              done: 'Done',
            },
          },
        ],
      },
    });
  });

  test('refuse statuses with an unknown stage', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\nstatuses = { shipped = "Done" }\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({ ok: false });
  });

  test.each([
    ['an empty state name', 'statuses = { working = " " }'],
    ['a state name that is not text', 'statuses = { working = 1 }'],
  ])('refuse statuses with %s', (_case, line) => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n${line}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('keep how a feeder batches its findings, with the defaults filled', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\nbatch = {}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ batch: { max: 8, wait_minutes: 15 } }] },
    });
    const set = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\nbatch = { max = 3, wait_minutes = 1 }\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', set, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ batch: { max: 3, wait_minutes: 1 } }] },
    });
  });

  test.each([
    ['a batch of one card', 'batch = { max = 1 }'],
    ['a batch of more than 20 cards', 'batch = { max = 21 }'],
    ['no wait', 'batch = { wait_minutes = 0 }'],
    ['a wait over an hour', 'batch = { wait_minutes = 61 }'],
  ])('refuse %s', (_case, line) => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n${line}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('refuse an unknown batch key', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\nbatch = { size = 4 }\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_unknown_key' }],
    });
  });

  test('read a project with no feeders as an empty list', () => {
    expect(parseTomlFile('projects/qa/edgar.toml', project, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [] },
    });
  });

  test('refuse a poll interval below 10 seconds', () => {
    const text = `${project}[[feeders]]\nmount = "cards"\npoll_seconds = 5\nworkflow = "card.to-pr"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('keep how many days a feeder may read nothing, and leave it out when unset', () => {
    const plain = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\n`;
    const watched = `${plain}silent_after_days = 30\n`;
    const parsed = parseTomlFile('projects/qa/edgar.toml', plain, ProjectFile);
    expect(parsed.ok && parsed.value.feeders[0]?.silent_after_days).toBeUndefined();
    expect(parseTomlFile('projects/qa/edgar.toml', watched, ProjectFile)).toMatchObject({
      ok: true,
      value: { feeders: [{ silent_after_days: 30 }] },
    });
  });

  test('keep the notices a change to some paths adds to its announcement, and refuse one with no paths', () => {
    const notice = `${project}[[notices]]\npaths = ["web/**"]\ntext = "Frontend affected"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', notice, ProjectFile)).toMatchObject({
      ok: true,
      value: { notices: [{ paths: ['web/**'], text: 'Frontend affected' }] },
    });
    const empty = `${project}[[notices]]\npaths = []\ntext = "Frontend affected"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', empty, ProjectFile)).toMatchObject({
      ok: false,
    });
  });

  test('keep the label a feeder names its findings by, and refuse one that is not a short slug', () => {
    const plain = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\n`;
    expect(
      parseTomlFile('projects/qa/edgar.toml', `${plain}label = "prod-error"\n`, ProjectFile),
    ).toMatchObject({ ok: true, value: { feeders: [{ label: 'prod-error' }] } });
    expect(
      parseTomlFile('projects/qa/edgar.toml', `${plain}label = "Prod Error"\n`, ProjectFile),
    ).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });

  test('keep how many cards in a row that changed nothing pause a feeder, and leave it out when unset', () => {
    const plain = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\n`;
    const parsed = parseTomlFile('projects/qa/edgar.toml', plain, ProjectFile);
    expect(parsed.ok && parsed.value.feeders[0]?.pause_after_nothing).toBeUndefined();
    expect(
      parseTomlFile('projects/qa/edgar.toml', `${plain}pause_after_nothing = 5\n`, ProjectFile),
    ).toMatchObject({ ok: true, value: { feeders: [{ pause_after_nothing: 5 }] } });
  });

  test.each([
    ['0 cards', '0'],
    ['more than 50 cards', '51'],
    ['part of a card', '2.5'],
  ])('refuse a pause after %s', (_case, cards) => {
    const text = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\npause_after_nothing = ${cards}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test.each([
    ['0 days', '0'],
    ['more than a year', '366'],
    ['part of a day', '1.5'],
  ])('refuse a silence of %s', (_case, days) => {
    const text = `${project}[[feeders]]\nmount = "logs"\nworkflow = "card.to-pr"\nsilent_after_days = ${days}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test.each([
    ['a poll interval above a day', 'poll_seconds = 86401\nworkflow = "card.to-pr"\n'],
    ['a bad workflow name', 'workflow = "Card To PR"\n'],
    ['an unknown key', 'workflow = "card.to-pr"\nlabels = ["x"]\n'],
    ['no workflow', ''],
  ])('refuse a feeder with %s', (_case, keys) => {
    const text = `${project}[[feeders]]\nmount = "cards"\n${keys}`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({ ok: false });
  });

  test('refuse "none" as a feeder mount, since "none" means no tracker', () => {
    const text = `${project}[[feeders]]\nmount = "none"\nworkflow = "card.to-pr"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('refuse two feeders with one name', () => {
    const entry = '[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n';
    expect(
      parseTomlFile('projects/qa/edgar.toml', `${project}${entry}${entry}`, ProjectFile),
    ).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('github_id in [access]', () => {
  const grant = (id: string): string =>
    `[workspace]\nname = "team"\n[[access.grants]]\nemail = "a@example.com"\nrole = "operator"\n${id}`;

  test('keep a positive numeric GitHub id on a grant', () => {
    expect(parseTomlFile('edgar.toml', grant('github_id = 583231\n'), WorkspaceFile)).toMatchObject(
      {
        ok: true,
        value: { access: { grants: [{ email: 'a@example.com', github_id: 583231 }] } },
      },
    );
  });

  test.each([
    ['zero', 'github_id = 0\n'],
    ['a negative number', 'github_id = -4\n'],
    ['a fraction', 'github_id = 1.5\n'],
    ['a login', 'github_id = "octocat"\n'],
  ])('refuse %s as a GitHub id', (_case, id) => {
    expect(parseTomlFile('edgar.toml', grant(id), WorkspaceFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('one email per github_id in [access]', () => {
  const workspace = '[workspace]\nname = "team"\n';
  const grant = (email: string, extra: string): string =>
    `[[access.grants]]\nemail = "${email}"\nrole = "operator"\ngithub_id = 7\n${extra}`;

  test('refuse one GitHub id under two emails', () => {
    const text = `${workspace}${grant('a@example.com', '')}${grant('b@example.com', '')}`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('keep one GitHub id on the workspace and project grants of one email', () => {
    const text = `${workspace}${grant('a@example.com', '')}${grant('a@example.com', 'project = "web"\n')}`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({ ok: true });
  });
});

describe('[workers] in the workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('default to one worker process per CPU with one slot each', () => {
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { workers: { processes: 'auto', slots: 1 } },
    });
  });

  test('keep a fixed process count and more slots', () => {
    const text = `${workspace}[workers]\nprocesses = 4\nslots = 2\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { workers: { processes: 4, slots: 2 } },
    });
  });

  test.each([
    ['no processes', 'processes = 0\n'],
    ['too many processes', 'processes = 65\n'],
    ['a fraction of a process', 'processes = 1.5\n'],
    ['a word other than auto', 'processes = "all"\n'],
    ['no slots', 'slots = 0\n'],
    ['too many slots', 'slots = 17\n'],
  ])('refuse %s', (_case, keys) => {
    expect(
      parseTomlFile('edgar.toml', `${workspace}[workers]\n${keys}`, WorkspaceFile),
    ).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });

  test('refuse an unknown key', () => {
    const text = `${workspace}[workers]\nthreads = 2\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_unknown_key' }],
    });
  });
});

describe('[retention] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('keep finished runs 90 days and failed run slots 2 days when the section is absent', () => {
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { retention: { days: 90, slot_days: 2 } },
    });
  });

  test('keep failed run slots 2 days when only days is set', () => {
    expect(
      parseTomlFile('edgar.toml', `${workspace}[retention]\ndays = 30\n`, WorkspaceFile),
    ).toMatchObject({ ok: true, value: { retention: { days: 30, slot_days: 2 } } });
  });

  test.each([
    ['a custom number of days', 'days = 30', 30],
    ['the shortest retention', 'days = 1', 1],
    ['the longest retention', 'days = 3650', 3650],
    ['"forever"', 'days = "forever"', 'forever'],
  ])('keep %s', (_case, line, days) => {
    expect(
      parseTomlFile('edgar.toml', `${workspace}[retention]\n${line}\n`, WorkspaceFile),
    ).toMatchObject({ ok: true, value: { retention: { days } } });
  });

  test.each([
    ['one day', 'slot_days = 1', 1],
    ['ten years', 'slot_days = 3650', 3650],
  ])('keep failed run slots %s', (_case, line, slotDays) => {
    expect(
      parseTomlFile('edgar.toml', `${workspace}[retention]\n${line}\n`, WorkspaceFile),
    ).toMatchObject({ ok: true, value: { retention: { slot_days: slotDays } } });
  });

  test.each([
    ['zero days', 'days = 0', 'error_invalid_value'],
    ['more than ten years', 'days = 3651', 'error_invalid_value'],
    ['a fraction of a day', 'days = 1.5', 'error_invalid_value'],
    ['another word', 'days = "never"', 'error_invalid_value'],
    ['an unknown key', 'days = 30\nhours = 2', 'error_unknown_key'],
    ['zero slot days', 'slot_days = 0', 'error_invalid_value'],
    ['more than ten years of slot days', 'slot_days = 3651', 'error_invalid_value'],
    ['a fraction of a slot day', 'slot_days = 0.5', 'error_invalid_value'],
    ['slot days as a word', 'slot_days = "forever"', 'error_invalid_value'],
  ])('refuse %s with a fix', (_case, line, code) => {
    const parsed = parseTomlFile('edgar.toml', `${workspace}[retention]\n${line}\n`, WorkspaceFile);
    expect(parsed).toMatchObject({ ok: false, error: [{ code }] });
    expect(JSON.stringify(parsed)).toContain('retention');
  });
});

describe('[limits] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('apply the defaults when the section is absent', () => {
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: {
        limits: {
          max_attempts: 3,
          max_repairs: 3,
          ci_wait_minutes: 30,
          prs_per_hour: 10,
          prs_per_day: 40,
          triage_concurrency: 3,
          review_passes: 3,
          large_diff_lines: 200,
          min_free_disk_gb: 2,
        },
      },
    });
  });

  test('leave a chat answer uncapped unless the section caps it in dollars', () => {
    const absent = parseTomlFile('edgar.toml', workspace, WorkspaceFile);
    const text = `${workspace}[limits]\nchat_answer_usd = 0.5\n`;
    const set = parseTomlFile('edgar.toml', text, WorkspaceFile);
    expect([
      absent.ok && absent.value.limits.chat_answer_usd,
      set.ok && set.value.limits.chat_answer_usd,
    ]).toEqual([undefined, 0.5]);
  });

  test('leave a writing run to the chat cap unless the section caps it in dollars', () => {
    const absent = parseTomlFile('edgar.toml', workspace, WorkspaceFile);
    const text = `${workspace}[limits]\nwrite_usd = 50\n`;
    const set = parseTomlFile('edgar.toml', text, WorkspaceFile);
    expect([
      absent.ok && absent.value.limits.write_usd,
      set.ok && set.value.limits.write_usd,
    ]).toEqual([undefined, 50]);
  });

  test('leave the day and the month uncapped unless the section caps them in dollars', () => {
    const absent = parseTomlFile('edgar.toml', workspace, WorkspaceFile);
    const text = `${workspace}[limits]\ndaily_usd = 25\nmonthly_usd = 400.5\nrun_usd = 25\n`;
    const set = parseTomlFile('edgar.toml', text, WorkspaceFile);
    const caps = (limits: LimitsSection) => [limits.daily_usd, limits.monthly_usd, limits.run_usd];
    expect([absent.ok && caps(absent.value.limits), set.ok && caps(set.value.limits)]).toEqual([
      [undefined, undefined, undefined],
      [25, 400.5, 25],
    ]);
  });

  test('take a run cap without a daily cap', () => {
    const parsed = parseTomlFile(
      'edgar.toml',
      `${workspace}[limits]\nrun_usd = 900\n`,
      WorkspaceFile,
    );
    expect(parsed.ok && parsed.value.limits.run_usd).toBe(900);
  });

  test('keep a set limit and default the rest', () => {
    const text = `${workspace}[limits]\nprs_per_hour = 2\n`;
    const parsed = parseTomlFile('edgar.toml', text, WorkspaceFile);
    expect(parsed.ok && parsed.value.limits).toEqual({
      max_attempts: 3,
      max_repairs: 3,
      ci_wait_minutes: 30,
      prs_per_hour: 2,
      prs_per_day: 40,
      triage_concurrency: 3,
      review_passes: 3,
      large_diff_lines: 200,
      min_free_disk_gb: 2,
    });
  });

  test('turn the large-change notice off with large_diff_lines = 0', () => {
    const text = `${workspace}[limits]\nlarge_diff_lines = 0\n`;
    const parsed = parseTomlFile('edgar.toml', text, WorkspaceFile);
    expect(parsed.ok && parsed.value.limits.large_diff_lines).toBe(0);
  });

  test.each([
    ['zero', 'max_attempts = 0', 'error_invalid_value'],
    ['a fraction', 'ci_wait_minutes = 1.5', 'error_invalid_value'],
    ['a value over the ceiling', 'review_passes = 21', 'error_invalid_value'],
    ['an unknown key', 'max_cost = 12', 'error_unknown_key'],
    ['a chat answer cap of zero', 'chat_answer_usd = 0', 'error_invalid_value'],
    ['a chat answer cap over the ceiling', 'chat_answer_usd = 1001', 'error_invalid_value'],
    ['a writing cap of zero', 'write_usd = 0', 'error_invalid_value'],
    ['a writing cap over the ceiling', 'write_usd = 1001', 'error_invalid_value'],
    ['a negative large_diff_lines', 'large_diff_lines = -1', 'error_invalid_value'],
    ['a large_diff_lines over the ceiling', 'large_diff_lines = 100001', 'error_invalid_value'],
    ['a daily cap of zero', 'daily_usd = 0', 'error_invalid_value'],
    ['a daily cap over the ceiling', 'daily_usd = 1000001', 'error_invalid_value'],
    ['a daily cap in words', 'daily_usd = "ten"', 'error_invalid_value'],
    ['a negative monthly cap', 'monthly_usd = -5', 'error_invalid_value'],
    ['a monthly cap over the ceiling', 'monthly_usd = 1000001', 'error_invalid_value'],
    ['a run cap of zero', 'run_usd = 0', 'error_invalid_value'],
    ['a run cap over the daily cap', 'daily_usd = 150\nrun_usd = 400', 'error_invalid_value'],
    ['a negative disk floor', 'min_free_disk_gb = -1', 'error_invalid_value'],
    ['a disk floor over the ceiling', 'min_free_disk_gb = 10001', 'error_invalid_value'],
  ])('refuse %s with a fix', (_case, line, code) => {
    const parsed = parseTomlFile('edgar.toml', `${workspace}[limits]\n${line}\n`, WorkspaceFile);
    expect(parsed).toMatchObject({ ok: false, error: [{ code }] });
    expect(JSON.stringify(parsed)).toContain('limits');
  });
});

describe('[reminders] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('leave reminders unset when the section is absent, and off with every default when it is empty', () => {
    const absent = parseTomlFile('edgar.toml', workspace, WorkspaceFile);
    const empty = parseTomlFile('edgar.toml', `${workspace}[reminders]\n`, WorkspaceFile);
    expect([absent.ok && absent.value.reminders, empty.ok && empty.value.reminders]).toEqual([
      undefined,
      { enabled: false, first_after: '1h', every: '4h', quiet: 'off' },
    ]);
  });

  test('keep the waits and quiet hours as written', () => {
    const text = `${workspace}[reminders]\nenabled = true\nfirst_after = "30m"\nevery = "168h"\nquiet = "20:00-08:00"\n`;
    const parsed = parseTomlFile('edgar.toml', text, WorkspaceFile);
    expect(parsed.ok && parsed.value.reminders).toEqual({
      enabled: true,
      first_after: '30m',
      every: '168h',
      quiet: '20:00-08:00',
    });
  });

  test('read waits in minutes and quiet hours as minutes after midnight', () => {
    expect([waitMinutes('30m'), waitMinutes('4h'), waitMinutes('4 h'), waitMinutes('0m')]).toEqual([
      30,
      240,
      undefined,
      undefined,
    ]);
    expect([
      quietMinutes('20:00-08:00'),
      quietMinutes('09:30-17:00'),
      quietMinutes('08:00-08:00'),
      quietMinutes('off'),
    ]).toEqual([{ from: 1200, to: 480 }, { from: 570, to: 1020 }, undefined, undefined]);
  });

  test.each([
    ['enabled as a word', 'enabled = "yes"'],
    ['a first reminder in days', 'first_after = "1d"'],
    ['a first reminder under 5 minutes', 'first_after = "4m"'],
    ['a first reminder over a day', 'first_after = "25h"'],
    ['an interval under 15 minutes', 'every = "10m"'],
    ['an interval over a week', 'every = "169h"'],
    ['an interval as a number', 'every = 60'],
    ['quiet hours with no end', 'quiet = "20:00"'],
    ['quiet hours past 23:59', 'quiet = "20:00-24:00"'],
    ['quiet hours of no length', 'quiet = "08:00-08:00"'],
  ])('refuse %s with a fix', (_case, line) => {
    const parsed = parseTomlFile('edgar.toml', `${workspace}[reminders]\n${line}\n`, WorkspaceFile);
    expect(parsed).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
    expect(JSON.stringify(parsed)).toContain('reminders');
  });

  test('refuse an unknown key', () => {
    const parsed = parseTomlFile(
      'edgar.toml',
      `${workspace}[reminders]\nemail = true\n`,
      WorkspaceFile,
    );
    expect(parsed).toMatchObject({ ok: false, error: [{ code: 'error_unknown_key' }] });
  });
});

describe('[checks] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('leave the scripts folder unset when the section is absent', () => {
    const parsed = parseTomlFile('edgar.toml', workspace, WorkspaceFile);
    expect(parsed.ok && parsed.value.checks).toBeUndefined();
  });

  test('keep a scripts folder relative to the workspace root', () => {
    const text = `${workspace}[checks]\nscripts = "bin"\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { checks: { scripts: 'bin' } },
    });
  });

  test.each([
    ['a folder outside the workspace', 'scripts = "../x"', 'error_invalid_value'],
    ['a folder that climbs out midway', 'scripts = "bin/../../x"', 'error_invalid_value'],
    ['an absolute folder', 'scripts = "/abs"', 'error_invalid_value'],
    ['the workspace root itself', 'scripts = "."', 'error_invalid_value'],
    ['an empty folder name', 'scripts = ""', 'error_invalid_value'],
    ['an unknown key', 'tools = "bin"', 'error_unknown_key'],
  ])('refuse %s with a fix', (_case, line, code) => {
    const parsed = parseTomlFile('edgar.toml', `${workspace}[checks]\n${line}\n`, WorkspaceFile);
    expect(parsed).toMatchObject({ ok: false, error: [{ code }] });
    expect(JSON.stringify(parsed)).toContain('checks');
  });
});

describe('checks in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('read a project with no checks as an empty list', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { checks: [] },
    });
  });

  test('keep each check with its name and command', () => {
    const text = `${project}[[checks]]\nname = "unit-tests"\nrun = "bun test"\n[[checks]]\nname = "lint"\nrun = "bunx oxlint"\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        checks: [
          { name: 'unit-tests', run: 'bun test' },
          { name: 'lint', run: 'bunx oxlint' },
        ],
      },
    });
  });

  test('keep whether a check is required, its timeout, its path globs and its folder', () => {
    const text = `${project}[[checks]]\nname = "web"\nrun = "bun test"\nrequired = false\ntimeout_seconds = 600\npaths = ["web/**"]\ncwd = "web"\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        checks: [
          {
            name: 'web',
            run: 'bun test',
            required: false,
            timeout_seconds: 600,
            paths: ['web/**'],
            cwd: 'web',
          },
        ],
      },
    });
  });

  test.each([
    ['a name that is not a slug', 'name = "Unit Tests"\nrun = "bun test"\n'],
    ['a timeout above two hours', 'name = "test"\nrun = "bun test"\ntimeout_seconds = 7201\n'],
    ['a timeout of 0', 'name = "test"\nrun = "bun test"\ntimeout_seconds = 0\n'],
    ['a folder above the repository', 'name = "test"\nrun = "bun test"\ncwd = "../other"\n'],
    ['a folder that climbs out midway', 'name = "test"\nrun = "bun test"\ncwd = "web/../../x"\n'],
    ['an absolute folder', 'name = "test"\nrun = "bun test"\ncwd = "/etc"\n'],
    ['a folder with a quote', 'name = "test"\nrun = "bun test"\ncwd = "web\x27s"\n'],
    ['an empty path glob', 'name = "test"\nrun = "bun test"\npaths = [""]\n'],
    ['a name above 40 characters', `name = "${'a'.repeat(41)}"\nrun = "bun test"\n`],
    ['an empty command', 'name = "test"\nrun = ""\n'],
    ['a command above 500 characters', `name = "test"\nrun = "${'a'.repeat(501)}"\n`],
    ['a NUL in the command', 'name = "test"\nrun = "bun test\\u0000"\n'],
    ['an unknown key', 'name = "test"\nrun = "bun test"\ntimeout = 60\n'],
    ['no command', 'name = "test"\n'],
  ])('refuse a check with %s', (_case, keys) => {
    expect(parseTomlFile(path, `${project}[[checks]]\n${keys}`, ProjectFile)).toMatchObject({
      ok: false,
    });
  });

  test('refuse two checks with one name, saying how to fix it', () => {
    const entry = '[[checks]]\nname = "test"\nrun = "bun test"\n';
    const parsed = parseTomlFile(path, `${project}${entry}${entry}`, ProjectFile);
    expect(parsed).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
    expect(JSON.stringify(parsed)).toContain('rename or remove');
  });

  test('refuse more than 20 checks', () => {
    const entries = Array.from(
      { length: 21 },
      (_entry, index) => `[[checks]]\nname = "check-${index}"\nrun = "true"\n`,
    ).join('');
    expect(parseTomlFile(path, `${project}${entries}`, ProjectFile)).toMatchObject({
      ok: false,
    });
  });
});

describe('setup steps in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('read a project with no setup steps as an empty list', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { setup: [] },
    });
  });

  test('keep each setup step with its name and command, apart from the checks', () => {
    const text = `${project}[[setup]]\nname = "lancedb"\nrun = "make build-rust"\n[[checks]]\nname = "unit"\nrun = "go test ./..."\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        setup: [{ name: 'lancedb', run: 'make build-rust' }],
        checks: [{ name: 'unit', run: 'go test ./...' }],
      },
    });
  });

  test.each([
    ['a name that is not a slug', 'name = "Native Libs"\nrun = "make"\n'],
    ['an empty command', 'name = "native"\nrun = ""\n'],
    ['a command above 500 characters', `name = "native"\nrun = "${'a'.repeat(501)}"\n`],
    ['an unknown key', 'name = "native"\nrun = "make"\nseconds = 60\n'],
  ])('refuse a setup step with %s', (_case, keys) => {
    expect(parseTomlFile(path, `${project}[[setup]]\n${keys}`, ProjectFile)).toMatchObject({
      ok: false,
    });
  });

  test('keep what a setup step writes, how long it may run and its folder, and leave writes unset when the file does', () => {
    const text = `${project}[[setup]]\nname = "install"\nrun = "yarn install"\nwrites = "checkout"\ntimeout_seconds = 900\ncwd = "web"\n[[setup]]\nname = "native"\nrun = "make"\n`;
    const parsed = parseTomlFile(path, text, ProjectFile);
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        setup: [
          { name: 'install', writes: 'checkout', timeout_seconds: 900, cwd: 'web' },
          { name: 'native' },
        ],
      },
    });
    expect(parsed.ok && parsed.value.setup[1]?.writes).toBeUndefined();
  });

  test.each([
    ['a place to write it does not know', 'writes = "home"'],
    ['no time to run', 'timeout_seconds = 0'],
    ['more than two hours', 'timeout_seconds = 7201'],
    ['a folder outside the repository', 'cwd = "../x"'],
  ])('refuse a setup step with %s', (_case, key) => {
    const text = `${project}[[setup]]\nname = "native"\nrun = "make"\n${key}\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({ ok: false });
  });

  test('refuse two setup steps with one name, and more than 10', () => {
    const entry = '[[setup]]\nname = "native"\nrun = "make"\n';
    const twice = parseTomlFile(path, `${project}${entry}${entry}`, ProjectFile);
    expect(JSON.stringify(twice)).toContain('give each setup step its own name');
    const entries = Array.from(
      { length: 11 },
      (_entry, index) => `[[setup]]\nname = "step-${index}"\nrun = "true"\n`,
    ).join('');
    expect(parseTomlFile(path, `${project}${entries}`, ProjectFile)).toMatchObject({ ok: false });
  });
});

describe('[sandbox] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test("a workspace file without [sandbox] yields today's registries", () => {
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { sandbox: { registry_hosts: [...DEFAULT_REGISTRY_HOSTS] } },
    });
  });

  test('a list of registries replaces the defaults', () => {
    const text = `${workspace}[sandbox]\nregistry_hosts = ["packages.example.com"]\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { sandbox: { registry_hosts: ['packages.example.com'] } },
    });
  });

  test.each([
    ['a scheme', '"https://registry.npmjs.org"'],
    ['a path', '"registry.npmjs.org/simple"'],
    ['a port', '"registry.npmjs.org:443"'],
    ['a wildcard', '"*.npmjs.org"'],
    ['one label only', '"localhost"'],
    ['the same host twice', '"pypi.org", "pypi.org"'],
  ])('refuse a registry host with %s', (_case, hosts) => {
    const text = `${workspace}[sandbox]\nregistry_hosts = [${hosts}]\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({ ok: false });
  });

  test('refuse more than 50 registry hosts', () => {
    const hosts = Array.from({ length: 51 }, (_host, index) => `"r${index}.example.com"`).join(
      ', ',
    );
    const text = `${workspace}[sandbox]\nregistry_hosts = [${hosts}]\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({ ok: false });
  });
});

describe('[agents] in a workspace file', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('forces no skills when the section is absent', () => {
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { agents: { skills: [], skills_on_demand: false } },
    });
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).not.toHaveProperty(
      'value.agents.tool_output_cap',
    );
  });

  test('keeps the switches for skills on demand and for the tool output cap', () => {
    const text = `${workspace}[agents]\nskills_on_demand = true\ntool_output_cap = 20000\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { agents: { skills_on_demand: true, tool_output_cap: 20_000 } },
    });
  });

  test('keeps the skills every agent loads', () => {
    const text = `${workspace}[agents]\nskills = ["standards", "edgar-security"]\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { agents: { skills: ['standards', 'edgar-security'] } },
    });
  });

  test.each([
    ['a skill name with capitals', 'skills = ["Standards"]'],
    ['a tool output cap below 1000', 'tool_output_cap = 999'],
    ['a tool output cap above 150000', 'tool_output_cap = 150001'],
    ['a text for skills on demand', 'skills_on_demand = "yes"'],
    [
      'more than 32 skills',
      `skills = [${Array.from({ length: 33 }, (_value, index) => `"s${index}"`).join(', ')}]`,
    ],
  ])('refuse %s', (_case, line) => {
    expect(
      parseTomlFile('edgar.toml', `${workspace}[agents]\n${line}\n`, WorkspaceFile),
    ).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });
});

describe('ci on a repository', () => {
  test('expects CI unless the repository turns it off', () => {
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nci = false\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        repositories: [
          { url: 'https://example.com/qa', ci: true },
          { url: 'https://example.com/qb', ci: false },
        ],
      },
    });
  });
});

describe('the forge and sign-off of a repository', () => {
  test('names no forge and signs off nothing unless the repository says so', () => {
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nforge = "github-public"\nsign_off = true\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        repositories: [
          { url: 'https://example.com/qa', sign_off: false },
          { url: 'https://example.com/qb', forge: 'github-public', sign_off: true },
        ],
      },
    });
  });

  test('labels no pull request unless the repository names its labels', () => {
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nlabels = ["agent-authored", "needs-review"]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        repositories: [
          { url: 'https://example.com/qa', labels: [] },
          { url: 'https://example.com/qb', labels: ['agent-authored', 'needs-review'] },
        ],
      },
    });
  });

  test.each([
    [
      'more than 10 labels',
      `[${Array.from({ length: 11 }, (_, index) => `"l${index}"`).join(', ')}]`,
    ],
    ['a label over 50 characters', `["${'a'.repeat(51)}"]`],
    ['an empty label', '[""]'],
  ])('refuses %s', (_case, labels) => {
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nlabels = ${labels}\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('accepts 10 labels of 50 characters', () => {
    const labels = Array.from({ length: 10 }, (_, index) => `"${String(index).padEnd(50, 'a')}"`);
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nlabels = [${labels.join(', ')}]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile).ok).toBe(true);
  });

  test('refuses a forge that is not a mount id', () => {
    const text = `${project}[[repositories]]\nurl = "https://example.com/qb"\nforge = "Not A Mount"\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile).ok).toBe(false);
  });
});

describe('[[investigate]] in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('defaults to no schedule', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { investigate: [] },
    });
  });

  test('keeps a schedule with its log source, tracker and interval', () => {
    const text = `${project}[[investigate]]\nsource = "docker"\ntracker = "linear"\nevery_minutes = 30\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        investigate: [{ source: 'docker', tracker: 'linear', every_minutes: 30, agent: true }],
      },
    });
  });

  test.each([
    ['an interval under 5 minutes', 'every_minutes = 4', 'investigate at most every 5 minutes'],
    ['an interval over a day', 'every_minutes = 1441', 'investigate at least once a day'],
    ['an unknown key', 'every_minutes = 30\nfilter = "x"', 'unknown key'],
  ])('refuses %s, saying how to fix it', (_case, line, words) => {
    const text = `${project}[[investigate]]\nsource = "docker"\ntracker = "linear"\n${line}\n`;
    const parsed = parseTomlFile(path, text, ProjectFile);
    expect(parsed).toMatchObject({ ok: false });
    expect(JSON.stringify(parsed)).toContain(words);
  });

  test('takes agent = false only when the first repository is private', () => {
    const entry =
      '[[investigate]]\nsource = "docker"\ntracker = "linear"\nevery_minutes = 30\nagent = false\n';
    const refused = parseTomlFile(path, `${project}${entry}`, ProjectFile);
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toContain('set private = true on the first repository');
    expect(parseTomlFile(path, `${project}private = true\n${entry}`, ProjectFile)).toMatchObject({
      ok: true,
      value: { investigate: [{ agent: false }] },
    });
  });

  test('refuses two schedules on one source', () => {
    const entry = '[[investigate]]\nsource = "docker"\ntracker = "linear"\nevery_minutes = 30\n';
    const parsed = parseTomlFile(path, `${project}${entry}${entry}`, ProjectFile);
    expect(JSON.stringify(parsed)).toContain('give each [[investigate]] entry its own source');
  });
});

describe('[releases] in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('is absent unless the project names it, and fills in production and 14 days', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({ ok: true });
    const parsed = parseTomlFile(path, project, ProjectFile);
    expect(parsed.ok && parsed.value.releases).toBeUndefined();
    const text = `${project}[releases]\nmount = "ledger"\nservice = "web"\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        releases: { mount: 'ledger', service: 'web', environment: 'production', wait_days: 14 },
      },
    });
  });

  test.each([
    ['no wait', 'wait_days = 0', 'wait at least 1 day'],
    ['a wait past 28 days', 'wait_days = 29', 'wait at most 28 days'],
    ['no service', 'service = ""', 'name the service'],
    ['an unknown key', 'fleets = []', 'unknown key'],
  ])('refuses %s, saying how to fix it', (_case, line, words) => {
    const service = line.startsWith('service') ? '' : 'service = "web"\n';
    const text = `${project}[releases]\nmount = "ledger"\n${service}${line}\n`;
    const parsed = parseTomlFile(path, text, ProjectFile);
    expect(parsed).toMatchObject({ ok: false });
    expect(JSON.stringify(parsed)).toContain(words);
  });
});

describe('[slot_environment] in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('is absent unless the project names it, and keeps the mount it names', () => {
    const parsed = parseTomlFile(path, project, ProjectFile);
    expect(parsed.ok && parsed.value.slot_environment).toBeUndefined();
    const text = `${project}[slot_environment]\nmount = "acme-stack"\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: { slot_environment: { mount: 'acme-stack' } },
    });
  });

  test('refuses a table with no mount or an unknown key', () => {
    const bare = parseTomlFile(path, `${project}[slot_environment]\n`, ProjectFile);
    const extra = `${project}[slot_environment]\nmount = "acme-stack"\npool = 4\n`;
    expect(bare).toMatchObject({ ok: false });
    expect(JSON.stringify(parseTomlFile(path, extra, ProjectFile))).toContain('unknown key');
  });
});

describe('[stack] in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('defaults a pool of 1, a stride of 1000, five minutes to turn healthy and no needs, and keeps the template', () => {
    const text = `${project}[stack]\n[stack.environment]\nAPI_URL = "http://127.0.0.1:{port:3000}"\nNAME = "acme-{slot}"\n`;
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        stack: {
          pool: 1,
          stride: 1000,
          health_timeout_seconds: 300,
          environment: { API_URL: 'http://127.0.0.1:{port:3000}', NAME: 'acme-{slot}' },
          needs: { disk_gb: 0, memory_gb: 0 },
        },
      },
    });
  });

  test('refuses another placeholder, a single quote, a reserved or lowercase name, and a pool above 16', () => {
    const refused = [
      '[stack.environment]\nAPI = "{host}"\n',
      '[stack.environment]\nAPI = "it\'s"\n',
      '[stack.environment]\nCOMPOSE_FILE = "other.yaml"\n',
      '[stack.environment]\nEDGAR_STACK_SLOT = "1"\n',
      '[stack.environment]\napi = "1"\n',
      'pool = 17\n',
    ];
    for (const body of refused)
      expect(parseTomlFile(path, `${project}[stack]\n${body}`, ProjectFile)).toMatchObject({
        ok: false,
        error: [{ code: 'error_invalid_value' }],
      });
  });

  test('takes no screenshots by default, and keeps each one with / as its default path', () => {
    const plain = `${project}[stack]\n`;
    const listed = `${project}[stack]\n[stack.environment]\nWEB_PORT = "{port:3000}"\n[[stack.screenshots]]\nname = "home"\nport_variable = "WEB_PORT"\n[[stack.screenshots]]\nname = "settings-dark"\nport_variable = "WEB_PORT"\npath = "/settings?theme=dark"\n`;
    expect(parseTomlFile(path, plain, ProjectFile)).toMatchObject({
      ok: true,
      value: { stack: { screenshots: [] } },
    });
    expect(parseTomlFile(path, listed, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        stack: {
          screenshots: [
            { name: 'home', port_variable: 'WEB_PORT', path: '/' },
            { name: 'settings-dark', port_variable: 'WEB_PORT', path: '/settings?theme=dark' },
          ],
        },
      },
    });
  });

  test('keeps the path globs a screenshot is taken for, and refuses an empty list or a glob outside the checkout', () => {
    const shot = (paths: string) =>
      `${project}[stack]\n[stack.environment]\nWEB_PORT = "{port:3000}"\n[[stack.screenshots]]\nname = "home"\nport_variable = "WEB_PORT"\npaths = ${paths}\n`;
    expect(parseTomlFile(path, shot('["web/**", "*.css"]'), ProjectFile)).toMatchObject({
      ok: true,
      value: { stack: { screenshots: [{ name: 'home', paths: ['web/**', '*.css'] }] } },
    });
    for (const paths of ['[]', '["../web/**"]'])
      expect(parseTomlFile(path, shot(paths), ProjectFile)).toMatchObject({
        ok: false,
        error: [{ code: 'error_invalid_value' }],
      });
  });

  test('refuses a screenshot of a port the stack does not own, a name twice, a path off loopback, and more than 10', () => {
    const shot = (name: string, variable: string, page: string) =>
      `[[stack.screenshots]]\nname = "${name}"\nport_variable = "${variable}"\npath = "${page}"\n`;
    const environment =
      '[stack.environment]\nWEB_PORT = "{port:3000}"\nWEB_URL = "http://127.0.0.1:{port:3000}"\n';
    const refused = [
      shot('home', 'API_PORT', '/'),
      shot('home', 'WEB_URL', '/'),
      shot('home', 'WEB_PORT', '/') + shot('home', 'WEB_PORT', '/about'),
      shot('home', 'WEB_PORT', 'http://example.com/'),
      shot('home', 'WEB_PORT', '//example.com@x'),
      shot('home', 'WEB_PORT', '/a b'),
      shot('Home', 'WEB_PORT', '/'),
      shot('../home', 'WEB_PORT', '/'),
      Array.from({ length: 11 }, (_unused, index) => shot(`page-${index}`, 'WEB_PORT', '/')).join(
        '',
      ),
    ];
    for (const body of refused)
      expect(
        parseTomlFile(path, `${project}[stack]\n${environment}${body}`, ProjectFile),
      ).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });

  test('refuses a project with both [stack] and [slot_environment]', () => {
    const both = `${project}[stack]\n[slot_environment]\nmount = "acme-stack"\n`;
    expect(parseTomlFile(path, both, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('routing', () => {
  test('gives a project no aliases by default and keeps the ones it lists', () => {
    const listed = `${project}[routing]\naliases = ["backend", "svc:api"]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', project, ProjectFile)).toMatchObject({
      ok: true,
      value: { routing: { aliases: [] } },
    });
    expect(parseTomlFile('projects/qa/edgar.toml', listed, ProjectFile)).toMatchObject({
      ok: true,
      value: { routing: { aliases: ['backend', 'svc:api'] } },
    });
  });

  test('refuses an empty alias and an unknown routing key', () => {
    const empty = `${project}[routing]\naliases = [" "]\n`;
    const unknown = '[workspace]\nname = "acme"\n[routing]\ndefault = "qa"\n';
    expect(parseTomlFile('projects/qa/edgar.toml', empty, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
    expect(parseTomlFile('edgar.toml', unknown, WorkspaceFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_unknown_key' }],
    });
  });
});

describe('[workflows] knobs', () => {
  const workspace = '[workspace]\nname = "team"\n';
  const knobs = '[workflows."card.to-pr"]\nreview_growth_ratio = 2\nreview_extra_files = 4\n';

  test('keep the knobs edgar.toml and a project file set, by workflow, and none unless set', () => {
    const value = {
      workflows: { 'card.to-pr': { review_growth_ratio: 2, review_extra_files: 4 } },
    };
    expect(parseTomlFile('edgar.toml', workspace + knobs, WorkspaceFile)).toMatchObject({
      ok: true,
      value,
    });
    expect(parseTomlFile('projects/qa/edgar.toml', project + knobs, ProjectFile)).toMatchObject({
      ok: true,
      value,
    });
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { workflows: {} },
    });
  });

  test.each([
    ['a workflow name that is not one', '[workflows."Card To PR"]\nreview_extra_files = 4\n'],
    ['a knob that is a list', '[workflows."card.to-pr"]\nreview_extra_files = [4]\n'],
  ])('refuse %s', (_name, text) => {
    expect(parseTomlFile('edgar.toml', workspace + text, WorkspaceFile)).toMatchObject({
      ok: false,
    });
  });
});

describe('[modes]', () => {
  const workspace = '[workspace]\nname = "team"\n';

  test('keep the tools each mode lists, and no mode unless set', () => {
    const text = `${workspace}[modes]\nreviewer = ["fs.read", "shell.readonly"]\ntriage = ["fs.read"]\n`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { modes: { reviewer: ['fs.read', 'shell.readonly'], triage: ['fs.read'] } },
    });
    expect(parseTomlFile('edgar.toml', workspace, WorkspaceFile)).toMatchObject({
      ok: true,
      value: { modes: {} },
    });
  });

  test('take as many tools as a mode of several mounts lists', () => {
    const names = Array.from({ length: 64 }, (_, index) => `vendor__look_${index}`);
    const list = names.map((name) => `"${name}"`).join(', ');
    expect(
      parseTomlFile('edgar.toml', `${workspace}[modes]\nfeeder_team = [${list}]\n`, WorkspaceFile),
    ).toMatchObject({ ok: true, value: { modes: { feeder_team: names } } });
  });

  test('take the longest name a mounted tool may have', () => {
    const name = `${'m'.repeat(63)}__${'t'.repeat(48)}`;
    expect(
      parseTomlFile(
        'edgar.toml',
        `${workspace}[modes]\nfeeder_team = ["${name}"]\n`,
        WorkspaceFile,
      ),
    ).toMatchObject({ ok: true, value: { modes: { feeder_team: [name] } } });
  });

  test.each([
    ['a mode name that is not one', '[modes]\n"Triage Mode" = ["fs.read"]\n'],
    ['a tool list that is a text', '[modes]\ntriage = "fs.read"\n'],
  ])('refuse %s', (_name, text) => {
    expect(parseTomlFile('edgar.toml', workspace + text, WorkspaceFile)).toMatchObject({
      ok: false,
    });
  });
});

describe('stages in a project file', () => {
  test('keep the timeout a stage names, 240 minutes for a stage that names none, and no stage unless named', () => {
    const text = `${project}[stages.implement]\ntimeout_minutes = 90\n[stages.review]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: { stages: { implement: { timeout_minutes: 90 }, review: { timeout_minutes: 240 } } },
    });
    expect(parseTomlFile('projects/qa/edgar.toml', project, ProjectFile)).toMatchObject({
      ok: true,
      value: { stages: {} },
    });
  });

  test('keep the agent, approval and enabled a stage names, and run it with no approval otherwise', () => {
    const text = `${project}[stages.review]\nagent = "careful-reviewer"\napproval = "before"\nenabled = false\n[stages.vet]\n`;
    expect(parseTomlFile('projects/qa/edgar.toml', text, ProjectFile)).toMatchObject({
      ok: true,
      value: {
        stages: {
          review: { agent: 'careful-reviewer', approval: 'before', enabled: false },
          vet: { approval: 'none', enabled: true },
        },
      },
    });
  });

  test.each([
    '[stages.review]\napproval = "after"\n',
    '[stages.review]\nagent = "Reviewer"\n',
    '[stages.review]\nenabled = "no"\n',
    '[stages.implement]\ntimeout_minutes = 0\n',
    '[stages.implement]\ntimeout_minutes = 241\n',
    '[stages.implement]\ntimeout_minutes = 1.5\n',
    '[stages.implement]\nminutes = 30\n',
    '[stages.Implement]\ntimeout_minutes = 30\n',
  ])('refuse the stage %p', (stage) => {
    expect(
      parseTomlFile('projects/qa/edgar.toml', `${project}${stage}`, ProjectFile),
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('protected paths in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  /**
   * Puts a `protected` line under the project's [project] table.
   * @param line The line.
   * @returns The project file.
   */
  function protecting(line: string): string {
    return project.replace('[project]\n', `[project]\n${line}\n`);
  }

  test('protects nothing unless the project lists paths', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { protected: [] } },
    });
  });

  test('keeps each glob the project lists', () => {
    const text = protecting('protected = ["certs/**", "include/generated.h", "*.override.toml"]');
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { protected: ['certs/**', 'include/generated.h', '*.override.toml'] } },
    });
  });

  test.each([
    ['an absolute path', 'protected = ["/etc/certs/**"]'],
    ['a path that leaves the repository', 'protected = ["../other/**"]'],
    ['a parent folder in the middle', 'protected = ["certs/../../x"]'],
    ['an empty glob', 'protected = [""]'],
    ['a glob above 200 characters', `protected = ["${'a'.repeat(201)}"]`],
    [
      'more than 50 globs',
      `protected = [${Array.from({ length: 51 }, (_, index) => `"p${index}"`).join(', ')}]`,
    ],
  ])('refuses %s', (_case, line) => {
    expect(parseTomlFile(path, protecting(line), ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('keeps each never_edit glob apart from the protected ones, and none by default', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { never_edit: [] } },
    });
    const text = protecting('protected = ["docs/**"]\nnever_edit = ["certs/**"]');
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { protected: ['docs/**'], never_edit: ['certs/**'] } },
    });
  });

  test.each([
    ['a path that leaves the repository', 'never_edit = ["../other/**"]'],
    [
      'more than 50 globs',
      `never_edit = [${Array.from({ length: 51 }, (_, index) => `"p${index}"`).join(', ')}]`,
    ],
  ])('refuses a never_edit list with %s', (_case, line) => {
    expect(parseTomlFile(path, protecting(line), ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('bug labels in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('treats a card labelled bug as a bug unless the project names its own labels', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { bug_labels: ['bug'] } },
    });
    const text = project.replace('[project]\n', '[project]\nbug_labels = ["bug", "regression"]\n');
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: true,
      value: { project: { bug_labels: ['bug', 'regression'] } },
    });
  });

  test.each([
    ['no label', 'bug_labels = []'],
    ['an empty label', 'bug_labels = [""]'],
  ])('refuses %s', (_case, line) => {
    const text = project.replace('[project]\n', `[project]\n${line}\n`);
    expect(parseTomlFile(path, text, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('[approvals] in a project file', () => {
  const path = 'projects/qa/edgar.toml';

  test('adds no gate unless the project lists one, and keeps the ones it lists', () => {
    expect(parseTomlFile(path, project, ProjectFile)).toMatchObject({
      ok: true,
      value: { approvals: { add: [] } },
    });
    expect(
      parseTomlFile(
        path,
        `${project}\n[approvals]\nadd = ["open_pr", "push_branch"]\n`,
        ProjectFile,
      ),
    ).toMatchObject({ ok: true, value: { approvals: { add: ['open_pr', 'push_branch'] } } });
  });

  test.each([
    ['a gate only a person holds anyway', 'add = ["merge_default_branch"]'],
    ['an unknown gate', 'add = ["deploy"]'],
  ])('refuses %s', (_case, line) => {
    expect(parseTomlFile(path, `${project}\n[approvals]\n${line}\n`, ProjectFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});

describe('title in [workspace]', () => {
  const parse = (title: string) =>
    WorkspaceFile.safeParse({ workspace: { name: 'acme', title } }).data?.workspace.title;

  test('keep a trimmed title and refuse an empty, long or control-character one', () => {
    expect([
      parse(' Acme Robotics '),
      parse(' '),
      parse('a'.repeat(61)),
      parse('Acme\nRobotics'),
    ]).toEqual(['Acme Robotics', undefined, undefined, undefined]);
  });
});

describe('the settings of extensions in a project file', () => {
  /**
   * Parses a project file with one table of settings.
   * @param table The table's name.
   * @param line Its one line.
   * @returns What the file says.
   */
  function settingsOf(table: string, line: string) {
    const text = `${project}[extensions.${table}]\n${line}\n`;
    return parseTomlFile('projects/qa/edgar.toml', text, ProjectFile);
  }

  test('are kept by mount, and are none when left out', () => {
    expect(settingsOf('shots-2', 'pages = ["/a"]')).toMatchObject({
      ok: true,
      value: { extensions: { 'shots-2': { pages: ['/a'] } } },
    });
    expect(parseTomlFile('projects/qa/edgar.toml', project, ProjectFile)).toMatchObject({
      ok: true,
      value: { extensions: {} },
    });
  });

  test('are refused under a name that is no mount id, with a key that is no setting, or with a table inside', () => {
    for (const [table, line] of [
      ['Shots', 'a = 1'],
      ['shots', 'Some-Key = 1'],
      ['shots', 'a = { b = 1 }'],
    ] as const)
      expect(settingsOf(table, line)).toMatchObject({
        ok: false,
        error: [{ code: 'error_invalid_value' }],
      });
  });
});
