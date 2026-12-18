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

### 3. Catalog generation and releases

- [x] Build extension packages individually from a matching version tag.\n- [x] Support manual single-extension and all-extension batch publishing while keeping per-extension tags and releases.
- [x] Publish immutable ZIP assets and SHA-256 checksums as GitHub Releases.
- [x] Append published manifest snapshots only after release assets exist.
- [x] Regenerate and validate the catalog automatically after publishing.
- [x] Serialize release workflows to prevent concurrent catalog updates.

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
