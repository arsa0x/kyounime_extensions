/**
 * What an extension exports. Implement exactly the capabilities declared
 * in `manifest.json`: declaring one that is not exported fails the install,
 * and an exported function that is not declared is never called.
 *
 * Every function may be `async`. Throwing (or rejecting) reports an error
 * to the user; the message is shown, so make it meaningful, for example
 * `throw new Error("Site layout changed")`.
 *
 * Each call must finish in 30 seconds (JavaScript that never yields is
 * interrupted sooner) and may return at most 8 MiB of JSON.
 */

import type { Page, ContentSummary, ContentDetails, Episode, MediaSource } from "./kyounime";

/** IDs may be numeric in scraped JSON; the host normalizes them to strings. */
type ExtensionId = string | number;
type ExtensionContentSummary = Omit<ContentSummary, "id"> & { id: ExtensionId };
type ExtensionContentDetails = Omit<ContentDetails, "id"> & { id: ExtensionId };
type ExtensionEpisode = Omit<Episode, "id"> & { id: ExtensionId };

export interface Extension {
  /** Currently airing anime / recently updated manga. */
  ongoing?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  trending?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  search?(args: SearchArgs): Awaitable<Page<ExtensionContentSummary>>;
  details?(args: ContentArgs): Awaitable<ExtensionContentDetails>;
  /** Episodes (anime) or chapters (manga) of one title. */
  episodes?(args: ContentArgs): Awaitable<ExtensionEpisode[]>;
  /** Streams (anime) or page images (manga) of one episode or chapter. */
  media?(args: MediaArgs): Awaitable<MediaSource[]>;
}

interface PageArgs {
  /** Starts at 1. */
  page: number;
}

interface SearchArgs extends PageArgs {
  query: string;
}

/** For `details` and `episodes`: the `id` of a `ContentSummary`. */
interface ContentArgs {
  id: string;
}

interface MediaArgs {
  /** The `id` of the `ContentSummary` the episode or chapter belongs to. */
  content_id: string;
  /** The `id` of the `Episode` or manga chapter. */
  episode_id: string;
}

export type Awaitable<T> = T | Promise<T>;
