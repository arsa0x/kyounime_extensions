# Contributing

Thank you for contributing to KyouNime Extensions. This repository contains provider source code and the tooling used to validate and package it.

## Before opening a pull request

1. Read [the extension authoring guide](docs/extension-authoring.md).
2. Choose either `templates/js/` or `templates/ts/` and copy it to `extensions/<id>/`.
3. Give the provider a unique, stable manifest `id`. The ID must match its directory name.
4. Replace the sample implementation with a provider that works against the intended website.
5. Declare only the capabilities implemented by the default export.
6. List only the HTTP(S) origins the extension actually needs in `allowed_origins`.
7. Run the validation commands below.

## Repository conventions

### Provider layout

Each provider lives in its own directory:

```text
extensions/<id>/
├── manifest.json
└── index.js       # or index.ts as the source; manifest entry remains index.js
```

Keep provider-specific helper modules inside that directory, and code used by several providers in `shared/`. The builder bundles local imports into the package entry.

Do not put unfinished examples or templates under `extensions/`; the builder treats directories there as build targets.

### Manifest

- Keep `id` stable after publication. It is the installed extension's identity.
- Use a user-readable `name`.
- Update `version` whenever publishing changed provider behavior.
- Keep `api_version` aligned with the supported host API.
- Declare the correct `content_types`.
- Declare exactly the capabilities exported by the extension.
- Keep `allowed_origins` as narrow as possible.\n- Provide `metadata.json` with a short catalog description; optional icon and homepage URLs must use HTTPS.

The Rust Core contract is authoritative. A declaration in TypeScript does not add runtime support for an operation.

### Scraping and network behavior

- Handle missing elements and unexpected website responses.
- Return the documented result shape and normalize scraped IDs to strings where appropriate.
- Do not embed credentials, access tokens, or personal data.
- Do not bypass origin restrictions or weaken runtime safeguards.
- Avoid unnecessary concurrency and respect the source website's rate limits.
- Do not add unrelated dependencies or bundle large libraries without a clear need.

### Versions and compatibility

A provider's `version` is independent of `api_version`:

- Increment `version` when the provider's implementation or behavior changes.
- Change `api_version` only when targeting a different host API contract supported by KyouNime.

Do not reuse an existing provider ID for a different website or provider.

## Local validation

Install dependencies:

```sh
npm ci
```

Run all repository checks, including TypeScript type-checking, compatibility checks, bundling of both starter templates, and catalog consistency:

```sh
npm run check
```

Then run the changed extension through the actual Rust/QuickJS runtime with KYX (see the [CLI reference](https://github.com/arsa0x/kyounime/blob/main/rust/docs/cli.md)):

```sh
kyx check extensions/<id>
kyx run extensions/<id> --capability ongoing --watch
```

Use the capability and arguments relevant to your provider. kyx run accesses the live website, so this is a local/manual test rather than an ordinary CI check.

Build all providers:

```sh
npm run build
```

If a change affects a specific provider, build it separately as well:

```sh
node index.js extensions/<id>
```

Generated packages are written to `dist/` and should not be committed unless a future release process explicitly asks for them.

## Pull request checklist

- [ ] The provider ID is unique and matches its directory name.
- [ ] The manifest declares only implemented capabilities.
- [ ] All required network origins are listed, and no unnecessary origins are included.
- [ ] The provider handles missing or changed website content gracefully.
- [ ] The manifest version was updated when appropriate.
- [ ] `npm run check` passes.
- [ ] No generated `dist/` output, secrets, or unrelated files are included.
- [ ] Any changes to the host API contract are coordinated with the KyouNime Rust Core.

A provider may pass repository checks and still fail at runtime if the target website changes. Include a concise note in the pull request describing what was tested and any known limitations.
