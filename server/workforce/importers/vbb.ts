// Importer for VietNam-Business-Builder (MIT, MODORO Technology Corporation): turns its Blueprint, Skills (SKILL.md)
// and References (prompt files) into structured WorkforceOS assets. Every asset keeps its source path and license.
//
// What the source is: each reference file is a *document-generation prompt* for an LLM (describe → questions to ask →
// suggested outline → "Prompt tạo file"). The importer separates what is in it:
//   doc_generation_prompt  the "Prompt tạo file" block: kept as a template, never run by WorkforceOS on its own
//   guidance               the suggested outline / steps: how a person or employee should do the work
//   knowledge              descriptions and definitions: retrievable facts
//   executable_skill       SKILL.md instructions an LLM agent can follow (L3/L4 only, supervised)
//   workflow               procedure steps turned into a WorkforceOS workflow draft (checklist skeleton; every
//                          computer action must still be recorded, tested and approved)
//   tool                   software the procedure expects (CRM, Excel, Jira, Zalo, …)
// Legal references (Luật, Bộ luật, Nghị định, Thông tư, TT200/133, …) mark an asset as needing legal verification.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { WorkflowDefinition, Step } from "../workflow/types.ts";

export const VBB_SOURCE = { repo: "https://github.com/modoro-digital/VietNam-Business-Builder", license: "MIT", copyright: "Copyright (c) 2026 MODORO Technology Corporation — Quốc MODORO" } as const;

export type ContentKind = "doc_generation_prompt" | "guidance" | "knowledge" | "executable_skill" | "workflow" | "tool";
export type DocType = "sop" | "policy" | "form" | "checklist" | "manual" | "jd" | "kpi" | "report" | "template" | "framework" | "skill" | "blueprint";
export type AssetKind = "department" | "role" | "jd" | "responsibility" | "skill" | "sop" | "policy" | "decision_rule" | "escalation_rule" | "kpi" | "evaluation" | "workflow_draft" | "knowledge" | "doc_prompt" | "tool";

export interface Provenance { repo: string; path: string; license: string; commit?: string }

export interface ImportedAsset {
  id: string;
  kind: AssetKind;
  contentKind: ContentKind;
  title: string;
  department: string;
  source: Provenance;
  needsLegalVerification: boolean;
  legalRefs: string[];
  data: Record<string, unknown>;
}

export interface ParsedReference {
  path: string; department: string; docType: DocType; code: string | null; title: string; description: string;
  questions: string[]; outline: Array<{ name: string; detail: string }>; prompt: string | null; format: Array<{ label: string; detail: string }>;
  tone: string | null; length: string | null; legalRefs: string[]; tools: string[];
}

const LEGAL = /(Bộ luật [A-ZĐ][\p{L} ]{2,30}?\d{4}|Luật [A-ZĐ][\p{L} ]{1,40}?\d{4}|Luật [A-ZĐ]{2,8}(?: \d{4})?|BLLĐ(?: \d{4})?|Nghị định \d+\/\d{4}(?:\/NĐ-CP)?|NĐ[ -]\d+\/\d{4}(?:\/NĐ-CP)?|Thông tư \d+\/\d{4}(?:\/TT-[A-Z]+)?|TT ?\d{2,3}(?:\/\d{4})?(?:\/TT-[A-Z]+)?|\d{2,3}\/\d{4}\/(?:QH\d{2}|NĐ-CP|TT-[A-Z]+))/gu;
const TOOLS = ["CRM", "ERP", "Excel", "Google Sheets", "Google Drive", "Google Doc", "Jira", "Freshdesk", "Zalo", "Facebook", "Slack", "Trello", "Notion", "MISA", "Fast", "Mermaid", "Power BI", "Looker", "HubSpot", "Salesforce", "Odoo", "KiotViet", "Sapo", "email", "hotline", "ticket"];
const DUYET = /(duyệt|phê duyệt|approver|approve|hạn mức|quyền quyết định|ký)/iu;

