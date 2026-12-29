// @ts-check

import { resolveVidhide } from "../../shared/resolvers/vidhide/index";
import { resolveDesustream } from "./desustream.js";

// Otakudesu (Indonesian subbed anime). Ported from the Dart OtakudesuSource.

const BASE_URL = "https://otakudesu.host";
const USER_AGENT =
  "Mozilla/5.0 (Android 13; Mobile; rv:156.0) Gecko/156.0 Firefox/156.0";

/**
 * The two ajax action hashes rotate, so they are read from the episode page's
 * inline script; the constants below are only a fallback.
 * @param {string} html
 */
function ajaxActions(html) {
  const nonce = /data\s*:\s*\{\s*action\s*:\s*["']([0-9a-f]{32})["']\s*\}/.exec(
    html,
  );
  const stream = /nonce\s*:[^{}]*?action\s*:\s*["']([0-9a-f]{32})["']/.exec(
    html,
  );
  return {
    nonce: nonce?.[1] ?? NONCE_ACTION,
    stream: stream?.[1] ?? STREAM_ACTION,
  };
}

// WordPress ajax actions the site uses to hand out a nonce and to resolve a
// mirror into its embed URL. They are site specific and may change.
const NONCE_ACTION = "aa1208d27f29ca340c92c66d1926f13f";
const STREAM_ACTION = "2a3505c93b0035d3f455df82bf976b84";
const AJAX_PATH = "/wp-admin/admin-ajax.php";

/** How many mirrors are resolved at the same time. */
const MIRROR_CONCURRENCY = 4;

const http = new Http(BASE_URL, { headers: { "user-agent": USER_AGENT } });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * GET that follows same-site redirects (the host never follows them itself;
 * for example `/ongoing-anime/page/1/` redirects to `/ongoing-anime/`).
 * @param {string} path
 * @param {Record<string, string | number>} [query]
 */
async function get(path, query) {
  for (let hop = 0; hop < 4; hop++) {
    // Do not pass an explicit `undefined` for the optional native
    // options argument. QuickJS CLI accepts it, but the Flutter-hosted
    // binding may try to convert it into an Object before applying Opt.
    const response =
      hop === 0 && query
        ? await http.get(path, { query })
        : await http.get(path);

    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = response.headers["location"];
      if (!location)
        throw new Error(
          `HTTP ${response.statusCode} without a location (${path})`,
        );
      if (!location.startsWith("/") && !location.startsWith(BASE_URL)) {
        throw new Error(`redirected to another site: ${location}`);
      }
      path = location.startsWith(BASE_URL)
        ? location.slice(BASE_URL.length)
        : location;
      continue;
    }

    if (!response.ok)
      throw new Error(`HTTP ${response.statusCode} for ${path}`);
    return response;
  }

  throw new Error(`too many redirects for ${path}`);
}

/**
 * "https://otakudesu.show/anime/some-title/" -> "some-title"
 * @param {string} url
 */
function idFromUrl(url) {
  return url.split("?")[0].split("#")[0].split("/").filter(Boolean).pop() ?? "";
}

/**
 * Value of a `<p><b>Label</b>: value</p>` row inside `root`.
 * @param {Element} root
 * @param {string} label
 */
function findRow(root, label) {
  for (const p of root.select("p")) {
    const b = p.selectFirst("b");
    if (b && b.normalizedText === label) return p;
  }
  return undefined;
}

/**
 * @param {Element} root
 * @param {string} label
 */
function field(root, label) {
  const row = findRow(root, label);
  const b = row?.selectFirst("b");
  if (!row || !b) return "";
  return row.normalizedText
    .replace(b.normalizedText, "")
    .replace(/^\s*:\s*/, "")
    .trim();
}

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * The runtime has no atob/TextDecoder, so decode base64 + UTF-8 by hand.
 * @param {string} input
 */
