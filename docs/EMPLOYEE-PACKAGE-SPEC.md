# Employee package spec

Schema: `shared/workforce/schemas/employee-package.schema.json` (JSON Schema draft-07), validated with ajv in
`server/workforce/packages.ts`.

Required: `kind: "employee"`, `schemaVersion: 1`, `id`, semver `version`, `name`, `publisher`, `license`, `role
{template, title, responsibilities?, skills?}`, `permissions {apps?, domains?, folders?, sensitiveActions?}`,
`integrity: "sha256:<hex>"`. Optional: `workflows` (workflow definitions), `knowledge` ({key, content}), `evaluations` ({id, scenario?, workflowId?, expect}),
`assets` (jd, sops, policies, decisionRules, escalationRules, kpis, docPrompts, tools; each {id, title, source,
needsLegalVerification, legalRefs, data}), `provenance`, `role.autonomy`. `permissions.sensitiveActions` uses the
WorkforceOS sensitive action ids (payment, money_transfer, refund, contract_sign, data_delete, permission_change,
sensitive_data_export, policy_change, commitment_beyond_authority, irreversible).

Validation also refuses: executable keys (`script`, `code`, `exec`, `postinstall`, …), executable-looking text
(`eval(`, `require(`, `<script`, `curl … | sh`, …), anything secret-like, an integrity hash that does not match the
canonical JSON (sorted keys, `integrity` excluded), and invalid workflow definitions.

Install (admin+): creates the employee with an **empty scope**, approvals = template ∪ package sensitive actions and
the stricter autonomy; `permissions` is returned as a review list for an admin
to grant; workflows install as **drafts**; knowledge becomes employee semantic memory with provenance
`package:<id>@<version>`; an `installations` row and an audit event are written.
Export (`exportEmployeePackage`) computes the integrity hash. Status: Unit Tested. No marketplace or signing yet.
