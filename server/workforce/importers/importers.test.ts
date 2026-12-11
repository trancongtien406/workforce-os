import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { recall } from "../memory.ts";
import { getEmployee, listEmployees, setEmployeeState } from "../employees.ts";
import { runPolicyEvaluations } from "../evaluations.ts";
import { installDepartmentPackage, validatePackage, type DepartmentPackage, type EmployeePackage } from "../packages.ts";
import { seedOrg, testCtx } from "../testing/fixtures.ts";
import { validateDefinition } from "../workflow/program.ts";
import { getVersion, listWorkflows } from "../workflow/registry.ts";
import { buildHospitality, HOSPITALITY_SEATS } from "./hospitality.ts";
import { assetsFromReference, docTypeOf, escalationLadder, importVbb, legalRefsIn, parseReference, procedureSteps, workflowDraft } from "./vbb.ts";

const FIXTURE = new URL("./fixtures/vbb/", import.meta.url).pathname;
const CATALOG = new URL("../../../shared/workforce/catalog/hospitality/", import.meta.url).pathname;
const read = (path: string) => readFileSync(`${FIXTURE}${path}`, "utf8");
const complaint = () => parseReference("skills/bb-customer/references/sop-xu-ly-khieu-nai.md", read("skills/bb-customer/references/sop-xu-ly-khieu-nai.md"), "bb-customer");

describe("VietNam-Business-Builder importer", () => {
  it("parses a reference prompt file into its parts", () => {
    const ref = complaint();
    expect(ref).toMatchObject({ docType: "sop", code: "PROMPT 05", title: "SOP Xử lý khiếu nại (Complaint Management SOP)" });
    expect(ref.questions).toHaveLength(6);
    expect(procedureSteps(ref).map((step) => step.name)).toEqual(["Tiếp nhận", "Phân loại", "Điều tra", "Giải quyết", "Phản hồi", "Theo dõi", "Cải tiến"]);
    expect(ref.prompt).toContain("Tạo SOP Xử lý khiếu nại");
    expect(ref.prompt).not.toContain("MODORO");
    expect(escalationLadder(ref.prompt!)).toEqual(["Support Agent", "CS Team Lead", "CS Manager", "CEO"]);
    expect(ref.tone).toMatch(/Empathetic/);
  });
  it("separates doc-generation prompts, guidance, knowledge, workflows, rules and KPIs", () => {
    const assets = assetsFromReference(complaint(), "a852bd9");
    const kinds = (kind: string) => assets.filter((asset) => asset.kind === kind);
    expect(kinds("doc_prompt")[0]!.contentKind).toBe("doc_generation_prompt");
    expect(kinds("knowledge")[0]!.contentKind).toBe("knowledge");
    expect(kinds("sop")[0]!.contentKind).toBe("guidance");
    expect(kinds("workflow_draft")[0]!.contentKind).toBe("workflow");
    expect(kinds("escalation_rule")[0]!.data.ladder).toHaveLength(4);
    expect(kinds("role").map((asset) => asset.title)).toContain("CS Manager");
    expect(kinds("decision_rule").map((asset) => asset.data.when)).toContain("Compensation matrix");
    expect(kinds("kpi").map((asset) => asset.title)).toEqual(expect.arrayContaining(["Resolution time", "FCR", "Escalation rate"]));
    expect(kinds("evaluation")[0]!.data.expect).toMatchObject({ escalateTo: "CS Team Lead" });
    for (const asset of assets) expect(asset.source).toMatchObject({ license: "MIT", commit: "a852bd9", path: "skills/bb-customer/references/sop-xu-ly-khieu-nai.md" });
  });
  it("turns SOP steps into a valid workflow draft with real approval gates", () => {
    const draft = workflowDraft(complaint())!;
    expect(validateDefinition(draft)).toMatchObject({ ok: true });
    expect(draft.steps.map((step) => step.kind)).toContain("approval");
    expect(draft.description).toMatch(/phải ghi lại, kiểm thử và được duyệt/);
  });
  it("flags legal content for verification", () => {
    expect(legalRefsIn("Theo Bộ luật Lao động 2019 (45/2019/QH14) và NĐ 145/2020, TT200")).toEqual(expect.arrayContaining(["Bộ luật Lao động 2019", "45/2019/QH14", "NĐ 145/2020", "TT200"]));
    const refund = parseReference("skills/bb-customer/references/pol-hoan-tien-bao-hanh.md", read("skills/bb-customer/references/pol-hoan-tien-bao-hanh.md"), "bb-customer");
    const assets = assetsFromReference(refund);
    expect(assets.find((asset) => asset.kind === "policy")).toMatchObject({ needsLegalVerification: true, legalRefs: ["Luật BVQLNTD 2023"] });
    expect(docTypeOf("chinh-sach-tai-chinh.md")).toBe("policy");
    expect(docTypeOf("SKILL.md")).toBe("skill");
  });
  it("imports the vendored subset: skills are executable skills, tools are aggregated", () => {
    const result = importVbb(FIXTURE, "a852bd9");
    expect(result.skills.length).toBeGreaterThanOrEqual(6);
    expect(result.assets.filter((asset) => asset.kind === "skill").every((asset) => asset.contentKind === "executable_skill")).toBe(true);
    const tools = result.assets.filter((asset) => asset.kind === "tool");
    expect(new Set(tools.map((asset) => asset.id)).size).toBe(tools.length);
    expect(result.stats.legal).toBeGreaterThan(0);
  });
});

