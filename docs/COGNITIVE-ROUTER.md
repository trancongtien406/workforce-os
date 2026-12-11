# Cognitive router (`server/workforce/router.ts`)

| Level | Meaning | Uses a model |
|---|---|---|
| L0 | Deterministic rule | no |
| L1 | Approved production workflow (success ≥ 90 % over ≥ 3 runs, preconditions met) | no |
| L2 | Local perception (accessibility tree, OCR, classifier) | no |
| L3 | Small/fast model | yes |
| L4 | Large reasoning model | yes |
| L5 | Human | no |

`route()` walks L0→L5 and records why each level was or was not usable (`considered`). Outside-scope work, identity
verification and high risk go to L5. Sensitive risk sets `requiresApproval`. An exhausted LLM budget skips L3/L4.
`escalate()` moves to the next level after a failure.

Status: Unit Tested. L3/L4 are routing decisions only: no provider call is wired in WorkforceOS yet
(Requires Credentials). Token use is recorded only from provider-reported counts; otherwise `unknown`.
