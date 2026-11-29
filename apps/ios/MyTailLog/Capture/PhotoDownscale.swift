import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
@preconcurrency import MyTailLogCore

/// The one place a photo is made ready to upload (owner decision 2026-11-29 #5): page scans, squawk photos, and photos
/// added as documents or to the document inbox. The core's PhotoLimits sets the rule both apps follow: long edge at
/// most 4096 px and under 40 MP, JPEG at 0.85 stepping down until the file is under the byte cap. ImageIO decodes at
/// the target size (a 50 MP photo never sits in memory at full size) and applies the EXIF orientation; the JPEG is
/// written with no metadata, so GPS and every other tag stay on the phone.
enum PhotoDownscale {
    static var longEdge: Int { Int(PhotoLimits.shared.LONG_EDGE) }
    static var maxBytes: Int { Int(PhotoLimits.shared.maxBytes) }

    /// Picked files the phone re-encodes; PDFs and anything else go as they are.
    static func isPhoto(mime: String?) -> Bool {
        guard let mime = mime?.lowercased() else { return false }
        return ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"].contains(mime)
    }

    /// The pixel size a photo of `width` x `height` is sent at.
    static func fit(width: Int, height: Int, longEdge: Int = longEdge) -> (width: Int, height: Int) {
        let s = PhotoLimits.shared.fit(width: Int32(width), height: Int32(height), longEdge: Int32(longEdge))
        return (Int(s.width), Int(s.height))
    }

    /// The largest picked photo file the phone reads (a 100 MP RAW-sized JPEG is well under it). Larger files are
    /// refused before they are read, so a bad pick can't take the app's memory.
    static let maxSourceBytes = 200_000_000

    /// Encoded photo bytes (any format ImageIO reads) made upright, inside the limits and under the byte cap; nil when
    /// the bytes aren't an image.
    static func prepare(_ data: Data, longEdge: Int = longEdge) -> Data? {
        guard let image = upright(data, longEdge: longEdge) else { return nil }
        return encode(image, longEdge: longEdge)
    }

    /// Encoded photo bytes decoded upright at no more than the limits' size: ImageIO decodes straight to the target,
    /// so a 50 MP photo never sits in memory at full size. nil when the bytes aren't an image.
    static func upright(_ data: Data, longEdge: Int = longEdge) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int, w > 0, h > 0
        else { return nil }
        let target = fit(width: w, height: h, longEdge: longEdge)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, // EXIF orientation applied to the pixels
            kCGImageSourceThumbnailMaxPixelSize: max(target.width, target.height),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    /// A picked file's bytes, memory-mapped where the system allows, or a 413-style failure when it is larger than
    /// `limit` (checked before anything is read).
    static func read(_ url: URL, limit: Int) throws -> Data {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= limit else { throw RecordsAPI.Failure(status: 413, message: "\(url.lastPathComponent) is too large to add.") }
        return try Data(contentsOf: url, options: .mappedIfSafe)
    }

    /// `image` scaled inside the limits and encoded as JPEG with no metadata, under the byte cap: the quality steps
    /// down first, then the size halves.
    static func encode(_ image: CGImage, longEdge: Int = longEdge) -> Data? {
        var edge = min(longEdge, Self.longEdge)
        var current = image
        while true {
            let size = fit(width: current.width, height: current.height, longEdge: edge)
            let scaled = (size.width == current.width && size.height == current.height) ? current : resize(current, to: size)
            guard let scaled else { return nil }
            var step: Int32 = 0
            while true {
                let q = PhotoLimits.shared.qualityAt(step: step)
                if q == 0 { break }
                step += 1
                guard let out = jpeg(scaled, quality: Double(q) / 100) else { return nil }
                if out.count <= maxBytes { return out }
            }
            // Even the lowest quality is too big (a very noisy photo): halve the size and start again.
            edge = max(256, max(size.width, size.height) / 2)
            current = scaled
        }
    }

    /// "IMG_2041.HEIC" becomes "IMG_2041.jpg": the re-encoded file is a JPEG.
    static func jpegName(_ name: String) -> String {
        let stem = (name as NSString).deletingPathExtension
        return (stem.isEmpty ? "photo" : stem) + ".jpg"
    }

    /// A JPEG holding only the pixels (no EXIF, GPS or TIFF dictionaries are added).
    static func jpeg(_ image: CGImage, quality: Double) -> Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }

    private static func resize(_ image: CGImage, to size: (width: Int, height: Int)) -> CGImage? {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
        return ctx.makeImage()
    }
}

extension PickedDoc {
    /// A picked file made ready for a document or inbox upload: a photo re-encoded by PhotoDownscale (so it is always
    /// under the server's caps), anything else as it is.
    static func forUpload(name: String, mime: String, bytes: Data) -> PickedDoc {
        if PhotoDownscale.isPhoto(mime: mime), let jpeg = PhotoDownscale.prepare(bytes) {
            return PickedDoc(name: PhotoDownscale.jpegName(name), mime: "image/jpeg", bytes: jpeg)
        }
        return PickedDoc(name: name, mime: mime, bytes: bytes)
    }
}
