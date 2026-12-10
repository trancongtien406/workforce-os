# Testing

## Commands
```
export COREPACK_HOME=$HOME/.cache/corepack
npx vitest run server/workforce server/routes/workforce.test.ts   # WorkforceOS
npx tsc -p tsconfig.workforce.json && npx tsc -b                                 # types
npx oxlint --deny-warnings server/workforce shared/workforce       # lint
node --test electron/chrome-rail.node-test.mjs                                   # rail action list
```

## WorkforceOS suites
| File | Covers | Kind |
|---|---|---|
| `server/workforce/tasks.test.ts` | task machine, guards, idempotency, timeouts, recovery | unit |
| `server/workforce/governance.test.ts` | roles, scope, policies, approvals, credentials, secrets, injection, audit chain | unit |
| `server/workforce/engine.test.ts` | memory, router, context, sessions/takeover | unit |
| `server/workforce/workflow/workflow.test.ts` | program, compiler, registry, executor on SandboxDesktop | sandbox |
| `server/workforce/intelligence.test.ts` | awareness, attention, decision, metrics, packages | unit |
| `server/routes/workforce.test.ts` | `/api/workforce` over a real HTTP server and SQLite file, incl. session→role RBAC | integration |
| `server/workforce/importers/importers.test.ts` | VBB parsing/classification/legal flags on vendored fixtures, Hospitality package validation, department install, policy evaluations | unit |
| `server/workforce/watchers/imap.test.ts` | IMAP watcher against a local fixture IMAP server (LOGIN, XOAUTH2, dedup, UIDVALIDITY reset, read-only) | integration (local fixture) |
| `server/workforce/messaging/messaging.test.ts` | inbound→task, approval-by-default, verified send, policy rules, handoff, takeover, timezone | unit |
| `server/workforce/messaging/zalo/zalo.test.ts` | Zalo skill and end-to-end flow in real headless Chrome against a local fixture page (skipped if no Chrome) | integration (local fixture) |
| `server/workforce/chat-bridge.test.ts` | upstream's real `Store`: employee = bot, chat line → task, progress/evidence/failure lines, approval card → decision | integration (real Store) |

Counts at the time of writing are in CHANGELOG.md and the PR description; rerun the commands for current numbers.

## Screenshots
The screenshot shows upstream's real chat UI: the real server (`server/dev-server.ts`, throwaway HOME, port 8801) and
`vite` (port 5201), seeded only through HTTP (`POST /api/workforce/employees`, `/tasks`, `/tasks/:id/transition`,
`/tasks/:id/evidence`, `/approvals`). `scripts/shoot.ts` drives headless Chrome over DevTools. No model turn is run (no AI
provider on the box), so the screenshot has no user line: a send is refused without a provider.

## Upstream test result
Recorded in the PR description from `/workspace/workforceos-logs/upstream-vitest.*` (box only).

## What is not tested
No live CUA desktop, no Electron run. One real model turn (Codex) was run in an employee's chat: see LIMITATIONS.md, Live test. No other engine was run.
