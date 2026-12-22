// ScreenCaptureKit window-only screenshot host (macOS 14+).
// stdin JSON lines: {window_id: UInt32}; stdout: uint32-le header length,
// JSON header, then exactly payload_bytes of tightly packed BGRA pixels.
// It captures nothing until explicitly sent a request. No files are written.
import Foundation
import CoreGraphics
import ScreenCaptureKit
import ImageIO
import CoreMedia
import CoreVideo

func writeReply(_ header: [String: Any], _ pixels: Data = Data()) throws {
    let bytes = try JSONSerialization.data(withJSONObject: header, options: [.sortedKeys])
    var length = UInt32(bytes.count).littleEndian
    let prefix = withUnsafeBytes(of: &length) { Data($0) }
    try FileHandle.standardOutput.write(contentsOf: prefix)
    try FileHandle.standardOutput.write(contentsOf: bytes)
    if !pixels.isEmpty { try FileHandle.standardOutput.write(contentsOf: pixels) }
}

func convertBGRA(_ image: CGImage) throws -> Data {
    let width = image.width, height = image.height
    guard width > 0, height > 0, width <= 16384, height <= 16384, width * height <= 32_000_000 else {
        throw NSError(domain: "GenshinOverlayCapture", code: 3, userInfo: [NSLocalizedDescriptionKey: "capture_size_invalid"])
    }
    var pixels = Data(count: width * height * 4)
    let rendered = pixels.withUnsafeMutableBytes { raw -> Bool in
        guard let context = CGContext(data: raw.baseAddress, width: width, height: height,
                                      bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue) else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard rendered else { throw NSError(domain: "GenshinOverlayCapture", code: 4, userInfo: [NSLocalizedDescriptionKey: "pixel_conversion_failed"]) }
    return pixels
}

@MainActor
func initializeCaptureContext() -> Bool {
    // Bare command-line helpers do not necessarily have a CGS connection yet.
    // Bootstrap it before SCContentFilter's display geometry queries.
    return CGMainDisplayID() != kCGNullDirectDisplay
}

@available(macOS 14.0, *)
@MainActor
func captureWindow(_ id: CGWindowID) async throws -> ([String: Any], Data) {
    // Check instead of requesting permission from an unattended helper.
    guard CGPreflightScreenCaptureAccess() else {
        throw NSError(domain: "GenshinOverlayCapture", code: 1, userInfo: [NSLocalizedDescriptionKey: "screen_recording_permission_required"])
    }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: { $0.windowID == id }) else {
        throw NSError(domain: "GenshinOverlayCapture", code: 2, userInfo: [NSLocalizedDescriptionKey: "selected_window_unavailable"])
    }
    let image = try await windowImage(window, maxWidth: 1920, maxHeight: 16384)
    let width = image.width, height = image.height
    let pixels = try convertBGRA(image)
    return (["ok": true, "width": width, "height": height, "format": "BGRA", "payload_bytes": pixels.count,
             "window_id": id, "frame": ["x": window.frame.origin.x, "y": window.frame.origin.y,
                                         "width": window.frame.width, "height": window.frame.height]], pixels)
}

@available(macOS 14.0, *)
@MainActor
func windowImage(_ window: SCWindow, maxWidth: CGFloat, maxHeight: CGFloat) async throws -> CGImage {
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let scale = max(1, CGFloat(filter.pointPixelScale))
    let reduction = min(1, maxWidth / max(1, window.frame.width * scale), maxHeight / max(1, window.frame.height * scale))
    let config = SCStreamConfiguration()
    // The CV query is <=1280px wide. A bounded 1920px capture preserves UI
    // detail while avoiding a 4K BGRA pipe copy every frame. Python reports the
    // actual per-axis raster/DIP ratio; projection never assumes native Retina2.
    config.width = max(1, Int((window.frame.width * scale * reduction).rounded()))
    config.height = max(1, Int((window.frame.height * scale * reduction).rounded()))
    guard config.width * config.height <= 32_000_000 else {
        throw NSError(domain: "GenshinOverlayCapture", code: 3, userInfo: [NSLocalizedDescriptionKey: "capture_size_invalid"])
    }
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
}

