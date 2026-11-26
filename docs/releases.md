# Automated Extension Releases

A stable extension release is published by pushing a matching Git tag:

```sh
git tag otakudesu-v1.0.0
git push origin otakudesu-v1.0.0
```

The tag format is `<extension-id>-v<major>.<minor>.<patch>`. The extension ID and version must match the `id` and `version` in that tag's `extensions/<id>/manifest.json`. Only stable three-part SemVer versions are currently supported.

## Workflow

The `.github/workflows/release.yml` workflow:

1. Checks out the tagged source, installs the locked npm dependencies, and runs `npm run check`.
2. Builds only the tagged extension with the repository's deterministic ZIP builder.
3. Computes SHA-256 and prepares a release snapshot from the tagged manifest.
4. Creates a GitHub Release named after the tag and uploads the ZIP plus `SHA256SUMS`.
5. Only after the Release is created, checks out the latest `main`, appends the immutable snapshot to `catalog/releases.json`, regenerates `catalog/catalog.json`, validates it, and commits the catalog update.

The workflow uses the repository-provided `GITHUB_TOKEN` with `contents: write`; no personal access token or additional npm dependency is required. A concurrency group serializes releases so concurrent workflows cannot overwrite each other's catalog changes.

## Immutability and recovery

- A release tag and GitHub Release must be new. The workflow fails if GitHub refuses to create an existing release.
- Published ZIP assets are versioned and must not be replaced.
- Existing `id + version` records are immutable. The catalog updater refuses to replace a record with different data.
- The catalog is updated only after the package asset has been uploaded. If the catalog commit fails, the GitHub Release remains available; rerunning requires resolving the failed run rather than overwriting the release.
- Restrict who can create release tags, and protect the release tag pattern with repository rulesets where available. A release tag executes repository workflow code with permission to write releases and the catalog branch.

For a failed catalog update after a successful release, verify the release assets and checksum, then reconcile the matching record on `main` manually. Do not delete or replace an already published asset merely to rerun the workflow.
