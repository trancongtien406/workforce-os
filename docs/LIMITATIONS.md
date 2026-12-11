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


## Durable owner memory — capture and split: Live Tested (Mac, Dec 10) + Fixture Tested; pinned block and fresh-session recall: Live Tested (matches, one mislabel); checkpoints and backfill: Live Tested; 60% pressure → fresh session: Fixture Tested only
Owner: "quan trọng là của bạn là ko thấy bị context còn openmausbot này bị context nhưu vậy khi mà hết sẽ ko nhớ chuẩn nội dung thông tin của tôi". Code: `server/workforce/owner-memory.ts`, wired in `chat-bridge.ts` and `agent-tools.ts`. Commits: 94474e1ebe, efabde99a4, bbc8622f28.

### What is stored, and how
- **Splitting.** Heuristic, no model call. Upstream has a model path for titles, but it isn't wired here, so every owner message would otherwise cost a turn of your Codex login.
  - Each owner sentence is split into clauses on ", bây giờ / giờ / rồi / sau đó / xong / và" and on "rồi". It is also split on "và" or "," before an order.
  - A clause is one of three types:
    - a **standing rule**: luôn, đừng, không được, cấm, chỉ được, mỗi khi… A sentence that opens with one stays whole. Preferences (thích, văn phong, xưng hô) count as rules too.
    - an **instruction** for the work at hand: bạn/em + verb, hãy, cứ…, or a clause ending in "… đi". Empty orders ("tiếp tục đi", "lại đi") are dropped.
    - a **fact**: cue words such as là, trang, sản phẩm, giá…
  - A fact named inside an order is kept as a fact too. Example: "vào trang cá nhân của mình đó là lễ tân AI là hiểu tính năng mình làm gì" gives "Trang cá nhân của chủ (anh) là lễ tân AI" and "… cho thấy tính năng chủ (anh) làm gì".
  - Owner pronouns (mình/tôi/tao) become "chủ (anh)". The first live answer misread "trang cá nhân của mình" as the employee's own page.
- **Where each type goes.**
  - Facts and rules go to employee-scoped memory as `semantic`/`procedural` under `owner:<messageId>:<n>`.
  - Instructions go to `working` memory under `instruction:<messageId>:<n>`. They are kept 24 h and copied into the open task's checkpoint ("Lệnh của chủ cho việc này"). They are never standing rules.
- **Traceability.** The source is `chat:v3:<messageId>@<ISO time> “<the owner's sentence>”`, so the raw quote is kept.
- **Re-mine.** At startup, messages mined by an earlier splitter (v1 `chat:<id>@`, v2 `chat:v2:`) are mined again:
  - the old entries are superseded in place, with history kept;
  - an old entry with no new counterpart gets a superseding tombstone that expires at once.

  Live: the v1 combined entry `owner:27ea49f4…:0` now has versions 1 (combined) → 2 (v2 fact) → 3 ("Trang cá nhân của chủ (anh) là lễ tân AI").
- **Dedupe and corrections.** Near-duplicates are skipped, compared both ways so a fact that adds to another is kept. A correction supersedes the closest earlier fact.
- **Secrets.** A message with a credential, or mentioning mật khẩu/password/OTP/mã xác nhận/token/api key, is not mined.
- **The employee's own saves.** It is told to `store_memory` facts and rules itself, and to put instructions in the task (`update_task` next/decisions).

### What the employee sees
- **Pinned block** (≤ 2,000 characters, in the soul):
  - It tells the employee to treat the block as verified facts, call `recall_memory` first when asked what it remembers, say "chưa có trong ghi nhớ" instead of inventing, keep owner-given items apart from role/system rules, and read "chủ (anh)" as the owner.
  - Sections: "Chủ đã dặn (quy tắc lâu dài)", "Chủ đã nói (thông tin)", and "Lệnh gần nhất … (không phải quy tắc lâu dài)", which shows the 3 newest instructions and always keeps its room. An empty section says "(chưa có trong ghi nhớ)".