// One retained pixel buffer: slow CV consumers always receive the newest frame.
// No unbounded capture queue and no pixel conversion on the sample callback.
@available(macOS 14.0, *)
final class LatestStreamFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var latest: (CVPixelBuffer, UInt64, TimeInterval)?
    private var sequence: UInt64 = 0
    private var failure: String?
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, CMSampleBufferIsValid(sampleBuffer),
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int else { return }
        publish(CMSampleBufferGetImageBuffer(sampleBuffer),status:status)
    }
    func publish(_ buffer:CVPixelBuffer?, status:Int) {
        lock.lock(); defer {lock.unlock()}
        if status == SCFrameStatus.complete.rawValue, let buffer {
            sequence += 1;latest=(buffer,sequence,ProcessInfo.processInfo.systemUptime)
        } else if status == SCFrameStatus.idle.rawValue, let previous=latest {
            // An idle sample confirms unchanged pixels; it is not a stalled stream.
            sequence += 1;latest=(previous.0,sequence,ProcessInfo.processInfo.systemUptime)
        }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock(); failure = error.localizedDescription; lock.unlock()
    }
    func take(after: UInt64) throws -> (CVPixelBuffer, UInt64, TimeInterval)? {
        lock.lock(); defer { lock.unlock() }
        if let failure { throw NSError(domain:"GenshinOverlayCapture",code:10,userInfo:[NSLocalizedDescriptionKey:failure]) }
        guard let item = latest, item.1 > after else { return nil }
        return item
    }
}

@available(macOS 14.0, *)
@MainActor
final class WindowStreamHost {
    private var stream: SCStream?
    private var output: LatestStreamFrame?
    private var windowID: CGWindowID = 0
    private var geometry = CGRect.zero
    private var lastSequence: UInt64 = 0
    private var minimumFrameIntervalMs: Double = 50
    func stop() async {
        if let stream { try? await stream.stopCapture() }
        stream=nil; output=nil; windowID=0;lastSequence=0
    }
    func grab(_ id: CGWindowID, requested: CGRect?, minFrameIntervalMs: Double? = nil) async throws -> ([String:Any],Data) {
        guard CGPreflightScreenCaptureAccess() else {
            throw NSError(domain:"GenshinOverlayCapture",code:1,userInfo:[NSLocalizedDescriptionKey:"screen_recording_permission_required"])
        }
        let resized = requested.map { $0.size != geometry.size } ?? false
        // 고정 60fps가 아니라 엔진의 여러 인식 경로 중 가장 빠른 캡처 주기를 따른다.
        let requestedInterval = minFrameIntervalMs.flatMap { $0.isFinite && $0 > 0 ? max(1.0, $0) : nil } ?? minimumFrameIntervalMs
        let intervalChanged = abs(requestedInterval - minimumFrameIntervalMs) > 0.05
        if stream == nil || id != windowID || resized || intervalChanged {
            await stop()
            let content = try await SCShareableContent.excludingDesktopWindows(false,onScreenWindowsOnly:true)
            guard let window=content.windows.first(where:{$0.windowID==id}) else {
                throw NSError(domain:"GenshinOverlayCapture",code:2,userInfo:[NSLocalizedDescriptionKey:"selected_window_unavailable"])
            }
            let filter=SCContentFilter(desktopIndependentWindow:window)
            let config=SCStreamConfiguration()
            let scale=max(1,CGFloat(filter.pointPixelScale))
            let reduction=min(1,1920/max(1,window.frame.width*scale))
            config.width=max(1,Int((window.frame.width*scale*reduction).rounded()))
            config.height=max(1,Int((window.frame.height*scale*reduction).rounded()))
            guard config.width*config.height<=32_000_000 else { throw NSError(domain:"GenshinOverlayCapture",code:3,userInfo:[NSLocalizedDescriptionKey:"capture_size_invalid"]) }
            minimumFrameIntervalMs=requestedInterval
            config.minimumFrameInterval=CMTime(seconds:requestedInterval/1000.0,preferredTimescale:600_000)
            config.queueDepth=3
            config.pixelFormat=kCVPixelFormatType_32BGRA
            config.showsCursor=false;config.ignoreShadowsSingleWindow=true
            let output=LatestStreamFrame()
            let stream=SCStream(filter:filter,configuration:config,delegate:output)
            try stream.addStreamOutput(output,type:.screen,sampleHandlerQueue:DispatchQueue(label:"genshinoverlay.capture.latest"))
            try await stream.startCapture()
            self.output=output;self.stream=stream;windowID=id;geometry=window.frame;lastSequence=0
        }
        if let requested {geometry=requested}
        let deadline=ProcessInfo.processInfo.systemUptime+2
        while ProcessInfo.processInfo.systemUptime<deadline {
            if let item=try output?.take(after:lastSequence), ProcessInfo.processInfo.systemUptime-item.2<0.25 {
                lastSequence=item.1
                let buffer=item.0
                CVPixelBufferLockBaseAddress(buffer,.readOnly)
                defer { CVPixelBufferUnlockBaseAddress(buffer,.readOnly) }
                let width=CVPixelBufferGetWidth(buffer),height=CVPixelBufferGetHeight(buffer)
                let stride=CVPixelBufferGetBytesPerRow(buffer)
                guard let source=CVPixelBufferGetBaseAddress(buffer),width>0,height>0,width*height<=32_000_000 else {
                    throw NSError(domain:"GenshinOverlayCapture",code:4,userInfo:[NSLocalizedDescriptionKey:"invalid_stream_buffer"])
                }
                var pixels=Data(count:width*height*4)
                pixels.withUnsafeMutableBytes { (target:UnsafeMutableRawBufferPointer) in
                    for y in 0..<height { memcpy(target.baseAddress!.advanced(by:y*width*4),source.advanced(by:y*stride),width*4) }
                }
                return (["ok":true,"width":width,"height":height,"format":"BGRA","payload_bytes":pixels.count,"window_id":id,
                         "backend":"SCStream","sequence":item.1,"captured_at":Date().timeIntervalSince1970*1000-(ProcessInfo.processInfo.systemUptime-item.2)*1000,
                         "frame":["x":geometry.origin.x,"y":geometry.origin.y,"width":geometry.width,"height":geometry.height]],pixels)
            }
            try await Task.sleep(nanoseconds:2_000_000)
        }
        await stop()
        throw NSError(domain:"GenshinOverlayCapture",code:11,userInfo:[NSLocalizedDescriptionKey:"stream_frame_timeout"])
    }
}

