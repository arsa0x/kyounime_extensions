# Extension Catalog

This document describes the catalog format and the repository data used to generate it. It is separate from the extension runtime manifest and does not change the package format.

## Files

- `extensions/<id>/manifest.json`: runtime contract and provider identity.
- `extensions/<id>/metadata.json`: presentation metadata for the catalog.
- `catalog/releases.json`: immutable snapshots for versions that have actually been published.
- `catalog/catalog.json`: generated catalog consumed by KyouNime.
- `catalog/*.schema.json`: JSON Schema definitions for these public data formats.

## Presentation metadata

Every provider directory must contain a `metadata.json` file:

```json
{
  "description": "Anime streaming provider for Otakudesu.",
  "assets": {
    "icon": "assets/icon.webp"
  },
  "homepage": "https://otakudesu.blog",
  "maintainers": ["arsa0x"]
}
```

- `description` is required and limited to 300 characters.
- `assets` is an optional object mapping asset kinds (for example, `icon` or `banner`) to relative PNG/WebP paths included in the extension package.
- Each asset is limited to 512 KiB; declared assets together are limited to 5 MiB. Absolute paths, traversal components, backslashes, and symlinks are rejected.
- The legacy `icon` field remains an optional HTTPS URL or null for compatibility. Prefer `assets.icon` for new extensions.
- `homepage` is an optional HTTPS URL or null.
- `maintainers` is an optional array of display names or GitHub handles.
- `requires` is an optional list of up to 8 ids of resolver packages (extensions in this repository that declare the `resolve` capability) that this extension needs to play its embed pages. The catalog generator rejects unknown ids, the extension itself, and packages without the `resolve` capability.

Only presentation fields belong here. Do not repeat the manifest ID, version, API version, content types, or capabilities.

## Requiring resolver packages

A source that returns embed pages needs a resolver package for the provider
behind them. Without help, a user would install the source, press play, and
fail until they discover the resolver on their own. List the resolvers in the
source's `metadata.json`:

```json
{
  "description": "Anime streaming provider for Example.",
  "requires": ["resolver-vidhide"]
}
```

The generated catalog entry then carries `"requires": ["resolver-vidhide"]`, and
the app offers to install the listed packages together with the source. Resolver
entries also list the hosts they handle (`resolve_hosts`, copied from the
release snapshot), so the user sees what they are installing before confirming.
Add a resolver to `requires` only for providers the source actually returns.

## Published release snapshots

The current manifest can describe an unreleased development version. It must not cause the online catalog to advertise a package that does not exist yet.

For that reason, `catalog/releases.json` records the manifest values and checksum captured by the release process after a package has been built and published:

```json
{
  "schema_version": 1,
  "releases": [
    {
      "id": "otakudesu",
      "name": "Otakudesu",
      "version": "1.0.0",
      "api_version": 1,
      "content_types": ["anime"],
      "capabilities": ["ongoing", "search", "details", "media"],
      "sha256": "64-lowercase-hexadecimal-characters"
    }
  ]
}
```

The checksum above is illustrative, not a real release checksum. Release records are append-only: do not edit an existing version's snapshot or checksum after publication. The GitHub Actions workflow in `.github/workflows/release.yml` creates a new record only after the corresponding ZIP and checksum have been built and uploaded to a GitHub Release.

## Generated catalog

The generator selects the highest stable SemVer release for each extension. The package URL is deterministic:

`https://github.com/arsa0x/kyounime_extensions/releases/download/<id>-v<version>/<id>-<version>.zip`

The catalog entry combines the published manifest snapshot, current presentation metadata, and the exact ZIP checksum. For each declared asset, the generator derives a version-tagged raw GitHub URL so Browse can load it before installation. The installed package also carries the same file for offline use:

