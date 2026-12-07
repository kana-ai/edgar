import type { Migration } from 'kysely/migration';
import * as roles from '../../migrations/0001_roles';
import * as extensions from '../../migrations/0002_extensions';
import * as workspace from '../../migrations/0003_workspace';
import * as engine from '../../migrations/0004_engine';
import * as delivery from '../../migrations/0005_delivery';
import * as agents from '../../migrations/0006_agents';
import * as runtime from '../../migrations/0007_runtime';
import * as feeds from '../../migrations/0008_feeds';
import * as retention from '../../migrations/0009_retention';
import * as loops from '../../migrations/0010_step_loops';
import * as people from '../../migrations/0011_people';
import * as returns from '../../migrations/0012_returns';
import * as questions from '../../migrations/0013_questions';
import * as credentials from '../../migrations/0014_credentials';
import * as reviewerPrice from '../../migrations/0015_reviewer_price';
import * as chat from '../../migrations/0016_chat';
import * as judgePrice from '../../migrations/0017_judge_price';
import * as owedParent from '../../migrations/0018_owed_parent';
import * as fablePrice from '../../migrations/0019_fable_price';
import * as refusedSignals from '../../migrations/0020_refused_signals';
import * as chatgptLogins from '../../migrations/0021_chatgpt_logins';
import * as widePositions from '../../migrations/0022_wide_positions';
import * as runFingerprints from '../../migrations/0023_run_fingerprints';
import * as fallbackReviewerPrice from '../../migrations/0024_fallback_reviewer_price';
import * as decisions from '../../migrations/0025_decisions';
import * as pauses from '../../migrations/0026_pauses';
import * as publicImages from '../../migrations/0027_public_images';
import * as eventOrder from '../../migrations/0028_event_order';
import * as stackLeases from '../../migrations/0029_stack_leases';
import * as cardRequests from '../../migrations/0030_card_requests';
import * as feedItemStates from '../../migrations/0031_feed_item_states';
import * as runPriority from '../../migrations/0032_run_priority';
import * as runDeletes from '../../migrations/0033_run_deletes';
import * as extensionState from '../../migrations/0034_extension_state';
import * as runDeleteRetries from '../../migrations/0035_run_delete_retries';
import * as runMoves from '../../migrations/0036_run_moves';
import * as runCrashed from '../../migrations/0037_run_crashed';
import * as claimHolds from '../../migrations/0038_claim_holds';
import * as healthIndexes from '../../migrations/0039_health_indexes';
import * as unlentSubscriptions from '../../migrations/0040_unlent_subscriptions';
import * as schedules from '../../migrations/0041_schedules';
import * as noLending from '../../migrations/0042_no_lending';
import * as memberNames from '../../migrations/0043_member_names';
import * as costlessFailures from '../../migrations/0044_costless_failures';
import * as credentialHints from '../../migrations/0045_credential_hints';
import * as memberNotifications from '../../migrations/0046_member_notifications';
import * as auditLog from '../../migrations/0047_audit_log';
import * as memberRoles from '../../migrations/0048_member_roles';
import * as invitations from '../../migrations/0049_invitations';
import * as memberLastSeen from '../../migrations/0050_member_last_seen';
import * as chatNotices from '../../migrations/0051_chat_notices';
import * as feedPauses from '../../migrations/0052_feed_pauses';
import * as feedItemSightings from '../../migrations/0053_feed_item_sightings';
import * as shares from '../../migrations/0054_shares';
import * as feedItemSightingBackfill from '../../migrations/0055_feed_item_sighting_backfill';
import * as memberReviewLevel from '../../migrations/0056_member_review_level';
import * as credentialProviders from '../../migrations/0057_credential_providers';
import * as sessionRuntimes from '../../migrations/0058_session_runtimes';
import * as memoryVectors from '../../migrations/0059_memory_vectors';
import * as alertAuthors from '../../migrations/0060_alert_authors';
import * as signalAnswers from '../../migrations/0061_signal_answers';
import * as orphanRetries from '../../migrations/0062_orphan_retries';
import * as accessTokens from '../../migrations/0063_access_tokens';
import * as pauseAllowance from '../../migrations/0064_pause_allowance';
import * as outboxRunIndex from '../../migrations/0065_outbox_run_index';
import * as takenSignals from '../../migrations/0066_taken_signals';
import * as watchChecks from '../../migrations/0067_watch_checks';
import * as pauseAllowances from '../../migrations/0068_pause_allowances';
import * as incidentDays from '../../migrations/0069_incident_days';
import * as deliverySkipped from '../../migrations/0070_delivery_skipped';
import * as feedItemAssignees from '../../migrations/0071_feed_item_assignees';
import * as ownComments from '../../migrations/0072_own_comments';
import * as filedCards from '../../migrations/0073_filed_cards';
import * as oauthConnections from '../../migrations/0074_oauth_connections';
import * as watchSweepDeletes from '../../migrations/0075_watch_sweep_deletes';
import * as memberGrantDeletes from '../../migrations/0076_member_grant_deletes';
import * as filedCardText from '../../migrations/0077_filed_card_text';

