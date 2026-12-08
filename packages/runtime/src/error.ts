import type { ErrorCatalog } from '@edgar/core';

/** Every failure the runtime package returns, by code. */
export const errors = {
  error_guard_unreachable: {
    kind: 'unavailable',
    description: 'The guard of session #{session} does not answer on #{socket}.',
    fix: 'Start the guard for the session before its runtime; a session never runs without it.',
  },
  error_runtime_unauthenticated: {
    kind: 'unauthenticated',
    description: 'The model provider refused the credential of #{runtime}.',
    fix: 'Sign the runtime in again, or set a valid key for its provider in the workspace .env.',
  },
  error_runtime_rate_limited: {
    kind: 'rate_limited',
    description: 'The model provider is limiting requests from #{runtime}.',
    fix: 'Wait and try again.',
  },
  error_runtime_overloaded: {
    kind: 'unavailable',
    description: 'The model provider of #{runtime} is overloaded.',
    fix: 'Try again later.',
  },
  error_runtime_refused: {
    kind: 'rejected',
    description: "The model of #{runtime} refused the task under its provider's usage policy.",
    fix: 'Nothing to change in the run: Edgar tries the fallback model first. When that refuses too, a person does the task or rewords the card.',
  },
  error_runtime_context_too_long: {
    kind: 'invalid',
    description: 'The conversation of #{runtime} no longer fits the model context.',
    fix: 'Start a new session, or compact the conversation first.',
  },
  error_runtime_command_too_large: {
    kind: 'invalid',
    description:
      "A turn's command line holds #{bytes} bytes in #{part}, past the #{limit} bytes Linux takes, so the agent's program would not start.",
    fix: 'Give the agent less to read at once: shorter skills, repository guidance or check output.',
  },
  error_runtime_binary_missing: {
    kind: 'unavailable',
    description: 'The program #{binary} that #{runtime} runs is not installed.',
    fix: 'Install #{binary} on the host, at the pinned version.',
  },
  error_runtime_version_unsupported: {
    kind: 'unavailable',
    description: '#{binary} is version #{found}; #{runtime} needs #{expected}.',
    fix: 'Install #{binary} at version #{expected}.',
  },
  error_runtime_not_defined: {
    kind: 'invalid',
    description: 'The runtime an extension provides was not made by defineRuntime.',
    fix: 'Wrap the runtime in defineRuntime from @edgar/runtime.',
  },
  error_runtime_resume_unsupported: {
    kind: 'invalid',
    description: 'The runtime #{runtime} cannot resume a session.',
    fix: 'Start a fresh session and give it the task again.',
  },
  error_runtime_conversation_lost: {
    kind: 'not_found',
    description: '#{runtime} no longer has the conversation of the session it was asked to resume.',
    fix: 'Nothing to do: the step starts a new session with its task.',
  },
  error_runtime_budget_stopped: {
    kind: 'rate_limited',
    description: 'The session of #{runtime} reached its spending cap.',
    fix: 'Raise the cap of the session or the run, or start a new run.',
  },
  error_runtime_read_only: {
    kind: 'invalid',
    description: '#{runtime} runs read-only sessions only; agent #{agent} asks to write.',
    fix: 'Give #{agent} a runtime with a pre-tool hook, or make it read-only.',
  },
  error_runtime_silent: {
    kind: 'internal',
    description:
      'The session of #{runtime} sent nothing for #{minutes} minutes, so Edgar stopped its turn.',
    fix: 'Nothing to do: Edgar tries the step again and resumes the session. When it falls silent again, read the last tool call in the session transcript.',
  },
  error_runtime_timed_out: {
    kind: 'unavailable',
    description:
      'The step #{step} ran for #{minutes} minutes, its limit, so Edgar stopped its session.',
    fix: 'Give the step more time with timeout_minutes under [stages.#{step}] in the project edgar.toml, or split the work into smaller cards.',
  },
  error_runtime_setup_failed: {
    kind: 'unavailable',
    description:
      '#{runtime} could not set itself up in its session sandbox, so it asked the model nothing.',
    fix: 'Check that each session unit has a private /tmp and /var/tmp and that its agent user can write its home; report it if it persists.',
  },
  error_runtime_unexpected: {
    kind: 'internal',
    description: '#{runtime} failed in a way Edgar does not classify.',
    fix: 'Read the cause in the session transcript; report it if it persists.',
  },
  error_shell_unparseable: {
    kind: 'invalid',
    description: 'The shell line cannot be read at character #{at}: #{reason}',
    fix: 'Write the command without that construct; the guard denies what it cannot read.',
  },
  error_sandbox_unenforceable: {
    kind: 'unavailable',
    description: 'This host cannot enforce #{property} for session units.',
    fix: 'Run edgard on a host with systemd and cgroup v2 that enforces #{property}; Edgar never weakens a policy.',
  },
  error_credential_missing: {
    kind: 'unavailable',
    description: 'No credential for #{host} is set, or every one is resting after a limit.',
    fix: 'Add a credential for #{host} to the workspace .env, or wait for a limit to reset; Edgar holds credentials in memory only.',
  },
  error_credential_key_missing: {
    kind: 'unavailable',
    description: 'EDGAR_SECRET_KEY is not set, so member credentials cannot be stored or read.',
    fix: 'Set EDGAR_SECRET_KEY to 32 random bytes in base64, such as the output of openssl rand -base64 32.',
  },
  error_credential_key_invalid: {
    kind: 'invalid',
    description: 'EDGAR_SECRET_KEY holds #{bytes} bytes; it must hold exactly 32, in base64.',
    fix: 'Set EDGAR_SECRET_KEY to 32 random bytes in base64, such as the output of openssl rand -base64 32.',
  },
  error_credential_unreadable: {
    kind: 'invalid',
    description: 'Stored credential #{credential} cannot be decrypted with EDGAR_SECRET_KEY.',
    fix: 'Set EDGAR_SECRET_KEY back to the key the credential was stored with, or remove it and add it again.',
  },
  error_credential_not_found: {
    kind: 'not_found',
    description: 'You have no stored credential #{credential}.',
    fix: 'Run edgar credentials list and use the id of one of your own credentials.',
  },
  error_credential_member_only: {
    kind: 'denied',
    description: 'Only a signed-in member can list, store, test or remove a credential.',
    fix: 'Call this route signed in as the member who owns the credential, not through the local socket.',
  },
  error_credential_login_invalid: {
    kind: 'invalid',
    description: 'The login cannot be read: #{reason}.',
    fix: "Send the whole login file the provider's sign-in writes.",
  },
  error_credential_refused: {
    kind: 'rejected',
    description: 'The provider #{provider} refused the credential with HTTP #{status}.',
    fix: "Use a live API key from the provider console, or a fresh subscription from the provider's own sign-in.",
  },
  error_credential_check_failed: {
    kind: 'unavailable',
    description: 'The check call to #{provider} answered HTTP #{status}.',
    fix: 'Try again later; nothing was changed.',
  },
  error_upstream_unreachable: {
    kind: 'unavailable',
    description: 'The model provider at #{host} could not be reached.',
    fix: 'Check the network of the host; the request may be sent again.',
  },
  error_proxy_request_refused: {
    kind: 'denied',
    description: 'The model proxy refused the request: #{reason}.',
    fix: 'Send plain model calls only: client tools, inline text and images; sessions reach no outside host but the model proxy and the registry proxy, so provider-side tools, MCP servers, files and URL sources are refused.',
  },
  error_tunnel_refused: {
    kind: 'denied',
    description: 'The registry proxy refused the request: #{reason}.',
    fix: "Reach only the package registries the workspace's [sandbox] registry_hosts names, with CONNECT to host:443; sessions reach no other outside host.",
  },
  error_tunnel_busy: {
    kind: 'rate_limited',
    description: 'The registry proxy already holds #{limit} tunnels.',
    fix: 'Try again when a download finishes.',
  },
  error_tunnel_unreachable: {
    kind: 'unavailable',
    description: 'The registry #{host} could not be reached: #{reason}',
    fix: 'Try again later; the registry or the network of the host is down.',
  },
  error_proxy_request_too_large: {
    kind: 'invalid',
    description: 'The model request is #{bytes} bytes, over the proxy limit of #{limit} bytes.',
    fix: 'Send a smaller request: compact the conversation or attach fewer or smaller images.',
  },
  error_proxy_upstream_refused: {
    kind: 'rejected',
    description: 'The model provider answered a session call with status #{status}: #{reason}.',
    fix: 'Read the reason; a client that retries the call without what was refused needs no action.',
  },
  error_price_missing: {
    kind: 'not_found',
    description: 'No price for #{model} is in force at #{at}.',
    fix: 'Add a dated row for #{model} to prices, citing the provider page it comes from.',
  },
  error_cost_overflow: {
    kind: 'internal',
    description:
      'The cost of request #{request} does not fit a safe whole number of micro-dollars.',
    fix: 'Check the token counts the provider reported for #{request}.',
  },
  error_spill_failed: {
    kind: 'unavailable',
    description: 'A large tool output could not be written to #{folder}.',
    fix: 'Check that #{folder} exists and that edgard may write there.',
  },
  error_slot_lost: {
    kind: 'conflict',
    description: 'The slot of run #{run} at #{path} is no longer a checkout.',
    fix: 'Remove the slot and create it again from the mirror.',
  },
  error_slot_not_at_base: {
    kind: 'conflict',
    description:
      'The slot of run #{run} holds work at #{head}, not on the base #{base} asked for, so it was left as it is.',
    fix: 'Retry the run from the start, which makes a fresh checkout.',
  },
  error_slot_home_failed: {
    kind: 'unavailable',
    description: 'The session home folder #{path} could not be made a real folder.',
    fix: 'Check that edgard owns the slot and may write in its .git folder.',
  },
  error_git_failed: {
    kind: 'unavailable',
    description: 'git #{operation} failed for #{target}.',
    fix: 'Check that the repository exists and that the host can reach it.',
  },
  error_edit_no_match: {
    kind: 'invalid',
    description: 'The text to replace is not in #{path}.',
    fix: 'Read #{path} again and copy the exact text to replace.',
  },
  error_edit_ambiguous: {
    kind: 'invalid',
    description: 'The text to replace appears #{count} times in #{path}.',
    fix: 'Include more surrounding lines so the text appears exactly once.',
  },
  error_path_outside: {
    kind: 'not_found',
    description: 'There is no file #{path} in this checkout.',
    fix: 'Name a file inside the checkout, relative to its root.',
  },
  error_path_unreadable: {
    kind: 'unavailable',
    description: 'The file #{path} could not be read or written: #{reason}',
    fix: 'Check that the service user can read and write the folder that holds #{path}.',
  },
  error_tool_input: {
    kind: 'invalid',
    description: 'The input of #{tool} is invalid: #{reason}',
    fix: 'Send the input in the shape the tool describes.',
  },
  error_tool_failed: {
    kind: 'unavailable',
    description: '#{tool} could not run: #{reason}',
    fix: 'Check the file and try again.',
  },
  error_sandbox_invalid: {
    kind: 'invalid',
    description: 'The session unit cannot be built: #{reason}',
    fix: 'Give #{field} a valid value.',
  },
} as const satisfies ErrorCatalog;
