# Limitations (honest status)

- **No live computer control tested.** The executor ran only against `SandboxDesktop`. `CuaComputerDriver` needs the
  upstream CUA driver on macOS (Requires Hardware).
- **Model calls: only through the employee's own bot.** L3/L4 are routing outcomes and WorkforceOS has no provider of its own. The agent tools and the resume-after-approval turn below were **Live Tested** once with Codex (see Live test); everything else that needs a model (deciders, extractors, other engines) is not.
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
  - **Live Tested (one run, Codex CLI 0.144.4 via ChatGPT login, gpt-5.6-luna, Dec 2026):** a real model turn called
    create_task, update_task, attach_evidence, request_approval, list_my_tasks, fail_task, and (second run)
    store_memory, recall_memory and complete_task (task COMPLETED with evidence). Not exercised live: run_workflow,
    check_approval, record_external_action. Other engines (Claude, Grok, ...) are untested. All tools are also
    Integration Tested with upstream's MCP client over HTTP;
  - `run_workflow` refuses with "Requires a computer session": no executor/computer is wired into the server host;
  - a bot whose tool scope blocks MCP servers keeps that block (the server is only added to explicit server lists);
  - a managed policy that refuses the server leaves the bot without tools (logged as `workforce.tools_refused_by_policy`);
  - deleting the bot removes its server and token and sets the employee Offline; the employee record, tasks and audit
    trail stay.
- **New bot** sends role template, skills, allowed apps/domains/folders, autonomy and approval policy as
  `body.workforce`; permission and policy changes always need approval whatever is chosen. The bot's soul is what the
  person wrote in New bot, followed by the employee's WorkforceOS soul (who it is, its tools, request_approval for sensitive
  actions), added when the bot is linked. Linking also puts the employee on duty (Offline -> Idle).
- **Approval cards** are decided as the person who answered (identity.ts: the person at this computer is the owner, a
  session maps to its linked WorkforceOS user), after upstream's own check of who may answer cards in that thread. A
  role below the approval's required role is refused (403).
- **Chat bridge** is Integration Tested against upstream's real `Store` and via the real server and `/respond` route.
  **Live Tested (one run, Codex):** a refund request in chat -> the agent's tools -> approval card -> `/respond` allow
  -> the employee gets a new turn (a plain "[WorkforceOS] ... DUYỆT ..." message sent through upstream's own send,
  as the person who answered) -> it attached evidence and ended the task FAILED with the reason that no refund tool or
  workflow exists. The turn after approval is a message in the chat, so it counts as the person's message in usage and
  history. A task never reached COMPLETED live: WorkforceOS has no refund-executing tool, so FAILED was the honest outcome.
  Declined: **Live Tested** too (refund card denied via `/respond` -> task CANCELLED by system:chat -> the employee got
  the "TỪ CHỐI" message and answered that it stopped and refunded nothing).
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

## Live test (Codex on a Mac, Dec 2026)
Isolated data dir, real server (`dev-server.ts`, port 8899) and vite; employee bot made via `POST /api/bots` with
`workforce` (Lễ tân, supervised); fictional guest, no real data, nothing sent outside the app. Screenshots in
`docs/pr-screenshots/workforceos/live/`. It found and fixed four bugs that tests had hidden: the New bot employee had
no soul (the model never called the tools), new employees stayed Offline (tools refused work), `update_task` from QUEUED
to WAITING_* was attempted (hint and description added), and an approved task never got a turn (resume message).
Not verified live: Claude or other engines, declined approvals, complete_task, memory tools, run_workflow, Electron app.

## Outside actions (posting, commenting, sending) and computer use
- **Governance (Integration Tested):** `post_comment`, `post_public`, `send_message`, `send_email` and `reply_review`
  always need a manager-level approval of that task. `record_external_action` is refused unless that approval is
  approved, belongs to the task, was not used before, and the text sent is the approved text (whitespace aside).
  `complete_task` is refused while such an approval is pending, or when one was approved but never recorded.
  `check_approval` lets the agent confirm before acting. Limit: WorkforceOS cannot see or block the clicks themselves;
  the computer tools are upstream's (CUA). The rule holds for what is recorded and for completion, and the employee's
  instructions forbid typing or posting before approval, CAPTCHA bypass, anti-bot evasion and signing in for the person.
- **Computer use on a Mac (Requires Hardware + a person):** upstream gives a server "This computer" only when it is
  the child of a **packaged** OpenMausBot app; a dev Electron starts no server and `pnpm dev:server` gets no computer.
  An unsigned local build (`release/mac-arm64/OpenMausBot.app`, bundle id `com.openmausbot.app`, ad-hoc signed)
  starts its embedded cua-driver 0.63.3 only after macOS grants **Accessibility** and **Screen Recording** to
  OpenMausBot. The packaged server also refuses bot creation over loopback, so the employee bot is made in the app's
  New bot dialog. Not Live Tested yet: no CUA action, no Safari step, nothing posted.
- **run_workflow** still refuses ("Requires a computer session"): no executor is wired to a CUA session. Not done.
- Not done from the roadmap this run: L3/L4 runtime routing, learning engine, Messenger/Instagram/Threads skills.