- **`recall_memory` results.** Each result carries a label: thông tin chủ đã nói / quy tắc lâu dài chủ đã dặn / lệnh của chủ cho việc đang làm (KHÔNG phải quy tắc lâu dài) / điểm lưu của việc. The results also carry a note to answer only from them.

### Task checkpoints
- **Contents.** Goal (the description, else the title), decisions, last 4 transitions, the owner's instructions since the task began, exact approved texts, texts still pending approval, and the next step.
- **Next step.** If the employee gave none, it is inferred from the state and marked "(suy ra từ trạng thái)".
- **Backfill.** At startup, open tasks without a checkpoint get one. Live: both open tasks got one.
- **Limit.** Open-task checkpoints in the soul are capped at 1,500 characters, so only the WAITING_INPUT task's checkpoint fit. The WAITING_APPROVAL one, which holds the long pending text, is reachable through `list_my_tasks`/`recall_memory`.

### Context pressure
When the engine's own reading is ≥ 60% of the window and the chat is idle, the bridge:
1. checkpoints the open tasks;
2. rewrites the soul;
3. runs upstream `startFresh`.

With no reading it is "unknown" and nothing happens. This has not fired live.

### Live result (Assistant b4b94b8c; server hot-swapped twice, backups `server-backup-1652` and `-1657`; permissions still OK)
- Start fresh (⌘⇧K) ran at 16:57:38. Then the question "Em nhớ gì về trang Lễ Tân AI và các quy tắc anh dặn?" was asked.
- The employee called `recall_memory` once (16:58:11). Its answer:
  - **Matches:**
    - "Trang cá nhân của anh là Lễ Tân AI" and "Trang đó thể hiện các tính năng anh đang làm".
    - Instructions listed under "Lệnh cho việc hiện tại — không phải quy tắc lâu dài".
    - Task state (waiting for a group name/link; the Theanh28 comment drafted, not posted, waiting for approval; that approval really is still pending).
    - "Quy tắc lâu dài … chưa có trong ghi nhớ", which is correct since none are saved.
  - **Mislabel:** "Mục tiêu là nghiên cứu trang…" comes from the task checkpoint's goal but was listed under what the owner said.
- An earlier run (16:54, v2 splitter, before the pronoun fix) said "Đây là trang cá nhân của em" and listed instructions as "Quy tắc anh đã dặn". The pronoun change and the labels fixed both.
- Screenshot: `/workspace/workforceos-shots/live/30-fresh-recall-split-memory.png`. It shows the app window only. The small "Assistant's computer" preview mirrors the Mac screen.

### Limits
- Cue-word heuristics can miss facts with unusual wording, split a sentence wrongly, or treat a request phrased as a statement as a fact.
- Instructions expire after 24 h unless copied into a task checkpoint.
- The pinned block reaches the model only when a session starts.
- The employee may still blend sources in prose, as the goal line above shows.

## Zalo call (clip test) — BlackHole playback and in-app section: Live Tested (Mac, Dec 10); caller recording, in-app buttons, in-app mic recording, watch/auto-answer: Not yet live tested (Requires a real call); DeepSeek AI mode: Requires Credentials
Owner (pt29u): "ở đây ko cần gì tạo key nữa, tôi nghĩ chỉ cần bạn ghi âm lại 1 đoạn âm thanh gì đó rồi phát cũng được mà nhỉ". The test plays a pre-recorded clip into a Zalo PC call and records the other side. There is no key field anywhere in the app. Code: `voice/zalo-call/` (Swift helpers `zalo-tap`, `zalo-ax`; Python `run.py`, `zalo_call/`), `server/routes/zalo-call.ts`, `src/components/workforce/ZaloCallTestCard.tsx` (bottom of Settings → Features).

