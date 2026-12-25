// hxo-screen: this Mac's screen as H.264, for the remote desktop (desktop_video.xo).
//
//   hxo-screen WIDTH HEIGHT SCREEN_WIDTH SCREEN_HEIGHT [MBIT [MBIT_FOR_A_FILM]] [timed]
//
// Captures with ScreenCaptureKit, encodes on the video hardware, and writes each
// frame to stdout: 4 bytes of length (big endian), 1 byte (1: a key frame), then
// the frame (Annex B). A length of 0: no frames for now, as the Mac is locked and
// macOS gives none; the next one is a key frame. With "timed" the byte has 2 added and
// the frame begins with 3 bytes, counted in the length: when the picture was on the
// screen, in ms of a clock that only runs. It reads single bytes: "a", a frame has been drawn; the
// end of its input ends it. The picture is WIDTH by HEIGHT; the screen must be
// the only one and have SCREEN_WIDTH by SCREEN_HEIGHT pixels, so that it is the
// one the VNC server shows.
//
//   hxo-screen display WIDTH HEIGHT
//
// Fits this Mac's only screen to a window of that size (in points) until its
// input ends; a line "WIDTH HEIGHT" there is another size. It makes a virtual
// display of that shape, which the real one mirrors, or, where macOS has none,
// picks the real one's best mode. macOS puts the old state back when this
// program is gone, however it ended. While the Mac is locked the display is as
// it was: macOS's VNC server tells no changes of a virtual display's lock screen,
// so nobody would see what they type. It says what it does on stdout, a line each:
// "locked" (it waits), "changing", and "fit W H", the display's pixels now.
//
//   hxo-screen clipboard
//
// This Mac's clipboard, as text: 4 bytes of length (big endian) and UTF-8, on
// stdin what to put there, on stdout what someone copied here. Lengths with a
// meaning of their own: 0xffffffff, what came in is there now; 0xfffffffe, it
// has begun; 0, something that is not sent was copied (a picture, a password).
//
//   hxo-screen pointer
//
// The pointer as programs here set it, a line each time it changes until its input
// ends: "css NAME" where browsers have the same one, or "image WIDTH HEIGHT X Y
// PNG", its size and hot spot in points and the picture (two pixels each) as base64.
//
//   hxo-screen audio
//
// What this Mac plays, until its input ends: 4 bytes of length (big endian) and an
// Opus packet of 20 ms, 48 kHz, two channels. Nothing while it is silent.
//
// It is a program of its own because macOS ties the Screen Recording permission
// to a signature, and hxo's changes with each update.
import AVFoundation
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

/// Wakes the screen as a key does, and keeps it awake while this runs.
func keepAwake() {
  var awake = IOPMAssertionID(0), woken = IOPMAssertionID(0)
  IOPMAssertionCreateWithName(kIOPMAssertPreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn), "hxo remote desktop" as CFString, &awake)
  IOPMAssertionDeclareUserActivity("hxo remote desktop" as CFString, kIOPMUserActiveRemote, &woken)
}

