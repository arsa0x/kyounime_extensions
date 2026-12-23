# Extension Authoring Guide

This guide describes the package format and host API available to KyouNime extensions.

## 1. How extensions run

An extension is a provider that fetches and parses content from a website.

1. The extension author writes JavaScript (`.js` / `.mjs`) or TypeScript (`.ts`).
2. The repository builder bundles the entry point and its local imports into one ESM JavaScript file.
3. The builder places that file beside `manifest.json` and creates a ZIP archive.
4. Rust Core validates the package and runs the bundled JavaScript in an isolated QuickJS runtime.

The runtime does not execute TypeScript and does not provide a browser environment. Do not rely on Node.js APIs, browser DOM APIs, `fetch`, or browser globals unless the host explicitly provides them. The repository's QuickJS compatibility checker enforces these restrictions during `npm run check`.

## 2. Package layout

A built package has this shape:

```text
provider.zip
├── manifest.json
├── metadata.json       # optional presentation metadata
├── index.js
└── assets/             # optional declared images (PNG/WebP)
```

The script filename is controlled by `manifest.entry`. The package contains the manifest and the bundled entry script; local modules imported by the source are included in that bundle.

## 3. Presentation metadata and assets

Presentation metadata is stored in `metadata.json`, separately from the runtime manifest. It is included in the package when present.

Example:

```json
{
  "description": "Manga catalog from Example.",
  "assets": {
    "icon": "assets/icon.webp",
    "banner": "assets/banner.png"
  },
  "homepage": "https://example.com",
  "maintainers": ["maintainer"]
}
```

- `description` is required and limited to 300 characters.
- `assets` is optional. It maps an asset kind (such as `icon` or `banner`) to a path relative to the extension directory.
- Asset kinds use lowercase letters, digits, underscores, or hyphens.
- Only PNG and WebP files are supported. The file extension and image signature must agree.
- Each asset is limited to 512 KiB and all declared assets together are limited to 5 MiB.
- Asset paths must use safe relative path components. Absolute paths, `.`, `..`, backslashes, and symlinks are rejected.
- `homepage` and `maintainers` are optional.

The legacy `icon` URL field is still accepted for existing catalog metadata. New extensions should use `assets.icon` so the icon is part of the package and remains available after installation and offline.

The catalog generator publishes a version-specific URL for each declared asset. The package ZIP also contains the original files, so KyouNime can use a local copy after installation.

## 4. Manifest

Minimal example:

```json
{
  "id": "example",
  "name": "Example",
  "version": "1.0.0",
  "api_version": 1,
  "content_types": ["anime"],
  "capabilities": ["search"],
  "entry": "index.js",
  "allowed_origins": ["https://example.com"],
  "image_headers": []
}
```

Fields:

| Field | Meaning |
| --- | --- |
| `id` | Stable package identifier. Use lowercase ASCII letters, digits, dots, underscores, or hyphens. |
| `name` | Human-readable provider name. |
| `version` | Provider version. |
| `api_version` | Host API version targeted by the package. Currently supported by this builder: `1`. |
| `content_types` | Non-empty list containing `anime` and/or `manga`. |
| `capabilities` | Operations implemented by the provider. |
| `entry` | Optional safe relative script path. Defaults to `index.js`. |
| `allowed_origins` | Optional list of HTTP(S) origins the extension is allowed to contact. |
| `image_headers` | Optional host-scoped HTTP headers used when loading extension images. Defaults to an empty list. |
| `resolve_hosts` | Hosts whose embed pages a resolver package handles. Required with the `resolve` capability and not allowed without it. See [Resolver packages](#resolver-packages). |

Supported manifest capabilities:

- `ongoing`
- `trending`
- `search`
- `details`
- `media`
- `genres`
- `genre_search`
- `upcoming`
- `complete`
<<<<<<< HEAD
- `resolve` (resolver packages only, see below)
=======
- `resolve` (requires `media`)
>>>>>>> feat(otakudesu): resolve Vidhide mirrors in the extension (v1.2.0)

Only declare capabilities that the extension implements and exports. When adding an operation, update both the manifest and the default-export object. The Rust Core remains authoritative and may reject packages that do not match its current contract.

An origin must contain only the scheme, host, and optional port, for example `https://example.com`. Do not include a path, query, fragment, username, or password. `https://*.example.com` allows every subdomain over https on the default port, but not `example.com` itself. Network requests are restricted by the host; declaring an origin does not bypass that policy.

`image_headers` is an array of rules with `hosts` and `headers`. Hosts may be exact hostnames or subdomain patterns such as `*.cdn.example.com`; wildcards do not match the apex domain. Header names and values must be valid HTTP headers. Connection/framing headers such as `Host` and `Content-Length` are forbidden. These headers apply only to image loading and do not grant network access to those hosts.

### Resolver packages

A source extension returns the pages it finds, and for many sites those are
**embed pages** (a provider's player), not streams. Reading such a page is the
job of a *resolver package*: an extension with only the `resolve` capability and
the hosts it handles.

```json
{
  "id": "resolver-vidhide",
  "name": "Vidhide Resolver",
  "version": "1.0.0",
  "api_version": 1,
  "content_types": ["anime"],
  "capabilities": ["resolve"],
  "resolve_hosts": ["odvidhide.com", "*.odvidhide.com"]
}
```

```js
export default {
  // `source` is the embed page as a MediaSource: url, label, and only the
  // headers an embed page needs (referer, origin, user-agent, accept-language).
  async resolve({ url, label, headers }) {
    // ...fetch the page, find the stream...
    return { url: streamUrl, format: "hls", headers: { referer: url } };
    // return null when the page is not one you understand: the app asks the
    // next resolver. Throw when it is yours but could not be resolved.
  },
};
```

- The app picks packages by host, from the most specific `resolve_hosts` entry
  to the least, and uses the first usable stream. Declining (`null`) or failing
  moves on to the next package.
- `new Http(...)` may reach `https` origins on your `resolve_hosts` (default
  port) without listing them in `allowed_origins`. Follow redirects yourself,
  and check that you stay on hosts you handle.
- Set `format` when the stream URL does not say what it is (an HLS playlist
  called `master.txt`). The returned headers go to the player.
- A resolver package is not a source: no listing, search or details.
- To make a source install its resolvers together, list them in
  `metadata.json` (see [catalog.md](catalog.md#requiring-resolver-packages)).
- Keep the extraction in pure functions (`extract.js`) and test them in Node
  against saved pages, as `extensions/resolver-vidhide` and
  `tests/resolver-vidhide.test.js` do.

## 5. Entry point

The entry point exports a default object containing the functions declared in the manifest.

A minimal JavaScript example implementing only `search`:

```js
const http = new Http("https://example.com");

export default {
  async search({ query, page }) {
    const response = await http.get("/search/", {
      query: { q: query, page },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.statusCode}`);
    }

    const document = new Document(response.text);
    const items = document.select(".item").map((element) => ({
      id: element.selectFirst("a")?.attr("href") ?? "",
      title: element.selectFirst(".title")?.normalizedText ?? "",
      poster: element.selectFirst("img")?.attr("src"),
      banner: element.selectFirst(".banner img")?.attr("src"),
    })).filter((item) => item.id && item.title);

    return {
      items,
      has_next: document.selectFirst("a.next") !== undefined,
    };
  },
};
```

The example is a skeleton, not a working scraper. Replace the selectors, URL paths, and return values with the target site's actual structure. Its manifest should declare only `"capabilities": ["search"]` until more operations are implemented.

### Operation arguments and results

The host API declarations in `types/` describe the current authoring-time shapes. At a high level:

| Operation | Arguments | Expected result |
| --- | --- | --- |
| `ongoing` | `{ page }` | A page of content summaries |
| `trending` | `{ page }` | A page of content summaries |
| `search` | `{ query, page }` | A page of content summaries |
| `details` | `{ id }` | Content details |
| `media` | `{ content_id, episode_id }` | A list of media sources |
| `resolve` | A media source returned by `media` | The stream as a media source, or `null` to decline |

Page numbers start at 1. A content summary includes an `id` and `title`, and may include `poster` (portrait artwork), `banner` (landscape artwork), the legacy `cover` field, and `url`. If `poster` is omitted, Rust Core uses `cover` as its fallback. When no `banner` is provided, the app uses a blurred poster as the wide backdrop. Keep `cover` only when maintaining compatibility with older extension data; new extensions should return `poster` and optionally `banner`. A media source includes a `url` and may include a `label` and request `headers`.

Check the declarations and the Rust Core implementation before relying on optional fields or behavior. A TypeScript declaration helps catch mistakes during development; it does not create or enable a host-side capability.

### Resolving embed pages

When `media` returns a provider's player page instead of a stream, declare `resolve`. The app calls it for the one source the user picked, on the extension that returned it. Set `format` when the stream URL has no recognizable extension, and throw when the page is yours but cannot be resolved.

Resolvers used by several extensions live in `shared/resolvers/` and are bundled into each package:

```js
import { resolveVidhide } from "../../shared/resolvers/vidhide.js";

