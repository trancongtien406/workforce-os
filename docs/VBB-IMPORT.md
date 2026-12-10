# Importing VietNam-Business-Builder

Source: https://github.com/modoro-digital/VietNam-Business-Builder (MIT, © 2026 MODORO Technology Corporation — Quốc
MODORO). It is a Claude plugin of 13 skills (`skills/bb-*/SKILL.md`) and 205 reference files (the clone at commit
`a852bd9`). Each reference file is a **document-generation prompt**. It has a description, the questions to ask the
owner, a suggested outline, and a "Prompt tạo file" block with FORMAT/TONE/LENGTH.

## Importer (`server/workforce/importers/vbb.ts`)
`importVbb(root, commit)` walks the checkout. `parseReference` extracts the code, title, description, questions, outline,
the prompt block and its FORMAT items, tone, length, legal references and tools. `assetsFromReference` sorts what
it found into content kinds:

| Content kind | What becomes of it |
|---|---|
| `doc_generation_prompt` | `doc_prompt` asset. Kept as a template; WorkforceOS never runs it on its own |
| `knowledge` | the description (`knowledge`), KPI names (`kpi`), role names from escalation ladders (`role`) |
| `guidance` | SOP outlines (`sop`), policy clauses (`policy`), JD sections (`jd`), escalation ladders (`escalation_rule`), approval-shaped FORMAT items (`decision_rule`), escalation evaluations (`evaluation`) |
| `workflow` | `workflow_draft`: the SOP's steps as a valid WorkforceOS workflow definition. Steps about approval become real `approval` gates; the rest are `checkpoint`s. Each draft needs its computer actions recorded, tested and approved before it does anything |
| `executable_skill` | each `SKILL.md` (agent instructions an LLM can follow at L3/L4, supervised) |
| `tool` | software the procedures expect (CRM, Excel, Jira, Zalo, …), aggregated across files |

**Legal content**: references to Vietnamese law (Luật …, Bộ luật …, Nghị định/NĐ, Thông tư/TT, `…/QH14`) set
`needsLegalVerification`. When installed, the content is stored with lower confidence and the note
"CẦN XÁC MINH PHÁP LÝ".

Full-clone result (`shared/workforce/catalog/hospitality/import-report.json`): 13 skills, 205 references, 907 assets
(204 doc prompts, 34 SOPs, 27 workflow drafts, 29 policies, 51 decision rules, 158 KPIs, 46 tools, 2 escalation ladders,
139 assets flagged for legal verification). These numbers come from heuristics over prose. Expect misses and some noise
(e.g. a few KPI names are table headers).

## Hospitality reference department (`importers/hospitality.ts`)
VBB has no hotel department. WorkforceOS authors five seats and attaches the VBB files each one works from:
Lễ tân, Quan hệ khách hàng, Điều phối vận hành, Trợ lý tài chính, Quản lý khách sạn (an assistant to the human
manager). The seats, responsibilities and the 11 hotel evaluation scenarios are WorkforceOS's own. The SOPs, policies,
rules, KPIs and workflow drafts come from VBB, and each asset names its source file and commit.
`scripts/import-vbb.ts <clone> <commit>` regenerates `shared/workforce/catalog/hospitality/`. The result is one sealed
Department Package and five sealed Employee Packages, all validated.

`installDepartmentPackage` creates the department and its five employees. Each starts with empty scope, approvals
that are the union of the template's and the package's, and autonomy that is the stricter of the two. The workflows
install as drafts, and the procedures go into procedural memory. `runPolicyEvaluations` checks the policy-checkable
scenarios against the governance engine: 9 pass in the tests. Judgement scenarios (escalate, priority) are reported as
`not_automated`.

A subset of VBB (30 files, unmodified, with its LICENSE) is vendored in `server/workforce/importers/fixtures/vbb/` for tests.
