"""The call state machine of the armed watch: ring -> answer (one click) -> mic opens -> clip plays -> call ends -> clean slate.

Kept apart from the process plumbing in clip.py so it can be tested with fakes. Per-ring state lives in one "episode" that is
replaced as a whole when a new ring starts or a call ends. Why (Dec 11 10:38): after an answered call the old ring state stayed
(pressed, lock, playback still running), so two later rings got no answer attempt at all, and the clip kept playing for 10 s after
the caller hung up.
"""
from __future__ import annotations

import asyncio
import json
import time

from zalo_call.answer import choose_answer, press_events

FAST_POLL_S = 0.2      # audio-state polling while a ring is being answered
FAST_WINDOW_S = 25.0   # ... for this long after the ring started
RING_QUIET_S = 8.0     # an unanswered ring is over after this long without the dialog or the ringtone
RING_RETRY_S = 0.7     # look again this often while the ring lasts; never press twice
RING_MAX_ATTEMPTS = 60 # attempts that found a dialog (about 40 s of ringing)
STALL_AFTER_S = 3.0    # ringing this long without any answer_decision = answer_stalled, and retry
STOP_WAIT_S = 3.0      # how long a new call waits for the previous playback to wind down


def helper_mic_open(state: dict | None) -> bool:
    """The ZaloCall helper has its microphone open: the call is answered (the mic alone is enough to start the clip)."""
    return any("zalocall" in str(p.get("bundle", "")).lower() and p.get("input_running") for p in (state or {}).get("zalo_processes") or [])


def latency_fields(times: dict) -> dict:
    """Seconds between the stages of one answered call; None when a stage is missing."""
    def gap(a: str, b: str):
        return round(times[b] - times[a], 2) if a in times and b in times else None
    return {"ring_to_click_s": gap("ring", "click"), "click_to_mic_s": gap("click", "mic"), "mic_to_play_s": gap("mic", "play"), "ring_to_play_s": gap("ring", "play")}


def json_lines(text: str) -> list[dict]:
    events = []
    for line in text.splitlines():
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return events