### How it works
- **Clip.** Default `clips/mau-mac-dinh.wav` (11.5 s) is made with `say -v Linh` and says it is an AI assistant test and not a real person. Tiến can also record from his mic in the section or pick/upload an audio file; ffmpeg converts it to 16 kHz mono WAV.
- **Play into the call.** The clip is played into BlackHole 2ch, which must be chosen as Zalo's microphone. Triggers: the "Phát vào cuộc gọi" button, or automatically when the Accessibility watcher (`zalo-ax`) sees a connected call. Incoming calls are answered only if the "Tự bấm nghe" checkbox is ticked.
- **Record the other side.** The Core Audio process tap (`zalo-tap`) captures Zalo's output to `recordings/*.wav`, playable in the section. Zalo opens an audio process only during a call.
- **Status and logs.** Chips: BlackHole, Accessibility, Zalo running, call state. The per-stage JSON-lines log (`play`, `record`, `tap`, `ax`, `blackhole`, `verify`; keys masked) is at `~/wfos-cua/zalo-call/logs/zalo-call-YYYYMMDD.log` and shown in the section.
- **Storage.** All clips, recordings and logs stay under `~/wfos-cua/zalo-call/` on the Mac and are never committed. The server route is loopback-only and serves only plain-named WAVs in `clips/` and `recordings/`.

### Status by part
| Part | Status |
|---|---|
| BlackHole 2ch playback of the clip | **Live Tested.** Played into BlackHole's output while capturing BlackHole's input (loopback): correlation 0.996, lag 64 ms, level −18.2 vs −17.8 dBFS. Capture: `recordings/blackhole-loopback-20261210-224718.wav` |
| Section "Cuộc gọi Zalo (thử nghiệm)" rendered in the packaged app | **Live Tested.** Hot-swapped Resources/server + Resources/ui (backup `~/wfos-cua/res-backup-2253`), relaunched with `OMB_DATA_DIR`. Chips: BlackHole installed, Accessibility granted, Zalo running, "Không có cuộc gọi"; default clip selected |
| Default clip generated with `say -v Linh` | **Live Tested** (created on the Mac) |
| Recording the other side via the tap | **Not yet live tested (Requires a real call).** Without a call, Core Audio knows no Zalo audio process, so the run reported "nothing recorded", as expected |
| In-app buttons (play, stop, verify, clip default, upload) | **Not yet live tested.** The server commands behind them work from the command line |
| Mic recording in the app | **Not yet live tested.** Depends on the app's media permission and the macOS microphone prompt |
| Watch mode / auto-answer | **Not yet live tested (Requires a real call).** Heuristic detection of Zalo call windows |
| Audio-capture permission for `zalo-tap` | Unknown until a call is recorded |
| DeepSeek + Pipecat AI mode (`run.py dryrun` / `live`) | **Requires Credentials** (no key set). Kept in code as optional, hidden by default, no UI |

### Pipeline dry run (AI mode, no key)
- The dry run now ends cleanly (exit 0, ~27 s) instead of the earlier timeout (exit 124).
- Silence is trimmed before Whisper, known hallucinated outro phrases are filtered, the no-speech cutoff is 0.4, and the model is preloaded.
- Result: the transcript is the caller's sentence only, with no "subscribe kênh lalaschool" tail. STT took ~2.0 s after speech stop, down from 4.9 s.
- The LLM step used the fixed "no-key" reply.

### Tests
- Server and UI helper unit tests: vitest (450 passed). Python unit tests: 7 passed on the Mac. Typecheck, oxlint and the layer check are clean.

### Setup pass (Mac, Dec 10, 23:00–23:10)
- **Zalo's microphone → BlackHole 2ch: Live Tested.** Zalo's call settings ("Cài đặt cuộc gọi") were already open. `zalo-ax press-text` (new; presses the element with that exact text, walking up to 4 parents, no mouse) opened "Đầu vào âm thanh", which was **BlackHole 16ch**, and picked **BlackHole 2ch**. Re-read at 23:10: input BlackHole 2ch, "Loa/Tai nghe" still "Thiết bị mặc định". System devices unchanged: default input MacBook Pro Microphone, default output MacBook Pro Speakers.
  - Restore Zalo's input: `~/wfos-cua/zalo-call/bin/zalo-ax press-text "BlackHole 2ch"` (opens the list), then `~/wfos-cua/zalo-call/bin/zalo-ax press-text "BlackHole 16ch"`.
