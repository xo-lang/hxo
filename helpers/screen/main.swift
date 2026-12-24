// hxo-screen: this Mac's screen as H.264, for the remote desktop (desktop_video.xo).
//
//   hxo-screen WIDTH HEIGHT SCREEN_WIDTH SCREEN_HEIGHT [MBIT]
//
// Captures with ScreenCaptureKit, encodes on the video hardware, and writes each
// frame to stdout: 4 bytes of length (big endian), 1 byte (1: a key frame), then
// the frame (Annex B). A length of 0: no frames for now, as the Mac is locked and
// macOS gives none; the next one is a key frame. It reads single bytes: "a", a frame has been drawn; the
// end of its input ends it. The picture is WIDTH by HEIGHT; the screen must be
// the only one and have SCREEN_WIDTH by SCREEN_HEIGHT pixels, so that it is the
// one the VNC server shows.
//
//   hxo-screen display WIDTH HEIGHT
//
// Gives the only screen the sharp mode that suits a window of that size best,
// until its input ends. macOS puts the old mode back when this program is gone,
// however it ended (`forAppOnly`).
//
//   hxo-screen clipboard
//
// This Mac's clipboard, as text: 4 bytes of length (big endian) and UTF-8, on
// stdin what to put there, on stdout what someone copied here. Lengths with a
// meaning of their own: 0xffffffff, what came in is there now; 0xfffffffe, it
// has begun; 0, something that is not sent was copied (a picture, a password).
//
// It is a program of its own because macOS ties the Screen Recording permission
// to a signature, and hxo's changes with each update.
import AppKit
import CoreMedia
import IOKit.pwr_mgt
import ScreenCaptureKit
import VideoToolbox

func stop(_ code: Int32, _ why: String) -> Never {
  FileHandle.standardError.write("hxo-screen: \(why)\n".data(using: .utf8)!)
  exit(code)
}

/// macOS asks the program that started this one for the permission, unless this
/// one answers for itself. Starts itself again, in place, saying so.
func answerForItself() {
  let mark = "HXO_SCREEN_ITSELF"
  if getenv(mark) != nil { return }
  setenv(mark, "1", 1)
  typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
  guard let f = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") else { return }
  var attr: posix_spawnattr_t?
  posix_spawnattr_init(&attr)
  posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETEXEC))
  _ = unsafeBitCast(f, to: Disclaim.self)(&attr, 1)
  var pid: pid_t = 0
  _ = posix_spawn(&pid, Bundle.main.executablePath ?? CommandLine.arguments[0], nil, &attr, CommandLine.unsafeArgv, environ)
}

/// How badly a mode suits the window: another shape leaves bars, and text should
/// be about three quarters of its size there.
func misfit(_ m: CGDisplayMode, _ w: Double, _ h: Double) -> Double {
  let shape = abs(log(Double(m.width) / Double(m.height) / (w / h)))
  let text = min(w / Double(m.width), h / Double(m.height))
  return shape + abs(log(text / 0.75)) / 4
}

