# KyouNime Extensions

Community-maintained source extensions for [KyouNime](https://github.com/arsa0x/kyounime).

Extensions are written in JavaScript or TypeScript and packaged as ZIP archives. KyouNime's Rust Core validates and executes the bundled JavaScript using its embedded QuickJS runtime.

## Repository layout

```text
.
├── extensions/          # Provider sources that are included in builds
│   └── otakudesu/
├── templates/
│   ├── js/              # JavaScript starter
│   └── ts/              # TypeScript starter
├── types/               # TypeScript declarations for the host API
├── docs/
│   ├── extension-authoring.md
│   └── repository-roadmap.md
├── index.js             # Extension package builder
└── package.json
```

## Requirements

- Node.js 20 or newer
- npm

## Getting started

```sh
npm ci
npm run check
npm run build
```

The build writes one directory and one ZIP per extension under `dist/`. `npm run build` is equivalent to `node index.js --all`. To build a single extension:

```sh
node index.js extensions/otakudesu
```

To explicitly build every extension without selecting a directory:\n\n```sh\nnode index.js --all\n```\n\nTo create a minified package:

```sh
node index.js --minify
```

To validate and bundle without writing output:

```sh
npm run check
```

## Writing an extension

Choose one starter:

- JavaScript: copy `templates/js/` into a new directory under `extensions/`.
- TypeScript: copy `templates/ts/` into a new directory under `extensions/`.

Then update the manifest ID, name, version, content types, capabilities, and allowed origins. Replace the sample implementation with the provider's actual requests and parsers.

Read the [Extension Authoring Guide](docs/extension-authoring.md) before publishing a provider. See [Contributing](CONTRIBUTING.md) for repository conventions and the pull request checklist.

The [Repository Roadmap](docs/repository-roadmap.md) describes the planned catalog metadata and release workflow.

## Publishing releases

GitHub Actions can publish releases automatically when available. If the private repository's Actions quota is exhausted, use the local publisher instead:

```sh
npm ci
npm run release -- --all --dry-run
npm run release -- --all
```

To publish one extension, pass its ID instead of `--all`. The local publisher requires GitHub CLI (`gh auth login`) and a clean, up-to-date `main` checkout. See [Catalog and release publishing](docs/catalog.md#local-publishing-without-github-actions) for details.

## Important

- The manifest entry must be a safe relative path ending in `.js` or `.mjs`.
- The builder accepts a matching `.ts` source file for a `.js` manifest entry, then bundles it to JavaScript.
- The runtime executes the bundled JavaScript, not TypeScript.
- The Rust Core is authoritative for installation, capability validation, network access, and runtime behavior. Passing the repository's checks does not replace runtime testing with the KYX CLI (see the [CLI reference](https://github.com/arsa0x/kyounime/blob/main/rust/docs/cli.md)) and testing an installed extension in KyouNime.
- Keep the declarations in `types/` synchronized with the Rust Core contract. Do not assume a type declaration alone adds a runtime capability.


## Extension catalog

The catalog contract and publishing inputs are documented in [docs/catalog.md](docs/catalog.md). Extension presentation metadata lives in `extensions/<id>/metadata.json`; published release snapshots live in `catalog/releases.json`. The generated `catalog/catalog.json` contains only published extensions.

Run `npm run catalog:generate` to regenerate the catalog, or `npm run catalog:check` to verify that the committed catalog is up to date.
