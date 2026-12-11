// zalo-ax: reads the Zalo desktop app with the macOS Accessibility API to tell its call state, and presses the call
// buttons. JSON lines on stdout (one per event), errors on stderr.
//
//   zalo-ax trusted                 is this process allowed to use Accessibility?
//   zalo-ax request-trust           ask macOS to show its Accessibility prompt for the launching app (no-op when granted)
//   zalo-ax dump [--depth 12]       the Zalo windows' element tree (for calibrating the labels below)
//   zalo-ax state                   one classification: idle | incoming | in_call
//   zalo-ax watch [--interval 0.5]  an event each time the state changes (incoming, in_call, ended, idle)
//   zalo-ax press answer|hangup     presses the button (the caller decides whether that is allowed)
//
// Zalo is an Electron app: its web content is only in the AX tree once AXManualAccessibility is set on the app.
// The labels are guesses for the Vietnamese and English UI and are matched loosely; `dump` shows the real ones.
import ApplicationServices
import AppKit
import Foundation

let ANSWER = ["trả lời", "nghe máy", "nghe", "chấp nhận", "accept", "answer", "nhận cuộc gọi"]
let DECLINE = ["từ chối", "decline", "reject"]
let HANGUP = ["kết thúc", "gác máy", "end call", "hang up", "kết thúc cuộc gọi", "rời cuộc gọi", "leave"]
let INCOMING_TEXT = ["đang gọi", "cuộc gọi đến", "gọi cho bạn", "is calling", "incoming call", "cuộc gọi thoại", "cuộc gọi video"]
// The ring dialog of the ZaloCall helper (seen Dec 10, 23:41: AXDialog "Zalo: Cuộc gọi thoại đến"). Missed-call chat lines say "nhỡ", not "đến".
let RINGING_TEXT = ["cuộc gọi thoại đến", "cuộc gọi video đến", "cuộc gọi đến", "incoming call", "incoming voice call", "incoming video call", "is calling"]
let ANSWER_WORDS = ["trả lời", "nghe", "chấp nhận", "answer", "accept", "nhấc máy"]
let NOT_ANSWER_WORDS = ["từ chối", "decline", "reject", "kết thúc", "gác máy", "bỏ qua", "đóng", "close", "tắt", "nhắn tin", "nhắc", "hủy", "cancel", "ẩn"]
let IN_CALL_TEXT = ["đang trong cuộc gọi", "in call", "tắt mic", "bật mic", "mute"]

func now() -> String { ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withInternetDateTime, .withFractionalSeconds]) }
func emit(_ event: String, _ fields: [String: Any] = [:]) {
  var line: [String: Any] = ["ts": now(), "stage": "ax", "event": event]
  for (k, v) in fields { line[k] = v }
  if let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) { print(text); fflush(stdout) }
}

