"""Clip test mode (the default in-app test): play a pre-recorded clip into BlackHole 2ch (Zalo's mic) and, at the same
time, record the other side of the call from Zalo's output via the Core Audio tap (zalo-tap) into a local WAV.

No LLM, no key. Files stay under <home>: clips/ (what is played), recordings/ (what the other side said). Never committed.
"""
from __future__ import annotations

import asyncio
import json
import re
import signal
import subprocess
import time
import wave
from datetime import datetime
from pathlib import Path

from zalo_call.watcher import FAST_WINDOW_S, CallWatcher, helper_mic_open, latency_fields  # noqa: F401 - re-exported for tests

RATE = 16000
DEFAULT_TEXT = ("Xin chào, đây là cuộc gọi thử nghiệm trợ lý AI của anh Tiến. "
                "Em là trợ lý AI tự động, không phải người thật. Đây chỉ là đoạn ghi âm thử, cảm ơn anh chị.")
SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def clips_dir(home: Path) -> Path:
    path = home / "clips"; path.mkdir(parents=True, exist_ok=True); return path


def recordings_dir(home: Path) -> Path:
    path = home / "recordings"; path.mkdir(parents=True, exist_ok=True); return path


def safe_name(name: str, suffix: str = ".wav") -> str:
    stem = SAFE_NAME.sub("-", Path(name).stem).strip("-.")[:60] or "clip"
    return stem + suffix


def to_wav16k(src: Path, dst: Path) -> None:
    """Any audio ffmpeg reads (webm/opus from the in-app recorder, m4a, mp3, aiff, wav) -> 16 kHz mono 16-bit WAV."""
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-ac", "1", "-ar", str(RATE), "-sample_fmt", "s16", str(dst)],
                   check=True, capture_output=True, timeout=60)


def make_default(home: Path, log, voice: str = "Linh", text: str = DEFAULT_TEXT) -> Path:
    """The default sample: macOS `say -v Linh` announcing it is an AI assistant test."""
    started = time.perf_counter()
    aiff = clips_dir(home) / ".default.aiff"
    subprocess.run(["say", "-v", voice, "-o", str(aiff), text], check=True, capture_output=True, timeout=60)
    dst = clips_dir(home) / "mau-mac-dinh.wav"
    to_wav16k(aiff, dst); aiff.unlink(missing_ok=True)
    log("clip", "default_made", path=str(dst), voice=voice, text=text, seconds=wav_seconds(dst), ms=round((time.perf_counter() - started) * 1000))
    return dst


def import_clip(home: Path, src: Path, name: str, log) -> Path:
    dst = clips_dir(home) / safe_name(name)
    to_wav16k(src, dst)
    log("clip", "imported", source=src.name, path=str(dst), seconds=wav_seconds(dst))
    return dst


def wav_seconds(path: Path) -> float:
    with wave.open(str(path)) as handle:
        return round(handle.getnframes() / handle.getframerate(), 2)


def read_pcm(path: Path) -> bytes:
    with wave.open(str(path)) as handle:
        if handle.getframerate() == RATE and handle.getnchannels() == 1 and handle.getsampwidth() == 2:
            return handle.readframes(handle.getnframes())
    tmp = path.with_suffix(".16k.tmp.wav")
    to_wav16k(path, tmp)
    try:
        return read_pcm(tmp)
    finally:
        tmp.unlink(missing_ok=True)