func isFlatBGRA(_ pixels: Data, width: Int = 0, height: Int = 0) -> Bool {
    guard pixels.count >= 4 else { return true }
    var hist = [[Int]](repeating: [Int](repeating: 0, count: 256), count: 3)
    var samples = 0
    func sample(_ offset: Int) {
        guard offset >= 0, offset + 3 < pixels.count else { return }
        for channel in 0..<3 { hist[channel][Int(pixels[offset + channel])] += 1 }
        samples += 1
    }
    if width > 0, height > 0, width * height * 4 == pixels.count {
        // Ignore window borders/titlebar pixels; a single dark edge must not
        // make an otherwise blank Wine backing surface look like a valid frame.
        for y in stride(from: height / 20, to: height - height / 20, by: max(1, height / 36)) {
            for x in stride(from: width / 20, to: width - width / 20, by: max(1, width / 64)) { sample((y * width + x) * 4) }
        }
    } else {
        for offset in stride(from: 0, to: pixels.count - 3, by: max(1, pixels.count / (4 * 2048)) * 4) { sample(offset) }
    }
    guard samples > 0 else { return true }
    return hist.allSatisfy { channel in
        let peak = channel.indices.max(by: { channel[$0] < channel[$1] }) ?? 0
        let near = channel[max(0, peak - 2)...min(255, peak + 2)].reduce(0, +)
        return Double(near) / Double(samples) >= 0.98
    }
}

func jpegData(_ image: CGImage) throws -> Data {
    let data = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else {
        throw NSError(domain: "GenshinOverlayCapture", code: 7, userInfo: [NSLocalizedDescriptionKey: "jpeg_encoder_failed"])
    }
    CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.65] as CFDictionary)
    guard CGImageDestinationFinalize(target) else {
        throw NSError(domain: "GenshinOverlayCapture", code: 7, userInfo: [NSLocalizedDescriptionKey: "jpeg_encoder_failed"])
    }
    return data as Data
}

