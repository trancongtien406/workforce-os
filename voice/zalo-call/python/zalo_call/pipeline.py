"""The Pipecat pipeline: PCM source -> Silero VAD -> MLX Whisper (vi) -> DeepSeek (or a no-key stand-in) -> macOS say
(Linh) -> BlackHole. Every stage writes structured log lines (logs.py) and the transcript (transcript.jsonl)."""
from __future__ import annotations

import asyncio
import json
import re
import time
import wave
from datetime import datetime
from pathlib import Path
from typing import AsyncIterator, Callable

from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import (EndFrame, ErrorFrame, Frame, InputAudioRawFrame, LLMFullResponseEndFrame, LLMFullResponseStartFrame,
                                   LLMTextFrame, OutputAudioRawFrame, StartFrame, TranscriptionFrame, TTSSpeakFrame, TTSStartedFrame,
                                   TTSStoppedFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.audio.vad_processor import VADProcessor
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.transcriptions.language import Language

from .audio import BlackHoleOutput, rms_dbfs
from .config import Settings
from .say_tts import SayTTSService

RATE = 16000
CHUNK = 640  # 20 ms of 16 kHz 16-bit mono


# Whisper invents these on silence or music in Vietnamese (YouTube outro lines); they are cut from transcripts.
HALLUCINATIONS = re.compile(r"[^.!?]*(subscribe|đăng ký (cho )?kênh|theo dõi (và|kênh)|lalaschool|ghiền mì gõ|cảm ơn các bạn đã (xem|theo dõi|lắng nghe)|"
                            r"bỏ lỡ những video|hẹn gặp lại các bạn)[^.!?]*[.!?]?", re.IGNORECASE)


def clean_transcript(text: str) -> tuple[str, bool]:
    """Removes known Whisper hallucination sentences; returns (text, whether anything was cut)."""
    normal = re.sub(r"\s+", " ", text).strip()
    cleaned = re.sub(r"\s+", " ", HALLUCINATIONS.sub("", normal)).strip()
    return cleaned, cleaned != normal


class Timing:
    """Shared clocks between the stage loggers, for per-stage latency."""
    def __init__(self):
        self.vad_stop = None; self.stt_done = None; self.llm_start = None; self.llm_first = None; self.tts_request = None
        self.assistant_text: list[str] = []


class PcmSource(FrameProcessor):
    """Pushes 16 kHz mono PCM from an async byte source as InputAudioRawFrames; logs the level every second."""
    def __init__(self, chunks: Callable[[], AsyncIterator[bytes]], log, *, end_when_done: bool, drain_s: float = 12.0, **kwargs):
        super().__init__(**kwargs)
        self._chunks, self._log, self._end, self._drain = chunks, log, end_when_done, drain_s
        self.on_done = None  # set by build(): ends the task from its start (an EndFrame pushed mid-pipeline does not)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)
        if isinstance(frame, StartFrame):
            self.create_task(self._pump(), "pcm-source")

    async def _pump(self):
        buffer, second, total = b"", b"", 0
        async for data in self._chunks():
            buffer += data
            while len(buffer) >= CHUNK:
                piece, buffer = buffer[:CHUNK], buffer[CHUNK:]
                await self.push_frame(InputAudioRawFrame(audio=piece, sample_rate=RATE, num_channels=1))
                second += piece; total += len(piece)
                if len(second) >= RATE * 2:
                    self._log("pipeline", "input_level", rms_dbfs=rms_dbfs(second), input_s=round(total / (RATE * 2), 1)); second = b""
        self._log("pipeline", "input_end", input_s=round(total / (RATE * 2), 2))
        if self._end:
            silence = b"\x00" * CHUNK
            for _ in range(int(1.5 / 0.02)):
                await self.push_frame(InputAudioRawFrame(audio=silence, sample_rate=RATE, num_channels=1)); await asyncio.sleep(0.02)
            await asyncio.sleep(self._drain)
            if self.on_done:
                await self.on_done()


class StageLog(FrameProcessor):
    """Logs the frames of one stage with latency, passes everything through."""
    def __init__(self, where: str, log, timing: Timing, transcript: Path, **kwargs):
        super().__init__(**kwargs)
        self._where, self._log, self._t, self._transcript = where, log, timing, transcript
        self._vad_start = None

    def _say(self, role: str, text: str, **extra):
        with open(self._transcript, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"ts": datetime.now().astimezone().isoformat(timespec="milliseconds"), "role": role, "text": text, **extra}, ensure_ascii=False) + "\n")

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        now, t = time.perf_counter(), self._t
        if self._where == "vad" and isinstance(frame, VADUserStartedSpeakingFrame):
            self._vad_start = now; self._log("vad", "speech_start")
        elif self._where == "vad" and isinstance(frame, VADUserStoppedSpeakingFrame):
            t.vad_stop = now; self._log("vad", "speech_stop", segment_s=round(now - self._vad_start, 2) if self._vad_start else None)
        elif self._where == "stt" and isinstance(frame, TranscriptionFrame):
            t.stt_done = now
            latency = round((now - t.vad_stop) * 1000) if t.vad_stop else None
            text, cut = clean_transcript(frame.text)
            self._log("stt", "transcript", text=text, raw=frame.text if cut else None, hallucination_cut=cut,
                      latency_ms_after_speech_stop=latency, language=str(getattr(frame, "language", "")))
            if not text:
                return  # only a hallucination: dropped, not answered
            frame.text = text
            self._say("caller", text, stt_latency_ms=latency)
        elif self._where == "llm_in" and isinstance(frame, (LLMFullResponseStartFrame,)):
            pass
        elif self._where == "llm_out" and isinstance(frame, LLMFullResponseStartFrame):
            t.llm_start = now; t.llm_first = None; t.assistant_text = []
        elif self._where == "llm_out" and isinstance(frame, LLMTextFrame):
            if t.llm_first is None:
                t.llm_first = now
                self._log("llm", "first_token", latency_ms_after_transcript=round((now - t.stt_done) * 1000) if t.stt_done else None)
            t.assistant_text.append(frame.text)
        elif self._where == "llm_out" and isinstance(frame, LLMFullResponseEndFrame):
            text = "".join(t.assistant_text).strip()
            self._log("llm", "response", text=text[:500], total_ms_after_transcript=round((now - t.stt_done) * 1000) if t.stt_done else None)
            if text:
                self._say("assistant", text, source="deepseek")
        elif self._where == "tts" and isinstance(frame, TTSStartedFrame):
            self._log("tts", "audio_start", latency_ms_after_transcript=round((now - t.stt_done) * 1000) if t.stt_done else None)
        elif self._where == "tts" and isinstance(frame, TTSStoppedFrame):
            self._log("tts", "audio_stop")
        if isinstance(frame, ErrorFrame):
            self._log(self._where, "error", message=str(frame.error)[:300])
        await self.push_frame(frame, direction)


