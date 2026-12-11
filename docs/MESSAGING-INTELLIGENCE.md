# Messaging Intelligence

## Communication Workspace (data and API; the chat is the UI)
There is no separate screen (ADR 0007): inbound tasks, drafts waiting on approval and send results appear in the assigned
employee's chat through the chat bridge. Approving the card releases the send.

Data lives in `comm_connections`, `comm_conversations`, `comm_messages`, `comm_drafts`, `comm_sends` and `comm_settings`
(migration v3; the older generic `conversations` and `messages` tables stay unused placeholders). Each conversation
records its channel, customer, assigned employee, status (open, waiting_approval, waiting_customer, handed_off, closed),
control mode, consent, unread count, its history and drafts, and its current task.

| Kind of state | Values (VI label) | Meaning |
|---|---|---|
| Control | manual (Thủ công), approval_required (Cần phê duyệt, **default**), automatic (Tự động), human_controlled (Người đang xử lý) | who may reply |
| Connection | connected, disconnected, requires_authentication, unsupported, sandbox | set only by a live check (`checkConnection`) or an explicit honest default (Zalo = requires_authentication, email replies = unsupported) |

API (`/api/workforce/comms`; reads need viewer, writes need operator, policy and connections need admin): `GET /comms`,
`GET /comms/conversations/:id`, `POST …/drafts`, `POST …/control`, `POST …/assign`, `POST …/consent`,
`POST /comms/drafts/:id/submit`, `POST /comms/drafts/:id/send`, `PUT /comms/policy`, `POST /comms/connections`,
`POST /comms/connections/:id/{check,attach,poll}`, and `POST /comms/sandbox/:id/inbound` (sandbox only). Deciding an approval
through `/approvals/:id/decide` updates the drafts waiting on it.

## Messaging policy (`messaging/policy.ts`)
The policy covers allowed channels, allowed and blocked recipients (globs over `channel:externalId`), working hours in
the org timezone (outside them a send is **held** for approval, never dropped), blocked content patterns, maximum
length, rate limits per conversation and per org per hour, consent (a revoked consent always blocks, and a required
consent blocks until granted), duplicate prevention (the same normalised text to the same conversation inside the
window), and handoff keywords. Drafts that contain instruction-like text copied from untrusted content are blocked.
The policy is checked when a draft is submitted and again just before it is sent (rate limits, duplicates, control).

Default content rules block 9–16-digit numbers, which catches bank and card numbers but also phone numbers, and the
words password/OTP. Change them in `PUT /comms/policy`.

## Flow
- **Inbound**: `pollChannel` (detectNew + readConversation) stores new messages, deduped by external id or a content
  hash. The result goes to an awareness Signal (`thread` = conversation, so bursts fold per conversation only), then
  the Attention Engine. Each message creates a task, unless the conversation already has an open task, in which case
  the message is added to that task as evidence. A handoff keyword, or the conversation being handed off, escalates
  the task to a person.
- **Outbound**: `createDraft` (the assigned employee or an operator), then `submitDraft`:
  1. The messaging policy is checked first, then governance (`message.send` on `channel:externalId` must be granted).
  2. **Approval is required by default.** An employee sends without approval only when the conversation is
     `automatic`, governance allows it outright (the employee is not supervised and the action is not sensitive), and
     the policy holds nothing back.
  3. A person's own message in a manual or approval-required conversation counts as approved by them.

  `dispatchDraft` then re-checks the policy, looks for a human takeover, sends, and checks in the channel that the
  message appeared. The result is recorded as `verification` evidence on the task, and the task completes only when
  the message was seen there.
- **Human takeover**: an outbound message in the channel that WorkforceOS didn't send, or text in the composer that it
  didn't type, switches the conversation to `human_controlled` and blocks the draft. Outbound messages that existed
  the first time WorkforceOS saw a conversation count as history, not a takeover.

## Zalo Web Application Skill (`messaging/zalo/`)
- **Actions**: `ZaloWebSkill` implements `status`, `detectNew`, `readConversation`, `search`, `send`, `verifySent` and
  `detectHumanTakeover`.
- **Browser driver**: it drives the page through `CdpPage`, a minimal Chrome DevTools Protocol client.
  - It only attaches to a DevTools endpoint on loopback.
  - Input uses real `Input.dispatchMouseEvent`, `Input.insertText` and `Input.dispatchKeyEvent`.
  - There is no stealth, no fingerprint spoofing and no CAPTCHA or QR handling. The skill never logs in. When the QR
    page shows, it reports `requires_authentication` and stops.
  - This is a direct CDP adapter, not yet upstream's browser engine or the Cua computer-use driver.
- **Tests**: `zalo.test.ts` starts a real headless Chrome against `zalo/fixture.html`, a local page that **mimics the
  structure** of the Zalo web app. It covers sign-in detection, reading, search, send, verify (including a failed
  delivery), takeover detection, and the end-to-end flow from message to task to approval to verified send.
- **Live status: Requires Credentials.**
  1. The owner starts Chrome with `--remote-debugging-port` on loopback.
  2. They sign in at chat.zalo.me themselves.
  3. An admin calls `POST /comms/connections/:id/attach {devtools}`.

  The selectors in `DEFAULT_ZALO_SELECTORS` are assumptions about the structure and have **not** been checked against
  the live site. They must be calibrated on a real session before live use, because Zalo's markup is not a public API
  and can change.
