import type { Extension } from "@extension";
import type { ContentSummary, Episode, MediaSource } from "@kyounime";

const SITE_URL = "https://komiku.org";
const API_URL = "https://api.komiku.org";
const ID_PREFIX = "km:";
const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

const site = new Http(SITE_URL, {
  headers: {
    "user-agent": USER_AGENT,
    "accept-language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
  },
});
const api = new Http(API_URL, {
  headers: {
    "user-agent": USER_AGENT,
    "accept-language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
    referer: SITE_URL + "/",
  },
});

function htmlText(value: string): string {
  const namedEntities: Record<string, string> = {
    "&rsquo;": "’",
    "&lsquo;": "‘",
    "&ldquo;": "“",
    "&rdquo;": "”",
    "&hellip;": "…",
    "&ndash;": "–",
    "&mdash;": "—",
    "&apos;": "'",
    "&quot;": '"',
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&nbsp;": " ",
  };

  return value
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (match, raw: string) => {
      const code = raw[0].toLowerCase() === "x"
        ? Number.parseInt(raw.slice(1), 16)
        : Number.parseInt(raw, 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      return String.fromCodePoint(code);
    })
    .replace(/&(?:rsquo|lsquo|ldquo|rdquo|hellip|ndash|mdash|apos|quot|amp|lt|gt|nbsp);/gi, (match) =>
      namedEntities[match.toLowerCase()] ?? match,
    )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlLine(value: string): string {
  return htmlText(value).replace(/\s+/g, " ").trim();
}

function slugFromUrl(url: string): string | undefined {
  return /\/manga\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url)?.[1];
}

function contentId(slug: string): string {
  return ID_PREFIX + slug;
}

function slugFromId(id: string): string {
  if (!id.startsWith(ID_PREFIX)) {
    throw new Error("Invalid Komiku manga ID");
  }
  const slug = id.slice(ID_PREFIX.length).replace(/^\/+|\/+$/g, "");
  if (!slug || slug.includes("/")) throw new Error("Invalid Komiku manga ID");
  return slug;
}

function genreSlug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function decodeUrl(value: string): string {
  return value.replace(/&amp;/g, "&").trim();
}

function parseList(html: string): ContentSummary[] {
  const pattern = /<div class="bge">[\s\S]*?<a href="([^"]+)"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"[^>]*>[\s\S]*?<h3>\s*([\s\S]*?)\s*<\/h3>/gi;
  const items: ContentSummary[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(pattern)) {
    const url = decodeUrl(match[1]);
    const slug = slugFromUrl(url);
    const title = htmlLine(match[3]);
    if (!slug || !title) continue;

    const id = contentId(slug);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      title,
      cover: decodeUrl(match[2]),
      url: url.startsWith("http") ? url : SITE_URL + url,
    });
  }

  return items;
}

function infoRow(html: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^{}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    "<td>\\s*" + escaped + ":\\s*<\\/td>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>",
    "i",
  ).exec(html);
  const value = match ? htmlText(match[1]) : "";
  return value || undefined;
}

function parseDetails(html: string, slug: string) {
  const title =
    infoRow(html, "Judul") ||
    htmlText(/<meta property="og:title" content="(?:Komik )?([^"]+)"/i.exec(html)?.[1] ?? "") ||
    slug;
  const cover = /<meta property="og:image" content="([^"]+)"/i.exec(html)?.[1];
  const description = /<p class="desc"[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1];
  const statusText = (infoRow(html, "Status") ?? "").toLowerCase();
  const genres = Array.from(
    html.matchAll(/<li class="genre">[\s\S]*?<span>([\s\S]*?)<\/span>/gi),
    (match) => htmlLine(match[1]),
  ).filter(Boolean);

  return {
    id: contentId(slug),
    title: htmlLine(title),
    cover: cover ? decodeUrl(cover).split("?")[0] : undefined,
    description: description ? htmlText(description) : undefined,
    status:
      statusText === "ongoing"
        ? "Ongoing"
        : ["end", "completed", "tamat"].includes(statusText)
          ? "Completed"
          : infoRow(html, "Status"),
    genres: Array.from(new Set(genres)),
    url: SITE_URL + "/manga/" + slug + "/",
  };
}