class CallWatcher:
    """Dependencies are injected: zalo_ax(*args) -> (stdout, returncode); start_play(stop, warm, recorder, on_play_start) -> Task;
    open_warm() -> (warm, recorder) with warm.close() and recorder.stop() (either may be None)."""

    def __init__(self, *, answer: bool, log, zalo_ax, start_play, open_warm, now=time.monotonic):
        self.answer, self.log, self.zalo_ax, self.start_play, self.open_warm, self.now = answer, log, zalo_ax, start_play, open_warm, now
        self.call_on = False                     # the ZaloCall mic is open: a call is connected
        self.call_stop: asyncio.Event | None = None
        self.running: asyncio.Task | None = None
        self.hits = 0
        self.ep = 0
        self.ring = self._fresh()
        self._warm_task: asyncio.Task | None = None

    # ---- episode -------------------------------------------------------------------------------------------------------
    def _fresh(self) -> dict:
        return {"id": self.ep, "active": False, "source": "ax", "skipped": False, "pressed_at": None, "attempts": 0, "last_attempt": 0.0, "last_seen": 0.0,
                "start": 0.0, "noted": {}, "t": {}, "fast_until": 0.0, "latency_logged": False, "last_stall": 0.0, "lock": asyncio.Lock(), "warm": None, "recorder": None}

    def stage(self, name: str) -> None:
        self.ring["t"].setdefault(name, self.now())

    async def _drop_warm(self, ring: dict, reason: str) -> None:
        warm, recorder = ring["warm"], ring["recorder"]
        ring["warm"], ring["recorder"] = None, None
        if warm is not None:
            await asyncio.to_thread(warm.close); self.log("blackhole", "warm_closed", reason=reason)
        if recorder is not None:
            await recorder.stop()

    async def _new_episode(self, source: str, why: str) -> None:
        old = self.ring
        self.ep += 1
        self.ring = self._fresh()
        if old["warm"] is not None or old["recorder"] is not None:
            asyncio.create_task(self._drop_warm(old, why))
        ring = self.ring
        ring.update(active=True, source=source, start=self.now(), last_seen=self.now(), fast_until=self.now() + FAST_WINDOW_S)
        self.stage("ring")
        self.log("watch", "ringing", source=source, auto_answer=self.answer, episode=self.ep, why=why)
        if self.answer:
            self._warm_task = asyncio.create_task(self._warm_up(ring))   # in the background: must not delay the answer click

    async def _warm_up(self, ring: dict) -> None:
        try:
            warm, recorder = await self.open_warm()
        except Exception as error:  # noqa: BLE001 - playback falls back to opening the device later
            self.log("blackhole", "warm_failed", error=str(error)[:200]); return
        ring["warm"], ring["recorder"] = warm, recorder
        if ring is not self.ring or "mic" in ring["t"]:   # the ring is over, or the clip already started without the warm devices
            await self._drop_warm(ring, "not needed any more")

    async def end_call(self, reason: str) -> None:
        """The call (or ring) is over: stop playback and recording now, close the devices, and reset every per-ring state."""
        if self.call_stop is not None and not self.call_stop.is_set():
            self.call_stop.set()
        old = self.ring
        self.ep += 1
        self.ring = self._fresh()
        self.hits = 0
        if old["warm"] is not None or old["recorder"] is not None:
            await self._drop_warm(old, reason)
        if old["active"]:
            self.log("watch", "ring_over", pressed=old["pressed_at"] is not None, attempts=old["attempts"], reason=reason)

    # ---- answering -----------------------------------------------------------------------------------------------------
    async def try_answer(self, *, force: bool = False) -> None:
        """One evidence-based attempt to answer (zalo_call/answer.py): click the Answer element, once per ring."""
        ring = self.ring
        async with ring["lock"]:
            if ring["pressed_at"] is not None or ring is not self.ring:
                return
            ring["last_attempt"] = self.now()
            out, code = await self.zalo_ax("candidates")
            if ring is not self.ring:
                return   # a new ring or the end of the call replaced this episode while we were looking
            snapshot = next((e for e in json_lines(out) if e.get("event") == "answer_candidates"), None)
            if snapshot is None:
                if not ring["noted"].get("unavailable"):
                    ring["noted"]["unavailable"] = True
                    self.log("ax", "answer_unavailable", reason="zalo-ax candidates gave nothing (Accessibility not granted to the app?)", returncode=code)
                return
            verdict = choose_answer(snapshot)
            if verdict["decision"] == "none":
                if not ring["noted"].get("waiting"):
                    ring["noted"]["waiting"] = True; self.log("ax", "answer_waiting_for_dialog", reason=verdict["reason"])
                return
            ring["noted"]["waiting"] = False
            ring["attempts"] += 1
            signature = (verdict["decision"], verdict["reason"], json.dumps(verdict["considered"], sort_keys=True))
            if signature != ring["noted"].get("signature"):
                ring["noted"]["signature"] = signature
                self.log("ax", "answer_decision", decision=verdict["decision"], reason=verdict["reason"], considered=verdict["considered"], attempt=ring["attempts"])
            if verdict["decision"] != "press":
                if ring["noted"].get("ambiguous") != signature:
                    ring["noted"]["ambiguous"] = signature
                    self.log("ax", "answer_ambiguous", reason=verdict["reason"], note="nothing pressed; answer in Zalo yourself. The frames in answer_decision show which element is which.")
                return
            element = verdict["element"]; frame = element.get("frame") or {}
            window_index = next((w["index"] for w in snapshot["windows"] if element in w.get("elements", [])), 0)
            path = ".".join(str(n) for n in [window_index] + list(element["path"]))
            args = ["press-path", path, "--role", element["role"]]
            if frame:
                args += ["--frame", ",".join(str(round(frame[k], 1)) for k in "xywh")]
            ring["pressed_at"] = self.now()   # one click per ring, whatever the result
            out, code = await self.zalo_ax(*args)   # ONE real click at the fresh centre (AXPress is ignored by these Qt buttons)
            if ring is self.ring:
                self.stage("click")
            effect = press_events(out)
            if effect["click_fallback"] is not None:
                self.log("ax", "answer_click_fallback", **effect["click_fallback"], clicked_label=element.get("label") or "(green answer button, unlabeled)",
                         note="one CGEvent click at the element's centre, posted right away")
            self.log("ax", "answer_pressed", path=path, role=element["role"], label=element.get("label") or "", frame=frame, reason=verdict["reason"],
                     result=out.strip()[:300], returncode=code, dialog_changed=effect["dialog_changed"],
                     note="then waiting for the call to connect (ZaloCall mic open) before playing the clip")
            asyncio.create_task(self._check_outcome(ring))

    async def _check_outcome(self, ring: dict) -> None:
        for _ in range(20):
            await asyncio.sleep(0.5)
            if self.call_on and ring is self.ring:
                self.log("watch", "answer_outcome", connected=True, note="the ZaloCall mic opened after the press: that element is Answer"); return
            if ring is not self.ring:
                return
        self.log("watch", "answer_outcome", connected=False, note="the mic did not open within 10 s of the press: that element is probably not Answer (or the caller hung up)")

    async def _ringing(self, *, fresh: bool) -> None:
        ring = self.ring
        ring["last_seen"] = self.now()
        if ring["pressed_at"] is not None:
            return   # one click per ring; wait for the connected state
        if not self.answer:
            if not ring["skipped"]:
                ring["skipped"] = True; self.log("ax", "answer_skipped", reason="auto-answer switch is off; answer in Zalo yourself")
            return
        if ring["attempts"] < RING_MAX_ATTEMPTS and (fresh or self.now() - ring["last_attempt"] >= RING_RETRY_S):
            await self.try_answer()

    # ---- inputs --------------------------------------------------------------------------------------------------------
    async def on_ax_state(self, state: str, previous: str = "") -> None:
        if state in ("incoming", "ringing"):
            ring = self.ring
            if self.call_on:
                self.log("watch", "ring_ignored", reason="a call is connected (the ZaloCall mic is open): call waiting is not answered"); return
            new_dialog = previous not in ("ringing", "incoming")   # idle/ended/in_call -> ringing
            same_ring = ring["active"] and (ring["pressed_at"] is None or self.now() - ring["pressed_at"] < 3.0)   # the audio ring saw it first, or a flicker right after our click
            if not ring["active"] or (new_dialog and not same_ring):
                if ring["active"]:
                    await self.end_call("a new ring started")   # stale state of the previous ring: pressed, lock, devices
                await self._new_episode("ax", "AX ringing transition" if new_dialog else "AX ringing")
            await self._ringing(fresh=True)
        elif state == "in_call":
            if not self.call_on:
                self.log("watch", "in_call_waiting_for_mic", reason="the clip plays only once the ZaloCall mic is open (audio state decides)")
        elif state in ("ended", "none", "idle"):
            if self.call_on:
                self.log("watch", "ended_ignored", state=state, reason="audio state still sees the call (mic open)")

    async def on_audio(self, state: dict | None) -> None:
        """One poll of `zalo-tap --audio-state` (every FAST_POLL_S during a ring, else every second)."""
        kind = (state or {}).get("audio_call", "idle")
        ring = self.ring
        fast = ring["pressed_at"] is not None and helper_mic_open(state)   # after the click, the mic alone means answered
        if fast and kind != "connected":
            kind = "connected"
        active = kind == "connected"
        self.hits = self.hits + 1 if active else 0
        if kind == "ringing" and not self.call_on:
            if not ring["active"]:
                ring["source"] = "audio (ringtone playing, mic closed)"
                self.log("audio", "ringing", zalo_processes=(state or {}).get("zalo_processes"))
                await self._new_episode("audio", "ringtone playing, mic closed")
            await self._ringing(fresh=False)
        elif ring["active"] and not self.call_on and kind != "connected" and self.now() - ring["last_seen"] > RING_QUIET_S:
            await self.end_call("the ring ended without a call")
        if (self.hits >= 2 or fast) and not self.call_on:
            self.call_on = True
            self.log("audio", "call_active", source="zalo-tap --audio-state", zalo_processes=(state or {}).get("zalo_processes"), blackhole_in_use=(state or {}).get("blackhole_in_use"))
            await self._connected()
        elif not active and self.call_on and not helper_mic_open(state):
            self.call_on = False
            self.log("audio", "call_inactive", source="zalo-tap --audio-state")
            self.log("watch", "call_ended", state="ended")
            await self.end_call("the call ended")   # stops playback and recording at once
        await self.check_stalled()

    async def check_stalled(self) -> None:
        """Ringing for more than STALL_AFTER_S with no answer_decision: say so and try again (Dec 11 10:38: two rings were never looked at)."""
        ring = self.ring
        if not (self.answer and ring["active"] and ring["pressed_at"] is None and not self.call_on) or ring["noted"].get("signature") is not None:
            return
        if self.now() - ring["start"] > STALL_AFTER_S and self.now() - ring["last_stall"] > STALL_AFTER_S:
            ring["last_stall"] = self.now()
            self.log("ax", "answer_stalled", waited_s=round(self.now() - ring["start"], 1), attempts=ring["attempts"], note="ringing with no answer_decision yet; trying again")
            await self.try_answer(force=True)

    async def _connected(self) -> None:
        """The mic is open: start the clip at once. A previous playback still winding down is stopped first."""
        if self.running is not None and not self.running.done():
            if self.call_stop is not None:
                self.call_stop.set()
            try:
                await asyncio.wait_for(asyncio.shield(self.running), STOP_WAIT_S)
            except (asyncio.TimeoutError, Exception):  # noqa: BLE001
                self.log("watch", "previous_playback_slow", note="starting the new call's clip anyway")
        self.call_stop = asyncio.Event()
        self.stage("mic")
        ring = self.ring
        warm, recorder = ring["warm"], ring["recorder"]
        ring["warm"], ring["recorder"] = None, None
        def played() -> None:
            self.stage("play")
            if not ring["latency_logged"]:
                ring["latency_logged"] = True
                self.log("watch", "latency", **latency_fields(ring["t"]))
        self.running = self.start_play(self.call_stop, warm, recorder, played)

    def poll_interval(self) -> float:
        return FAST_POLL_S if self.ring["active"] and self.now() < self.ring["fast_until"] else 1.0