- **Capture permission for `zalo-tap`: Live Tested from the shell.** Tapping a playing `afplay` (`--pid`) captured real audio (about −28 dBFS); no prompt appeared. Runs started by the app showed no permission error, but they had nothing to capture (no call).
- **In-app buttons.** From outside the app, the local API answers the GET endpoints: status, "Nghe thử" (clip file) and recordings playback (both 200 `audio/wav`). Every POST (Tạo mẫu, upload, Phát vào cuộc gọi, Dừng, auto-play, Kiểm tra BlackHole) returns 403 "this change must come from the desktop app or a paired device"; that check was not bypassed.
  - The log shows the app itself ran Tạo mẫu (23:02), Phát vào cuộc gọi (22:55, 23:06) and auto-play with "Tự bấm nghe" (23:02, 23:06), so those buttons work from the app. **In-app mic recording and upload: not confirmed.**
- **"Kiểm tra BlackHole" bug fixed: Live Tested.** Two separate streams on BlackHole failed (AUHAL −10863, captured 0 s, correlation 0.0). It now uses one duplex stream: correlation 1.0, captured −18.3 vs clip −17.8 dBFS.
- **Duplicate watch jobs (bug).** Two `run.py watch … --answer` jobs started from the app (23:02:46 pid 33834, 23:06:44 pid 35606) were running together; the pid file knew only 35606. Fix: Python refuses a second clip job, the server records the job as soon as it starts it, and "Dừng" also stops clip jobs the file doesn't know about. **Not yet deployed to the Mac.**
- **Auto-play: ON, with auto-answer ON (both jobs have `--answer`).** Not safe by the rule "plays only when connected, never auto-answers". All call-state readings so far are idle; nothing was auto-answered. Left running for Tiến to decide.
- **Recording the caller: Not yet live tested (Requires a real call).** The tap starts on `com.vng.zalo.zalocall` but Zalo plays nothing without a call.

### Call detection, persistent watch job, defaults (Mac, Dec 10, 23:12–23:20)
- **Live finding (23:12):** during a real Zalo call, `zalo-ax` said idle. It only read the main Zalo app's window (settings page). The call UI belongs to the helper `/Applications/Zalo.app/Contents/ZaloHelper.app/Contents/MacOS/ZaloCall` (bundle `com.vng.zalo.zalocall`, pid 1003).
- **Fix:** `zalo-ax` now inspects every running app with bundle prefix `com.vng.zalo` (main app, ZaloCall, ZaloCap), and their AXWindows plus focused/main window. Window tags look like `com.vng.zalo.zalocall#1003`.
  - New `zalo-ax apps` lists those processes, the window-server windows (owner, onscreen, bounds) and each process's AX window count.
  - Classification uses the call helper's windows for in_call (hang-up label, call timer) and incoming (answer + decline).
  - `press answer` looks in the ZaloCall windows first, including a press action on a parent of a custom-drawn label. It is an element press, not the mouse.
- **Result after the call (23:14–23:17): Not verified live.** ZaloCall had **0 AX windows** and no AX children other than menu bar/Touch Bar. The window server listed 6 ZaloCall windows, all offscreen. The call had already ended (the main window showed "Cuộc gọi thoại nhỡ"). The real call-window labels are still unknown; a dump during an active call is needed.
- **Audio fallback:** new `zalo-tap --audio-state` (read-only, no tap) reports whether Zalo audio processes are playing (`output_running`) or recording (`input_running`), and whether each device is in use. The watch loop polls it every 1 s. After 2 active readings it treats the call as in_call; when inactive it ends the call. An AX "ended" is ignored while audio still shows the call.
  - BlackHole-in-use is logged only. It is not a trigger, because our own clip playback also uses BlackHole.
  - Now: ZaloCall output/input not running, BlackHole 2ch not in use. **Not verified during a call.**
- **Log after Tiến's call:** the zalo-call log ends at 23:06:44. There is no "Phát vào cuộc gọi" (`play request`) and no watch event during the 23:12 call. Both old watch jobs were the old build, which only read the main window. **No `recordings/cuoc-goi-*.wav` exists**; nothing of the caller was recorded.
- **One persistent watch job:** LaunchAgent `~/Library/LaunchAgents/com.workforceos.zalo-call-watch.plist` (RunAtLoad, KeepAlive) runs `~/wfos-cua/zalo-call/launchd/watch-supervisor.sh`.
  - The supervisor starts `run.py watch --clip <clip> [--answer]` while `~/wfos-cua/zalo-call/watch.json` says enabled, and stops it while disabled.
  - It re-reads watch.json every 2 s; supervisor log: `logs/supervisor.log`.
  - Tiến's two duplicate watch jobs (33834, 35606) were stopped (approved, t33u) and replaced by this one job.
