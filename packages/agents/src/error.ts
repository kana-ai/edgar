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
  error_embedding_unexpected: {
    kind: 'internal',
    description: 'The embedding provider answered with status #{status}.',
    fix: 'Try again; report the status if it persists.',
  },
} as const satisfies ErrorCatalog;
