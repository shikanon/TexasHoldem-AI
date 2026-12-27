import Foundation

let trainingTitle = "TexasHoldem Trainer · Vision Lab"
let screenCSS = CGSize(width: 1440, height: 900)
// The last 20 points below the Trainer stage contain only background.
// Never scroll, scale or move a target to accommodate a smaller display.
let compactCSS = CGSize(width: 1440, height: 880)
func trainerViewport(_ available: CGSize) throws -> CGSize {
    guard available.width >= screenCSS.width, available.height >= compactCSS.height else {
        throw Refusal("viewport_too_small")
    }
    return available.height >= screenCSS.height ? screenCSS : compactCSS
}
let readLease: TimeInterval = 0.150

struct RoomTarget {
    let url: URL
    let prefix: String
    let calibration: Bool
    init(_ raw: String) throws {
        guard let parsed = URLComponents(string: raw), let port = parsed.port, (1024...65535).contains(port),
              let token = parsed.path.split(separator: "/").last, token.count == 32,
              token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let url = parsed.url else { throw Refusal("untrusted_url") }
        let prefix = "http://127.0.0.1:\(port)/training/\(token)/"
        self.calibration = raw == prefix + "#calibration"
        guard calibration || raw == prefix + "#/friends", url.absoluteString == raw else { throw Refusal("untrusted_url") }
        self.url = url
        self.prefix = prefix
    }
    func accepts(_ current: URL?) -> Bool {
        guard let current else { return false }
        return current.absoluteString == url.absoluteString || current.absoluteString == prefix
    }
}

struct NativeRequest: Decodable {
    let id: Int
    let op: String
    let frame, hand, turn, amount: Int?
    let x, y: Double?
    let role: String?
    let allIn: Bool?

    static func parse(_ line: String) throws -> Self {
        guard line.utf8.count <= 2048 else { throw Refusal("oversize") }
        let data = Data(line.utf8)
        let request = try JSONDecoder().decode(Self.self, from: data)
        guard request.id > 0,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Refusal("invalid_request") }
        var fields: Set<String> = ["id", "op"]
        switch request.op {
        case "click", "fill":
            fields.formUnion(["frame", "hand", "turn", "x", "y", "amount", "allIn"])
            if request.op == "click" { fields.insert("role") }
        case "stop", "frame": break
        default: throw Refusal("invalid_operation")
        }
        guard Set(object.keys).isSubset(of: fields) else { throw Refusal("unexpected_field") }
        return request
    }
}

// All rectangles are in top-left CSS coordinates. Never accept arbitrary
// coordinates. Stay away from the boundary to avoid a neighbouring target.
enum Role: String {
    case check, call, fold, openRaise, fill, focusAmount, cancelRaise, confirmRaise
    var zone: CGRect {
        switch self {
        case .fold: return CGRect(x: 180, y: 750, width: 232, height: 58)
        case .check, .call: return CGRect(x: 424, y: 750, width: 232, height: 58)
        case .openRaise: return CGRect(x: 668, y: 750, width: 232, height: 58)
        case .cancelRaise: return CGRect(x: 180, y: 750, width: 354, height: 58)
        case .confirmRaise: return CGRect(x: 546, y: 750, width: 354, height: 58)
        case .fill, .focusAmount: return CGRect(x: 1100, y: 552, width: 260, height: 42)
        }
    }
}

// Independent negative check of control type. This is intentionally unable
// to authorize an action on its own. Amount text is verified by the observer.
struct ControlWitness {
    let roles: Set<Role>
    init(field: Int = 0, pixel: (Int) -> Int) {
        func matches(_ actual: Int, _ rgb: Int) -> Bool {
            return [0,8,16].allSatisfy { shift in
                abs(((actual >> shift) & 255) - ((rgb >> shift) & 255)) <= 9
            }
        }
        func near(_ x: Int, _ rgb: Int) -> Bool { matches(pixel(x), rgb) }
        var found: Set<Role> = []
        if near(440,0x096451) {
            if near(200,0x2b3d4c) { found = [.fold,.call] }
            if near(200,0x222833) { found = [.check] }
            if !found.isEmpty && near(680,0x805316) { found.insert(.openRaise) }
        } else if near(440,0x2b3d4c) && near(568,0x096451) {
            if matches(field, 0x455d6d) { found = [.cancelRaise,.focusAmount] }
            if matches(field, 0x68f9bd) { found = [.cancelRaise,.fill,.confirmRaise] }
        }
        roles = found
    }
}