/// Whether the Mac is locked. HXO_LOCKED_FILE: when that file is there (tests).
func isLocked() -> Bool {
  if let f = getenv("HXO_LOCKED_FILE") { return access(f, F_OK) == 0 }
  return (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
}

/// How badly a mode suits the window: another shape leaves bars, and text should
/// be about three quarters of its size there.
func misfit(_ m: CGDisplayMode, _ w: Double, _ h: Double) -> Double {
  let shape = abs(log(Double(m.width) / Double(m.height) / (w / h)))
  let text = min(w / Double(m.width), h / Double(m.height))
  return shape + abs(log(text / 0.75)) / 4
}

/// The display for a window of that size, in points, while this runs.
final class Display {
  let real: CGDirectDisplayID
  var made: CGVirtualDisplay?

  init(_ real: CGDirectDisplayID) { self.real = real }

  /// The window's own shape and size, or as many times that as gives a usable
  /// desktop; no more than an encoder's half of 7680x4320.
  static func points(_ w: Double, _ h: Double) -> (Int, Int) {
    let up = max(1, 640 / w, 400 / h), down = min(1, 3840 / (w * up), 2160 / (h * up))
    return (Int((w * up * down).rounded()), Int((h * up * down).rounded()))
  }

  func fit(_ w: Double, _ h: Double) {
    if !virtual(w, h) { mode(w, h) }
  }

  /// A display that is not there, of exactly that shape, which the real one
  /// mirrors. False when macOS does not do it.
  func virtual(_ w: Double, _ h: Double) -> Bool {
    guard ["", "Mode", "Settings", "Descriptor"].allSatisfy({ NSClassFromString("CGVirtualDisplay" + $0) != nil }), getenv("HXO_NO_VIRTUAL") == nil else { return false }
    let (x, y) = Display.points(w, h)
    let first = made == nil
    if first {
      let d = CGVirtualDisplayDescriptor()
      d.queue = .main
      d.name = "Hxo"
      d.maxPixelsWide = 7680
      d.maxPixelsHigh = 4320
      d.sizeInMillimeters = CGSize(width: 600, height: 340)
      (d.vendorID, d.productID, d.serialNum) = (0x4878, 1, 1)
      made = CGVirtualDisplay(descriptor: d)
    }
    let s = CGVirtualDisplaySettings()
    s.hiDPI = 1
    s.modes = [CGVirtualDisplayMode(width: UInt32(x), height: UInt32(y), refreshRate: 60)!]
    guard let v = made, v.apply(s) else { made = nil; return false }
    for _ in 0..<60 where !online().contains(v.displayID) { RunLoop.main.run(until: Date() + 0.05) }
    let sharp = { self.modes(v.displayID).first { $0.width == x && $0.height == y && $0.pixelWidth == 2 * x } }
    // At first both in one change: each takes a second, and what starts between two
    // sees a display that is gone right after. A new size counts only once the
    // mirroring is set again: before that it is not even among the modes.
    if first { for _ in 0..<10 where sharp() == nil { RunLoop.main.run(until: Date() + 0.05) } }
    let mode = first ? sharp() : nil
    var ok = false
    for _ in 0..<20 where !ok {
      ok = configure {
        let e = CGConfigureDisplayMirrorOfDisplay($0, real, v.displayID)
        guard e == .success, let mode else { return e }
        return CGConfigureDisplayWithDisplayMode($0, v.displayID, mode, nil)
      }
      if !ok { RunLoop.main.run(until: Date() + 0.1) }
    }
    // The same pixels are also a mode of that many points, where all is half as
    // big, and macOS takes either: the sharp one is asked for.
    var right = false
    for _ in 0..<30 where ok && !right {
      let now = CGDisplayCopyDisplayMode(v.displayID)
      right = now?.width == x && now?.height == y && now?.pixelWidth == 2 * x
      if right { break }
      if let m = sharp() { _ = configure { CGConfigureDisplayWithDisplayMode($0, v.displayID, m, nil) } }
      RunLoop.main.run(until: Date() + 0.1)
    }
    if !right { made = nil }
    return right
  }

  func modes(_ id: CGDirectDisplayID) -> [CGDisplayMode] {
    CGDisplayCopyAllDisplayModes(id, [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as? [CGDisplayMode] ?? []
  }

  /// The real one's own sharp mode that suits best.
  func mode(_ w: Double, _ h: Double) {
    let sharp = modes(real).filter { $0.isUsableForDesktopGUI() && $0.pixelWidth == 2 * $0.width }
    guard let best = sharp.min(by: { (misfit($0, w, h), -$0.refreshRate) < (misfit($1, w, h), -$1.refreshRate) }) else { stop(5, "no sharp modes") }
    let now = CGDisplayCopyDisplayMode(real)
    if now?.width == best.width, now?.height == best.height, now?.pixelWidth == best.pixelWidth { return }
    if !configure({ CGConfigureDisplayWithDisplayMode($0, real, best, nil) }) { stop(6, "macOS kept the mode") }
  }

  func configure(_ f: (CGDisplayConfigRef?) -> CGError) -> Bool {
    var c: CGDisplayConfigRef?
    guard CGBeginDisplayConfiguration(&c) == .success else { return false }
    guard f(c) == .success else { CGCancelDisplayConfiguration(c); return false }
    return CGCompleteDisplayConfiguration(c, .forAppOnly) == .success
  }
}

func online() -> [CGDirectDisplayID] {
  var ids = [CGDirectDisplayID](repeating: 0, count: 8), n: UInt32 = 0
  CGGetOnlineDisplayList(8, &ids, &n)
  return Array(ids.prefix(Int(n)))
}

func holdDisplay(_ w: Double, _ h: Double) -> Never {
  let say = { (line: String) in writeAll((line + "\n").data(using: .utf8)!) }
  var size = (w, h), other = false
  // Another size, "WIDTH HEIGHT", a line each.
  Thread {
    while let line = readLine() {
      let n = line.split(separator: " ").compactMap { Double($0) }
      if n.count == 2, n[0] >= 1, n[1] >= 1 { DispatchQueue.main.async { size = (n[0], n[1]); other = true } }
    }
    exit(0)
  }.start()
  // On a sleeping screen macOS changes nothing, and a virtual display that is gone
  // stays in the list until it wakes.
  keepAwake()
  if isLocked(), !alsoLocked {
    say("locked")
    while isLocked() { RunLoop.main.run(until: Date() + 0.2) }
  }
  say("changing")
  for _ in 0..<60 where CGDisplayIsAsleep(CGMainDisplayID()) != 0 || online().count != 1 { RunLoop.main.run(until: Date() + 0.05) }
  let ids = online()
  guard ids.count == 1 else { stop(5, "\(ids.count) screens") }
  let display = Display(ids[0])
  while true {
    other = false
    display.fit(size.0, size.1)
    guard let now = CGDisplayCopyDisplayMode(CGMainDisplayID()) else { stop(6, "no mode") }
    say("fit \(now.pixelWidth) \(now.pixelHeight)")
    while !other {
      RunLoop.main.run(until: Date() + 0.1)
      if !alsoLocked, isLocked() { again(size.0, size.1) }
    }
    say("changing")
  }
}

/// "locked" after the size: also while the Mac is locked.
let alsoLocked = CommandLine.arguments.last == "locked"

/// This program from its start, in place: macOS puts the display back as when it
/// ends, and it waits until the Mac is unlocked.
func again(_ w: Double, _ h: Double) -> Never {
  var args = [CommandLine.arguments[0], "display", "\(Int(w))", "\(Int(h))"].map { strdup($0) }
  args.append(nil)
  execv(Bundle.main.executablePath ?? CommandLine.arguments[0], args)
  stop(6, "it did not start again")
}

// "locked NAME": "yes" when this user's screen is locked and NAME is this user.
if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "locked" {
  let name = CommandLine.arguments[2]
  let ours = [NSUserName(), NSFullUserName()].contains { $0.caseInsensitiveCompare(name) == .orderedSame }
  let here = (CGSessionCopyCurrentDictionary() as? [String: Any])?["kCGSSessionOnConsoleKey"] as? Bool ?? false
  print(ours && here && isLocked() ? "yes" : "no")
  exit(0)
}

if [4, 5].contains(CommandLine.arguments.count), CommandLine.arguments[1] == "display" {
  guard let w = Double(CommandLine.arguments[2]), let h = Double(CommandLine.arguments[3]), w >= 1, h >= 1 else { stop(2, "wants display WIDTH HEIGHT") }
  holdDisplay(w, h)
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

/// The pointers a browser has as well, by its names for them. The arrow and the
/// text one are empty until there is an NSApplication.
func pointers() -> [(String, NSCursor)] { [
  ("default", .arrow), ("text", .iBeam), ("vertical-text", .iBeamCursorForVerticalLayout), ("pointer", .pointingHand), ("ew-resize", .resizeLeftRight), ("ns-resize", .resizeUpDown),
  ("grab", .openHand), ("grabbing", .closedHand), ("crosshair", .crosshair), ("not-allowed", .operationNotAllowed), ("copy", .dragCopy), ("alias", .dragLink), ("context-menu", .contextualMenu),
] }

/// Its image, with so many pixels to a point.
func drawn(_ c: NSCursor, _ by: Int) -> NSBitmapImageRep? {
  let (w, h) = (Int(c.image.size.width), Int(c.image.size.height))
  guard w > 0, h > 0, w <= 256, h <= 256, let r = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w * by, pixelsHigh: h * by, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: w * by * 4, bitsPerPixel: 32) else { return nil }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: r)
  let all = NSRect(x: 0, y: 0, width: w * by, height: h * by)
  all.fill(using: .clear)
  c.image.draw(in: all)
  NSGraphicsContext.restoreGraphicsState()
  return r
}

func sharePointer() -> Never {
  _ = NSApplication.shared
  NSApp.setActivationPolicy(.prohibited)
  let bits = { (c: NSCursor) -> Data in
    guard let r = drawn(c, 1) else { return Data() }
    // The bytes are the image's, which must be there until they are copied.
    return withExtendedLifetime(r) { r.bitmapData.map { Data(bytes: $0, count: r.bytesPerRow * r.pixelsHigh) } ?? Data() }
  }
  // The nearest two of them differ by 12 on average.
  let same = { (a: Data, b: Data) -> Bool in
    a.count == b.count && zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) } < 2 * a.count
  }
  let known = pointers().map { ($0.0, $0.1.hotSpot, bits($0.1)) }
  var last = Data()
  Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { _ in
    guard let c = NSCursor.currentSystem else { return }
    let now = bits(c)
    if now.isEmpty || now == last { return }
    last = now
    if let k = known.first(where: { $0.1 == c.hotSpot && same($0.2, now) }) {
      writeAll("css \(k.0)\n".data(using: .utf8)!)
    } else if let png = drawn(c, 2)?.representation(using: .png, properties: [:]) {
      writeAll("image \(Int(c.image.size.width)) \(Int(c.image.size.height)) \(Int(c.hotSpot.x)) \(Int(c.hotSpot.y)) \(png.base64EncodedString())\n".data(using: .utf8)!)
    }
  }
  Thread {
    var b = [UInt8](repeating: 0, count: 16)
    while read(0, &b, b.count) > 0 {}
    exit(0)
  }.start()
  RunLoop.main.run()
  exit(0)
}

