// WorkforceOS schema. Migrations are append-only: a released migration is never edited, a change is a new entry.
// Every business table carries org_id; repositories in this module never read a row without it (tenant isolation).

export interface Migration { version: number; name: string; sql: string }

/** Tables whose rows are a tenant's own data; each has id, org_id, created_at, updated_at and a JSON data column. */
const GENERIC_TABLES = [
  "departments", "roles", "skills", "skill_versions", "application_skills", "knowledge", "runtimes", "providers",
  "conversations", "messages", "call_sessions", "automations", "schedules", "packages", "package_versions",
  "marketplace_listings", "installations", "license_entitlements", "evaluations", "evaluation_results", "kpis", "computers",
];

const generic = (table: string) => `
CREATE TABLE ${table} (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX ${table}_org ON ${table}(org_id);`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "core",
    sql: `
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kill_switch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','manager','operator','viewer')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX users_org ON users(org_id);
${GENERIC_TABLES.map(generic).join("\n")}
CREATE TABLE employees (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  state_reason TEXT,
  department_id TEXT,
  computer_id TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX employees_org ON employees(org_id);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  employee_id TEXT,
  parent_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  priority TEXT NOT NULL,
  state TEXT NOT NULL,
  level TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  deadline_at INTEGER,
  sla_ms INTEGER,
  idempotency_key TEXT,
  depends_on TEXT NOT NULL DEFAULT '[]',
  checkpoint TEXT,
  evidence TEXT NOT NULL DEFAULT '[]',
  input TEXT NOT NULL DEFAULT '{}',
  output TEXT,
  state_entered_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tasks_org_state ON tasks(org_id, state);
CREATE UNIQUE INDEX tasks_idempotency ON tasks(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE task_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  from_state TEXT,
  to_state TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX task_events_task ON task_events(task_id, seq);
CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  kind TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('employee','department','org')),
  owner_id TEXT,
  key TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  confidence REAL NOT NULL,
  version INTEGER NOT NULL,
  superseded_by TEXT,
  expires_at INTEGER,
  redacted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX memories_lookup ON memories(org_id, kind, scope, owner_id);
CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  intent TEXT NOT NULL,
  owner_employee_id TEXT,
  production_version INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX workflows_org ON workflows(org_id, intent);
CREATE TABLE workflow_versions (
  workflow_id TEXT NOT NULL REFERENCES workflows(id),
  version INTEGER NOT NULL,
  org_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','tested','approved','production','retired','rejected')),
  definition TEXT NOT NULL,
  digest TEXT NOT NULL,
  test_results TEXT NOT NULL DEFAULT '[]',
  approved_by TEXT,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, version)
);
CREATE TABLE workflow_executions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  task_id TEXT,
  employee_id TEXT,
  run_key TEXT NOT NULL,
  status TEXT NOT NULL,
  step_index INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT NOT NULL DEFAULT '{}',
  params TEXT NOT NULL DEFAULT '{}',
  evidence TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE UNIQUE INDEX workflow_executions_run_key ON workflow_executions(org_id, run_key);
CREATE TABLE side_effects (
  org_id TEXT NOT NULL,
  effect_key TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (org_id, effect_key)
);
CREATE TABLE computer_sessions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  holder_kind TEXT NOT NULL CHECK (holder_kind IN ('employee','human')),
  holder_id TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  released_at INTEGER,
  release_reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX computer_sessions_active ON computer_sessions(org_id, computer_id, released_at);
CREATE TABLE permissions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('employee','user','department')),
  subject_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  resource TEXT NOT NULL DEFAULT '*',
  granted_by TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX permissions_subject ON permissions(org_id, subject_kind, subject_id);
CREATE TABLE policies (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  rule TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  task_id TEXT,
  employee_id TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired')),
  required_role TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  expires_at INTEGER,
  decided_at INTEGER,
  decided_by TEXT,
  reason TEXT
);
CREATE INDEX approvals_org_status ON approvals(org_id, status);
CREATE TABLE credential_refs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  vault TEXT NOT NULL,
  vault_key TEXT NOT NULL,
  allowed_employees TEXT NOT NULL DEFAULT '[]',
  allowed_domains TEXT NOT NULL DEFAULT '[]',
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE usage_metrics (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  task_id TEXT,
  employee_id TEXT,
  level TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER,
  output_tokens INTEGER,
  tokens_known INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  workflow_reused INTEGER NOT NULL DEFAULT 0,
  human_intervention INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX usage_metrics_org ON usage_metrics(org_id, task_id);
CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX audit_org ON audit_events(org_id, seq);
CREATE TABLE awareness_seen (
  org_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, fingerprint)
);
CREATE TABLE trace_spans (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  attributes TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ok',
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX trace_spans_trace ON trace_spans(org_id, trace_id);
`,
  },
  {
    version: 2,
    name: "identities",
    sql: `
CREATE TABLE user_identities (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  identity TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, identity)
);
CREATE TABLE email_seen (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  mailbox TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  last_uid INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, mailbox)
);
`,
  },
  {
    version: 3,
    name: "communication workspace",
    sql: `
CREATE TABLE comm_connections (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  channel TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disconnected',
  detail TEXT NOT NULL DEFAULT '',
  requires_credentials INTEGER NOT NULL DEFAULT 1,
  checked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX comm_connections_org ON comm_connections(org_id);
CREATE TABLE comm_conversations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  connection_id TEXT NOT NULL REFERENCES comm_connections(id),
  external_id TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_ref TEXT,
  employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open',
  control TEXT NOT NULL DEFAULT 'approval_required',
  consent TEXT NOT NULL DEFAULT 'unknown',
  unread INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER,
  last_preview TEXT NOT NULL DEFAULT '',
  task_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, connection_id, external_id)
);
CREATE TABLE comm_messages (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  conversation_id TEXT NOT NULL REFERENCES comm_conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  external_id TEXT,
  fingerprint TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  status TEXT NOT NULL,
  by_human INTEGER NOT NULL DEFAULT 0,
  injection INTEGER NOT NULL DEFAULT 0,
  UNIQUE (org_id, conversation_id, fingerprint)
);
CREATE INDEX comm_messages_conv ON comm_messages(org_id, conversation_id, at);
CREATE TABLE comm_drafts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  conversation_id TEXT NOT NULL REFERENCES comm_conversations(id) ON DELETE CASCADE,
  task_id TEXT,
  employee_id TEXT,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  approval_id TEXT,
  reasons TEXT NOT NULL DEFAULT '[]',
  sent_message_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX comm_drafts_conv ON comm_drafts(org_id, conversation_id);
CREATE TABLE comm_sends (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  conversation_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX comm_sends_org ON comm_sends(org_id, at);
CREATE TABLE comm_settings (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id),
  policy TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`,
  },
  {
    version: 4,
    name: "employee bots",
    sql: `
CREATE TABLE employee_bots (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, employee_id),
  UNIQUE (org_id, bot_id)
);
CREATE INDEX employee_bots_thread ON employee_bots(org_id, thread_id);
`,
  },
  {
    version: 5,
    name: "employee tool tokens",
    sql: `
CREATE TABLE employee_tool_tokens (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  server_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, employee_id)
);
`,
  },
  {
    version: 6,
    name: "employee autonomy (auto mode for allowlisted outside actions)",
    sql: `
CREATE TABLE employee_autonomy (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('approval', 'auto')),
  allow TEXT NOT NULL DEFAULT '[]',
  max_per_hour INTEGER NOT NULL DEFAULT 3,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (org_id, employee_id)
);
`,
  },
];

export const ENTITY_TABLES = [
  "organizations", "users", "employees", "tasks", "task_events", "memories", "workflows", "workflow_versions", "workflow_executions",
  "computer_sessions", "permissions", "policies", "approvals", "credential_refs", "usage_metrics", "audit_events", "comm_connections", "comm_conversations", "comm_messages", "comm_drafts", ...GENERIC_TABLES,
] as const;
export { GENERIC_TABLES };