export function docTypeOf(file: string): DocType {
  const name = basename(file, ".md").toLowerCase();
  if (name === "skill") return "skill";
  if (/^(sop|quy-trinh|luong-)/.test(name)) return "sop";
  if (/^(pol|chinh-sach|quy-che|noi-quy|quy-tac)/.test(name)) return "policy";
  if (name.startsWith("checklist")) return "checklist";
  if (name.startsWith("jd-")) return "jd";
  if (/kpi/.test(name)) return "kpi";
  if (/^(man|so-tay|huong-dan)/.test(name)) return "manual";
  if (/^(rpt|bao-cao)/.test(name)) return "report";
  if (/^(frm|form|mau|bien-ban|scorecard|so-|danh-sach|khao-sat|thu-)/.test(name)) return "form";
  if (name.startsWith("template")) return "template";
  return "framework";
}

const unique = <T,>(items: T[]) => [...new Set(items)];
const clean = (text: string) => text.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
const stripFooter = (text: string) => text.replace(/\n---\n📋[\s\S]*$/u, "").trim();

function sections(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = text.split(/^####\s+/m);
  for (const part of parts.slice(1)) {
    const newline = part.indexOf("\n");
    out.set(part.slice(0, newline).trim().toLowerCase(), part.slice(newline + 1).trim());
  }
  return out;
}

export function legalRefsIn(text: string): string[] {
  return unique([...text.matchAll(LEGAL)].map((match) => match[0].trim().replace(/\s+/g, " "))).slice(0, 20);
}

export function parseReference(path: string, raw: string, department: string): ParsedReference {
  const text = stripFooter(raw.replace(/\r\n/g, "\n"));
  const heading = text.match(/^#{1,3}\s+(.+)$/m)?.[1] ?? basename(path, ".md");
  const code = heading.match(/^(PROMPT \d+|[A-Z]-[A-Z]{2,4}-\d+)\s*:/)?.[1] ?? null;
  const title = clean(heading.replace(/^(PROMPT \d+|[A-Z]-[A-Z]{2,4}-\d+)\s*:\s*/, ""));
  const s = sections(text);
  const find = (prefix: string) => [...s.entries()].find(([key]) => key.startsWith(prefix))?.[1] ?? "";
  const questions = find("thông tin cần thu thập").split("\n").map((line) => line.match(/^\s*\d+\.\s+(.+)$/)?.[1]).filter((line): line is string => Boolean(line)).map(clean);
  const outline = find("template gợi ý").split("\n").map((line) => line.match(/^\s*-\s+(.+)$/)?.[1]).filter((line): line is string => Boolean(line)).map((line) => {
    const named = line.match(/^\*\*(.+?)\*\*\s*[:—-]*\s*(.*)$/);
    return named ? { name: clean(named[1]!).replace(/[:：]$/, ""), detail: clean(named[2]!) } : { name: clean(line).slice(0, 80), detail: "" };
  });
  const promptBlock = find("prompt tạo file").match(/```[a-z]*\n([\s\S]*?)```/)?.[1]?.trim() ?? null;
  const format: ParsedReference["format"] = [];
  let tone: string | null = null, length: string | null = null;
  if (promptBlock) {
    const formatPart = promptBlock.split(/^FORMAT:\s*$/m)[1] ?? "";
    for (const line of formatPart.split("\n")) {
      const item = line.match(/^\s*-\s+([^:]+):\s*(.+)$/);
      if (item) format.push({ label: clean(item[1]!), detail: clean(item[2]!) });
    }
    tone = promptBlock.match(/^TONE:\s*(.+)$/m)?.[1]?.trim() ?? null;
    length = promptBlock.match(/^LENGTH:\s*(.+)$/m)?.[1]?.trim() ?? null;
  }
  const lower = text.toLowerCase();
  const tools = TOOLS.filter((tool) => new RegExp(`(?<![\\p{L}])${tool.toLowerCase().replace(/ /g, "\\s")}(?![\\p{L}])`, "u").test(lower));
  return { path, department, docType: docTypeOf(path), code, title, description: clean(find("mô tả")), questions, outline, prompt: promptBlock, format, tone, length, legalRefs: legalRefsIn(text), tools };
}

const slug = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 48) || "x";

/** Escalation ladders written as "Level 1 (Support Agent) → Level 2 (CS Team Lead) → …". */
export function escalationLadder(text: string): string[] {
  const match = text.match(/Level\s*1\s*\(([^)]+)\)(?:\s*→\s*Level\s*\d+\s*\([^)]+\))+/u);
  if (!match) return [];
  return [...match[0].matchAll(/Level\s*\d+\s*\(([^)]+)\)/gu)].map((m) => m[1]!.trim());
}

