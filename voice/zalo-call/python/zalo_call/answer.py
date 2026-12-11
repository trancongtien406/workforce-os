"""Which element of Zalo's incoming-call dialog is Answer. Pure functions: the input is the `zalo-ax candidates` snapshot.

Why this exists: on Dec 11 00:31 the watch job pressed the first unlabeled "actionable child" of the ring dialog; the dialog closed
0.7 s later and the call never connected. The dialog (Qt, ZCalleeWindow) has no labels: one unlabeled AXButton and two unlabeled
AXCheckBox elements (the app's own symbols name btnAccept, btnAcceptVideo and btnReject; the order of the AX children is not the layout).
So an unlabeled element is pressed only when the evidence leaves exactly one choice, and otherwise nothing is pressed
("answer_ambiguous"). Evidence used, in order:
  1. a label/description/help that says Trả lời / Nghe / Chấp nhận / Answer / Accept;
  2. elimination: the unlabeled AXButton (22 pt, top-right corner) only hides the window (Tiến, 00:31), so it is never a candidate;
  3. visibility: an element with no frame, a tiny frame, or a frame outside the dialog is not on screen (a voice call hides the
     video-answer button);
  4. exactly two big round unlabeled buttons, side by side in the bottom row and centred in the dialog must remain; the right one is Answer
     (confirmed by Tiến's screenshot, Dec 11 09:45: red decline on the left, green answer on the right; the AX tree itself has no label).
"""
from __future__ import annotations

ANSWER_WORDS = ("trả lời", "nghe", "chấp nhận", "answer", "accept", "nhấc máy")
NOT_ANSWER_WORDS = ("từ chối", "decline", "reject", "kết thúc", "gác máy", "bỏ qua", "đóng", "close", "tắt", "nhắn tin", "hủy", "cancel", "ẩn", "video")
PRESSABLE_ROLES = ("AXButton", "AXCheckBox", "AXRadioButton")
NO_CAMERA_WORDS = ("không mở camera", "without camera", "no camera", "tắt camera")
MIN_SIDE = 24.0       # points; the call buttons are large round icons
ROUND_TOLERANCE = 0.25  # |w-h| / max(w,h)


def _label(element: dict) -> str:
    text = str(element.get("label") or "").strip()
    return "" if text.isdigit() else text   # a checkbox's value "1" is not a name


def _has(text: str, words: tuple[str, ...]) -> bool:
    lowered = text.lower()
    return any(word in lowered for word in words)


def _inside(frame: dict, window: dict, slack: float = 2.0) -> bool:
    return (frame["x"] >= window["x"] - slack and frame["y"] >= window["y"] - slack
            and frame["x"] + frame["w"] <= window["x"] + window["w"] + slack and frame["y"] + frame["h"] <= window["y"] + window["h"] + slack)


def visible_round(element: dict, window_frame: dict | None) -> bool:
    frame = element.get("frame")
    if not frame or not window_frame:
        return False
    w, h = float(frame.get("w", 0)), float(frame.get("h", 0))
    if w < MIN_SIDE or h < MIN_SIDE or abs(w - h) / max(w, h) > ROUND_TOLERANCE:
        return False
    return _inside({k: float(frame[k]) for k in "xywh"}, {k: float(window_frame[k]) for k in "xywh"})


BIG_SIDE = 40.0   # the call buttons are 53 pt; the hide button is 22 pt


def call_button_pair(elements: list[dict], window: dict | None) -> tuple[dict, dict] | None:
    """Exactly two big round buttons, same size, same row, in the lower half of the dialog, side by side and centred in it.
    Dec 11 00:44 dump: two 53x53 checkboxes at y=188 (x=1190 and 1273) in a 344x232 dialog at (1086,30). Else None."""
    if not window:
        return None
    big = [e for e in elements if min(e["frame"]["w"], e["frame"]["h"]) >= BIG_SIDE]
    if len(big) != 2:
        return None
    a, b = sorted(big, key=lambda e: e["frame"]["x"])
    fa, fb, w = a["frame"], b["frame"], window
    same_size = abs(fa["w"] - fb["w"]) <= 4 and abs(fa["h"] - fb["h"]) <= 4
    same_row = abs((fa["y"] + fa["h"] / 2) - (fb["y"] + fb["h"] / 2)) <= 6
    lower_half = fa["y"] >= w["y"] + w["h"] / 2 and fb["y"] >= w["y"] + w["h"] / 2
    apart = fb["x"] - (fa["x"] + fa["w"]) >= 8
    centre = ((fa["x"] + fb["x"] + fb["w"]) / 2) - (w["x"] + w["w"] / 2)
    if not (same_size and same_row and lower_half and apart and abs(centre) <= 0.1 * w["w"]):
        return None
    return a, b


