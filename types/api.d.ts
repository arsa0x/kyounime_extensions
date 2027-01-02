/**
 * Type definitions for the globals the kyounime host provides to extensions.
 *
 * This file is a global script (no imports or exports), so the classes below
 * are available everywhere once it is part of your compilation. Use a
 * tsconfig without the DOM lib (for example `"lib": ["ES2022"]`), otherwise
 * `Document` and `Element` clash with the browser types.
 *
 * Every method here can throw an `Error` (a rejected promise for async ones);
 * messages come straight from the host.
 *
 * Only `Http`, `Document`, `Url`, `Bytes`, `Crypto` and `log` exist as runtime
 * globals. `HttpResponse` and
 * `Element` are type-only: use them in annotations, but not with
 * `instanceof`, which would throw a ReferenceError at runtime.
 */

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** Header or query values: numbers are converted to strings by the host. */
type HttpValue = string | number;

interface HttpOptions {
  /** Headers sent with every request made by this client. */
  headers?: Record<string, HttpValue>;
  /**
   * Keep cookies the server sets and send them back. The jar is in memory and
   * is lost when the runtime is unloaded.
   */
  cookies?: boolean;
}

interface HttpGetOptions {
  /** Query parameters appended to the URL (and URL-encoded by the host). */
  query?: Record<string, HttpValue>;
  /** Extra headers for this request, applied after the client defaults. */
  headers?: Record<string, HttpValue>;
}

interface HttpPostOptions {
  /** Extra headers for this request, applied after the client defaults. */
  headers?: Record<string, HttpValue>;
}

interface HttpPostFormOptions {
  /** Form fields; values are URL-encoded by the host. */
  form?: Record<string, HttpValue>;
  /** Extra headers for this request, applied after the client defaults. */
  headers?: Record<string, HttpValue>;
}

/**
 * An HTTP client bound to a single origin.
 *
 * Limits enforced by the host: 15 second timeout, 2 MiB response body,
 * UTF-8 bodies only, and redirects are *not* followed (a 3xx response is
 * returned as is, check `statusCode` and the `location` header).
 */
declare class Http {
  /**
   * @param baseUrl An http(s) URL without credentials, for example
   *   `"https://example.com"`. A path such as `"https://example.com/api"` is
   *   kept as a prefix for every request.
   * @throws if the URL is invalid or not http(s), or if its origin
   *   (`scheme://host[:port]`) is not listed in the extension's
   *   `allowed_origins`. An extension with no allowed origins has no
   *   network access at all.
   */
  constructor(baseUrl: string, options?: HttpOptions);

  /**
   * @param path Path relative to the base URL. A leading slash is ignored,
   *   and the resolved URL must stay on the same origin.
   */
  get(path: string, options?: HttpGetOptions): Promise<HttpResponse>;

  /**
   * Sends a JSON body with `Content-Type: application/json`.
   *
   * @param jsonBody An already serialized JSON string, so pass
   *   `JSON.stringify(value)`; invalid JSON throws.
   */
  post(
    path: string,
    jsonBody: string,
    options?: HttpPostOptions,
  ): Promise<HttpResponse>;

  /**
   * Sends `application/x-www-form-urlencoded` fields, as a classic HTML form
   * (or WordPress `admin-ajax.php`) expects.
   *
   * @param options.form Field names and values (numbers are converted).
   * @param options.headers Extra headers, applied after the client defaults.
   */
  postForm(path: string, options?: HttpPostFormOptions): Promise<HttpResponse>;

  /**
   * The cookies the jar would send to the base URL.
   * @throws unless created with `{ cookies: true }`.
   */
  cookies(): Record<string, string>;

  /**
   * Adds a cookie for the base URL, written like a `Set-Cookie` value.
   * @throws unless created with `{ cookies: true }`.
   */
  setCookie(cookie: string): void;
}

/** The result of `Http.get` / `Http.post`. Non-2xx statuses do not throw. */
declare class HttpResponse {
  private constructor();

  /** The HTTP status code, for example `200`. */
  readonly statusCode: number;

  /** `true` when `statusCode` is in the range 200 to 299. */
  readonly ok: boolean;

  /** The response body decoded as UTF-8. */
  readonly text: string;

  /**
   * Response headers with lowercase names. Headers that are not valid text
   * are omitted, and repeated headers keep only one value.
   */
  readonly headers: Readonly<Record<string, string>>;

  /** All values of one header, in order. The name is case-insensitive. */
  headerValues(name: string): string[];

  /** Name and value of each `Set-Cookie` header, without its attributes. */
  readonly cookies: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

/**
 * A parsed HTML document. Parsing is lenient and never "fails" on malformed
 * markup; it only throws when a size limit is exceeded (4 MiB of input,
 * 200,000 elements, or nesting deeper than 256 levels).
 *
 * Note that this is not a browser DOM: no elements are implied or moved, so
 * for example `<tr>` is not wrapped in `<tbody>`.
 */
declare class Document {
  constructor(html: string);

  /** All text in the document, in source order, with entities decoded. */
  readonly text: string;

  /**
   * Every element matching the CSS selector, in source order.
   * @throws if the selector is invalid or uses unsupported syntax.
   */
  select(css: string): Element[];

