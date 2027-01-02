// @ts-check

// Vidhide embed pages, shared by every extension whose mirrors use them.
// Extensions that use this module must list "https://odvidhide.com" and
// "https://*.odvidhide.com" in allowed_origins, and need a version bump whenever
// this folder's Vidhide files change.

import type { MediaSource } from "@kyounime";
import { resolveVidhigh } from "./vidhigh.js";
import { extractStream } from "./extract.js";
import { absoluteUrl, formatOf, parseHttpUrl } from "../tools/media.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Redirects followed by hand (the host never follows them itself). */
const MAX_REDIRECTS = 3;

/** Source headers that an embed page legitimately needs. */
const FORWARDED = ["referer", "origin", "user-agent", "accept-language"];

/**
 * Request headers for the embed page. The extension sees every header of its
 * source, so cookies and tokens of the source site are left out here.
 * @param {Record<string, string> | undefined} source
 */
function pageHeaders(source: Record<string, string> | undefined) {
  /** @type {Record<string, string>} */
  const headers: Record<string, string> = { "user-agent": USER_AGENT };

  for (const [name, value] of Object.entries(source ?? {})) {
    const lower = name.toLowerCase();
    if (FORWARDED.includes(lower)) headers[lower] = value;
  }

  return headers;
}

/**
 * Fetches the embed page, following redirects within the extension's
 * allowed_origins. Returns the final URL too, since relative stream URLs and the
 * playback headers depend on it.
 * @param {string} startUrl
 * @param {Record<string, string>} headers
 */
async function fetchPage(startUrl: string, headers: Record<string, string>) {
  let url = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = parseHttpUrl(url);

    if (!target) throw new Error(`not an http(s) address: ${url}`);

    /** @type {HttpResponse} */
    let response;

    try {
      response = await new Http(target.origin, { headers }).get(
        target.pathname + target.search,
      );
    } catch (error) {
      if (hop > 0) {
        throw new Error(
          `the page redirected to ${target.host}, which is not in allowed_origins`,
        );
      }

      throw error;
    }

    log('[vidhide] page response', { host: target.host, status: response.statusCode, hop });
    const location = response.headers.location;

    if (response.statusCode >= 300 && response.statusCode < 400 && location) {
      const next = absoluteUrl(url, location);

      if (!next) throw new Error("the page redirected to an unusable address");

      url = next;
      continue;
    }

    if (!response.ok)
      throw new Error(`embed page answered HTTP ${response.statusCode}`);

    return { url, html: response.text };
  }

  throw new Error("the embed page redirected too many times");
}

/** @param {string} hostname */
function isVidhigh(hostname: string) {
  return ["vidhigh-stream.com", "vidhigh-embed.com"].some(
    (domain) => hostname === domain || hostname.endsWith("." + domain),
  );
}

/** @param {string} url */
export function isVidhide(url: string) {
  const parsed = parseHttpUrl(url);
  return (
    parsed !== null &&
    parsed.protocol === "https:" &&
    /^(?:[^:]+\.)?odvidhide\.com(?::443)?$/.test(parsed.host)
  );
}

/**
 * The stream behind a Vidhide embed page, or `null` for any other page.
 * @param {import("@kyounime").MediaSource} source
 * @returns {Promise<import("@kyounime").MediaSource | null>}
 */
export async function resolveVidhide({ url, label, headers }: MediaSource) {
  if (!isVidhide(url)) return null;
  log('[vidhide] resolving embed');

  const { url: pageUrl, html } = await fetchPage(url, pageHeaders(headers));

  const page = parseHttpUrl(pageUrl);

  if (!page) {
    throw new Error("invalid embed page URL");
  }

  let stream;

  if (
    isVidhigh(page.hostname)
  ) {
    stream = await resolveVidhigh(pageUrl);
  } else {
    stream = extractStream(html, pageUrl);
  }

  if (!stream) {
    throw new Error("no stream found in the embed page");
  }

  const format = formatOf(stream) ?? (isVidhigh(page.hostname) ? 'hls' : undefined);
  log('[vidhide] resolved', { host: Url.parse(stream).hostname, format });

  return {
    url: stream,
    ...(format ? { format } : {}),
    ...(label ? { label } : {}),
    headers: {
      referer: pageUrl,
      origin: page.origin,
      "user-agent": USER_AGENT,
    },
  };
}
