# Department package spec

Schema: `shared/workforce/schemas/department-package.schema.json`. Required: `kind: "department"`, `schemaVersion: 1`,
`id`, `version`, `name`, `publisher`, `license`, `employees[] {package, version, seat}` (1–50), `integrity`.
Optional: `handoffs[] {from, to, when}`, `sharedKnowledge[]`.

`validatePackage` validates department manifests with the same integrity, executable-content and secret checks as
employee packages. **Installing a department package is Not Implemented**: it needs a package source to resolve the
referenced employee packages.
