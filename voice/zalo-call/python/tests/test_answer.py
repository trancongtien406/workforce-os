"""The Answer selector, on a sanitized copy of the Dec 11 00:31 ring dialog (caller name replaced; frames invented to be plausible,
because that dump carried no frames: the structure, roles, actions and values are the real ones)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from zalo_call.answer import choose_answer  # noqa: E402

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


BIG_LEFT = {"x": 1120.0, "y": 190.0, "w": 56.0, "h": 56.0}
BIG_RIGHT = {"x": 1340.0, "y": 190.0, "w": 56.0, "h": 56.0}
HIDDEN = {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}


def test_never_presses_the_unlabeled_button_that_closed_the_dialog():
    verdict = choose_answer(dialog(button_frame=BIG_LEFT, check_a=BIG_RIGHT, check_b=HIDDEN))
    assert verdict["decision"] == "press"
    assert verdict["element"]["role"] == "AXCheckBox" and verdict["element"]["path"] == [0, 0, 1]


def test_ambiguous_when_two_checkboxes_are_visible():
    verdict = choose_answer(dialog(button_frame=BIG_LEFT, check_a=BIG_RIGHT, check_b={"x": 1230.0, "y": 190.0, "w": 56.0, "h": 56.0}))
    assert verdict["decision"] == "ambiguous" and "2 visible" in verdict["reason"]


def test_ambiguous_without_frames_and_never_by_order():
    verdict = choose_answer(dialog())   # the dump of 00:31 had no frames: pressing "the first child" is what went wrong
    assert verdict["decision"] == "ambiguous"
    assert verdict.get("element") is None


def test_ignores_elements_outside_the_dialog_or_not_round():
    outside = {"x": 100.0, "y": 100.0, "w": 56.0, "h": 56.0}
    wide = {"x": 1120.0, "y": 200.0, "w": 150.0, "h": 30.0}
    assert choose_answer(dialog(button_frame=BIG_LEFT, check_a=outside, check_b=wide))["decision"] == "ambiguous"


def test_a_labeled_answer_button_wins_and_a_labeled_decline_never_does():
    verdict = choose_answer(dialog(labels=("Từ chối", "Trả lời", "")))
    assert verdict["decision"] == "press" and verdict["element"]["path"] == [0, 0, 1]
    assert choose_answer(dialog(labels=("Từ chối", "", "")))["decision"] == "ambiguous"
    assert choose_answer(dialog(labels=("Trả lời video", "", "")))["decision"] == "ambiguous"


def test_no_ring_dialog_means_nothing_to_press():
    assert choose_answer({"windows": []})["decision"] == "none"
    assert choose_answer({"windows": [{"index": 0, "subrole": "AXStandardWindow", "frame": WINDOW, "elements": [element([], "AXWindow", label="Zalo")]}]})["decision"] == "none"
