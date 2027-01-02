// @ts-check

/**
 * Parse an HTTP(S) URL using the host API. Reject credentials and other schemes.
 * @param {string} url
 * @param {string} [base]
 */
export function parseHttpUrl(url, base) {
  if (!url || !url.trim()) return null;
  try {
    const parsed = base === undefined ? Url.parse(url) : Url.parse(url, base);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    // Url.parse does not expose credentials separately.
    if (/^https?:\/\/[^/?#]*@/i.test(parsed.href)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** @param {string} base @param {string} value */
export function absoluteUrl(base, value) {
  return parseHttpUrl(value, base)?.href ?? null;
}

/** @param {string} url @returns {"hls" | "dash" | "mp4" | "webm" | undefined} */
export function formatOf(url) {
  const path = (parseHttpUrl(url)?.pathname ?? "").toLowerCase();
  if (path.endsWith(".m3u8") || (path.includes("/hls") && path.endsWith("/master.txt"))) return "hls";
  if (path.endsWith(".mpd")) return "dash";
  if (path.endsWith(".mp4") || path.endsWith(".m4v")) return "mp4";
  if (path.endsWith(".webm")) return "webm";
  return undefined;
}
