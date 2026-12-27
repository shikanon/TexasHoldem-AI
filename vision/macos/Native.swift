import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreImage
import ImageIO
import ScreenCaptureKit
import WebKit
import zlib

private final class TableWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

private func mono() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

// Pure image path, also used by offline tests with in-memory images.
struct NativeFrame {
    let png: Data
    let controls: ControlWitness?

    init(raw: CIImage, transform: FrameTransform, imageContext: CIContext, checkControls: Bool) throws {
        let surface = raw.extent.size
        guard raw.extent.origin == .zero, surface == transform.surface else { throw Refusal("surface_changed") }
        var crop = transform.cropPixels
        crop.origin.y = surface.height - crop.maxY
        let normalized = raw.cropped(to: crop)
            .transformed(by: CGAffineTransform(translationX: -crop.minX, y: -crop.minY))
            .transformed(by: CGAffineTransform(scaleX: 1/transform.ratio, y: 1/transform.ratio))
        guard normalized.extent.size == transform.layout.frame.size else { throw Refusal("capture_bounds") }
        let bottom = screenCSS.height - normalized.extent.height
        let image = normalized.transformed(by: CGAffineTransform(translationX: 0, y: bottom))
            .composited(over: CIImage(color: .black).cropped(to: CGRect(origin: .zero, size: screenCSS)))
        guard image.extent.size == screenCSS, let rgb = CGColorSpace(name: CGColorSpace.sRGB)
        else { throw Refusal("capture_encoding") }
        // Render once. Use the very same pixels for the independent Swift
        // control witness and the lossless frame sent to the observer.
        let width = Int(screenCSS.width), height = Int(screenCSS.height)
        let stride = width * 4
        var pixels = [UInt8](repeating: 0, count: height * stride)
        pixels.withUnsafeMutableBytes { storage in
            imageContext.render(image, toBitmap: storage.baseAddress!, rowBytes: stride,
                                bounds: image.extent, format: .RGBA8, colorSpace: rgb)
        }
        func color(_ x: Int, _ y: Int) -> Int {
            let offset = y * stride + x * 4
            return Int(pixels[offset]) * 65536 + Int(pixels[offset+1]) * 256 + Int(pixels[offset+2])
        }
        controls = checkControls ? ControlWitness(field: color(1100,573)) { color($0,779) } : nil
        // Unfiltered rows make decoding bounded and keep input frames fresh.
        var rows = Data(count: (stride+1) * height)
        rows.withUnsafeMutableBytes { out in
            pixels.withUnsafeBytes { src in
                for y in 0..<height {
                    memcpy(out.baseAddress! + y*(stride+1)+1, src.baseAddress! + y*stride, stride)
                }
            }
        }
        var length = compressBound(uLong(rows.count))
        var compressed = Data(count: Int(length))
        let result = compressed.withUnsafeMutableBytes { dest in
            rows.withUnsafeBytes { src in
                compress2(dest.bindMemory(to: UInt8.self).baseAddress, &length,
                          src.bindMemory(to: UInt8.self).baseAddress, uLong(src.count), Z_BEST_SPEED)
            }
        }
        guard result == Z_OK else { throw Refusal("capture_encoding") }
        compressed.count = Int(length)
        func be(_ v: Int) -> Data { withUnsafeBytes(of: UInt32(v).bigEndian) { Data($0) } }
        var packet = Data([137,80,78,71,13,10,26,10])
        func chunk(_ type: String, _ data: Data) {
            var bytes = Data(type.utf8)
            bytes.append(data)
            let checksum = bytes.withUnsafeBytes { crc32(0,$0.bindMemory(to: UInt8.self).baseAddress,uInt($0.count)) }
            packet.append(be(data.count))
            packet.append(bytes)
            packet.append(be(Int(checksum)))
        }
        chunk("IHDR",be(width)+be(height)+Data([8,6,0,0,0]))
        chunk("IDAT",compressed)
        chunk("IEND",Data())
        png = packet
    }
}

@available(macOS 15.2, *)
@MainActor
final class TrainingHost: NSObject, NSWindowDelegate, WKNavigationDelegate, SCContentSharingPickerObserver {
    private let target: RoomTarget
    private let picker: Bool
    private var lease: Lease
    private var window: TableWindow!
    private var browser: WKWebView!
    private var filter: SCContentFilter?
    private let imageContext = CIContext(options: [.cacheIntermediates: false])
    private var lastId = 0
    private var controls: ControlWitness?
    private var eventMonitor: Any?
    private var hotKey: EventHotKeyRef?
    private var closing = false
    private var ready = false
    private var initialLoad = true

