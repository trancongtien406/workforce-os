// zalo-ax: reads the Zalo desktop app with the macOS Accessibility API to tell its call state, and presses the call
// buttons. JSON lines on stdout (one per event), errors on stderr.
//
//   zalo-ax trusted                 is this process allowed to use Accessibility?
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

struct Node { let element: AXUIElement; let role: String; let label: String; let window: String }
func walk(_ element: AXUIElement, window: String, depth: Int, limit: Int, into nodes: inout [Node]) {
  if nodes.count > 4000 { return }
  let role = (attr(element, kAXRoleAttribute) as? String) ?? ""
  nodes.append(Node(element: element, role: role, label: text(element), window: window))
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
  let state: String
  if (hasAnswer && (incomingText || buttons.contains { matches($0, DECLINE) } || !callWindow.isEmpty)) || (helperAnswer && helperDecline) { state = "incoming" }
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
case "watch":
  let interval = option("--interval", 0.5)
  var last = ""
  emit("watch_start", ["interval_s": interval])
  while true {
    let c = classify(snapshot(limit: 30))
    if c.state != last {
      let event = (last == "in_call" || last == "incoming") && c.state == "idle" ? "ended" : c.state
      emit("call_state", ["state": event, "previous": last.isEmpty ? "none" : last, "window": c.window, "buttons": c.buttons, "texts": c.texts])
      last = c.state
    }
    Thread.sleep(forTimeInterval: interval)
  }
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
  let cues = which == "answer" ? ANSWER : which == "hangup" ? HANGUP : []
  guard !cues.isEmpty else { emit("error", ["message": "press answer|hangup"]); exit(1) }
  // The call UI lives in the ZaloCall helper (com.vng.zalo.zalocall): look there first, then anywhere in Zalo.
  let nodes = snapshot(limit: 30)
  let helper = nodes.filter { matches($0.window, ["zalocall"]) }
  var target = helper.first(where: { isButton($0) && matches($0.label, cues) }) ?? nodes.first(where: { isButton($0) && matches($0.label, cues) })
  var viaParent = 0
  if target == nil {
    // Custom-drawn buttons are often AXStaticText/AXGroup with the press action on a parent.
    for candidate in helper where matches(candidate.label, cues) {
      var element: AXUIElement? = candidate.element, steps = 0
      while let current = element, steps <= 4 {
        var names: CFArray?
        AXUIElementCopyActionNames(current, &names)
        if ((names as? [String]) ?? []).contains(kAXPressAction as String) { target = Node(element: current, role: candidate.role, label: candidate.label, window: candidate.window); viaParent = steps; break }
        element = attr(current, kAXParentAttribute) as! AXUIElement?
        steps += 1
      }
      if target != nil { break }
    }
  }
  guard let target else {
    emit("press", ["button": which, "ok": false, "reason": "button not found", "helper_windows": Set(helper.map(\.window)).sorted(), "helper_labels": Array(helper.map(\.label).filter { !$0.isEmpty }.prefix(20))])
    exit(4)
  }
  let result = AXUIElementPerformAction(target.element, kAXPressAction as CFString)
  emit("press", ["button": which, "label": target.label, "window": target.window, "parents_up": viaParent, "ok": result == .success, "ax_error": Int(result.rawValue)])
default:
  emit("error", ["message": "unknown command \(command)"]); exit(1)
}
