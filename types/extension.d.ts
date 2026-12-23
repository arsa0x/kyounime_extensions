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

import type {
  Page,
  ContentSummary,
  ContentDetails,
  Episode,
  MediaSource,
  Genre,
  ContentKind,
} from "./kyounime";

/** IDs may be numeric in scraped JSON; the host normalizes them to strings. */
type ExtensionId = string | number;
type ExtensionContentSummary = Omit<ContentSummary, "id"> & { id: ExtensionId };
type ExtensionEpisode = Omit<Episode, "id"> & { id: ExtensionId };
type ExtensionContentDetails = Omit<ContentDetails, "id" | "episodes"> & {
  id: ExtensionId;
  episodes?: ExtensionEpisode[];
};

export interface Extension {
  /** Currently airing anime / recently updated manga. */
  ongoing?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  complete?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  trending?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  upcoming?(args: PageArgs): Awaitable<Page<ExtensionContentSummary>>;
  search?(args: SearchArgs): Awaitable<Page<ExtensionContentSummary>>;
  /** List genres/categories available for this source and content kind. */
  genres?(args: GenreArgs): Awaitable<Genre[]>;
  /** List titles belonging to a source-defined genre. */
  genre_search?(args: GenreSearchArgs): Awaitable<Page<ExtensionContentSummary>>;
  /** One title with its metadata and its episodes (anime) or chapters (manga). */
  details?(args: ContentArgs): Awaitable<ExtensionContentDetails>;
  /** Streams (anime) or page images (manga) of one episode or chapter. */
  media?(args: MediaArgs): Awaitable<MediaSource[]>;
  /**
<<<<<<< HEAD
   * Turns an embed page of a provider you claim in `resolve_hosts` into the
   * stream behind it. `source` is the page (`url`, `label`, and the few request
   * headers worth sharing, such as `referer`). Return `null` when the page is
   * not one you understand, so the app can ask another resolver; throw when it
   * is yours but resolving failed.
=======
   * Turns an embed page your `media` returned into the stream behind it.
   * `source` is that page, headers included. Return `null` when it is not one
   * you understand; throw when resolving failed. Requires `media`.
>>>>>>> build: support the resolve capability, wildcard origins and shared/
   */
  resolve?(source: MediaSource): Awaitable<MediaSource | null | undefined>;
}

interface PageArgs {
  /** Starts at 1. */
  page: number;
}

interface SearchArgs extends PageArgs {
  query: string;
}

interface GenreArgs {
  /** Content kind requested by the app. */
  content_kind: ContentKind;
}

interface GenreSearchArgs extends PageArgs, GenreArgs {
  /** Opaque id returned by genres() for this content kind. */
  genre_id: string;
}

/** For `details`: the `id` of a `ContentSummary`. */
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