/** Every migration by name, imported statically so a bundled release carries them. */
export const migrations: Readonly<Record<string, Migration>> = {
  '0001_roles': roles,
  '0002_extensions': extensions,
  '0003_workspace': workspace,
  '0004_engine': engine,
  '0005_delivery': delivery,
  '0006_agents': agents,
  '0007_runtime': runtime,
  '0008_feeds': feeds,
  '0009_retention': retention,
  '0010_step_loops': loops,
  '0011_people': people,
  '0012_returns': returns,
  '0013_questions': questions,
  '0014_credentials': credentials,
  '0015_reviewer_price': reviewerPrice,
  '0016_chat': chat,
  '0017_judge_price': judgePrice,
  '0018_owed_parent': owedParent,
  '0019_fable_price': fablePrice,
  '0020_refused_signals': refusedSignals,
  '0021_chatgpt_logins': chatgptLogins,
  '0022_wide_positions': widePositions,
  '0023_run_fingerprints': runFingerprints,
  '0024_fallback_reviewer_price': fallbackReviewerPrice,
  '0025_decisions': decisions,
  '0026_pauses': pauses,
  '0027_public_images': publicImages,
  '0028_event_order': eventOrder,
  '0029_stack_leases': stackLeases,
  '0030_card_requests': cardRequests,
  '0031_feed_item_states': feedItemStates,
  '0032_run_priority': runPriority,
  '0033_run_deletes': runDeletes,
  '0034_extension_state': extensionState,
  '0035_run_delete_retries': runDeleteRetries,
  '0036_run_moves': runMoves,
  '0037_run_crashed': runCrashed,
  '0038_claim_holds': claimHolds,
  '0039_health_indexes': healthIndexes,
  '0040_unlent_subscriptions': unlentSubscriptions,
  '0041_schedules': schedules,
  '0042_no_lending': noLending,
  '0043_member_names': memberNames,
  '0044_costless_failures': costlessFailures,
  '0045_credential_hints': credentialHints,
  '0046_member_notifications': memberNotifications,
  '0047_audit_log': auditLog,
  '0048_member_roles': memberRoles,
  '0049_invitations': invitations,
  '0050_member_last_seen': memberLastSeen,
  '0051_chat_notices': chatNotices,
  '0052_feed_pauses': feedPauses,
  '0053_feed_item_sightings': feedItemSightings,
  '0054_shares': shares,
  '0055_feed_item_sighting_backfill': feedItemSightingBackfill,
  '0056_member_review_level': memberReviewLevel,
  '0057_credential_providers': credentialProviders,
  '0058_session_runtimes': sessionRuntimes,
  '0059_memory_vectors': memoryVectors,
  '0060_alert_authors': alertAuthors,
  '0061_signal_answers': signalAnswers,
  '0062_orphan_retries': orphanRetries,
  '0063_access_tokens': accessTokens,
  '0064_pause_allowance': pauseAllowance,
  '0065_outbox_run_index': outboxRunIndex,
  '0066_taken_signals': takenSignals,
  '0067_watch_checks': watchChecks,
  '0068_pause_allowances': pauseAllowances,
  '0069_incident_days': incidentDays,
  '0070_delivery_skipped': deliverySkipped,
  '0071_feed_item_assignees': feedItemAssignees,
  '0072_own_comments': ownComments,
  '0073_filed_cards': filedCards,
  '0074_oauth_connections': oauthConnections,
  '0075_watch_sweep_deletes': watchSweepDeletes,
  '0076_member_grant_deletes': memberGrantDeletes,
  '0077_filed_card_text': filedCardText,
};
