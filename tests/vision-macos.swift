// Pure guard inputs and an offscreen Core Text sample. Never instantiate
// NSApplication, ScreenCaptureKit, Accessibility or synthetic input events.
import Foundation
import CoreGraphics
import CoreImage
import CoreText
import ImageIO

private func rejected(_ code: String, _ test: () throws -> Void) {
    do { try test() }
    catch let e as Refusal { precondition(e.code == code, "expected \(code) received \(e.code)"); return }
    catch { fatalError("unexpected error \(error)") }
    fatalError("expected rejection: \(code)")
}

private let base = Layout(windowID: 32, displayID: 7, frame: CGRect(x: -1700,y: -200,width: 1440,height: 900), scale: 2)
private func window(_ failure: String = "", layout: Layout = base) -> VisibleWindow {
    VisibleWindow(layout: layout, isFrontApp: failure != "front", isKeyWindow: failure != "key",
                  sameTitle: failure != "title", sameURL: failure != "url", trusted: failure != "ax",
                  capture: failure != "capture", post: failure != "post", covered: failure == "covered", popup: failure == "popup")
}

private func parse(_ role: String, amount: Int = 0, frame: Int = 1, hand: Int = 1, turn: Int = 1,
                   override: CGPoint? = nil, allIn: Bool = false) throws -> NativeRequest {
    let box = Role(rawValue: role)?.zone ?? .zero
    var command: [String:Any] = ["id":frame, "op":role == "fill" ? "fill":"click", "amount":amount, "frame":frame,
                               "x": override?.x ?? box.midX, "y":override?.y ?? box.midY,
                               "hand":hand, "turn":turn, "allIn":allIn]
    if role != "fill" { command["role"] = role }
    return try NativeRequest.parse(String(decoding: JSONSerialization.data(withJSONObject: command), as: UTF8.self))
}

