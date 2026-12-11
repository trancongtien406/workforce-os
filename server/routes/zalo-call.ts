// WorkforceOS: "Cuộc gọi Zalo (thử nghiệm)" — the in-app test of the Zalo PC call prototype (voice/zalo-call). Clip test
// mode only: play a pre-recorded clip into BlackHole 2ch (Zalo's mic) and record the other side from Zalo's output via the
// Core Audio tap. No LLM, no key field. Everything runs the local Python helper under ZALO_CALL_HOME
// (~/wfos-cua/zalo-call by default); clips and recordings stay there. Only the person at this computer (loopback) may
// use it. Mounted under /api/workforce/zalo-call by routes/workforce.ts.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync, createReadStream } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RouteContext } from "./pass.ts";
import type { WatchSupervisor } from "./zalo-call-supervisor.ts";

export const ZALO_CALL_PREFIX = "/api/workforce/zalo-call";
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.wav$/;
const CLIP_MAX_BYTES = 12_000_000;

export function zaloCallHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.ZALO_CALL_HOME || join(homedir(), "wfos-cua", "zalo-call");
}

/** A clips/ or recordings/ file the section may play; null for anything else (no paths, no other folders). */
export function safeFile(home: string, kind: unknown, name: unknown): string | null {
  if ((kind !== "clips" && kind !== "recordings") || typeof name !== "string" || !FILE_NAME.test(name)) return null;
  return join(home, kind, name);
}

/** The clip name an upload is saved under: letters, digits, dash; never a path. */
export function clipName(raw: unknown): string {
  const stem = String(raw ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return stem || `clip-${Date.now()}`;
}

/** The last n log lines, newest last; each JSON line parsed when it can be. */
export function tailLog(text: string, n: number): unknown[] {
  return text.split("\n").filter(Boolean).slice(-Math.max(1, Math.min(n, 2000))).map((line) => { try { return JSON.parse(line); } catch { return { raw: line }; } });
}

export function todayLog(home: string, now = new Date()): string {
  const day = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return join(home, "logs", `zalo-call-${day}.log`);
}

/** The run.py arguments for a clip job; throws on anything not allowed. */
export function jobArgs(kind: "play" | "watch" | "verify", clip: unknown, opts: { answer?: unknown; tail?: unknown } = {}): string[] {
  if (typeof clip !== "string" || !FILE_NAME.test(clip)) throw Object.assign(new Error("Chọn một đoạn âm thanh hợp lệ."), { status: 400 });
  const command = kind === "verify" ? "verify-blackhole" : kind;
  const args = [command, "--clip", clip];
  if (kind === "watch" && opts.answer === true) args.push("--answer");
  if (kind === "play") args.push("--tail", String(Math.max(3, Math.min(Number(opts.tail) || 20, 600))));
  return args;
}

/** PIDs of `run.py play|watch` processes under this home, other than `known`. */
export function parseClipJobs(psOutput: string, home: string, known: number, kinds: readonly string[] = ["play", "watch"]): number[] {
  const prefix = join(home, "app", "run.py");
  return psOutput.split("\n").map((line) => line.trim().match(/^(\d+)\s+(.*)$/)).filter((m): m is RegExpMatchArray => Boolean(m))
    .filter((m) => m[2].includes(prefix) && new RegExp(`(^|[/ ])run\\.py (${kinds.join("|")})( |$)`).test(m[2]) && Number(m[1]) !== known).map((m) => Number(m[1]));
}

function otherClipJobs(known: number): Promise<number[]> {
  return new Promise((resolve) => execFile("ps", ["-axo", "pid=,command="], (error, out) => resolve(error ? [] : parseClipJobs(String(out), zaloCallHome(), known))));
}

export interface WatchSettings { enabled: boolean; auto_answer: boolean; clip: string }
/** <home>/watch.json: on by default (Tiến, t33u: auto-play and auto-answer on, no buttons to press). */
export function readWatchSettings(home: string): WatchSettings {
  const defaults: WatchSettings = { enabled: true, auto_answer: true, clip: "mau-mac-dinh.wav" };
  try {
    const raw = JSON.parse(readFileSync(join(home, "watch.json"), "utf8")) as Partial<WatchSettings>;
    return { enabled: raw.enabled !== false, auto_answer: raw.auto_answer !== false, clip: typeof raw.clip === "string" && FILE_NAME.test(raw.clip) ? raw.clip : defaults.clip };
  } catch { return defaults; }
}
/** The retired bash LaunchAgent (the app supervises the watch job now); only reported so a leftover one is visible. */
export const LEGACY_LAUNCH_AGENT_LABEL = "com.workforceos.zalo-call-watch";
function legacyLaunchAgentInstalled(): boolean { return existsSync(join(homedir(), "Library", "LaunchAgents", `${LEGACY_LAUNCH_AGENT_LABEL}.plist`)); }

/** System Settings panes the permission buttons may open (fixed list, never a caller-chosen URL). */
export const PRIVACY_PANES: Record<string, string> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  audio: "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
};