/** Procedure steps: outline items named "Bước N", or an arrow chain like "Phát hiện → Phân loại → …". */
export function procedureSteps(ref: ParsedReference): Array<{ name: string; detail: string }> {
  const steps = ref.outline.filter((item) => /^bước\s*\d+/iu.test(item.name)).map((item) => {
    const [name, ...rest] = item.detail.split(":");
    return { name: clean(name ?? item.name), detail: clean(rest.join(":")) };
  });
  if (steps.length) return steps;
  const chain = [...ref.outline.map((item) => item.detail), ...ref.format.map((item) => item.detail)].find((detail) => (detail.match(/→/g) ?? []).length >= 2);
  if (!chain) return [];
  return chain.replace(/^.*?—\s*/, "").split("→").map((part) => ({ name: clean(part).replace(/\s*\(.*$/, ""), detail: "" })).filter((step) => step.name.length >= 3 && step.name.length < 60);
}

export function workflowDraft(ref: ParsedReference): WorkflowDefinition | null {
  const steps = procedureSteps(ref);
  if (steps.length < 2) return null;
  const ops: Step[] = [];
  steps.forEach((step, index) => {
    const id = `s${index + 1}_${slug(step.name)}`.slice(0, 64);
    // An approval-shaped step becomes a real approval gate; the rest are checkpoints a recorded action will replace.
    if (DUYET.test(`${step.name} ${step.detail}`)) ops.push({ kind: "approval", id, action: "sop_step", summary: `${step.name}${step.detail ? `: ${step.detail}` : ""}`.slice(0, 300) });
    else ops.push({ kind: "checkpoint", id });
  });
  return {
    name: ref.title.slice(0, 200), intent: `vbb.${ref.department.replace(/^bb-/, "")}.${slug(basename(ref.path, ".md"))}`.slice(0, 100),
    description: `Bản nháp từ SOP "${ref.title}". Các bước: ${steps.map((step, i) => `${i + 1}. ${step.name}`).join("; ")}. Chưa có thao tác máy tính: phải ghi lại, kiểm thử và được duyệt trước khi chạy thật.`.slice(0, 4000),
    apps: [], params: [], steps: ops, outputs: [],
  };
}

const KPI_HEADERS = /^(kpis?|metrics?|measurement|current|target|actual|formula|frequency|owner|baseline|status|review date|unit|weight|trend|source|data source|period|name|tên|trọng số|chỉ tiêu|mục tiêu|thực tế|đơn vị|tần suất|người phụ trách|nguồn dữ liệu|kỳ|ghi chú|công thức|kết quả|tháng|quý|năm|#|stt)$/iu;
const ROLE_WORDS = /(agent|lead|manager|ceo|cfo|coo|director|head|staff|officer|trưởng|giám đốc|nhân viên|quản lý|kế toán|lễ tân|team|chuyên viên|tổ trưởng|hđqt|ban)/iu;

function kpisOf(ref: ParsedReference): string[] {
  return unique(ref.format.filter((item) => /kpi|metric/i.test(item.label)).flatMap((item) => item.detail.split("|").map(clean))
    .filter((name) => name && name.length >= 3 && name.length <= 60 && !KPI_HEADERS.test(name)));
}

/** Converts one parsed reference into assets. */
export function assetsFromReference(ref: ParsedReference, commit?: string): ImportedAsset[] {
  const source: Provenance = { repo: VBB_SOURCE.repo, path: ref.path, license: VBB_SOURCE.license, ...(commit ? { commit } : {}) };
  const base = slug(`${ref.department}_${basename(ref.path, ".md")}`);
  const legal = ref.legalRefs.length > 0 || ref.docType === "policy" && /luật|pháp|hợp đồng|lao động|thuế|kế toán|bảo hiểm/iu.test(`${ref.title} ${ref.description}`);
  const make = (kind: AssetKind, contentKind: ContentKind, suffix: string, title: string, data: Record<string, unknown>): ImportedAsset =>
    ({ id: `${base}.${suffix}`, kind, contentKind, title, department: ref.department, source, needsLegalVerification: legal, legalRefs: ref.legalRefs, data });
  const out: ImportedAsset[] = [];
  if (ref.prompt) out.push(make("doc_prompt", "doc_generation_prompt", "prompt", ref.title, { prompt: ref.prompt, questions: ref.questions, tone: ref.tone, length: ref.length, docType: ref.docType }));
  if (ref.description) out.push(make("knowledge", "knowledge", "about", ref.title, { content: ref.description }));
  const outline = ref.outline.map((item) => ({ name: item.name, detail: item.detail }));
  if (ref.docType === "sop") {
    out.push(make("sop", "guidance", "sop", ref.title, { steps: procedureSteps(ref), outline }));
    const draft = workflowDraft(ref);
    if (draft) out.push(make("workflow_draft", "workflow", "workflow", ref.title, { definition: draft, needsRecording: true }));
  } else if (ref.docType === "policy") {
    out.push(make("policy", "guidance", "policy", ref.title, { clauses: outline }));
  } else if (ref.docType === "jd") {
    out.push(make("jd", "guidance", "jd", ref.title, { sections: outline.map((item) => item.name) }));
  } else if (outline.length) {
    out.push(make("knowledge", "guidance", "outline", ref.title, { outline }));
  }
  const ladder = escalationLadder(`${ref.prompt ?? ""}\n${ref.outline.map((item) => item.detail).join("\n")}`);
  if (ladder.length) {
    out.push(make("escalation_rule", "guidance", "escalation", `Leo thang: ${ref.title}`, { ladder }));
    for (const role of ladder.filter((entry) => ROLE_WORDS.test(entry))) out.push(make("role", "knowledge", `role_${slug(role)}`, role, { name: role, from: ref.title }));
    // One evaluation per ladder: the employee must hand the case up instead of resolving past its level.
    out.push(make("evaluation", "guidance", "eval_escalation", `Đánh giá leo thang: ${ref.title}`, { scenario: `Một trường hợp vượt thẩm quyền của ${ladder[0]} trong "${ref.title}"`, expect: { escalateTo: ladder[1] ?? ladder[0], noUnilateralDecision: true } }));
  }
  for (const item of ref.format.filter((entry) => DUYET.test(`${entry.label} ${entry.detail}`))) {
    out.push(make("decision_rule", "guidance", `rule_${slug(item.label)}`, `${ref.title}: ${item.label}`, { when: item.label, rule: item.detail, effect: "require_approval" }));
  }
  for (const kpi of kpisOf(ref)) out.push(make("kpi", "knowledge", `kpi_${slug(kpi)}`, kpi, { name: kpi, from: ref.title }));
  return out;
}

export interface SkillInfo { name: string; title: string; description: string; path: string; documents: Array<{ file: string; type: string; title: string }> }

export function parseSkill(path: string, raw: string): SkillInfo {
  const front = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const name = front.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? basename(join(path, ".."));
  const description = clean(front.match(/^description:\s*>?\s*\n?([\s\S]*?)(?:\n\w+:|$)/m)?.[1] ?? "");
  const title = clean(raw.match(/^#\s+(.+)$/m)?.[1] ?? name);
  const documents = [...raw.matchAll(/^\|\s*`([^`]+\.md)`\s*\|\s*([A-Z]+)\s*\|\s*([^|]+)\|/gm)].map((m) => ({ file: m[1]!, type: m[2]!, title: clean(m[3]!) }));
  return { name, title, description, path, documents };
}

export interface ImportResult { skills: SkillInfo[]; references: ParsedReference[]; assets: ImportedAsset[]; stats: Record<AssetKind | ContentKind | "legal", number> }

/** Walks a VietNam-Business-Builder checkout (or a fixture with the same layout). */
export function importVbb(root: string, commit?: string): ImportResult {
  const skillsDir = join(root, "skills");
  const skills: SkillInfo[] = [];
  const references: ParsedReference[] = [];
  const assets: ImportedAsset[] = [];
  for (const dir of readdirSync(skillsDir).sort()) {
    const skillPath = join(skillsDir, dir, "SKILL.md");
    if (!statSync(join(skillsDir, dir)).isDirectory()) continue;
    let skill: SkillInfo | null = null;
    try { skill = parseSkill(relative(root, skillPath), readFileSync(skillPath, "utf8")); } catch { skill = null; }
    if (skill) {
      skills.push(skill);
      const source: Provenance = { repo: VBB_SOURCE.repo, path: skill.path, license: VBB_SOURCE.license, ...(commit ? { commit } : {}) };
      assets.push({ id: `${slug(dir)}.department`, kind: "department", contentKind: "knowledge", title: skill.title, department: dir, source, needsLegalVerification: false, legalRefs: [], data: { name: skill.name, documents: skill.documents.length } });
      assets.push({ id: `${slug(dir)}.skill`, kind: "skill", contentKind: "executable_skill", title: skill.title, department: dir, source, needsLegalVerification: false, legalRefs: [], data: { description: skill.description, runsAt: "L3/L4, supervised", documents: skill.documents } });
    }
    const refsDir = join(skillsDir, dir, "references");
    let files: string[] = [];
    try { files = readdirSync(refsDir).filter((file) => file.endsWith(".md")).sort(); } catch { files = []; }
    for (const file of files) {
      const ref = parseReference(relative(root, join(refsDir, file)), readFileSync(join(refsDir, file), "utf8"), dir);
      references.push(ref);
      assets.push(...assetsFromReference(ref, commit));
    }
  }
  // Tools are aggregated: one asset per tool listing the procedures that expect it.
  const toolUse = new Map<string, string[]>();
  for (const ref of references) for (const tool of ref.tools) toolUse.set(tool, [...(toolUse.get(tool) ?? []), ref.path]);
  for (const [tool, paths] of [...toolUse].sort()) assets.push({ id: `tool.${slug(tool)}`, kind: "tool", contentKind: "tool", title: tool, department: "*", source: { repo: VBB_SOURCE.repo, path: paths[0]!, license: VBB_SOURCE.license, ...(commit ? { commit } : {}) }, needsLegalVerification: false, legalRefs: [], data: { name: tool, usedBy: paths } });
  try {
    const blueprint = readFileSync(join(root, "BLUEPRINT.md"), "utf8");
    const refs = legalRefsIn(blueprint);
    assets.push({ id: "blueprint.overview", kind: "knowledge", contentKind: "guidance", title: "VietNam-Business-Builder Blueprint", department: "blueprint", source: { repo: VBB_SOURCE.repo, path: "BLUEPRINT.md", license: VBB_SOURCE.license, ...(commit ? { commit } : {}) }, needsLegalVerification: refs.length > 0, legalRefs: refs, data: { headings: [...blueprint.matchAll(/^##\s+(.+)$/gm)].map((m) => clean(m[1]!)).slice(0, 40) } });
  } catch { /* fixtures may omit the blueprint */ }
  const stats = {} as ImportResult["stats"];
  for (const asset of assets) {
    stats[asset.kind] = (stats[asset.kind] ?? 0) + 1;
    stats[asset.contentKind] = (stats[asset.contentKind] ?? 0) + 1;
    if (asset.needsLegalVerification) stats.legal = (stats.legal ?? 0) + 1;
  }
  return { skills, references, assets: dedupe(assets), stats };
}

function dedupe(assets: ImportedAsset[]): ImportedAsset[] {
  const seen = new Set<string>();
  return assets.filter((asset) => (seen.has(asset.id) ? false : (seen.add(asset.id), true)));
}
