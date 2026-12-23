// @ts-check

// Vidhide embed pages, shared by every extension whose mirrors use them.
// Ported from the Rust Core resolver. Extensions that use this module must list
// "https://odvidhide.com" and "https://*.odvidhide.com" in allowed_origins, and
// need a version bump whenever this file changes.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Source headers that an embed page legitimately needs. */
const FORWARDED = ["referer", "origin", "user-agent", "accept-language"];

const MAX_REDIRECTS = 5;

/**
 * Splits an absolute http(s) URL. The runtime has no `URL` class.
 * @param {string} value
 */
function parseUrl(value) {
  const match = /^(https?):\/\/([^/?#\s\\]+)([^?#]*)(\?[^#]*)?/i.exec(value);
  if (!match) return undefined;

  const scheme = match[1].toLowerCase();
  const authority = match[2].toLowerCase();
  if (authority.includes("@")) return undefined;

  return {
    origin: `${scheme}://${authority.replace(scheme === "https" ? /:443$/ : /:80$/, "")}`,
    host: authority.replace(/:\d*$/, ""),
    path: match[3] || "/",
    query: match[4] ?? "",
  };
}

/** Removes "." and ".." segments. @param {string} path */
function normalizePath(path) {
  /** @type {string[]} */
  const out = [];
  const segments = path.split("/").slice(1);

  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === "." || segment === "..") {
      if (segment === "..") out.pop();
      if (last) out.push("");
    } else {
      out.push(segment);
    }
  });

  return `/${out.join("/")}`;
}

/**
 * Resolves `value` against `base`. Only http(s) results are returned.
 * @param {string} base
 * @param {string} value
 * @returns {string | undefined}
 */
export function joinUrl(base, value) {
  const from = parseUrl(base);
  let target = value.trim().split("#")[0];
  if (!from || !target) return undefined;

  if (/^[a-z][a-z\d+.-]*:/i.test(target)) {
    // Already absolute.
  } else if (target.startsWith("//")) {
    target = `${from.origin.split("//")[0]}${target}`;
  } else if (target.startsWith("/")) {
    target = from.origin + target;
  } else if (target.startsWith("?")) {
    target = from.origin + from.path + target;
  } else {
    target = from.origin + from.path.replace(/[^/]*$/, "") + target;
  }

  const url = parseUrl(target);
  return url && url.origin + normalizePath(url.path) + url.query;
}

/**
 * Whether `url` is an embed page this resolver understands.
 * @param {string} url
 */
export function isVidhide(url) {
  const parsed = parseUrl(url);
  return (
    parsed !== undefined &&
    parsed.origin.startsWith("https://") &&
    (parsed.host === "odvidhide.com" || parsed.host.endsWith(".odvidhide.com"))
  );
}

/**
 * Unpacks Dean Edwards Packer calls:
 * }('payload', radix, count, 'word|list'.split('|'), ...)
 * @param {string} script
 */
export function unpack(script) {
  const patterns = [
    /\}\s*\(\s*'(.*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'(.*?)'\s*\.split\(\s*'\|'\s*\)/gs,
    /\}\s*\(\s*"(.*?)"\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*"(.*?)"\s*\.split\(\s*"\|"\s*\)/gs,
  ];
  const digits =
    "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

  /** @param {number} value @param {number} radix @returns {string} */
  const encode = (value, radix) =>
    (value >= radix ? encode(Math.floor(value / radix), radix) : "") +
    digits[value % radix];

  /** @type {string[]} */
  const unpacked = [];

  for (const pattern of patterns) {
    for (const [, payload, rawRadix, rawCount, list] of script.matchAll(pattern)) {
      const radix = Number(rawRadix);
      const count = Number(rawCount);
      if (radix < 2 || radix > 62 || count > 100000) continue;

      const words = list.split("|");
      const dictionary = new Map();
      for (let i = 0; i < Math.min(count, words.length); i++) {
        if (words[i]) dictionary.set(encode(i, radix), words[i]);
      }

      unpacked.push(
        payload.replace(/\b[0-9A-Za-z]+\b/g, (token) => dictionary.get(token) ?? token),
      );
    }
  }

  return unpacked;
}

/** An HLS playlist served as text. @param {string} url */
function isHlsText(url) {
  const path = (parseUrl(url)?.path ?? "").toLowerCase();
  return path.includes("/hls") && path.endsWith("/master.txt");
}

/**
 * The best stream URL in an embed page: hls4, hls3, hls2, then an HLS `file`,
 * in that order across the whole document.
 * @param {string} html
 * @param {string} pageUrl
 */
export function extractStream(html, pageUrl) {
  /** @type {string[]} */
  const texts = [];
  for (const [, script] of html.matchAll(/<script\b[^>]*>(.*?)<\/script\s*>/gis)) {
    texts.push(script, ...unpack(script));
  }
  texts.push(html);

  for (const key of ["hls4", "hls3", "hls2", "file"]) {
    const pattern = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`, "gis");

    for (const text of texts) {
      for (const match of text.matchAll(pattern)) {
        const value = match[1].trim();
        const lower = value.toLowerCase();
        const hls =
          lower.includes(".m3u8") ||
          (lower.includes("/hls") && lower.includes("master.txt"));
        if (key === "file" && !hls) continue;

        const url = joinUrl(pageUrl, value);
        if (url) return url;
      }
    }
  }

  return undefined;
}

/**
 * Fetches `pageUrl`. The host never follows redirects, and only origins in
 * `allowed_origins` are reachable.
 * @param {string} pageUrl
 * @param {Record<string, string>} headers
 */
async function fetchPage(pageUrl, headers) {
  let current = pageUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = parseUrl(current);
    if (!url || !current.toLowerCase().startsWith("https://")) {
      throw new Error("Vidhide redirected to a non-https address");
    }

    const response = await new Http(url.origin).get(url.path + url.query, { headers });

    if (response.statusCode >= 300 && response.statusCode < 400) {
      const next = joinUrl(current, response.headers["location"] ?? "");
      if (!next) throw new Error(`Vidhide HTTP ${response.statusCode} without a location`);
      current = next;
      continue;
    }

    if (!response.ok) throw new Error(`Vidhide returned HTTP ${response.statusCode}`);
    return { html: response.text, url: current };
  }

  throw new Error("Vidhide redirected too many times");
}

/**
 * The stream behind a Vidhide embed page, or `null` for any other page.
 * @param {import("@kyounime").MediaSource} source
 * @returns {Promise<import("@kyounime").MediaSource | null>}
 */
export async function resolveVidhide(source) {
  if (!isVidhide(source.url)) return null;

  /** @type {Record<string, string>} */
  const headers = { "user-agent": USER_AGENT };
  for (const [name, value] of Object.entries(source.headers ?? {})) {
    if (FORWARDED.includes(name.toLowerCase())) headers[name.toLowerCase()] = value;
  }

  const page = await fetchPage(source.url, headers);
  const url = extractStream(page.html, page.url);
  if (!url) throw new Error("no stream found in the Vidhide page (layout changed?)");

  /** @type {import("@kyounime").MediaSource} */
  const stream = {
    url,
    headers: {
      referer: page.url,
      origin: /** @type {{ origin: string }} */ (parseUrl(page.url)).origin,
      "user-agent": USER_AGENT,
    },
  };
  if (source.label) stream.label = source.label;
  if (isHlsText(url)) stream.format = "hls";

  return stream;
}
