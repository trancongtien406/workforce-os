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
Later live runs also covered declined approvals, complete_task and the memory tools. Not verified live: Claude or other engines, run_workflow.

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
- **Signed-in websites go through the person's real browser (Integration Tested):** when an employee's allowed apps
  include a real browser (Safari, Chrome, Firefox, Arc, Edge, Brave, Cốc Cốc), its instructions say to do work on
  sites that need the person's account in that browser through This computer, never in the built-in browser, and to
  stop and report when the computer cannot be controlled. A live Codex turn without this rule opened the built-in
  browser and asked the person to log in there.
- **New bot from a template (fixed, Integration Tested):** the template's soul used to overwrite the employee's
  WorkforceOS rules right after creation (seen live: a 443-character soul with none of them). It now goes in front of
  them.
- **Live on the Mac, Dec 10 (partial):** a rebuilt packaged app made a Lễ tân employee through the real New bot dialog
  (soul 3031 characters with the rules, Idle, Codex). The bot's computer panel then said Screen Recording is required:
  an unsigned rebuild loses the earlier macOS grants. **Requires Hardware + a person** to grant Screen Recording and
  Accessibility again and choose This computer. No Safari step, no approval card, nothing posted yet.

## run_workflow on a computer session
- **Integration Tested (fixture desktop through the MCP tool):** `run_workflow` opens the computer the employee's bot
  drove in its current turn (upstream's gated "this computer", the same connection upstream's Saved Steps replay uses,
  so its control gate and the person's consent apply), holds a computer session for the run, runs the approved
  production version, releases the session and closes the connection. Every action step is checked against the
  employee's allowed apps and policies; an app outside its scope stops the run at the first step. Drafts are refused;
  with no computer the tool says what is missing.
- **Live: pending** the Mac permissions above. The fixture is the sandbox PMS desktop, not a real app.

## L3/L4 runtime routing
- **Integration Tested:** `GET /api/workforce/engines` lists the engines upstream's provider registry detected (Codex,
  Claude, Grok, OpenCode, ...), whether each is available, and its plan usage. Upstream reports only a used percent per
  window, so **token counts are "unknown"**, never estimated. Per employee: L3 stays on the bot's own engine; L4 takes
  the strongest available engine (a fixed driver order, not a measured one); an engine that is unavailable or held by
  its limit is skipped; none left means a person takes it (L5).
- Not done: the chosen engine is reported, not yet used to run a separate turn; the order is a heuristic.

## Learning engine (basics)
- **Integration Tested:** a declined approval with a reason becomes a procedural lesson in that employee's memory
  (`lesson:<action>`, source the approval), recalled with its memory tools. `GET /api/workforce/learning` suggests
  promoting approved versions with ≥3 verified runs at ≥90% success and reviewing production versions under 70% over ≥5
  runs. Nothing is promoted, retired or edited automatically.
- Not done: learning from successful runs into new workflow drafts, from chat corrections that are not approval
  declines, or across employees.

## Messenger / Instagram / Threads skills
- **Fixture Tested (local page in real headless Chrome):** read the feed or conversations, draft a comment or message,
  and post only with an approved approval of the right kind whose summary quotes the exact words and the same
  link; otherwise nothing is typed. Login pages and security checks are reported and never handled. Feed text is data.
- **Requires Credentials:** the selectors describe the fixture's structure, not the live sites. Not wired to a
  connection or to the employee's tools yet; on a Mac the employee does this through the real browser on This computer.

## Prompts before an employee can use This computer (Mac)
Before this change, a person clicked through:
1. macOS Privacy & Security: turn on **Screen Recording** and **Accessibility** for OpenMausBot, then relaunch.
2. In the bot's computer panel, choose **This computer** under "Where <bot> works" (a new bot starts on Auto).
3. On Auto, upstream asks **"use your computer?" (Allow once / Deny)** at the first screen call of **every turn**,
   unless the bot has Full access.
4. Tell the employee in chat to use the real browser (it picked the built-in browser and asked for a login there).

Now (Integration Tested):
- Step 2 happens at creation. An employee whose allowed apps include the person's real browser gets **This computer**
  through upstream's own bot setting (`computer: "local"`). A place the person picked in New bot is kept.
