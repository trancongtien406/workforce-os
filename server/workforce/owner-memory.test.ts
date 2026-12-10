import { describe, expect, it } from "vitest";
import { callWorkforceTool } from "./agent-tools.ts";
import { setEmployeeState } from "./employees.ts";
import { memoryHistory, recall } from "./memory.ts";
import { captureOwnerMessage, checkpointOf, contextPressure, extractOwnerFacts, PINNED_CAP, pinnedBlock, writeCheckpoint } from "./owner-memory.ts";
import { createTask, getTask, transitionTask } from "./tasks.ts";
import { seedOrg, testCtx } from "./testing/fixtures.ts";

function setup() {
  const ctx = testCtx();
  const seeded = seedOrg(ctx);
  const lan = seeded.employee();
  setEmployeeState(ctx, seeded.org.id, lan.id, "Starting", seeded.ownerActor, null);
  setEmployeeState(ctx, seeded.org.id, lan.id, "Idle", seeded.ownerActor, null);
  return { ctx, ...seeded, lan };
}
const at = Date.UTC(2026, 11, 10, 9, 26);

describe("owner memory (safety net)", () => {
  it("keeps facts, rules and preferences; drops questions and chit-chat", () => {
    const facts = extractOwnerFacts("Chào em. Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng. Em đăng bài chưa? Đừng bình luận vào nhóm chính trị.\nMình thích văn phong thân thiện.");
    expect(facts.map((fact) => [fact.kind, fact.content])).toEqual([
      ["semantic", "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng."],
      ["procedural", "Đừng bình luận vào nhóm chính trị."],
      ["procedural", "Mình thích văn phong thân thiện."],
    ]);
  });

  it("saves with source message and time, skips duplicates, supersedes on correction and keeps history", () => {
    const { ctx, org, lan } = setup();
    const first = captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng.", messageId: "m1", at });
    expect(first.stored).toHaveLength(1);
    const key = first.stored[0]!.key;
    const [row] = recall(ctx, org.id, { employeeId: lan.id, text: "Lễ Tân AI giá" });
    expect(row?.memory).toMatchObject({ key, source: "chat:m1@2026-12-10T09:26:00.000Z", scope: "employee", ownerId: lan.id });
    expect(captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng!", messageId: "m2", at }).skipped).toBe(1);
    expect(captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng.", messageId: "m1", at })).toMatchObject({ stored: [], skipped: 0 }); // mined once
    const fixed = captureOwnerMessage(ctx, org.id, lan.id, { text: "Sửa lại: trang Lễ Tân AI giá 399k một tháng, không phải 299k.", messageId: "m3", at: at + 60_000 });
    expect(fixed.stored).toEqual([{ key, content: "Sửa lại: trang Lễ Tân AI giá 399k một tháng, không phải 299k.", superseded: true }]);
    const history = memoryHistory(ctx, org.id, "semantic", "employee", lan.id, key);
    expect(history.map((item) => item.content)).toEqual(expect.arrayContaining(["Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng.", "Sửa lại: trang Lễ Tân AI giá 399k một tháng, không phải 299k."]));
    expect(pinnedBlock(ctx, org.id, lan.id)).toContain("399k");
    expect(pinnedBlock(ctx, org.id, lan.id)).not.toContain("299k một tháng.");
  });

  it("never stores a secret: a message holding a password or code is not mined", () => {
    const { ctx, org, lan } = setup();
    const result = captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang của mình là Lễ Tân AI, mật khẩu là hunter2-fake.", messageId: "m9", at });
    expect(result.stored).toEqual([]);
    expect(result.refusedSecret).toBeGreaterThan(0);
    expect(pinnedBlock(ctx, org.id, lan.id)).toBe("");
  });

  it("pins rules first and stays under the cap", () => {
    const { ctx, org, lan } = setup();
    for (let i = 0; i < 60; i++) captureOwnerMessage(ctx, org.id, lan.id, { text: `Sản phẩm số ${i} của mình là gói dịch vụ mẫu ${"x".repeat(i)} dành cho khách sạn ${i}.`, messageId: `f${i}`, at: at + i });
    captureOwnerMessage(ctx, org.id, lan.id, { text: "Luôn xưng em và gọi khách là anh/chị.", messageId: "r1", at: at - 1 });
    const block = pinnedBlock(ctx, org.id, lan.id);
    expect(block.length).toBeLessThanOrEqual(PINNED_CAP);
    expect(block.split("\n")[1]).toBe("• Luôn xưng em và gọi khách là anh/chị.");
  });
});

describe("task checkpoint", () => {
  it("update_task saves goal, progress, decisions and next step; later milestones carry the next step; list_my_tasks returns it", async () => {
    const { ctx, org, lan } = setup();
    const me = { kind: "employee" as const, id: lan.id };
    const { task } = createTask(ctx, org.id, me, { title: "Giới thiệu trang Lễ Tân AI", description: "Tìm nhóm khách sạn phù hợp, soạn bình luận giới thiệu", employeeId: lan.id, source: "human" });
    transitionTask(ctx, org.id, task.id, "QUEUED", me, "nhận việc");
    const out = await callWorkforceTool(ctx, org.id, lan.id, "update_task", { taskId: task.id, state: "PLANNING", reason: "đã tìm 3 nhóm", next: "soạn bình luận cho nhóm Khách sạn Đà Nẵng", decisions: "chỉ nhóm công khai" }) as { checkpoint: string };
    expect(out.checkpoint).toContain("Mục tiêu: Tìm nhóm khách sạn");
    expect(out.checkpoint).toContain("Bước tiếp theo: soạn bình luận cho nhóm Khách sạn Đà Nẵng");
    writeCheckpoint(ctx, org.id, transitionTask(ctx, org.id, task.id, "RUNNING", me, "bắt đầu"));
    expect(checkpointOf(ctx, org.id, lan.id, task.id)).toContain("Bước tiếp theo: soạn bình luận cho nhóm Khách sạn Đà Nẵng");
    expect(checkpointOf(ctx, org.id, lan.id, task.id)).toContain("Quyết định: chỉ nhóm công khai");
    const listed = await callWorkforceTool(ctx, org.id, lan.id, "list_my_tasks", {}) as { tasks: Array<{ id: string; checkpoint: string | null }> };
    expect(listed.tasks.find((item) => item.id === task.id)?.checkpoint).toContain("trạng thái RUNNING");
    const recalled = await callWorkforceTool(ctx, org.id, lan.id, "recall_memory", { query: "Lễ Tân AI bước tiếp theo" }) as { memories: Array<{ key: string }> };
    expect(recalled.memories.some((memory) => memory.key === `task:${task.id}`)).toBe(true);
    expect(getTask(ctx, org.id, task.id).state).toBe("RUNNING");
  });
});

describe("context pressure", () => {
  it("is judged only from the engine's own reading, at 60% of the window", () => {
    expect(contextPressure(undefined)).toEqual({ ratio: null, over: false });
    expect(contextPressure({ tokens: 0, window: 258_400 })).toEqual({ ratio: null, over: false });
    expect(contextPressure({ tokens: 150_000, window: 258_400 }).over).toBe(false);
    expect(contextPressure({ tokens: 155_040, window: 258_400 })).toEqual({ ratio: 0.6, over: true });
  });
});
