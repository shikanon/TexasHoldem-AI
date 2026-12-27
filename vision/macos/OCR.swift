import Foundation
import ImageIO
import Vision

struct Refusal: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

func jsonLine(_ value: Any) {
    let bytes = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{\"ok\":false,\"error\":\"encoding\"}".utf8)
    FileHandle.standardOutput.write(bytes + Data([10]))
}

struct PixelBox: Codable {
    let x, y, width, height: Int
    var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
    init(x: Int, y: Int, width: Int, height: Int) {
        self.x = x; self.y = y; self.width = width; self.height = height
    }
}

struct OCRInput: Decodable {
    let id: Int
    let png: String
    let roi: PixelBox?
}

enum ImageText {
    static let maxBytes = 12 * 1024 * 1024

    static func read(_ png: Data, roi: PixelBox?, id: Int) throws -> [String: Any] {
        guard png.count <= maxBytes,
              png.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
              let source = CGImageSourceCreateWithData(png as CFData, nil),
              CGImageSourceGetCount(source) == 1,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
              (1...8192).contains(w), (1...8192).contains(h), w * h <= 16_777_216,
              ((info[kCGImagePropertyOrientation] as? Int) ?? 1) == 1 else { throw Refusal("invalid_png") }
        let box = roi ?? PixelBox(x: 0, y: 0, width: w, height: h)
        guard box.x >= 0, box.y >= 0, box.width > 0, box.height > 0,
              box.width <= w, box.height <= h, box.x <= w - box.width, box.y <= h - box.height
        else { throw Refusal("invalid_roi") }
        guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let crop = image.cropping(to: box.rect) else { throw Refusal("image_decode") }

        // OCR sees only the specified patch. No heuristic autocorrection of stakes or digits.
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        let handler = VNImageRequestHandler(cgImage: crop, orientation: .up)
        do { try handler.perform([request]) } catch { throw Refusal("ocr_failed") }

        var lines = [[String: Any]]()
        for observation in request.results ?? [] {
            let candidates = observation.topCandidates(3)
            guard let best = candidates.first else { continue }
            let b = observation.boundingBox
            let rect = CGRect(x: box.rect.minX + b.minX * box.rect.width,
                              y: box.rect.minY + (1 - b.maxY) * box.rect.height,
                              width: b.width * box.rect.width,
                              height: b.height * box.rect.height).integral.intersection(box.rect)
            guard !rect.isEmpty else { continue }
            lines.append(["text": best.string, "confidence": best.confidence,
                          "box": ["x": Int(rect.minX), "y": Int(rect.minY), "width": Int(rect.width), "height": Int(rect.height)],
                          "alternatives": candidates.dropFirst().map { ["text": $0.string, "confidence": $0.confidence] as [String: Any] }])
        }
        return ["ok": true, "id": id, "width": w, "height": h, "lines": lines]
    }

    static func file(_ args: [String]) throws -> [String: Any] {
        guard args.count == 1 || args.count == 5 else { throw Refusal("usage") }
        var roi: PixelBox?
        if args.count == 5 {
            let v = args.dropFirst().compactMap(Int.init)
            guard v.count == 4 else { throw Refusal("invalid_roi") }
            roi = PixelBox(x: v[0], y: v[1], width: v[2], height: v[3])
        }
        let file = URL(fileURLWithPath: args[0])
        let info = try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard info.isRegularFile == true, let size = info.fileSize, size <= maxBytes else { throw Refusal("invalid_file") }
        return try read(Data(contentsOf: file), roi: roi, id: 0)
    }

    static func serve() {
        while let line = readLine() {
            autoreleasepool {
                var id = -1
                do {
                    guard line.utf8.count <= maxBytes * 4 / 3 + 1024 else { throw Refusal("oversize") }
                    let item = try JSONDecoder().decode(OCRInput.self, from: Data(line.utf8))
                    id = item.id
                    guard let png = Data(base64Encoded: item.png) else { throw Refusal("invalid_base64") }
                    jsonLine(try read(png, roi: item.roi, id: id))
                } catch {
                    jsonLine(["ok": false, "id": id, "error": (error as? Refusal)?.code ?? "invalid_request"])
                }
            }
        }
    }
}
