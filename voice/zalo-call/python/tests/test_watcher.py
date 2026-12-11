"""The call state machine with fakes: ring -> answer -> mic -> play -> end -> ring again (Dec 11 10:38: the second and third ring got no answer attempt)."""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from zalo_call.watcher import CallWatcher  # noqa: E402

WINDOW = {"x": 1086.0, "y": 30.0, "w": 344.0, "h": 232.0}
VOICE = [
    {"path": [], "role": "AXWindow", "subrole": "AXDialog", "label": "", "actions": ["AXRaise"], "enabled": True, "frame": WINDOW},
    {"path": [0, 0, 0], "role": "AXButton", "label": "", "actions": ["AXPress", "AXRaise"], "enabled": True, "frame": {"x": 1403.0, "y": 35.0, "w": 22.0, "h": 22.0}},
    {"path": [0, 0, 1], "role": "AXCheckBox", "label": "", "actions": ["AXPress"], "enabled": True, "frame": {"x": 1190.0, "y": 188.0, "w": 53.0, "h": 53.0}},
    {"path": [0, 0, 2], "role": "AXCheckBox", "label": "", "actions": ["AXPress"], "enabled": True, "frame": {"x": 1273.0, "y": 188.0, "w": 53.0, "h": 53.0}},
    {"path": [0, 0, 5], "role": "AXStaticText", "label": "Zalo: Cuộc gọi thoại đến", "actions": [], "enabled": True},
]
VIDEO_WINDOW = dict(WINDOW, h=291.0)
VIDEO = [
    {"path": [], "role": "AXWindow", "subrole": "AXDialog", "label": "", "actions": [], "enabled": True, "frame": VIDEO_WINDOW},
    {"path": [0, 0, 1], "role": "AXCheckBox", "label": "", "actions": ["AXPress"], "enabled": True, "frame": {"x": 1190.0, "y": 187.0, "w": 53.0, "h": 53.0}},
    {"path": [0, 0, 2], "role": "AXCheckBox", "label": "", "actions": [], "enabled": False, "frame": {"x": 1273.0, "y": 187.0, "w": 53.0, "h": 53.0}},
    {"path": [0, 0, 3], "role": "AXButton", "label": "Trả lời không mở camera", "actions": [], "enabled": False, "frame": {"x": 1108.0, "y": 260.0, "w": 300.0, "h": 40.0}},
    {"path": [0, 0, 5], "role": "AXStaticText", "label": "Zalo: Cuộc gọi video đến", "actions": [], "enabled": True},
]
RING = {"zalo_processes": [{"bundle": "com.vng.zalo.zalocall", "input_running": False, "output_running": True}], "audio_call": "ringing"}
LIVE = {"zalo_processes": [{"bundle": "com.vng.zalo.zalocall", "input_running": True, "output_running": True}], "audio_call": "connected"}
IDLE = {"zalo_processes": [], "audio_call": "idle"}


class Rig:
    def __init__(self, answer=True, dialog=None, slow_stop=0.0):
        self.t = 1000.0
        self.logs, self.clicks, self.plays = [], [], []
        self.dialog = VOICE if dialog is None else dialog
        self.slow_stop = slow_stop
        self.watcher = CallWatcher(answer=answer, log=lambda stage, event, **f: self.logs.append((stage, event, f)), zalo_ax=self.zalo_ax,
                                   start_play=self.start_play, open_warm=self.open_warm, now=lambda: self.t)

    def events(self, name):
        return [f for _, e, f in self.logs if e == name]

    async def zalo_ax(self, *args):
        if args[0] == "candidates":
            wins = [{"index": 0, "bundle": "com.vng.zalo.zalocall", "subrole": "AXDialog", "frame": self.dialog[0]["frame"], "elements": self.dialog}] if self.dialog else []
            return json.dumps({"event": "answer_candidates", "windows": wins}), 0
        self.clicks.append(args)
        return '{"event":"press","ok":true}\n{"event":"answer_click_fallback","clicked":true,"dialog_changed_after_click":true}\n', 0

    def start_play(self, stop, warm, recorder, on_play_start):
        record = {"stop": stop, "stopped_at": None, "done": False}
        self.plays.append(record)

        async def play():
            on_play_start()
            await stop.wait()
            if self.slow_stop:
                await asyncio.sleep(self.slow_stop)
            record["done"] = True
        return asyncio.create_task(play())

    async def open_warm(self):
        class Dev:
            closed = False
            def close(self): self.closed = True
            async def stop(self): self.closed = True
        return Dev(), Dev()

    async def tick(self, state, dt=0.2):
        self.t += dt
        await self.watcher.on_audio(state)
        await asyncio.sleep(0)


