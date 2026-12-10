# Upstream audit

Base: OpenMausBot 0.1.200, commit `3d05444ccdc2ebe5362c23433fe753e4081c5317`, Apache-2.0.
`enterprise/` is under a separate source-available license and is not used or built on. "OpenMausBot"/"MausBot"
are the upstream project's names; WorkforceOS does not claim them.

## Upstream build and tests on this fork (box, Linux, Node 24)
- `pnpm build`: passed (about 1m38s), log `/workspace/workforceos-logs/upstream-build.log` (box only).
- Full upstream `vitest run`: see the "Upstream test result" section of TESTING.md for the recorded counts.

## Upstream files modified
| File | Change |
|---|---|
| `server/index.ts` | +1 import, +1 `ROUTES.push(createWorkforceRoutes(...))` |
| `src/state/store.tsx` | `"workforce"` view and `showWorkforce` action |
| `src/state/new-chat.ts` | `showWorkforce` leaves a new chat like other views |
| `src/App.tsx` | renders `WorkforcePage` for the `workforce` view |
| `src/components/RailFoot.tsx` | rail button "Nhân viên số" and relay of the `workforce` rail action |
| `electron/chrome-rail.mjs`, `.d.mts`, `.node-test.mjs` | `workforce` added to `RAIL_ACTIONS` |
| `NOTICE`, `README.md` | attribution and a WorkforceOS section |

## Upstream modules used (unchanged)
`server/saved-steps/resolve.ts` (`resolveStepSoon`, `matchApp`, `matchWindow`, `matchElement`), `server/saved-steps/driver-wire.ts`,
`server/saved-steps/rules.ts` (recipes, for `fromSavedStepsRecipe`), `server/computer-control.ts`, `shared/redact.ts`,
`server/routes/pass.ts`, `server/harness/http.ts`, `src/lib/relay-server.ts`, `src/lib/skins.ts`.
