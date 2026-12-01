import type { ErrorCatalog } from '@edgar/core';

/** Every failure the agents package returns, by code. */
export const errors = {
  error_mode_unknown: {
    kind: 'invalid',
    description: 'edgar.toml: [modes] names #{mode}, which is not a run mode.',
    fix: 'Name only interactive, feeder_team, feeder_outside, reviewer, bouncer or investigate; EDGAR starts runs in these modes only.',
  },
  error_mode_tool_unknown: {
    kind: 'invalid',
    description:
      'edgar.toml: the mode #{mode} under [modes] lists #{tools}, which no agent tool is called.',
    fix: 'List only tool names an AGENT.md can name, such as fs.read, fs.edit or shell.',
  },
  error_mode_outside_write: {
    kind: 'invalid',
    description:
      "edgar.toml: [modes] gives feeder_outside #{tools}, but a run of an outside author's text may only read.",
    fix: 'List only fs.read, fs.search and memory.recall for feeder_outside, or leave it out to keep those three.',
  },
  error_definition_unreadable: {
    kind: 'unavailable',
    description: 'Cannot read #{file}: #{reason}',
    fix: 'Check that #{file} exists and is readable.',
  },
  error_definition_missing: {
    kind: 'not_found',
    description: '#{folder} has no #{expected}.',
    fix: 'Add #{folder}/#{expected}, or remove the folder.',
  },
  error_definition_symlink: {
    kind: 'invalid',
    description: '#{file} is a symbolic link.',
    fix: 'Replace it with a regular file or folder inside the workspace; Edgar does not follow links.',
  },
  error_frontmatter_missing: {
    kind: 'invalid',
    description: '#{file} does not start with a front matter block.',
    fix: 'Start #{file} with a line ---, then the YAML keys, then a line --- before the text.',
  },
  error_frontmatter_executable: {
    kind: 'invalid',
    description: '#{file} opens its front matter with "#{fence}", which marks code.',
    fix: 'Open and close the front matter with plain --- lines and write YAML keys only.',
  },
  error_frontmatter_unreadable: {
    kind: 'invalid',
    description: '#{file}: the front matter is not YAML: #{reason}',
    fix: 'Fix the YAML syntax of the front matter in #{file}.',
  },
  error_unknown_key: {
    kind: 'invalid',
    description: '#{file}: unknown key #{keys} in #{where}.',
    fix: 'Remove it, or fix its spelling. Accepted keys: #{accepted}.',
  },
  error_invalid_value: {
    kind: 'invalid',
    description: '#{file}: #{where}: #{reason}',
    fix: 'Change #{where} in #{file}.',
  },
  error_name_mismatch: {
    kind: 'invalid',
    description: '#{file} names itself "#{found}", but its folder is "#{name}".',
    fix: 'Make the name in the front matter match the folder name.',
  },
  error_name_reserved: {
    kind: 'invalid',
    description: 'The agent name "#{name}" starts with the reserved prefix "#{prefix}".',
    fix: 'Pick a name that does not start with #{reserved}.',
  },
  error_instructions_too_large: {
    kind: 'invalid',
    description: '#{file}: the instructions are #{bytes} bytes, above the limit of #{limit}.',
    fix: 'Move reference material into a skill and name it under skills.',
  },
  error_skill_unknown: {
    kind: 'not_found',
    description: '#{file} names the skill "#{skill}", which is not in the skill catalog.',
    fix: 'Use a skill the catalog holds (closest: #{closest}), or add skills/#{skill}/SKILL.md.',
  },
  error_skill_project_shadowed: {
    kind: 'invalid',
    description:
      '#{file} names its skill "#{skill}", which the workspace or Edgar already holds, so a run of that project could not tell the two apart.',
    fix: 'Rename the project skill, or move it to skills/ at the workspace root if every project should read it.',
  },
  error_skill_reserved: {
    kind: 'invalid',
    description:
      '#{file} names its skill "#{skill}", a name Edgar reserves for its built-in skills.',
    fix: 'Rename the skill folder and its name to one that does not start with edgar.',
  },
  error_skill_link_outside: {
    kind: 'invalid',
    description: 'skills/#{skill} holds links that lead outside its folder: #{paths}.',
    fix: 'Put the files themselves inside skills/#{skill}/; a session sees only the skill folder.',
  },
  error_skill_copy_failed: {
    kind: 'unavailable',
    description: 'Cannot copy the skill #{skill} where the session reads it: #{reason}',
    fix: "Check that edgard may write in the slot's session home.",
  },
  error_agent_skills_exceeded: {
    kind: 'invalid',
    description:
      "#{file} has #{count} skills with the workspace's forced skills, more than #{limit}.",
    fix: 'Drop skills from the agent, or from [agents] skills in edgar.toml.',
  },
  error_proposal_invalid: {
    kind: 'invalid',
    description: 'The proposal does not match its schema at #{where}: #{reason}',
    fix: 'Reply with exactly one proposal object of the documented shape.',
  },
  error_proposal_stale: {
    kind: 'conflict',
    description: 'The proposal was made at epoch #{asked}, and the run is now at epoch #{current}.',
    fix: 'Read the run again and propose from its current state.',
  },
  error_transition_illegal: {
    kind: 'conflict',
    description: 'The run cannot move from #{from} to #{to}.',
    fix: 'Propose a move the stage table allows from #{from}: #{allowed}.',
  },
  error_agent_creation_denied: {
    kind: 'denied',
    description: 'A run in #{mode} mode cannot create agents.',
    fix: 'Delegate to an existing agent; only interactive runs create agents.',
  },
  error_agent_tools_exceeded: {
    kind: 'denied',
    description: 'The new agent asks for #{tools}, which the proposing agent does not hold.',
    fix: 'Give the new agent a subset of: #{allowed}.',
  },
  error_agent_unknown: {
    kind: 'not_found',
    description: 'No agent named "#{agent}" is available to this run.',
    fix: 'Name one of: #{known}.',
  },
  error_agent_exists: {
    kind: 'conflict',
    description: 'An agent named "#{agent}" already exists in this run.',
    fix: 'Pick another name, or delegate to the existing agent.',
  },
  error_limit_reached: {
    kind: 'rejected',
    description: 'The run reached its limit of #{max} #{limit}.',
    fix: 'Finish or retire work before proposing more #{limit}.',
  },
  error_fact_unverified: {
    kind: 'rejected',
    description: 'The fact #{fact} is not verified: #{why}',
    fix: 'Cite only commits, checks, quotes and memories that Edgar can find and check.',
  },
  error_gate_required: {
    kind: 'denied',
    description: 'The proposal needs a person to approve the #{gate} gate.',
    fix: 'Ask the question instead; an Operator or Admin decides and the run waits.',
  },
  error_memory_revision_conflict: {
    kind: 'conflict',
    description: 'The memory scope is at revision #{current}, not #{expected}.',
    fix: 'Recall again and capture against the current revision.',
  },
  error_memory_scope_full: {
    kind: 'rejected',
    description: 'The memory scope is full: its #{limit} would pass #{max}.',
    fix: 'Retire entries before capturing more; Edgar refuses instead of trimming.',
  },
  error_memory_duplicate: {
    kind: 'conflict',
    description: 'The scope already holds this entry as #{existing}.',
    fix: 'Use the existing entry.',
  },
  error_memory_not_found: {
    kind: 'not_found',
    description: 'This project has no memory #{id}.',
    fix: 'Search the project memory again for the entry.',
  },
  error_memory_not_proposed: {
    kind: 'conflict',
    description: 'Memory #{id} is #{status}, so there is nothing to accept.',
    fix: 'Accept only proposed entries.',
  },
  error_embedding_invalid: {
    kind: 'invalid',
    description: 'The embedding provider refused the request as invalid.',
    fix: 'Shorten the text, or check the embedding model name.',
  },
  error_embedding_unauthenticated: {
    kind: 'unauthenticated',
    description: 'The embedding provider refused the API key.',
    fix: 'Set a valid OPENAI_API_KEY in the workspace .env.',
  },
  error_embedding_denied: {
    kind: 'denied',
    description: 'The API key may not use the embedding model.',
    fix: 'Give the key access to the embedding model, or use another key.',
  },
  error_embedding_quota: {
    kind: 'rejected',
    description: 'The embedding provider account has no quota left.',
    fix: 'Add credit or raise the quota of the provider account.',
  },
  error_embedding_rate_limited: {
    kind: 'rate_limited',
    description: 'The embedding provider is limiting requests.',
    fix: 'Wait and try again.',
  },
  error_embedding_unavailable: {
    kind: 'unavailable',
    description: 'The embedding provider could not be reached or failed.',
    fix: 'Try again later; recall still works by text search.',
  },
  error_embedding_bad_answer: {
    kind: 'internal',
    description: 'The embedding provider answered in a shape Edgar does not expect.',
    fix: 'Check the embedding model name; report the answer if it persists.',
  },
  error_plan_invalid: {
    kind: 'invalid',
    description: 'The plan does not match its schema at #{where}: #{reason}',
    fix: 'Reply with one plan object: title, type, paths, tests, risk, riskReason, summary and breaking.',
  },
  error_plan_drifted: {
    kind: 'conflict',
    description:
      'The project now asks for a protected path or an approval the plan did not freeze: digest #{found}, frozen #{expected}.',
    fix: 'Start a new run from the card, so the new protected paths or approvals apply from its plan.',
  },
  error_flow_declined: {
    kind: 'rejected',
    description: 'Edgar declined the card at #{step}: #{reason}',
    fix: 'Nothing to do; a card that needs work starts a new run when it changes.',
  },
  error_plan_rejected: {
    kind: 'rejected',
    description: 'The plan turned out wrong twice: #{reason}',
    fix: 'Make the card say more about the change it needs, then start a new run.',
  },
  error_flow_read_only: {
    kind: 'denied',
    description: "The card's author is outside the team, so the run answered without pushing.",
    fix: 'A team member can open the card again to start a run that pushes.',
  },
  error_window_source_unknown: {
    kind: 'not_found',
    description: 'No log source is mounted as #{source}, so the window cannot be read.',
    fix: 'Mount an extension with a logs slot as #{source} in edgar.config.ts, or fix source in the [[investigate]] entry.',
  },
  error_flow_answer_invalid: {
    kind: 'invalid',
    description: 'The #{step} answer does not match its shape at #{where}: #{reason}',
    fix: 'Reply with exactly one JSON object of the documented shape.',
  },
  error_flow_state_invalid: {
    kind: 'internal',
    description: 'The stored state of step #{step} does not match its shape.',
    fix: 'Report this run; the workflow changed under it.',
  },
  error_base_unproven: {
    kind: 'rejected',
    description:
      'The new test #{test} #{outcome} on the code before the change, so it does not show the bug.',
    fix: 'Write a test that fails on the base commit and passes with the fix.',
  },
  error_base_test_missing: {
    kind: 'rejected',
    description: 'The card is a bug, and no test shows it yet.',
    fix: 'Add a test that fails on the base commit and name its command.',
  },
  error_verify_failed: {
    kind: 'rejected',
    description: 'These checks did not pass: #{checks}.',
    fix: 'Fix the change so every check passes.',
  },
  error_work_unfinished: {
    kind: 'invalid',
    description: 'The implementer left part of the plan undone: #{items}.',
    fix: 'Finish what is listed, or say in a replan why the plan cannot be done as written.',
  },
  error_check_command_missing: {
    kind: 'invalid',
    description:
      'The check #{check} could not start: the program it runs was not found or cannot be executed.',
    fix: "Install the program the check runs, make it executable, or correct the check's command in the project file.",
  },
  error_flow_stopped: {
    kind: 'rejected',
    description: 'A person answered stop to #{step}, so the run ended without a pull request.',
    fix: 'Start a new run from the card when it should be worked on again.',
  },
  error_paths_unrecorded: {
    kind: 'denied',
    description: 'The change has paths that were not recorded before the checks ran: #{paths}.',
    fix: 'Only files the implementation recorded are committed; start a new run.',
  },
  error_scan_refused: {
    kind: 'denied',
    description: 'The credential scan refused the push: #{reason}.',
    fix: 'Remove the credential from the change; nothing was pushed.',
  },
  error_protected_path: {
    kind: 'denied',
    description: 'The change touches paths the project marks protected: #{paths}.',
    fix: 'A person decides: answer the question to let the change through, or make it by hand.',
  },
  error_forge_unknown: {
    kind: 'not_found',
    description: 'No forge is mounted as #{mount}.',
    fix: 'Mount a forge extension under #{mount}, or fix the project file.',
  },
  error_forge_review_unsupported: {
    kind: 'invalid',
    description:
      'The forge mounted as #{mount} cannot post a review, so Edgar did not review pull request #{number}.',
    fix: 'Mount a forge extension that posts reviews under #{mount}, or stop asking Edgar to review its pull requests.',
  },
  error_base_missing: {
    kind: 'not_found',
    description: '#{repository} has no branch #{branch}.',
    fix: "Set the project's default branch to one that exists.",
  },
  error_ci_pending: {
    kind: 'unavailable',
    description: 'The checks of #{sha} are still running.',
    fix: 'Wait; the run looks again.',
  },
  error_pulls_limited: {
    kind: 'rate_limited',
    description:
      'Edgar opened #{hour} pull requests in the last hour and #{day} in the last day, as many as [limits] allows, and the run ran out of time waiting.',
    fix: 'Raise prs_per_hour or prs_per_day under [limits] in edgar.toml, or retry the run later.',
  },
  error_ci_stopped: {
    kind: 'rejected',
    description: 'CI stopped the pull request: #{reason} (#{checks}).',
    fix: 'Fix the failing checks, then start a new run.',
  },
  error_catch_up_stopped: {
    kind: 'rejected',
    description:
      'A person answered stop when pull request #{number} could not catch up with its base, so the run ended and the pull request stays open.',
    fix: 'Resolve the conflicts on the pull request by hand, or close it.',
  },
  error_pull_closed: {
    kind: 'rejected',
    description: 'Pull request #{number} was closed without a merge.',
    fix: 'Nothing to do; reopen the card to try again.',
  },
  error_pull_unreviewable: {
    kind: 'rejected',
    description: 'Pull request #{number} cannot be reviewed: #{reason}.',
    fix: 'Merge its base branch into it so that it changes files and merges cleanly; editing its title or description then starts a new review.',
  },
  error_pull_repository_mismatch: {
    kind: 'denied',
    description: '#{target} is not a pull request of the project repository #{repository}.',
    fix: 'Point the feeder that runs pr.review at a mount whose repositories each have their own project.',
  },
  error_pull_fork: {
    kind: 'denied',
    description:
      'Pull request #{number} comes from #{head}, not from #{repository}, so Edgar does not check it out or push to it.',
    fix: 'Open the pull request from a branch of #{repository} itself.',
  },
  error_pull_author_mismatch: {
    kind: 'denied',
    description:
      'Pull request #{number} was not opened by the author the work item names, so Edgar does not check it out or push to it.',
    fix: 'Nothing to do; the next version of the pull request starts a new review under its real author.',
  },
  error_pull_base_not_default: {
    kind: 'denied',
    description:
      'Pull request #{number} goes into #{base}, not into the default branch #{branch}, so Edgar does not check it out or push to it.',
    fix: 'Review a pull request into another branch by hand; Edgar reviews only pull requests into #{branch}.',
  },
  error_pull_head_protected: {
    kind: 'denied',
    description:
      'Pull request #{number} comes from #{branch}, a branch the forge protects, so Edgar does not check it out or push to it.',
    fix: 'Open the pull request from a branch of its own, not from a protected one.',
  },
  error_pull_head_unchecked: {
    kind: 'denied',
    description:
      'The forge cannot tell whether #{branch}, the branch of pull request #{number}, is protected, so Edgar does not check it out or push to it.',
    fix: 'Mount a forge extension that reads branch protection to review pull requests.',
  },
  error_pull_branch_moved: {
    kind: 'conflict',
    description:
      'The branch #{branch} moved to #{head}, which is not the push of this run, so Edgar did not push its fixes.',
    fix: 'Nothing to do; the next version of the pull request starts a new review from its new head.',
  },
  error_pull_default_branch: {
    kind: 'denied',
    description:
      'Pull request #{number} comes from #{branch}, the default branch, so Edgar does not push fixes to it.',
    fix: 'Open the pull request from its own branch, not from #{branch}.',
  },
  error_embedding_unexpected: {
    kind: 'internal',
    description: 'The embedding provider answered with status #{status}.',
    fix: 'Try again; report the status if it persists.',
  },
  error_evidence_invalid: {
    kind: 'internal',
    description: 'The evidence from #{mount} does not match its contract: #{reason}',
    fix: 'Update the extension behind #{mount}; this is a bug in the extension.',
  },
  error_stage_required: {
    kind: 'invalid',
    description: 'Project #{project} turns off the #{stage} stage, which every run needs.',
    fix: 'Remove enabled = false under [stages.#{stage}] in projects/#{project}/edgar.toml; only triage, review, bounce and vet can be turned off.',
  },
  error_stage_needs: {
    kind: 'invalid',
    description:
      'Project #{project} runs the #{stage} stage but turns off #{needs}, which it needs.',
    fix: 'Set enabled = false under [stages.#{stage}] too, or turn #{needs} back on.',
  },
  error_stage_approval_unsupported: {
    kind: 'invalid',
    description:
      'Project #{project} asks for approval before the #{stage} stage, which cannot wait for one.',
    fix: 'Remove approval under [stages.#{stage}]; a person can approve before implement, review, bounce and vet.',
  },
  error_stage_agent_unknown: {
    kind: 'invalid',
    description:
      'Project #{project} runs the #{stage} stage with agent "#{agent}", but no loaded AGENT.md has that name.',
    fix: 'Add agents/#{agent}/AGENT.md to the workspace, or fix the agent name under [stages.#{stage}].',
  },
  error_workflow_knob_invalid: {
    kind: 'invalid',
    description:
      '#{file} sets #{key} under [workflows."#{workflow}"], which that workflow does not take, or to a value out of range.',
    fix: 'Remove #{key} from [workflows."#{workflow}"] in #{file}, or set it in range; docs/reference/configuration.md lists the knobs card.to-pr takes.',
  },
} as const satisfies ErrorCatalog;
