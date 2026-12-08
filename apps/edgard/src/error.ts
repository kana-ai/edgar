import type { ErrorCatalog } from '@edgar/core';

/** Every failure edgard reports on its own, by code. */
export const errors = {
  error_configuration_invalid: {
    kind: 'invalid',
    description: '#{variable}: #{reason}',
    fix: 'Fix #{variable} in the service environment.',
  },
  error_feeder_trust_needs_logs: {
    kind: 'invalid',
    description:
      'Feeder #{feeder} sets trust = "team", but its mount #{mount} reads no logs and no machine-written items, so its items are written by people and must earn trust one by one.',
    fix: 'Remove trust = "team" from feeder #{feeder}, or point the feeder at a machine-written mount such as edgar-self, uptimerobot, aikido, vanta, docker, google-cloud-logging or a github mount with feed = "dependabot".',
  },
  error_releases_unmounted: {
    kind: 'invalid',
    description:
      'Project #{project} waits for merged fixes on releases mount #{mount}, but no mounted extension with that id says which commit a service runs.',
    fix: 'Mount an extension with a releases capability under the id #{mount} in edgar.config.ts, or change [releases] mount in project #{project}.',
  },
  error_slot_environment_unmounted: {
    kind: 'invalid',
    description:
      'Project #{project} gives its runs a slot environment from mount #{mount}, but no mounted extension with that id provides one.',
    fix: 'Mount an extension with a slotEnvironment capability under the id #{mount} in edgar.config.ts, or change [slot_environment] mount in project #{project}.',
  },
  error_slot_environment_failed: {
    kind: 'unavailable',
    description: 'Run #{run} of project #{project} got no slot environment: #{reason}',
    fix: 'Fix what the reason names in the extension behind [slot_environment] of project #{project}, then retry the run.',
  },
  error_slot_environment_busy: {
    kind: 'unavailable',
    description: 'Run #{run} of project #{project} waits for its slot environment: #{reason}',
    fix: 'Nothing to do: the run tries again on its own until it gets one. Raise [stack] pool of project #{project} to wait less.',
  },
  error_stack_ports_clash: {
    kind: 'invalid',
    description:
      'The [stack] of project #{project} cannot give each slot its own ports: #{reason}.',
    fix: 'Raise stride, lower pool, or move the ports of [stack.environment] in project #{project}.',
  },
  error_stack_call_invalid: {
    kind: 'invalid',
    description: 'The stack helper cannot be called with #{field}: #{reason}.',
    fix: 'Use a project name in lowercase letters, digits and dashes, a slot from 1 to 999, a lowercase run id, and for capture only a screenshot name, a port from 1 to 65535 and a path that starts with /.',
  },
  error_stack_untrusted: {
    kind: 'denied',
    description:
      "Run #{run} of project #{project} was not started by the team, so it gets no stack: a stack runs the run's code with network access.",
    fix: "Run the card as a team member, or from a feeder that counts its author as the team's, to give it a stack.",
  },
  error_stack_ports_public: {
    kind: 'invalid',
    description:
      'The compose.yaml of project #{project} publishes a port beyond loopback, so its stack was taken down: #{ports}',
    fix: 'Publish every port of the compose.yaml of project #{project} as "127.0.0.1:${PORT}:<container port>", and use no host network.',
  },
  error_stack_pool_full: {
    kind: 'unavailable',
    description:
      'Every one of the #{pool} stack slots of project #{project} is leased to another run.',
    fix: 'Wait for a run of project #{project} to end, or raise [stack] pool.',
  },
  error_stack_room_short: {
    kind: 'unavailable',
    description:
      'One more stack of project #{project} needs #{need} GB of #{resource}, and the host has #{free} GB free.',
    fix: 'Free #{resource} on the host, or lower [stack.needs] of project #{project}.',
  },
  error_stack_helper_failed: {
    kind: 'unavailable',
    description:
      'The stack helper failed to #{verb} slot #{slot} of project #{project} (exit #{code}): #{output}',
    fix: 'Read the output, fix the compose.yaml of project #{project} or the host, then retry the run.',
  },
  error_stack_helper_timed_out: {
    kind: 'unavailable',
    description:
      'The stack helper did not #{verb} slot #{slot} of project #{project} within #{minutes} minutes, so it was killed.',
    fix: 'Find what holds the #{verb} of the compose.yaml of project #{project}, such as a slow image build, then retry the run.',
  },
  error_stack_capture_unreadable: {
    kind: 'unavailable',
    description:
      'The screenshot #{name} of project #{project} could not be read after the stack helper took it: #{reason}',
    fix: 'Check that the service user can read the capture folder of the stack user, as the self-hosting guide sets it up, then retry the run.',
  },
  error_stack_unhealthy: {
    kind: 'unavailable',
    description:
      'The stack on slot #{slot} of project #{project} did not turn healthy within #{seconds} seconds.',
    fix: 'Check the health checks in the compose.yaml of project #{project}, or raise [stack] health_timeout_seconds.',
  },
  error_window_filing_unsupported: {
    kind: 'invalid',
    description:
      'Tracker #{tracker} cannot list its open incidents or file a card, so a window investigation cannot file its findings there.',
    fix: 'Point the [[investigate]] entry at a tracker that files and lists cards, such as a linear mount.',
  },
  error_run_mode_unknown: {
    kind: 'internal',
    description: 'Run #{run} has no mode this release knows, so none of its sessions start.',
    fix: 'Stop the run and start the card again, which stores its mode afresh.',
  },
  error_run_not_found: {
    kind: 'not_found',
    description: 'No run #{run} is visible to you.',
    fix: 'Check the run id, or ask an admin for a role in its project.',
  },
  error_part_project_unknown: {
    kind: 'not_found',
    description:
      'Run #{run} planned a part of its change in project #{project}, which this worker has not loaded.',
    fix: 'Restart the workers so they load every project of the workspace, then retry the run.',
  },
  error_run_stale: {
    kind: 'conflict',
    description: 'Run #{run} is at version #{version} now, not the version you acted on.',
    fix: 'Read the run again and act on its current state.',
  },
  error_write_not_found: {
    kind: 'not_found',
    description: 'No card write-back #{write} is visible to you.',
    fix: "Check the write id; the run's journal names it on its delivery_dead event.",
  },
  error_owed_team_tracker: {
    kind: 'denied',
    description:
      'The #{slot} write was refused: #{mount} is a tracker Edgar reads from, where it only comments and reacts.',
    fix: 'Set statuses on the feeder to let Edgar move its cards, name a private tracker for label writes, or leave the team board to people.',
  },
  error_run_not_finished: {
    kind: 'conflict',
    description: 'Run #{run} has not finished, so it cannot be deleted.',
    fix: 'Stop the run first, then delete it.',
  },
  error_run_delete_has_retries: {
    kind: 'conflict',
    description:
      'Run #{run} is retried by runs #{retries}, so deleting it would cut them off from their card.',
    fix: 'Delete its retries first, from the newest back, or keep the run.',
  },
  error_run_not_retryable: {
    kind: 'conflict',
    description: 'Run #{run} is #{status}; only a failed or cancelled run can be retried.',
    fix: 'Cancel the run first, or send a parked run back to a stage.',
  },
  error_run_not_replayable: {
    kind: 'invalid',
    description: 'Run #{run} cannot be replayed: only a card.to-pr run of a card can.',
    fix: 'Replay a run a card started, or one of its retries.',
  },
  error_run_unpinned: {
    kind: 'conflict',
    description: 'Run #{run} made no checkout, so a replay could not read the same tree.',
    fix: 'Replay a run that reached its checkout, the slot step.',
  },
  error_replay_not_movable: {
    kind: 'rejected',
    description:
      'Replay #{run} cannot move its card to another project: a move would start a real run.',
    fix: 'Nothing to do on the replay; replay the run of the project the card moved to.',
  },
  error_run_stage_unreached: {
    kind: 'conflict',
    description: 'Run #{run} never reached stage #{stage}, so a retry cannot start there.',
    fix: 'Choose a stage the run has been through, or retry from the start.',
  },
  error_run_card_not_edgars: {
    kind: 'conflict',
    description:
      'The card of run #{run} is not assigned to EDGAR now, so a retry would work on a card EDGAR no longer holds.',
    fix: 'Assign the card to EDGAR, then retry.',
  },
  error_run_retry_busy: {
    kind: 'conflict',
    description:
      'Run #{busy}, a retry of the same card, is still going, and a retry of run #{run} from stage #{stage} would work in the same checkout.',
    fix: 'Wait for run #{busy} to end, or cancel it, then retry.',
  },
  error_run_branch_busy: {
    kind: 'conflict',
    description:
      'Run #{busy}, a #{writer} of run #{run}, is still pushing to its pull request, so run #{run} cannot start again at stage #{stage} now: two runs would write to one branch.',
    fix: 'Wait for run #{busy} to end, then try again.',
  },
  error_run_trust_changed: {
    kind: 'conflict',
    description:
      'The grants in [access] changed whether run #{run} is a team run, so a retry cannot start at stage #{stage}: the stages before it ran under the old trust.',
    fix: 'Retry the run from the start.',
  },
  error_question_not_found: {
    kind: 'not_found',
    description: 'No question #{question} is visible to you.',
    fix: 'Read the run again for its open question.',
  },
  error_answer_option_unknown: {
    kind: 'invalid',
    description: 'Question #{question} offers no option #{option}.',
    fix: 'Read the run again and answer with one of the question options.',
  },
  error_answer_unreadable: {
    kind: 'invalid',
    description:
      'Question #{question} cannot take this answer. Choose one of its options: #{options}; you can add an instruction beside it.',
    fix: 'Pick one of the options, with your instruction beside it if you like.',
  },
  error_question_closed: {
    kind: 'conflict',
    description: 'Question #{question} is no longer waiting for an answer.',
    fix: 'Read the run again; someone may have answered, or the run moved on.',
  },
  error_question_superseded: {
    kind: 'conflict',
    description: 'Question #{question} is closed: the run now waits on a newer question.',
    fix: 'Answer the latest question of the run.',
  },
  error_step_not_found: {
    kind: 'not_found',
    description: 'Run #{run} has no step #{step}.',
    fix: 'Read the run timeline for its step ids.',
  },
  error_cursor_invalid: {
    kind: 'invalid',
    description: 'The cursor #{cursor} is not one this list gave.',
    fix: 'Read the list again from its first page.',
  },
  error_path_not_recorded: {
    kind: 'not_found',
    description: 'Run #{run} recorded no changed file at #{path}.',
    fix: "List the run's changes for the paths it recorded.",
  },
  error_path_outside: {
    kind: 'not_found',
    description: 'The file #{file} of run #{run} is not inside its run folder.',
    fix: 'Remove the link that leads out of the run folder on the server.',
  },
  error_runs_root_unset: {
    kind: 'unavailable',
    description: 'This server has no runs folder, so the files of a run cannot be read.',
    fix: 'Set EDGAR_RUNS_ROOT with the other session variables.',
  },
  error_run_file_unreadable: {
    kind: 'unavailable',
    description: 'The file #{file} of run #{run} could not be read.',
    fix: 'Check that the service user can read the runs folder.',
  },
  error_diff_unavailable: {
    kind: 'not_found',
    description: 'Run #{run} no longer has its checkout, so the diff of #{path} cannot be shown.',
    fix: 'Read the diff on the pull request instead.',
  },
  error_step_output_invalid: {
    kind: 'internal',
    description: 'The output of step #{step} of run #{run} does not have the shape Edgar expects.',
    fix: 'Repair the step output, or retry the run from that stage.',
  },
  error_socket_unavailable: {
    kind: 'unavailable',
    description: 'The local socket #{path} could not be opened: #{reason}',
    fix: 'Give the service user its own directory for EDGAR_SOCKET, or unset EDGAR_SOCKET.',
  },
  error_session_agent_unknown: {
    kind: 'not_found',
    description: 'No agent #{agent} is defined in the workspace.',
    fix: 'Add agents/#{agent}/AGENT.md, or name an agent that exists.',
  },
  error_session_runtime_unconfigured: {
    kind: 'unavailable',
    description:
      "Edgar's own runtime is not configured on this worker, so agent #{agent} cannot run on it.",
    fix: 'Give agent #{agent} a runtime a mounted extension provides.',
  },
  error_session_runtime_missing: {
    kind: 'unavailable',
    description: 'Agent #{agent} runs on #{runtime}, and no mounted extension provides it.',
    fix: 'Mount the #{runtime} extension in edgar.config.ts, or change the runtime in the AGENT.md of #{agent}.',
  },
  error_session_skill_missing: {
    kind: 'not_found',
    description:
      'Agent #{agent} names the skills #{skills}, which the workspace does not hold, so its session does not start.',
    fix: 'Add skills/<name>/SKILL.md for each one, or drop them from the AGENT.md of #{agent}, then restart the worker.',
  },
  error_session_tool_unmounted: {
    kind: 'not_found',
    description: 'In this workspace, #{where} names the tools #{tools}, which no mount offers.',
    fix: 'Mount the extension that offers each one in edgar.config.ts, or drop the names.',
  },
  error_session_guard_unavailable: {
    kind: 'unavailable',
    description: 'The guard socket #{socket} could not be opened: #{reason}',
    fix: 'Give the service user a writable session root.',
  },
  error_session_environment_unwritable: {
    kind: 'unavailable',
    description: 'The session environment file #{path} could not be written: #{reason}',
    fix: 'Give the service user a writable session root.',
  },
  error_credential_value_invalid: {
    kind: 'invalid',
    description: 'A #{provider} credential is one value, with no spaces or line breaks.',
    fix: 'Send the value alone.',
  },
  error_provider_not_mounted: {
    kind: 'invalid',
    description:
      'No mounted runtime calls #{provider}, so its credentials cannot be checked or used.',
    fix: 'Mount a runtime that calls #{provider}, or remove the credential.',
  },
  error_session_judge_failed: {
    kind: 'unavailable',
    description: 'The reviewer model gave no verdict: #{reason}',
    fix: "Check that the worker's model proxy reaches the reviewer model.",
  },
  error_session_closed: {
    kind: 'conflict',
    description: 'Session #{session} is closed, so it starts no process.',
    fix: 'Open a new session for the step.',
  },
  error_session_version_unreadable: {
    kind: 'unavailable',
    description: '#{binary} --version did not answer: #{reason}',
    fix: 'Install #{binary} on the session PATH.',
  },
  error_session_spawn_failed: {
    kind: 'unavailable',
    description: 'The session process #{binary} could not be started: #{reason}',
    fix: 'Install the session launcher and sudo on the host.',
  },
  error_step_input_missing: {
    kind: 'not_found',
    description: 'Run #{run} has no stored input for step #{step}.',
    fix: 'Retry the run from the stage that runs #{step}.',
  },
  error_forge_unresolved: {
    kind: 'invalid',
    description: 'A card run needs one forge for its repository, and #{count} can serve it.',
    fix: 'Mount a forge extension, such as github, in edgar.config.ts; when you mount two, name one as forge in each [[repositories]] entry.',
  },
  error_repository_unnamed: {
    kind: 'invalid',
    description: 'The repository URL #{url} does not name a repository as owner/name.',
    fix: 'Give the project a repository URL such as https://github.com/owner/name.',
  },
  error_checkout_repository_changed: {
    kind: 'conflict',
    description: 'The run works on #{expected}, but its project now names #{found} first.',
    fix: 'Put #{expected} back as the first repository of the project, or start a new run.',
  },
  error_seen_commit_unknown: {
    kind: 'not_found',
    description:
      'The commit #{commit} the problem was seen on is not in #{repository}, so the analysis reads the run checkout instead.',
    fix: 'Have the feeder name a commit that is pushed to #{repository}, such as the full commit id of the build that ran.',
  },
  error_checkout_path_refused: {
    kind: 'denied',
    description: 'The folder #{path} is not the checkout of a run.',
    fix: 'Report it; checks run only in the folder of a run checkout, so this is a bug in edgard.',
  },
  error_base_setup_failed: {
    kind: 'unavailable',
    description:
      'The copy of #{project} at the base commit could not be set up, so the new test did not run on it.',
    fix: 'Look for "project setup failed" in the worker log and fix that setup step in the project file.',
  },
  error_setup_failed: {
    kind: 'invalid',
    description: 'The setup step #{step} did not finish (exit #{code}). Its last lines: #{output}',
    fix: 'Fix the step in the project file, or what it installs from, then retry the run.',
  },
  error_setup_no_cache_folder: {
    kind: 'internal',
    description:
      'Project #{project} has setup steps, but they cannot run without its cache folder: #{reason}.',
    fix: 'Set EDGAR_CACHE_ROOT to a folder the worker can write, then restart edgard.',
  },
  error_setup_changed_tracked_files: {
    kind: 'invalid',
    description:
      'The setup step #{step} writes the checkout and changed files the repository tracks: #{paths}.',
    fix: 'Make the step write only files the repository does not track, such as an install folder, or set writes to cache.',
  },
  error_setup_exclude_unwritable: {
    kind: 'internal',
    description:
      'The files a setup step made could not be kept out of the change, since #{path} could not be written: #{reason}.',
    fix: 'Check that the worker owns the checkout and has free disk space, then retry the run.',
  },
  error_history_rewritten: {
    kind: 'conflict',
    description:
      'The checkout is at #{found}, not at the commit #{expected} the last review round saved.',
    fix: 'Something committed in the checkout or rewrote its history, which no agent may do; retry the run from its start.',
  },
  error_checkout_not_at_head: {
    kind: 'conflict',
    description:
      'The checkout should be at the pull request head #{head}, but after the reset it is at #{found}.',
    fix: 'Edgar tries again; when it keeps failing, check that nothing else writes to the checkout, then retry the run.',
  },
  error_checkout_off_base: {
    kind: 'conflict',
    description: 'The checkout does not hold its base commit #{base}, so it is not at that base.',
    fix: 'Retry the run from the start; a card run first starts again once from a fresh checkout of the base on its own.',
  },
  error_retry_checkout_gone: {
    kind: 'conflict',
    description:
      'Run #{run} retries from the checks, but the checkout of run #{checkout} it goes on in is gone from this worker.',
    fix: 'Retry the run from the start.',
  },
  error_changes_unwritable: {
    kind: 'unavailable',
    description: 'The changes of run #{run} could not be recorded: #{reason}',
    fix: 'Check that the service user can write the runs folder.',
  },
  error_evidence_unwritable: {
    kind: 'unavailable',
    description: 'The evidence files of #{mount} for run #{run} could not be kept: #{reason}',
    fix: 'Check that the service user can write the runs folder.',
  },
  error_changes_unreadable: {
    kind: 'unavailable',
    description: 'The recorded changes of run #{run} could not be read back: #{reason}',
    fix: 'Run the checks again, which record the changes anew.',
  },
  error_check_busy: {
    kind: 'unavailable',
    description: 'Every agent user is busy, so check #{check} could not start.',
    fix: 'Wait for a session to end, or raise AGENT_POOL_SIZE on the host.',
  },
  error_sandbox_program_invalid: {
    kind: 'invalid',
    description: 'A program for the sandbox does not match its contract: #{reason}',
    fix: 'Update the extension that runs it; this is a bug in the extension.',
  },
  error_sandbox_program_unwritable: {
    kind: 'unavailable',
    description: 'The files of program #{program} could not be written: #{reason}',
    fix: 'Check that the service user can write the slots folder and that the disk is not full.',
  },
  error_sandbox_setup_failed: {
    kind: 'unavailable',
    description:
      'The copy of #{project} could not be set up, so program #{program} did not run on it.',
    fix: 'Look for "project setup failed" in the worker log and fix that setup step in the project file.',
  },
  error_sandbox_output_refused: {
    kind: 'rejected',
    description: 'The files program #{program} left were refused: #{reason}',
    fix: 'Update the extension that runs it: it may leave at most 60 plain files, each at most 5 MiB and 64 MiB together, readable by every user, and no link or folder.',
  },
  error_sandbox_closed: {
    kind: 'rejected',
    description: 'Program #{program} did not run, because the sandbox was closed.',
    fix: 'Run every program before the provider answers or its time is over.',
  },
  error_check_scripts_unreadable: {
    kind: 'unavailable',
    description: 'The scripts folder #{folder} could not be copied for the checks: #{reason}',
    fix: 'Make [checks] scripts in edgar.toml name a real folder of the workspace, not a link, that the service user can read.',
  },
  error_check_scripts_too_large: {
    kind: 'invalid',
    description:
      'The scripts folder #{folder} holds #{bytes} bytes of scripts, past the #{limit} bytes the checks copy.',
    fix: 'Keep only the scripts the checks call in that folder, and let EDGAR install larger tools.',
  },
  error_settings_unreadable: {
    kind: 'unavailable',
    description: 'edgar.toml could not be read: #{reason}',
    fix: 'Check that the service user can read the workspace folder.',
  },
  error_settings_unwritable: {
    kind: 'unavailable',
    description: 'edgar.toml could not be written: #{reason}',
    fix: 'Check that the service user can write the workspace folder and edgar.toml.',
  },
  error_settings_stale: {
    kind: 'conflict',
    description: 'edgar.toml changed since you opened it.',
    fix: 'Read the settings again and make the change on the current file.',
  },
  error_settings_invalid: {
    kind: 'rejected',
    description: 'edgar.toml would not load, so nothing was written: #{reason}',
    fix: 'Fix the problem, preview the change, then save it again.',
  },
  error_settings_file_refused: {
    kind: 'invalid',
    description: '#{file} is code, so it cannot be changed through the API.',
    fix: 'Edit #{file} on the server, then restart edgard.',
  },
  error_settings_busy: {
    kind: 'conflict',
    description: 'Another change to edgar.toml is being saved right now.',
    fix: 'Wait a moment, read the settings again, and make the change on the current file.',
  },
  error_agents_unloadable: {
    kind: 'unavailable',
    description: 'The agent definitions did not load: #{reason}',
    fix: 'Run edgar doctor on the server and fix the files it names.',
  },
  error_agent_not_found: {
    kind: 'not_found',
    description: 'No agent #{agent} is defined in the workspace.',
    fix: 'List the agents with edgar agents, or add agents/#{agent}/AGENT.md.',
  },
  error_feeder_not_found: {
    kind: 'not_found',
    description: 'No mount #{mount} brings in items.',
    fix: 'Check the mount id on Integrations: only a mount that feeds or reads logs has a feeder page.',
  },
  error_project_not_found: {
    kind: 'not_found',
    description: 'No project #{project} is visible to you.',
    fix: 'Check the project name in edgar.toml, or ask an admin for a role in the project.',
  },
  error_logs_unmounted: {
    kind: 'not_found',
    description: 'Project #{project} has no log source that can be searched.',
    fix: 'Add an [[investigate]] entry to project #{project} whose source is a mount with a log search, then restart edgard.',
  },
  error_logs_source_unknown: {
    kind: 'invalid',
    description: 'Project #{project} has no log source #{source}; it reads #{sources}.',
    fix: 'Set source to one of #{sources}, or leave it out to search the first.',
  },
  error_logs_search_invalid: {
    kind: 'invalid',
    description: 'The log search of #{source} refused the search: #{reason}',
    fix: 'Change the text or the window as the reason says, then search again.',
  },
  error_logs_search_unavailable: {
    kind: 'unavailable',
    description: 'The log search of #{source} cannot answer now: #{reason}',
    fix: 'Try again in a minute. If it keeps failing, run edgar doctor and check mount #{source}.',
  },
  error_logs_search_unreadable: {
    kind: 'internal',
    description: 'The log search of #{source} answered in a shape EDGAR cannot read: #{reason}',
    fix: 'Update the extension behind mount #{source}; this is a bug in the extension.',
  },
  error_memory_too_large: {
    kind: 'invalid',
    description: 'The memory is #{bytes} bytes; a memory holds at most #{max} bytes.',
    fix: 'Shorten the content, or split it into several memories.',
  },
  error_chat_member_only: {
    kind: 'denied',
    description: 'Chat belongs to a signed-in person, and the local socket is no one.',
    fix: 'Ask Edgar from the web app, or in a comment that mentions @edgar.',
  },
  error_account_member_only: {
    kind: 'denied',
    description:
      'Only a signed-in member has an account to name, leave or choose notices for; the local socket speaks for nobody.',
    fix: 'Sign in as the member, then try again.',
  },
  error_last_admin: {
    kind: 'conflict',
    description: '#{email} is the last admin of the workspace, which must keep one.',
    fix: 'Make another member an admin first.',
  },
  error_member_not_found: {
    kind: 'not_found',
    description: 'No member of this workspace signs in as #{email}.',
    fix: 'Check the address in edgar members; someone who never signed in gets a role from edgar.toml.',
  },
  error_member_own_role: {
    kind: 'rejected',
    description: 'You cannot change your own role or remove yourself as an Admin.',
    fix: 'Ask another Admin, or leave with edgar account leave.',
  },
  error_invitation_member: {
    kind: 'conflict',
    description: '#{email} is already a member of this workspace.',
    fix: 'Change their role in Members instead.',
  },
  error_invitation_changed: {
    kind: 'conflict',
    description: 'Someone sent another invitation to #{email} at the same moment.',
    fix: 'Check Invitations, then send it again if it is still needed.',
  },
  error_invitation_not_found: {
    kind: 'not_found',
    description: 'No invitation waits for #{email}.',
    fix: 'Check the address in edgar invitations.',
  },
  error_token_invalid: {
    kind: 'unauthenticated',
    description:
      'The request carries no access token EDGAR knows, or the token was revoked or expired.',
    fix: 'Send the header Authorization: Bearer with a token from Settings, Connections that is not revoked.',
  },
  error_token_member_only: {
    kind: 'denied',
    description: 'Only a signed-in person has access tokens; the local socket has none.',
    fix: 'Make and revoke tokens in Settings, Connections, signed in as yourself.',
  },
  error_token_write_denied: {
    kind: 'denied',
    description:
      'A token that acts needs the Operator or Admin role somewhere; you are a Viewer everywhere.',
    fix: 'Make a read-only token, or ask an admin for the Operator role.',
  },
  error_token_not_found: {
    kind: 'not_found',
    description: 'No access token #{token} is yours.',
    fix: 'Pick one of your own tokens in Settings, Connections.',
  },
  error_connection_client_unknown: {
    kind: 'not_found',
    description: 'The app that asked to connect is not registered with EDGAR.',
    fix: 'Start the connection again from your app.',
  },
  error_connection_redirect_mismatch: {
    kind: 'invalid',
    description: 'The app asked to return to an address it did not register.',
    fix: 'Start the connection again from your app. If it keeps failing, tell the app maker.',
  },
  error_chat_send_denied: {
    kind: 'denied',
    description: 'Your role in project #{project} is #{role}; asking Edgar in Chat needs Operator.',
    fix: 'Ask an admin for the Operator role in project #{project}.',
  },
  error_chat_project_needed: {
    kind: 'invalid',
    description: 'Say which project this question is about; you can ask in: #{projects}.',
    fix: 'Write the project in the message with a hash, such as #web.',
  },
  error_chat_thread_not_found: {
    kind: 'not_found',
    description: 'No chat thread #{thread} is yours.',
    fix: 'Open Chat again and pick one of your threads.',
  },
  error_chat_message_taken: {
    kind: 'conflict',
    description: 'Message id #{message} is already used by another message.',
    fix: 'Send the message again; the web app picks a new id for each message.',
  },
  error_chat_ask_invalid: {
    kind: 'invalid',
    description:
      'The answer of a chat ask in outbox row #{row} does not match the shape it must have.',
    fix: 'Nothing to do: the answer was given up, and the ask can be made again.',
  },
  error_slots_unreadable: {
    kind: 'unavailable',
    description: 'The slots folder #{folder} cannot be read: #{reason}.',
    fix: 'Give the service user read and write access to EDGAR_SLOTS_ROOT.',
  },
  error_go_module_not_fetched: {
    kind: 'not_found',
    description: 'The host could not fetch the Go module #{module}: #{reason}',
    fix: 'Check that the version exists on the Go proxy and that the module is public; a private module comes only from the workspace mirror at checkout.',
  },
  error_go_module_server_busy: {
    kind: 'rate_limited',
    description: 'The Go module server did not fetch #{module}: #{reason}.',
    fix: 'Run the go command again in a moment; a session that needs more than its share of module versions is asking for too many.',
  },
  error_toolchain_installer_unavailable: {
    kind: 'unavailable',
    description: 'The tool installer, mise #{version}, could not be readied: #{reason}',
    fix: 'Check that edgard can reach github.com and write EDGAR_CACHE_ROOT; the next checkout tries again.',
  },
  error_toolchain_not_installed: {
    kind: 'unavailable',
    description: '#{tool} #{version}, which #{source} asks for, could not be installed: #{reason}',
    fix: 'Pin a version of #{tool} that the mise registry holds through aqua or a core tool, in mise.toml or .tool-versions, or build it in a [[setup]] step into EDGAR_PROJECT_CACHE.',
  },
  error_check_refused: {
    kind: 'unavailable',
    description: 'The session launcher refused to start check #{check}.',
    fix: 'Read the launcher message in the service log and fix the host setup.',
  },
  error_workspace_key_unset: {
    kind: 'not_found',
    description: '#{variable} is not set in the workspace environment, so there is no key to test.',
    fix: 'Set #{variable} in .env, then restart edgard.',
  },
  error_chat_user_not_found: {
    kind: 'not_found',
    description: 'No #{service} account uses #{email}.',
    fix: 'Use #{email} as your address in #{service}, or ask an admin to link the address #{service} knows you by with edgar members chat.',
  },
  error_notifier_unavailable: {
    kind: 'unavailable',
    description: '#{service} cannot link your account right now (#{reason}).',
    fix: 'Try again in a moment. If it keeps failing, ask an admin to check the #{service} extension and its token.',
  },
  error_email_unavailable: {
    kind: 'unavailable',
    description: 'The test email was not sent (#{reason}).',
    fix: 'Try again in a moment. If it keeps failing, ask an admin to check the email extension and its key.',
  },
  error_extension_call_unknown: {
    kind: 'invalid',
    description: 'An extension called #{route}, which is not a route of EDGAR.',
    fix: 'Call a route EDGAR serves, such as releasesList; this is a bug in the extension.',
  },
  error_extension_call_refused: {
    kind: 'invalid',
    description: 'EDGAR refused the call to #{route} an extension made: #{reason}',
    fix: 'Send input that matches the schema of #{route}; this is a bug in the extension.',
  },
  error_extension_call_failed: {
    kind: 'internal',
    description: 'EDGAR could not answer the call to #{route} an extension made.',
    fix: 'Find the error id in the service log, fix what it names, then try again.',
  },
  error_write_agent_invalid: {
    kind: 'invalid',
    description: 'A writing run can only ask a writer agent, and #{agent} is not one.',
    fix: 'Name `writer` or a variant such as `writer-opus` that the workspace ships in agents/.',
  },
  error_write_denied: {
    kind: 'denied',
    description:
      'Your role in project #{project} is #{role}; writing a document there needs Operator.',
    fix: 'Ask an admin for the Operator role in project #{project}.',
  },
  error_write_prompt_too_long: {
    kind: 'invalid',
    description: 'The prompt of a writing run is #{length} characters, over the most of #{limit}.',
    fix: 'Fit the prompt under `writePromptLimit` from @edgar/core; this is a bug in the extension.',
  },
  error_writing_not_found: {
    kind: 'not_found',
    description: 'No writing run #{run} of mount #{mount} is visible to you.',
    fix: 'Check the run id; a mount reads only the writing runs it started.',
  },
  error_share_secret: {
    kind: 'invalid',
    description: 'The text holds a secret of this workspace, so it was not shared.',
    fix: 'Take the secret out of the text, then share it again.',
  },
  error_share_invalid: {
    kind: 'invalid',
    description: 'A shared text holds 1 to 400000 characters; this one holds #{length}.',
    fix: 'Share a shorter text, or split it in parts.',
  },
  error_share_unknown: {
    kind: 'not_found',
    description: 'Mount #{mount} made no public link with this token.',
    fix: 'Check the token; a mount stops only the links it made.',
  },
} as const satisfies ErrorCatalog;
