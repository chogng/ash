// Run with swift -O on macOS 14 or later. Only the window created here can be captured.
import AppKit
import Metal
import QuartzCore
import ScreenCaptureKit

enum ProbeError: Error {
    case windowUnavailable, invalidFrameRange, missingMarkers, invalidMarkers, missingPresentationCallbacks
}

// Callbacks on different queues can arrive out of order. Use the frame IDs in
// the pixels to correlate presentation and capture without relying on timing.
final class Measurements: NSObject, SCStreamOutput, @unchecked Sendable {
    private let lock = NSLock()
    private var presentations: [Int: Double] = [:]
    private var gpuEnd: [Int: Double] = [:]
    private var samples: [Int] = []
    private var invalid = 0

    func presented(_ id: Int, at time: Double) {
        lock.withLock { presentations[id] = time }
    }

    func finished(_ id: Int, at time: Double) {
        lock.withLock { gpuEnd[id] = time }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first,
              info[.status] as? Int == SCFrameStatus.complete.rawValue,
              let buffer = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
              CVPixelBufferGetWidth(buffer) == 1920, CVPixelBufferGetHeight(buffer) == 1080,
              CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let y = CVPixelBufferGetBaseAddressOfPlane(buffer, 0) else { return }
        let row = y.advanced(by: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0) * 540)
            .assumingMemoryBound(to: UInt8.self)
        var code = 0
        for bit in 0..<24 where row[8 + 16 * bit] > 125 { code |= 1 << bit }
        lock.withLock {
            if code >> 16 == 0xa5 { samples.append(code & 0xffff) } else { invalid += 1 }
        }
    }

    func report(_ range: Range<Int>, seconds: Double, targets: [Int: Double], capturing: Bool) throws {
        lock.lock()
        defer { lock.unlock() }
        let shown = Set(range.filter { (presentations[$0] ?? 0) > 0 })
        let dropped = range.filter { presentations[$0] == 0 }
        let early = dropped.filter { id in
            guard let end = gpuEnd[id], end > 0, let target = targets[id] else { return false }
            return end < target - 0.001
        }
        func fps(_ count: Int) -> String { String(format: "%.2f", Double(count) / seconds) }
        print(capturing ? "Capturing" : "Before capture",
              "submitted/s=\(fps(range.count)) presented/s=\(fps(shown.count))",
              "dropped=\(dropped.count) unresolved=\(range.count - shown.count - dropped.count)")
        let times = shown.compactMap { presentations[$0] }.sorted()
        let gaps = zip(times, times.dropFirst()).map { ($1 - $0) * 1000 }.sorted()
        if !gaps.isEmpty { print(String(format: "Median presentation interval %.3f ms", gaps[gaps.count / 2])) }
        if !targets.isEmpty { print("GPU finished ≥1 ms early on \(early.count) dropped frames") }
        if capturing {
            let received = samples.filter { range.contains($0) }
            let ids = Set(received)
            let skips = zip(received, received.dropFirst()).filter { $1 - $0 == 2 }.count
            print("Unique captured/s=\(fps(ids.count)) repeats=\(received.count - ids.count)",
                  "steps of two=\(skips)/\(max(received.count - 1, 0)) invalid markers=\(invalid)")
            print("Presented and captured=\(shown.intersection(ids).count)",
                  "presented only=\(shown.subtracting(ids).count) captured only=\(ids.subtracting(shown).count)")
            guard invalid == 0 else { throw ProbeError.invalidMarkers }
            guard !ids.isEmpty else { throw ProbeError.missingMarkers }
        }
        guard shown.count + dropped.count == range.count else { throw ProbeError.missingPresentationCallbacks }
    }
}

// Encode a 16-bit ID and a fixed sync byte, least significant bit first.
let shader = """
#include <metal_stdlib>
using namespace metal;
vertex float4 vertexMain(uint i [[vertex_id]]) {
    return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0, 1);
}
fragment half4 fragmentMain(float4 p [[position]], constant uint &id [[buffer(0)]]) {
    if (abs(p.y - 540) < 8 && p.x < 384) {
        half bit = ((0xa50000 | (id & 0xffff)) >> (uint(p.x) / 16)) & 1;
        return half4(bit, bit, bit, 1);
    }
    return abs(p.x - float((id * 7) % 1920)) < 25 ? half4(0.1, 0.6, 0.5, 1) : half4(0.12, 0.15, 0.2, 1);
}
"""

final class Renderer: NSObject, CAMetalDisplayLinkDelegate {
    let measurements = Measurements()
    let sourceOnly = CommandLine.arguments.contains("--source-only")
    let pipeline: MTLRenderPipelineState
    let queue: MTLCommandQueue
    var nextID = 0
    var targets: [Int: Double] = [:]