class NoKeyResponder(FrameProcessor):
    """Stands in for the LLM while no DeepSeek key is set: answers each transcript with a fixed line, says so in the log."""
    def __init__(self, log, transcript_log: StageLog, **kwargs):
        super().__init__(**kwargs)
        self._log, self._tl = log, transcript_log

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TranscriptionFrame) and frame.text.strip():
            reply = "Dạ, em là trợ lý AI. Em đã ghi nhận lời anh chị, anh Tiến sẽ gọi lại sau ạ."
            self._log("llm", "skipped", reason="Requires Credentials: DEEPSEEK_API_KEY is not set; fixed reply used", reply=reply)
            self._tl._say("assistant", reply, source="no-key-fixed-reply")
            await self.push_frame(frame, direction)
            await self.push_frame(TTSSpeakFrame(reply))
            return
        await self.push_frame(frame, direction)


class AudioSink(FrameProcessor):
    """Plays the AI's audio into BlackHole (the virtual mic Zalo uses) and/or writes it to a WAV for the dry run."""
    def __init__(self, log, out: BlackHoleOutput | None, wav_path: Path | None, **kwargs):
        super().__init__(**kwargs)
        self._log, self._out, self._wav = log, out, None
        self._seconds = 0.0
        if wav_path:
            self._wav = wave.open(str(wav_path), "wb"); self._wav.setnchannels(1); self._wav.setsampwidth(2); self._wav.setframerate(RATE)
            self._wav_path = wav_path

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, OutputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            pcm = frame.audio if frame.sample_rate == RATE else frame.audio
            self._seconds += len(pcm) / (frame.sample_rate * 2 * max(1, frame.num_channels))
            if self._wav:
                self._wav.writeframes(pcm)
            if self._out:
                took = await asyncio.to_thread(self._out.write, pcm, frame.sample_rate)
                if int(self._seconds * 10) % 10 == 0:
                    self._log("blackhole", "write", seconds_total=round(self._seconds, 2), rms_dbfs=rms_dbfs(pcm), write_ms=round(took * 1000))
        elif isinstance(frame, EndFrame):
            self._close()
        await self.push_frame(frame, direction)

    def _close(self):
        if self._wav:
            self._wav.close(); self._log("pipeline", "output_wav", path=str(self._wav_path), seconds=round(self._seconds, 2)); self._wav = None


