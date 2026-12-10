# ADR 0007: Chat-first employees; no WorkforceOS dashboard

Status: accepted (replaces the standalone "Nhân viên số" view built in the first UI pass).

## Context
OpenMausBot's interaction model is a chat with a bot: you message it, it works and answers, and it asks you with cards
when it needs a decision. The first WorkforceOS pass added a separate dashboard (employee directory, task center,
approvals queue) with its own rail button. The owner rejected it: the product should keep OpenMausBot's chat-first
concept and logic, with each AI employee being a bot you chat with.

## Decision
- An employee **is** an upstream bot. `ChatBridge.createEmployeeWithBot` creates the WorkforceOS employee and calls
  `Store.createBot` (name, title, description and a soul generated from the role). `employee_bots` links the two.
- A chat line to the employee becomes a task through the Attention Engine (signal key = message id, so replays are
  idempotent). Task events become lines in that thread: an activity chip when work is received or running, text when it
  completes (with its evidence), fails, is escalated, blocked or cancelled.
- An approval a task waits on becomes a **fixed-option question card** (Duyệt / Từ chối), the same card kind upstream
  uses for approvals and access requests. The answer arrives at upstream's existing `/respond` route, which calls
  `resolveAccessRequest`; the workforce host answers first for its own `wf-apr-` request ids and returns null for
  everything else. Deciding it resumes or cancels the task and releases a message draft that waited on it.
- Management information uses upstream surfaces: the chat itself, and the inbox (cards that wait on a person already
  land there). No new view, rail button or page.
- The engines, the API and the audit chain stay as they are; only the presentation changed.

## Consequences
- No overview of all tasks or approvals in one place. If that is wanted later it should extend upstream's inbox or
  task panels, not add a dashboard.
- Employee creation from role templates is API-only until upstream's New Bot flow gets a role picker.
- The employee's model-driven agent isn't wired to call WorkforceOS yet (see LIMITATIONS.md).
- Answers to approval cards are decided as the organization owner.
