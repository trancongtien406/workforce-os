"""Small PCM helpers (16-bit mono) and the BlackHole output: what the AI says is played into the virtual mic."""
from __future__ import annotations

import math
import time

import numpy as np


def rms_dbfs(pcm: bytes) -> float:
    if len(pcm) < 2:
        return -120.0
    samples = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype=np.int16).astype(np.float32) / 32768.0
    rms = float(np.sqrt(np.mean(samples * samples))) if samples.size else 0.0
    return round(20 * math.log10(rms), 1) if rms > 0 else -120.0


def resample_linear(samples: np.ndarray, src_rate: int, dst_rate: int) -> np.ndarray:
    if src_rate == dst_rate or samples.size == 0:
        return samples
    n = int(round(samples.size * dst_rate / src_rate))
    positions = np.linspace(0, samples.size - 1, n)
    return np.interp(positions, np.arange(samples.size), samples).astype(np.float32)


def find_output_device(name: str) -> tuple[int | None, dict | None]:
    import sounddevice as sd
    for index, device in enumerate(sd.query_devices()):
        if name.lower() in str(device["name"]).lower() and device["max_output_channels"] > 0:
            return index, dict(device)
    return None, None


class BlackHoleOutput:
    """Plays 16-bit mono PCM to an output device (BlackHole 2ch) at the device's rate, both channels."""

    def __init__(self, device_name: str, log):
        import sounddevice as sd
        self.log = log
        self.index, info = find_output_device(device_name)
        if self.index is None:
            raise RuntimeError(f"output device '{device_name}' not found (is BlackHole installed?)")
        self.rate = int(info["default_samplerate"]) or 48000
        self.channels = min(2, int(info["max_output_channels"]))
        self.name = info["name"]
        self.stream = sd.OutputStream(device=self.index, samplerate=self.rate, channels=self.channels, dtype="float32")
        self.stream.start()
        self.written_s = 0.0
        log("blackhole", "open", device=self.name, index=self.index, rate=self.rate, channels=self.channels)

    def write(self, pcm: bytes, rate: int) -> float:
        started = time.perf_counter()
        mono = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype=np.int16).astype(np.float32) / 32768.0
        out = resample_linear(mono, rate, self.rate)
        frames = np.repeat(out[:, None], self.channels, axis=1)
        self.stream.write(frames)
        seconds = out.size / self.rate
        self.written_s += seconds
        return time.perf_counter() - started

    def close(self) -> None:
        try:
            try:
                self.stream.abort()   # drop what is still buffered: a hang-up must silence the clip at once
            except Exception:  # noqa: BLE001
                self.stream.stop()
            self.stream.close()
        finally:
            self.log("blackhole", "close", device=self.name, written_s=round(self.written_s, 2))
