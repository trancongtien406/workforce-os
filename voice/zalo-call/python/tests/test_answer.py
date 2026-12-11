"""The Answer selector, on a sanitized copy of the Dec 11 00:44 ring dialog (caller name replaced; roles, actions, values and frames are the real ones)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from zalo_call.answer import choose_answer, press_events  # noqa: E402

WINDOW = {"x": 1086.0, "y": 30.0, "w": 344.0, "h": 232.0}


def element(path, role, *, label="", actions=("AXPress",), frame=None, value=""):
    item = {"path": path, "role": role, "subrole": "", "label": label, "actions": list(actions), "enabled": True, "value": value}
    if frame is not None:
        item["frame"] = frame
    return item


def dialog(button_frame=None, check_a=None, check_b=None, labels=("", "", "")):
    elements = [
        element([], "AXWindow", actions=("AXRaise",)),
        element([0], "AXGroup", actions=()),
        element([0, 0], "AXImage", actions=()),
        element([0, 0, 0], "AXButton", label=labels[0], actions=("AXPress", "AXRaise"), frame=button_frame),
        element([0, 0, 1], "AXCheckBox", label=labels[1], frame=check_a, value="1"),
        element([0, 0, 2], "AXCheckBox", label=labels[2], frame=check_b, value="1"),
        element([0, 0, 3], "AXStaticText", actions=()),
        element([0, 0, 4], "AXStaticText", label="Người gọi", actions=()),
        element([0, 0, 5], "AXStaticText", label="Zalo: Cuộc gọi thoại đến", actions=()),
    ]
    return {"windows": [{"index": 0, "bundle": "com.vng.zalo.zalocall", "subrole": "AXDialog", "frame": WINDOW, "elements": elements}]}


HIDE = {"x": 1403.0, "y": 35.0, "w": 22.0, "h": 22.0}
LEFT = {"x": 1190.0, "y": 188.0, "w": 53.0, "h": 53.0}
RIGHT = {"x": 1273.0, "y": 188.0, "w": 53.0, "h": 53.0}
HIDDEN = {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}


def test_real_dialog_presses_the_right_call_button_never_the_hide_button():
    verdict = choose_answer(dialog(button_frame=HIDE, check_a=LEFT, check_b=RIGHT))
    assert verdict["decision"] == "press"
    assert verdict["element"]["path"] == [0, 0, 2] and verdict["element"]["frame"] == RIGHT
    assert verdict["other"] == [0, 0, 1]


def test_the_rule_follows_position_not_child_order():
    swapped = choose_answer(dialog(button_frame=HIDE, check_a=RIGHT, check_b=LEFT))
    assert swapped["decision"] == "press" and swapped["element"]["path"] == [0, 0, 1]


def test_ambiguous_with_one_big_button_or_three():
    assert choose_answer(dialog(button_frame=HIDE, check_a=LEFT, check_b=HIDDEN))["decision"] == "ambiguous"
    third = dict(LEFT, x=1231.0)
    assert choose_answer(dialog(button_frame=HIDE, check_a=LEFT, check_b=third))["decision"] == "ambiguous"  # overlapping, not a pair


def test_ambiguous_without_frames_and_never_by_order():
    verdict = choose_answer(dialog())
    assert verdict["decision"] == "ambiguous" and verdict.get("element") is None


def test_ignores_pairs_outside_the_dialog_or_in_the_top_half():
    outside = {"x": 100.0, "y": 188.0, "w": 53.0, "h": 53.0}
    assert choose_answer(dialog(button_frame=HIDE, check_a=outside, check_b=dict(outside, x=183.0)))["decision"] == "ambiguous"
    top = dict(LEFT, y=60.0)
    assert choose_answer(dialog(button_frame=HIDE, check_a=top, check_b=dict(RIGHT, y=60.0)))["decision"] == "ambiguous"


def test_a_labeled_answer_button_wins_and_a_labeled_decline_never_does():
    verdict = choose_answer(dialog(button_frame=HIDE, check_a=LEFT, check_b=RIGHT, labels=("", "Trả lời", "Từ chối")))
    assert verdict["decision"] == "press" and verdict["element"]["path"] == [0, 0, 1] and verdict["reason"] == "labeled as answer"
    assert choose_answer(dialog(labels=("Trả lời video", "", "")))["decision"] == "ambiguous"


def test_no_ring_dialog_means_nothing_to_press():
    assert choose_answer({"windows": []})["decision"] == "none"
    assert choose_answer({"windows": [{"index": 0, "subrole": "AXStandardWindow", "frame": WINDOW, "elements": [element([], "AXWindow", label="Zalo")]}]})["decision"] == "none"


def test_the_rule_text_records_the_screenshot_confirmation():
    verdict = choose_answer(dialog(button_frame=HIDE, check_a=LEFT, check_b=RIGHT))
    assert "screenshot" in verdict["reason"] and "green answer right" in verdict["reason"]


def test_press_events_report_axpress_and_the_click_fallback():
    ignored = '{"event":"press","ok":true,"ax_error":0}\n{"event":"answer_click_fallback","clicked":true,"point":{"x":1299.5,"y":214.5},"dialog_changed_after_click":true}\n'
    summary = press_events(ignored)
    assert summary["press_ok"] is True and summary["click_fallback"]["clicked"] is True and summary["dialog_changed"] is True
    worked = press_events('{"event":"press","ok":true}\n{"event":"answer_press_effect","dialog_changed":true,"click_needed":false}\n')
    assert worked["click_fallback"] is None and worked["dialog_changed"] is True
    assert press_events("garbage\n")["press_ok"] is None


def test_helper_mic_open_and_latency_fields():
    import sys
    from zalo_call.clip import helper_mic_open, latency_fields
    assert helper_mic_open({"zalo_processes": [{"bundle": "com.vng.zalo.zalocall", "input_running": True, "output_running": False}]})
    assert not helper_mic_open({"zalo_processes": [{"bundle": "com.vng.zalo.zalocall", "input_running": False, "output_running": True}]})
    assert not helper_mic_open({"zalo_processes": [{"bundle": "com.vng.zalo", "input_running": True}]})
    assert not helper_mic_open(None)
    fields = latency_fields({"ring": 100.0, "click": 100.5, "mic": 103.0, "play": 103.3})
    assert fields == {"ring_to_click_s": 0.5, "click_to_mic_s": 2.5, "mic_to_play_s": 0.3, "ring_to_play_s": 3.3}
    assert latency_fields({"ring": 1.0})["ring_to_play_s"] is None