private func tests() throws {
    let full = try trainerViewport(CGSize(width:1512,height:920))
    let compact = try trainerViewport(CGSize(width:1512,height:890))
    precondition(full == screenCSS && compact == compactCSS)
    for size in [CGSize(width:1439,height:900),CGSize(width:1440,height:879)] {
        rejected("viewport_too_small") { _ = try trainerViewport(size) }
    }
    for token in ["r0","c001","r601","x ","r87\n","f0","f1","hello"] {
        rejected("invalid_step") { _ = try SingleStep(token) }
    }
    var step = try SingleStep("r87")
    rejected("step_mismatch") { try step.allow(hand:2,role:.openRaise,amount:87) }
    rejected("step_mismatch") { try step.allow(hand:1,role:.openRaise,amount:84) }
    try step.allow(hand:1,role:.openRaise,amount:87)
    rejected("step_mismatch") { try step.allow(hand:1,role:.confirmRaise,amount:87) }
    try step.allow(hand:1,role:.focusAmount,amount:0)
    try step.allow(hand:1,role:.fill,amount:87)
    try step.allow(hand:1,role:.confirmRaise,amount:87)
    rejected("step_mismatch") { try step.allow(hand:1,role:.openRaise,amount:87) }
    for (token,role,amount) in [("x",Role.check,0),("c15",.call,15),("f",.fold,0)] {
        var one = try SingleStep(token)
        try one.allow(hand:1,role:role,amount:amount)
        rejected("step_mismatch") { try one.allow(hand:1,role:role,amount:amount) }
    }
    let prefix = "http://127.0.0.1:4183/training/0123456789abcdef0123456789abcdef/"
    let url = prefix + "#/friends"
    let trusted = try RoomTarget(url)
    let calibration = try RoomTarget(prefix + "#calibration")
    precondition(!trusted.calibration && calibration.calibration && trusted.accepts(trusted.url))
    precondition(!trusted.accepts(calibration.url))
    for candidate in [url+"?override",url+"/other",url.replacingOccurrences(of:"4183",with:"80"),
                      url.replacingOccurrences(of:"4183",with:"65536"), url.replacingOccurrences(of:"127.0.0.1",with:"localhost"),
                      url.replacingOccurrences(of:"127.0.0.1",with:"127.0.0.1@example.org"),
                      url.replacingOccurrences(of:"/training/",with:"/../training/"), prefix+"admin",
                      url.replacingOccurrences(of:"/training/",with:"/training/%2e%2e/")] {
        rejected("untrusted_url") { _ = try RoomTarget(candidate) }
    }
    rejected("unexpected_field"){ _ = try NativeRequest.parse(#"{"id":1,"op":"frame","url":"https://example.org"}"#) }
    rejected("invalid_operation"){ _ = try NativeRequest.parse(#"{"id":1,"op":"key"}"#) }
    let choice = ControlWitness { [200:0x2b3d4c,440:0x096451,680:0x805316][$0] ?? 0 }
    let free = ControlWitness { [200:0x222833,440:0x096451,680:0x222833][$0] ?? 0 }
    let edit = ControlWitness(field: 0x455d6d) { [440:0x2b3d4c,568:0x096451][$0] ?? 0 }
    let focused = ControlWitness(field: 0x68f9bd) { [440:0x2b3d4c,568:0x096451][$0] ?? 0 }
    precondition(choice.roles == [.fold,.call,.openRaise])
    precondition(free.roles == [.check])
    precondition(edit.roles == [.focusAmount,.cancelRaise])
    precondition(focused.roles == [.fill,.cancelRaise,.confirmRaise])
    precondition(ControlWitness { [440:0x2b3d4c,568:0x096451][$0] ?? 0 }.roles.isEmpty)
    precondition(ControlWitness{ _ in 0 }.roles.isEmpty)
    let size = CGSize(width: 2880, height: 1800)
    let transform = try FrameTransform(layout:base, surface:size, contentRect:CGRect(x:10,y:10,width:720,height:450), contentScale:0.5, scaleFactor:2)
    let point = try transform.globalPoint(for: CGPoint(x:560,y:750))
    precondition(point == CGPoint(x:-1140,y:550) && transform.cropPixels.minX == 20)
    rejected("off_screen"){ _ = try transform.globalPoint(for: CGPoint(x:1440,y:750)) }
    rejected("unverified_scale"){ _ = try FrameTransform(layout:base, surface:size,contentRect:CGRect(x:0,y:0,width:719,height:450),contentScale:0.5,scaleFactor:2) }
    rejected("invalid_geometry"){ _ = try FrameTransform(layout:base, surface:size,contentRect:CGRect(x:0,y:0,width:1440,height:900),contentScale:1,scaleFactor:1) }
    func armed(_ canAct: Bool = true) throws -> Lease {
        var lease = Lease(canAct:canAct, now:0)
        _ = try lease.register(transform,captured:0.1,window:window(),now:0.11)
        return lease
    }
    for failure in ["front","key","title","url","capture","covered","popup","ax","post"] {
        var l = try armed()
        rejected(["ax","post"].contains(failure) ? "input_permission":"window_changed") {
            _ = try l.consume(parse("fold"),window:window(failure),now:0.13)
        }
        precondition(l.revoked)
    }
    let moved = Layout(windowID:32,displayID:7,frame:base.frame.offsetBy(dx:1,dy:0),scale:2)
    var l = try armed()
    rejected("layout_changed") { _ = try l.consume(parse("check"),window:window(layout:moved),now:0.13) }
    l = try armed(false)
    rejected("read_only"){ _ = try l.consume(parse("call",amount:15),window:window(),now:0.14) }
    l = try armed()
    rejected("input_permission") {
        _ = try l.register(transform,captured:0.14,window:window("ax"),now:0.15)
    }
    precondition(l.revoked)
    l = try armed()
    rejected("stale_frame"){ _ = try l.consume(parse("fold"),window:window(),now:0.25) }
    l = try armed()
    rejected("lease_expired"){ _ = try l.consume(parse("fold"),window:window(),now:1800) }
    l = try armed()
    l.stop()
    rejected("lease_expired"){ _ = try l.consume(parse("fold"),window:window(),now:0.13) }
    for (cmd,code) in try [(parse("fold",override:CGPoint(x:185,y:780)),"invalid_control"),
                           (parse("call",amount:0),"invalid_bet"),(parse("call",amount:601),"invalid_bet"),
                           (parse("call",amount:500,allIn:true),"invalid_turn"),(parse("check",amount:1),"invalid_bet"),
                           (parse("fold",frame:2),"stale_frame"),(parse("fold",hand:101),"invalid_turn"),
                           (parse("confirmRaise",amount:87),"amount_changed"),(parse("fill",amount:87),"invalid_fill")] {
        l = try armed()
        rejected(code){ _ = try l.consume(cmd,window:window(),now:0.14) }
    }
    l = try armed()
    _ = try l.consume(parse("openRaise",amount:87),window:window(),now:0.13)
    rejected("stale_frame"){ _ = try l.consume(parse("fill",amount:87),window:window(),now:0.14) }
    for id in 2...8 {
        _ = try l.register(transform,captured:Double(id),window:window(),now:Double(id)+0.01)
        let time = Double(id)+0.04
        if id == 2 {
            rejected("invalid_fill"){ _ = try l.consume(parse("fill",amount:87,frame:id),window:window(),now:time) }
        } else if id == 3 {
            _ = try l.consume(parse("focusAmount",frame:id),window:window(),now:time)
        } else if id == 4 {
            rejected("invalid_fill"){ _ = try l.consume(parse("fill",amount:90,frame:id),window:window(),now:time) }
        } else if id == 5 {
            _ = try l.consume(parse("fill",amount:87,frame:id),window:window(),now:time)
        } else if id == 6 {
            rejected("amount_changed"){ _ = try l.consume(parse("confirmRaise",amount:84,frame:id),window:window(),now:time) }
        } else if id == 7 {
            let t = try l.consume(parse("confirmRaise",amount:87,frame:id),window:window(),now:time)
            precondition(t.role == .confirmRaise && t.amount == 87)
        } else {
            rejected("spent_turn"){ _ = try l.consume(parse("fold",frame:id),window:window(),now:time) }
        }
    }
    l = try armed()
    _ = try l.consume(parse("openRaise",amount:87),window:window(),now:0.13)
    _ = try l.register(transform,captured:0.2,window:window(),now:0.21)
    rejected("editing_changed"){ _ = try l.consume(parse("fill",amount:87,frame:2,turn:2),window:window(),now:0.22) }
}

// Exercise the same Core Image crop, Retina downsampling, witness sampling
// and sRGB PNG encoding as the host, with no AppKit or display acquisition.
private func frameTests() throws {
    let context = CIContext(options:[.cacheIntermediates:false, .useSoftwareRenderer:true])
    let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
    func block(_ hex: Int, _ frame: CGRect) -> CIImage {
        var channels = [16,8,0].map { CGFloat((hex >> $0) & 255)/255 }
        channels.append(1)
        let color = CIColor(cgColor: CGColor(colorSpace:rgb,components:channels)!)
        return CIImage(color:color).cropped(to:frame)
    }
    // The content origin is inset differently on all edges to catch a flipped
    // Y coordinate or a crop that ignores contentRect.
    let size = CGSize(width:2920,height:1840)
    let transform = try FrameTransform(layout:base, surface:size,
        contentRect:CGRect(x:8,y:6,width:1440,height:900), contentScale:1, scaleFactor:2)
    var raw = block(0x0a1219, CGRect(origin:.zero,size:size))
    for (x,hex) in [(200,0x2b3d4c),(440,0x096451),(680,0x805316)] {
        let patch = CGRect(x:16+x*2-4,y:1840-12-780*2-4,width:10,height:10)
        raw = block(hex,patch).composited(over:raw)
    }
    let result = try NativeFrame(raw:raw,transform:transform,imageContext:context,checkControls:true)
    precondition(result.controls?.roles == [.fold,.call,.openRaise])
    let decoded = CIImage(data:result.png)!
    precondition(decoded.extent == CGRect(origin:.zero,size:screenCSS))
    let compact = Layout(windowID:32,displayID:7,frame:CGRect(x:8,y:38,width:1440,height:880),scale:2)
    let cropped = try FrameTransform(layout:compact,surface:size,
        contentRect:CGRect(x:8,y:6,width:1440,height:880),contentScale:1,scaleFactor:2)
    let center = try cropped.globalPoint(for: CGPoint(x:1230,y:573))
    precondition(center == CGPoint(x:1238,y:611))
    rejected("off_screen") { _ = try cropped.globalPoint(for: CGPoint(x:540,y:880)) }
    let padded = try NativeFrame(raw:raw,transform:cropped,imageContext:context,checkControls:true)
    precondition(padded.controls?.roles == [.fold,.call,.openRaise])
    precondition(CIImage(data:padded.png)!.extent == CGRect(origin:.zero,size:screenCSS))
    try result.png.write(to:URL(fileURLWithPath:"build/vision/mac-native-sample.png"))
    rejected("surface_changed") {
        _ = try NativeFrame(raw:decoded,transform:transform,imageContext:context,checkControls:false)
    }
    let expected: [Set<Role>] = [[.fold,.call,.openRaise], [.focusAmount,.cancelRaise], [.fill,.cancelRaise,.confirmRaise]]
    let files = CommandLine.arguments.dropFirst()
    guard !files.isEmpty else { return }
    precondition(files.count == expected.count)
    let one = Layout(windowID:32,displayID:7,frame:base.frame,scale:1)
    let identity = try FrameTransform(layout:one,surface:screenCSS,contentRect:CGRect(origin:.zero,size:screenCSS),
                                      contentScale:1,scaleFactor:1)
    for (index,path) in files.enumerated() {
        let sample = CIImage(contentsOf:URL(fileURLWithPath:path))!
        let rendered = try NativeFrame(raw:sample,transform:identity,imageContext:context,checkControls:true)
        precondition(rendered.controls?.roles == expected[index], "control position mismatch on fixture \(index)")
    }
    print("Trainer native controls OK: choice, amount field, focused amount and confirmation")
}

private func makeSample() {
    let c = CGContext(data:nil, width:820, height:220, bitsPerComponent:8, bytesPerRow:0,
                      space:CGColorSpaceCreateDeviceRGB(), bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.setFillColor(CGColor(gray:1,alpha:1))
    c.fill(CGRect(x:0,y:0,width:820,height:220))
    let font = CTFontCreateWithName("Helvetica-Bold" as CFString, 64, nil)
    for (text,y) in [("BET 87",130),("POT 138",25)] {
        let line = CTLineCreateWithAttributedString(NSAttributedString(string:text, attributes:[
            NSAttributedString.Key(kCTFontAttributeName as String):font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String):CGColor(gray:0,alpha:1)
        ]))
        c.textPosition = CGPoint(x:42,y:y)
        CTLineDraw(line,c)
    }
    let url = URL(fileURLWithPath:"build/vision/mac-ocr-sample.png")
    let destination = CGImageDestinationCreateWithURL(url as CFURL,"public.png" as CFString,1,nil)!
    CGImageDestinationAddImage(destination,c.makeImage()!,nil)
    precondition(CGImageDestinationFinalize(destination))
}

@main enum GuardTests {
    static func main() throws {
        try tests()
        try frameTests()
        makeSample()
        print("macOS training guard OK: URL, Retina, geometry, occlusion, lease, amount, edits, at most once")
    }
}
