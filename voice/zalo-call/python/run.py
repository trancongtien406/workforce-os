"""Zalo PC call handler (prototype). Clip test mode (default, what the in-app section uses; no LLM, no key):

  run.py status                     JSON readiness: BlackHole, helpers, Accessibility, Zalo running, call state, clips, recordings
  run.py clip-default               makes clips/mau-mac-dinh.wav with `say -v Linh` (announces an AI assistant test)
  run.py clip-import --src F --name N   converts any audio (in-app mic recording, upload) to clips/N.wav
  run.py play --clip F [--tail S]   plays the clip into BlackHole 2ch and records Zalo's output (the other side) to recordings/
  run.py watch --clip F [--answer]  when the Zalo call is connected (AX), plays the clip and records until the call ends
  run.py verify-blackhole --clip F  plays into BlackHole while capturing BlackHole's input; checks the clip arrived

Optional AI mode (hidden by default; needs DEEPSEEK_API_KEY in <home>/.env, no UI):
  run.py dryrun --wav F    the whole pipeline on a WAV (any format; ffmpeg converts it), output to a WAV and BlackHole
  run.py live              taps Zalo's audio, watches the call window; answers incoming calls only with --answer
                           (the in-app switch), speaks the AI intro once a call is connected

Logs: <home>/logs/zalo-call-YYYYMMDD.log (JSON lines), transcript: <home>/logs/transcript.jsonl.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from zalo_call import config  # noqa: E402
from zalo_call.logs import Log, default_home, log_path  # noqa: E402


def status(home: Path) -> dict:
    settings = config.load(home)
    bin_dir = home / "bin"
    result: dict = {"checked_at": datetime.now().astimezone().isoformat(timespec="seconds"), "macos": platform.mac_ver()[0],
                    "home": str(home), "log_file": str(log_path(home))}
    try:
        from zalo_call.audio import find_output_device
        index, info = find_output_device(settings.output_device)
        result["blackhole"] = {"found": index is not None, "name": info["name"] if info else None, "rate": info["default_samplerate"] if info else None}
    except Exception as error:  # noqa: BLE001
        result["blackhole"] = {"found": False, "error": str(error)[:200]}
    result["helpers"] = {name: (bin_dir / name).exists() for name in ("zalo-tap", "zalo-ax")}
    result["zalo_running"] = subprocess.run(["pgrep", "-x", "Zalo"], capture_output=True).returncode == 0
    try:
        out = subprocess.run([str(bin_dir / "zalo-ax"), "trusted"], capture_output=True, text=True, timeout=5).stdout.strip()
        result["accessibility_trusted"] = json.loads(out).get("trusted") if out else None
    except Exception as error:  # noqa: BLE001
        result["accessibility_trusted"] = None; result["accessibility_error"] = str(error)[:200]
    result["say_linh"] = "Linh" in subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout
    pid_file = home / "logs" / "live.pid"
    result["live_running"] = False
    if pid_file.exists():
        try:
            os.kill(int(pid_file.read_text().strip()), 0); result["live_running"] = True
        except (OSError, ValueError):
            pass
    result["call_state"] = None
    if result["accessibility_trusted"] and result["zalo_running"]:
        try:
            out = subprocess.run([str(bin_dir / "zalo-ax"), "state"], capture_output=True, text=True, timeout=5).stdout.strip()
            result["call_state"] = json.loads(out.splitlines()[-1]).get("state") if out else None
        except Exception as error:  # noqa: BLE001
            result["call_state_error"] = str(error)[:200]
    from zalo_call import clip as clipmod
    result["clips"] = sorted(p.name for p in clipmod.clips_dir(home).glob("*.wav"))
    result["recordings"] = sorted((p.name for p in clipmod.recordings_dir(home).glob("*.wav")), reverse=True)[:30]
    clip_pid = home / "logs" / "clip.pid"
    result["clip_job"] = None
    if clip_pid.exists():
        try:
            job = json.loads(clip_pid.read_text()); os.kill(int(job["pid"]), 0); result["clip_job"] = job
        except (OSError, ValueError, KeyError):
            pass
    result["ai_mode"] = {"key_set": settings.key_set, "note": "optional, hidden by default; no key UI"}
    result["audio_capture_permission"] = "unknown until a tap runs: see tap.level lines (all -120 dBFS while Zalo plays = not granted)"
    return result


async def wav_chunks(path: Path, realtime: bool):
    proc = await asyncio.create_subprocess_exec("ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-",
                                                stdout=asyncio.subprocess.PIPE)
    assert proc.stdout
    while True:
        data = await proc.stdout.read(3200)
        if not data:
            break
        yield data
        if realtime:
            await asyncio.sleep(len(data) / 32000)
    await proc.wait()


def open_blackhole(settings, log):
    from zalo_call.audio import BlackHoleOutput
    try:
        return BlackHoleOutput(settings.output_device, log)
    except Exception as error:  # noqa: BLE001
        log("blackhole", "error", message=str(error)[:300]); return None


async def dryrun(home: Path, wav: Path, log: Log, intro: bool) -> None:
    from zalo_call import pipeline
    settings = config.load(home)
    log.add_secret(settings.deepseek_api_key)
    log("pipeline", "dryrun_start", wav=str(wav), settings=settings.public())
    out_wav = home / "logs" / f"dryrun-out-{datetime.now():%Y%m%d-%H%M%S}.wav"
    source = pipeline.PcmSource(lambda: wav_chunks(wav, realtime=True), log, end_when_done=True)
    task = pipeline.build(settings, log, source, home / "logs" / "transcript.jsonl", open_blackhole(settings, log), out_wav)
    if intro:
        from pipecat.frames.frames import TTSSpeakFrame
        await task.queue_frames([TTSSpeakFrame(settings.intro)])
        log("pipeline", "intro_queued", text=settings.intro)
    started = time.perf_counter()
    await pipeline.run(task)
    log("pipeline", "dryrun_end", seconds=round(time.perf_counter() - started, 1))


async def pump_lines(stream, log, stage: str, on_event=None):
    while True:
        line = await stream.readline()
        if not line:
            return
        text = line.decode(errors="replace").strip()
        try:
            event = json.loads(text)
        except json.JSONDecodeError:
            log(stage, "raw", line=text[:300]); continue
        fields = {k: v for k, v in event.items() if k not in ("ts", "stage", "event")}
        log(stage, event.get("event", "line"), helper_ts=event.get("ts"), **fields)
        if on_event:
            await on_event(event)


async def live(home: Path, log: Log, answer: bool) -> None:
    from pipecat.frames.frames import TTSSpeakFrame
    from zalo_call import pipeline
    settings = config.load(home)
    settings.auto_answer = answer
    log.add_secret(settings.deepseek_api_key)
    (home / "logs" / "live.pid").write_text(str(os.getpid()))
    log("pipeline", "live_start", settings=settings.public(), pid=os.getpid(),
        note="answers incoming Zalo calls only while the in-app switch is on (auto_answer)")
    bin_dir = home / "bin"
    tap = await asyncio.create_subprocess_exec(str(bin_dir / "zalo-tap"), "--wait", "86400", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    ax = await asyncio.create_subprocess_exec(str(bin_dir / "zalo-ax"), "watch", "--interval", "0.5", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    log("pipeline", "helpers_started", tap_pid=tap.pid, ax_pid=ax.pid)

    async def tap_chunks():
        assert tap.stdout
        while True:
            data = await tap.stdout.read(3200)
            if not data:
                log("tap", "stream_end", returncode=tap.returncode); return
            yield data

    source = pipeline.PcmSource(tap_chunks, log, end_when_done=False)
    task = pipeline.build(settings, log, source, home / "logs" / "transcript.jsonl", open_blackhole(settings, log), None)
    spoken_for_call = {"intro": False}

    async def on_ax(event: dict):
        state = event.get("state")
        if event.get("event") != "call_state":
            return
        if state == "incoming":
            if settings.auto_answer:
                proc = await asyncio.create_subprocess_exec(str(bin_dir / "zalo-ax"), "press", "answer", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                out, _ = await proc.communicate()
                log("ax", "answer_pressed", result=out.decode(errors="replace").strip()[:300], returncode=proc.returncode)
            else:
                log("ax", "answer_skipped", reason="test switch is off")
        elif state == "in_call" and not spoken_for_call["intro"]:
            spoken_for_call["intro"] = True
            await asyncio.sleep(0.8)
            await task.queue_frames([TTSSpeakFrame(settings.intro)])
            log("pipeline", "intro_queued", text=settings.intro)
        elif state == "ended":
            spoken_for_call["intro"] = False
            log("pipeline", "call_ended")

    pumps = [asyncio.create_task(pump_lines(tap.stderr, log, "tap")), asyncio.create_task(pump_lines(ax.stdout, log, "ax", on_ax)),
             asyncio.create_task(pump_lines(ax.stderr, log, "ax"))]
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    runner = asyncio.create_task(pipeline.run(task))
    await stop.wait()
    log("pipeline", "live_stopping")
    for proc in (tap, ax):
        if proc.returncode is None:
            proc.terminate()
    await asyncio.wait([asyncio.create_task(tap.wait()), asyncio.create_task(ax.wait())], timeout=3)
    await task.cancel()
    runner.cancel()
    for pump in pumps:
        pump.cancel()
    (home / "logs" / "live.pid").unlink(missing_ok=True)
    log("pipeline", "live_stop")


def running_job(pid_file: Path) -> dict | None:
    try:
        job = json.loads(pid_file.read_text())
        os.kill(int(job["pid"]), 0)
        return job if int(job["pid"]) != os.getpid() else None
    except (OSError, ValueError, KeyError, json.JSONDecodeError):
        return None


async def stop_when_parent_exits(stop: asyncio.Event, log: Log) -> None:
    """A watch job started by the app (ZALO_CALL_PARENT_PID set) ends with the app: when the parent is gone, stop."""
    raw = os.environ.get("ZALO_CALL_PARENT_PID")
    if not raw or not raw.isdigit():
        return
    parent = int(raw)
    while os.getppid() == parent:
        await asyncio.sleep(2)
    log("watch", "parent_exited", parent=parent, note="the app that started this watch job has quit; stopping")
    stop.set()


async def clip_job(home: Path, log: Log, kind: str, clip: Path, answer: bool, tail: float) -> None:
    from zalo_call import clip as clipmod
    settings = config.load(home)
    pid_file = home / "logs" / "clip.pid"
    other = running_job(pid_file)
    if other:
        # Seen on the Mac (Dec 10, 23:02 and 23:06): two watch jobs with --answer ran at once; the pid file knew only the newer.
        log("clip", "refused", kind=kind, reason="another clip job is running", other=other)
        print(json.dumps({"error": "another clip job is running", "job": other}, ensure_ascii=False))
        return
    pid_file.write_text(json.dumps({"pid": os.getpid(), "kind": kind, "clip": clip.name, "since": datetime.now().astimezone().isoformat(timespec="seconds")}))
    stop = asyncio.Event()
    clipmod.install_stop(stop)
    try:
        if kind == "play":
            await clipmod.play_and_record(home, clip, settings, log, record_tail_s=tail, stop=stop)
        elif kind == "watch":
            guard = asyncio.create_task(stop_when_parent_exits(stop, log))
            try:
                await clipmod.watch_and_play(home, clip, settings, log, answer=answer, stop=stop)
            finally:
                guard.cancel()
        else:
            print(json.dumps(await clipmod.verify_blackhole(home, clip, settings, log), ensure_ascii=False))
    finally:
        pid_file.unlink(missing_ok=True)


def resolve_clip(home: Path, name: str | None) -> Path:
    from zalo_call import clip as clipmod
    path = clipmod.clips_dir(home) / (name or "mau-mac-dinh.wav")
    if not name and not path.exists():
        clipmod.make_default(home, Log(log_path(home)))
    if not path.exists():
        raise SystemExit(f"no such clip: {path.name}")
    return path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["status", "clip-default", "clip-import", "play", "watch", "verify-blackhole", "dryrun", "live"])
    parser.add_argument("--clip", help="file name under <home>/clips (default: mau-mac-dinh.wav)")
    parser.add_argument("--src", type=Path)
    parser.add_argument("--name")
    parser.add_argument("--tail", type=float, default=20.0, help="play: keep recording this many seconds after the clip")
    parser.add_argument("--wav", type=Path)
    parser.add_argument("--answer", action="store_true", help="answer incoming calls (the in-app test switch)")
    parser.add_argument("--no-intro", action="store_true")
    parser.add_argument("--home", type=Path, default=default_home())
    args = parser.parse_args()
    home = args.home
    if args.command == "status":
        print(json.dumps(status(home), ensure_ascii=False)); return
    log = Log(log_path(home), echo=True)
    try:
        if args.command == "clip-default":
            from zalo_call import clip as clipmod
            print(json.dumps({"clip": clipmod.make_default(home, log).name})); return
        if args.command == "clip-import":
            from zalo_call import clip as clipmod
            if not args.src or not args.name:
                parser.error("clip-import needs --src and --name")
            print(json.dumps({"clip": clipmod.import_clip(home, args.src, args.name, log).name})); return
        if args.command in ("play", "watch", "verify-blackhole"):
            asyncio.run(clip_job(home, log, args.command.split("-")[0] if args.command != "verify-blackhole" else "verify",
                                 resolve_clip(home, args.clip), args.answer, args.tail)); return
        if args.command == "dryrun":
            if not args.wav:
                parser.error("dryrun needs --wav")
            asyncio.run(dryrun(home, args.wav, log, intro=not args.no_intro))
        else:
            asyncio.run(live(home, log, answer=args.answer))
    except Exception as error:  # noqa: BLE001
        log("pipeline", "fatal", message=str(error)[:500], type=type(error).__name__); raise


if __name__ == "__main__":
    main()
