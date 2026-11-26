# KyouNime Extensions

Community-maintained source extensions for [KyouNime](https://github.com/arsa0x/kyounime).

Extensions are written in JavaScript or TypeScript and packaged as ZIP archives. KyouNime's Rust Core validates and executes the bundled JavaScript using its embedded QuickJS runtime.

## Repository layout

```text
.
├── extensions/          # Published extension sources
│   └── otakudesu/
├── templates/           # Starter templates; not included in normal builds
│   └── extension/
├── types/               # TypeScript declarations for the host API
├── docs/
│   └── extension-authoring.md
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

The build writes one directory and one ZIP per extension under `dist/`. To build a single extension:

```sh
node index.js extensions/otakudesu
```

To create a minified package:

```sh
node index.js --minify
```

To validate and bundle without writing output:

```sh
npm run check
```

## Writing an extension

Read the [Extension Authoring Guide](docs/extension-authoring.md) and copy `templates/extension/` as a starting point. The template is intentionally outside `extensions/`, so it is not discovered or packaged as a real provider by default.

## Important

- The manifest entry must be a safe relative path ending in `.js` or `.mjs`.
- The builder accepts a matching `.ts` source file for a `.js` manifest entry, then bundles it to JavaScript.
- The runtime executes the bundled JavaScript, not TypeScript.
- The Rust Core is authoritative for installation, capability validation, network access, and runtime behavior. Passing the repository's checks does not replace testing an extension in KyouNime.
- Keep the declarations in `types/` synchronized with the Rust Core contract. Do not assume a type declaration alone adds a runtime capability.