interface Job { pid: number; kind: string; clip: string; since: string }

export function readJob(home: string, alive: (pid: number) => boolean = isAlive): Job | null {
  const file = join(home, "logs", "clip.pid");
  if (!existsSync(file)) return null;
  try { const job = JSON.parse(readFileSync(file, "utf8")) as Job; return alive(job.pid) ? job : null; } catch { return null; }
}

function isAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

export function createZaloCallRoute(home: () => string = () => zaloCallHome(), supervisor: () => WatchSupervisor | null = () => null) {
  const py = () => join(home(), "venv", "bin", "python");
  const script = () => join(home(), "app", "run.py");
  const run = (args: string[], timeout: number) => new Promise<{ out: string; err: string; code: number | null }>((resolve) => {
    execFile(py(), [script(), ...args], { timeout, maxBuffer: 4_000_000, env: { ...process.env, PYTHONUNBUFFERED: "1" } }, (error, out, err) =>
      resolve({ out: String(out), err: String(err), code: error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0 }));
  });
  const lastJson = (text: string): unknown => { for (const line of text.trim().split("\n").reverse()) { try { return JSON.parse(line); } catch { /* next */ } } return null; };
  const ready = () => existsSync(py()) && existsSync(script());

  return async ({ req, res, path, method, url, json, readBody, auth }: RouteContext): Promise<void> => {
    if (auth.kind !== "loopback") return json(res, 403, { error: "Chỉ dùng được trên chính máy này." });
    const sub = path.slice(ZALO_CALL_PREFIX.length).replace(/^\//, "");
    const h = home();
    if (!ready()) return json(res, 409, { error: `Chưa cài: chạy voice/zalo-call/install.sh (cần ${py()} và ${script()}).`, home: h });
    if (sub === "status" && method === "GET") {
      const { out, err, code } = await run(["status"], 20_000);
      const status = lastJson(out);
      return json(res, status ? 200 : 500, status ? { ...(status as object), job: readJob(h), watch: readWatchSettings(h), supervised: Boolean(supervisor()), supervisor: supervisor()?.info() ?? null, legacy_launch_agent: legacyLaunchAgentInstalled() }
        : { error: "Không đọc được trạng thái.", code, stderr: err.slice(-500) });
    }
    if (sub === "log" && method === "GET") {
      const file = todayLog(h);
      const n = Number(url.searchParams.get("n") ?? 200);
      return json(res, 200, { file, lines: existsSync(file) ? tailLog(readFileSync(file, "utf8"), n) : [] });
    }
    if (sub === "file" && method === "GET") {
      const file = safeFile(h, url.searchParams.get("kind"), url.searchParams.get("name"));
      if (!file || !existsSync(file)) return json(res, 404, { error: "Không có tệp này." });
      res.writeHead(200, { "content-type": "audio/wav", "content-length": String(statSync(file).size), "cache-control": "no-store" });
      createReadStream(file).pipe(res);
      return;
    }
    if (sub === "clip-default" && method === "POST") {
      const { out, err, code } = await run(["clip-default"], 60_000);
      return json(res, code === 0 ? 200 : 500, code === 0 ? lastJson(out) : { error: "Không tạo được mẫu.", stderr: err.slice(-500) });
    }
    if (sub === "clip" && method === "POST") {
      const input = await readBody(req, Math.ceil(CLIP_MAX_BYTES * 1.4));
      const data = Buffer.from(String(input?.base64 ?? ""), "base64");
      if (!data.length || data.length > CLIP_MAX_BYTES) return json(res, 400, { error: "Tệp âm thanh trống hoặc quá lớn (tối đa 12 MB)." });
      mkdirSync(join(h, "clips"), { recursive: true });
      const tmp = join(h, "clips", `.upload-${Date.now()}`);
      writeFileSync(tmp, data, { mode: 0o600 });
      try {
        const { out, err, code } = await run(["clip-import", "--src", tmp, "--name", clipName(input?.name)], 60_000);
        return json(res, code === 0 ? 200 : 400, code === 0 ? lastJson(out) : { error: "Không đọc được tệp âm thanh này.", stderr: err.slice(-300) });
      } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
    }
    if (sub === "verify" && method === "POST") {
      const input = await readBody(req);
      const { out, err, code } = await run(jobArgs("verify", input?.clip), 120_000);
      return json(res, code === 0 ? 200 : 500, code === 0 ? lastJson(out) : { error: "Kiểm tra BlackHole thất bại.", stderr: err.slice(-500) });
    }
    if (sub === "request-accessibility" && method === "POST") {
      // Runs from this server (the app's process tree), so macOS names the app in its own prompt and the answer covers the watch job.
      const bin = join(h, "bin", "zalo-ax");
      if (!existsSync(bin)) return json(res, 409, { error: "Chưa có zalo-ax." });
      const out = await new Promise<string>((resolve) => execFile(bin, ["request-trust"], { timeout: 15_000 }, (_error, stdout) => resolve(String(stdout))));
      const result = lastJson(out) as { trusted?: boolean; prompted?: boolean } | null;
      return json(res, 200, { trusted: result?.trusted === true, prompted: result?.prompted === true });
    }
    if (sub === "open-privacy" && method === "POST") {
      const input = await readBody(req);
      const target = PRIVACY_PANES[String(input?.pane ?? "accessibility")];
      if (!target) return json(res, 400, { error: "Không có mục cài đặt này." });
      execFile("open", [target], () => undefined);
      return json(res, 200, { opened: target });
    }
    if (sub === "watch-settings" && method === "POST") {
      // The in-app switches: the supervisor in this server re-reads <home>/watch.json every 2 s (and is poked now).
      const input = await readBody(req);
      const next = { ...readWatchSettings(h) };
      if (typeof input?.enabled === "boolean") next.enabled = input.enabled;
      if (typeof input?.auto_answer === "boolean") next.auto_answer = input.auto_answer;
      if (typeof input?.clip === "string" && FILE_NAME.test(input.clip)) next.clip = input.clip;
      writeFileSync(join(h, "watch.json"), JSON.stringify(next, null, 1), { mode: 0o600 });
      supervisor()?.poke();
      return json(res, 200, { watch: next, supervised: Boolean(supervisor()) });
    }
    if (sub === "watch" && method === "POST" && supervisor()) {
      const input = await readBody(req);
      const next = { ...readWatchSettings(h), enabled: true, ...(typeof input?.answer === "boolean" ? { auto_answer: input.answer } : {}) };
      writeFileSync(join(h, "watch.json"), JSON.stringify(next, null, 1), { mode: 0o600 });
      supervisor()?.poke();
      return json(res, 200, { started: "watch", via: "app-supervisor", watch: next });
    }
    if (sub === "stop" && method === "POST" && supervisor() && readJob(h)?.kind !== "play") {
      const next = { ...readWatchSettings(h), enabled: false };
      writeFileSync(join(h, "watch.json"), JSON.stringify(next, null, 1), { mode: 0o600 });
      supervisor()?.poke();
      return json(res, 200, { stopped: true, via: "app-supervisor", watch: next });
    }
    if ((sub === "play" || sub === "watch") && method === "POST") {
      const input = await readBody(req);
      const running = readJob(h);
      if (running) return json(res, 409, { error: `Đang chạy "${running.kind}" — bấm Dừng trước.`, job: running });
      const args = jobArgs(sub, input?.clip, { answer: input?.answer, tail: input?.tail });
      const child = spawn(py(), [script(), ...args], { detached: true, stdio: "ignore", env: { ...process.env, PYTHONUNBUFFERED: "1" } });
      child.unref();
      // Claim the job now, so a second click before Python writes clip.pid is refused too (Python refuses as well).
      mkdirSync(join(h, "logs"), { recursive: true });
      writeFileSync(join(h, "logs", "clip.pid"), JSON.stringify({ pid: child.pid, kind: sub, clip: input?.clip, since: new Date().toISOString() }));
      return json(res, 200, { started: sub, pid: child.pid, args });
    }
    if (sub === "stop" && method === "POST") {
      const job = readJob(h);
      if (!job) return json(res, 200, { stopped: false });
      try { process.kill(job.pid, "SIGTERM"); } catch { /* already gone */ }
      // Also stop clip jobs the pid file does not know about (duplicates from before the single-job guard).
      const extra = await otherClipJobs(job.pid);
      for (const pid of extra) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
      return json(res, 200, { stopped: true, job, also_stopped: extra });
    }
    return json(res, 404, { error: "no such zalo-call endpoint" });
  };
}
