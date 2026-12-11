# Database schema (`server/workforce/migrations.ts`, migration v1)

SQLite via `node:sqlite`, one file per installation, `schema_migrations` tracks applied versions.

**Typed tables**: `organizations` (kill_switch), `users` (role CHECK), `employees`, `tasks` (state, priority,
dependencies, deadline, checkpoint, evidence, attempts, `version` for optimistic concurrency; partial unique index on
`(org_id, idempotency_key)`), `task_events`, `memories`, `workflows`, `workflow_versions` (status CHECK
draft/tested/approved/production/retired/rejected, digest), `workflow_executions` (unique `(org_id, run_key)`),
`side_effects` (PK `(org_id, effect_key)`), `computer_sessions`, `permissions`, `policies`, `approvals`,
`credential_refs`, `usage_metrics` (`tokens_known`), `audit_events` (`prev_hash`, `hash`), `awareness_seen`,
`trace_spans`.

**Generic tables** (`id, org_id, name, data JSON, created_at, updated_at`), reserved for areas not yet built out:
departments, roles, skills, skill_versions, application_skills, knowledge, runtimes, providers, conversations,
messages, call_sessions, automations, schedules, packages, package_versions, marketplace_listings, installations (used
by package install), license_entitlements, evaluations, evaluation_results, kpis, computers.

## Migration v2
`user_identities (org_id, identity, user_id)` maps app sign-ins to users. `email_seen (org_id, mailbox, uid_validity,
last_uid)` is the IMAP watcher cursor.

## Migration v3 (communication workspace)
`comm_connections`, `comm_conversations` (unique per connection and external id), `comm_messages` (unique per
conversation and fingerprint, which is the inbound dedup), `comm_drafts`, `comm_sends` (the rate-limit and duplicate
ledger) and `comm_settings` (the messaging policy JSON per org). See MESSAGING-INTELLIGENCE.md.

## Migration v4 (chat-first)
`employee_bots (org_id, employee_id, bot_id, thread_id)` links each employee to its upstream bot and thread.

## Migration v5 (agent tools)
`employee_tool_tokens (org_id, employee_id, token_hash, server_name)`: the SHA-256 of each employee's MCP bearer token
(the token itself lives only in upstream's stored MCP server entry for that bot) and the stored server's name.
