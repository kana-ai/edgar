import type { ErrorCatalog } from '@edgar/core';

/** Every failure the engine package returns, by code. */
export const errors = {
  error_feed_item_invalid: {
    kind: 'invalid',
    description: 'Item #{item} was skipped: its #{field} does not fit its column.',
    fix: 'Nothing to do for the rest of the feed; fix the item upstream, and its next version is read again.',
  },
  error_feed_not_found: {
    kind: 'not_found',
    description: 'Project #{project} has no feeder on the #{mount} mount.',
    fix: 'Check the mount name in the project file, or name the mount with --mount.',
  },
  error_feed_ambiguous: {
    kind: 'invalid',
    description: 'Project #{project} has feeders on more than one mount: #{mounts}.',
    fix: 'Name the mount the card comes from with --mount.',
  },
  error_feed_paused: {
    kind: 'conflict',
    description: 'The #{mount} feeder of project #{project} is paused.',
    fix: 'Resume it with edgar feeds resume #{project} #{mount}, then ask again.',
  },
  error_card_not_found: {
    kind: 'not_found',
    description: 'The #{mount} feeder found no card #{card}.',
    fix: 'Check the card id or link, and that the feeder may read it.',
  },
  error_card_closed: {
    kind: 'conflict',
    description: 'Card #{card} is closed, so no run starts for it.',
    fix: 'Reopen the card upstream, then ask again.',
  },
  error_card_own: {
    kind: 'rejected',
    description: 'Card #{card} was written by Edgar itself, so no run starts for it.',
    fix: 'Nothing to do: Edgar never works on its own cards.',
  },
  error_card_unanswered: {
    kind: 'unavailable',
    description: 'The #{mount} feeder did not answer in time while it read card #{card}.',
    fix: 'Ask again in a minute; if it keeps failing, check the mount with edgar doctor.',
  },
  error_card_unsupported: {
    kind: 'rejected',
    description: 'The #{mount} feeder cannot read one card on its own.',
    fix: 'Wait for the next poll to read the card, or use a mount whose feeder can, such as linear or github.',
  },
  error_card_retext_unsupported: {
    kind: 'rejected',
    description: 'The #{mount} tracker cannot replace the text of a card Edgar filed there.',
    fix: 'Nothing to do for its cards; their text stays as it was filed.',
  },
  error_card_retext_unconfirmed: {
    kind: 'unavailable',
    description: 'The #{mount} tracker did not confirm the new text of card #{card}.',
    fix: 'Nothing to do: the next poll that reads the card keeps its text as it stands, and no run starts from it.',
  },
  error_card_retext_busy: {
    kind: 'conflict',
    description:
      'A poll read card #{card} while its text was being refreshed, so nothing was written.',
    fix: 'Refresh it again; the next refresh looks at the card once more.',
  },
  error_card_after_unknown: {
    kind: 'not_found',
    description: 'No card Edgar filed has the id #{card} to go on after.',
    fix: 'Pass the after value an earlier answer named, or leave it out to start from the first card.',
  },
  error_failure_cursor_invalid: {
    kind: 'invalid',
    description: 'The saved position of the #{mount} failure feed cannot be read.',
    fix: 'Reset the feed cursor; the next poll reads the newest failures again.',
  },
  error_notice_invalid: {
    kind: 'invalid',
    description: 'The notice in outbox row #{row} does not match the shape a notice must have.',
    fix: 'Queue notices with enqueueNotice so they are stored in the shape the notifier reads.',
  },
  error_notice_unknown: {
    kind: 'conflict',
    description:
      'The notice in outbox row #{row} is of a kind or shape this release does not know, as one from a newer release.',
    fix: 'Nothing to do: the outbox tries it again later, and a worker on the newer release posts it.',
  },
  error_silence_invalid: {
    kind: 'invalid',
    description: 'The finding to close in outbox row #{row} does not match the shape it must have.',
    fix: 'Queue a finding to close with enqueueSilence so it is stored in the shape the delivery reads.',
  },
  error_silence_unrecorded: {
    kind: 'unavailable',
    description:
      'A finding of the #{mount} mount was closed in its scanner, but the decision could not be kept for newer records of it.',
    fix: 'Let the outbox try again: it closes the finding again, which changes nothing in the scanner, and then keeps the decision.',
  },
  error_silence_unsupported: {
    kind: 'conflict',
    description:
      'The #{mount} mount of this worker cannot close a finding in its scanner, so the finding is still open.',
    fix: 'During an update, nothing to do: the outbox tries again, and a worker whose mount can close findings closes it. Otherwise set upstream = true on a mount whose feeder can close findings, such as a github mount with feed = "dependabot", or close the finding in the scanner by hand.',
  },
  error_outbox_unroutable: {
    kind: 'conflict',
    description:
      'No subscriber in this release delivers outbox row #{row} for #{subscriber}, as one from a newer release.',
    fix: 'Nothing to do during an update: the outbox tries it again later, and a worker on the newer release delivers it.',
  },
  error_notice_thread_missing: {
    kind: 'not_found',
    description: 'The question #{question} has no thread, so its update has nowhere to go.',
    fix: 'Nothing to do for this update; the question was never posted.',
  },
  error_notice_announcement_pending: {
    kind: 'unavailable',
    description:
      'The announcement of the pull request #{pull} has not posted yet, so its review done waits to reply under it.',
    fix: 'Nothing to do: the review done posts under the announcement once it posts; when it fails for good, or still waits at the last attempt of the review done, the review done posts without it.',
  },
  error_notice_unreachable: {
    kind: 'not_found',
    description:
      'Nobody can be reached for the message in outbox row #{row}: the person it is for has no chat account linked, left, or hears it nowhere.',
    fix: 'Answer on the card, the pull request or the run page; the run journal names this row.',
  },
  error_engine_move_refused: {
    kind: 'conflict',
    description: 'A #{machine} cannot move from #{from} to #{to}.',
    fix: 'Read the current status again and choose a move its table allows.',
  },
  error_run_not_found: {
    kind: 'not_found',
    description: 'The run #{run} does not exist.',
    fix: 'Check the run id.',
  },
  error_run_not_parked: {
    kind: 'conflict',
    description:
      'The run #{run} is #{status}; only a parked run or one waiting on a person can be sent back to a stage.',
    fix: 'Wait until the run asks a person, or retry it as a new run.',
  },
  error_run_stage_unreached: {
    kind: 'conflict',
    description: 'The run #{run} never reached stage #{stage}, so it cannot go back to it.',
    fix: 'Choose a stage the run has already been through.',
  },
  error_run_step_closed: {
    kind: 'conflict',
    description: 'The run #{run} parked between steps, so no open step can be sent back.',
    fix: 'Retry the run as a new run.',
  },
  error_run_moved: {
    kind: 'conflict',
    description:
      'The run #{run} moved underneath this write; it is #{status} at epoch #{epoch} now.',
    fix: 'Read the run again and act on its current state; another holder may own it.',
  },
  error_lease_lost: {
    kind: 'conflict',
    description: 'The lease on run #{run} is no longer held at epoch #{epoch}.',
    fix: 'Stop work on the run; another worker holds it now.',
  },
  error_run_cancel_requested: {
    kind: 'conflict',
    description: 'A cancel was asked for run #{run}, so it may not move on.',
    fix: 'Nothing to do; the holder cancels the run.',
  },
  error_lease_renewed: {
    kind: 'conflict',
    description: 'The lease on run #{run} was renewed before it could be reaped.',
    fix: 'Nothing to do; the holder is alive.',
  },
  error_wait_timed_out: {
    kind: 'rejected',
    description: 'The run waited on a #{wait} past its limit.',
    fix: 'Start the run again, or answer sooner next time.',
  },
  error_step_call_timed_out: {
    kind: 'unavailable',
    description: 'Nothing answered within #{seconds} s while working on #{target}.',
    fix: 'EDGAR tries again on its own; when every try runs out of time, retry the run from its page.',
  },
  error_step_unanswered: {
    kind: 'unavailable',
    description:
      'The last try on #{target} got no answer, and what it would have done is not there.',
    fix: 'Retry the run from its page.',
  },
  error_step_input_invalid: {
    kind: 'invalid',
    description: 'The stored input of step #{step} does not match its schema.',
    fix: 'Retry the run from this stage after fixing the step that produced the input.',
  },
  error_step_output_invalid: {
    kind: 'internal',
    description: 'Step #{step} returned an output that is not JSON or does not match its schema.',
    fix: 'Fix the step so it returns what its output schema declares.',
  },
  error_step_threw: {
    kind: 'internal',
    description: 'Step #{step} threw instead of returning a result: #{reason}',
    fix: 'Fix the step so it returns its failures as results. Only this run failed; the worker and its other runs went on.',
  },
  error_owed_unroutable: {
    kind: 'not_found',
    description:
      'No mounted tracker takes writes for #{mount}, so the #{slot} write had nowhere to go.',
    fix: 'During an update, nothing to do: the write is tried again, and a worker with the newer settings sends it. Otherwise mount an extension with a tracker under #{mount}, or have a feeder read from it, then resend the write.',
  },
  error_owed_slot_unknown: {
    kind: 'conflict',
    description:
      'The #{slot} write for #{target} uses a slot this release does not know, as one from a newer release.',
    fix: 'Nothing to do during an update: the write is tried again later, and a worker on the newer release sends it.',
  },
  error_owed_unwritable: {
    kind: 'invalid',
    description: 'The #{slot} write for #{target} does not fit what a tracker takes.',
    fix: 'Report it; the step that owed the write gave a card, slot or value no tracker accepts.',
  },
  error_owed_not_found: {
    kind: 'not_found',
    description: 'There is no owed write #{write}.',
    fix: 'Check the write id; the run journal names it on its delivery_dead event.',
  },
  error_delivery_lease_lost: {
    kind: 'conflict',
    description: 'The #{lane} row #{row} is no longer leased to this sender.',
    fix: 'Nothing to do; another sender owns the row now.',
  },
  error_delivery_threw: {
    kind: 'internal',
    description: 'The #{lane} sender threw on row #{row} instead of returning a result: #{reason}',
    fix: 'Fix the sender so it returns its failures as results. Only this row failed; the drain and its other rows went on.',
  },
  error_workflow_name_invalid: {
    kind: 'invalid',
    description: 'The workflow name "#{workflow}" is not lowercase words joined by dots or dashes.',
    fix: 'Rename the workflow, for example "proof.once-only".',
  },
  error_workflow_steps_empty: {
    kind: 'invalid',
    description: 'The workflow #{workflow} has no steps.',
    fix: 'Give the workflow at least one step.',
  },
  error_workflow_step_name_invalid: {
    kind: 'invalid',
    description: 'The step name "#{step}" in #{workflow} is not lowercase words joined by dashes.',
    fix: 'Rename the step, for example "open-pull-request".',
  },
  error_work_paused: {
    kind: 'conflict',
    description: 'New work is paused already.',
    fix: 'Resume it first, or leave the pause that is open.',
  },
  error_work_not_paused: {
    kind: 'not_found',
    description: 'New work is not paused, so there is nothing to resume.',
    fix: 'Pause new work first, or carry on: new runs start as they come.',
  },
  error_replay_asked: {
    kind: 'conflict',
    description:
      'The replay stopped at #{step}, where it would ask a person; a replay asks nobody.',
    fix: 'Read the question on the run page. Replay a run whose card needs no answer, or answer the question on the real run of the card.',
  },
  error_run_without_card: {
    kind: 'invalid',
    description: 'The run #{run} has no card, so a pause cannot allow its card.',
    fix: 'Name a run that came from a card, such as one a feeder started.',
  },
  error_card_not_allowed: {
    kind: 'not_found',
    description:
      'The open pause does not allow the card #{ticket} of the run #{run} in the project of that run.',
    fix: 'Run edgar pause show to list the allowed cards. After a card moved to another project, name a run of the card in the project it moved to.',
  },
  error_claims_held: {
    kind: 'conflict',
    description: 'Claims are held already.',
    fix: 'Release the hold that is open first, or keep it: no worker claims a run while it is on.',
  },
  error_claims_busy: {
    kind: 'unavailable',
    description: 'Claim passes under way did not end within 4 seconds, so claims are not held.',
    fix: 'Try again in a moment.',
  },
  error_claims_not_held: {
    kind: 'not_found',
    description: 'Claims are not held, so there is nothing to release.',
    fix: 'Hold claims first, or carry on: workers claim runs as they come.',
  },
  error_workflow_trigger_conflict: {
    kind: 'invalid',
    description: 'The workflows #{first} and #{second} both start on #{trigger}.',
    fix: 'Mount one workflow for each trigger: remove one of the two, or the extension that brings it.',
  },
  error_workflow_step_duplicate: {
    kind: 'invalid',
    description: 'The workflow #{workflow} names the step #{step} twice.',
    fix: 'Give every step its own name.',
  },
  error_workflow_stage_invalid: {
    kind: 'invalid',
    description:
      'The step #{step} in #{workflow} has stage #{stage}, which is below the stage before it.',
    fix: 'Number stages from 0 and never go back to an earlier stage.',
  },
  error_workflow_retry_invalid: {
    kind: 'invalid',
    description:
      'The step #{step} in #{workflow} has a retry policy that is not whole, positive and in order.',
    fix: 'Use 1 to 10 attempts and whole base and cap seconds with the cap at or above the base.',
  },
  error_workflow_timeout_invalid: {
    kind: 'invalid',
    description: 'The wait step #{step} in #{workflow} has no positive whole timeout.',
    fix: 'Set timeoutSeconds to a whole number of seconds above 0; only a person wait may set null for no limit.',
  },
  error_workflow_jump_unknown: {
    kind: 'invalid',
    description: 'The step #{step} in #{workflow} may jump to #{goto}, which is not a step of it.',
    fix: 'Jump only to a step the workflow names.',
  },
  error_run_budget_spent: {
    kind: 'rejected',
    description: 'The run has spent its budget.',
    fix: 'Raise the run budget, or cancel the run.',
  },
  error_agent_ended: {
    kind: 'rejected',
    description: 'The agent of step #{step} ended its turn #{outcome} without a recorded failure.',
    fix: 'Read the session transcript, then retry the run from this stage.',
  },
  error_run_workflow_changed: {
    kind: 'conflict',
    description:
      'Edgar was updated while this run was in flight and its steps changed; retry it to start again from its last stage.',
    fix: 'Retry the run from its last stage; the retry runs the steps of #{workflow} as they are now.',
  },
  error_run_deadline_passed: {
    kind: 'rejected',
    description: 'The run passed its deadline at #{deadline}.',
    fix: 'Start a new run with a later deadline.',
  },
  error_extension_state_conflict: {
    kind: 'conflict',
    description: 'Key #{key} of #{mount} changed since it was read, so the write was not kept.',
    fix: 'Read the key again and write from its current value and version.',
  },
  error_extension_state_invalid: {
    kind: 'invalid',
    description: 'Key #{key} of #{mount} was not written: #{reason}.',
    fix: 'Write a JSON value of at most 1 MiB under a key of 1 to 200 characters.',
  },
} as const satisfies ErrorCatalog;