class TapRecorder:
    """Runs zalo-tap and writes what Zalo plays (the other side of the call) to a WAV, logging the level each second."""

    def __init__(self, home: Path, log, label: str):
        self.home, self.log = home, log
        self.path = recordings_dir(home) / f"{label}-{datetime.now():%Y%m%d-%H%M%S}.wav"
        self.proc: asyncio.subprocess.Process | None = None
        self.bytes = 0
        self.tap_started = False
        self._tasks: list[asyncio.Task] = []

    async def start(self, wait_s: float = 5.0) -> None:
        self.proc = await asyncio.create_subprocess_exec(str(self.home / "bin" / "zalo-tap"), "--wait", str(wait_s),
                                                         stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        self._wav = wave.open(str(self.path), "wb"); self._wav.setnchannels(1); self._wav.setsampwidth(2); self._wav.setframerate(RATE)
        self.log("record", "start", path=str(self.path), tap_pid=self.proc.pid)
        self._tasks = [asyncio.create_task(self._pump()), asyncio.create_task(self._stderr())]

    async def _pump(self) -> None:
        from zalo_call.audio import rms_dbfs
        assert self.proc and self.proc.stdout
        second = b""
        while True:
            data = await self.proc.stdout.read(3200)
            if not data:
                break
            self._wav.writeframes(data); self.bytes += len(data); second += data
            if len(second) >= RATE * 2:
                self.log("record", "level", rms_dbfs=rms_dbfs(second), seconds=round(self.bytes / (RATE * 2), 1)); second = b""

    async def _stderr(self) -> None:
        assert self.proc and self.proc.stderr
        while True:
            line = await self.proc.stderr.readline()
            if not line:
                return
            text = line.decode(errors="replace").strip()
            try:
                event = json.loads(text)
                if event.get("event") == "start":
                    self.tap_started = True
                self.log("tap", event.get("event", "line"), **{k: v for k, v in event.items() if k not in ("ts", "stage", "event")})
            except json.JSONDecodeError:
                self.log("tap", "raw", line=text[:300])

    async def stop(self) -> dict:
        if self.proc and self.proc.returncode is None:
            self.proc.terminate()
            try:
                await asyncio.wait_for(self.proc.wait(), 3)
            except asyncio.TimeoutError:
                self.proc.kill()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._wav.close()
        seconds = round(self.bytes / (RATE * 2), 2)
        result = {"path": str(self.path), "seconds": seconds, "tap_returncode": self.proc.returncode if self.proc else None}
        if self.bytes == 0:
            self.path.unlink(missing_ok=True); result["path"] = None
            result["note"] = ("the tap started but Zalo played no audio (no call in progress?)" if self.tap_started
                              else "the tap did not start (Zalo not running, or it has not opened audio)")
        self.log("record", "stop", **result)
        return result


async def play_to_blackhole(pcm: bytes, settings, log, warm=None, stop: asyncio.Event | None = None) -> float:
    """Plays the clip into BlackHole 2ch in 20 ms writes; returns the seconds played. `warm` is an output stream opened while the
    phone was ringing (opening it took 2.8 s on Dec 11 10:16), so playback starts at once."""
    from zalo_call.audio import BlackHoleOutput, rms_dbfs
    out = warm if warm is not None else await asyncio.to_thread(BlackHoleOutput, settings.output_device, log)
    started = time.perf_counter()
    log("play", "start", seconds=round(len(pcm) / (RATE * 2), 2), rms_dbfs=rms_dbfs(pcm), device=out.name)
    try:
        step = RATE * 2 // 5  # 200 ms per write keeps the device fed
        for offset in range(0, len(pcm), step):
            if stop is not None and stop.is_set():
                log("play", "stopped", at_s=round(offset / (RATE * 2), 2), reason="the call ended"); break   # Dec 11 10:38: the clip kept playing 10 s after the hang-up
            await asyncio.to_thread(out.write, pcm[offset:offset + step], RATE)
        else:
            await asyncio.sleep(0.3)
    finally:
        out.close()
    took = time.perf_counter() - started
    log("play", "done", seconds_played=round(len(pcm) / (RATE * 2), 2), wall_s=round(took, 2))
    return took


async def play_and_record(home: Path, clip: Path, settings, log, *, record_tail_s: float = 20.0, stop: asyncio.Event | None = None,
                          label: str = "cuoc-goi", warm=None, recorder: "TapRecorder | None" = None, on_play_start=None) -> dict:
    """The "Phát vào cuộc gọi" button: record the other side and play the clip; keep recording record_tail_s after it."""
    pcm = read_pcm(clip)
    log("play", "request", clip=str(clip), clip_s=round(len(pcm) / (RATE * 2), 2), record_tail_s=record_tail_s)
    if recorder is None:
        recorder = TapRecorder(home, log, label)
        await recorder.start(wait_s=max(5.0, len(pcm) / (RATE * 2) + min(record_tail_s, 60.0)))  # Zalo opens audio only in a call
    if on_play_start is not None:
        on_play_start()
    stop = stop or asyncio.Event()
    try:
        await play_to_blackhole(pcm, settings, log, warm=warm, stop=stop)
        try:
            await asyncio.wait_for(stop.wait(), record_tail_s)
        except asyncio.TimeoutError:
            pass
    finally:
        result = await recorder.stop()
    return {"clip": str(clip), "recording": result}


def classify_audio(procs: list) -> str:
    """'connected' = the call helper has the microphone open AND plays audio; 'ringing' = it only plays audio (the ringtone,
    seen Dec 10, 23:40: output-only for 30 s before anyone answered); else 'idle'. The main app's voice-message mic doesn't count."""
    helper = [p for p in procs if "zalocall" in str(p.get("bundle", "")).lower()]
    if any(p.get("input_running") and p.get("output_running") for p in helper):
        return "connected"
    if any(p.get("output_running") for p in helper) and not any(p.get("input_running") for p in helper):
        return "ringing"
    return "idle"


async def audio_state(home: Path) -> dict | None:
    """Runs `zalo-tap --audio-state` (read-only, no tap): Zalo audio processes' output/input running, devices in use."""
    try:
        proc = await asyncio.create_subprocess_exec(str(home / "bin" / "zalo-tap"), "--audio-state",
                                                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        _, err = await asyncio.wait_for(proc.communicate(), 5)
    except (OSError, asyncio.TimeoutError):
        return None
    for line in err.decode(errors="replace").splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("event") == "audio_state":
            procs = event.get("zalo_processes") or []
            devices = event.get("devices") or []
            return {"zalo_processes": procs, "zalo_audio_active": any(p.get("output_running") or p.get("input_running") for p in procs), "audio_call": classify_audio(procs),
                    "blackhole_in_use": any("blackhole 2ch" in str(d.get("name", "")).lower() and d.get("running_somewhere") for d in devices)}
    return None


async def watch_and_play(home: Path, clip: Path, settings, log, *, answer: bool, stop: asyncio.Event) -> None:
    """Armed mode: watch the Zalo call window (AX) and the call helper's audio; answer a ring with one click (when answer=True, the in-app
    switch), play the clip as soon as the mic opens, record the other side, and stop everything the moment the call ends.
    The state machine is zalo_call/watcher.py."""
    ax_args = ["watch", "--interval", "0.5", "--dump-dir", str(home / "logs")]
    ax = await asyncio.create_subprocess_exec(str(home / "bin" / "zalo-ax"), *ax_args,
                                              stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    log("watch", "start", clip=str(clip), auto_answer=answer, ax_pid=ax.pid)

    async def zalo_ax(*args: str) -> tuple[str, int | None]:
        proc = await asyncio.create_subprocess_exec(str(home / "bin" / "zalo-ax"), *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), 15)
        except asyncio.TimeoutError:
            proc.kill(); return "", None
        return out.decode(errors="replace"), proc.returncode

    async def open_warm():
        """Open the BlackHole output and start the record tap while the phone rings, so the clip can start the moment the mic opens."""
        from zalo_call.audio import BlackHoleOutput
        warm = recorder = None
        try:
            warm = await asyncio.to_thread(BlackHoleOutput, settings.output_device, log)
            log("blackhole", "warm", note="opened while ringing")
        except Exception as error:  # noqa: BLE001 - playback falls back to opening it later
            log("blackhole", "warm_failed", error=str(error)[:200])
        try:
            recorder = TapRecorder(home, log, "cuoc-goi")
            await recorder.start(wait_s=FAST_WINDOW_S + 20)
        except Exception as error:  # noqa: BLE001
            log("record", "warm_failed", error=str(error)[:200]); recorder = None
        return warm, recorder

    def start_play(call_stop: asyncio.Event, warm, recorder, on_play_start) -> asyncio.Task:
        return asyncio.create_task(play_and_record(home, clip, settings, log, record_tail_s=3600, stop=call_stop, warm=warm, recorder=recorder, on_play_start=on_play_start))

    watcher = CallWatcher(answer=answer, log=log, zalo_ax=zalo_ax, start_play=start_play, open_warm=open_warm)

    async def watch_audio() -> None:
        """Polls the call helper's audio state: ringtone only = ringing; mic open = answered; neither = over."""
        while True:
            try:
                await watcher.on_audio(await audio_state(home))
            except Exception as error:  # noqa: BLE001 - one bad poll must not end the watch
                log("watch", "audio_poll_error", error=str(error)[:200])
            await asyncio.sleep(watcher.poll_interval())

    async def read_ax() -> None:
        nonlocal ax
        while True:
            assert ax.stdout
            line = await ax.stdout.readline()
            if not line:
                # Seen Dec 10 23:18: launchd's zalo-ax was not Accessibility-trusted, exited, and was never restarted.
                code = await ax.wait()
                log("ax", "reader_exited", returncode=code, note="retrying in 15 s; if this repeats, Accessibility is not granted to the app (use “Cấp quyền” in the Zalo call section; the audio fallback still works)")
                await asyncio.sleep(15)
                ax = await asyncio.create_subprocess_exec(str(home / "bin" / "zalo-ax"), *ax_args,
                                                          stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                continue
            try:
                event = json.loads(line.decode(errors="replace"))
            except json.JSONDecodeError:
                continue
            log("ax", event.get("event", "line"), **{k: v for k, v in event.items() if k not in ("ts", "stage", "event")})
            if event.get("event") == "call_state":
                try:
                    await watcher.on_ax_state(str(event.get("state")), str(event.get("previous") or ""))
                except Exception as error:  # noqa: BLE001
                    log("watch", "ax_state_error", error=str(error)[:200])

    reader = asyncio.create_task(read_ax())
    audio = asyncio.create_task(watch_audio())
    await stop.wait()
    log("watch", "stopping")
    audio.cancel()
    await watcher.end_call("the watch is stopping")
    if watcher.running:
        await asyncio.gather(watcher.running, return_exceptions=True)
    if ax.returncode is None:
        ax.terminate()
    reader.cancel()
    log("watch", "stop")


def duplex_loopback(in_index: int, out_index: int, pcm16k: bytes, rate: int) -> "np.ndarray":
    """Plays pcm (16 kHz mono) on the device's output and records its input in ONE duplex stream. Two separate streams on
    BlackHole failed with AUHAL -10863 ("cannot do in current context") and captured nothing (Mac, Dec 10 23:01)."""
    import numpy as np
    import sounddevice as sd
    from zalo_call.audio import resample_linear
    mono = np.frombuffer(pcm16k, dtype=np.int16).astype(np.float32) / 32768.0
    play = resample_linear(mono, RATE, rate)
    play = np.concatenate([np.zeros(int(rate * 0.3), dtype=np.float32), play, np.zeros(int(rate * 0.6), dtype=np.float32)])
    captured: list = []
    pos = [0]

    def callback(indata, outdata, frames, _time, _status):
        captured.append(indata[:, 0].copy())
        chunk = play[pos[0]:pos[0] + frames]
        outdata[:] = 0
        outdata[: len(chunk), :] = chunk[:, None]
        pos[0] += frames

    stream = sd.Stream(device=(in_index, out_index), samplerate=rate, channels=(1, 2), dtype="float32", callback=callback)
    stream.start()
    deadline = time.perf_counter() + len(play) / rate + 5
    while pos[0] < len(play) and time.perf_counter() < deadline:
        time.sleep(0.05)
    time.sleep(0.3)
    stream.stop(); stream.close()
    return np.concatenate(captured) if captured else np.zeros(0, dtype=np.float32)


async def verify_blackhole(home: Path, clip: Path, settings, log) -> dict:
    """Live check without Zalo: play the clip into BlackHole's output while capturing BlackHole's input (its loopback),
    then compare the capture with the clip (level + normalized cross-correlation). Writes the capture to recordings/."""
    import numpy as np
    import sounddevice as sd
    from zalo_call.audio import find_output_device, resample_linear, rms_dbfs
    index, info = find_output_device(settings.output_device)
    if index is None:
        raise RuntimeError("BlackHole output not found")
    in_index = next((i for i, d in enumerate(sd.query_devices()) if settings.output_device.lower() in str(d["name"]).lower() and d["max_input_channels"] > 0), None)
    if in_index is None:
        raise RuntimeError("BlackHole input not found")
    rate = int(info["default_samplerate"]) or 48000
    pcm = read_pcm(clip)
    log("verify", "capture_start", input_device=sd.query_devices(in_index)["name"], output_device=info["name"], rate=rate, mode="duplex")
    got = await asyncio.to_thread(duplex_loopback, in_index, index, pcm, rate)
    got16 = resample_linear(got, rate, RATE)
    ref = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    out = recordings_dir(home) / f"blackhole-loopback-{datetime.now():%Y%m%d-%H%M%S}.wav"
    with wave.open(str(out), "wb") as handle:
        handle.setnchannels(1); handle.setsampwidth(2); handle.setframerate(RATE)
        handle.writeframes((np.clip(got16, -1, 1) * 32767).astype(np.int16).tobytes())
    corr = best_correlation(ref, got16)
    result = {"clip_s": round(ref.size / RATE, 2), "captured_s": round(got16.size / RATE, 2),
              "clip_rms_dbfs": rms_dbfs(pcm), "captured_rms_dbfs": rms_dbfs((np.clip(got16, -1, 1) * 32767).astype(np.int16).tobytes()),
              "correlation": corr["value"], "lag_ms": corr["lag_ms"], "capture_wav": str(out)}
    result["ok"] = result["correlation"] > 0.8
    log("verify", "result", **result)
    return result


def best_correlation(ref, got) -> dict:
    """Peak normalized cross-correlation of the clip against the capture (FFT), with the lag in ms."""
    import numpy as np
    if ref.size == 0 or got.size < ref.size // 2:
        return {"value": 0.0, "lag_ms": None}
    n = 1 << int(np.ceil(np.log2(ref.size + got.size)))
    xc = np.fft.irfft(np.fft.rfft(got, n) * np.conj(np.fft.rfft(ref, n)), n)
    lag = int(np.argmax(np.abs(xc[: got.size])))
    segment = got[lag:lag + ref.size]
    m = min(segment.size, ref.size)
    denom = float(np.linalg.norm(ref[:m]) * np.linalg.norm(segment[:m])) or 1.0
    return {"value": round(float(np.dot(ref[:m], segment[:m]) / denom), 3), "lag_ms": round(lag * 1000 / RATE)}


def install_stop(stop: asyncio.Event) -> None:
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