export default { /* ..., media, */ resolve: resolveVidhide };
```

The manifest must allow the provider's origins (for Vidhide, `https://odvidhide.com` and `https://*.odvidhide.com`). Bump the version of every extension that uses a shared module when that module changes. Publish an extension with `resolve` only after an app release that supports it: older apps refuse to install it.

## 6. Host-provided APIs

Only the host-provided globals are available for network access and HTML parsing.

### `Http`

Create a client bound to an allowed origin:

```js
const http = new Http("https://example.com", {
  headers: { "user-agent": "KyouNime Extension" },
});

const response = await http.get("/catalog/");
if (!response.ok) {
  throw new Error(`Request failed: HTTP ${response.statusCode}`);
}
```

Available methods:

- `get(path, options?)`
- `post(path, jsonBody, options?)`
- `postForm(path, options?)`

The response exposes `statusCode`, `ok`, `text`, and lowercase `headers`. Redirects are not automatically followed; inspect 3xx responses and their `location` header if the provider needs redirect handling.

The host enforces request timeouts, response-size limits, and origin restrictions. See `types/api.d.ts` for the detailed declaration and limits.

### `Document` and `Element`

Parse HTML with:

```js
const document = new Document(response.text);
const title = document.selectFirst("h1")?.normalizedText ?? "";
const links = document.select("a.entry").map((element) => ({
  title: element.normalizedText,
  href: element.attr("href"),
}));
```

This is a lightweight HTML parser, not a browser DOM. Use only the selector syntax documented in `types/api.d.ts`; browser-only APIs and unsupported CSS selectors are not available.

## 7. JavaScript and TypeScript

Both source languages are supported. Pick the matching starter directory:

- JavaScript: copy `templates/js/` into `extensions/<id>/`; it contains `index.js` and `manifest.json`.
- TypeScript: copy `templates/ts/` into `extensions/<id>/`; it contains `index.ts` and `manifest.json`.

For both languages, keep `"entry": "index.js"` in the manifest. The builder looks for `index.ts` first and uses it when present; otherwise it uses `index.js`. esbuild bundles local imports and emits ESM JavaScript for the QuickJS runtime.

The TypeScript starter imports declarations through the configured aliases. Run `npm run typecheck` while developing. The declarations in `types/` must track the Rust Core contract; if they disagree, the runtime implementation takes precedence.

## 8. QuickJS compatibility rules

The compatibility checker runs as part of `npm run check`. It parses JavaScript and TypeScript source before bundling and rejects common APIs that are not provided by the extension runtime.

