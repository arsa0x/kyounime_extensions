// @ts-check

// Otakudesu's own player pages (".../dstream/<name>/?id=..."). The page holds
// the video address in its inline script, so no JavaScript has to run.

import { absoluteUrl, formatOf, parseHttpUrl } from "../../shared/tools/media.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const MAX_REDIRECTS = 3;

/** Where players keep the address: a `videoURL` constant or a `file:` option. */
const PATTERNS = [
  /\bvideoURL\s*=\s*["']([^"']+)["']/g,
  /["']?\bfile\b["']?\s*:\s*["']([^"']+)["']/g,
];

/** `<source type>` values: they name the format when the address has no extension. */
const SOURCE_TYPES = new Map([
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["application/x-mpegurl", "hls"],
  ["application/vnd.apple.mpegurl", "hls"],
  ["application/dash+xml", "dash"],
]);

/** @param {string} url */
export function isDesustream(url) {
  const parsed = parseHttpUrl(url);
  return (
    parsed !== null &&
    parsed.protocol === "https:" &&
    parsed.pathname.startsWith("/dstream/")
  );
}

/** @param {string} html @param {string} name */
function attribute(html, name) {
  return new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(html)?.[1];
}

/** @param {string} value */
function unescapeUrl(value) {
  return value.replace(/\\\//g, "/").replace(/&amp;/g, "&");
}

/**
 * The first video in a player page, as an absolute URL and its format.
 * @param {string} html
 * @param {string} pageUrl
 */
export function extractVideo(html, pageUrl) {
  for (const pattern of PATTERNS) {
    for (const match of html.matchAll(pattern)) {
      const url = absoluteUrl(pageUrl, unescapeUrl(match[1]));
      // Skip thumbnails and subtitle tracks that also use `file:`.
      const format = url && formatOf(url);
      if (url && format) return { url, format };
    }
  }

  for (const [tag] of html.matchAll(/<source\b[^>]*>/gi)) {
    const src = attribute(tag, "src");
    const url = src && absoluteUrl(pageUrl, unescapeUrl(src));
    const type = attribute(tag, "type")?.toLowerCase() ?? "";
    const format = url && (SOURCE_TYPES.get(type) ?? formatOf(url));
    if (url && format) return { url, format };
  }

  return null;
}

/**
 * @param {import("@kyounime").MediaSource} source
 * @returns {Promise<import("@kyounime").MediaSource | null>}
 */
export async function resolveDesustream({ url, label, headers }) {
  if (!isDesustream(url)) return null;

  const referer = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "referer");
  /** @type {Record<string, string>} */
  const request = { "user-agent": USER_AGENT };
  if (referer) request.referer = referer[1];

  let pageUrl = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = parseHttpUrl(pageUrl);
    if (!target || target.protocol !== "https:") throw new Error(`not an https address: ${pageUrl}`);

    // Throws, naming the origin, when it is not in allowed_origins.
    const response = await new Http(target.origin, { headers: request }).get(target.pathname + target.search);

    if (response.statusCode >= 300 && response.statusCode < 400) {
      const next = absoluteUrl(pageUrl, response.headers.location ?? "");
      if (!next) throw new Error(`HTTP ${response.statusCode} without a usable location`);
      pageUrl = next;
      continue;
    }

    if (!response.ok) throw new Error(`player page answered HTTP ${response.statusCode}`);

    const video = extractVideo(response.text, pageUrl);
    if (!video) throw new Error(`no video address in ${target.pathname} (player layout not supported yet)`);

    return {
      url: video.url,
      format: /** @type {"hls" | "dash" | "mp4" | "webm"} */ (video.format),
      ...(label ? { label } : {}),
      headers: { referer: pageUrl, "user-agent": USER_AGENT },
    };
  }

  throw new Error("the player page redirected too many times");
}
