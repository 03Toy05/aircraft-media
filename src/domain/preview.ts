import sharp from "sharp";

type Image = { bytes: Uint8Array; mimeType: string };
const cache = new Map<string, Image>();
const pending = new Map<string, Promise<Image>>();
let size = 0;
const limit = 16 * 1024 * 1024;

// Call only after authorizing this request. Version IDs identify immutable bytes.
export async function getPreview(id: string, original: () => Promise<Image>): Promise<Image> {
  const hit = cache.get(id) ?? pending.get(id);
  if (hit) return hit;
  const task = (async () => {
    const source = await original();
    const bytes = await sharp(source.bytes, { limitInputPixels: 50000000 })
      .rotate().resize(480, 480, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 }).toBuffer().catch(() => null);
    if (!bytes || bytes.length >= source.bytes.length) return source;
    const image = { bytes, mimeType: "image/webp" };
    while (size + bytes.length > limit || cache.size >= 512) {
      const oldest = cache.keys().next().value!;
      size -= cache.get(oldest)!.bytes.length;
      cache.delete(oldest);
    }
    cache.set(id, image);
    size += bytes.length;
    return image;
  })();
  pending.set(id, task);
  try { return await task; } finally { pending.delete(id); }
}