@available(macOS 14.0, *)
@MainActor
func thumbnailBatch(_ requested: [[String: Any]]) async throws -> [[String: Any]] {
    guard CGPreflightScreenCaptureAccess() else {
        throw NSError(domain: "GenshinOverlayCapture", code: 1, userInfo: [NSLocalizedDescriptionKey: "screen_recording_permission_required"])
    }
    // CoreGraphics lists offscreen Wine/Space windows as well. Use the same ID
    // domain directly, including offscreen shareable windows, without title matching.
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    var results: [[String: Any]] = []
    for request in requested.prefix(100) {
        let idText = request["window_id"] as? String ?? ""
        let pid = (request["pid"] as? NSNumber)?.int32Value ?? 0
        var row: [String: Any] = ["window_id": idText, "pid": pid]
        do {
            guard let id = UInt32(idText), id > 0, pid > 0 else {
                throw NSError(domain: "GenshinOverlayCapture", code: 5, userInfo: [NSLocalizedDescriptionKey: "invalid_window_identity"])
            }
            guard let window = content.windows.first(where: { $0.windowID == id }) else {
                throw NSError(domain: "GenshinOverlayCapture", code: 2, userInfo: [NSLocalizedDescriptionKey: "window_not_shareable: ScreenCaptureKit 전체 목록에도 해당 창 ID가 없습니다"])
            }
            var ownerPID = window.owningApplication?.processID
            if ownerPID == nil {
                // Unbundled processes (including Wine helpers) may lack an SC
                // application object. Verify their PID from the exact CG window.
                let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
                ownerPID = (info?.first?[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
            }
            guard ownerPID == pid else {
                throw NSError(domain: "GenshinOverlayCapture", code: 8, userInfo: [NSLocalizedDescriptionKey: "window_pid_changed: 창 소유 프로세스가 변경되었습니다"])
            }
            let image = try await windowImage(window, maxWidth: 320, maxHeight: 180)
            if isFlatBGRA(try convertBGRA(image), width: image.width, height: image.height) {
                throw NSError(domain: "GenshinOverlayCapture", code: 10, userInfo: [NSLocalizedDescriptionKey: "blank_frame: 게임이 화면 밖이거나 비활성/로딩 상태여서 단색 프레임이 반환되었습니다"])
            }
            let jpeg = try jpegData(image)
            guard jpeg.count <= 200000 else {
                throw NSError(domain: "GenshinOverlayCapture", code: 7, userInfo: [NSLocalizedDescriptionKey: "thumbnail_too_large"])
            }
            row["image"] = "data:image/jpeg;base64," + jpeg.base64EncodedString()
            row["capturedAt"] = Int64(Date().timeIntervalSince1970 * 1000)
            row["reason"] = NSNull()
        } catch {
            row["image"] = NSNull(); row["capturedAt"] = 0; row["reason"] = error.localizedDescription
        }
        results.append(row)
    }
    return results
}

@main
struct CaptureHost {
    @MainActor
    static func main() async {
        if CommandLine.arguments.contains("--selftest") {
            // Construct a tiny colored image in memory. Never call ScreenCaptureKit.
            do {
                let original = Data([0, 0, 255, 255, 0, 255, 0, 255,
                                     255, 0, 0, 255, 255, 255, 255, 255])
                let provider = CGDataProvider(data: original as CFData)!
                let image = CGImage(width: 2, height: 2, bitsPerComponent: 8, bitsPerPixel: 32,
                                    bytesPerRow: 8, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGBitmapInfo(rawValue: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue),
                                    provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
                guard isFlatBGRA(Data(repeating: 0, count: 16)), isFlatBGRA(Data(repeating: 255, count: 16)), !isFlatBGRA(original) else {
                    throw NSError(domain: "selftest", code: 10)
                }
                let converted = try convertBGRA(image)
                guard converted == original else { throw NSError(domain: "GenshinOverlayCapture", code: 6, userInfo: [NSLocalizedDescriptionKey: "BGRA orientation mismatch"]) }
                let jpeg = try jpegData(image)
                guard jpeg.count > 2, jpeg[0] == 0xff, jpeg[1] == 0xd8 else { throw NSError(domain: "selftest", code: 7) }
                try writeReply(["ok": true, "selftest": "BGRA orientation and channels", "payload_bytes": 0])
            } catch {
                try? writeReply(["ok": false, "error": error.localizedDescription, "payload_bytes": 0])
            }
            return
        }
        if CommandLine.arguments.contains("--selftest-stream") {
            if #available(macOS 14.0, *) {
                do {
                    let slot=LatestStreamFrame()
                    var first:CVPixelBuffer?,second:CVPixelBuffer?
                    guard CVPixelBufferCreate(nil,2,2,kCVPixelFormatType_32BGRA,nil,&first)==kCVReturnSuccess,
                          CVPixelBufferCreate(nil,2,2,kCVPixelFormatType_32BGRA,nil,&second)==kCVReturnSuccess else {throw NSError(domain:"selftest",code:1)}
                    for _ in 0..<1000 {slot.publish(first,status:SCFrameStatus.complete.rawValue)}
                    slot.publish(second,status:SCFrameStatus.complete.rawValue)
                    let current=try slot.take(after:0)
                    guard current?.1==1001,current?.0===second,try slot.take(after:1001)==nil else {throw NSError(domain:"selftest",code:2)}
                    slot.publish(nil,status:SCFrameStatus.idle.rawValue)
                    guard try slot.take(after:1001)?.1==1002 else {throw NSError(domain:"selftest",code:3)}
                    try writeReply(["ok":true,"selftest":"latest stream frame and idle reuse","capture_calls":0,"payload_bytes":0])
                } catch {try? writeReply(["ok":false,"error":error.localizedDescription,"payload_bytes":0])}
            }
            return
        }
        if CommandLine.arguments.contains("--selftest-context") {
            // Queries only display metadata; no window list or screen pixels.
            guard initializeCaptureContext() else { return }
            var count: UInt32 = 0
            let result = CGGetDisplaysWithRect(CGRect(x: 0, y: 0, width: 1, height: 1), 0, nil, &count)
            let data = try? JSONSerialization.data(withJSONObject: ["ok": result == .success, "selftest": "WindowServer context only", "capture_calls": 0])
            if let data { try? FileHandle.standardOutput.write(contentsOf: data) }
            return
        }
        if ProcessInfo.processInfo.environment["GENSHIN_OVERLAY_GUARD_NOCAPTURE"] == "1" {
            try? writeReply(["ok": false, "error": "fixture_guard", "payload_bytes": 0])
            return
        }
        guard initializeCaptureContext() else {
            let failure: [String: Any] = ["ok": false, "error": "windowserver_context_unavailable", "payload_bytes": 0]
            if CommandLine.arguments.contains("--thumbnails") {
                if let data = try? JSONSerialization.data(withJSONObject: failure) { try? FileHandle.standardOutput.write(contentsOf: data) }
            } else { try? writeReply(failure) }
            return
        }
        if CommandLine.arguments.contains("--thumbnails") {
            do {
                guard let line = readLine(), line.utf8.count <= 32768,
                      let data = line.data(using: .utf8),
                      let request = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let windows = request["windows"] as? [[String: Any]], windows.count <= 100 else {
                    throw NSError(domain: "GenshinOverlayCapture", code: 5, userInfo: [NSLocalizedDescriptionKey: "invalid_thumbnail_request"])
                }
                guard #available(macOS 14.0, *) else {
                    throw NSError(domain: "GenshinOverlayCapture", code: 9, userInfo: [NSLocalizedDescriptionKey: "macOS 14 이상이 필요합니다"])
                }
                let results = try await thumbnailBatch(windows)
                let output = try JSONSerialization.data(withJSONObject: ["ok": true, "windows": results])
                try FileHandle.standardOutput.write(contentsOf: output)
            } catch {
                let output = try? JSONSerialization.data(withJSONObject: ["ok": false, "error": error.localizedDescription])
                if let output { try? FileHandle.standardOutput.write(contentsOf: output) }
            }
            return
        }
        let streamHost: Any?
        if #available(macOS 14.0, *) { streamHost=WindowStreamHost() } else { streamHost=nil }
        while let line = readLine() {
            do {
                guard line.utf8.count <= 4096, let data = line.data(using: .utf8),
                      let request = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let value = request["window_id"] as? NSNumber,
                      value.uint64Value > 0, value.uint64Value <= UInt32.max else {
                    throw NSError(domain: "GenshinOverlayCapture", code: 5, userInfo: [NSLocalizedDescriptionKey: "invalid_request"])
                }
                if #available(macOS 14.0, *) {
                    let (header, pixels): ([String:Any],Data)
                    if request["mode"] as? String == "screenshot" {
                        await (streamHost as? WindowStreamHost)?.stop()
                        (header,pixels)=try await captureWindow(CGWindowID(value.uint32Value))
                    } else {
                        var rect: CGRect?=nil
                        if let r=request["frame"] as? [String:Double],let x=r["x"],let y=r["y"],let w=r["width"],let h=r["height"],w>0,h>0 {rect=CGRect(x:x,y:y,width:w,height:h)}
                        var intervalMs: Double?=nil
                        if let ms=(request["min_frame_interval_ms"] as? NSNumber)?.doubleValue, ms.isFinite, ms>0 { intervalMs=ms }
                        (header,pixels)=try await (streamHost as! WindowStreamHost).grab(CGWindowID(value.uint32Value),requested:rect,minFrameIntervalMs:intervalMs)
                    }
                    try writeReply(header, pixels)
                } else {
                    try writeReply(["ok": false, "error": "ScreenCaptureKit screenshots require macOS 14+", "payload_bytes": 0])
                }
            } catch {
                do { try writeReply(["ok": false, "error": error.localizedDescription, "payload_bytes": 0]) }
                catch { return }  // owner closed pipe: never keep capturing
            }
        }
    }
}