function parseChapters(html: string): Episode[] {
  const pattern = /<td class="judulseries">[\s\S]*?<a href="([^"]+)"[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<td class="tanggalseries">\s*([^<]*?)\s*<\/td>/gi;
  const episodes: Episode[] = [];

  for (const match of html.matchAll(pattern)) {
    const path = decodeUrl(match[1]);
    const title = htmlLine(match[2]);
    if (!path.startsWith("/") || !title) continue;

    const numberMatch = /(\d+(?:\.\d+)?)/.exec(title);
    const number = numberMatch ? Number(numberMatch[1]) : undefined;
    episodes.push({
      id: ID_PREFIX + path,
      title,
      number: Number.isFinite(number) ? number : undefined,
      date: htmlLine(match[3]) || undefined,
    });
  }

  return episodes;
}

function parsePages(html: string): string[] {
  const marker = 'id="Baca_Komik"';
  const markerIndex = html.indexOf(marker);
  const content = markerIndex >= 0 ? html.slice(markerIndex) : html;
  const pattern = /<img[^>]+src="(https:\/\/img\.komiku[^"]+)"/gi;
  const pages: string[] = [];
  const seen = new Set<string>();

  for (const match of content.matchAll(pattern)) {
    const url = decodeUrl(match[1]);
    if (!url.includes("/upload") || seen.has(url)) continue;
    seen.add(url);
    pages.push(url);
  }

  return pages;
}

async function getText(client: Http, path: string, query?: Record<string, string | number>): Promise<string> {
  const response = query
    ? await client.get(path, { query })
    : await client.get(path);
  if (!response.ok) throw new Error("Komiku returned HTTP " + response.statusCode);
  return response.text;
}

async function browse(order: "meta_value_num" | "modified", page: number, genre?: string) {
  const safePage = Math.max(1, Math.floor(page));
  const path = safePage === 1 ? "manga/" : "manga/page/" + safePage + "/";
  const query: Record<string, string | number> = { orderby: order };
  if (genre) query.genre = genreSlug(genre);

  const items = parseList(await getText(api, path, query));
  return { items, has_next: items.length > 0 };
}

async function search(query: string, page: number) {
  if (page > 1) return { items: [], has_next: false };
  const items = parseList(
    await getText(api, "/", {
      post_type: "manga",
      s: query.trim(),
    }),
  );
  return { items, has_next: false };
}

async function details(id: string) {
  const slug = slugFromId(id);
  const html = await getText(site, "/manga/" + slug + "/");
  const result = parseDetails(html, slug);
  return {
    ...result,
    episodes: parseChapters(html),
  };
}

async function media(episodeId: string): Promise<MediaSource[]> {
  if (!episodeId.startsWith(ID_PREFIX)) {
    throw new Error("Invalid Komiku chapter ID");
  }

  const path = episodeId.slice(ID_PREFIX.length);
  if (!path.startsWith("/") || path.includes("..")) {
    throw new Error("Invalid Komiku chapter path");
  }

  const chapterUrl = SITE_URL + path;
  const html = await getText(site, path);
  return parsePages(html).map((url) => ({
    url,
    label: "Komiku",
    headers: { referer: chapterUrl },
  }));
}

const extension = {
  ongoing({ page }) {
    return browse("modified", page);
  },

  trending({ page }) {
    return browse("meta_value_num", page);
  },

  search({ query, page }) {
    return search(query, page);
  },

  details({ id }) {
    return details(id);
  },

  media({ episode_id }) {
    return media(episode_id);
  },
} satisfies Extension;

export default extension;
