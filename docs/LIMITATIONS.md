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
- **UI**: Vietnamese only; there is a task detail with evidence and timeline, but no workflow, policy or member editor,
  no approval history and no package install screen.
- **Recall** is keyword-based, not semantic.
- Token estimates (chars/4) are used only for context budgeting and never reported as usage.

## Messaging Intelligence
- The Zalo skill is tested only against a local fixture page in real Chrome. It hasn't been run against chat.zalo.me,
  and its selectors are uncalibrated. Live use Requires Credentials (the owner signs in themselves).
- Channel adapters live in server memory. After a restart, a Zalo connection must be attached again. Nothing polls
  channels automatically yet: `POST /comms/connections/:id/poll` or code calls `pollChannel`, and wiring
  `channelWatcher` into a running Awareness loop is not done.
- Email replies are `unsupported`; inbound email uses the IMAP watcher, which isn't wired to the Communication
  Workspace yet.
- No AI writes the drafts yet. Drafts come from a person or from code acting as the employee.
- Policy reasons are shown in English inside the Vietnamese UI.
