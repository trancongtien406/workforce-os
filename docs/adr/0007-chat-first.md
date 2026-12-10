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
- The employee's own agent decides what in the conversation is work (update 2026-12-10: the earlier "every 4+ char
  line is a task" heuristic is removed). It records work with WorkforceOS tools (create/update task, request approval,
  attach evidence, complete/fail, recall/store memory, run an approved workflow) served by a stored URL MCP server that
  belongs to its bot, upstream's own mechanism for bot tools. The engines enforce permissions: own tasks only, no
  self-approval, the approval role is set from the action, no tool widens scope. Task events become lines in that thread: an activity chip when work is received or running, text when it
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
- Upstream's New bot dialog has a "Nhân viên AI" section (role template, skills, scope, autonomy, approvals); creating
  the bot creates the linked employee.
- Answers to approval cards are decided as the answering person with their WorkforceOS role.