```json
{
  "schema_version": 1,
  "extensions": [
    {
      "id": "otakudesu",
      "name": "Otakudesu",
      "version": "1.0.0",
      "description": "Anime streaming provider for Otakudesu.",
      "api_version": 1,
      "content_types": ["anime"],
      "capabilities": ["ongoing", "search", "details", "media"],
      "assets": {
        "icon": {
          "url": "https://raw.githubusercontent.com/arsa0x/kyounime_extensions/otakudesu-v1.0.0/extensions/otakudesu/assets/icon.webp",
          "format": "webp"
        }
      },
      "homepage": "https://otakudesu.blog",
      "maintainers": ["arsa0x"],
      "package": {
        "url": "https://github.com/arsa0x/kyounime_extensions/releases/download/otakudesu-v1.0.0/otakudesu-1.0.0.zip",
        "sha256": "64-lowercase-hexadecimal-characters"
      }
    }
  ]
}
```

The catalog is intentionally empty until at least one extension has a published release record. Source code present in the repository is not automatically considered installable from the online catalog.

## Publishing a release

The release workflow supports two entry points:

- Push a tag that follows `<extension-id>-v<major>.<minor>.<patch>` (for example, `otakudesu-v1.0.1`) to publish one extension from that tagged commit.\n- Run **Publish extension release** manually with `extension_id=all` to publish every extension at the version currently declared in its manifest, or provide one extension ID to publish only that extension.

The workflow validates the repository, builds selected extensions in parallel, and creates a separate immutable GitHub Release for each extension with its ZIP and `SHA256SUMS`. Only after all selected releases succeed does a single catalog job append their immutable snapshots to `catalog/releases.json` on `main` and regenerate `catalog/catalog.json`. A failed extension therefore prevents the batch catalog update; already-created GitHub Releases remain immutable and can be picked up by a later workflow run.

To publish an extension:

1. Update the extension's `manifest.json` version and merge that change into `main`.
2. Create and push the matching tag against the merged commit: `git tag -a <id>-v<version> -m "Release <id> <version>"`, then `git push origin <id>-v<version>`.
3. Wait for the **Publish extension release** workflow to finish. Confirm that the GitHub Release contains the ZIP and `SHA256SUMS`, and that the catalog commit on `main` contains the new release record.

Do not manually add release records or regenerate the catalog as part of the version-bump change. The workflow does that after the package is successfully published. Tags and published version snapshots are immutable; use a new version if a release needs to be corrected.

## Commands

```sh
# Regenerate catalog/catalog.json from releases.json and extension metadata.
npm run catalog:generate

# Fail if catalog/catalog.json is missing or stale.
npm run catalog:check

# Run catalog consistency checks with all other repository checks.
npm run check
```

The generator requires no additional npm dependency. The committed catalog is deterministic, so CI can detect stale generated output by comparing exact file contents.


## Local publishing (without GitHub Actions)

When GitHub Actions minutes are unavailable, use the local publisher from a clean, up-to-date `main` checkout. It requires Node.js/npm and Git. Publishing requires the GitHub CLI (`gh`) authenticated for this repository; `--dry-run` only builds packages and does not require `gh`.

```sh
npm ci
npm run release -- --all --dry-run
npm run release -- --all
```

To publish only one extension:

```sh
npm run release -- otakudesu --dry-run
npm run release -- otakudesu
```

Use `--dry-run` first to run checks and build packages without creating releases or changing the catalog. The normal publisher runs the repository checks, builds every selected ZIP before publishing any of them, creates or verifies the corresponding immutable GitHub Releases, then appends the release snapshots and regenerates the catalog. It commits and pushes the catalog update to `main` once after the complete batch. If a previous run stopped partway through publishing, rerun the same command: already-created releases are accepted only when their ZIP and checksum assets exactly match the locally rebuilt package.

The command intentionally refuses to run unless the current branch is `main`, the working tree is clean, and local `main` exactly matches `origin/main`. It does not create or push source tags; the GitHub Release command creates a tag from the verified current `main` commit. When rerunning a partially completed batch, an existing release is accepted only if its ZIP and `SHA256SUMS` exactly match the locally rebuilt files; its original tag may point to an older commit. If the release does not exist but its tag already exists, that tag must still point to the current `main` commit.
