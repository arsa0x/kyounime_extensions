# Repository Roadmap

This document separates work that belongs in the extension source repository from work that requires changes to the KyouNime application or Rust Core.

## Current repository responsibilities

The repository currently:

- stores provider source code under `extensions/`;
- provides JavaScript and TypeScript starter templates under `templates/`;
- type-checks TypeScript and bundles provider sources;
- validates manifests and package limits against the supported host contract;
- produces ZIP packages for manual installation and testing.

## Proposed next milestones

### 1. Contribution and validation baseline

- [x] Document the authoring workflow.
- [x] Provide JavaScript and TypeScript templates.
- [x] Validate both templates in CI.
- [x] Document contribution and pull request expectations.

### 2. Catalog metadata contract

- [x] Define the versioned catalog JSON contract in `catalog/catalog.schema.json`.
- [x] Keep presentation metadata in `extensions/<id>/metadata.json`.
- [x] Keep immutable published-release snapshots in `catalog/releases.json`.
- [x] Generate `catalog/catalog.json` from release snapshots and presentation metadata.
- [x] Validate generated catalog output as part of `npm run check`.

A catalog entry contains:

| Field | Source |
| --- | --- |
| `id`, `name`, `version` | Release snapshot captured from the validated manifest. |
| `api_version`, `content_types`, `capabilities` | Release snapshot captured from the validated manifest. |
| `description`, `icon`, `homepage`, `maintainers` | Extension `metadata.json`. |
| `package.url` | Deterministic GitHub Release asset URL. |
| `package.sha256` | SHA-256 recorded after the ZIP is built and published. |

The current source manifest is not necessarily the latest published version: developers may already be preparing a newer, unreleased version. Therefore, `catalog/releases.json` stores a small immutable snapshot of the manifest fields and checksum for each published version. The catalog generator selects the highest stable SemVer version for each extension. Presentation metadata remains editable independently.

Only stable `MAJOR.MINOR.PATCH` versions are currently included in the catalog contract. Prerelease support can be added later if the app needs it.

Generate or verify the catalog:

```sh
npm run catalog:generate
npm run catalog:check
```

A new extension must include `metadata.json` before it can be included in a release catalog.

### 3. Catalog generation and releases

After the metadata contract is agreed:

- generate a machine-readable catalog from validated manifests and presentation metadata;
- package each provider as a versioned artifact;
- publish immutable artifacts and their SHA-256 checksums;
- publish the catalog only after all referenced artifacts exist;
- validate that every catalog entry matches its manifest and artifact.

A GitHub Release or another HTTPS static hosting location can serve as the initial distribution source. The catalog format should remain independent of the hosting provider.

### 4. KyouNime catalog integration

This is a separate application task, not part of the extension repository alone. The app will need to:

- fetch the catalog over HTTPS;
- display provider metadata and compatibility information;
- download the selected ZIP;
- verify its SHA-256 digest before installation;
- use the existing Rust Core package installer;
- handle network failures, unavailable versions, and incompatible API versions.

The app should continue to support manual ZIP installation.

## Non-goals for the current repository stage

- Do not change the Rust Core runtime or Flutter UI here.
- Do not invent an extension signing or trust system.
- Do not treat a catalog listing as proof that a provider is safe or maintained.
- Do not overwrite versioned package artifacts after publication.