- **Defaults (t33u):** auto-play on and auto-answer on. `watch.json` = enabled true, auto_answer true. The in-app switch and the "Tự bấm nghe" checkbox read and write it through `POST /api/workforce/zalo-call/watch-settings`. With the agent installed, the app's watch/stop toggles the setting instead of spawning a process.
- **Tested live:** the supervisor stopped the watch when watch.json was set to disabled (23:18:39) and restarted it when re-enabled (23:18:44). Exactly one `run.py watch --clip mau-mac-dinh.wav --answer` runs.
- **Accessibility gap under launchd:** zalo-ax started by the LaunchAgent logs "Accessibility not granted to the app that launched zalo-ax" (trusted false). The same binary run from the shell is trusted. So under launchd, AX call-window detection and the auto-answer press cannot work until Tiến grants Accessibility to the LaunchAgent's program. The audio fallback does not need Accessibility, but it only detects a connected call, not an incoming ring, so auto-answer depends on AX.
- **Clip AI disclosure kept:** the default clip says it is an AI assistant test and not a real person.
- **LaunchAgent commands:**
  - Unload: `launchctl bootout gui/$(id -u)/com.workforceos.zalo-call-watch`
  - Load again: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.workforceos.zalo-call-watch.plist`
  - Turn off without unloading: set `"enabled": false` in `~/wfos-cua/zalo-call/watch.json`, or use the in-app switch.

### Zalo call: first real incoming calls (Dec 10, 23:40 and 23:42)

| Item | Status |
| --- | --- |
| Zalo rings (ZaloCall helper plays the ringtone) and the watch job sees it: ZaloCall output running, mic closed | Live Tested (twice, from the log) |
| Audio fallback no longer treats the ringtone as a connected call: needs the ZaloCall mic open AND output (`classify_audio`, unit-tested) | Live Tested for the false positive (the old build played the clip into BlackHole during the ring at 23:40:52 and 23:42:12); the fix itself Not yet live tested |
| `zalo-ax` ring detection: dialog text "Cuộc gọi thoại/video đến" in a ZaloCall window maps to `ringing` | Not yet live tested (needs Accessibility under launchd) |
| Auto-save of a full AX dump to `logs/ax-dump-*.json` when a ZaloCall window appears or content changes, and before every press | Not yet live tested |
| Answer press: candidates by label/description, then AXDefaultButton, then actionable children (all logged as `press_candidates`) | Not yet live tested, Requires a real call |
| Accessibility for the launchd-spawned `zalo-ax` | NOT granted: `zalo-ax trusted` from a one-shot LaunchAgent at 23:42 and the watch job at 23:45 both returned `trusted:false` (the same binary from the shell is trusted). Superseded Dec 11: the job now runs under the app (see the next section). |
| Caller speech recorded | Not yet live tested: both recordings (34 s and 42 s) contain only the ringtone; nobody answered |
| System-audio capture (zalo-tap) under launchd | Live Tested: the recordings have real ringtone audio at about -16 dBFS |

If Accessibility stays untrusted, the watch job logs `ax reader_exited` every 15 s and the audio fallback still plays and records the clip, but it cannot press Answer.


### Zalo call: the app runs the watch job (Dec 11, 00:00)

The bash LaunchAgent is retired: macOS did not give a launchd-run job the app's Accessibility permission, and nobody should have to add `/bin/bash`.

| Item | Status |
| --- | --- |
| The app's server starts the single `run.py watch` job when the app launches, restarts it after a crash (5 s, 10 s ... 60 s back-off), and stops it when switched off in the app | Live Tested on the Mac (started at launch; killed once, restarted in 6 s) |
| Exactly one watch job: stray watch jobs are stopped, `run.py` refuses a second, a manual "Phát vào cuộc gọi" job is never interrupted | Live Tested (a second manual start was refused); unit-tested |
| `zalo-ax` Accessibility under the app: `accessibility_trusted: true`, AX state reads work (app launched through LaunchServices with `open`, so the app is the responsible process) | Live Tested |
| Watch job stops when the app quits (`ZALO_CALL_PARENT_PID` guard in `run.py`) | Not yet live tested (the app was not quit again); next app start also stops any leftover job |
| In-app banner and "Cấp quyền" (runs `zalo-ax request-trust` from the app) / "Mở Cài đặt" buttons; green when granted | Live Tested for the granted state (no prompt appeared, as expected); the prompt itself Requires a Mac where access is not yet granted |
| Audio capture ("Ghi âm thanh hệ thống") permission for the app | Not yet live tested: macOS asks the first time the app taps Zalo's audio during a call; the section only links to the setting |
| Start at login: LaunchAgent `com.workforceos.open-app` only runs `open -g -a OpenMausBot.app` with the data dir; the app does the rest | Installed, takes effect at the next login (Not yet live tested) |
| Answer press, ringing detection, clip playback on a real answered call | Not yet live tested, Requires a real call |
| Restart caveat | Changing "tự bấm nghe" restarts the watch job (a few seconds); a call in progress at that moment would lose its recording |

### Zalo call: first live Answer press pressed the wrong button (Dec 11, 00:31)

| Item | Status |
| --- | --- |
| Ringing detected by audio and by AX (dialog "Cuộc gọi thoại đến", `AXDialog` in `com.vng.zalo.zalocall`), AX dump auto-saved | Live Tested |
| Answer press by "first actionable child" | FAILED live: it pressed the unlabeled `AXButton`; the dialog closed 0.7 s later and the call never connected. Removed. |
| The dialog's structure: Qt window (`ZCalleeWindow`), no labels, one unlabeled `AXButton` and two unlabeled `AXCheckBox` (value 1), three texts (caller, title, one empty) | Live Tested (dump). The dump had no frames, so which element is Answer is NOT known |
| New selector (`zalo_call/answer.py`): a label that says answer wins; the `AXButton` is excluded; exactly one visible round unlabeled checkbox is pressed; anything else logs `answer_ambiguous` and presses nothing | Unit-tested on a sanitized fixture; Not yet live tested. It may still press the wrong checkbox if the one visible checkbox is not Answer |
| One press per ring; a ring ends only after the dialog and the ringtone have been gone for 8 s; the clip plays only once the ZaloCall mic is open | Not yet live tested |
| AX dump now includes every element's frame; `zalo-ax candidates` / `press-path` (presses only if role and frame still match) | Not yet live tested |

Likely outcome of the next call: `answer_ambiguous` with the frames of all three elements in the log, and nothing pressed.

### Zalo call: Answer rule from real frames, and the 00:44 timing miss (Dec 11)

| Item | Status |
| --- | --- |
| The unlabeled `AXButton` (22x22 at the dialog's top-right corner) HIDES the call window; Tiến saw "bị ẩn đi" at 00:31, the call was not declined | Live Tested (user observation, matches the close/hide icon in Zalo's resources) |
| Ring dialog frames (00:44 dump): dialog 344x232 at (1086,30); two 53x53 unlabeled checkboxes at y=188, x=1190 and x=1273, centred in the dialog; no labels, descriptions, identifiers or image names exist | Live Tested (dump) |
| Answer = the RIGHT button of the two big round bottom-row buttons (decline left, accept right) | Not yet live tested, and only supported by convention: the AX child order (left one first) is not layout, and nothing in the tree names the buttons. If wrong, the press declines the call; the log's `answer_outcome` says whether the mic opened |
| Attempts used to be spent before the dialog existed (4 tries at 00:43:57-00:44:00, none after the dialog appeared at 00:44:04, call missed) | FAILED live. Now an attempt that finds no dialog costs nothing, an AX ringing event tries at once, retries every 0.7 s until one press, connect, or the ring ends; a lock keeps it to one press per ring |
| `answer_outcome` log line (mic open within 10 s of the press or not) | Not yet live tested |

### Zalo call: the right-hand button is Answer (confirmed), AXPress is ignored (Dec 11, 09:45)

| Item | Status |
| --- | --- |
| Ring detected, evidence-based selector chose path `0.0.0.2` (right-hand 53x53 checkbox) and pressed it | Live Tested |
| The right-hand button is the green Answer button, the left one the red Decline | Live Tested (Tiến's screenshot of the ring dialog at 09:45; the AX tree has no label) |
| `AXPress` on these Qt buttons returns success (`ax_error 0`) but Zalo ignores it: no connect, `answer_outcome connected=false` | FAILED live |
| Click fallback in `zalo-ax press-path`: after AXPress, if the same element is still there ~1.5 s later, post ONE real left click (CGEvent move, down, up) at its freshly read centre, only inside the dialog, then put the pointer back; logged as `answer_click_fallback`. Needs only the Accessibility trust the app has; no osascript | Not yet live tested (deployed, never run against a ring) |
| Still one press per ring: the lock allows one `press-path` run, which is AXPress plus at most one click | Unit-tested for the log parsing; the click itself Requires a real call |
| After a successful answer: mic opens, clip plays into BlackHole, other side recorded | Not yet live tested, Requires a real call |

### Zalo call: speed-up after the first end-to-end call (Dec 11, 10:16)

The 10:16 call worked end to end. From the ring: answer decision +0.05 s, click fallback +4.1 s (AXPress plus about 4 s of waiting), in call +5.5 s, mic open +7.1 s, play request +7.9 s, BlackHole open +10.7 s (2.8 s to open), clip start +10.7 s.

| Item | Status |
| --- | --- |
| `press-path` skips AXPress (ignored by Zalo's Qt buttons) and posts the one CGEvent click at once, after re-checking role and frame; pointer restored; returns quickly | Not yet live tested |
| BlackHole output and the record tap are opened in the background when ringing is detected, and used for playback (a missed ring closes them again) | Not yet live tested |
| After the click, the clip starts as soon as the ZaloCall mic is open (audio state polled every 0.2 s for 25 s); the 0.8 s sleep and the 1 s poll are gone | Not yet live tested |
| One `latency` log line per answered call: ring_to_click, click_to_mic, mic_to_play, ring_to_play | Unit-tested; Not yet live tested |
| Expected: ring to clip about 3.5-5 s (was 10.7 s). Depends on how fast Zalo opens the mic after the click (about 3 s at 10:16) | Estimate |

### Zalo call: video call answered in 1.7 s, then the watch stopped answering (Dec 11, 10:37-10:38)

| Item | Status |
| --- | --- |
| Call 1 (VIDEO ring "Cuộc gọi video đến", caption button "Trả lời không mở camera") answered by an immediate click: ring to click 1.13 s, click to mic 0.61 s, ring to play 1.74 s | Live Tested |
| The caller ended at 10:38:02.8 but the clip kept playing until 10:38:12.7 (playback and recording were not stopped on call end) | FAILED live. Now playback checks the stop flag every 200 ms and the output stream is aborted, so the clip is silenced at once; recording and the warm devices are closed |
| Rings 2 (10:38:07) and 3 (10:38:19, 35 s) got no answer_decision: the old ring state (pressed, lock) and the running playback were never reset | FAILED live. Now one "episode" per ring, replaced whole on a new AX ringing transition or when a call ends (`zalo_call/watcher.py`) |
| New ring right after a call, and a ring while the old playback is still finishing | Unit-tested with fakes; Not yet live tested |
| Ringing > 3 s with no answer_decision logs `answer_stalled` and retries | Unit-tested; Not yet live tested |
| Video ring: click the labeled "Trả lời không mở camera" button if present (the logged label says which button was clicked), else the right-hand green button; AXPress/enabled flags are no longer required (the video dialog's buttons read disabled yet the click worked) | Unit-tested on a sanitized video fixture; Not yet live tested. At 10:37 the click went to the right-hand round button and the call connected |
| A ring while a call is connected (call waiting) is not answered | Unit-tested |
