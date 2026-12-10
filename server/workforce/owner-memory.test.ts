import { describe, expect, it } from "vitest";
import { callWorkforceTool } from "./agent-tools.ts";
import { requestApproval } from "./approvals.ts";
import { setEmployeeState } from "./employees.ts";
import { memoryHistory, recall, remember } from "./memory.ts";
import { backfillCheckpoints, captureOwnerMessage, checkpointOf, contextPressure, extractOwnerItems, ownerClauses, PINNED_CAP, pinnedBlock, writeCheckpoint } from "./owner-memory.ts";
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
const OWNER_1626 = "giờ bạn vào trang cá nhân của mình đó là lễ tân AI là hiểu tính năng mình làm gì, bây giờ bạn đi lướt cmt dạo đi";
const items = (text: string) => extractOwnerItems(text).map((item) => [item.type, item.content]);

describe("owner sentences split into facts, rules and instructions (heuristic)", () => {
  it("splits on Vietnamese connectors and keeps the fact named inside an order", () => {
    expect(ownerClauses(OWNER_1626)).toEqual(["bạn vào trang cá nhân của mình đó là lễ tân AI là hiểu tính năng mình làm gì", "bạn đi lướt cmt dạo đi"]);
    expect(items(OWNER_1626)).toEqual([
      ["fact", "Trang cá nhân của chủ (anh) là lễ tân AI"],
      ["fact", "Trang cá nhân của chủ (anh) (lễ tân AI) cho thấy tính năng chủ (anh) làm gì"],
      ["instruction", "bạn vào trang cá nhân của mình đó là lễ tân AI là hiểu tính năng mình làm gì"],
      ["instruction", "bạn đi lướt cmt dạo đi"],
    ]);
    expect(extractOwnerItems(OWNER_1626).every((item) => item.raw === OWNER_1626)).toBe(true);
  });

  it("tells standing rules and preferences from orders; drops questions and empty orders", () => {
    expect(items("Chào em. Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng. Em đăng bài chưa? Đừng bình luận vào nhóm chính trị.\nMình thích văn phong thân thiện.")).toEqual([
      ["fact", "Trang Lễ Tân AI là sản phẩm của chủ (anh), giá 299k một tháng"],
      ["rule", "Đừng bình luận vào nhóm chính trị"],
      ["rule", "Chủ (anh) thích văn phong thân thiện"],
    ]);
    expect(items("Luôn xưng em với khách và gọi khách là anh/chị.")).toEqual([["rule", "Luôn xưng em với khách và gọi khách là anh/chị"]]);
    expect(items("rồi đi tham gia nhóm")).toEqual([["instruction", "đi tham gia nhóm"]]);
    expect(items("Hãy mở Safari rồi em tự chọn một bài")).toEqual([["instruction", "Hãy mở Safari"], ["instruction", "em tự chọn một bài"]]);
    expect(items("tiếp tục đi")).toEqual([]);
    expect(items("lại đi")).toEqual([]);
  });
});

