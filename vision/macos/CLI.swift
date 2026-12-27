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
        #if TRAINER_WINDOW_TEST
        let service = "local-window-regression"
        #else
        let service = "host"
        #endif
        do {
            switch args.first {
            case "permissions" where args.count == 1:
                // Query only. Do not create NSApplication or request any grants.
                jsonLine(["capture": CGPreflightScreenCaptureAccess(),
                          "accessibility": AXIsProcessTrusted(),
                          "post": CGPreflightPostEventAccess()])
            case "ocr": jsonLine(try ImageText.file(Array(args.dropFirst())))
            case "ocr-stdio" where args.count == 1: ImageText.serve()
            case service where args.count >= 2:
                #if TRAINER_WINDOW_TEST
                guard args[1] == "-", !args.contains("--picker") else { throw Refusal("usage") }
                #endif
                let target = try RoomTarget(args[1] == "-" ? readURL() : args[1])
                let prefix = "--single-step="
                let steps = args.dropFirst(2).filter { $0.hasPrefix(prefix) }
                let flags = Set(args.dropFirst(2).filter { !$0.hasPrefix(prefix) })
                guard steps.count <= 1, steps.isEmpty || flags.contains("--allow-training-input"),
                      args.count == flags.count + steps.count + 2,
                      flags.isSubset(of: ["--picker", "--allow-training-input"]) else {
                    throw Refusal("usage")
                }
                let step = try steps.first.map { try SingleStep(String($0.dropFirst(prefix.count))) }
                if #available(macOS 15.2, *) {
                    try TrainingHost.run(target: target, picker: flags.contains("--picker"),
                                         input: flags.contains("--allow-training-input"), step: step)
                } else { throw Refusal("host_requires_macos_15_2") }
            default: throw Refusal("usage")
            }
        } catch {
            jsonLine(["ok": false, "error": (error as? Refusal)?.code ?? "command_failed"])
            exit(1)
        }
    }
}
