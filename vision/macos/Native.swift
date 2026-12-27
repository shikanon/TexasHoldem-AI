import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreImage
import ImageIO
import ScreenCaptureKit
import WebKit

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
        let image = raw.cropped(to: crop)
            .transformed(by: CGAffineTransform(translationX: -crop.minX, y: -crop.minY))
            .transformed(by: CGAffineTransform(scaleX: 1/transform.ratio, y: 1/transform.ratio))
        guard image.extent.size == screenCSS, let rgb = CGColorSpace(name: CGColorSpace.sRGB),
              let data = imageContext.pngRepresentation(of: image, format: .RGBA8, colorSpace: rgb, options: [:])
        else { throw Refusal("capture_encoding") }
        png = data
        if checkControls {
            // Sample only the current training theme's button row. CI image
            // coordinates start in the lower-left; CSS starts in the upper-left.
            var row = [UInt8](repeating: 0, count: 1440 * 4)
            row.withUnsafeMutableBytes { storage in
                imageContext.render(image, toBitmap: storage.baseAddress!, rowBytes: 1440 * 4,
                                    bounds: CGRect(x: 0, y: 900-1-779, width: 1440, height: 1),
                                    format: .RGBA8, colorSpace: rgb)
            }
            var field = [UInt8](repeating: 0, count: 4)
            field.withUnsafeMutableBytes { storage in
                imageContext.render(image, toBitmap: storage.baseAddress!, rowBytes: 4,
                                    bounds: CGRect(x: 1100, y: 900-1-573, width: 1, height: 1),
                                    format: .RGBA8, colorSpace: rgb)
            }
            controls = ControlWitness(field: Int(field[0]) * 65536 + Int(field[1]) * 256 + Int(field[2])) { x in
                Int(row[4*x]) * 65536 + Int(row[4*x+1]) * 256 + Int(row[4*x+2])
            }
        } else { controls = nil }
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
    private let eventStamp = Int64.random(in: 1...Int64.max)
    private var closing = false
    private var ready = false
    private var initialLoad = true

    private init(target: RoomTarget, picker: Bool, input: Bool) {
        self.target = target
        self.picker = picker
        lease = Lease(canAct: input, now: mono())
    }

    static func run(target: RoomTarget, picker: Bool, input: Bool) throws {
        // Preflight only. System settings and permission prompts are not driven by this program.
        guard !(target.calibration && input) else { throw Refusal("calibration_read_only") }
        guard picker || CGPreflightScreenCaptureAccess() else { throw Refusal("capture_permission") }
        if input && (!AXIsProcessTrusted() || !CGPreflightPostEventAccess()) { throw Refusal("input_permission") }
        let app = NSApplication.shared
        guard app.activationPolicy() == .regular || app.setActivationPolicy(.regular) else {
            throw Refusal("activation_failed")
        }
        let host = TrainingHost(target: target, picker: picker, input: input)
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
        guard let screen = NSScreen.main, screen.visibleFrame.width >= screenCSS.width,
              screen.visibleFrame.height >= screenCSS.height else { throw Refusal("viewport_too_small") }
        if lease.canAct {
            NSApp.activate(ignoringOtherApps: true)
            try await awaitFront(requireWindow: false)
            let prompt = NSAlert()
            prompt.messageText = "允许操作本地 Trainer 合成训练桌？"
            prompt.informativeText = "仅限本进程专用窗口，最多 100 手，30 分钟，每笔不超过 600 训练筹码。按 Esc 或 Control + Option + Shift + K 急停。"
            prompt.addButton(withTitle: "取消")
            prompt.addButton(withTitle: "仅授权这次训练")
            let accepted = prompt.runModal() == .alertSecondButtonReturn
            prompt.window.orderOut(nil)
            guard accepted, isFront else { throw Refusal("declined") }
            guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else { throw Refusal("input_permission") }
        }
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
        let frame = CGRect(origin: CGPoint(x: floor(screen.visibleFrame.midX - screenCSS.width/2),
                                           y: floor(screen.visibleFrame.midY - screenCSS.height/2)), size: screenCSS)
        window = TableWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isMovable = false
        window.acceptsMouseMovedEvents = true
        window.hasShadow = false
        window.title = trainingTitle
        window.delegate = self
        browser = WKWebView(frame: CGRect(origin: .zero, size: screenCSS), configuration: config)
        browser.allowsMagnification = false
        browser.allowsBackForwardNavigationGestures = false
        browser.navigationDelegate = self
        window.contentView = browser
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        try installStop()
        try await awaitFront(requireWindow: true)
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
            if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == self.eventStamp {
                guard !self.lease.revoked, self.window.isKeyWindow, event.windowNumber == self.window.windowNumber else {
                    self.shutdown("routed_outside_window"); return nil
                }
                return event
            }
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
                } catch { self.shutdown("capture_failed") }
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
                covered = true
            }
        }
        guard matched, browser.bounds.size == screenCSS, browser.pageZoom == 1,
              browser.magnification == 1, window.occlusionState.contains(.visible), window.isVisible, !window.isMiniaturized
        else { throw Refusal("unverified_window") }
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
        cfg.ignoreShadowsSingleWindow = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.width = Int(screenCSS.width * before.layout.scale)
        cfg.height = Int(screenCSS.height * before.layout.scale)
        let captured = mono()
        let sample = try await SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: cfg)
        guard let buffer = sample.imageBuffer,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = attachments.first, let status = info[.status] as? NSNumber,
              status.intValue == SCFrameStatus.complete.rawValue,
              let content = info[.contentRect] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: content as CFDictionary),
              let scale = info[.scaleFactor] as? NSNumber, let factor = info[.contentScale] as? NSNumber
        else { throw Refusal("capture_metadata") }
        let surface = CGSize(width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))
        let transform = try FrameTransform(layout: before.layout, surface: surface, contentRect: rect,
                                           contentScale: factor.doubleValue, scaleFactor: scale.doubleValue)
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

    private func validTarget(_ target: Target) throws {
        let state = try visible()
        try lease.check(state, now: mono(), input: true)
        guard mono() < target.validUntil else { throw Refusal("stale_frame") }
        let point = CGPoint(x: target.point.x - state.layout.frame.minX, y: state.layout.frame.maxY - target.point.y)
        guard window.contentView === browser, let parent = browser.superview,
              let hit = parent.hitTest(parent.superview?.convert(point, from: nil) ?? point),
              hit === browser || hit.isDescendant(of: browser) else { throw Refusal("miss") }
    }

    // Process-scoped Quartz only. Never post into the global event stream.
    private func post(_ events: [CGEvent?], target: Target) throws {
        guard !events.contains(where: { $0 == nil }) else { throw Refusal("event_creation") }
        try validTarget(target)
        for event in events.compactMap({$0}) {
            event.setIntegerValueField(.eventSourceUserData, value: eventStamp)
            event.postToPid(getpid())
        }
    }

    nonisolated private static func verifyField(_ point: CGPoint) throws {
        // Accessibility is a negative gate. Never use it to source a poker value.
        let app = AXUIElementCreateApplication(getpid())
        AXUIElementSetMessagingTimeout(app, 0.025)
        var item: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &item) == .success,
              let item, CFGetTypeID(item) == AXUIElementGetTypeID() else { throw Refusal("focus_missing") }
        let focused = item as! AXUIElement
        AXUIElementSetMessagingTimeout(focused, 0.025)
        var role: CFTypeRef?, position: CFTypeRef?, dimensions: CFTypeRef?
        var origin = CGPoint.zero, size = CGSize.zero
        guard AXUIElementCopyAttributeValue(focused, kAXRoleAttribute as CFString, &role) == .success,
              (role as? String) == kAXTextFieldRole as String,
              AXUIElementCopyAttributeValue(focused, kAXPositionAttribute as CFString, &position) == .success,
              AXUIElementCopyAttributeValue(focused, kAXSizeAttribute as CFString, &dimensions) == .success,
              let position, let dimensions, CFGetTypeID(position) == AXValueGetTypeID(),
              CFGetTypeID(dimensions) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(dimensions as! AXValue, .cgSize, &size),
              size.width <= 265, size.height <= 47, CGRect(origin: origin, size: size).contains(point)
        else { throw Refusal("field_unverified") }
    }

    private func fill(_ target: Target) async throws {
        // AX may need a response from our own main thread. Keep that queue free.
        try await Task.detached { try Self.verifyField(target.point) }.value
        let digits: [CGKeyCode] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
        var events: [CGEvent?] = []
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_A), keyDown: down)
            event?.flags = .maskCommand
            events.append(event)
        }
        for code in String(target.amount).utf16 {
            guard (48...57).contains(code) else { throw Refusal("invalid_digits") }
            for down in [true, false] {
                let event = CGEvent(keyboardEventSource: nil, virtualKey: digits[Int(code)-48], keyDown: down)
                event?.flags = []
                var char = code
                event?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &char)
                events.append(event)
            }
        }
        try post(events, target: target)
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
                let target = try lease.consume(req, window: visible(), now: mono())
                guard controls?.roles.contains(target.role) == true else { throw Refusal("control_mismatch") }
                controls = nil
                if target.role == .fill {
                    try await fill(target)
                } else {
                    let events = [CGEventType.leftMouseDown, .leftMouseUp].map { kind -> CGEvent? in
                        let event = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: target.point, mouseButton: .left)
                        event?.flags = []
                        event?.setIntegerValueField(.mouseEventClickState, value: 1)
                        return event
                    }
                    try post(events, target: target)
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