describe("owner memory capture", () => {
  it("stores facts as semantic, orders as working instructions; source keeps message id, time and the owner's sentence", () => {
    const { ctx, org, lan } = setup();
    const result = captureOwnerMessage(ctx, org.id, lan.id, { text: OWNER_1626, messageId: "m1", at });
    expect(result.stored.map((item) => item.type)).toEqual(["fact", "fact", "instruction", "instruction"]);
    const [fact] = recall(ctx, org.id, { employeeId: lan.id, text: "trang cá nhân lễ tân AI", kinds: ["semantic"] });
    expect(fact!.memory.source).toBe(`chat:v3:m1@2026-12-10T09:26:00.000Z “${OWNER_1626}”`);
    const orders = recall(ctx, org.id, { employeeId: lan.id, text: "lướt cmt dạo", kinds: ["working"] });
    expect(orders[0]!.memory).toMatchObject({ key: "instruction:m1:3", content: "bạn đi lướt cmt dạo đi" });
    const block = pinnedBlock(ctx, org.id, lan.id);
    expect(block).toContain("Chủ đã nói (thông tin):\n• Trang cá nhân của chủ (anh)");
    expect(block).toContain("• Trang cá nhân của chủ (anh) là lễ tân AI\n");
    expect(block).toContain("• Trang cá nhân của chủ (anh) (lễ tân AI) cho thấy tính năng chủ (anh) làm gì\n");
    expect(block).toContain("Chủ đã dặn (quy tắc lâu dài):\n• (chưa có trong ghi nhớ)");
    expect(block).toMatch(/Lệnh gần nhất của chủ cho việc đang làm \(không phải quy tắc lâu dài\):\n• [^\n]*bạn đi lướt cmt dạo đi\n• [^\n]*bạn vào trang cá nhân/);
    expect(block).toContain("chưa có trong ghi nhớ\", không bịa");
    expect(block).toContain("gọi recall_memory trước");
    expect(captureOwnerMessage(ctx, org.id, lan.id, { text: OWNER_1626, messageId: "m1", at })).toMatchObject({ stored: [], remined: 0 }); // mined once
  });

  it("re-mines a message the first version stored combined: the old entry is superseded, its history kept", () => {
    const { ctx, org, lan } = setup();
    const key = "owner:m1:0";
    remember(ctx, org.id, { kind: "system", id: "owner-memory" }, { kind: "semantic", scope: "employee", ownerId: lan.id, key, content: OWNER_1626, source: "chat:m1@2026-12-10T09:26:25.704Z" });
    const result = captureOwnerMessage(ctx, org.id, lan.id, { text: OWNER_1626, messageId: "m1", at });
    expect(result.remined).toBe(1);
    expect(result.stored[0]).toMatchObject({ key, content: "Trang cá nhân của chủ (anh) là lễ tân AI", superseded: true });
    const history = memoryHistory(ctx, org.id, "semantic", "employee", lan.id, key);
    expect(history.map((row) => row.content)).toEqual([OWNER_1626, "Trang cá nhân của chủ (anh) là lễ tân AI"]);
    expect(pinnedBlock(ctx, org.id, lan.id)).not.toContain(`• ${OWNER_1626}`);
  });

  it("re-mines entries of the previous splitter (v2) in place, instructions included, and labels recalled memories", async () => {
    const { ctx, org, lan } = setup();
    const sys = { kind: "system" as const, id: "owner-memory" };
    remember(ctx, org.id, sys, { kind: "semantic", scope: "employee", ownerId: lan.id, key: "owner:m1:0", content: "Trang cá nhân của mình là lễ tân AI", source: "chat:v2:m1@2026-12-10T09:26:25.704Z “x”" });
    remember(ctx, org.id, sys, { kind: "working", scope: "employee", ownerId: lan.id, key: "instruction:m1:3", content: "bạn đi lướt cmt dạo đi", source: "chat:v2:m1@2026-12-10T09:26:25.704Z “x”" });
    captureOwnerMessage(ctx, org.id, lan.id, { text: OWNER_1626, messageId: "m1", at });
    expect(memoryHistory(ctx, org.id, "semantic", "employee", lan.id, "owner:m1:0").map((row) => row.content)).toEqual(["Trang cá nhân của mình là lễ tân AI", "Trang cá nhân của chủ (anh) là lễ tân AI"]);
    const block = pinnedBlock(ctx, org.id, lan.id);
    expect(block.match(/bạn đi lướt cmt dạo đi/g)).toHaveLength(1);
    const out = await callWorkforceTool(ctx, org.id, lan.id, "recall_memory", { query: "lễ tân AI lướt cmt" }) as { note: string; memories: Array<{ key: string; label: string }> };
    expect(out.note).toContain("chưa có trong ghi nhớ");
    expect(out.memories.find((memory) => memory.key.startsWith("instruction:"))?.label).toBe("lệnh của chủ cho việc đang làm (KHÔNG phải quy tắc lâu dài)");
    expect(out.memories.find((memory) => memory.key === "owner:m1:0")?.label).toBe("thông tin chủ đã nói");
  });

  it("dedupes, supersedes on correction and keeps history", () => {
    const { ctx, org, lan } = setup();
    const first = captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng.", messageId: "m1", at });
    const key = first.stored[0]!.key;
    expect(captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng!", messageId: "m2", at }).skipped).toBe(1);
    const fixed = captureOwnerMessage(ctx, org.id, lan.id, { text: "Sửa lại: trang Lễ Tân AI giá 399k một tháng, không phải 299k.", messageId: "m3", at: at + 60_000 });
    expect(fixed.stored[0]).toMatchObject({ key, superseded: true });
    expect(memoryHistory(ctx, org.id, "semantic", "employee", lan.id, key)).toHaveLength(2);
    expect(pinnedBlock(ctx, org.id, lan.id)).toContain("399k");
    expect(pinnedBlock(ctx, org.id, lan.id)).not.toContain("giá 299k một tháng\n");
  });

  it("never stores a secret: a message holding a password or code is not mined", () => {
    const { ctx, org, lan } = setup();
    const result = captureOwnerMessage(ctx, org.id, lan.id, { text: "Trang của mình là Lễ Tân AI, mật khẩu là hunter2-fake.", messageId: "m9", at });
    expect(result.stored).toEqual([]);
    expect(result.refusedSecret).toBeGreaterThan(0);
    expect(pinnedBlock(ctx, org.id, lan.id)).toBe("");
  });

  it("stays under the cap with rules first and the latest instructions always kept", () => {
    const { ctx, org, lan } = setup();
    for (let i = 0; i < 60; i++) captureOwnerMessage(ctx, org.id, lan.id, { text: `Sản phẩm số ${i} của mình là gói dịch vụ mẫu ${"x".repeat(i)} dành cho khách sạn ${i}.`, messageId: `f${i}`, at: at + i });
    captureOwnerMessage(ctx, org.id, lan.id, { text: "Luôn xưng em và gọi khách là anh/chị.", messageId: "r1", at: at - 1 });
    captureOwnerMessage(ctx, org.id, lan.id, { text: "bây giờ bạn đi lướt cmt dạo đi", messageId: "o1", at: at + 100 });
    const block = pinnedBlock(ctx, org.id, lan.id);
    expect(block.length).toBeLessThanOrEqual(PINNED_CAP);
    expect(block).toContain("Chủ đã dặn (quy tắc lâu dài):\n• Luôn xưng em và gọi khách là anh/chị");
    expect(block).toContain("bạn đi lướt cmt dạo đi");
  });
});

describe("task checkpoint", () => {
  it("update_task saves goal, progress, decisions and next step; later milestones carry the next step; list_my_tasks returns it", async () => {
    const { ctx, org, lan } = setup();
    const me = { kind: "employee" as const, id: lan.id };
    const { task } = createTask(ctx, org.id, me, { title: "Giới thiệu trang Lễ Tân AI", description: "Tìm nhóm khách sạn phù hợp, soạn bình luận giới thiệu", employeeId: lan.id, source: "human" });
    transitionTask(ctx, org.id, task.id, "QUEUED", me, "nhận việc");
    captureOwnerMessage(ctx, org.id, lan.id, { text: "bây giờ bạn đi lướt cmt dạo đi", messageId: "o1", at: ctx.clock.now() });
    const out = await callWorkforceTool(ctx, org.id, lan.id, "update_task", { taskId: task.id, state: "PLANNING", reason: "đã tìm 3 nhóm", next: "soạn bình luận cho nhóm Khách sạn Đà Nẵng", decisions: "chỉ nhóm công khai" }) as { checkpoint: string };
    expect(out.checkpoint).toContain("Mục tiêu: Tìm nhóm khách sạn");
    expect(out.checkpoint).toContain("Bước tiếp theo: soạn bình luận cho nhóm Khách sạn Đà Nẵng");
    expect(out.checkpoint).toMatch(/Lệnh của chủ cho việc này: .*bạn đi lướt cmt dạo đi/);
    writeCheckpoint(ctx, org.id, transitionTask(ctx, org.id, task.id, "RUNNING", me, "bắt đầu"));
    expect(checkpointOf(ctx, org.id, lan.id, task.id)).toContain("Bước tiếp theo: soạn bình luận cho nhóm Khách sạn Đà Nẵng");
    expect(checkpointOf(ctx, org.id, lan.id, task.id)).toContain("Quyết định: chỉ nhóm công khai");
    const listed = await callWorkforceTool(ctx, org.id, lan.id, "list_my_tasks", {}) as { tasks: Array<{ id: string; checkpoint: string | null }> };
    expect(listed.tasks.find((item) => item.id === task.id)?.checkpoint).toContain("trạng thái RUNNING");
    const recalled = await callWorkforceTool(ctx, org.id, lan.id, "recall_memory", { query: "Lễ Tân AI bước tiếp theo" }) as { memories: Array<{ key: string }> };
    expect(recalled.memories.some((memory) => memory.key === `task:${task.id}`)).toBe(true);
    expect(getTask(ctx, org.id, task.id).state).toBe("RUNNING");
  });

  it("backfills open tasks made before checkpoints: goal, last status, the pending text and an inferred next step", () => {
    const { ctx, org, lan } = setup();
    const me = { kind: "employee" as const, id: lan.id };
    const { task } = createTask(ctx, org.id, me, { title: "Mở Safari và chuẩn bị bình luận Facebook", employeeId: lan.id, source: "human" });
    transitionTask(ctx, org.id, task.id, "QUEUED", me, "nhận việc");
    transitionTask(ctx, org.id, task.id, "PLANNING", me, "chuẩn bị");
    requestApproval(ctx, org.id, { taskId: task.id, employeeId: lan.id, action: "post_comment", summary: "Nơi đăng: https://www.facebook.com/mau/posts/1. Nội dung: “Chúc mừng!”", requiredRole: "manager" }, me);
    const waiting = transitionTask(ctx, org.id, task.id, "WAITING_APPROVAL", me, "chờ duyệt: post_comment");
    // Simulate a task from before checkpoints existed: the bridge would have written one, the store here has none.
    ctx.db.sql.prepare("DELETE FROM memories WHERE key = ?").run(`task:${task.id}`);
    expect(backfillCheckpoints(ctx, org.id, [waiting])).toBe(1);
    const text = checkpointOf(ctx, org.id, lan.id, task.id)!;
    expect(text).toContain("Mục tiêu: Mở Safari và chuẩn bị bình luận Facebook");
    expect(text).toContain("trạng thái WAITING_APPROVAL");
    expect(text).toContain("Đang chờ duyệt (chưa làm): Nơi đăng: https://www.facebook.com/mau/posts/1. Nội dung: “Chúc mừng!”");
    expect(text).toContain("Bước tiếp theo: (suy ra từ trạng thái) chờ người duyệt trên thẻ duyệt");
    expect(backfillCheckpoints(ctx, org.id, [waiting])).toBe(0);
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