func attr(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func text(_ element: AXUIElement) -> String {
  [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, "AXHelp"].compactMap { attr(element, $0) as? String }.filter { !$0.isEmpty }.joined(separator: " | ")
}
func children(_ element: AXUIElement) -> [AXUIElement] { (attr(element, kAXChildrenAttribute) as? [AXUIElement]) ?? [] }

struct Node { let element: AXUIElement; let role: String; let label: String; let window: String
  var subrole = "", actions: [String] = [], identifier = "", depth = 0 }
/** x,y,w,h in screen points, from AXPosition and AXSize; nil when the element has none. */
func frameOf(_ element: AXUIElement) -> [String: Double]? {
  var point = CGPoint.zero, size = CGSize.zero
  guard let p = attr(element, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(), AXValueGetValue(p as! AXValue, .cgPoint, &point),
        let q = attr(element, kAXSizeAttribute), CFGetTypeID(q) == AXValueGetTypeID(), AXValueGetValue(q as! AXValue, .cgSize, &size) else { return nil }
  return ["x": Double(point.x), "y": Double(point.y), "w": Double(size.width), "h": Double(size.height)]
}
func actionNames(_ element: AXUIElement) -> [String] { var names: CFArray?; AXUIElementCopyActionNames(element, &names); return (names as? [String]) ?? [] }
func walk(_ element: AXUIElement, window: String, depth: Int, limit: Int, into nodes: inout [Node]) {
  if nodes.count > 4000 { return }
  let role = (attr(element, kAXRoleAttribute) as? String) ?? ""
  nodes.append(Node(element: element, role: role, label: text(element), window: window, subrole: (attr(element, kAXSubroleAttribute) as? String) ?? "",
                    actions: actionNames(element), identifier: (attr(element, "AXIdentifier") as? String) ?? "", depth: depth))
  if depth < limit { for child in children(element) { walk(child, window: window, depth: depth + 1, limit: limit, into: &nodes) } }
}

let BUNDLE_PREFIX = "com.vng.zalo"

/** Every running app whose bundle id starts with com.vng.zalo: the main Zalo app and its helpers (ZaloCall =
    com.vng.zalo.zalocall, which owns the call window; ZaloCap). Helpers without a bundle id are found by their path. */
func zaloApps() -> [(NSRunningApplication, String)] {
  var found: [(NSRunningApplication, String)] = []
  for app in NSWorkspace.shared.runningApplications {
    let bundle = app.bundleIdentifier ?? ""
    let path = app.executableURL?.path ?? app.bundleURL?.path ?? ""
    if bundle.hasPrefix(BUNDLE_PREFIX) || path.contains("/Zalo.app/") {
      found.append((app, bundle.isEmpty ? (path as NSString).lastPathComponent : bundle))
    }
  }
  return found
}

func zaloApp() -> (AXUIElement, pid_t)? {
  guard let (app, _) = zaloApps().first else { return nil }
  return (AXUIElementCreateApplication(app.processIdentifier), app.processIdentifier)
}

/** Windows of one app element: AXWindows plus the focused/main window (floating panels can be missing from AXWindows). */
func windows(of app: AXUIElement) -> [AXUIElement] {
  var list = (attr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []
  for name in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
    if let w = attr(app, name), CFGetTypeID(w) == AXUIElementGetTypeID() {
      let element = w as! AXUIElement
      if !list.contains(where: { CFEqual($0, element) }) { list.append(element) }
    }
  }
  return list
}

func snapshot(limit: Int) -> [Node] {
  var nodes: [Node] = []
  for (running, bundle) in zaloApps() {
    let app = AXUIElementCreateApplication(running.processIdentifier)
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    let tag = "\(bundle)#\(running.processIdentifier)"
    for window in windows(of: app) {
      let title = (attr(window, kAXTitleAttribute) as? String) ?? ""
      let subrole = (attr(window, kAXSubroleAttribute) as? String) ?? ""
      walk(window, window: "\(tag) \(title)\(subrole.isEmpty ? "" : " [\(subrole)]")", depth: 0, limit: limit, into: &nodes)
    }
  }
  return nodes
}

/** Everything about one element, for calibrating the call dialog: role, subrole, label, description, help, identifier, actions, frame. */
func describe(_ element: AXUIElement, depth: Int, limit: Int) -> [String: Any] {
  var out: [String: Any] = ["role": (attr(element, kAXRoleAttribute) as? String) ?? "", "subrole": (attr(element, kAXSubroleAttribute) as? String) ?? "",
    "title": (attr(element, kAXTitleAttribute) as? String) ?? "", "description": (attr(element, kAXDescriptionAttribute) as? String) ?? "",
    "value": String(describing: attr(element, kAXValueAttribute) ?? "" as AnyObject).prefix(120).description, "help": (attr(element, "AXHelp") as? String) ?? "",
    "identifier": (attr(element, "AXIdentifier") as? String) ?? "", "roleDescription": (attr(element, kAXRoleDescriptionAttribute) as? String) ?? "",
    "actions": actionNames(element), "enabled": (attr(element, kAXEnabledAttribute) as? Bool) ?? true]
  var names: CFArray?; AXUIElementCopyAttributeNames(element, &names); out["attributes"] = (names as? [String]) ?? []
  if let frame = frameOf(element) { out["frame"] = frame }
  if let button = attr(element, "AXDefaultButton"), CFGetTypeID(button) == AXUIElementGetTypeID() { out["defaultButton"] = describe(button as! AXUIElement, depth: depth + 1, limit: 0) }
  if let button = attr(element, "AXCancelButton"), CFGetTypeID(button) == AXUIElementGetTypeID() { out["cancelButton"] = describe(button as! AXUIElement, depth: depth + 1, limit: 0) }
  if depth < limit { out["children"] = children(element).map { describe($0, depth: depth + 1, limit: limit) } }
  return out
}
/** Full AX dump of every ZaloCall-process window, as JSON text. */
func callHelperDump(limit: Int = 30) -> String {
  var windowsOut: [[String: Any]] = []
  for (running, bundle) in zaloApps() where bundle.hasSuffix("zalocall") {
    let app = AXUIElementCreateApplication(running.processIdentifier)
    for w in windows(of: app) { windowsOut.append(["bundle": bundle, "pid": Int(running.processIdentifier), "tree": describe(w, depth: 0, limit: limit)]) }
  }
  let payload: [String: Any] = ["at": now(), "windows": windowsOut, "window_server": windowServerList()]
  let data = (try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])) ?? Data()
  return String(data: data, encoding: .utf8) ?? "{}"
}
var dumpDir = ""
func saveCallDump(reason: String) {
  guard !dumpDir.isEmpty else { return }
  try? FileManager.default.createDirectory(atPath: dumpDir, withIntermediateDirectories: true)
  let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
  let path = "\(dumpDir)/ax-dump-\(stamp).json"
  try? callHelperDump().write(toFile: path, atomically: true, encoding: .utf8)
  emit("ax_dump_saved", ["path": path, "reason": reason])
}

