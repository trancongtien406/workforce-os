# Limitations (honest status)

- **No live computer control tested.** The executor ran only against `SandboxDesktop`. `CuaComputerDriver` needs the
  upstream CUA driver on macOS (Requires Hardware).
- **No model calls.** L3/L4 are routing outcomes; no provider is wired into WorkforceOS (Requires Credentials).
- **Who reaches the API**: the app's `admin` scope is still required before WorkforceOS sees a request. Inside, each
  request acts as a mapped WorkforceOS user (local person = owner; sessions by email, unlinked admin-scope sessions =
  admin), and an owner can lower an app admin to operator. App sessions without the admin scope can't reach the API
  yet (that needs an upstream `request-auth.ts` rule).
- **Single organization per installation** in the API (the engines support many).
- **Awareness watchers**: an IMAP email watcher exists (fixture-tested; live use Requires Credentials). Zalo, phone,
  files and other sources are not implemented, and no watcher is started automatically by the server yet.
- **Department package install** works from a local bundle; marketplace, licensing and signing are Not Implemented.
- **VBB import** is heuristic over prose (see VBB-IMPORT.md). Legal content is flagged, not verified.
- **Generic tables** (departments, schedules, KPIs, …) exist in the schema without features on top.
- **Chat-first, no dashboard** (ADR 0007). There is no WorkforceOS screen and no separate task list: work and approvals
  live in each employee's chat. Approval cards are ordinary question cards, which upstream's inbox lists as "needs
  you" (person-inbox.ts); upstream has no task panel, so a cross-employee task list is skipped rather than added as a
  new surface. Member and policy editing stay API-only. Chat and New bot wording is Vietnamese only.
- **Agent tools** (agent-tools.ts): the employee's own agent decides what is work and calls WorkforceOS tools over a
  stored URL MCP server owned by its bot. No text heuristic creates tasks. Limits:
  - no real model turn has called them yet (no AI provider on this box); tests use upstream's MCP client over HTTP;
  - `run_workflow` refuses with "Requires a computer session": no executor/computer is wired into the server host;
  - a bot whose tool scope blocks MCP servers keeps that block (the server is only added to explicit server lists);
  - a managed policy that refuses the server leaves the bot without tools (logged as `workforce.tools_refused_by_policy`);
  - deleting the bot removes its server and token and sets the employee Offline; the employee record, tasks and audit
    trail stay.
- **New bot** sends role template, skills, allowed apps/domains/folders, autonomy and approval policy as
  `body.workforce`; permission and policy changes always need approval whatever is chosen. The bot's soul is what the
  person wrote in New bot; WorkforceOS instructions reach the agent through the MCP server's instructions.
- **Approval cards** are decided as the person who answered (identity.ts: the person at this computer is the owner, a
  session maps to its linked WorkforceOS user), after upstream's own check of who may answer cards in that thread. A
  role below the approval's required role is refused (403).
- **Chat bridge** is tested against upstream's real `Store` and via the real server and `/respond` route (screenshot),
  but no real model turn was run: this box has no AI provider connected.
- **Recall** is keyword-based, not semantic.
- Token estimates (chars/4) are used only for context budgeting and never reported as usage.

## Messaging Intelligence
- The Communication Workspace has no UI of its own either: inbound Zalo/email tasks, drafts waiting for approval and
  send results show up in the assigned employee's chat. There is no conversation list or connection-status screen;
  those come from `/api/workforce/comms`.
- The Zalo skill is tested only against a local fixture page in real Chrome. It hasn't been run against chat.zalo.me,
  and its selectors are uncalibrated. Live use Requires Credentials (the owner signs in themselves).
- Channel adapters live in server memory. After a restart, a Zalo connection must be attached again. Nothing polls
  channels automatically yet: `POST /comms/connections/:id/poll` or code calls `pollChannel`, and wiring
  `channelWatcher` into a running Awareness loop is not done.
- Email replies are `unsupported`; inbound email uses the IMAP watcher, which isn't wired to the Communication
  Workspace yet.
- No AI writes the drafts yet. Drafts come from a person or from code acting as the employee.
- Policy reasons are written in English; the chat text around them is Vietnamese.
