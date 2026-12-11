import { describe, expect, it } from "vitest";
import { ACCESSIBILITY_WHY, logText, permissionBanner, statusChips } from "./ZaloCallTestCard";

describe("ZaloCallTestCard helpers", () => {
  it("shows the four statuses the test needs", () => {
    const chips = statusChips({ blackhole: { found: true, name: "BlackHole 2ch" }, accessibility_trusted: true, zalo_running: false, call_state: "in_call" });
    expect(chips.map((chip) => chip.label)).toEqual(["BlackHole 2ch", "Trợ năng (Accessibility)", "Zalo", "Cuộc gọi"]);
    expect(chips[0].ok).toBe(true); expect(chips[2].ok).toBe(false); expect(chips[3].detail).toBe("Đang trong cuộc gọi");
    expect(statusChips({ call_state: null })[3].ok).toBeNull();
    expect(statusChips(null)).toEqual([]);
  });
  it("prints a log line as time stage.event fields", () => {
    expect(logText({ ts: "2026-12-10T22:47:25.678+07:00", stage: "play", event: "start", seconds: 11.51, device: "BlackHole 2ch", gone: null }))
      .toBe("22:47:25.678 play.start seconds=11.51 device=BlackHole 2ch");
    expect(logText({ raw: "x" })).toBe("x");
  });
  it("asks for Accessibility in Vietnamese, says what for, and never mentions a shell", () => {
    expect(permissionBanner(null)).toBeNull();
    expect(permissionBanner({ accessibility_trusted: null })).toBeNull();
    const missing = permissionBanner({ accessibility_trusted: false });
    expect(missing?.tone).toBe("missing");
    expect(missing?.detail).toContain(ACCESSIBILITY_WHY);
    expect(ACCESSIBILITY_WHY).toBe("để tự nhận cuộc gọi và bấm Nghe trên Zalo");
    expect(JSON.stringify(missing)).not.toMatch(/bash|terminal/i);
    expect(permissionBanner({ accessibility_trusted: true })?.tone).toBe("ok");
  });
});
