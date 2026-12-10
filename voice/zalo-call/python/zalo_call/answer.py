"""Which element of Zalo's incoming-call dialog is Answer. Pure functions: the input is the `zalo-ax candidates` snapshot.

Why this exists: on Dec 11 00:31 the watch job pressed the first unlabeled "actionable child" of the ring dialog; the dialog closed
0.7 s later and the call never connected. The dialog (Qt, ZCalleeWindow) has no labels: one unlabeled AXButton and two unlabeled
AXCheckBox elements (the app's own symbols name btnAccept, btnAcceptVideo and btnReject; the order of the AX children is not the layout).
So an unlabeled element is pressed only when the evidence leaves exactly one choice, and otherwise nothing is pressed
("answer_ambiguous"). Evidence used, in order:
  1. a label/description/help that says Trả lời / Nghe / Chấp nhận / Answer / Accept;
  2. elimination: the unlabeled AXButton is what closed the dialog at 00:31:01, so it is never an answer candidate;
  3. visibility: an element with no frame, a tiny frame, or a frame outside the dialog is not on screen (a voice call hides the
     video-answer button);
  4. exactly one visible, round, unlabeled AXCheckBox must remain.
"""
from __future__ import annotations

ANSWER_WORDS = ("trả lời", "nghe", "chấp nhận", "answer", "accept", "nhấc máy")
NOT_ANSWER_WORDS = ("từ chối", "decline", "reject", "kết thúc", "gác máy", "bỏ qua", "đóng", "close", "tắt", "nhắn tin", "hủy", "cancel", "ẩn", "video")
PRESSABLE_ROLES = ("AXButton", "AXCheckBox", "AXRadioButton")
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
    pressable = [e for e in window.get("elements", []) if e.get("role") in PRESSABLE_ROLES and "AXPress" in (e.get("actions") or []) and e.get("enabled", True)]
    considered = [{"path": e["path"], "role": e["role"], "label": _label(e)[:40], "frame": e.get("frame")} for e in pressable]
    labeled = [e for e in pressable if _label(e) and _has(_label(e), ANSWER_WORDS) and not _has(_label(e), NOT_ANSWER_WORDS)]
    if len(labeled) == 1:
        return {"decision": "press", "element": labeled[0], "reason": "labeled as answer", "considered": considered}
    if len(labeled) > 1:
        return {"decision": "ambiguous", "reason": "several elements are labeled as answer", "considered": considered}
    unlabeled = [e for e in pressable if not _label(e)]
    # Elimination: the unlabeled AXButton closed the dialog when pressed at 00:31:01 (live-observed), so it is not Answer.
    candidates = [e for e in unlabeled if e.get("role") != "AXButton"]
    on_screen = [e for e in candidates if visible_round(e, wframe)]
    if len(on_screen) == 1:
        return {"decision": "press", "element": on_screen[0], "reason": "the only visible round unlabeled checkbox (the unlabeled AXButton is excluded: it closed the dialog)", "considered": considered}
    if not on_screen:
        reason = "no unlabeled candidate has a usable on-screen frame" if candidates else "only the excluded unlabeled AXButton is pressable"
        return {"decision": "ambiguous", "reason": reason, "considered": considered}
    return {"decision": "ambiguous", "reason": f"{len(on_screen)} visible round unlabeled checkboxes; cannot tell Answer from the others", "considered": considered}
