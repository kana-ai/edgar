import type { ErrorCatalog } from '@edgar/core';

/** Every failure the doctor reports on its own, by code. */
export const errors = {
  error_environment_variable_invalid: {
    kind: 'invalid',
    description: '#{variable} from #{source} is not valid.',
    fix: 'Change #{variable}: #{reason}.',
  },
  error_environment_file_shared: {
    kind: 'invalid',
    description:
      'The workspace .env file has mode #{mode}, so other users of this machine can read it.',
    fix: 'Run chmod 600 .env in the workspace folder.',
  },
  error_environment_file_unreadable: {
    kind: 'unavailable',
    description: 'Cannot read the workspace .env file: #{reason}',
    fix: 'Make .env readable by the user that runs Edgar.',
  },
  error_environment_unread: {
    kind: 'invalid',
    description: 'The workspace .env file sets #{variables}, which nothing reads.',
    fix: 'Remove them or fix their spelling; to give a mount its own name, map it with { environment: { ... } } in edgar.config.ts.',
  },
  error_database_application_url_unset: {
    kind: 'invalid',
    description: '#{variable} is not set, so the server has no database role of its own.',
    fix: 'Give the edgar_application role a login and set #{variable} to its URL; the owner URL is only for migrations.',
  },
  error_database_application_url_owner: {
    kind: 'invalid',
    description:
      '#{variable} signs in as the same role as #{owner}, so the application grants never apply.',
    fix: 'Set #{variable} to the URL of the edgar_application role, never the owner.',
  },
  error_database_url_unset: {
    kind: 'invalid',
    description: '#{variable} is not set.',
    fix: 'Copy .env.example to .env in the workspace and set #{variable} to the ParadeDB URL.',
  },
  error_access_admits_everyone: {
    kind: 'invalid',
    description:
      'google-iap is mounted with no domains while [access] makes every signed-in person an Admin.',
    fix: 'Set googleIap({ domains: [...] }) in edgar.config.ts, or set [access] default_role to viewer or none in edgar.toml.',
  },
  error_access_host_exposed: {
    kind: 'invalid',
    description:
      'EDGAR_HOST is #{host}, not a loopback address, so edgard also answers on that network.',
    fix: 'Keep it only if the IAP load balancer reaches edgard there; a request that skips the load balancer is refused with 401.',
  },
  error_connection_budget_exceeded: {
    kind: 'invalid',
    description:
      'The workers and the API may open #{budget} database connections, but the server allows #{allowed} to ordinary roles.',
    fix: 'Lower [workers] processes or slots in edgar.toml, or raise max_connections above #{max} on the database server.',
  },
  error_connection_limits_unreadable: {
    kind: 'internal',
    description: 'The database answered SHOW max_connections with something that is not a count.',
    fix: 'Check that the database is Postgres; run SHOW max_connections in psql.',
  },
  error_check_scripts_missing: {
    kind: 'invalid',
    description:
      'edgar.toml sets [checks] scripts = "#{folder}", but the workspace has no real folder there, so every check would fail to start.',
    fix: 'Create the folder #{folder} in the workspace with the scripts the checks call, replace a link with the folder itself, or remove [checks] scripts from edgar.toml.',
  },
  error_project_checks_missing: {
    kind: 'invalid',
    description:
      'Project #{project} has repositories but no [[checks]], so its pull requests open with no test run first.',
    fix: 'Add a [[checks]] entry with a name and a run command to projects/#{project}/edgar.toml.',
  },
  error_project_checks_path_bound: {
    kind: 'invalid',
    description:
      'Every [[checks]] entry of project #{project} sets paths, so a change outside those paths runs no check and is never proved.',
    fix: 'Add a [[checks]] entry with no paths to projects/#{project}/edgar.toml, such as the build, lint and tests a developer runs on every change.',
  },
  error_project_installs_nothing: {
    kind: 'invalid',
    description:
      'Project #{project} has no [[setup]] step and no check that installs, so its checks may run without the dependencies they need.',
    fix: 'If the checks of #{project} need dependencies installed first, add a [[setup]] step to projects/#{project}/edgar.toml that installs them, such as yarn install --immutable.',
  },
  error_project_unverifiable: {
    kind: 'invalid',
    description:
      'Project #{project} has CI turned off and no [[checks]], so nothing tests the pull requests its runs open, and each one says so under Open before merge.',
    fix: 'Add a [[checks]] entry to projects/#{project}/edgar.toml, or turn its repository CI back on.',
  },
  error_runtime_binary_unrunnable: {
    kind: 'unavailable',
    description: '#{command} did not run with PATH=#{path}: #{reason}',
    fix: 'Install #{binary} in a folder of EDGAR_SESSION_PATH, or add the folder that holds it to EDGAR_SESSION_PATH.',
  },
  error_runtime_version_too_old: {
    kind: 'unavailable',
    description:
      '#{binary} on PATH=#{path} is version #{found}; #{runtime} needs #{minimum} or later.',
    fix: 'Install #{binary} #{minimum} or later in a folder of EDGAR_SESSION_PATH, ahead of any older copy.',
  },
  error_session_launcher_missing: {
    kind: 'unavailable',
    description: 'The session launcher #{path} cannot be run: #{reason}',
    fix: 'Install it as the self-hosting guide shows: sudo install -m 755 -o root -g root packages/runtime/host/edgar-session-run #{path}.',
  },
  error_chat_replies_off: {
    kind: 'invalid',
    description:
      'Chat replies are off: the #{mount} mount does not listen with the variables it has, so Edgar cannot hear answers in chat.',
    fix: 'Set the variables the #{mount} mount needs to listen, as its extension guide says.',
  },
  error_notifier_topics_retired: {
    kind: 'invalid',
    description:
      'The #{mount} mount lists #{topics}, which it no longer sends: chat channels or one person get them.',
    fix: 'Remove #{topics} from the options of the #{mount} mount.',
  },
  error_notifier_channel_unset: {
    kind: 'invalid',
    description:
      'The #{mount} mount sets no #{option} channel, so the notices for it fail with error_slack_channel_unset and reach nobody.',
    fix: 'Set #{option} in the options of the #{mount} mount to a channel id.',
  },
  error_notifier_no_chat: {
    kind: 'invalid',
    description:
      'No chat notifier is mounted, so questions, ready pull requests and their threads reach nobody.',
    fix: 'Mount a chat extension with its requests and questions channels.',
  },
  error_stack_helper_missing: {
    kind: 'unavailable',
    description: 'The dev stack helper #{path} cannot be run: #{reason}',
    fix: 'Install it as the self-hosting guide shows: sudo install -m 755 -o root -g root packages/runtime/host/edgar-stack-run #{path}.',
  },
  error_stack_settings_unreadable: {
    kind: 'unavailable',
    description: 'The dev stack helper settings #{path} cannot be read: #{reason}',
    fix: 'Create #{path} as the self-hosting guide shows, readable by the service user (root, mode 644), then run doctor again.',
  },
  error_stack_settings_missing: {
    kind: 'invalid',
    description: '#{path} does not set #{keys}, so the dev stack helper refuses every run.',
    fix: 'Add #{keys} to #{path} as the self-hosting guide shows, then run doctor again.',
  },
  error_agent_runtime_missing: {
    kind: 'not_found',
    description:
      'Agent #{agent} runs on #{runtime}, and no mounted extension provides it, so its sessions cannot start.',
    fix: 'Mount the extension that provides #{runtime} in edgar.config.ts, or change the runtime in agents/#{agent}/AGENT.md.',
  },
  error_agent_tool_unallowed: {
    kind: 'invalid',
    description:
      'Agent #{agent} lists #{tools}, and no run mode allows them, so its sessions never hold them.',
    fix: 'Add #{tools} to the mode its runs use under [modes] in edgar.toml, such as feeder_team for card runs, or take them out of agents/#{agent}/AGENT.md.',
  },
  error_model_price_missing: {
    kind: 'invalid',
    description:
      'Agent #{agent} names the model #{model}, which has no price in force, so the model proxy refuses its calls.',
    fix: 'Name a priced model in agents/#{agent}/AGENT.md, or upgrade EDGAR to a release that prices #{model}.',
  },
  error_member_chat_unfound: {
    kind: 'not_found',
    description:
      '#{service} finds nobody at #{email}, the address they sign in with, so notices show their name without a mention.',
    fix: 'Ask them for the address #{service} knows them by, then run edgar members chat --email #{email} --quiet true --chat-email followed by that address.',
  },
  error_chat_lookup_unavailable: {
    kind: 'unavailable',
    description: 'Could not check which members #{service} finds: #{reason}.',
    fix: 'Run edgar doctor again once #{service} answers.',
  },
  error_project_check_fails_on_base: {
    kind: 'invalid',
    description:
      'Project #{project}: the check #{check} fails on the base commit, so it tests no change; first seen #{first} UTC, last seen #{last} UTC in the last 7 days, with #{lines}.',
    fix: 'Make #{check} pass on the base branch of #{project}: change its command in the [[checks]] of the project file, or the script it runs, so it matches the repository as it is now.',
  },
  error_project_mostly_unproved: {
    kind: 'invalid',
    description:
      "Project #{project}: #{unproved} of its last #{runs} runs that reached verify had no check run, or only checks that prove nothing, so EDGAR's own checks rarely prove its changes.",
    fix: 'Add checks to projects/#{project}/edgar.toml that run on every change and pass on the base branch, such as the build, lint and tests a developer runs.',
  },
} as const satisfies ErrorCatalog;
