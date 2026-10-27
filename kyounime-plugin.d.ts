// Type definitions for KyouNime plugins (plugin API v1).
//
// TypeScript (index.ts): export one function per capability.
//
//   export const search: KyouNime.Capability<"search"> = async ({ query, page }) => {
//     const res = await http.get("https://example.org/search", { query: { q: query, page } });
//     return { items: [], hasNext: false };
//   };
//
//   // or, without the helper type:
//   export async function getDetail({ id }: KyouNime.IdParams): Promise<KyouNime.Detail> { ... }
//
// The build (`node index.js extensions/<name>`) type-checks the exports against
// KyouNime.PluginExports, bundles imports into one file and zips the result.
//
// JavaScript (index.js): add `// @ts-check` and annotate the export:
//
//   /** @type {KyouNime.PluginExports} */
//   const plugin = { search: async ({ query, page }) => { ... } };
//   module.exports = plugin;
//
// (TypeScript does not apply types to a bare `module.exports = {}`.)
//
// Everything here describes what the app provides; nothing outside it exists
// in the plugin sandbox (no console, timers, fetch, DOM, require or ES
// modules).
//
// Limits are enforced by the app, and a violation rejects the whole response:
//   id <= 128 chars, title <= 200, description <= 2000, URLs http(s) <= 2048,
//   <= 500 items per list, <= 2000 episodes, <= 50 stream sources.

declare namespace KyouNime {
  type MaybePromise<T> = T | Promise<T>;

  // ------------------------------------------------------------- data shapes

  interface CatalogItem {
    /** Short, stable, unique within the plugin (<= 128 chars). */
    id: string;
    /** <= 200 chars. */
    title: string;
    /** <= 2000 chars. */
    description?: string | null;
    /** http(s) URL (<= 2048 chars). Resolve relative URLs yourself. */
    coverUrl?: string | null;
  }

  /** What every paginated capability returns. A bare array means no next page. */
  interface Page<T> {
    items: T[];
    hasNext?: boolean;
  }

  interface Episode {
    /** Passed back to `getStreams({ id })`. */
    id: string;
    title: string;
  }

  interface Detail extends CatalogItem {
    /** <= 50 genres, each <= 50 chars. */
    genres?: string[];
    /** For example "Ongoing" (<= 50 chars). */
    status?: string | null;
    episodes?: Episode[];
  }

  interface StreamSource {
    /** <= 128 chars. */
    id: string;
    /** Shown to the user, for example "720p - Server 1" (<= 100 chars). */
    label: string;
    /** A directly playable http(s) URL, if already known. */
    url?: string | null;
    /** Any JSON (<= 4 KiB); handed back to `resolveStream`. */
    extra?: unknown;
  }

  interface ResolvedStream {
    url: string;
    /** For example "hls", "mp4", "dash" (<= 16 chars). */
    type?: string | null;
    /** Sent by the player (Referer...). <= 16 headers. */
    headers?: { [name: string]: string };
  }

  // ------------------------------------------------- capability parameters

  interface PageParams {
    /** Starts at 1. */
    page: number;
  }
  interface SearchParams extends PageParams {
    /** Trimmed, <= 200 chars. */
    query: string;
  }
  interface IdParams {
    id: string;
  }
  interface ResolveParams {
    /** A source exactly as `getStreams` returned it. */
    source: StreamSource;
  }

  /**
   * What a plugin exports in `module.exports`. Export a function for each
   * capability listed in manifest.json `"capabilities"` and nothing else is
   * required. Functions may be `async`.
   */
  interface PluginExports {
    /** capability "catalog" */
    getCatalog?(): MaybePromise<CatalogItem[]>;
    /** capability "search" */
    search?(params: SearchParams): MaybePromise<Page<CatalogItem> | CatalogItem[]>;
    /** capability "detail" */
    getDetail?(params: IdParams): MaybePromise<Detail>;
    /** capability "trending" */
    getTrending?(params: PageParams): MaybePromise<Page<CatalogItem> | CatalogItem[]>;
    /** capability "ongoing" */
    getOngoing?(params: PageParams): MaybePromise<Page<CatalogItem> | CatalogItem[]>;
    /** capability "completed" */
    getCompleted?(params: PageParams): MaybePromise<Page<CatalogItem> | CatalogItem[]>;
    /** capability "streams"; `id` is an Episode id (or the item id). */
    getStreams?(params: IdParams): MaybePromise<StreamSource[]>;
    /** capability "resolve" (requires "streams") */
    resolveStream?(params: ResolveParams): MaybePromise<ResolvedStream>;
  }