function decodeBase64(input) {
  const bytes = [];
  let buffer = 0;
  let bits = 0;

  for (const char of input.replace(/[^A-Za-z0-9+/]/g, "")) {
    buffer = ((buffer << 6) | BASE64.indexOf(char)) & 0xffffff;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }

  try {
    return decodeURIComponent(
      bytes.map((byte) => "%" + byte.toString(16).padStart(2, "0")).join(""),
    );
  } catch {
    return String.fromCharCode(...bytes); // not valid UTF-8: fall back to Latin-1
  }
}

/** @returns {import("@kyounime").ContentSummary} */
function parseSummary(/** @type {Element} */ el) {
  const url = el.selectFirst(".thumb a")?.attr("href") ?? "";

  return {
    id: idFromUrl(url),
    title: el.selectFirst("h2.jdlflm")?.normalizedText ?? "",
    poster: el.selectFirst(".thumb a .thumbz img")?.attr("src"),
    url: url || undefined,
  };
}

/** @param {string} path @param {number} page */
async function listing(path, page) {
  const response = await get(page <= 1 ? path : `${path}page/${page}/`);
  const doc = new Document(response.text);

  /** @type {import("@kyounime").ContentSummary[]} */
  const items = doc
    .select(".rapi .venz ul li .detpost")
    .map(parseSummary)
    .filter((item) => item.id !== "" && item.title !== "");

  return {
    items,
    has_next: doc.selectFirst("a.next.page-numbers") !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export default /** @type {import("@extension").Extension} */ ({
  ongoing({ page }) {
    return listing("/ongoing-anime/", page);
  },

  complete({ page }) {
    return listing("/complete-anime/", page);
  },

  async search({ query }) {
    // The site's search is not paginated.
    const response = await get("/", { s: query, post_type: "anime" });
    const doc = new Document(response.text);

    /** @type {import("@kyounime").ContentSummary[]} */
    const items = [];

    for (const el of doc.select("ul.chivsrc li")) {
      const link = el.selectFirst("h2 a");
      const url = link?.attr("href") ?? "";
      const title = link?.normalizedText ?? "";
      if (!url || !title) continue;

      items.push({
        id: idFromUrl(url),
        title,
        poster: el.selectFirst("img")?.attr("src"),
        url,
      });
    }

    return { items, has_next: false };
  },

  async genres(_param) {
    const response = await get("/genre-list/");
    return new Document(response.text).select("ul.genres li a").map((el) => ({
      id: el.attr("href"),
      name: el.text,
    }));
  },

  async genre_search({ genre_id, page }) {
    const response = await get(
      page > 1 ? `${genre_id}/page/${page}/` : genre_id,
    );
    const docs = new Document(response.text);

    return {
      items: docs.select(".venser .page .col-anime-con").map((el) => {
        const ttl = el.selectFirst(".col-anime-title a");
        return {
          id: idFromUrl(ttl?.attr("href") ?? ""),
          title: ttl?.text,
          poster: el.selectFirst(".col-anime-cover img")?.attr("src"),
          url: ttl?.attr("href"),
        };
      }),
      has_next: docs.selectFirst("a.next.page-numbers") !== undefined,
    };
  },

  async details({ id }) {
    const response = await get(`/anime/${id}/`);
    const root = new Document(response.text).selectFirst(".venser");
    if (!root) throw new Error("anime detail not found (layout changed?)");

    const paragraphs = (root.selectFirst("div.sinopc")?.select("p") ?? [])
      .map((p) => p.normalizedText)
      .filter((text) => text !== "");

    const genres = (findRow(root, "Genre")?.select("a") ?? [])
      .map((a) => a.normalizedText)
      .filter((text) => text !== "");

    // The first .episodelist is a "recommended" strip; the full list is the second.
    const lists = root.select(".episodelist");
    const list = lists.length > 1 ? lists[1] : undefined;

    /** @type {import("@kyounime").Episode[]} */
    const episodes = [];

    for (const li of list?.select("ul li") ?? []) {
      const anchor = li.selectFirst("a");
      const url = anchor?.attr("href") ?? "";
      if (!anchor || !url) continue;

      const title = anchor.normalizedText;
      const number = /episode\s+(\d+(?:\.\d+)?)/i.exec(title);

      episodes.push({
        id: idFromUrl(url),
        title,
        number: number ? Number(number[1]) : undefined,
        date: li.selectFirst(".zeebr")?.normalizedText || undefined,
      });
    }

    return {
      id,
      title: field(root, "Judul") || id,
      poster: root.selectFirst("img")?.attr("src"),
      description: paragraphs.length ? paragraphs.join("\n\n") : undefined,
      status: field(root, "Status") || undefined,
      genres,
      url: `${BASE_URL}/anime/${id}/`,
      // The site lists newest first; return oldest first.
      episodes: episodes.reverse(),
    };
  },

  async media({ episode_id }) {
    const episodeUrl = `${BASE_URL}/episode/${episode_id}/`;
    const response = await get(`/episode/${episode_id}/`);
    const doc = new Document(response.text);

    /** @type {{ server: string, quality: string, payload: string }[]} */
    const mirrors = [];

    for (const list of doc.select("div.mirrorstream ul")) {
      const quality =
        ["360p", "480p", "720p", "1080p"].find((q) => list.hasClass(`m${q}`)) ??
        "unknown";

      for (const link of list.select("li a[data-content]")) {
        const payload = (link.attr("data-content") ?? "").trim();
        if (payload)
          mirrors.push({
            server: link.normalizedText || "Server",
            quality,
            payload,
          });
      }
    }

    if (mirrors.length === 0) return [];

    const headers = {
      origin: BASE_URL,
      referer: episodeUrl,
      "user-agent": USER_AGENT,
    };

    const actions = ajaxActions(response.text);

    // One nonce serves every mirror of this episode.
    const nonceResponse = await http.postForm(AJAX_PATH, {
      form: { action: actions.nonce },
      headers,
    });
    const nonce = JSON.parse(nonceResponse.text).data;
    if (!nonce)
      throw new Error("the site did not return a nonce (ajax action changed?)");

    /** @type {import("@kyounime").MediaSource[] | undefined[]} */
    const resolved = new Array(mirrors.length).fill(undefined);
    /** @type {string[]} */
    const failures = [];
    let next = 0;

    // Resolve a few mirrors at a time; a bad mirror is skipped, not fatal.
    const worker = async () => {
      while (next < mirrors.length) {
        const index = next++;
        const mirror = mirrors[index];

        try {
          const fields = JSON.parse(decodeBase64(mirror.payload));
          const reply = await http.postForm(AJAX_PATH, {
            form: { ...fields, action: actions.stream, nonce },
            headers,
          });
          const html = decodeBase64(JSON.parse(reply.text).data);
          const embed = new Document(html).selectFirst("iframe")?.attr("src");
          if (!embed) throw new Error("no iframe in the response");

          resolved[index] = {
            url: embed,
            label: `${mirror.server} ${mirror.quality}`,
            headers: { referer: episodeUrl },
          };
        } catch (error) {
          failures.push(`${mirror.server} ${mirror.quality}: ${error}`);
        }
      }
    };

    await Promise.all(
      Array.from(
        { length: Math.min(MIRROR_CONCURRENCY, mirrors.length) },
        worker,
      ),
    );

    const found = /** @type {import("@kyounime").MediaSource[]} */ (
      resolved.filter((source) => source !== undefined)
    );

    if (found.length === 0)
      throw new Error(
        `no mirror could be resolved: ${failures.slice(0, 3).join("; ")}`,
      );

    return found;
  },

  // Otakudesu's own players and Vidhide; other mirrors return null.
  async resolve(source) {
    return (await resolveDesustream(source)) ?? (await resolveVidhide(source));
  },
});
