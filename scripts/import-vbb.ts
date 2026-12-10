// Imports a VietNam-Business-Builder checkout and writes the Hospitality reference department into
// shared/workforce/catalog/hospitality/, plus an import report. Usage:
//   node --experimental-strip-types scripts/import-vbb.ts /workspace/vbb [commit]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildHospitality } from "../server/workforce/importers/hospitality.ts";
import { importVbb } from "../server/workforce/importers/vbb.ts";
import { validatePackage } from "../server/workforce/packages.ts";

const [root, commit] = process.argv.slice(2);
if (!root) { console.error("usage: import-vbb.ts <vbb checkout> [commit]"); process.exit(2); }
const result = importVbb(root, commit);
const bundle = buildHospitality(result, commit);
if (bundle.missingSources.length) { console.error("missing VBB sources:", bundle.missingSources); process.exit(1); }
for (const manifest of [bundle.department, ...bundle.employees]) {
  const check = validatePackage(manifest);
  if (!check.ok) { console.error(manifest.id, check.errors); process.exit(1); }
}
const out = new URL("../shared/workforce/catalog/hospitality/", import.meta.url).pathname;
mkdirSync(join(out, "employees"), { recursive: true });
const write = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
write(join(out, "department.json"), bundle.department);
for (const manifest of bundle.employees) write(join(out, "employees", `${manifest.id}.json`), manifest);
write(join(out, "import-report.json"), {
  source: { repo: "https://github.com/modoro-digital/VietNam-Business-Builder", license: "MIT", ...(commit ? { commit } : {}) },
  skills: result.skills.length, references: result.references.length, assets: result.assets.length, stats: result.stats,
  legalReferences: [...new Set(result.assets.flatMap((asset) => asset.legalRefs))].sort(),
  note: "Assets flagged needsLegalVerification cite Vietnamese law; verify against the current legal text before use.",
});
console.log(`imported ${result.references.length} references from ${result.skills.length} skills into ${result.assets.length} assets; wrote ${bundle.employees.length} employee packages and 1 department package`);