- Step 3 goes away. Upstream asks per turn only when Auto picked the computer; a place the person chose (here, by
  listing their browser in the employee's allowed apps) is upstream's own "picked" case. Its control gate, takeover and
  stop still apply.
- Step 4 goes away: the real-browser rule above.
- **Still required, unavoidable:**
  - **The macOS grants (TCC).** Only the person can give them, and nothing here can or should bypass them.
  - **Unsigned local builds.** They are ad-hoc signed with identifier "Electron", so each rebuild can lose the grants
    (seen live Dec 10: the panel kept reporting "Screen Recording and Accessibility are required" after a rebuild and
    relaunch). Signing local builds with one stable certificate keeps the grants across rebuilds. Not done here.
  - Upstream's own cards for sensitive actions and WorkforceOS approval cards for outside actions stay. They are the
    safety, not friction.


## Auto mode (owner setting) for outside actions — Fixture Tested (unit + bridge tests); live result below
- **What it is.** It's a per-employee setting in WorkforceOS (`server/workforce/autonomy.ts`, table `employee_autonomy`,
  migration v6) with mode `approval` (default) or `auto`, an allowlist of `{ action, app? }` and `maxPerHour`
  (default 3, hard max 10).
- **How it decides.** The employee still calls `request_approval` with the place and the exact quoted text. In auto mode
  the request is answered at once when all of these hold:
  - the action is allowlisted;
  - the `app` (for example `facebook.com`) appears in the summary;
  - the summary quotes the exact text;
  - the hourly cap isn't reached.
  Otherwise it waits for a person as before.
- **How it's recorded.** `decidedBy = "policy:auto (owner setting)"`, the reason names who turned the setting on and
  when, and the audit row is `approval.auto_approve` by actor `system:policy:auto`. It's never recorded as a human
  approval. `record_external_action` still requires the exact approved text, and one approval still covers one action.
- **Hard limits.** Only `post_comment`, `post_public`, `send_message`, `send_email` and `reply_review` can be automatic.
  Refunds, payments, transfers, contracts, data deletion or export, permission and policy changes, irreversible actions,
  bulk messages and mass actions can never be allowlisted. Only an owner or admin can change the setting.
- **How to turn it on or off.**
  - Chat: an outside-action card has a third choice, **"Duyệt & từ nay tự duyệt loại này"**. It approves that one (as
    the person) and turns auto mode on for that action on that site.
  - API: `GET` / `PUT /api/workforce/employees/:id/autonomy` with
    `{ mode, allow: [{ action, app }], maxPerHour }`. Turning it on also answers the pending requests it covers (card
    marked "Duyệt (tự động)", task resumed, employee told to continue).
  - Turning it off is API only for now (`mode: "approval"`). There's no chat button for "off" yet.
- **Not covered.** The policy can't see whether the comment is good: the owner trusts the employee's judgement for the
  allowlisted kind of action. The hourly cap counts auto approvals only.

## Computer control without the person's mouse — Integration Tested (soul text) / live check below
- **Root cause, from the live run logs on Dec 10.** The employee clicked by pixel (`click x,y` with
  `delivery_mode:"foreground"`, and earlier `scope:"desktop"`) and typed with `type_text x,y foreground`. cua-driver
  reports that as "foreground: exact window activated, hardware pointer moved to the target". `bring_to_front` and
  foreground `press_key` also front the window.
- **The background path.** cua-driver 0.63's element path (`element_token` from `get_window_state`, delivery
  `background`) "moves no cursor or focus".