func holdDisplay(_ w: Double, _ h: Double) -> Never {
  var ids = [CGDirectDisplayID](repeating: 0, count: 8), n: UInt32 = 0
  CGGetOnlineDisplayList(8, &ids, &n)
  guard n == 1 else { stop(5, "\(n) screens") }
  let all = CGDisplayCopyAllDisplayModes(ids[0], [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as? [CGDisplayMode] ?? []
  let sharp = all.filter { $0.isUsableForDesktopGUI() && $0.pixelWidth == 2 * $0.width }
  guard let best = sharp.min(by: { (misfit($0, w, h), -$0.refreshRate) < (misfit($1, w, h), -$1.refreshRate) }) else { stop(5, "no sharp modes") }
  var c: CGDisplayConfigRef?
  guard CGBeginDisplayConfiguration(&c) == .success, CGConfigureDisplayWithDisplayMode(c, ids[0], best, nil) == .success, CGCompleteDisplayConfiguration(c, .forAppOnly) == .success else { stop(6, "macOS kept the mode") }
  var b = [UInt8](repeating: 0, count: 16)
  while read(0, &b, b.count) > 0 {}
  exit(0)
}

/// The most text either way: the page's messages have a limit.
let clipboardMost = 200_000

func shareClipboard() -> Never {
  // HXO_CLIPBOARD: another than the Mac's own (tests).
  let board = getenv("HXO_CLIPBOARD").map { NSPasteboard(name: .init(String(cString: $0))) } ?? .general
  let q = DispatchQueue(label: "clipboard")
  // Marks of password managers: nspasteboard.org.
  let secret = Set(["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"].map { NSPasteboard.PasteboardType($0) })
  func say(_ n: UInt32, _ d: Data = Data()) {
    var out = withUnsafeBytes(of: n.bigEndian) { Data($0) }
    out.append(d)
    writeAll(out)
  }
  // A program clears it, writes the text and then its marks, one after the
  // other: read only once it has rested, and a while later if there is no text.
  var seen = board.changeCount, told = board.changeCount, rests = 0
  func look() {
    if board.changeCount != seen {
      seen = board.changeCount
      rests = 0
    } else if seen != told {
      rests += 1
      let open = secret.isDisjoint(with: board.types ?? [])
      let d = open ? (board.string(forType: .string) ?? "").data(using: .utf8)! : Data()
      if rests >= 2, !open || !d.isEmpty || rests >= 5 {
        told = seen
        say(d.count <= clipboardMost ? UInt32(d.count) : 0, d.count <= clipboardMost ? d : Data())
      }
    }
    q.asyncAfter(deadline: .now() + 0.08) { look() }
  }
  q.async { say(0xffff_fffe); look() }
  Thread {
    func take(_ n: Int) -> [UInt8] {
      var b = [UInt8](repeating: 0, count: n), at = 0
      while at < n {
        let r = b.withUnsafeMutableBytes { read(0, $0.baseAddress! + at, n - at) }
        if r <= 0 { exit(0) }
        at += r
      }
      return b
    }
    while true {
      let n = take(4).reduce(0) { $0 << 8 | Int($1) }
      guard n <= clipboardMost else { stop(2, "too much text") }
      let text = String(decoding: take(n), as: UTF8.self)
      q.sync {
        board.clearContents()
        board.setString(text, forType: .string)
        seen = board.changeCount
        told = seen
        say(0xffff_ffff)
      }
    }
  }.start()
  RunLoop.main.run()
  exit(0)
}

if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "clipboard" {
  signal(SIGPIPE, SIG_IGN)
  answerForItself()
  shareClipboard()
}

if CommandLine.arguments.count == 4, CommandLine.arguments[1] == "display" {
  guard let w = Double(CommandLine.arguments[2]), let h = Double(CommandLine.arguments[3]), w >= 1, h >= 1 else { stop(2, "wants display WIDTH HEIGHT") }
  holdDisplay(w, h)
}

let numbers = CommandLine.arguments.dropFirst().compactMap { Int($0) }
guard numbers.count >= 4, numbers[0] >= 16, numbers[1] >= 16, numbers[0] <= 4096, numbers[1] <= 4096 else { stop(2, "wants WIDTH HEIGHT SCREEN_WIDTH SCREEN_HEIGHT [MBIT]") }
let (width, height, screenWidth, screenHeight) = (numbers[0], numbers[1], numbers[2], numbers[3])
let startBits = (numbers.count > 4 ? min(max(numbers[4], 1), 50) : 12) * 1_000_000
signal(SIGPIPE, SIG_IGN)
answerForItself()

func seconds() -> Double { CACurrentMediaTime() }

/// Everything but the writing happens on `q`.
final class Screen: NSObject, SCStreamOutput, SCStreamDelegate {
  let q = DispatchQueue(label: "screen", qos: .userInteractive)
  let out = DispatchQueue(label: "write", qos: .userInteractive)
  var stream: SCStream?
  var encoder: VTCompressionSession!
  /// The newest picture, and whether it has been encoded.
  var latest: CVPixelBuffer?
  var fresh = false
  var first = true
  /// When each frame not drawn yet was encoded.
  var waiting: [Double] = []
  var repeats = 0
  var locked = false
  var turn = 0
  var lastTime = CMTime.zero
  // The line: the quickest answer lately, and what the frames may weigh.
  var quickest = 1.0, quickestAt = 0.0
  var bits = startBits, changedAt = 0.0
  // At rest: since when, how many small frames in a row, and whether the encoder
  // has the budget for it. In motion: since when, and whether its quality is held.
  var restedAt = 0.0, small = 0, sharpening = false
  var movedAt = 0.0, held = false

  /// How many frames may be on their way: enough to fill the line, few enough
  /// to stay new.
  var room: Int { min(12, max(3, Int((quickest * 60).rounded(.up)) + 2)) }

  func start() async throws {
    var content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    // A sleeping screen is none: it was just woken, which takes a moment.
    for _ in 0..<20 where content.displays.isEmpty {
      try await Task.sleep(nanoseconds: 250_000_000)
      content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    }
    guard content.displays.count == 1, let d = content.displays.first else { stop(5, "\(content.displays.count) screens") }
    let mode = CGDisplayCopyDisplayMode(d.displayID)
    guard mode?.pixelWidth == screenWidth, mode?.pixelHeight == screenHeight else { stop(5, "the screen is not \(screenWidth)x\(screenHeight)") }
    let spec: [CFString: Any] = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true, kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true]
    let rc = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &encoder)
    guard rc == 0 else { stop(6, "no hardware encoder (\(rc))") }
    for (k, v) in [(kVTCompressionPropertyKey_RealTime, true as CFTypeRef), (kVTCompressionPropertyKey_AllowFrameReordering, false as CFTypeRef), (kVTCompressionPropertyKey_ExpectedFrameRate, 60 as CFTypeRef), (kVTCompressionPropertyKey_AverageBitRate, bits as CFTypeRef), (kVTCompressionPropertyKey_MaxKeyFrameInterval, 1_000_000 as CFTypeRef), (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)] {
      VTSessionSetProperty(encoder, key: k, value: v)
    }
    let c = SCStreamConfiguration()
    c.width = width
    c.height = height
    c.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    c.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    c.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
    c.colorSpaceName = CGColorSpace.sRGB
    // The page draws the pointer, so that it does not wait for a frame.
    c.showsCursor = false
    c.queueDepth = 6
    let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: c, delegate: self)
    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: q)
    stream = s
    q.sync { self.look() }
    try await s.startCapture()
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { stop(7, "macOS ended the capture: \(error.localizedDescription)") }

  func stream(_ stream: SCStream, didOutputSampleBuffer b: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, !locked, let a = (CMSampleBufferGetSampleAttachmentsArray(b, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
      let raw = a[.status] as? Int, raw == SCFrameStatus.complete.rawValue, let px = CMSampleBufferGetImageBuffer(b) else { return }
    latest = px
    fresh = true
    let now = seconds()
    if repeats > 0 || movedAt == 0 { movedAt = now }
    repeats = 0
    small = 0
    restedAt = now
    let parts = (a[.dirtyRects] as? [NSDictionary] ?? []).compactMap { CGRect(dictionaryRepresentation: $0) }
    hold(now - movedAt < 0.5 && (held || parts.reduce(0) { $0 + $1.width * $1.height } > Double(width * height) / 5))
    next()
  }

  /// Once a picture is sharp, the encoder makes the next change as good, and its
  /// first frame can be over 1 MB. So a big change begins at a lower quality.
  func hold(_ on: Bool) {
    if on == held { return }
    held = on
    VTSessionSetProperty(encoder, key: kVTCompressionPropertyKey_MinAllowedFrameQP, value: (on ? 34 : 1) as CFTypeRef)
  }

  /// Whether the Mac is locked now, or its screen asleep: looked at twice a second.
  func look() {
    let now = (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false || CGDisplayIsAsleep(CGMainDisplayID()) != 0
    if now != locked {
      locked = now
      if now {
        // Frames still in the encoder go first: one after this would end the pause.
        VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid)
        if !first { out.async { put((false, Data())) } }
        waiting = []
        latest = nil
        fresh = false
      } else {
        first = true
      }
    }
    q.asyncAfter(deadline: .now() + 0.5) { self.look() }
  }

  func drawn() {
    guard !waiting.isEmpty else { return }
    let now = seconds(), took = now - waiting.removeFirst()
    if took < quickest || now - quickestAt > 15 { quickest = took; quickestAt = now }
    // Frames that queue up on the way are too heavy for the line.
    if took > quickest + 0.12, now - changedAt > 0.3 {
      weigh(max(2_000_000, bits * 3 / 4), now)
    } else if took < quickest + 0.04, bits < startBits, now - changedAt > 0.2 {
      weigh(min(startBits, bits * 5 / 4), now)
    }
    next()
  }

  func weigh(_ n: Int, _ now: Double) {
    bits = n
    changedAt = now
    budget()
  }

  /// More of it for a picture at rest, where nothing newer waits behind it, as
  /// far as the line has kept up.
  func budget() {
    let n = !sharpening ? bits : bits == startBits ? bits * 5 / 2 : bits * 6 / 5
    VTSessionSetProperty(encoder, key: kVTCompressionPropertyKey_AverageBitRate, value: n as CFTypeRef)
  }

  /// Encodes the newest picture, if there is one and the page keeps up. What
  /// came between is skipped.
  func next() {
    guard fresh, !locked, waiting.count < room, let px = latest else { return }
    fresh = false
    turn += 1
    let mine = turn, key = first
    first = false
    waiting.append(seconds())
    let still = repeats > 0
    if still { hold(false) }
    if (still && small < 2) != sharpening {
      sharpening.toggle()
      budget()
    }
    var t = CMClockGetTime(CMClockGetHostTimeClock())
    if t <= lastTime { t = CMTimeAdd(lastTime, CMTime(value: 1, timescale: 1_000_000)) }
    lastTime = t
    let props = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let rc = VTCompressionSessionEncodeFrame(encoder, imageBuffer: px, presentationTimeStamp: t, duration: .invalid, frameProperties: props, infoFlagsOut: nil) { rc, _, sample in
      guard rc == 0, let sample, let frame = annexB(sample) else {
        // The encoder left this one out: nobody will answer for it.
        self.q.async { if !self.waiting.isEmpty { self.waiting.removeLast() } }
        return
      }
      self.q.async { if still, mine == self.turn { self.small = frame.1.count < 12_000 ? self.small + 1 : 0 } }
      self.out.async { put(frame) }
    }
    if rc != 0 { stop(6, "the encoder failed (\(rc))") }
    // After the last change, the same picture some more: each time sharper. Right
    // after a big one the frames can be small as the budget is spent, so for a
    // while that is no sign of a picture that has no more to gain.
    q.asyncAfter(deadline: .now() + 0.025) {
      let rested = seconds() - self.restedAt
      guard mine == self.turn, !self.fresh, rested < 4, rested < 1.5 || self.small < 5 else { return }
      self.repeats += 1
      self.fresh = true
      self.next()
    }
  }
}

/// A frame as the page's decoder reads it: start codes for lengths, the
/// parameter sets before a key frame, nothing but those and the picture.
func annexB(_ s: CMSampleBuffer) -> (Bool, Data)? {
  guard let block = CMSampleBufferGetDataBuffer(s) else { return nil }
  let n = CMBlockBufferGetDataLength(block)
  var raw = [UInt8](repeating: 0, count: n)
  guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: n, destination: &raw) == 0 else { return nil }
  let a = (CMSampleBufferGetSampleAttachmentsArray(s, createIfNecessary: false) as? [[CFString: Any]])?.first
  let key = !((a?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
  let code: [UInt8] = [0, 0, 0, 1]
  var d = Data(capacity: n + 128)
  if key, let f = CMSampleBufferGetFormatDescription(s) {
    for i in 0..<2 {
      var p: UnsafePointer<UInt8>?, size = 0
      guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(f, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == 0, let p else { return nil }
      d.append(contentsOf: code)
      d.append(p, count: size)
    }
  }
  var i = 0
  while i + 4 < n {
    let size = Int(raw[i]) << 24 | Int(raw[i + 1]) << 16 | Int(raw[i + 2]) << 8 | Int(raw[i + 3])
    guard size > 0, i + 4 + size <= n else { return nil }
    let kind = raw[i + 4] & 31
    if kind == 1 || kind == 5 {
      d.append(contentsOf: code)
      d.append(contentsOf: raw[(i + 4)..<(i + 4 + size)])
    }
    i += 4 + size
  }
  return (key, d)
}

func put(_ frame: (Bool, Data)) {
  let n = UInt32(frame.1.count)
  var d = Data([UInt8(n >> 24), UInt8(n >> 16 & 255), UInt8(n >> 8 & 255), UInt8(n & 255), frame.0 ? 1 : 0])
  d.append(frame.1)
  writeAll(d)
}

func writeAll(_ d: Data) {
  d.withUnsafeBytes { p in
    var at = 0
    while at < p.count {
      let w = write(1, p.baseAddress! + at, p.count - at)
      if w <= 0 { exit(0) }
      at += w
    }
  }
}

guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else { stop(3, "macOS has not allowed Screen Recording") }
// Wakes the screen as a key does, and keeps it awake while this runs.
var awake = IOPMAssertionID(0), woken = IOPMAssertionID(0)
IOPMAssertionCreateWithName(kIOPMAssertPreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn), "hxo remote desktop" as CFString, &awake)
IOPMAssertionDeclareUserActivity("hxo remote desktop" as CFString, kIOPMUserActiveRemote, &woken)
let screen = Screen()
CGDisplayRegisterReconfigurationCallback({ _, flags, _ in
  // Waking the screen comes here too, before there is a picture.
  if !flags.contains(.beginConfigurationFlag), screen.stream != nil { stop(4, "the screens changed") }
}, nil)
Thread {
  var b = [UInt8](repeating: 0, count: 256)
  while true {
    let n = read(0, &b, b.count)
    if n <= 0 { exit(0) }
    for c in b[0..<n] where c == UInt8(ascii: "a") { screen.q.async { screen.drawn() } }
  }
}.start()
Task {
  do { try await screen.start() } catch { stop(7, "\(error.localizedDescription)") }
}
// Keeps the main run loop, where changes of the screens arrive.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
app.run()