def trim_silence(pcm: bytes, threshold: float = 0.01, pad_s: float = 0.2) -> bytes:
    """Cuts leading/trailing near-silence (keeps a 200 ms pad). Whisper hallucinates outros on trailing silence and pays
    decode time for them; trimming made the test clip transcribe clean in ~2.1 s instead of ~4.1 s (measured on this Mac)."""
    import numpy as np
    audio = np.frombuffer(pcm, dtype=np.int16)
    loud = np.where(np.abs(audio.astype(np.float32) / 32768.0) > threshold)[0]
    if loud.size == 0:
        return b""
    pad = int(RATE * pad_s)
    return audio[max(0, loud[0] - pad):min(audio.size, loud[-1] + pad)].tobytes()


def trimmed_stt(base):
    """Wraps pipecat's MLX Whisper service so each VAD segment is silence-trimmed before decoding."""
    class TrimmedWhisperMLX(base):
        async def run_stt(self, audio: bytes):
            cut = trim_silence(audio)
            if not cut:
                yield None
                return
            async for frame in super().run_stt(cut):
                yield frame
    return TrimmedWhisperMLX


def warm_up_stt(model: str, log) -> None:
    """Loads the Whisper model before the first caller speaks (otherwise the first transcript pays the load)."""
    import mlx_whisper
    import numpy as np
    started = time.perf_counter()
    mlx_whisper.transcribe(np.zeros(RATE, dtype=np.float32), path_or_hf_repo=model, language="vi")
    log("stt", "warm_up", model=model, ms=round((time.perf_counter() - started) * 1000))


def build(settings: Settings, log, source: PcmSource, transcript: Path, out: BlackHoleOutput | None, wav_path: Path | None):
    timing = Timing()
    warm_up_stt(settings.stt_model, log)
    vad = VADProcessor(vad_analyzer=SileroVADAnalyzer(sample_rate=RATE, params=VADParams(stop_secs=0.6)))
    from pipecat.services.whisper.stt import WhisperSTTServiceMLX
    stt = trimmed_stt(WhisperSTTServiceMLX)(settings=WhisperSTTServiceMLX.Settings(model=settings.stt_model, language=Language.VI, no_speech_prob=0.4))
    tts = SayTTSService(voice=settings.tts_voice, rate=settings.tts_rate, log=log)
    stt_log = StageLog("stt", log, timing, transcript)
    stages: list[FrameProcessor] = [source, vad, StageLog("vad", log, timing, transcript), stt, stt_log]
    if settings.key_set:
        from pipecat.processors.aggregators.llm_context import LLMContext
        from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair
        from pipecat.services.deepseek.llm import DeepSeekLLMService
        context = LLMContext(messages=[{"role": "system", "content": settings.system_prompt}])
        pair = LLMContextAggregatorPair(context)
        llm = DeepSeekLLMService(api_key=settings.deepseek_api_key, base_url=settings.deepseek_base_url,
                                 settings=DeepSeekLLMService.Settings(model=settings.deepseek_model))
        stages += [pair.user(), llm, StageLog("llm_out", log, timing, transcript), tts, StageLog("tts", log, timing, transcript), AudioSink(log, out, wav_path), pair.assistant()]
        log("llm", "configured", provider="deepseek", base_url=settings.deepseek_base_url, model=settings.deepseek_model, key="set (masked)")
    else:
        stages += [NoKeyResponder(log, stt_log), tts, StageLog("tts", log, timing, transcript), AudioSink(log, out, wav_path)]
        log("llm", "configured", provider="none", status="Requires Credentials", note="no DEEPSEEK_API_KEY in .env or settings")
    task = PipelineTask(Pipeline(stages), params=PipelineParams(audio_in_sample_rate=RATE, audio_out_sample_rate=RATE, enable_metrics=True))

    async def done():
        await task.queue_frames([EndFrame()])
    source.on_done = done
    return task


async def run(task: PipelineTask) -> None:
    await PipelineRunner(handle_sigint=False).run(task)