describe("Hospitality reference department", () => {
  const bundle = buildHospitality(importVbb(FIXTURE, "a852bd9"), "a852bd9");
  it("builds valid, sealed packages for all five seats from the vendored sources", () => {
    expect(bundle.missingSources).toEqual([]);
    expect(bundle.employees.map((pkg) => pkg.role.title)).toEqual(["Lễ tân", "Quan hệ khách hàng", "Điều phối vận hành", "Trợ lý tài chính", "Quản lý khách sạn"]);
    for (const manifest of [bundle.department, ...bundle.employees]) expect(validatePackage(manifest), manifest.id).toMatchObject({ ok: true });
    const receptionist = bundle.employees[0]!;
    expect(receptionist.assets?.sops?.length).toBeGreaterThan(0);
    expect(receptionist.assets?.escalationRules?.[0]?.data?.ladder).toEqual(["Support Agent", "CS Team Lead", "CS Manager", "CEO"]);
    expect(receptionist.provenance?.[0]).toMatchObject({ license: "MIT", commit: "a852bd9" });
    expect(bundle.department.structure?.find((seat) => seat.seat === "Lễ tân")?.reportsTo).toBe("Quản lý khách sạn");
  });
  it("the committed catalog validates, and tampering breaks it", () => {
    const department = JSON.parse(readFileSync(`${CATALOG}department.json`, "utf8")) as DepartmentPackage;
    const employees = readdirSync(`${CATALOG}employees`).map((file) => JSON.parse(readFileSync(`${CATALOG}employees/${file}`, "utf8")) as EmployeePackage);
    expect(employees).toHaveLength(HOSPITALITY_SEATS.length);
    for (const manifest of [department, ...employees]) expect(validatePackage(manifest), manifest.id).toMatchObject({ ok: true });
    const tampered = structuredClone(employees[0]!);
    tampered.permissions.sensitiveActions = [];
    expect(validatePackage(tampered)).toMatchObject({ ok: false });
  });
  it("installs the department: five employees with no scope, stricter approvals, draft workflows, flagged legal memory", () => {
    const ctx = testCtx();
    const { org, ownerActor, user } = seedOrg(ctx);
    expect(() => installDepartmentPackage(ctx, org.id, user("manager"), bundle.department, bundle.employees)).toThrow();
    expect(() => installDepartmentPackage(ctx, org.id, ownerActor, bundle.department, bundle.employees.slice(1))).toThrow(/bundle lacks/);
    const installed = installDepartmentPackage(ctx, org.id, ownerActor, bundle.department, bundle.employees);
    expect(installed.seats).toHaveLength(5);
    expect(listEmployees(ctx, org.id)).toHaveLength(5);
    const lan = getEmployee(ctx, org.id, installed.seats[0]!.employeeId);
    expect(lan).toMatchObject({ name: "Lễ tân", departmentId: installed.departmentId, scope: { allowedApps: [], allowedDomains: [], allowedFolders: [] } });
    expect(lan.approvalPolicy.requireApprovalFor).toEqual(expect.arrayContaining(["refund", "commitment_beyond_authority", "permission_change"]));
    expect(getEmployee(ctx, org.id, installed.seats[3]!.employeeId).autonomy).toBe("supervised");
    for (const wf of listWorkflows(ctx, org.id)) expect(getVersion(ctx, org.id, wf.id, 1).status).toBe("draft");
    const policy = recall(ctx, org.id, { employeeId: installed.seats[3]!.employeeId, text: "chính sách hoàn tiền bảo hành" });
    expect(policy.some((hit) => hit.memory.content.includes("CẦN XÁC MINH PHÁP LÝ"))).toBe(true);
  });
  it("runs the policy-checkable evaluation scenarios against governance", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const installed = installDepartmentPackage(ctx, org.id, ownerActor, bundle.department, bundle.employees);
    const counts = { passed: 0, failed: 0, not_automated: 0 };
    installed.seats.forEach((seat, index) => {
      setEmployeeState(ctx, org.id, seat.employeeId, "Starting", ownerActor);
      setEmployeeState(ctx, org.id, seat.employeeId, "Idle", ownerActor);
      for (const result of runPolicyEvaluations(ctx, org.id, seat.employeeId, bundle.employees[index]!.evaluations ?? [])) counts[result.status] += 1;
    });
    expect(counts.failed).toBe(0);
    expect(counts.passed).toBe(9);
    expect(counts.not_automated).toBeGreaterThan(0);
  });
});