def _on_screen(element: dict, window: dict | None) -> bool:
    """Has a real frame inside the dialog (a hidden Qt widget has an empty frame)."""
    frame = element.get("frame")
    if not frame or not window or float(frame.get("w", 0)) <= 0 or float(frame.get("h", 0)) <= 0:
        return False
    return _inside({k: float(frame[k]) for k in "xywh"}, {k: float(window[k]) for k in "xywh"})


def ring_window(snapshot: dict) -> dict | None:
    for window in snapshot.get("windows", []):
        texts = " ".join(str(e.get("label") or "") + " " + str(e.get("value") or "") for e in window.get("elements", [])).lower()
        if window.get("subrole") == "AXDialog" or "cuộc gọi" in texts and "đến" in texts:
            return window
    return None


def choose_answer(snapshot: dict) -> dict:
    """{decision: press | ambiguous | none, element, reason, considered}. Never presses on a guess."""
    window = ring_window(snapshot)
    if window is None:
        return {"decision": "none", "reason": "no ZaloCall ring dialog", "considered": []}
    wframe = window.get("frame") or None
    # Clicks do the pressing now (AXPress is ignored by these Qt buttons), so AXPress and the AX "enabled" flag are not required: on the video
    # ring (Dec 11 10:37) the right button and the caption button both read enabled=false and had no actions, yet the click answered.
    pressable = [e for e in window.get("elements", []) if e.get("role") in PRESSABLE_ROLES and _on_screen(e, wframe)]
    considered = [{"path": e["path"], "role": e["role"], "label": _label(e)[:40], "frame": e.get("frame")} for e in pressable]
    labeled = [e for e in pressable if _label(e) and _has(_label(e), ANSWER_WORDS) and not _has(_label(e), NOT_ANSWER_WORDS)]
    if len(labeled) > 1:   # video ring: prefer "answer without camera" if it is there
        no_camera = [e for e in labeled if _has(_label(e), NO_CAMERA_WORDS)]
        labeled = no_camera if len(no_camera) == 1 else labeled
    if len(labeled) == 1:
        why = "labeled as answer without camera (video ring)" if _has(_label(labeled[0]), NO_CAMERA_WORDS) else "labeled as answer"
        return {"decision": "press", "element": labeled[0], "reason": why, "considered": considered}
    if len(labeled) > 1:
        return {"decision": "ambiguous", "reason": "several elements are labeled as answer", "considered": considered}
    unlabeled = [e for e in pressable if not _label(e)]
    # Elimination: the small unlabeled AXButton (22x22 at the top-right corner, a white close/hide icon) hides the call window; Tiến saw
    # exactly that at 00:31 ("bị ẩn đi"), the call kept ringing. It is never an answer candidate.
    candidates = [e for e in unlabeled if e.get("role") != "AXButton" and visible_round(e, wframe)]
    pair = call_button_pair(candidates, wframe)
    if pair is None:
        return {"decision": "ambiguous", "reason": f"{len(candidates)} big round unlabeled button(s); need exactly two in one bottom row", "considered": considered}
    left, right = pair
    return {"decision": "press", "element": right,
            "reason": "rightmost of the two big round call buttons in the bottom row (confirmed by Tiến's screenshot of the ring dialog, Dec 11 09:45: red decline left, green answer right)",
            "considered": considered, "other": left["path"]}


def press_events(output: str) -> dict:
    """What `zalo-ax press-path` reported: the AXPress result, whether the dialog changed, and the click fallback (if one was made)."""
    import json
    summary: dict = {"press_ok": None, "dialog_changed": None, "click_fallback": None}
    for line in output.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        name = event.get("event")
        if name == "press":
            summary["press_ok"] = bool(event.get("ok"))
        elif name == "answer_press_effect":
            summary["dialog_changed"] = bool(event.get("dialog_changed"))
        elif name == "answer_click_fallback":
            summary["click_fallback"] = {k: v for k, v in event.items() if k not in ("ts", "stage", "event")}
            summary["dialog_changed"] = bool(event.get("dialog_changed_after_click")) if event.get("clicked") else summary["dialog_changed"]
    return summary