    init(device: MTLDevice) throws {
        let library = try device.makeLibrary(source: shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "vertexMain")
        descriptor.fragmentFunction = library.makeFunction(name: "fragmentMain")
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        queue = device.makeCommandQueue()!
    }

    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
        if !sourceOnly { targets[nextID] = update.targetPresentationTimestamp }
        draw(update.drawable)
    }

    func draw(_ drawable: CAMetalDrawable) {
        let id = nextID
        nextID += 1
        let command = queue.makeCommandBuffer()!
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].storeAction = .store
        let encoder = command.makeRenderCommandEncoder(descriptor: pass)!
        encoder.setRenderPipelineState(pipeline)
        var value = UInt32(truncatingIfNeeded: id)
        encoder.setFragmentBytes(&value, length: MemoryLayout<UInt32>.size, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        if !sourceOnly {
            command.addCompletedHandler { [measurements] in measurements.finished(id, at: $0.gpuEndTime) }
            drawable.addPresentedHandler { [measurements] in measurements.presented(id, at: $0.presentedTime) }
        }
        command.present(drawable)
        command.commit()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let device = MTLCreateSystemDefaultDevice()!
let renderer = try Renderer(device: device)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1920, height: 1080),
                      styleMask: .borderless, backing: .buffered, defer: false)
window.title = "Ash capture fixture 1920-\(ProcessInfo.processInfo.processIdentifier)"
window.hasShadow = false
window.ignoresMouseEvents = true
let layer = CAMetalLayer()
layer.device = device
let useTimer = CommandLine.arguments.contains("--timer")
layer.displaySyncEnabled = !CommandLine.arguments.contains("--no-vsync")
window.contentView!.layer = layer
window.contentView!.wantsLayer = true
layer.drawableSize = CGSize(width: 1920, height: 1080)
window.orderBack(nil)
let hz = window.screen!.maximumFramesPerSecond
let link = useTimer ? nil : CAMetalDisplayLink(metalLayer: layer)
let timer = DispatchSource.makeTimerSource(queue: .main)
if let link {
    let rate = Float(hz)
    link.preferredFrameRateRange = CAFrameRateRange(minimum: rate, maximum: rate, preferred: rate)
    link.delegate = renderer
    link.add(to: .main, forMode: .common)
} else {
    timer.schedule(deadline: .now(), repeating: 1.0 / Double(hz), leeway: .microseconds(10))
    timer.setEventHandler {
        if let drawable = layer.nextDrawable() { renderer.draw(drawable) }
    }
    timer.resume()
}
print("Display max=\(hz) Hz timer=\(useTimer) vsync=\(layer.displaySyncEnabled)")
print("export ASH_TEST_CALL_SCREEN_WINDOW='\(window.title)'")
fflush(stdout)

@MainActor func measure(capturing: Bool) async throws {
    try await Task.sleep(for: .seconds(1))
    let start = CACurrentMediaTime()
    let first = renderer.nextID
    try await Task.sleep(for: .seconds(capturing ? 5 : 3))
    let elapsed = CACurrentMediaTime() - start
    let last = renderer.nextID
    // Let both callbacks drain, then compare exactly the same submitted IDs.
    try await Task.sleep(for: .milliseconds(300))
    guard last > first, last < 65536 else { throw ProbeError.invalidFrameRange }
    try renderer.measurements.report(first..<last, seconds: elapsed, targets: renderer.targets, capturing: capturing)
}

@MainActor func run() async throws {
    try await measure(capturing: false)
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    guard let ownWindow = content.windows.first(where: {
        $0.windowID == CGWindowID(window.windowNumber) &&
        $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier
    }) else { throw ProbeError.windowUnavailable }
    let config = SCStreamConfiguration()
    config.width = 1920
    config.height = 1080
    config.minimumFrameInterval = .zero
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    config.queueDepth = 4
    config.showsCursor = false
    let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: ownWindow),
                          configuration: config, delegate: nil)
    try stream.addStreamOutput(renderer.measurements, type: .screen,
                               sampleHandlerQueue: DispatchQueue(label: "capture", qos: .userInteractive))
    try await stream.startCapture()
    do {
        try await measure(capturing: true)
    } catch {
        try? await stream.stopCapture()
        throw error
    }
    try await stream.stopCapture()
}

if !renderer.sourceOnly {
    Task { @MainActor in
        do {
            try await run()
            exit(0)
        } catch {
            print("Frame pacing probe failed: \(error)")
            exit(1)
        }
    }
}
app.run()
