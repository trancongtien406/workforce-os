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
- **Chat-first, no dashboard** (ADR 0007). There is no WorkforceOS screen: no task list, no approvals queue, no member
  or policy editor. Work and approvals live in each employee's chat; approvals also reach upstream's inbox because the
  card is an ordinary question card. Role-template creation is `POST /api/workforce/employees`; upstream's New Bot UI
  doesn't yet offer role templates, skills or permissions. Chat wording is Vietnamese only.
- **Chat → task** turns every text line of 4+ characters that isn't a slash command into a task. It cannot tell
  chit-chat from work, and upstream's agent still answers the line as it would for any bot. Whether the agent
  itself calls WorkforceOS (to ask for approval, add evidence, finish a task) is not built: today a person or code
  moves tasks through `/api/workforce`, and the chat shows the result.
- **Approval cards** are decided as the organization's owner (the person at this computer), after upstream's own check
  of who may answer cards in that thread. Per-person WorkforceOS roles are not applied to chat answers yet.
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