  /**
   * The type of one capability function, by its function name:
   * `export const search: KyouNime.Capability<"search"> = async (p) => ...`
   */
  type Capability<K extends keyof PluginExports> = NonNullable<PluginExports[K]>;

  // -------------------------------------------------------------------- http

  /** Why a host call failed; available as `error.code`. */
  type ErrorCode =
    | "invalid_request" // bad options
    | "blocked" // private/loopback address, non-http(s), credentials in URL
    | "network"
    | "timeout"
    | "tls"
    | "too_large" // request or response over the size limit
    | "too_many_redirects"
    | "limit" // per-run budget used up (requests, bytes)
    | "cancelled"
    | "unavailable";

  interface HostError extends Error {
    code: ErrorCode;
  }

  interface HttpOptions {
    headers?: { [name: string]: string | number | boolean };
    /** Merged into the URL's query string. Arrays repeat the key. */
    query?: {
      [name: string]: string | number | boolean | null | undefined |
        Array<string | number | boolean>;
    };
    /** Raw string body (POST/PUT/PATCH/DELETE). Use only one of body/json/form. */
    body?: string;
    /** Sent as application/json. */
    json?: unknown;
    /** Sent as application/x-www-form-urlencoded. */
    form?: { [name: string]: string | number | boolean | null | undefined };
    /** Default 15000, at most 30000. */
    timeoutMs?: number;
  }

  interface HttpRequest extends HttpOptions {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
    /** Absolute http(s) URL. */
    url: string;
  }

  /**
   * Resolved for ANY HTTP status, so check `ok`. Network, policy and size
   * problems reject with a `HostError` instead.
   */
  interface HttpResponse {
    readonly status: number;
    readonly statusText: string;
    /** `status` is 200-299. */
    readonly ok: boolean;
    /** The final URL after redirects. */
    readonly url: string;
    /** Lower-case header names. */
    readonly headers: { readonly [name: string]: string };
    /** The body as text (<= 2 MiB). */
    text(): string;
    /** The body parsed as JSON; throws a SyntaxError if it is not JSON. */
    json<T = any>(): T;
  }

  interface Http {
    request(options: HttpRequest): Promise<HttpResponse>;
    get(url: string, options?: HttpOptions): Promise<HttpResponse>;
    /**
     * A string body is sent as text, an object as JSON. Use `options.form`
     * for form posts (pass `undefined` as the body).
     */
    post(
      url: string,
      body?: string | object | null,
      options?: HttpOptions,
    ): Promise<HttpResponse>;
  }

  // -------------------------------------------------------------------- HTML

  interface HtmlNode {
    /** The first match in this node's subtree, or null. */
    querySelector(selector: string): HtmlNode | null;
    /** All matches, in document order. */
    querySelectorAll(selector: string): HtmlNode[];
    /** The attribute value, or null if it is not present. */
    getAttribute(name: string): string | null;
    readonly textContent: string;
    readonly innerHTML: string;
    readonly outerHTML: string;
  }

  interface HtmlApi {
    /** Parses like a browser would (broken markup is fine). <= 2 MiB. */
    parse(source: string): HtmlNode;
  }

  interface Host {
    /** Shown in the app's plugin log (<= 100 messages, 500 chars each). */
    log(message: unknown): void;
  }
}

/** Promise-based HTTP client; talks to the public internet only. */
declare const http: KyouNime.Http;
/** HTML parser with CSS selectors. */
declare const HTML: KyouNime.HtmlApi;
declare const host: KyouNime.Host;

/** Assign your capability functions to `module.exports`. */
declare var module: { exports: KyouNime.PluginExports };
declare var exports: KyouNime.PluginExports;
