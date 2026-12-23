// @ts-check

// Vidhide embed pages (odvidhide.com). Ported from the resolver that used to
// live inside the app. The app asks this package for every page whose host is
// listed in `resolve_hosts`; it never learns anything about Vidhide itself.

import { absoluteUrl, extractStream, formatOf, splitUrl } from "./extract.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Redirects followed by hand (the host never follows them itself). */
const MAX_REDIRECTS = 3;

/**
 * Request headers for the embed page: what the app shared plus a browser
 * User-Agent, unless one was given.
 * @param {Record<string, string> | undefined} shared
 */
function pageHeaders(shared) {
  /** @type {Record<string, string>} */
  const headers = { "user-agent": USER_AGENT };

  for (const [name, value] of Object.entries(shared ?? {})) {
    headers[name.toLowerCase()] = value;
  }

  return headers;
}

/**
 * Fetches the embed page, following redirects within the hosts this package
 * claims. Returns the final URL too, since relative stream URLs and the
 * playback headers depend on it.
 * @param {string} startUrl
 * @param {Record<string, string>} headers
 */
async function fetchPage(startUrl, headers) {
  let url = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = splitUrl(url);

    if (!target) throw new Error(`not an http(s) address: ${url}`);

    /** @type {HttpResponse} */
    let response;

    try {
      response = await new Http(target.origin, { headers }).get(target.pathAndQuery);
    } catch (error) {
      if (hop > 0) {
        throw new Error(`the page redirected to ${target.host}, which this resolver does not handle`);
      }

      throw error;
    }

    const location = response.headers.location;

    if (response.statusCode >= 300 && response.statusCode < 400 && location) {
      const next = absoluteUrl(url, location);

      if (!next) throw new Error("the page redirected to an unusable address");

      url = next;
      continue;
    }

    if (!response.ok) throw new Error(`embed page answered HTTP ${response.statusCode}`);

    return { url, html: response.text };
  }

  throw new Error("the embed page redirected too many times");
}

/** @type {import("@extension").Extension} */
export default {
  async resolve({ url, label, headers }) {
    const { url: pageUrl, html } = await fetchPage(url, pageHeaders(headers));
    const stream = extractStream(html, pageUrl);

    if (!stream) throw new Error("no stream found in the embed page");

    const page = splitUrl(pageUrl);
    const format = formatOf(stream);

    // Only the playback headers Vidhide's CDN expects. The source's cookies and
    // tokens were never given to this package.
    return {
      url: stream,
      ...(format ? { format } : {}),
      ...(label ? { label } : {}),
      headers: {
        referer: pageUrl,
        origin: page ? page.origin : "",
        "user-agent": USER_AGENT,
      },
    };
  },
};
