// zalo-tap: captures the audio a macOS app plays (Zalo: the caller's voice) with a Core Audio process tap
// (macOS 14.2+: CATapDescription + AudioHardwareCreateProcessTap) and streams it as 16 kHz mono signed 16-bit
// little-endian PCM on stdout. Structured JSON log lines go to stderr (tap.start, tap.level every second, tap.stop, errors).
//
//   zalo-tap [--bundle com.vng.zalo | --pid N] [--rate 16000] [--seconds N] [--wait S] [--list]
//   --wait S: keep looking for the app's audio process for up to S seconds (Zalo opens audio only when a call starts).
//
// Permission: macOS asks for "System Audio Recording" for the app that is responsible for this process (the app
// that launched it, e.g. OpenMausBot or Terminal). Without it the tap delivers silence.
import AudioToolbox
import CoreAudio
import Foundation

func now() -> String { ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withInternetDateTime, .withFractionalSeconds]) }
func log(_ event: String, _ fields: [String: Any] = [:]) {
  var line: [String: Any] = ["ts": now(), "stage": "tap", "event": event]
  for (k, v) in fields { line[k] = v }
  if let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) {
    FileHandle.standardError.write((text + "\n").data(using: .utf8)!)
  }
}
func fail(_ message: String, _ status: OSStatus = 0) -> Never { log("error", ["message": message, "osstatus": Int(status)]); exit(1) }

var bundlePrefix = "com.vng.zalo", outRate = 16000.0, seconds = 0.0, listOnly = false, wantPid: Int32 = 0, waitSeconds = 0.0, audioStateOnly = false
var args = CommandLine.arguments.dropFirst().makeIterator()
while let arg = args.next() {
  switch arg {
  case "--bundle": bundlePrefix = args.next() ?? bundlePrefix
  case "--rate": outRate = Double(args.next() ?? "") ?? outRate
  case "--seconds": seconds = Double(args.next() ?? "") ?? 0
  case "--list": listOnly = true
  case "--pid": wantPid = Int32(args.next() ?? "") ?? 0
  case "--wait": waitSeconds = Double(args.next() ?? "") ?? 0
  case "--audio-state": audioStateOnly = true
  default: fail("unknown argument \(arg)")
  }
}

func getProperty<T: FixedWidthInteger>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> T? {
  var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size = UInt32(MemoryLayout<T>.size)
  var value = initial
  let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
  return status == noErr ? value : nil
}
func getArray(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> [AudioObjectID] {
  var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(object, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, &ids) == noErr else { return [] }
  return ids
}
func getString(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size = UInt32(MemoryLayout<CFString?>.size)
  var value: Unmanaged<CFString>?
  guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr, let text = value?.takeRetainedValue() else { return nil }
  return text as String
}

// The app's audio process objects (main app and its helpers; Electron plays audio from a helper).
func audioProcesses() -> [(AudioObjectID, String, Int32, Bool)] {
  getArray(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyProcessObjectList).map { id in
    let bundle = getString(id, kAudioProcessPropertyBundleID) ?? ""
    let pid = getProperty(id, kAudioProcessPropertyPID, pid_t(0)) ?? 0
    let running = (getProperty(id, kAudioProcessPropertyIsRunningOutput, UInt32(0)) ?? 0) != 0
    return (id, bundle, pid, running)
  }
}
func matching(_ all: [(AudioObjectID, String, Int32, Bool)]) -> [(AudioObjectID, String, Int32, Bool)] {
  all.filter { wantPid != 0 ? $0.2 == wantPid : $0.1.hasPrefix(bundlePrefix) }
}
var processes = audioProcesses(), targets = matching(processes)
let waitStart = Date()
if targets.isEmpty && waitSeconds > 0 && !listOnly {
  log("waiting", ["bundle_prefix": bundlePrefix, "pid": Int(wantPid), "wait_s": waitSeconds])
  while targets.isEmpty && Date().timeIntervalSince(waitStart) < waitSeconds { Thread.sleep(forTimeInterval: 0.5); processes = audioProcesses(); targets = matching(processes) }
}
log("processes", ["bundle_prefix": bundlePrefix, "pid": Int(wantPid), "matched": targets.map { ["object": Int($0.0), "bundle": $0.1, "pid": Int($0.2), "playing": $0.3] }, "audio_processes_total": processes.count,
  "all": listOnly ? processes.map { "\($0.1.isEmpty ? "?" : $0.1)#\($0.2)\($0.3 ? "*" : "")" } : []])
if audioStateOnly {
  // Read-only: is a Zalo audio process (ZaloCall) playing or recording, and is each audio device in use (e.g. BlackHole
  // being read as Zalo's microphone)? No tap is created, so no audio-capture permission is involved.
  let procs = audioProcesses().filter { $0.1.hasPrefix(bundlePrefix) }.map { id -> [String: Any] in
    let input = (getProperty(id.0, kAudioProcessPropertyIsRunningInput, UInt32(0)) ?? 0) != 0
    return ["bundle": id.1, "pid": Int(id.2), "output_running": id.3, "input_running": input]
  }
  let devices = getArray(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDevices).map { id -> [String: Any] in
    ["name": getString(id, kAudioObjectPropertyName) ?? "", "uid": getString(id, kAudioDevicePropertyDeviceUID) ?? "",
     "running_somewhere": (getProperty(id, kAudioDevicePropertyDeviceIsRunningSomewhere, UInt32(0)) ?? 0) != 0]
  }
  log("audio_state", ["zalo_processes": procs, "devices": devices])
  exit(0)
}
if listOnly { exit(0) }
guard !targets.isEmpty else { fail("no audio process of \(wantPid != 0 ? "pid \(wantPid)" : bundlePrefix) is known to Core Audio (is the app running and has it opened audio?)") }

// Tap: a private stereo mixdown of those processes; the app's own playback is not muted.
let description = CATapDescription(stereoMixdownOfProcesses: targets.map { $0.0 })
description.uuid = UUID()
description.name = "WorkforceOS Zalo tap"
description.isPrivate = true
description.muteBehavior = .unmuted
var tapID = AudioObjectID(kAudioObjectUnknown)
var status = AudioHardwareCreateProcessTap(description, &tapID)
guard status == noErr else { fail("AudioHardwareCreateProcessTap failed", status) }

var format = AudioStreamBasicDescription()
var formatAddress = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
var formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
status = AudioObjectGetPropertyData(tapID, &formatAddress, 0, nil, &formatSize, &format)
guard status == noErr else { fail("reading the tap format failed", status) }

// Aggregate device holding the tap, clocked by the default output device.
let outputDevice = getProperty(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultSystemOutputDevice, AudioObjectID(0)) ?? 0
let outputUID = getString(outputDevice, kAudioDevicePropertyDeviceUID) ?? ""
let aggregateUID = UUID().uuidString
let aggregate: [String: Any] = [
  kAudioAggregateDeviceNameKey: "WorkforceOS Zalo tap", kAudioAggregateDeviceUIDKey: aggregateUID,
  kAudioAggregateDeviceMainSubDeviceKey: outputUID, kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceIsStackedKey: false,
  kAudioAggregateDeviceTapAutoStartKey: true,
  kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
  kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: description.uuid.uuidString]],
]
var aggregateID = AudioObjectID(kAudioObjectUnknown)
status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &aggregateID)
guard status == noErr else { AudioHardwareDestroyProcessTap(tapID); fail("AudioHardwareCreateAggregateDevice failed", status) }

