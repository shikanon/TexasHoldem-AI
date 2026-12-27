import AppKit
import ApplicationServices

@main
enum Entry {
    // Read exactly one line through FileHandle. A buffered stdio read could
    // swallow the first frame request already waiting after the URL.
    private static func readURL() throws -> String {
        var bytes = Data()
        while bytes.count <= 200 {
            guard let next = try FileHandle.standardInput.read(upToCount: 1), next.count == 1 else {
                throw Refusal("missing_room")
            }
            if next[0] == 10 { return String(decoding: bytes, as: UTF8.self) }
            bytes.append(next)
        }
        throw Refusal("invalid_room")
    }
    @MainActor static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        do {
            switch args.first {
            case "permissions" where args.count == 1:
                // Query only. Do not create NSApplication or request any grants.
                jsonLine(["capture": CGPreflightScreenCaptureAccess(),
                          "accessibility": AXIsProcessTrusted(),
                          "post": CGPreflightPostEventAccess()])
            case "ocr": jsonLine(try ImageText.file(Array(args.dropFirst())))
            case "ocr-stdio" where args.count == 1: ImageText.serve()
            case "host" where args.count >= 2:
                let target = try RoomTarget(args[1] == "-" ? readURL() : args[1])
                let flags = Set(args.dropFirst(2))
                guard args.count == flags.count + 2, flags.isSubset(of: ["--picker", "--allow-training-input"]) else {
                    throw Refusal("usage")
                }
                if #available(macOS 15.2, *) {
                    try TrainingHost.run(target: target, picker: flags.contains("--picker"), input: flags.contains("--allow-training-input"))
                } else { throw Refusal("host_requires_macos_15_2") }
            default: throw Refusal("usage")
            }
        } catch {
            jsonLine(["ok": false, "error": (error as? Refusal)?.code ?? "command_failed"])
            exit(1)
        }
    }
}
