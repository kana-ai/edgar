import type { ErrorCatalog } from '@edgar/core';

/** Every failure the workflows extension returns, by code. */
export const errors = {
  error_plan_invalid: {
    kind: 'invalid',
    description: 'The plan does not match its schema at #{where}: #{reason}',
    fix: 'Reply with one plan object: title, type, paths, tests, risk, riskReason, summary and breaking.',
  },
  error_plan_drifted: {
    kind: 'conflict',
    description:
      'The project now asks for an approval before the branch, which the run has not passed and the plan did not freeze: digest #{found}, frozen #{expected}.',
    fix: 'Start a new run from the card, so the new approvals apply from its plan.',
  },
  error_flow_declined: {
    kind: 'rejected',
    description: 'Edgar declined the card: #{reason}',
    fix: 'Nothing to do; a card that needs work starts a new run when it changes.',
  },
  error_flow_followed: {
    kind: 'rejected',
    description:
      'Another part of this change was declined, so this part is not needed either: #{reason}',
    fix: 'Nothing to do; a card that needs work starts a new run when it changes.',
  },
  error_flow_decided: {
    kind: 'rejected',
    description: 'Nothing to change, as a person decided: #{reason}',
    fix: 'Nothing to do; start a new run from the card if the decision changes.',
  },
  error_plan_rejected: {
    kind: 'rejected',
    description: 'The plan still turned out wrong after planning again twice: #{reason}',
    fix: 'Make the card say more about the change it needs, then start a new run.',
  },
  error_change_covered: {
    kind: 'conflict',
    description:
      '"#{title}" already makes the same change to the same lines (#{pull}): a pull request merged since the base of the run, or one closed without merging lately. Nothing was pushed.',
    fix: 'Nothing to do; read that pull request. If a change closed without merging is still needed, reply on the card naming that pull request and say why.',
  },
  error_change_unknown: {
    kind: 'unavailable',
    description:
      '"#{title}" changes a file this run changes, and its lines there could not be read, so it was not counted as the same change.',
    fix: 'Nothing to do; the run went on. Read both changes if they look alike.',
  },
  error_open_unread: {
    kind: 'unavailable',
    description:
      'Some open pull requests were not read (#{what}), so a change among them may not have been seen.',
    fix: 'Nothing to do; the run went on. Read the open pull requests if one may make the same change.',
  },
  error_open_stale: {
    kind: 'conflict',
    description:
      '"#{title}" may make the same change but has not been updated in #{days} days, so the run did not wait for it.',
    fix: 'Nothing to do; the run went on. Close that pull request if it is abandoned.',
  },
  error_wait_released: {
    kind: 'conflict',
    description:
      '"#{title}" no longer holds this run: it ended, parked, or no longer changes the same files, so the run went on.',
    fix: 'Nothing to do; the run went on. Read that run if it parked, and retry or cancel it.',
  },
  error_wait_end_unread: {
    kind: 'unavailable',
    description:
      'The end a wait kept could not be read (#{reason}), so the run went back to the merge wait without it.',
    fix: 'Nothing to do; the run went on, and the merge wait ends by the other end it kept, or by its own length.',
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
    description:
      "The agent's reply could not be read, even after it was sent back once. A retry from the run's page sends it again.",
    fix: 'Retry the run from its page. If the reply is refused again, report the run with what was wrong: #{where}: #{reason}',
  },
  error_flow_state_invalid: {
    kind: 'internal',
    description: 'The stored state of a step does not match its shape.',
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
  error_checks_environment: {
    kind: 'unavailable',
    description:
      'The checks fail without my change too, so their environment is broken, not the change: #{checks} failed on the base commit with #{lines}.',
    fix: 'Fix the environment the checks run in, such as a service or a tool they need, then retry the run from its page.',
  },
  error_dependency_unresolved: {
    kind: 'rejected',
    description:
      'The change asks for a dependency version that no release in its registry satisfies: #{requirements}',
    fix: 'Write a version that exists in the registry. When no release fixes the problem yet, leave the version as it was and say so; never write an open range such as >1.2.3 to get past a pin.',
  },
  error_registry_unavailable: {
    kind: 'unavailable',
    description: '#{registry} did not answer when asked for the releases of #{name}.',
    fix: 'Nothing to do; the step asks again. If it keeps failing, check that the server reaches #{registry}.',
  },
  error_registry_rate_limited: {
    kind: 'rate_limited',
    description: '#{registry} limited the requests for the releases of #{name}.',
    fix: 'Nothing to do; the step asks again later.',
  },
  error_registry_unexpected: {
    kind: 'internal',
    description: '#{registry} answered #{status} when asked for the releases of #{name}.',
    fix: 'Retry the run from its page. If it fails again, report the run with this answer.',
  },
  error_registry_bad_answer: {
    kind: 'internal',
    description: 'The releases #{registry} listed for #{name} could not be read.',
    fix: 'Retry the run from its page. If it fails again, report the run with this answer.',
  },
  error_registry_too_large: {
    kind: 'internal',
    description:
      'The releases #{registry} listed for #{name} are larger than #{bytes} bytes, so they were not read.',
    fix: 'Retry the run from its page. If it fails again, report the run with this answer.',
  },
  error_dependency_check_stopped: {
    kind: 'unavailable',
    description: 'The dependency check stopped before every registry answered: #{reason}.',
    fix: 'Nothing to do; the step checks again.',
  },
  error_registry_fetch_refused: {
    kind: 'internal',
    description: 'The server refused to ask #{registry} for the releases of #{name}.',
    fix: 'Report this run; the registry is missing from the hosts the server may reach.',
  },
  error_change_empty: {
    kind: 'rejected',
    description: 'The change holds no file to commit: the code is as it was.',
    fix: 'Send the run back with what to change, if the code still needs a change.',
  },
  error_review_unread: {
    kind: 'rejected',
    description: 'My review could not read the change, so it was not reviewed.',
    fix: 'Answer in the thread to try again, or make the change by hand.',
  },
  error_revision_stopped: {
    kind: 'rejected',
    description:
      'A person answered stop to the question before the push, so nothing was pushed to the pull request.',
    fix: 'Comment on the pull request again when the change should be made.',
  },
  error_review_blocked: {
    kind: 'rejected',
    description: 'My review still blocks this change.',
    fix: 'Answer in the thread with how to settle what the review found, or make the change by hand.',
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
    description:
      'The run stopped at #{question} without a pull request: Edgar decided to stop and said why on the card, or a person answered stop.',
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
    description:
      "A review's fix changes a protected or forge configuration file of the pull request: #{paths}.",
    fix: "Edgar never changes those files in a pull request it reviews; make that change by hand. A card's change or a revision is never stopped by a protected path.",
  },
  error_never_edit_path: {
    kind: 'denied',
    description:
      'The change touches paths the project marks never_edit, so Edgar did not push it: #{paths}.',
    fix: 'A person makes any change to those paths by hand; nothing was pushed. Edgar never reads or edits them.',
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
      'Pull request #{number} could not catch up with its base, and Edgar stopped, since another try would fail the same way, or a person answered stop; the run ended and the pull request stays open.',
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
    fix: 'Fix what the reason names, such as merging its base branch into it; a new push to it, or a new comment that asks for a review, then starts a new review.',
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
  error_pull_default_branch: {
    kind: 'denied',
    description:
      'Pull request #{number} comes from #{branch}, the default branch, so Edgar does not push fixes to it.',
    fix: 'Open the pull request from its own branch, not from #{branch}.',
  },
  error_evidence_invalid: {
    kind: 'internal',
    description: 'The evidence from #{mount} does not match its contract: #{reason}',
    fix: 'Update the extension behind #{mount}; this is a bug in the extension.',
  },
  error_evidence_threw: {
    kind: 'internal',
    description: 'The evidence provider #{mount} threw: #{reason}',
    fix: 'Update the extension behind #{mount}; this is a bug in the extension.',
  },
  error_evidence_late: {
    kind: 'unavailable',
    description: 'The evidence provider #{mount} did not answer in its time.',
    fix: 'Make the provider faster, or unmount #{mount}.',
  },
  error_body_unwritten: {
    kind: 'unavailable',
    description:
      'The description of the pull request could not be written with the new evidence when CI stopped (#{reason}).',
    fix: 'Nothing to do; the pull request keeps its last description, and the run ends as it would have.',
  },
  error_evidence_unshown: {
    kind: 'unavailable',
    description:
      'The checkout of the pull request held a fix that was not pushed, so #{mount} was not asked to show the pull request.',
    fix: 'Nothing to do; the review says the evidence is missing, and the next push takes it.',
  },
  error_evidence_unread: {
    kind: 'unavailable',
    description: 'The change #{mount} was asked to show again could not be read (#{reason}).',
    fix: 'Nothing to do; the pull request says the evidence is missing, and the next push takes it again.',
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
