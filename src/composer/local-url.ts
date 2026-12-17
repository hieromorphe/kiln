/** Returned when a model asks for anything that is not already in the drop. */
export const MISSING_RESOURCE_URL = "data:application/octet-stream;base64,";

const IMAGE_EXT = /\.(png|jpe?g|webp|tif|tiff)$/i;

function leafName(value: string): string {
  const clean = value.split("?")[0]?.split("#")[0]?.replaceAll("\\", "/").replace(/^["']|["']$/g, "") ?? value;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  return (decoded.split("/").pop() ?? decoded).trim().toLowerCase();
}

/**
 * Match a texture name from an MTL or glTF against files in the drop.
 * Scanners often write `uuid` in the model and `uuid.jpg` on disk.
 */
export function findPackedFile(requested: string, files: ReadonlyMap<string, string>): string | undefined {
  if (!requested || requested.startsWith("data:") || requested.startsWith("blob:")) return undefined;
  const leaf = leafName(requested);
  if (!leaf) return undefined;
  const direct = files.get(leaf) ?? files.get(`./${leaf}`);
  if (direct) return direct;
  const stem = leaf.replace(IMAGE_EXT, "");
  let fallback: string | undefined;
  for (const [name, packed] of files) {
    const candidate = leafName(name);
    if (candidate === leaf || name.endsWith(`/${leaf}`)) return packed;
    const candidateStem = candidate.replace(IMAGE_EXT, "");
    if (!stem || candidateStem !== stem) continue;
    if (/\.jpe?g$/i.test(candidate)) return packed;
    fallback ??= packed;
  }
  return fallback;
}

/**
 * glTF and MTL files can name any URL. Remote addresses stay on this page.
 * Blob URLs are kept: glTF creates them for images packed inside a GLB, and a
 * model file cannot point one at another site.
 */
export function localResourceUrl(
  url: string,
  lookup: (url: string) => string | undefined,
  ownBlobs: ReadonlySet<string>,
): string {
  if (!url) return MISSING_RESOURCE_URL;
  // Blob URLs are created in this page, including the ones glTF makes for images
  // already stored inside a GLB. They never start a network request.
  if (url.startsWith("blob:")) return url;
  if (url.startsWith("data:")) return safeDataUrl(url) ? url : MISSING_RESOURCE_URL;
  return lookup(url) ?? MISSING_RESOURCE_URL;
}

function safeDataUrl(url: string): boolean {
  const comma = url.indexOf(",");
  if (comma < 5 || comma > 180) return false;
  const header = url.slice(5, comma).toLowerCase().split(";")[0]?.trim() ?? "";
  if (!header) return false;
  if (header.includes("html") || header.includes("script") || header.includes("xml") || header.includes("svg")) return false;
  return header.startsWith("image/") || header.startsWith("application/") || header.startsWith("model/");
}