if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "pointer" {
  signal(SIGPIPE, SIG_IGN)
  sharePointer()
}

final class Sound: NSObject, SCStreamOutput, SCStreamDelegate {
  let q = DispatchQueue(label: "sound", qos: .userInteractive)
  let out = DispatchQueue(label: "write", qos: .userInteractive)
  /// Packets not written yet: a page that falls behind misses some.
  let room = DispatchSemaphore(value: 15)
  var stream: SCStream?
  var encoder: AVAudioConverter?
  var quiet = 0

  /// The capture ends when the displays change or the Mac is locked: again, then.
  func run() async {
    while true {
      let ended = AsyncStream<Void> { c in q.sync { self.over = { c.finish() } } }
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        if let d = content.displays.first {
          let c = SCStreamConfiguration()
          (c.width, c.height) = (16, 16)
          c.minimumFrameInterval = CMTime(value: 1, timescale: 1)
          c.capturesAudio = true
          (c.sampleRate, c.channelCount) = (48_000, 2)
          let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: c, delegate: self)
          try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: q)
          stream = s
          try await s.startCapture()
          for await _ in ended {}
          try? await s.stopCapture()
        }
      } catch {}
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
  }
  /// Ends this capture, so that the next begins.
  var over: () -> Void = {}

  func stream(_ stream: SCStream, didStopWithError error: Error) { q.async { self.over() } }

  func stream(_ stream: SCStream, didOutputSampleBuffer b: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, let d = b.formatDescription else { return }
    let f = AVAudioFormat(cmAudioFormatDescription: d)
    try? b.withAudioBufferList { list, _ in
      if let p = AVAudioPCMBuffer(pcmFormat: f, bufferListNoCopy: list.unsafePointer) { self.encode(p) }
    }
  }

  func encode(_ p: AVAudioPCMBuffer) {
    guard let data = p.floatChannelData else { return }
    let n = Int(p.frameLength), step = p.stride, channels = p.format.isInterleaved ? 1 : Int(p.format.channelCount)
    let loud = (0..<channels).contains { c in stride(from: 0, to: n * step, by: 1).contains { abs(data[c][$0]) > 0.00001 } }
    quiet = loud ? 0 : quiet + n
    // Half a second more, for the end of a sound.
    if quiet > 24_000 { return }
    if encoder?.inputFormat != p.format {
      var d = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: 960, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
      guard let opus = AVAudioFormat(streamDescription: &d), let c = AVAudioConverter(from: p.format, to: opus) else { stop(6, "no Opus encoder") }
      c.bitRate = 128_000
      encoder = c
    }
    guard let encoder else { return }
    var given = false
    while true {
      let packets = AVAudioCompressedBuffer(format: encoder.outputFormat, packetCapacity: 4, maximumPacketSize: max(encoder.maximumOutputPacketSize, 1500))
      var e: NSError?
      let r = encoder.convert(to: packets, error: &e) { _, status in
        status.pointee = given ? .noDataNow : .haveData
        defer { given = true }
        return given ? nil : p
      }
      for i in 0..<Int(packets.packetCount) {
        guard let at = packets.packetDescriptions?[i], at.mDataByteSize > 0, room.wait(timeout: .now()) == .success else { continue }
        var d = withUnsafeBytes(of: at.mDataByteSize.bigEndian) { Data($0) }
        d.append(Data(bytes: packets.data + Int(at.mStartOffset), count: Int(at.mDataByteSize)))
        out.async {
          writeAll(d)
          self.room.signal()
        }
      }
      if r != .haveData || packets.packetCount == 0 { return }
    }
  }
}

