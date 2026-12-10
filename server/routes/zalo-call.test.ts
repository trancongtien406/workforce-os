import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clipName, jobArgs, readJob, safeFile, tailLog, todayLog, zaloCallHome } from "./zalo-call.ts";

describe("zalo-call route helpers", () => {
  it("serves only clips/ and recordings/ WAVs by plain name", () => {
    expect(safeFile("/h", "recordings", "cuoc-goi-20261210-224725.wav")).toBe("/h/recordings/cuoc-goi-20261210-224725.wav");
    expect(safeFile("/h", "clips", "mau-mac-dinh.wav")).toBe("/h/clips/mau-mac-dinh.wav");
    for (const bad of ["../.env", "a/b.wav", ".env.wav", "x.mp3", "", "..wav"]) expect(safeFile("/h", "clips", bad)).toBeNull();
    expect(safeFile("/h", "logs", "x.wav")).toBeNull();
    expect(safeFile("/h", "clips", 3)).toBeNull();
  });
  it("names uploads without paths or accents", () => {
    expect(clipName("Lời chào đầu.m4a")).toBe("Loi-chao-dau");
    expect(clipName("../../etc/passwd")).toBe("etc-passwd");
    expect(clipName("")).toMatch(/^clip-\d+$/);
  });
  it("builds only allowed job arguments", () => {
    expect(jobArgs("play", "mau-mac-dinh.wav", { tail: 30 })).toEqual(["play", "--clip", "mau-mac-dinh.wav", "--tail", "30"]);
    expect(jobArgs("play", "a.wav", { tail: 99999 })).toEqual(["play", "--clip", "a.wav", "--tail", "600"]);
    expect(jobArgs("watch", "a.wav", { answer: true })).toEqual(["watch", "--clip", "a.wav", "--answer"]);
    expect(jobArgs("watch", "a.wav", { answer: "yes" })).toEqual(["watch", "--clip", "a.wav"]);
    expect(jobArgs("verify", "a.wav")).toEqual(["verify-blackhole", "--clip", "a.wav"]);
    expect(() => jobArgs("play", "--home=/tmp.wav")).toThrow();
    expect(() => jobArgs("play", undefined)).toThrow();
  });
  it("tails the JSON-lines log", () => {
    const text = ['{"stage":"play","event":"start"}', "not json", '{"stage":"record","event":"stop"}', ""].join("\n");
    expect(tailLog(text, 2)).toEqual([{ raw: "not json" }, { stage: "record", event: "stop" }]);
    expect(todayLog("/h", new Date(2026, 11, 10, 22))).toBe("/h/logs/zalo-call-20261210.log");
  });
  it("reads the running job only while its process lives", () => {
    const home = mkdtempSync(join(tmpdir(), "zalo-"));
    expect(readJob(home)).toBeNull();
    mkdirSync(join(home, "logs"));
    writeFileSync(join(home, "logs", "clip.pid"), JSON.stringify({ pid: 4242, kind: "watch", clip: "a.wav", since: "x" }));
    expect(readJob(home, () => true)?.kind).toBe("watch");
    expect(readJob(home, () => false)).toBeNull();
    expect(zaloCallHome({ ZALO_CALL_HOME: "/x" })).toBe("/x");
  });
});

describe("duplicate clip jobs", () => {
  it("finds other run.py play/watch processes of this home only", async () => {
    const { parseClipJobs } = await import("./zalo-call.ts");
    const ps = [
      "  100 /usr/bin/python3 /Users/mac/wfos-cua/zalo-call/app/run.py watch --clip mau-mac-dinh.wav --answer",
      "  200 /usr/bin/python3 /Users/mac/wfos-cua/zalo-call/app/run.py watch --clip mau-mac-dinh.wav --answer",
      "  300 /usr/bin/python3 /Users/mac/wfos-cua/zalo-call/app/run.py status",
      "  400 /usr/bin/python3 /elsewhere/run.py watch",
    ].join("\n");
    expect(parseClipJobs(ps, "/Users/mac/wfos-cua/zalo-call", 200)).toEqual([100]);
  });
});

describe("watch settings (LaunchAgent)", () => {
  it("defaults to auto-play and auto-answer on, and reads the file", async () => {
    const { readWatchSettings } = await import("./zalo-call.ts");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const home = mkdtempSync(join(tmpdir(), "zalo-watch-"));
    expect(readWatchSettings(home)).toEqual({ enabled: true, auto_answer: true, clip: "mau-mac-dinh.wav" });
    writeFileSync(join(home, "watch.json"), JSON.stringify({ enabled: false, clip: "../x.wav" }));
    expect(readWatchSettings(home)).toEqual({ enabled: false, auto_answer: true, clip: "mau-mac-dinh.wav" });
  });
});
