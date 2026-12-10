// WorkforceOS: the app itself runs and supervises the single Zalo call watch job (voice/zalo-call, `run.py watch`).
// Why in the app: macOS attributes Accessibility and audio-capture permission to the responsible app. A job spawned by this
// server (a child of OpenMausBot) is covered by the permission the person already gave the app; a LaunchAgent running
// /bin/bash was not (zalo-ax said trusted:false under launchd, Dec 10 23:18 to 23:45), and nobody should have to add /bin/bash.
// Behaviour: reads <home>/watch.json every 2 s (the in-app switches write it); enabled -> exactly one watch job, started when
// the app starts, restarted if it dies (with a back-off); disabled -> the job is stopped; extra watch jobs (orphans from an
// earlier app run, the retired LaunchAgent) are stopped. A manual "Phát vào cuộc gọi" play job is never interrupted.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { jobArgs, parseClipJobs, readJob, readWatchSettings, zaloCallHome, type WatchSettings } from "./zalo-call.ts";

export interface SupervisorInfo { active: boolean; server_pid: number; job_pid: number | null; args: string[] | null; started_at: string | null; restarts: number; last_event: string }

export interface SupervisorDeps {
  home: string;
  settings?: (home: string) => WatchSettings;
  /** PIDs of every `run.py watch` under home (including ones this supervisor did not start). */
  listWatchPids?: () => Promise<number[]>;
  /** Starts the watch job as a child of this process. */
  start?: (args: string[]) => ChildProcess;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  alive?: (pid: number) => boolean;
  playJobRunning?: () => boolean;
  now?: () => number;
  log?: (line: string) => void;
}

/** The run.py arguments for the watch job the settings call for; null when disabled. */
export function desiredWatchArgs(settings: WatchSettings): string[] | null {
  return settings.enabled ? jobArgs("watch", settings.clip, { answer: settings.auto_answer }) : null;
}

function isAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

export function createWatchSupervisor(deps: SupervisorDeps) {
  const home = deps.home;
  const settingsOf = deps.settings ?? readWatchSettings;
  const kill = deps.kill ?? ((pid, signal) => { try { process.kill(pid, signal); } catch { /* gone */ } });
  const alive = deps.alive ?? isAlive;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const playRunning = deps.playJobRunning ?? (() => { const job = readJob(home); return job?.kind === "play"; });
  const listPids = deps.listWatchPids ?? (() => new Promise<number[]>((resolve) => execFile("ps", ["-axo", "pid=,command="], (error, out) =>
    resolve(error ? [] : parseClipJobs(String(out), home, -1, ["watch"]).filter((pid) => pid !== process.pid)))));
  const start = deps.start ?? ((args: string[]) => spawn(join(home, "venv", "bin", "python"), [join(home, "app", "run.py"), ...args], { stdio: "ignore", env: { ...process.env, PYTHONUNBUFFERED: "1", ZALO_CALL_PARENT_PID: String(process.pid) } }));

  let child: ChildProcess | null = null;
  let childArgs: string[] | null = null;
  let startedAt: number | null = null;
  let restarts = 0;
  let failures = 0;
  let nextStartAt = 0;
  let lastEvent = "idle";
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;
  let active = false;

  const note = (event: string): void => { lastEvent = event; log(event); };
  const mine = (): number | null => (child && child.pid && alive(child.pid) && child.exitCode === null ? child.pid : null);

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      const want = desiredWatchArgs(settingsOf(home));
      const pids = await listPids();
      const own = mine();
      const others = pids.filter((pid) => pid !== own);
      if (want === null) { // switched off in the app: stop every watch job
        for (const pid of pids) { kill(pid, "SIGTERM"); note(`stop watch ${pid}: switched off in the app`); }
        return;
      }
      if (own !== null && childArgs && childArgs.join(" ") !== want.join(" ")) { // clip or auto-answer changed
        kill(own, "SIGTERM"); note(`restart watch ${own}: settings changed`); nextStartAt = 0;
        return;
      }
      for (const pid of others) { kill(pid, "SIGTERM"); note(`stop extra watch ${pid}: exactly one job allowed`); }
      if (own !== null || others.length || playRunning()) return;
      if (now() < nextStartAt) return;
      // Spawn: the job is a child of this server (the app's process tree), so macOS uses the app's permissions.
      const started = start(want);
      child = started; childArgs = want; startedAt = now();
      if (restarts > 0 || failures > 0) note(`restart watch (attempt ${failures + 1})`); else note("start watch");
      restarts += 1;
      started.on("exit", (code, signal) => {
        const ranMs = now() - (startedAt ?? now());
        failures = ranMs < 20_000 ? failures + 1 : 0; // crashed at once: back off (5 s, 10 s ... 60 s)
        nextStartAt = now() + Math.min(60_000, 5_000 * Math.max(1, failures));
        note(`watch exited code=${code} signal=${signal ?? ""} after ${Math.round(ranMs / 1000)} s`);
      });
      started.on("error", (error) => { failures += 1; nextStartAt = now() + 30_000; note(`watch failed to start: ${error.message}`); });
    } finally { ticking = false; }
  }

  return {
    start(intervalMs = 2000): void {
      if (timer) return;
      active = true;
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
      void tick();
    },
    /** Re-check now (the in-app switch changed). */
    poke(): void { if (active) void tick(); },
    tick,
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null; active = false;
      const pid = mine();
      if (pid !== null) kill(pid, "SIGTERM");
    },
    info(): SupervisorInfo {
      const pid = mine();
      return { active, server_pid: process.pid, job_pid: pid, args: pid === null ? null : childArgs, started_at: pid === null || startedAt === null ? null : new Date(startedAt).toISOString(), restarts: Math.max(0, restarts - 1), last_event: lastEvent };
    },
  };
}

export type WatchSupervisor = ReturnType<typeof createWatchSupervisor>;

/** Starts the supervisor for this computer's zalo-call home when the Python helper is installed (macOS only, never under tests). */
export function startZaloCallSupervisor(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): WatchSupervisor | null {
  if (platform !== "darwin" || env.VITEST || env.NODE_ENV === "test" || env.ZALO_CALL_SUPERVISOR === "off") return null;
  const home = zaloCallHome(env);
  if (!existsSync(join(home, "venv", "bin", "python")) || !existsSync(join(home, "app", "run.py"))) return null;
  const logDir = join(home, "logs");
  const supervisor = createWatchSupervisor({
    home,
    log: (line) => { try { mkdirSync(logDir, { recursive: true }); appendFileSync(join(logDir, "supervisor.log"), `${new Date().toISOString()} app-supervisor ${line}\n`); } catch { /* logging must not break the app */ } },
  });
  supervisor.start();
  process.once("exit", () => supervisor.stop());
  return supervisor;
}