let inRate = format.mSampleRate, channels = Int(max(1, format.mChannelsPerFrame))
let isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0
let interleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
log("start", ["tap": Int(tapID), "aggregate": Int(aggregateID), "output_device_uid": outputUID, "in_rate": inRate, "in_channels": channels, "float": isFloat, "interleaved": interleaved, "out_rate": outRate, "out_format": "s16le mono"])

// Mono mix, then linear resampling to outRate; level stats per second.
var position = 0.0, previous: Float = 0, sumSquares = 0.0, peak: Float = 0, counted = 0, framesOut = 0
var lastLevel = Date()
let step = inRate / outRate
let stdout = FileHandle.standardOutput
let lock = NSLock()

var procID: AudioDeviceIOProcID?
status = AudioDeviceCreateIOProcIDWithBlock(&procID, aggregateID, DispatchQueue(label: "zalo-tap.io")) { _, input, _, _, _ in
  let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
  guard let first = list.first, let raw = first.mData else { return }
  var mono: [Float]
  if isFloat {
    if interleaved {
      let count = Int(first.mDataByteSize) / MemoryLayout<Float>.size / channels
      let samples = raw.assumingMemoryBound(to: Float.self)
      mono = (0..<count).map { i in var s: Float = 0; for c in 0..<channels { s += samples[i * channels + c] }; return s / Float(channels) }
    } else {
      let count = Int(first.mDataByteSize) / MemoryLayout<Float>.size
      mono = [Float](repeating: 0, count: count)
      for buffer in list { if let d = buffer.mData { let p = d.assumingMemoryBound(to: Float.self); for i in 0..<count { mono[i] += p[i] / Float(list.count) } } }
    }
  } else { return }
  lock.lock(); defer { lock.unlock() }
  var out = [Int16]()
  out.reserveCapacity(Int(Double(mono.count) / step) + 2)
  for (i, sample) in mono.enumerated() {
    sumSquares += Double(sample * sample); peak = max(peak, abs(sample)); counted += 1
    while position <= Double(i) {
      let frac = Float(position - Double(i - 1))
      let value = previous + (sample - previous) * max(0, min(1, frac))
      out.append(Int16(max(-1, min(1, value)) * 32767)); position += step
    }
    previous = sample
  }
  position -= Double(mono.count)
  framesOut += out.count
  out.withUnsafeBufferPointer { stdout.write(Data(buffer: $0)) }
  if Date().timeIntervalSince(lastLevel) >= 1 {
    let rms = counted > 0 ? sqrt(sumSquares / Double(counted)) : 0
    log("level", ["rms_dbfs": rms > 0 ? (20 * log10(rms) * 10).rounded() / 10 : -120, "peak": (Double(peak) * 1000).rounded() / 1000, "frames_out": framesOut])
    sumSquares = 0; peak = 0; counted = 0; lastLevel = Date()
  }
}
guard status == noErr, let proc = procID else { fail("AudioDeviceCreateIOProcIDWithBlock failed", status) }
status = AudioDeviceStart(aggregateID, proc)
guard status == noErr else { fail("AudioDeviceStart failed (System Audio Recording permission?)", status) }

func stop(_ reason: String) -> Never {
  AudioDeviceStop(aggregateID, proc); AudioDeviceDestroyIOProcID(aggregateID, proc)
  AudioHardwareDestroyAggregateDevice(aggregateID); AudioHardwareDestroyProcessTap(tapID)
  log("stop", ["reason": reason, "frames_out": framesOut, "seconds_out": Double(framesOut) / outRate]); exit(0)
}
signal(SIGINT, SIG_IGN); signal(SIGTERM, SIG_IGN); signal(SIGPIPE, SIG_IGN)
let sigint = DispatchSource.makeSignalSource(signal: SIGINT), sigterm = DispatchSource.makeSignalSource(signal: SIGTERM)
sigint.setEventHandler { stop("SIGINT") }; sigterm.setEventHandler { stop("SIGTERM") }
sigint.resume(); sigterm.resume()
if seconds > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { stop("duration") } }
dispatchMain()
