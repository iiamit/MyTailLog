// ===========================================================================
// Client-side photo downscale before upload (owner decision 2026-11-29 #5).
//
// The server refuses images over 40 MP (lib/images/sniff.ts MAX_INPUT_PIXELS) and each upload route has a byte cap.
// A modern phone photo can pass 48 MP, so every browser photo path runs the file through shrinkPhoto() first: the
// long edge is bounded to 4096 px (and the area to 40 MP), EXIF orientation is applied while decoding, and the
// result is a JPEG at 0.85. PDFs and anything that is not an image pass through untouched, and so does an image
// that already fits, so a small scan is never recompressed.
// ===========================================================================

/** Long-edge bound in pixels. Enough for handwriting and data plates at full legibility. */
export const PHOTO_MAX_LONG_EDGE = 4096;
/** The server's decode cap (lib/images/sniff.ts MAX_INPUT_PIXELS). */
export const PHOTO_MAX_PIXELS = 40_000_000;
export const PHOTO_JPEG_QUALITY = 0.85;
/** Smallest quality tried before the dimensions shrink further to meet a byte cap. */
const MIN_QUALITY = 0.6;

export type Size = { width: number; height: number };

/**
 * The output size for a decoded image of `width` x `height`: the largest size, keeping the aspect ratio, whose long
 * edge is at most `maxLongEdge` and whose area is at most `maxPixels`. Never upscales.
 */
export function targetSize(width: number, height: number, maxLongEdge = PHOTO_MAX_LONG_EDGE, maxPixels = PHOTO_MAX_PIXELS): Size {
  if (!(width > 0) || !(height > 0)) return { width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) };
  const byEdge = maxLongEdge / Math.max(width, height);
  const byArea = Math.sqrt(maxPixels / (width * height));
  const scale = Math.min(1, byEdge, byArea);
  if (scale === 1) return { width, height };
  // Floor so rounding can never push the result back over either bound.
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif|gif|bmp|tiff?)$/i;

/** True for files shrinkPhoto may re-encode: images by type or extension, never PDFs. */
export function isPhotoFile(file: Pick<File, "name" | "type">): boolean {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return false;
  return file.type.startsWith("image/") || IMAGE_EXT.test(file.name);
}

/** Types the servers accept as-is (lib/images/sniff.ts IMAGE_FORMATS). Others (HEIC, GIF) are re-encoded. */
const SERVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export type DecodedImage = Size & { close?: () => void };

/** The browser pieces shrinkPhoto needs, injectable so the sizing loop is testable without a canvas. */
export type PhotoCodec<T extends DecodedImage = DecodedImage> = {
  /** Decode with EXIF orientation applied, so width and height are as displayed. Rejects when it can't decode. */
  decode(file: File): Promise<T>;
  /** Draw `image` at `size` on a white background and encode it as JPEG. */
  encode(image: T, size: Size, quality: number): Promise<Blob>;
};

export type ShrinkOptions = {
  /** The upload route's byte cap. Output above it is re-encoded at lower quality, then smaller. */
  maxBytes?: number;
  maxLongEdge?: number;
  maxPixels?: number;
};

function jpegName(name: string): string {
  const base = name.replace(/\.[^.]+$/, "") || "photo";
  return `${base}.jpg`;
}

/**
 * The photo to upload in place of `file`. Returns `file` itself when it is not a photo (PDFs pass through), when the
 * browser cannot decode it (the server then gives its own answer), or when it already fits every bound.
 */
export async function shrinkPhoto(file: File, opts: ShrinkOptions = {}, codec: PhotoCodec = browserCodec): Promise<File> {
  if (!isPhotoFile(file)) return file;
  const maxLongEdge = opts.maxLongEdge ?? PHOTO_MAX_LONG_EDGE;
  const maxPixels = opts.maxPixels ?? PHOTO_MAX_PIXELS;
  const maxBytes = opts.maxBytes ?? Infinity;

  let image: DecodedImage;
  try {
    image = await codec.decode(file);
  } catch {
    return file;
  }
  try {
    let size = targetSize(image.width, image.height, maxLongEdge, maxPixels);
    const fits = size.width === image.width && size.height === image.height;
    if (fits && file.size <= maxBytes && SERVER_TYPES.has(file.type)) return file;

    let quality = PHOTO_JPEG_QUALITY;
    let blob: Blob;
    try {
      blob = await codec.encode(image, size, quality);
      // Meet the byte cap: lower quality first, then shrink by 20% steps. Bounded so a stubborn file can't loop forever.
      for (let i = 0; blob.size > maxBytes && i < 12; i++) {
        if (quality > MIN_QUALITY + 1e-9) quality = Math.max(MIN_QUALITY, Math.round((quality - 0.1) * 100) / 100);
        else size = { width: Math.max(1, Math.floor(size.width * 0.8)), height: Math.max(1, Math.floor(size.height * 0.8)) };
        blob = await codec.encode(image, size, quality);
      }
    } catch {
      // A canvas that can't encode (memory, an old browser) must not block the upload: the server gives its own answer.
      return file;
    }
    return new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
  } finally {
    image.close?.();
  }
}

/** shrinkPhoto over every file in `files`, in order. */
export function shrinkPhotos(files: File[], opts?: ShrinkOptions, codec?: PhotoCodec): Promise<File[]> {
  return Promise.all(files.map((f) => shrinkPhoto(f, opts, codec)));
}

/** Replace the File under `field` in `form` with its shrunk version (no-op when the field holds no file). */
export async function shrinkFormPhoto(form: FormData, field: string, opts?: ShrinkOptions, codec?: PhotoCodec): Promise<void> {
  const file = form.get(field);
  if (!(file instanceof File) || file.size === 0) return;
  const shrunk = await shrinkPhoto(file, opts, codec);
  if (shrunk !== file) form.set(field, shrunk, shrunk.name);
}

type BitmapImage = DecodedImage & { bitmap: ImageBitmap };

/** createImageBitmap with `imageOrientation: "from-image"` (EXIF applied) and a canvas JPEG encode. */
export const browserCodec: PhotoCodec = {
  async decode(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => createImageBitmap(file));
    const img: BitmapImage = { width: bitmap.width, height: bitmap.height, bitmap, close: () => bitmap.close() };
    return img;
  },
  async encode(image, size, quality) {
    const { bitmap } = image as BitmapImage;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No 2D canvas.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      return canvas.convertToBlob({ type: "image/jpeg", quality });
    }
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D canvas.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode the photo."))), "image/jpeg", quality),
    );
  },
};
