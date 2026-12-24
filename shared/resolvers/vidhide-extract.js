// @ts-check

// Finding the stream inside a Vidhide embed page. Pure functions only (no
// host globals), so they can be tested in Node against saved pages.

/** Keys that hold the stream, best first. */
const STREAM_KEYS = ["hls4", "hls3", "hls2", "file"];

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Splits an http(s) URL. There is no `URL` class in the extension runtime.
 * @param {string} url
 * @returns {{ scheme: string, origin: string, host: string, path: string, query: string, pathAndQuery: string } | null}
 */
export function splitUrl(url) {
  const match = /^(https?):\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(#.*)?$/i.exec(
    String(url).trim(),
  );

  // No credentials in the authority (`user:pass@host`).
  if (!match || match[2].includes("@")) return null;

  const scheme = match[1].toLowerCase();
  const host = match[2].toLowerCase();
  const path = match[3] || "/";
  const query = match[4] || "";

  return {
    scheme,
    origin: `${scheme}://${host}`,
    host,
    path,
    query,
    pathAndQuery: path + query,
  };
}

/**
 * Resolves `value` against the page it was found on. Anything that is not an
 * http(s) address (`javascript:`, `data:`, ...) gives `null`.
 * @param {string} base An absolute http(s) URL.
 * @param {string} value
 * @returns {string | null}
 */
export function absoluteUrl(base, value) {
  const target = String(value).trim();
  const page = splitUrl(base);

  if (!target || !page) return null;

  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return splitUrl(target) ? target : null;
  }

  if (target.startsWith("//")) {
    const absolute = `${page.scheme}:${target}`;
    return splitUrl(absolute) ? absolute : null;
  }

  if (target.startsWith("/")) return page.origin + target;

  const directory = page.path.slice(0, page.path.lastIndexOf("/") + 1);
  /** @type {string[]} */
  const segments = [];

  for (const segment of (directory + target).split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== ".") segments.push(segment);
  }

  return page.origin + segments.join("/");
}

/** @param {string} url */
export function isHlsText(url) {
  const lower = url.toLowerCase();

  return lower.includes("/hls") && lower.includes("master.txt");
}

/**
 * The format to report for a stream URL, or `undefined` to let the app work
 * it out. Vidhide serves HLS playlists as `.../master.txt`, which the app
 * cannot recognize by itself.
 * @param {string} url
 * @returns {"hls" | "dash" | "mp4" | "webm" | undefined}
 */
export function formatOf(url) {
  const path = (splitUrl(url)?.path ?? "").toLowerCase();

  if (path.endsWith(".m3u8") || (path.includes("/hls") && path.endsWith("/master.txt"))) {
    return "hls";
  }
  if (path.endsWith(".mpd")) return "dash";
  if (path.endsWith(".mp4") || path.endsWith(".m4v")) return "mp4";
  if (path.endsWith(".webm")) return "webm";

  return undefined;
}

/**
 * @param {number} value
 * @param {number} radix 2 to 62
 */
function encodeBase(value, radix) {
  if (value === 0) return "0";

  let encoded = "";

  for (let rest = value; rest > 0; rest = Math.floor(rest / radix)) {
    encoded = DIGITS[rest % radix] + encoded;
  }

  return encoded;
}

/**
 * What a JavaScript string literal means, for the escapes a packer produces.
 * The page's own unpacker works on the evaluated string, so words glued to an
 * escape (`\\nvar`) only separate after this.
 * @param {string} text The text between the quotes.
 */
function unescapeLiteral(text) {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g, (_, escape) => {
    switch (escape[0]) {
      case "n": return "\n";
      case "r": return "\r";
      case "t": return "\t";
      case "b": return "\b";
      case "f": return "\f";
      case "v": return "\v";
      case "0": return "\0";
      case "x":
      case "u":
        return escape.length > 1 ? String.fromCharCode(parseInt(escape.slice(1), 16)) : escape;
      case "\n":
      case "\r":
      case "\u2028":
      case "\u2029":
        return "";
      default:
        return escape;
    }
  });
}

/**
 * Undoes the common Dean Edwards packer call:
 * `}('payload', radix, count, 'word|list'.split('|'), ...)`.
 * @param {string} script
 * @returns {string[]}
 */
export function unpackPacked(script) {
  const patterns = [
    /\}\s*\(\s*'(.*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'(.*?)'\s*\.split\(\s*'\|'\s*\)/gs,
    /\}\s*\(\s*"(.*?)"\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*"(.*?)"\s*\.split\(\s*"\|"\s*\)/gs,
  ];
  /** @type {string[]} */
  const unpacked = [];

  for (const pattern of patterns) {
    for (const match of script.matchAll(pattern)) {
      const radix = Number(match[2]);
      const count = Number(match[3]);

      if (!(radix >= 2 && radix <= 62) || count > 100_000) continue;

      const words = unescapeLiteral(match[4]).split("|");
      // A Map: a word like "constructor" must not hit Object.prototype.
      const dictionary = new Map();

      for (let index = 0; index < count; index++) {
        if (words[index]) dictionary.set(encodeBase(index, radix), words[index]);
      }

      unpacked.push(
        unescapeLiteral(match[1]).replace(
          /\b[0-9A-Za-z]+\b/g,
          (token) => dictionary.get(token) ?? token,
        ),
      );
    }
  }

  return unpacked;
}

/**
 * Every `hls4` / `hls3` / `hls2` / `file` value in `text`, with its priority
 * (lower is better). `file` only counts when it points at an HLS playlist.
 * Quotes may be escaped, as in a payload that was unpacked from a string.
 * @param {string} text
 * @returns {{ priority: number, value: string }[]}
 */
export function findCandidates(text) {
  /** @type {{ priority: number, value: string }[]} */
  const found = [];

  STREAM_KEYS.forEach((key, priority) => {
    const pattern = new RegExp(
      `\\\\?["']?${key}\\\\?["']?\\s*:\\s*\\\\?["']((?:[^"'\\\\]|\\\\/)+)\\\\?["']`,
      "gis",
    );

    for (const match of text.matchAll(pattern)) {
      // `https:\/\/host/a` is how JSON writes a slash.
      const value = match[1].replace(/\\\//g, "/").trim();

      if (!value) continue;
      if (key === "file" && !value.toLowerCase().includes(".m3u8") && !isHlsText(value)) {
        continue;
      }

      found.push({ priority, value });
    }
  });

  return found;
}

/**
 * The best stream URL on the page, as an absolute http(s) URL.
 * @param {string} html
 * @param {string} pageUrl The page's final URL, to resolve relative values.
 * @returns {string | null}
 */
export function extractStream(html, pageUrl) {
  /** @type {{ priority: number, value: string }[]} */
  const candidates = [];

  for (const script of html.matchAll(/<script\b[^>]*>(.*?)<\/script\s*>/gis)) {
    candidates.push(...findCandidates(script[1]));

    for (const unpacked of unpackPacked(script[1])) {
      candidates.push(...findCandidates(unpacked));
    }
  }

  candidates.push(...findCandidates(html));

  // Sorting by priority only; equal priorities keep document order.
  const ranked = candidates
    .map((candidate, order) => ({ ...candidate, order }))
    .sort((a, b) => a.priority - b.priority || a.order - b.order);

  for (const { value } of ranked) {
    const resolved = absoluteUrl(pageUrl, value);

    if (resolved) return resolved;
  }

  return null;
}
