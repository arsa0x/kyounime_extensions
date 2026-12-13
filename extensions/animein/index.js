// @ts-check

// Animein uses a JSON API hosted separately from its public-facing website.
const API_ORIGIN = "https://xyz-api.animein.net";
const API_PREFIX = "/3/2";
const SITE_ORIGIN = "https://animeinweb.com";
const PAGE_SIZE = 60;
const EPISODE_PAGE_SIZE = 30;
const MAX_EPISODE_PAGES = 10;

const http = new Http(API_ORIGIN, {
  headers: {
    "user-agent":
      "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
    accept: "application/json, text/plain, */*",
  },
});

/**
 * Request an API endpoint and unwrap its JSON response.
 * @param {string} path
 * @param {Record<string, string | number>} [query]
 */
async function request(path, query) {
  const response = query
    ? await http.get(path, { query })
    : await http.get(path);

  if (!response.ok) {
    throw new Error(
      `Animein API returned HTTP ${response.statusCode} (${path})`,
    );
  }

  let payload;
  try {
    payload = JSON.parse(response.text);
  } catch {
    throw new Error("Animein returned an invalid JSON response");
  }

  if (payload?.error) {
    const message =
      typeof payload.error === "string" ? payload.error : payload.error.message;
    throw new Error(message || "Animein API reported an error");
  }

  if (payload?.data === undefined || payload.data === null) {
    throw new Error("Animein response does not contain data");
  }

  return payload.data;
}

