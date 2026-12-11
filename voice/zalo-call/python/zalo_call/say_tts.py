"""Pipecat TTS service on the macOS `say` command (voice Linh, vi_VN): local, no key, ~realtime on Apple Silicon."""
from __future__ import annotations

import asyncio
import tempfile
import time
import wave
from pathlib import Path
from typing import AsyncGenerator

from pipecat.frames.frames import ErrorFrame, Frame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService


async def synthesize(text: str, voice: str, rate: int, sample_rate: int = 16000) -> tuple[bytes, float]:
    """Runs `say` into a 16 kHz 16-bit WAV and returns (pcm, seconds it took)."""
    started = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "tts.wav"
        proc = await asyncio.create_subprocess_exec("say", "-v", voice, "-r", str(rate), "-o", str(out), "--file-format=WAVE",
                                                    f"--data-format=LEI16@{sample_rate}", text,
                                                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        _, err = await proc.communicate()
        if proc.returncode != 0:
            raise RuntimeError(f"say failed ({proc.returncode}): {err.decode(errors='replace')[:200]}")
        with wave.open(str(out), "rb") as handle:
            pcm = handle.readframes(handle.getnframes())
    return pcm, time.perf_counter() - started


class SayTTSService(TTSService):
    Settings = TTSSettings

    def __init__(self, *, voice: str = "Linh", rate: int = 185, log=None, **kwargs):
        super().__init__(push_start_frame=True, push_stop_frames=True, sample_rate=16000,
                         settings=TTSSettings(model=None, voice=voice, language=None), **kwargs)
        self._voice, self._rate, self._log = voice, rate, log

    def can_generate_metrics(self) -> bool:
        return True

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame | None, None]:
        try:
            pcm, took = await synthesize(text, self._voice, self._rate)
            if self._log:
                self._log("tts", "synthesized", engine="macos-say", voice=self._voice, chars=len(text), latency_ms=round(took * 1000),
                          audio_s=round(len(pcm) / 32000, 2), text=text[:200])

            async def chunks():
                for i in range(0, len(pcm), 3200):  # 100 ms
                    yield pcm[i:i + 3200]

            async for frame in self._stream_audio_frames_from_iterator(chunks(), in_sample_rate=16000, context_id=context_id):
                yield frame
        except Exception as error:  # noqa: BLE001 - reported as a frame and a log line
            if self._log:
                self._log("tts", "error", message=str(error)[:300])
            yield ErrorFrame(error=f"say TTS failed: {error}")