struct Layout: Equatable {
    let windowID: UInt32
    let displayID: UInt32
    let frame: CGRect // Quartz global points, top left
    let scale: CGFloat
}

struct FrameTransform {
    let layout: Layout
    let surface: CGSize
    let cropPixels: CGRect
    let ratio: CGFloat

    init(layout: Layout, surface: CGSize, contentRect: CGRect, contentScale: CGFloat, scaleFactor: CGFloat) throws {
        guard scaleFactor.isFinite, (1...4).contains(scaleFactor), scaleFactor == layout.scale,
              contentScale.isFinite, (0.1...4).contains(contentScale),
              layout.windowID > 0, layout.displayID > 0, [screenCSS,compactCSS].contains(layout.frame.size),
              (1...8192).contains(surface.width), (1...8192).contains(surface.height),
              contentRect.minX.isFinite, contentRect.minY.isFinite,
              layout.frame.minX.isFinite, layout.frame.minY.isFinite,
              contentRect.width > 0, contentRect.height > 0 else { throw Refusal("invalid_geometry") }
        let pixels = CGRect(x: contentRect.minX * scaleFactor, y: contentRect.minY * scaleFactor,
                            width: contentRect.width * scaleFactor, height: contentRect.height * scaleFactor)
        let ratio = scaleFactor * contentScale
        guard CGRect(origin: .zero, size: surface).contains(pixels), pixels.integral == pixels,
              abs(pixels.width - layout.frame.width * ratio) < 0.5,
              abs(pixels.height - layout.frame.height * ratio) < 0.5 else { throw Refusal("unverified_scale") }
        self.layout = layout
        self.surface = surface
        self.cropPixels = pixels
        self.ratio = ratio
    }

    func globalPoint(for target: CGPoint) throws -> CGPoint {
        guard CGRect(origin: .zero, size: layout.frame.size).contains(target) else { throw Refusal("off_screen") }
        let x = cropPixels.minX + target.x * cropPixels.width / screenCSS.width
        let y = cropPixels.minY + target.y * cropPixels.height / layout.frame.height
        return CGPoint(x: layout.frame.minX + (x - cropPixels.minX) / ratio,
                       y: layout.frame.minY + (y - cropPixels.minY) / ratio)
    }
}

struct VisibleWindow {
    let layout: Layout
    let isFrontApp, isKeyWindow, sameTitle, sameURL, trusted, capture, post, covered, popup: Bool
    func check(input: Bool) throws {
        guard isFrontApp, isKeyWindow, sameTitle, sameURL, capture, !covered, !popup else { throw Refusal("window_changed") }
        if input && !(trusted && post) { throw Refusal("input_permission") }
    }
}

private struct Turn: Equatable {
    let hand, turn: Int
    func follows(_ other: Turn) -> Bool {
        hand > other.hand || (hand == other.hand && turn > other.turn)
    }
}

struct Target {
    let point: CGPoint
    let role: Role
    let amount: Int
    let validUntil: TimeInterval
}

// Scoped by the host's ordinary approval alert. Lease additionally requires
// every edit to belong to the same turn, with a fresh authenticated frame.
struct SingleStep {
    let label: String
    private let moves: [(Role, Int)]
    private var offset = 0
    init(_ text: String) throws {
        switch text {
        case "x": label = "过牌"; moves = [(.check,0)]
        case "f": label = "弃牌"; moves = [(.fold,0)]
        default:
            guard let tag = text.first, tag == "r" || tag == "c",
                  let n = Int(text.dropFirst()), (1...600).contains(n),
                  text == String(tag) + String(n) else { throw Refusal("invalid_step") }
            if tag == "r" {
                label = "加注至 \(n) 训练筹码"
                moves = [(.openRaise,n),(.focusAmount,0),(.fill,n),(.confirmRaise,n)]
            } else {
                label = "跟注 \(n) 训练筹码"
                moves = [(.call,n)]
            }
        }
    }
    mutating func allow(hand: Int?, role: Role, amount: Int) throws {
        guard hand == 1, offset < moves.count, moves[offset].0 == role, moves[offset].1 == amount
        else { throw Refusal("step_mismatch") }
        offset += 1
    }
}