/** @param {unknown} value */
function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** @param {unknown} value */
function asString(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

/**
 * Collapse repeated slashes in the URL path without touching the scheme,
 * authority, query, or fragment.
 * @param {string} value
 */
function normalizeUrlPath(value) {
  const match = value.match(
    /^([a-z][a-z\d+.-]*:\/\/[^/?#]+)(\/[^?#]*)?([?#].*)?$/i,
  );
  if (!match) return value;

  const [, origin, pathname = "", suffix = ""] = match;
  return `${origin}${pathname.replace(/\/{2,}/g, "/")}${suffix}`;
}

/**
 * The API returns a mixture of absolute, protocol-relative and root-relative
 * image/stream URLs.
 * @param {unknown} value
 */
function absoluteUrl(value) {
  const url = asString(value);
  if (!url) return undefined;

  let resolved;
  if (/^https?:\/\//i.test(url)) {
    resolved = url;
  } else if (url.startsWith("//")) {
    resolved = `https:${url}`;
  } else if (url.startsWith("/assets/")) {
    resolved = `${API_ORIGIN}${url}`;
  } else if (url.startsWith("/")) {
    resolved = `${SITE_ORIGIN}${url}`;
  } else {
    resolved = `${API_ORIGIN}/${url}`;
  }

  return normalizeUrlPath(resolved);
}

/** @param {any} item */
function parseSummary(item) {
  const id = asString(item?.id);
  const title = asString(item?.title);
  const poster = normalizeImageUrl(item?.image_poster);
  const banner = normalizeImageUrl(item?.image_cover);

  if (!id || !title) return undefined;

  return {
    id,
    title,
    poster,
    banner,
    url: `${SITE_ORIGIN}/anime/${encodeURIComponent(id)}`,
  };
}

/** @param {any} item */
function parseEpisode(item) {
  const id = asString(item?.id);
  if (!id) return undefined;

  const rawIndex = item?.index;
  const number =
    rawIndex === undefined || rawIndex === null ? undefined : Number(rawIndex);

  return {
    id,
    title:
      asString(item?.title) ||
      (number !== undefined ? `Episode ${number}` : undefined),
    number: Number.isFinite(number) ? number : undefined,
    date: asString(item?.key_time) || undefined,
  };
}

/**
 * Normalize image URLs returned by Animein's API.
 * @param {unknown} value
 */
function normalizeImageUrl(value) {
  const resolved = absoluteUrl(value);
  if (!resolved) return undefined;

  const normalized = resolved.replace(
    /^https:\/\/xyz-api\.animein\.net(?=\/|$)/i,
    "https://alpha-api.animein.net",
  );

  return normalizeUrlPath(normalized);
}

/** @param {any} item */
function parseGenres(item) {
  const raw = item?.genre;
  if (Array.isArray(raw)) {
    return raw.map(asString).filter((value) => value && value !== "-");
  }

  return asString(raw)
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value && value !== "-");
}

function currentDay() {
  const days = ["MINGGU", "SENIN", "SELASA", "RABU", "KAMIS", "JUMAT", "SABTU"];
  return days[new Date().getDay()];
}

/** Fetch the home payload used by Animein's trending and daily lists. */
async function homeData() {
  return request(`${API_PREFIX}/home/data`, {
    day: currentDay(),
    limit: 6,
  });
}

/** @param {unknown} items */
function parseListing(items) {
  return asArray(items)
    .map(parseSummary)
    .filter((item) => item !== undefined);
}

export default /** @type {import("@extension").Extension} */ ({
  async ongoing() {
    const data = await homeData();
    return {
      items: parseListing(data.today),
      has_next: false,
    };
  },

  async trending() {
    const data = await homeData();
    return {
      items: parseListing(data.hot),
      has_next: false,
    };
  },

  async upcoming() {
    const data = await homeData();
    return {
      items: parseListing(data.waiting),
      has_next: false,
    };
  },

  async search({ query, page }) {
    const data = await request(`${API_PREFIX}/explore/movie`, {
      page: Math.max(0, page - 1),
      sort: "views",
      keyword: query,
    });

    const items = parseListing(data.movie);
    return {
      items,
      has_next: items.length >= PAGE_SIZE,
    };
  },

  async details({ id }) {
    const encodedId = encodeURIComponent(id);
    const detailData = await request(`${API_PREFIX}/movie/detail/${encodedId}`);
    const anime = detailData.movie;

    if (!anime || !asString(anime.id)) {
      throw new Error("Animein could not find this anime");
    }

    // The API returns episodes newest-first in pages of 30. The extension
    // contract has no episode-pagination callback, so collect a bounded
    // number of pages and return them in playback order.
    /** @type {import("@kyounime").Episode[]} */
    const episodes = [];
    const seen = new Set();

    for (let page = 0; page < MAX_EPISODE_PAGES; page++) {
      const episodeData = await request(
        `${API_PREFIX}/movie/episode/${encodedId}`,
        { page },
      );
      const current = asArray(episodeData.episode);

      for (const rawEpisode of current) {
        const episode = parseEpisode(rawEpisode);
        if (episode && !seen.has(episode.id)) {
          seen.add(episode.id);
          episodes.push(episode);
        }
      }

      if (current.length < EPISODE_PAGE_SIZE) break;
    }

    episodes.reverse();

    return {
      id: asString(anime.id),
      title: asString(anime.title) || asString(id),
      poster: normalizeImageUrl(anime.image_poster),
      banner: normalizeImageUrl(anime.image_cover),
      description: asString(anime.synopsis) || undefined,
      status: asString(anime.status) || undefined,
      genres: parseGenres(anime),
      url: `${SITE_ORIGIN}/anime/${encodeURIComponent(asString(anime.id))}`,
      episodes,
    };
  },

  async media({ episode_id }) {
    const data = await request(
      `${API_PREFIX}/episode/streamnew/${encodeURIComponent(episode_id)}`,
    );

    const servers = asArray(data.server);
    return servers
      .map((server) => {
        const url = absoluteUrl(server?.link);
        if (!url) return undefined;

        const name = asString(server?.name);
        const quality = asString(server?.quality);
        const label = [name, quality].filter(Boolean).join(" ");

        return {
          url,
          label: label || "Animein",
        };
      })
      .filter((source) => source !== undefined);
  },
});