- Use only relative imports for local source modules. They are bundled into the final entry script.
- Do not import packages from npm or Node.js built-in modules.
- Do not use Node.js globals such as `process`, `Buffer`, `require`, or CommonJS `module`.
- Do not use browser globals such as `window`, browser `document`, `fetch`, `localStorage`, or DOM constructors.
- Do not use dynamic `import()`; extension source is bundled as one static ESM entry.
- Import KyouNime declarations using type-only imports, for example `import type { Extension } from "@extension"`. The aliases `@api`, `@extension`, and `@kyounime` exist for authoring-time types only and are not runtime modules.
- Do not add `node_modules/` or runtime npm dependencies inside an extension directory.

The checker is intentionally conservative. It is a compatibility guardrail, not a complete model of QuickJS and not a security sandbox. Passing it does not prove that every ECMAScript feature or host API call works in the app; test the built extension in the actual KyouNime runtime as well.

## 9. Build and validate

Install dependencies once:

```sh
npm ci
```

Validate providers and both starter templates without writing package files:

```sh
npm run check
```

Build all providers under `extensions/`:

```sh
npm run build
```

Build one provider or request minification:

```sh
node index.js extensions/example
node index.js --minify
```

Build output is written to `dist/`, which is ignored by Git.

The builder checks the manifest, bundles the source, and enforces package size and entry-count limits used by Rust Core. Successful packaging is not proof that the provider works against a live website or that every host operation behaves as expected.

## 10. Runtime testing with KYX

Repository checks and package building do not execute an extension inside the app's JavaScript runtime. For development-time execution, use **KYX**, the KyouNime extension CLI from the [KyouNime repository](https://github.com/arsa0x/kyounime). KYX runs extensions through the same Rust/QuickJS engine used by the app.

Build or install the CLI from a local KyouNime source checkout (Rust toolchain required):

```sh
cd kyounime/rust

# Run directly from source; the repository defines this Cargo alias.
cargo kyx --help
cargo kyx run /path/to/kyounime_extensions/extensions/otakudesu --capability ongoing --watch

# Optional: install the kyx executable into Cargo's bin directory.
cargo install --path . --features cli --bin kyx
```

After installation, run it from the extension repository:

```sh
kyx check extensions/otakudesu
kyx run extensions/otakudesu --capability ongoing --watch
```

Use the tools for their intended roles:

| Tool | Responsibility |
| --- | --- |
| npm run check | TypeScript checks, QuickJS compatibility checks, starter-template checks, and catalog consistency. |
| npm run build / node index.js extensions/<id> | Bundle extension source into a ZIP package. |
| kyx check `<path>` | Load and validate an extension with the actual Rust/QuickJS runtime, without calling its capabilities. |
| kyx run `<path>` | Execute capabilities against the real source website and inspect validated results. |
| kyx bundle `<dir>` | Create and verify an installable ZIP using the Rust runtime's package path. |

kyx run makes real network requests. Use it for local development and manual runtime testing; do not add live-site runs to ordinary CI jobs unless checking website availability is intentional. For final verification, install the generated ZIP in the KyouNime app and test it there too.

See the [KYX CLI reference](https://github.com/arsa0x/kyounime/blob/main/rust/docs/cli.md) for complete options and behavior.

## 11. Practical recommendations

- Keep each provider independent and use a descriptive, stable `id`.
- Prefer small helper functions for repeated parsing and URL handling.
- Validate scraped fields before returning them to the host.
- Treat website HTML and API responses as unstable external input.
- Handle missing elements and changed layouts with useful errors.
- Avoid unnecessary parallel requests; respect the source website.
- Never embed credentials, private tokens, or user secrets in an extension.
- Keep `allowed_origins` as narrow as possible.
- Test the resulting package with the target website and the actual KyouNime runtime before considering it production-ready.