def run(coro):
    return asyncio.run(coro)


def test_ring_answer_play_end_then_ring_answer_again():
    async def scenario():
        rig = Rig()
        await rig.watcher.on_ax_state("ringing", "idle")
        assert len(rig.clicks) == 1 and rig.clicks[0][1].startswith("0.0.0.2")          # first call: the right-hand button
        await rig.tick(RING)
        assert len(rig.clicks) == 1                                                    # one click per ring
        await rig.tick(LIVE); await rig.tick(LIVE)
        assert len(rig.plays) == 1 and rig.events("latency")
        await rig.tick(IDLE)                                                           # caller hangs up
        await asyncio.sleep(0.01)
        assert rig.plays[0]["stop"].is_set() and rig.plays[0]["done"], "playback must stop at once"
        assert rig.events("call_ended")
        rig.t += 4
        await rig.watcher.on_ax_state("ringing", "in_call")                            # the next ring, right after
        assert len(rig.clicks) == 2, "a new ring after a call must be answered"
        await rig.tick(LIVE); await rig.tick(LIVE)
        assert len(rig.plays) == 2 and not rig.plays[1]["stop"].is_set()
        await rig.tick(IDLE); await asyncio.sleep(0.01)
        rig.t += 10
        await rig.watcher.on_ax_state("ringing", "ended")                              # and a third one
        assert len(rig.clicks) == 3
    run(scenario())


def test_ring_while_the_old_playback_is_still_finishing():
    async def scenario():
        rig = Rig(slow_stop=0.05)
        await rig.watcher.on_ax_state("ringing", "idle")
        await rig.tick(LIVE); await rig.tick(LIVE)
        await rig.tick(IDLE)                                                           # hang up; the old playback needs 50 ms to wind down
        await rig.watcher.on_ax_state("ringing", "in_call")
        assert len(rig.clicks) == 2
        await rig.tick(LIVE); await rig.tick(LIVE)
        assert rig.plays[0]["done"] and len(rig.plays) == 2 and not rig.plays[1]["stop"].is_set()
    run(scenario())


def test_a_second_ax_ringing_event_right_after_the_click_is_not_a_new_ring():
    async def scenario():
        rig = Rig()
        await rig.watcher.on_ax_state("ringing", "idle")
        rig.t += 1
        await rig.watcher.on_ax_state("ringing", "idle")      # dialog flicker
        assert len(rig.clicks) == 1
    run(scenario())


def test_no_click_while_a_call_is_connected_call_waiting():
    async def scenario():
        rig = Rig()
        await rig.watcher.on_ax_state("ringing", "idle")
        await rig.tick(LIVE); await rig.tick(LIVE)
        await rig.watcher.on_ax_state("ringing", "in_call")
        assert len(rig.clicks) == 1 and rig.events("ring_ignored")
    run(scenario())


def test_stalled_ring_is_logged_and_retried():
    async def scenario():
        rig = Rig(dialog=[])                                    # the audio ring is heard before the dialog exists
        await rig.tick(RING)
        assert not rig.clicks
        rig.t += 3.5
        await rig.tick(RING)
        assert rig.events("answer_stalled")
        rig.dialog = VOICE                                      # the dialog finally appears
        await rig.tick(RING, dt=0.8)
        assert len(rig.clicks) == 1
    run(scenario())


def test_video_ring_clicks_answer_without_camera():
    async def scenario():
        rig = Rig(dialog=VIDEO)
        await rig.watcher.on_ax_state("ringing", "idle")
        assert len(rig.clicks) == 1 and rig.clicks[0][1].startswith("0.0.0.3")
        pressed = rig.events("answer_pressed")[0]
        assert pressed["label"] == "Trả lời không mở camera"
        assert rig.events("answer_click_fallback")[0]["clicked_label"] == "Trả lời không mở camera"
    run(scenario())


def test_auto_answer_off_never_clicks_and_an_unanswered_ring_ends():
    async def scenario():
        rig = Rig(answer=False)
        await rig.watcher.on_ax_state("ringing", "idle")
        assert not rig.clicks and rig.events("answer_skipped")
        rig.t += 10
        await rig.tick(IDLE)
        assert rig.events("ring_over")
        await rig.watcher.on_ax_state("ringing", "ended")
        assert rig.events("ringing") and len(rig.events("ringing")) == 2
    run(scenario())