- **Change.** The employee rules (`COMPUTER_RULE` in `chat-bridge.ts`, part of every employee's soul) say to read with
  `get_window_state` and act by `element_token` in the background. Pixel, desktop-scope, `bring_to_front` and foreground
  are only a fallback, announced in chat first ("Em cần mượn chuột vài giây…").
- **Argument fixes.** The rules also give the right arguments for the earlier mistakes:
  - `launch_app` takes `bundle_id`/`name`, not `app_name`;
  - `bring_to_front` needs `pid`;
  - `get_accessibility_tree` is deprecated, so use `list_windows` + `get_window_state`.
- **Existing employees.** Their bots get the current rules when the server starts (`refreshSoul`); text the person
  wrote before the WorkforceOS block is kept.
- **Limit.** This is guidance to the model, not enforcement. The cua-driver tools belong to upstream and aren't
  filtered. Typing into WebKit page fields in the background may not reach the page (cua-driver says the result is
  "unverifiable"), so the employee can still fall back to the foreground for a send box.

## Context use of computer control — Live measured (Codex gpt-5.6-luna on the Mac, Dec 10)
- **What was measured.** In the employee's Codex session (15:14–16:26) the context window is 258,400 tokens and each request
  carried up to 181,125 input tokens (70%). There was no "context exceeded" error and no compaction. Tool results were the cause:
  13 `get_desktop_state` calls returned ~2.1 million characters of text (the tree of every window on the Mac) plus 11
  full-screen images. `get_window_state` was small when scoped (8 calls, ~27 thousand characters of text excluding images).
- **So** it was a heavy context, close to slow and expensive, not a hard limit hit. A long turn can still stop for other reasons;
  none showed in the thread or session log.
- **Change.** `COMPUTER_RULE` (every employee's soul) now says: never `get_desktop_state`, one `list_windows`, then `get_window_state`
  with a narrow `query`, `max_elements` ≤ 60, `include_screenshot:false`, `since:"latest"` re-reads, `page get_text` for article text,
  short replies. Guidance only; upstream's tools and Codex's compaction setting are unchanged.
- **Not done.** A fresh session per task is upstream's session handling; WorkforceOS does not change it.


## Durable owner memory — capture: Live Tested (Mac, Dec 10); pinned block: Live Tested; fresh-session recall: Live Tested, partial; checkpoints: Fixture Tested; 60% pressure → fresh session: Fixture Tested only
Owner: "quan trọng là của bạn là ko thấy bị context còn openmausbot này bị context nhưu vậy khi mà hết sẽ ko nhớ chuẩn nội dung thông tin của tôi". Code: `server/workforce/owner-memory.ts`, wired in `chat-bridge.ts` and `agent-tools.ts` (commit 94474e1ebe).
- **What's stored.**
  - Owner facts, rules and preferences go in the WorkforceOS memory store, scoped to the employee, under keys `owner:<messageId>:<n>`.
  - Each entry's source is `chat:<messageId>@<ISO time>`.
  - Task checkpoints go under `task:<taskId>`.
  - A correction supersedes the closest earlier fact under the same key; the old version stays as history.
  - The employee is also told (in its soul and in the `store_memory` description) to save these itself under `owner:<topic>`, using the same key to correct.
- **Safety net (server side, heuristic, no model call).** Owner messages in the employee's thread are split into sentences. A sentence is kept if it has a Vietnamese cue for a fact, rule, preference or correction, is 12–600 characters long and is not a question. Short chit-chat and automated `[WorkforceOS]` lines are skipped.
  - It can miss facts with no cue word.
  - It can keep a task instruction as if it were a rule.
  - Older messages are mined once at app start (backfill).
- **Secrets.** A message holding a credential (the existing scrubber) or mentioning mật khẩu/password/OTP/mã xác nhận/token/api key is not mined at all.
- **Pinned block.** "Điều em biết chắc về chủ và công việc …" is at most 2,000 characters: rules first, then newest facts. It is put in the bot's soul together with the open tasks' checkpoints.
  - Upstream opens a new engine session when the soul changes (`host/resume-check.ts` hashes it), so the soul is only rewritten at start and before a pressure-triggered fresh start, not on every captured fact.
  - So a fact captured mid-session reaches the pinned block at the next such rewrite. Until then it is only in the running session and in `recall_memory`.
- **Task checkpoints.**
  - `update_task` takes optional `next` and `decisions` and saves the task's goal, decisions, progress, exact approved approval texts and next step.
  - A later task event refreshes the checkpoint and carries the last next step forward.
  - `list_my_tasks` returns the checkpoint, and `recall_memory` finds it.
  - **Live gap:** there is no backfill. The two tasks that were open on the Mac before this version (task_a8add785… WAITING_APPROVAL, task_c25084ac… WAITING_INPUT) had no checkpoint, so the soul had no "Việc đang dở" part.
- **Context pressure.** When the engine's own context reading (`task.usage.context`) is ≥ 60% of the window and the conversation is idle, the bridge:
  1. checkpoints the open tasks;
  2. rewrites the soul;
  3. calls upstream's `startFresh`.

  With no reading it is "unknown" and nothing happens; nothing is estimated. This has not fired live (the reading resets after a fresh start).
- **Live result (Assistant b4b94b8c, Mac app, hot-swapped server, data dir `/Users/mac/wfos-cua/appdata`).**
  - **Captured.** The 16:26:25 owner message "giờ bạn vào trang cá nhân của mình đó là lễ tân AI là hiểu tính năng mình làm gì, bây giờ bạn đi lướt cmt dạo đi" was saved as one semantic fact. The soul contained the pinned block with it.
  - **Fresh start.** Upstream's Start fresh was used from the app (⌘⇧K) at 16:43:28.
  - **Question.** "Em nhớ gì về trang Lễ Tân AI và các quy tắc anh dặn?" was asked as plain chat.
  - **Answer (16:44:06, no tool calls).**
    - It recalled "Trang cá nhân của anh là **Lễ tân AI**".
    - It quoted the task part **"bây giờ bạn đi lướt cmt dạo đi"**, labelled "Anh từng dặn".
    - The other bullets were the employee's role (receptionist duties) and the platform approval/CAPTCHA/untrusted-content rules from the soul, not owner-given rules.
  - **Verdict.** Matches the saved text only in part:
    - The page name is right.
    - It did not repeat the saved purpose "vào … hiểu tính năng mình làm gì".
    - It presented a task instruction as an owner rule, because the captured sentence mixes the fact and the instruction.
  - Screenshots: `/workspace/workforceos-shots/live/23-start-fresh-divider.png`, `25-fresh-session-recall.png`.
