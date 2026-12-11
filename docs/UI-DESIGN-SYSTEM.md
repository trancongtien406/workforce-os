# WorkforceOS UI: design system notes

Applies the Design Intelligence Engine 3.0.0 (SKILL.md) to the three WorkforceOS surfaces only. Upstream OpenMausBot's
chat-first look is authoritative (`references/20-design-system.md`: an existing design system stays unless replaced on
request), so nothing upstream was redesigned and no new tokens or components were introduced.

## Scope and mode
Mode: **polish** of an existing product, small workflow. Surfaces:
1. New bot dialog, "Nhân viên AI" section (`src/components/bot-settings/WorkforceSection.tsx`).
2. The approval card in an employee's chat (`server/workforce/chat-bridge.ts`, wording in `chat-text.ts`).
3. Event messages in the chat (activity chips and text lines from task events).

Product job: a manager hires an AI employee by making a bot, talks to it, and decides what is sensitive in the chat
itself. Task-first, so no hero or dashboard; the first thing on each surface is the thing to decide.

## What upstream already defines (inventory, reused)
- Settings headings: 15px medium `text-ink`, helper line 13px `text-ink-secondary` (as in `PermissionsSection`).
- Inputs: `inputCls` from `bot-settings/field`; selects: the shared `Select`; checkboxes with `accent-accent`.
- Chat: bot text bubbles, the activity chip row, and the question card (`QuestionCard` over `AskCard`) with fixed options.

## Defects found (rendered screenshots in `before/`)
| Surface | Defect | Impact |
|---|---|---|
| Approval card | Showed only the summary. The role and the English action name ("refund") were lost; upstream's question card draws `subtitle` first and ignores the card title. | A manager could not tell what category or who must decide. |
| New bot section | 13px labels, no heading hierarchy, default-coloured checkboxes, the scope fields placed under three loose labels, placeholder text repeated three times. | Looked unlike the sibling settings sections; the scope boundary was not explained. |
| Event messages | Reviewed, not changed: short one-line Vietnamese messages, evidence as a bullet list, chips for received/running. Consistent with upstream rows. | None found. |

## Changes
**New bot section** (all existing tokens): each field has a 15px medium heading with a 13px helper line; role template first
because it pre-fills the rest; scope (apps, domains, folders) grouped under one heading that says what it limits; the
approval list is a two-column list of native checkboxes with `accent-accent`; permission and policy changes stay checked
and disabled with the reason "luôn bật". Native `<label>`/`<fieldset>`/`<legend>` give keyboard and screen-reader names.

**Approval card** (no upstream logic changes): upstream's question card shows `card.subtitle` as its question (title when
up to 160 characters, an expandable block when longer). The question now reads
`Hoàn tiền: Hoàn 500.000đ tiền cọc phòng 305 cho anh Minh (cần quản lý trở lên duyệt)`: category in Vietnamese
(`chat-text.ts` `ACTION_VI`, unknown actions keep their name), the summary, and the lowest role that may decide
(`ApprovalView.requiredRole`, now returned by the engine). Options stay the fixed `Duyệt` / `Từ chối`. The answer is still
checked against that role on the server (403 below it).

## Evidence levels (SKILL.md)
| Check | Level |
|---|---|
| Unit tests for wording (`chat-bridge.test.ts`) and form-to-request mapping (`WorkforceSection.test.ts`) | static/executed |
| Screenshots below, from the real server and UI in Chrome under xvfb at 1400x900 | rendered |
| Clicks through Templates → Add → Nhân viên AI → role select, driven by script | interaction-tested (happy path) |
| Visual review of the screenshots | model-viewed by the author only; no independent human review |
| Not run: keyboard-only pass, narrow viewport, reduced motion, text expansion beyond one long approval line | not-run |

## Before / after
| | Before | After |
|---|---|---|
| New bot, Nhân viên AI | ![](pr-screenshots/workforceos/before/new-bot-role-template.png) | ![](pr-screenshots/workforceos/new-bot-role-template.png) |
| Chat, approval card | ![](pr-screenshots/workforceos/before/chat-agent-tools.png) | ![](pr-screenshots/workforceos/chat-agent-tools.png) |

## Remaining gaps
- The dialog scrolls inside a 760px panel, so the approval checkboxes sit below the fold at 1400x900; not screenshotted.
- Wording is Vietnamese only (as in the rest of WorkforceOS); no locale keys were added.
- Role names are shown as plain words; no role badge, to stay within the question card's fields.