  /** The first element matching the selector, or `undefined`. */
  selectFirst(css: string): Element | undefined;
}

/**
 * An element of a `Document`. Elements are created by the host (through
 * `select`, `children`, `parent`, ...) and stay valid for as long as you keep
 * a reference to them, even after the `Document` variable goes out of scope.
 *
 * Supported selector syntax: tag, `*`, `#id`, `.class`, attribute selectors
 * (`[a]`, `[a=v]`, `[a~=v]`, `[a|=v]`, `[a^=v]`, `[a$=v]`, `[a*=v]`, with an
 * optional ` i` flag), the combinators ` `, `>`, `+` and `~`, selector lists
 * (`a, b`), `:first-child`, `:last-child`, `:only-child`, `:first-of-type`,
 * `:last-of-type`, `:only-of-type`, `:nth-child()`, `:nth-last-child()`,
 * `:nth-of-type()`, `:nth-last-of-type()`, `:root` and `:not()`.
 * Backslash escapes, `:has()`, `:is()` and pseudo-elements are not supported.
 */
declare class Element {
  private constructor();

  /** The lowercase tag name, for example `"a"`. */
  readonly tag: string;

  /** The `id` attribute, or `""` when absent. */
  readonly id: string;

  /** The raw `class` attribute, or `""` when absent. */
  readonly className: string;

  /** The `class` attribute split on whitespace. */
  readonly classList: string[];

  /**
   * The text of this element and its descendants, in source order, with
   * entities decoded. No whitespace is added or removed, so expect
   * indentation and line breaks from the source.
   */
  readonly text: string;

  /** `text` with whitespace collapsed to single spaces and trimmed. */
  readonly normalizedText: string;

  /** All attributes by lowercase name; the first occurrence of a name wins. */
  readonly attrs: Readonly<Record<string, string>>;

  /** The parent element, or `undefined` for a root element. */
  readonly parent: Element | undefined;

  /** The direct child elements (text nodes are not included). */
  readonly children: Element[];

  /** The next sibling element, or `undefined`. */
  readonly nextSibling: Element | undefined;

  /** The previous sibling element, or `undefined`. */
  readonly previousSibling: Element | undefined;

  /**
   * The decoded value of an attribute (the name is case-insensitive), or
   * `undefined` when the attribute is absent. A boolean attribute without a
   * value gives `""`.
   */
  attr(name: string): string | undefined;

  /** Whether the attribute exists, including valueless boolean attributes. */
  hasAttr(name: string): boolean;

  /** Whether the `class` attribute contains this class. */
  hasClass(className: string): boolean;

  /**
   * Descendants of this element matching the selector, in source order. The
   * element itself is excluded, but the selector may refer to ancestors
   * outside this element, like `querySelectorAll`.
   * @throws if the selector is invalid or uses unsupported syntax.
   */
  select(css: string): Element[];

  /** The first descendant matching the selector, or `undefined`. */
  selectFirst(css: string): Element | undefined;

  /** Whether this element itself matches the selector. */
  matches(css: string): boolean;

  /** The nearest ancestor-or-self matching the selector, or `undefined`. */
  closest(css: string): Element | undefined;
}

// ---------------------------------------------------------------------------
// Bytes and cryptography
// ---------------------------------------------------------------------------

/** Conversions between `Uint8Array` and text, and PKCS#7 padding. */
declare const Bytes: {
  /** @throws on an odd length or a non-hex character. */
  fromHex(text: string): Uint8Array;
  /** Lowercase hex. */
  toHex(data: Uint8Array): string;
  /** Standard or URL-safe alphabet, padding optional, whitespace ignored. */
  fromBase64(text: string): Uint8Array;
  /** Standard alphabet with padding. */
  toBase64(data: Uint8Array): string;
  fromUtf8(text: string): Uint8Array;
  /** @throws if the data is not valid UTF-8. */
  toUtf8(data: Uint8Array): string;
  /** `blockSize` is 1 to 255, default 16. */
  pkcs7Pad(data: Uint8Array, blockSize?: number): Uint8Array;
  /** @throws if the padding is invalid. */
  pkcs7Unpad(data: Uint8Array, blockSize?: number): Uint8Array;
};

/** Ciphers and digests. MD5 and SHA-1 are only for sites that still use them. */
declare const Crypto: {
  /**
   * PKCS#7 padding is added by the host.
   * @throws unless `key` and `iv` are 16 bytes each.
   */
  aes128CbcEncrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array;
  /**
   * PKCS#7 padding is checked and removed by the host.
   * @throws on a wrong key or IV size, or data that does not decrypt.
   */
  aes128CbcDecrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array;
  md5(data: Uint8Array): Uint8Array;
  sha1(data: Uint8Array): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array;
};

// ---------------------------------------------------------------------------
// URLs and logging
// ---------------------------------------------------------------------------

interface ParsedUrl {
  href: string;
  origin: string;
  /** With the colon, such as `"https:"`. */
  protocol: string;
  host: string;
  hostname: string;
  /** Empty for the scheme's default port. */
  port: string;
  pathname: string;
  /** With `?`, or empty. */
  search: string;
  /** With `#`, or empty. */
  hash: string;
  /** Decoded parameters; the first value of a repeated name wins. */
  query: Record<string, string>;
  /** Every decoded parameter in order. */
  params: [name: string, value: string][];
}

/** URL helpers. Not the browser `URL` class. All throw on an invalid URL. */
declare const Url: {
  parse(url: string, base?: string): ParsedUrl;
  /** `url` resolved against `base`, like a link on the page `base`. */
  resolve(url: string, base: string): string;
  /**
   * Each name in `params` replaces that name in `url`. An array repeats it,
   * `null` or `undefined` removes it.
   */
  withQuery(
    url: string,
    params: Record<string, HttpValue | HttpValue[] | null | undefined>,
  ): string;
};

/**
 * Writes a debug line, labelled with the extension id, to stderr (`kyx`,
 * desktop) or logcat (Android). Lines are cut at 4 KiB. Do not log secrets.
 */
declare function log(...values: unknown[]): void;
