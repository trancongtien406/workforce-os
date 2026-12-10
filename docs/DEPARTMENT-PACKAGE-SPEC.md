# Department package spec

Schema: `shared/workforce/schemas/department-package.schema.json`. Required: `kind: "department"`, `schemaVersion: 1`,
`id`, `version`, `name`, `publisher`, `license`, `employees[] {package, version, seat}` (1–50), `integrity`.
Optional: `handoffs[] {from, to, when}`, `sharedKnowledge[]`.

Optional `structure[] {seat, title, reportsTo}` and `provenance[]` are also allowed. `validatePackage` applies the same
integrity, executable-content and secret checks as for employee packages. `installDepartmentPackage(ctx, org, admin,
manifest, bundle)` resolves each seat's employee package by exact id and version from a local bundle. It installs them
into a new department row (with seats, structure, handoffs and provenance), all in one transaction. The reference
example is `shared/workforce/catalog/hospitality/`.
