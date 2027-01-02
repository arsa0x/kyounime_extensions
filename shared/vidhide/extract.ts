// @ts-check

import { unpackPacked } from "../tools/unpack.js";
import { absoluteUrl } from "../tools/media.js";

/** Keys that hold the stream, best first. */
const STREAM_KEYS = ["hls4", "hls3", "hls2", "file"];

/** @param {string} url */
export function isHlsText(url: string) {
  const lower = url.toLowerCase();

  return lower.includes("/hls") && lower.includes("master.txt");
}

/**
 * Every `hls4` / `hls3` / `hls2` / `file` value in `text`, with its priority
 * (lower is better). `file` only counts when it points at an HLS playlist.
 * Quotes may be escaped, as in a payload that was unpacked from a string.
 * @param {string} text
 * @returns {{ priority: number, value: string }[]}
 */
export function findCandidates(text: string) {
  /** @type {{ priority: number, value: string }[]} */
  const found: { priority: number; value: string }[] = [];

  STREAM_KEYS.forEach((key, priority) => {
    const pattern = new RegExp(
      `\\\\?["']?${key}\\\\?["']?\\s*:\\s*\\\\?["']((?:[^"'\\\\]|\\\\/)+)\\\\?["']`,
      "gis",
    );

    for (const match of text.matchAll(pattern)) {
      // `https:\/\/host/a` is how JSON writes a slash.
      const value = match[1].replace(/\\\//g, "/").trim();

      if (!value) continue;
      if (
        key === "file" &&
        !value.toLowerCase().includes(".m3u8") &&
        !isHlsText(value)
      ) {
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
export function extractStream(html: string, pageUrl: string) {
  /** @type {{ priority: number, value: string }[]} */
  const candidates: { priority: number; value: string }[] = [];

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