struct Lease {
    let canAct: Bool
    let created: TimeInterval
    private var original: Layout?
    private var frame: (id: Int, time: TimeInterval, transform: FrameTransform)?
    private var next = 0
    private var last: Turn?
    private var editing: Turn?
    private var proposed: Int?
    private var focused = false
    private var filled: Int?
    private(set) var revoked = false

    init(canAct: Bool, now: TimeInterval) { self.canAct = canAct; self.created = now }

    mutating func stop() {
        revoked = true
        frame = nil
    }

    mutating func check(_ window: VisibleWindow, now: TimeInterval, input: Bool) throws {
        guard !revoked, now >= created, now - created < 1800 else {
            stop(); throw Refusal("lease_expired")
        }
        if input && !canAct { throw Refusal("read_only") }
        if let original, original != window.layout { stop(); throw Refusal("layout_changed") }
        // An armed session must retain permission throughout observation, too.
        do { try window.check(input: canAct) } catch { stop(); throw error }
    }

    mutating func register(_ transform: FrameTransform, captured: TimeInterval, window: VisibleWindow, now: TimeInterval) throws -> Int {
        frame = nil
        try check(window, now: now, input: false)
        guard transform.layout == window.layout, captured >= created, captured <= now else {
            stop(); throw Refusal("invalid_frame")
        }
        original = window.layout
        next += 1
        frame = (next, captured, transform)
        return next
    }

    // The outer journal persists hand/turn ownership. This process additionally
    // enforces one use per frame and one send per turn, even across retries.
    mutating func consume(_ command: NativeRequest, window: VisibleWindow, now: TimeInterval) throws -> Target {
        defer { frame = nil }
        try check(window, now: now, input: true)
        guard let f = frame, f.id == command.frame, now >= f.time, now - f.time < readLease else { throw Refusal("stale_frame") }
        guard let hand = command.hand, (1...100).contains(hand),
              let ordinal = command.turn, (1...2049).contains(ordinal),
              let x = command.x, let y = command.y, x.isFinite, y.isFinite,
              command.allIn != true else { throw Refusal("invalid_turn") }
        let t = Turn(hand: hand, turn: ordinal)
        if let last, !t.follows(last) { throw Refusal("spent_turn") }
        if let editing, editing != t { stop(); throw Refusal("editing_changed") }
        let amount = command.amount ?? 0
        let target = CGPoint(x: x, y: y)
        guard (command.op == "fill" || (command.op == "click" && command.role != "fill")),
              let role = Role(rawValue: command.op == "fill" ? "fill" : command.role ?? ""),
              role.zone.insetBy(dx: 6, dy: 6).contains(target) else { throw Refusal("invalid_control") }
        let hasPrice = (1...600).contains(amount)
        switch role {
        case .openRaise:
            guard editing == nil, hasPrice else { throw Refusal("invalid_open") }
            editing = t
            proposed = amount
        case .focusAmount:
            guard editing == t, amount == 0, !focused, filled == nil else { throw Refusal("invalid_focus") }
            focused = true
        case .fill:
            guard editing == t, focused, hasPrice, filled == nil, proposed == amount else { throw Refusal("invalid_fill") }
            filled = amount
        case .confirmRaise:
            guard editing == t, hasPrice, filled == amount else { throw Refusal("amount_changed") }
            last = t
            editing = nil; filled = nil; proposed = nil; focused = false
        case .cancelRaise:
            guard editing == t, amount == 0 else { throw Refusal("not_editing") }
            editing = nil; filled = nil; proposed = nil; focused = false
        case .check, .fold, .call:
            guard editing == nil, role == .call ? hasPrice : amount == 0 else { throw Refusal("invalid_bet") }
            last = t
        }
        return Target(point: try f.transform.globalPoint(for: target), role: role, amount: amount,
                      validUntil: min(f.time + readLease, created + 1800))
    }
}