/** On-screen windows of the Zalo processes from the window server (no Accessibility needed): owner, title, layer, bounds. */
func windowServerList() -> [[String: Any]] {
  let pids = Set(zaloApps().map { $0.0.processIdentifier })
  let info = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []
  return info.filter { pids.contains(pid_t(($0[kCGWindowOwnerPID as String] as? Int) ?? -1)) }.map { w in
    var bounds = ""
    if let b = w[kCGWindowBounds as String] as? [String: Any] {
      bounds = "\(b["Width"] ?? "")x\(b["Height"] ?? "")@\(b["X"] ?? ""),\(b["Y"] ?? "")"
    }
    return ["owner": w[kCGWindowOwnerName as String] ?? "", "pid": w[kCGWindowOwnerPID as String] ?? 0, "title": w[kCGWindowName as String] ?? "",
            "layer": w[kCGWindowLayer as String] ?? 0, "onscreen": w[kCGWindowIsOnscreen as String] ?? false, "bounds": bounds]
  }
}
func matches(_ label: String, _ cues: [String]) -> Bool { let l = label.lowercased(); return cues.contains { l.contains($0) } }
func isButton(_ node: Node) -> Bool { node.role == kAXButtonRole as String || node.role == "AXLink" || node.role == "AXMenuItem" }