    private var step: SingleStep?
    private init(target: RoomTarget, picker: Bool, input: Bool, step: SingleStep?) {
        self.step = step
        self.target = target
        self.picker = picker
        lease = Lease(canAct: input, now: mono())
    }

    static func run(target: RoomTarget, picker: Bool, input: Bool, step: SingleStep? = nil) throws {
        // Preflight only. System settings and permission prompts are not driven by this program.
        guard !(target.calibration && input) else { throw Refusal("calibration_read_only") }
        guard picker || CGPreflightScreenCaptureAccess() else { throw Refusal("capture_permission") }
        if input && (!AXIsProcessTrusted() || !CGPreflightPostEventAccess()) { throw Refusal("input_permission") }
        let app = NSApplication.shared
        guard app.activationPolicy() == .accessory || app.setActivationPolicy(.accessory) else {
            throw Refusal("activation_failed")
        }
        let host = TrainingHost(target: target, picker: picker, input: input, step: step)
        Task { @MainActor in
            do { try await host.open() } catch { host.shutdown((error as? Refusal)?.code ?? "launch_failed") }
        }
        withExtendedLifetime(host) { app.run() }
    }

    private var isFront: Bool {
        NSApp.isActive && NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid()
    }

    private func awaitFront(requireWindow: Bool) async throws {
        // Activation is asynchronous. Loading too soon can cause the local
        // Training page's blur/visibilitychange handler to revoke the session.
        for _ in 0..<100 {
            guard !closing else { throw Refusal("host_closed") }
            if isFront && (!requireWindow || (window.isVisible && window.isKeyWindow &&
                NSApp.keyWindow === window && window.occlusionState.contains(.visible))) { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        throw Refusal("activation_failed")
    }

    private func open() async throws {
        guard let screen = NSScreen.main else { throw Refusal("display_missing") }
        let viewport = try trainerViewport(screen.visibleFrame.size)
        #if !TRAINER_WINDOW_TEST
        if lease.canAct {
            NSApp.activate(ignoringOtherApps: true)
            try await awaitFront(requireWindow: false)
            let prompt = NSAlert()
            if let step {
                prompt.messageText = "允许在本地 Trainer 模拟桌执行一次\(step.label)？"
                prompt.informativeText = "仅限第一手首次行动。若识别到的合法动作与 AI 建议不符合此次授权，立即停止。按 Esc 或 Control + Option + Shift + K 急停。"
            } else {
                prompt.messageText = "允许操作本地 Trainer 合成训练桌？"
                prompt.informativeText = "仅限本进程专用窗口，最多 100 手，30 分钟，每笔不超过 600 训练筹码。按 Esc 或 Control + Option + Shift + K 急停。"
            }
            prompt.addButton(withTitle: "取消")
            prompt.addButton(withTitle: step == nil ? "仅授权这次训练" : "仅授权这一步")
            let accepted = prompt.runModal() == .alertSecondButtonReturn
            prompt.window.orderOut(nil)
            guard accepted, isFront else { throw Refusal("declined") }
            guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else { throw Refusal("input_permission") }
        }
        #endif
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        let rule = [
            ["trigger": ["url-filter": ".*"], "action": ["type": "block"]],
            ["trigger": ["url-filter": "^" + target.prefix.replacingOccurrences(of: ".", with: "\\.")],
             "action": ["type": "ignore-previous-rules"]]
        ]
        let policy = try JSONSerialization.data(withJSONObject: rule)
        // Allow only the dedicated capability prefix, even for subresources.
        let store = WKContentRuleListStore.default()!
        let identifier = UUID().uuidString
        let rules = try await store.compileContentRuleList(forIdentifier: identifier,
                                        encodedContentRuleList: String(decoding: policy, as: UTF8.self))
        guard let rules else { throw Refusal("web_policy") }
        config.userContentController.add(rules)
        try await store.removeContentRuleList(forIdentifier: identifier)
        let frame = CGRect(origin: CGPoint(x: floor(screen.visibleFrame.minX + min(8, (screen.visibleFrame.width - viewport.width)/2)),
                                           y: floor(screen.visibleFrame.midY - viewport.height/2)), size: viewport)
        window = TableWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isMovable = false
        window.acceptsMouseMovedEvents = true
        window.hasShadow = false
        window.colorSpace = .sRGB
        window.title = trainingTitle
        window.delegate = self
        browser = WKWebView(frame: CGRect(origin: .zero, size: viewport), configuration: config)
        browser.allowsMagnification = false
        browser.allowsBackForwardNavigationGestures = false
        browser.navigationDelegate = self
        window.contentView = browser
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        try installStop()
        try await awaitFront(requireWindow: true)
        try await Task.sleep(nanoseconds: 300_000_000)
        // Pick an empty host first. The training UI treats a loss of focus
        // (including opening the system picker over it) as permanent revocation.
        if picker {
            var cfg = SCContentSharingPickerConfiguration()
            cfg.allowedPickerModes = [.singleWindow]
            cfg.allowsChangingSelectedContent = false
            SCContentSharingPicker.shared.defaultConfiguration = cfg
            SCContentSharingPicker.shared.add(self)
            SCContentSharingPicker.shared.isActive = true
            SCContentSharingPicker.shared.present()
        } else {
            loadTrainingRoom()
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_800_000_000_000)
            self.shutdown("lease_expired")
        }
        Task { @MainActor in
            do {
                for try await line in FileHandle.standardInput.bytes.lines {
                    await self.process(line)
                }
            } catch {}
            self.shutdown(nil)
        }
    }

    private func loadTrainingRoom() {
        browser.load(URLRequest(url: target.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
    }

    private func installStop() throws {
        // Carbon registers one shortcut only, without a global keyboard listener.
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        guard InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            // The process owns no other registered shortcut.
            DispatchQueue.main.async { NSApp.terminate(nil) }
            return noErr
        }, 1, &spec, nil, nil) == noErr else { throw Refusal("stop_unavailable") }
        let id = EventHotKeyID(signature: 0x54484C42, id: 1)
        guard RegisterEventHotKey(UInt32(kVK_ANSI_K), UInt32(controlKey | optionKey | shiftKey),
                                  id, GetApplicationEventTarget(), 0, &hotKey) == noErr else { throw Refusal("stop_unavailable") }
        eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown,.keyUp,.leftMouseDown,.leftMouseUp,.rightMouseDown,
            .otherMouseDown,.scrollWheel,.leftMouseDragged,.mouseMoved,.flagsChanged]) { [weak self] event in
            guard let self else { return nil }
            if event.keyCodeIfKey == UInt16(kVK_Escape) || (self.ready && self.lease.canAct) {
                self.shutdown("user_intervened")
                return nil
            }
            return self.ready || event.window === self.window ? nil : event
        }
        guard eventMonitor != nil else { throw Refusal("stop_unavailable") }
    }

    private func shutdown(_ reason: String?) {
        guard !closing else { return }
        closing = true
        lease.stop()
        ready = false
        if let reason { jsonLine(["id": -1, "ok": false, "error": reason]) }
        if let eventMonitor { NSEvent.removeMonitor(eventMonitor); self.eventMonitor = nil }
        if let hotKey { UnregisterEventHotKey(hotKey); self.hotKey = nil }
        if picker { SCContentSharingPicker.shared.remove(self); SCContentSharingPicker.shared.isActive = false }
        window?.orderOut(nil)
        NSApp.terminate(nil)
    }

    func windowDidResignKey(_ notification: Notification) {
        if ready { shutdown("lost_focus") }
    }
    func windowWillClose(_ notification: Notification) { shutdown(nil) }
    func windowDidChangeScreen(_ notification: Notification) {
        if ready { shutdown("display_changed") }
    }
    func windowDidChangeBackingProperties(_ notification: Notification) {
        if ready { shutdown("display_changed") }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let safe = initialLoad && navigationAction.targetFrame?.isMainFrame == true &&
            navigationAction.request.httpMethod == "GET" && target.accepts(navigationAction.request.url)
        decisionHandler(safe ? .allow : .cancel)
        if !safe { shutdown("blocked_navigation") }
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        shutdown("redirect")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { shutdown("page_failed") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { shutdown("page_failed") }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { shutdown("renderer_closed") }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        initialLoad = false
        guard target.url.absoluteString == webView.url?.absoluteString, webView.title == trainingTitle
        else { shutdown("not_training_room"); return }
        if picker {
            guard filter != nil, isFront, window.isKeyWindow else { shutdown("window_missing"); return }
            ready = true
        } else {
            Task { @MainActor in
                do {
                    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                    guard let own = content.windows.first(where: {
                        $0.windowID == CGWindowID(self.window.windowNumber) && $0.owningApplication?.processID == getpid()
                    }) else { throw Refusal("window_missing") }
                    try await self.bind(SCContentFilter(desktopIndependentWindow: own))
                } catch { self.shutdown((error as? Refusal)?.code ?? "capture_failed") }
            }
        }
    }

    private func bind(_ selection: SCContentFilter) async throws {
        let windows = selection.includedWindows
        guard filter == nil, !ready, selection.style == .window, windows.count == 1,
              windows[0].windowID == CGWindowID(window.windowNumber),
              windows[0].owningApplication?.processID == getpid() else { throw Refusal("different_window") }
        filter = selection
        if picker {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            try await awaitFront(requireWindow: true)
            loadTrainingRoom()
        } else {
            // Never steal focus back after the room starts loading.
            guard isFront, window.isKeyWindow else { throw Refusal("lost_focus") }
            ready = true
        }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith selection: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor in
            do { try await self.bind(selection) } catch { self.shutdown((error as? Refusal)?.code ?? "different_window") }
        }
    }
    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor in self.shutdown("selection_cancelled") }
    }
    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
        Task { @MainActor in self.shutdown("selection_failed") }
    }

    // Fetch the window list at the moment of use. A single-window capture can
    // still return a perfectly good frame while another window covers the table.
    private func visible() throws -> VisibleWindow {
        guard let screen = window.screen, let display = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
              let top = NSScreen.screens.first?.frame.maxY, screen.visibleFrame.contains(window.frame),
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]] else { throw Refusal("unverified_window") }
        let frame = CGRect(x: window.frame.minX, y: top - window.frame.maxY, width: window.frame.width, height: window.frame.height)
        var matched = false
        var covered = false
        for row in windows {
            guard let number = row[kCGWindowNumber as String] as? NSNumber,
                  let bounds = row[kCGWindowBounds as String] as? [String: Any],
                  let area = CGRect(dictionaryRepresentation: bounds as CFDictionary)
            else { throw Refusal("incomplete_window_list") }
            if number.intValue == window.windowNumber {
                matched = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == getpid() && area == frame
                break
            }
            if area.intersects(frame) && (row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue != 0 {
                // Some macOS versions list the Dock's transparent full-display
                // tracking surface above regular windows. Exclude that one layer
                // only, then independently check WindowServer hit ownership.
                if (row[kCGWindowLayer as String] as? NSNumber)?.intValue == 20,
                   area == CGDisplayBounds(display.uint32Value),
                   let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                   NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.dock" { continue }
                if (row[kCGWindowLayer as String] as? NSNumber)?.int32Value == CGWindowLevelForKey(.cursorWindow),
                   row[kCGWindowOwnerName as String] as? String == "Window Server" { continue }
                covered = true
            }
        }
        guard matched, browser.bounds.size == frame.size, browser.pageZoom == 1,
              browser.magnification == 1, window.occlusionState.contains(.visible), window.isVisible, !window.isMiniaturized
        else { throw Refusal("unverified_bounds") }
        if covered { throw Refusal("covered") }
        guard NSWindow.windowNumber(at: CGPoint(x: window.frame.midX, y: window.frame.midY),
                                    belowWindowWithWindowNumber: 0) == window.windowNumber
        else { throw Refusal("obstructed_center") }
        if !isFront { throw Refusal("inactive") }
        if !window.isKeyWindow || NSApp.keyWindow !== window { throw Refusal("not_key") }
        if browser.title != trainingTitle { throw Refusal("wrong_title") }
        if browser.isLoading || browser.url?.absoluteString != target.url.absoluteString { throw Refusal("wrong_url") }
        return VisibleWindow(
            layout: Layout(windowID: CGWindowID(window.windowNumber), displayID: display.uint32Value,
                           frame: frame, scale: window.backingScaleFactor),
            isFrontApp: isFront,
            isKeyWindow: window.isKeyWindow && NSApp.keyWindow === window,
            sameTitle: browser.title == trainingTitle,
            sameURL: !browser.isLoading && browser.url?.absoluteString == target.url.absoluteString,
            trusted: lease.canAct && AXIsProcessTrusted(), capture: picker || CGPreflightScreenCaptureAccess(),
            post: lease.canAct && CGPreflightPostEventAccess(), covered: covered,
            popup: NSApp.modalWindow != nil || window.attachedSheet != nil || !(window.childWindows ?? []).isEmpty)
    }

    private func capture(_ id: Int, _ filter: SCContentFilter) async throws {
        let before = try visible()
        try lease.check(before, now: mono(), input: false)
        let cfg = SCStreamConfiguration()
        cfg.showsCursor = false
        cfg.capturesAudio = false
        cfg.colorSpaceName = CGColorSpace.sRGB
        cfg.ignoreShadowsSingleWindow = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.width = Int(screenCSS.width * before.layout.scale)
        cfg.height = Int(before.layout.frame.height * before.layout.scale)
        let captured = mono()
        let sample = try await SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: cfg)
        guard sample.isValid, CMSampleBufferDataIsReady(sample), let buffer = sample.imageBuffer,
              filter.contentRect == before.layout.frame, CGFloat(filter.pointPixelScale) == before.layout.scale else {
            throw Refusal("capture_metadata")
        }
        let surface = CGSize(width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))
        let transform: FrameTransform
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) {
            guard let items = attachments as? [[SCStreamFrameInfo: Any]], items.count == 1,
                  let info = items.first, let status = info[.status] as? NSNumber,
                  status.intValue == SCFrameStatus.complete.rawValue,
                  let content = info[.contentRect] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: content as CFDictionary),
                  let scale = info[.scaleFactor] as? NSNumber, let factor = info[.contentScale] as? NSNumber
            else { throw Refusal("capture_metadata") }
            transform = try FrameTransform(layout: before.layout, surface: surface, contentRect: rect,
                                           contentScale: factor.doubleValue, scaleFactor: scale.doubleValue)
        } else {
            // One-shot ScreenCaptureKit buffers may have no SCStream attachments.
            // Accept only the complete, shadow-free, native-resolution window.
            guard surface == CGSize(width: cfg.width, height: cfg.height) else { throw Refusal("unverified_scale") }
            transform = try FrameTransform(layout: before.layout, surface: surface,
                 contentRect: CGRect(origin: .zero, size: filter.contentRect.size),
                 contentScale: 1, scaleFactor: CGFloat(filter.pointPixelScale))
        }
        guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA else {
            throw Refusal("capture_pixel_format")
        }
        let result = try autoreleasepool {
            try NativeFrame(raw: CIImage(cvPixelBuffer: buffer), transform: transform,
                            imageContext: imageContext, checkControls: lease.canAct)
        }
        controls = result.controls
        let serial = try lease.register(transform, captured: captured, window: visible(), now: mono())
        jsonLine(["ok": true, "id": id, "width": 1440, "height": 900, "png": result.png.base64EncodedString(), "frame": serial])
    }

    private func validTarget(_ target: Target, state: VisibleWindow) throws -> CGPoint {
        guard mono() < target.validUntil else { throw Refusal("stale_frame") }
        let point = CGPoint(x: target.point.x - state.layout.frame.minX, y: state.layout.frame.maxY - target.point.y)
        guard NSWindow.windowNumber(at: window.convertPoint(toScreen: point),
                                    belowWindowWithWindowNumber: 0) == window.windowNumber,
              window.contentView === browser, let parent = browser.superview,
              let hit = parent.hitTest(parent.superview?.convert(point, from: nil) ?? point),
              hit === browser || hit.isDescendant(of: browser) else { throw Refusal("miss") }
        return point
    }

    // Events are delivered only to the AppKit window that owns the private
    // Trainer view. Never inject into the system or move the desktop cursor.
    private func click(_ target: Target, at p: CGPoint) throws {
        for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            guard let event = NSEvent.mouseEvent(with: kind, location: p, modifierFlags: [],
                timestamp: mono(), windowNumber: window.windowNumber, context: nil,
                eventNumber: 0, clickCount: 1, pressure: kind == .leftMouseDown ? 1 : 0),
                event.window === window, isFront, window.isKeyWindow, !closing,
                mono() < target.validUntil else { throw Refusal("event_creation") }
            window.sendEvent(event)
        }
        if target.role == .focusAmount {
            _ = browser.accessibilityHitTest(window.convertPoint(toScreen: p))
        }
    }

    nonisolated private static func verifyField(_ point: CGPoint) throws {
        // Accessibility is a negative gate. Never use it to source a poker value.
        let app = AXUIElementCreateApplication(getpid())
        AXUIElementSetMessagingTimeout(app, 0.025)
        var item: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &item)
        if result == .noValue { throw Refusal("ax_no_focused_item") }
        if result == .cannotComplete { throw Refusal("ax_unresponsive") }
        guard result == .success,
              let item, CFGetTypeID(item) == AXUIElementGetTypeID() else { throw Refusal("ax_focus_missing") }
        let focused = item as! AXUIElement
        AXUIElementSetMessagingTimeout(focused, 0.025)
        let keys = [kAXRoleAttribute, kAXPositionAttribute, kAXSizeAttribute] as CFArray
        var values: CFArray?
        var origin = CGPoint.zero, size = CGSize.zero
        guard AXUIElementCopyMultipleAttributeValues(focused, keys, .stopOnError, &values) == .success,
              let attrs = values as? [AnyObject], attrs.count == 3,
              (attrs[0] as? String) == kAXTextFieldRole as String,
              CFGetTypeID(attrs[1]) == AXValueGetTypeID(), CFGetTypeID(attrs[2]) == AXValueGetTypeID(),
              AXValueGetValue(attrs[1] as! AXValue, .cgPoint, &origin),
              AXValueGetValue(attrs[2] as! AXValue, .cgSize, &size),
              size.width <= 265, size.height <= 47, CGRect(origin: origin, size: size).contains(point)
        else { throw Refusal("field_unverified") }
    }

    private func fill(_ target: Target) throws {
        guard let view = window.firstResponder as? NSView,
              view === browser || view.isDescendant(of: browser) else { throw Refusal("focus_missing") }
        let digits: [UInt16] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
        view.selectAll(nil)
        for code in String(target.amount).utf16 {
            guard (48...57).contains(code) else { throw Refusal("invalid_digits") }
            let text = String(code-48)
            for kind in [NSEvent.EventType.keyDown, .keyUp] {
                guard let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [],
                      timestamp: mono(), windowNumber: window.windowNumber, context: nil,
                      characters: text, charactersIgnoringModifiers: text, isARepeat: false,
                      keyCode: digits[Int(code)-48]) else { throw Refusal("event_creation") }
                guard event.window === window else { throw Refusal("wrong_key_window") }
                guard window.firstResponder === view, isFront, window.isKeyWindow, !closing
                else { throw Refusal("lost_key_focus") }
                guard mono() < target.validUntil else { throw Refusal("stale_digit") }
                window.sendEvent(event)
            }
        }
    }

    private func process(_ line: String) async {
        var id = -1
        do {
            let req = try NativeRequest.parse(line)
            id = req.id
            if req.op == "stop" {
                jsonLine(["id": id, "ok": true]); shutdown(nil); return
            }
            guard req.id > lastId else { throw Refusal("replayed_request") }
            lastId = req.id
            guard ready, let filter else { throw Refusal("not_ready") }
            if req.op == "frame" {
                try await capture(id, filter)
            } else {
                // AX can message the host's own main thread. Query only the
                // focused role and geometry, never the value or page tree.
                if req.op == "fill" {
                    guard lease.canAct, controls?.roles.contains(.fill) == true,
                          let x = req.x, let y = req.y, CGPoint(x:x,y:y) == CGPoint(x:1230,y:573),
                          let top = NSScreen.screens.first?.frame.maxY else { throw Refusal("invalid_fill") }
                    let point = CGPoint(x: window.frame.minX+x, y: top-window.frame.maxY+y)
                    try await Task.detached { try Self.verifyField(point) }.value
                }
                // No suspension between the final visible-window check and delivery.
                let state = try visible()
                let target = try lease.consume(req, window: state, now: mono())
                try step?.allow(hand: req.hand, role: target.role, amount: target.amount)
                let local = try validTarget(target, state: state)
                guard controls?.roles.contains(target.role) == true else { throw Refusal("control_mismatch") }
                controls = nil
                if target.role == .fill {
                    try fill(target)
                } else {
                    try click(target, at: local)
                }
                jsonLine(["id": id, "ok": true])
            }
        } catch {
            let code = (error as? Refusal)?.code ?? "host_error"
            jsonLine(["id": id, "ok": false, "error": code])
            if code != "not_ready" && code != "read_only" { shutdown(nil) }
        }
    }
}

private extension NSEvent {
    var keyCodeIfKey: UInt16? { type == .keyDown ? keyCode : nil }
}