func shareSound() -> Never {
  answerForItself()
  let sound = Sound()
  Thread {
    var b = [UInt8](repeating: 0, count: 16)
    while read(0, &b, b.count) > 0 {}
    exit(0)
  }.start()
  guard CGPreflightScreenCaptureAccess() else { stop(3, "macOS has not allowed Screen Recording") }
  CGDisplayRegisterReconfigurationCallback({ _, flags, me in
    guard !flags.contains(.beginConfigurationFlag), let me else { return }
    let s = Unmanaged<Sound>.fromOpaque(me).takeUnretainedValue()
    s.q.async { s.over() }
  }, Unmanaged.passUnretained(sound).toOpaque())
  Task { await sound.run() }
  NSApplication.shared.setActivationPolicy(.prohibited)
  NSApplication.shared.run()
  exit(0)
}

if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "audio" {
  signal(SIGPIPE, SIG_IGN)
  shareSound()
}

let numbers = CommandLine.arguments.dropFirst().compactMap { Int($0) }
guard numbers.count >= 4, numbers[0] >= 16, numbers[1] >= 16, numbers[0] <= 4096, numbers[1] <= 4096 else { stop(2, "wants WIDTH HEIGHT SCREEN_WIDTH SCREEN_HEIGHT [MBIT [MBIT_FOR_A_FILM]]") }
let (width, height, screenWidth, screenHeight) = (numbers[0], numbers[1], numbers[2], numbers[3])
let startBits = (numbers.count > 4 ? min(max(numbers[4], 1), 50) : 12) * 1_000_000
let timed = CommandLine.arguments.last == "timed"
let playBits = (numbers.count > 5 ? min(max(numbers[5], 1), 50) : 5) * 1_000_000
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
  /// When that was on the screen, in seconds of the host's clock. macOS hands pictures
  /// over late and in bunches when the Mac is busy, so our own time is no measure.
  var latestAt = 0.0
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
  /// When the last changes came: many in a row are a video or a scroll.
  var changes: [Double] = []
  /// How long nothing must change before the same picture is sent again. A video has
  /// 24 to 30 pictures a second: after 25 ms a copy went between every two, and the
  /// next one waited for the encoder.
  /// Since when changes have followed each other, and whether that is a film by now:
  /// it gets fewer bits, as it would fill the line for as long as it plays.
  var playsSince = 0.0, plays = false
  var rest: Double { changes.count == 6 && changes[5] - changes[0] < 0.6 ? 0.15 : 0.025 }

  /// How many frames may be on their way: enough to fill the line, few enough
  /// to stay new.
  var room: Int { min(12, max(3, Int((quickest * 60).rounded(.up)) + 2)) }

  func start() async throws {
    onMain { looked = true }
    var content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    // A sleeping screen is none: it was just woken, which takes a moment.
    for _ in 0..<20 where content.displays.isEmpty {
      onMain { looked = false }
      try await Task.sleep(nanoseconds: 250_000_000)
      onMain { looked = true }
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
    latestAt = (a[.displayTime] as? UInt64).map { CMClockMakeHostTimeFromSystemUnits($0).seconds } ?? CMClockGetTime(CMClockGetHostTimeClock()).seconds
    fresh = true
    let now = seconds()
    changes.append(now)
    if changes.count > 6 { changes.removeFirst() }
    if rest < 0.1 { playsSince = now }
    if (now - playsSince > 3) != plays {
      plays.toggle()
      budget()
    }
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
    let now = isLocked() || CGDisplayIsAsleep(CGMainDisplayID()) != 0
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
    let n = !sharpening ? (plays ? min(bits, playBits) : bits) : bits == startBits ? bits * 5 / 2 : bits * 6 / 5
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
    // The same picture again is of now.
    let at = Int((still ? t.seconds : latestAt) * 1000)
    let props = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let rc = VTCompressionSessionEncodeFrame(encoder, imageBuffer: px, presentationTimeStamp: t, duration: .invalid, frameProperties: props, infoFlagsOut: nil) { rc, _, sample in
      guard rc == 0, let sample, let frame = annexB(sample) else {
        // The encoder left this one out: nobody will answer for it.
        self.q.async { if !self.waiting.isEmpty { self.waiting.removeLast() } }
        return
      }
      self.q.async { if still, mine == self.turn { self.small = frame.1.count < 12_000 ? self.small + 1 : 0 } }
      self.out.async { put(frame, at) }
    }
    if rc != 0 { stop(6, "the encoder failed (\(rc))") }
    // After the last change, the same picture some more: each time sharper. Right
    // after a big one the frames can be small as the budget is spent, so for a
    // while that is no sign of a picture that has no more to gain.
    q.asyncAfter(deadline: .now() + (still ? 0.025 : rest)) {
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

func put(_ frame: (Bool, Data), _ at: Int? = nil) {
  let time = timed ? at.map { [UInt8($0 >> 16 & 255), UInt8($0 >> 8 & 255), UInt8($0 & 255)] } : nil
  let n = UInt32(frame.1.count + (time?.count ?? 0))
  var d = Data([UInt8(n >> 24), UInt8(n >> 16 & 255), UInt8(n >> 8 & 255), UInt8(n & 255), (frame.0 ? 1 : 0) + (time == nil ? 0 : 2)])
  if let time { d.append(contentsOf: time) }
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
keepAwake()
let screen = Screen()
/// Whether macOS has been asked for the screens (on the main thread). A change
/// after that ends this: a capture of the old display gives a frame and no more,
/// and the mode still reads as the old one.
var looked = false
func onMain(_ f: () -> Void) { DispatchQueue.main.sync(execute: f) }
CGDisplayRegisterReconfigurationCallback({ _, flags, _ in
  // Waking the screen comes here too, before there is one.
  if !flags.contains(.beginConfigurationFlag), looked { stop(4, "the screens changed") }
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