struct Classified { let state: String; let window: String; let buttons: [String]; let texts: [String] }
func classify(_ nodes: [Node]) -> Classified {
  let buttons = nodes.filter(isButton).map(\.label).filter { !$0.isEmpty }
  let texts = nodes.filter { !isButton($0) }.map(\.label).filter { !$0.isEmpty }
  let callWindow = nodes.first { matches($0.window, ["cuộc gọi", "call"]) }?.window ?? ""
  let hasAnswer = buttons.contains { matches($0, ANSWER) }, hasHangup = buttons.contains { matches($0, HANGUP) }
  let incomingText = texts.contains { matches($0, INCOMING_TEXT) }
  let timer = texts.contains { $0.range(of: #"^\d{1,2}:\d{2}(:\d{2})?$"#, options: .regularExpression) != nil }
  // Only the call helper's own windows count as the call UI (the main app shows chat history like "Cuộc gọi thoại nhỡ").
  let helperWindows = nodes.filter { matches($0.window, ["zalocall"]) }
  let helperLabels = helperWindows.map(\.label).filter { !$0.isEmpty }
  let helperButtons = helperWindows.filter(isButton).map(\.label).filter { !$0.isEmpty }
  let helperTimer = helperLabels.contains { $0.range(of: #"^\d{1,2}:\d{2}(:\d{2})?$"#, options: .regularExpression) != nil }
  let helperHangup = helperButtons.contains { matches($0, HANGUP) } || helperLabels.contains { matches($0, ["kết thúc", "gác máy"]) }
  let helperAnswer = helperButtons.contains { matches($0, ANSWER) } || helperLabels.contains { matches($0, ["trả lời", "nghe máy", "chấp nhận"]) }
  let helperDecline = helperButtons.contains { matches($0, DECLINE) } || helperLabels.contains { matches($0, DECLINE) }
  let helperRinging = helperLabels.contains { matches($0, RINGING_TEXT) } && !helperHangup && !helperTimer
  let state: String
  if helperRinging { state = "ringing" }
  else if (hasAnswer && (incomingText || buttons.contains { matches($0, DECLINE) } || !callWindow.isEmpty)) || (helperAnswer && helperDecline) { state = "incoming" }
  else if !helperWindows.isEmpty && (helperHangup || helperTimer || helperLabels.contains { matches($0, IN_CALL_TEXT) }) { state = "in_call" }
  else if hasHangup && (timer || !callWindow.isEmpty || texts.contains { matches($0, IN_CALL_TEXT) }) { state = "in_call" }
  else { state = "idle" }
  let relevant = buttons.filter { matches($0, ANSWER + DECLINE + HANGUP) }
  let helperInfo = helperLabels.isEmpty ? [] : ["helper: " + helperLabels.prefix(12).joined(separator: " / ").prefix(300)]
  return Classified(state: state, window: callWindow, buttons: Array((relevant + helperButtons).prefix(12)),
                    texts: texts.filter { matches($0, INCOMING_TEXT + IN_CALL_TEXT) }.prefix(5).map { String($0.prefix(80)) } + helperInfo)
}

var argv = Array(CommandLine.arguments.dropFirst())
let command = argv.first ?? "state"
func option(_ name: String, _ fallback: Double) -> Double { if let i = argv.firstIndex(of: name), i + 1 < argv.count { return Double(argv[i + 1]) ?? fallback }; return fallback }

if command == "trusted" { emit("trusted", ["trusted": AXIsProcessTrusted()]); exit(0) }
// Asks macOS to show its own Accessibility prompt for the app that launched this process (the in-app "Cấp quyền" button runs this
// from the OpenMausBot process tree, so the prompt names OpenMausBot). Shows nothing when access is already granted.
if command == "request-trust" {
  let was = AXIsProcessTrusted()
  let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
  let now = AXIsProcessTrustedWithOptions(options)
  emit("request_trust", ["trusted": now, "was_trusted": was, "prompted": !was && !now]); exit(0)
}
if command == "apps" {
  for (app, bundle) in zaloApps() { emit("app", ["bundle": bundle, "pid": Int(app.processIdentifier), "name": app.localizedName ?? "", "path": app.executableURL?.path ?? ""]) }
  for w in windowServerList() { emit("window_server", w) }
  for (running, bundle) in zaloApps() {
    let app = AXUIElementCreateApplication(running.processIdentifier)
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    var names: CFArray?
    AXUIElementCopyAttributeNames(app, &names)
    let count = ((attr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []).count
    emit("ax_app", ["bundle": bundle, "pid": Int(running.processIdentifier), "ax_windows": count, "attributes": (names as? [String]) ?? []])
  }
  exit(0)
}
guard AXIsProcessTrusted() else { emit("error", ["message": "Accessibility not granted to the app that launched zalo-ax", "trusted": false]); exit(2) }
guard zaloApp() != nil else { emit("error", ["message": "Zalo (com.vng.zalo) is not running"]); exit(3) }

switch command {
case "dump":
  let limit = Int(option("--depth", 12))
  for node in snapshot(limit: limit) where !node.label.isEmpty || isButton(node) { emit("node", ["window": node.window, "role": node.role, "label": String(node.label.prefix(200))]) }
case "state":
  let c = classify(snapshot(limit: 30)); emit("call_state", ["state": c.state, "window": c.window, "buttons": c.buttons, "texts": c.texts])
case "dump-full":
  print(callHelperDump(limit: Int(option("--depth", 30))))
case "watch":
  let interval = option("--interval", 0.5)
  if let i = argv.firstIndex(of: "--dump-dir"), i + 1 < argv.count { dumpDir = argv[i + 1] }
  var last = "", lastSignature = ""
  emit("watch_start", ["interval_s": interval])
  while true {
    let nodes = snapshot(limit: 30)
    let c = classify(nodes)
    // The moment any ZaloCall window with content appears (or changes), save a full AX dump for calibration.
    let signature = nodes.filter { $0.window.contains("zalocall") }.map { "\($0.window)|\($0.role)|\($0.label)" }.joined(separator: ";")
    if !signature.isEmpty && signature != lastSignature { saveCallDump(reason: "zalocall window content changed (\(c.state))") }
    lastSignature = signature
    if c.state != last {
      let event = (last == "in_call" || last == "incoming" || last == "ringing") && c.state == "idle" ? "ended" : c.state
      emit("call_state", ["state": event, "previous": last.isEmpty ? "none" : last, "window": c.window, "buttons": c.buttons, "texts": c.texts])
      last = c.state
    }
    Thread.sleep(forTimeInterval: interval)
  }
case "candidates":
  // The ring dialog as data for the selector in zalo_call/answer.py: each ZaloCall window with its frame, and every element
  // (path = child indexes from the window) with role, label, actions, frame, enabled, value. Nothing is pressed.
  var wins: [[String: Any]] = []
  var index = 0
  for (running, bundle) in zaloApps() where bundle.hasSuffix("zalocall") {
    let app = AXUIElementCreateApplication(running.processIdentifier)
    for w in windows(of: app) {
      var elements: [[String: Any]] = []
      func visit(_ e: AXUIElement, _ path: [Int]) {
        if elements.count > 300 { return }
        let role = (attr(e, kAXRoleAttribute) as? String) ?? ""
        // A Qt button can carry its caption in a child text ("Trả lời không mở camera" on the video ring, seen Dec 11 10:37): use it as the label.
        var caption = text(e)
        if caption.isEmpty && role == "AXButton" { caption = children(e).map { text($0) }.filter { !$0.isEmpty }.joined(separator: " ") }
        var item: [String: Any] = ["path": path, "role": role, "subrole": (attr(e, kAXSubroleAttribute) as? String) ?? "",
          "label": caption, "actions": actionNames(e), "enabled": (attr(e, kAXEnabledAttribute) as? Bool) ?? true,
          "value": String(describing: attr(e, kAXValueAttribute) ?? "" as AnyObject).prefix(40).description]
        if let f = frameOf(e) { item["frame"] = f }
        elements.append(item)
        for (i, c) in children(e).enumerated() { visit(c, path + [i]) }
      }
      visit(w, [])
      wins.append(["index": index, "bundle": bundle, "subrole": (attr(w, kAXSubroleAttribute) as? String) ?? "", "frame": frameOf(w) ?? [:], "elements": elements])
      index += 1
    }
  }
  emit("answer_candidates", ["windows": wins])
case "press-path":
  // press-path <window>.<child>.<child>... --role AXCheckBox --frame x,y,w,h : presses that element only if it is still the same role
  // and frame. Dec 11 09:45: AXPress on the Qt call buttons returns success but Zalo ignores it, so, if the element is still there
  // after ~1.5 s, ONE real left click (CGEvent move, down, up; no drag) is posted at its freshly read centre. Never osascript.
  guard argv.count > 1 else { emit("error", ["message": "press-path <w.c.c> --role R --frame x,y,w,h [--no-click]"]); exit(1) }
  let path = argv[1].split(separator: ".").compactMap { Int($0) }
  func argValue(_ name: String) -> String? { if let i = argv.firstIndex(of: name), i + 1 < argv.count { return argv[i + 1] }; return nil }
  /** The window and element at `path`, read fresh from AX; nil when either is gone. */
  func resolve() -> (window: AXUIElement, element: AXUIElement)? {
    var all: [AXUIElement] = []
    for (running, bundle) in zaloApps() where bundle.hasSuffix("zalocall") { all += windows(of: AXUIElementCreateApplication(running.processIdentifier)) }
    guard let first = path.first, first < all.count else { return nil }
    var target = all[first]
    for i in path.dropFirst() { let kids = children(target); guard i < kids.count else { return nil }; target = kids[i] }
    return (all[first], target)
  }
  guard let found = resolve() else { emit("press", ["ok": false, "reason": "window gone"]); exit(4) }
  let target = found.element
  let role = (attr(target, kAXRoleAttribute) as? String) ?? ""
  if let expected = argValue("--role"), expected != role { emit("press", ["ok": false, "reason": "role changed", "expected": expected, "found": role]); exit(5) }
  if let spec = argValue("--frame") {
    let want = spec.split(separator: ",").compactMap { Double($0) }
    guard want.count == 4, let f = frameOf(target), abs(f["x"]! - want[0]) <= 3, abs(f["y"]! - want[1]) <= 3, abs(f["w"]! - want[2]) <= 3, abs(f["h"]! - want[3]) <= 3 else {
      emit("press", ["ok": false, "reason": "frame changed", "expected": spec, "found": frameOf(target) ?? [:]]); exit(5)
    }
  }
  // Speed (Dec 11): AXPress on the Qt call buttons is ignored by Zalo (live, 09:45 and 10:16), and waiting to find that out cost
  // about 4 s. So the click is the answer action and happens at once; AXPress is only tried when the click is refused.
  if CommandLine.arguments.contains("--with-axpress") {
    let result = AXUIElementPerformAction(target, kAXPressAction as CFString)
    emit("press", ["button": "answer", "kind": "path", "path": argv[1], "role": role, "ok": result == .success, "ax_error": Int(result.rawValue)])
  } else {
    emit("press", ["button": "answer", "kind": "path", "path": argv[1], "role": role, "ok": true, "method": "click", "axpress": "skipped (ignored by Zalo's Qt buttons)"])
  }
  /** Is the same element (role, non-empty frame) still there? */
  func stillThere() -> Bool {
    guard let now = resolve(), (attr(now.element, kAXRoleAttribute) as? String) == role, let f = frameOf(now.element), f["w"]! > 0, f["h"]! > 0 else { return false }
    return true
  }
  if CommandLine.arguments.contains("--no-click") { emit("answer_click_fallback", ["clicked": false, "reason": "--no-click"]); exit(6) }
  guard let fresh = resolve(), let box = frameOf(fresh.element), let win = frameOf(fresh.window) else { emit("answer_click_fallback", ["clicked": false, "reason": "element vanished before the click"]); exit(0) }
  let point = CGPoint(x: box["x"]! + box["w"]! / 2, y: box["y"]! + box["h"]! / 2)
  // Safety: only ever click inside the call dialog itself.
  guard point.x >= win["x"]!, point.x <= win["x"]! + win["w"]!, point.y >= win["y"]!, point.y <= win["y"]! + win["h"]! else {
    emit("answer_click_fallback", ["clicked": false, "reason": "centre is outside the dialog", "point": ["x": point.x, "y": point.y], "window": win]); exit(5)
  }
  let saved = CGEvent(source: nil)?.location ?? point
  let source = CGEventSource(stateID: .hidSystemState)
  CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(150_000)   // let Qt see the hover before the click
  let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
  down?.setIntegerValueField(.mouseEventClickState, value: 1); down?.post(tap: .cghidEventTap)
  usleep(70_000)
  let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
  up?.setIntegerValueField(.mouseEventClickState, value: 1); up?.post(tap: .cghidEventTap)
  usleep(150_000)
  CGWarpMouseCursorPosition(saved)   // put the pointer back where it was
  // Return as soon as the click is posted (the Python side starts watching for the mic); the check is quick and short.
  var goneAfter = false
  for _ in 0..<4 { usleep(100_000); if !stillThere() { goneAfter = true; break } }
  emit("answer_click_fallback", ["clicked": true, "mode": "immediate", "point": ["x": point.x, "y": point.y], "element_frame": box, "dialog_changed_after_click": goneAfter, "pointer_restored_to": ["x": saved.x, "y": saved.y]])
case "press-text":
  // Presses the clickable element whose text is exactly <label> (e.g. a settings dropdown value), walking up to 4 parents.
  let want = argv.count > 1 ? argv[1] : ""
  guard !want.isEmpty else { emit("error", ["message": "press-text <label>"]); exit(1) }
  let nodes = snapshot(limit: 30)
  guard let hit = nodes.first(where: { $0.label == want }) ?? nodes.first(where: { $0.label.trimmingCharacters(in: .whitespaces) == want }) else {
    emit("press_text", ["label": want, "ok": false, "reason": "text not found"]); exit(4)
  }
  var element: AXUIElement? = hit.element, pressed = false, steps = 0, lastError = 0
  while let current = element, steps <= 4 {
    var names: CFArray?
    AXUIElementCopyActionNames(current, &names)
    if ((names as? [String]) ?? []).contains(kAXPressAction as String) {
      let result = AXUIElementPerformAction(current, kAXPressAction as CFString)
      lastError = Int(result.rawValue)
      if result == .success { pressed = true; break }
    }
    element = attr(current, kAXParentAttribute) as! AXUIElement?
    steps += 1
  }
  emit("press_text", ["label": want, "role": hit.role, "ok": pressed, "parents_up": steps, "ax_error": lastError])
  exit(pressed ? 0 : 5)
case "press":
  let which = argv.count > 1 ? argv[1] : ""
  guard which == "answer" || which == "hangup" else { emit("error", ["message": "press answer|hangup"]); exit(1) }
  if let i = argv.firstIndex(of: "--dump-dir"), i + 1 < argv.count { dumpDir = argv[i + 1] }
  let words = which == "answer" ? ANSWER_WORDS : HANGUP
  let nodes = snapshot(limit: 30)
  let helper = nodes.filter { matches($0.window, ["zalocall"]) }
  func pressable(_ node: Node) -> Bool { node.actions.contains(kAXPressAction as String) }
  func labelHit(_ node: Node) -> Bool { matches(node.label, words) && !(which == "answer" && matches(node.label, NOT_ANSWER_WORDS)) }
  // Only elements that SAY what they are (label, description or help matching the cue words). Unlabeled buttons are never pressed here:
  // on Dec 11 00:31 the first unlabeled "actionable child" of the ring dialog closed it instead of answering. The unlabeled
  // call buttons go through `candidates` + `press-path`, where the caller must pick one by evidence (zalo_call/answer.py).
  var candidates: [(String, Node)] = []
  for n in helper where labelHit(n) { candidates.append(("label", n)) }
  emit("press_candidates", ["button": which, "count": candidates.count, "candidates": candidates.prefix(20).map { ["kind": $0.0, "role": $0.1.role, "subrole": $0.1.subrole, "label": String($0.1.label.prefix(80)), "actions": $0.1.actions, "window": $0.1.window] }])
  if helper.isEmpty { saveCallDump(reason: "press \(which): no ZaloCall window") } else { saveCallDump(reason: "press \(which)") }
  var pressedOne = false
  for (kind, node) in candidates {
    // A label hit on a custom-drawn element: walk up (max 4) to the nearest element with a press action.
    var element: AXUIElement? = node.element, steps = 0
    while let current = element, steps <= 4 {
      if actionNames(current).contains(kAXPressAction as String) {
        let result = AXUIElementPerformAction(current, kAXPressAction as CFString)
        emit("press", ["button": which, "kind": kind, "label": node.label, "window": node.window, "parents_up": steps, "ok": result == .success, "ax_error": Int(result.rawValue)])
        if result == .success { pressedOne = true }
        break
      }
      element = attr(current, kAXParentAttribute) as! AXUIElement?
      steps += 1
    }
    if pressedOne { break }
  }
  if !pressedOne { emit("press", ["button": which, "ok": false, "reason": candidates.isEmpty ? "no candidate (no ZaloCall window or no Answer-like element)" : "no candidate accepted the press"]); exit(4) }
default:
  emit("error", ["message": "unknown command \(command)"]); exit(1)
}
