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

Before implementing an online catalog, agree on the metadata users need to see when browsing providers. At minimum, a catalog entry should identify a provider and point to an immutable package artifact.

Proposed fields:

| Field | Purpose |
| --- | --- |
| `id` | Stable provider ID; must match `manifest.id`. |
| `name` | Display name. |
| `version` | Published provider version. |
| `description` | Short explanation of the source and supported content. |
| `content_types` | Anime and/or manga. |
| `capabilities` | Operations supported by the provider. |
| `icon` | Optional HTTPS image URL for catalog presentation. |
| `homepage` | Optional HTTPS URL for the source website or project page. |
| `package_url` | HTTPS URL to the versioned ZIP package. |
| `sha256` | SHA-256 digest of the exact ZIP bytes. |

The catalog should not duplicate the manifest as a second source of truth. Fields such as `id`, `name`, `version`, `content_types`, and `capabilities` should be derived from the validated manifest when the catalog is generated. Presentation-only metadata can live in a separate repository-owned metadata file.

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
