#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSIONS_DIR = path.join(ROOT, "extensions");
const RELEASES_FILE = path.join(ROOT, "catalog/releases.json");
const OUTPUT_FILE = path.join(ROOT, "catalog/catalog.json");
const REPOSITORY = "arsa0x/kyounime_extensions";

class CatalogError extends Error {}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new CatalogError(`${path.relative(ROOT, file)}: ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new CatalogError(message);
}

function validSemver(value) {
  return typeof value === "string" &&
    /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value);
}

function compareVersions(a, b) {
  const parse = (version) => {
    const [core, prerelease] = version.split("-", 2);
    return { core: core.split("+", 1)[0].split(".").map(Number), prerelease };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === undefined) return 1;
  if (right.prerelease === undefined) return -1;
  return left.prerelease.localeCompare(right.prerelease, "en", { numeric: true });
}

function validateWebUrl(value, label, nullable = true) {
  if (value === null && nullable) return;
  assert(typeof value === "string" && value.length > 0, `${label} must be a non-empty HTTPS URL or null`);
  let url;
  try { url = new URL(value); } catch { throw new CatalogError(`${label} is not a valid URL`); }
  assert(url.protocol === "https:" && url.hostname, `${label} must use HTTPS`);
}

function discoverExtensions() {
  return fs.readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = path.join(EXTENSIONS_DIR, entry.name);
      const manifestFile = path.join(dir, "manifest.json");
      const metadataFile = path.join(dir, "metadata.json");
      assert(fs.existsSync(manifestFile), `${entry.name}: manifest.json is missing`);
      assert(fs.existsSync(metadataFile), `${entry.name}: metadata.json is missing`);
      const manifest = readJson(manifestFile);
      const metadata = readJson(metadataFile);
      assert(manifest.id === entry.name, `${entry.name}: directory name must match manifest.id`);
      assert(Object.keys(metadata).every((key) => ["description", "icon", "assets", "homepage", "maintainers", "requires"].includes(key)),
        `${entry.name}: metadata.json contains an unsupported field`);
      assert(typeof metadata.description === "string" && metadata.description.trim().length > 0 && metadata.description.length <= 300,
        `${entry.name}: metadata.description must contain 1-300 characters`);
      validateWebUrl(metadata.icon ?? null, `${entry.name}: metadata.icon`);
      validateWebUrl(metadata.homepage ?? null, `${entry.name}: metadata.homepage`);
      const assets = metadata.assets ?? {};
      assert(assets && typeof assets === "object" && !Array.isArray(assets),
        `${entry.name}: metadata.assets must be an object`);
      for (const [kind, assetPath] of Object.entries(assets)) {
        assert(/^[a-z][a-z0-9_-]{0,31}$/.test(kind), `${entry.name}: invalid asset kind "${kind}"`);
        assert(typeof assetPath === "string" && assetPath.trim() && !assetPath.startsWith("/") &&
          !assetPath.includes(String.fromCharCode(92)) && !assetPath.includes(":") &&
          assetPath.split("/").every((part) => part && part !== "." && part !== ".." && /^[A-Za-z0-9._-]+$/.test(part)),
          `${entry.name}: metadata.assets.${kind} must be a safe relative path`);
        const extension = path.posix.extname(assetPath).toLowerCase();
        assert(extension === ".png" || extension === ".webp",
          `${entry.name}: metadata.assets.${kind} must reference PNG or WebP`);
        const assetFile = path.resolve(dir, ...assetPath.split("/"));
        assert(assetFile.startsWith(dir + path.sep) && fs.existsSync(assetFile) &&
          fs.lstatSync(assetFile).isFile() && !fs.lstatSync(assetFile).isSymbolicLink(),
          `${entry.name}: metadata asset not found or not a regular file: ${assetPath}`);
      }
      const maintainers = metadata.maintainers ?? [];
      assert(Array.isArray(maintainers) && maintainers.every((item) => typeof item === "string" && item.trim()),
        `${entry.name}: metadata.maintainers must be an array of non-empty strings`);
      const requires = metadata.requires ?? [];
      assert(Array.isArray(requires) && requires.length <= 8 && new Set(requires).size === requires.length &&
        requires.every((item) => typeof item === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(item)),
        `${entry.name}: metadata.requires must list at most 8 distinct extension ids`);
      return { manifest, metadata };
    });
}

function validateRelease(release, knownIds) {
  assert(release && typeof release === "object" && !Array.isArray(release), "each release must be an object");
  assert(typeof release.id === "string" && knownIds.has(release.id), `release references unknown extension "${release.id}"`);
  assert(typeof release.name === "string" && release.name.trim().length > 0 && release.name.length <= 100, `${release.id}: release name must contain 1-100 characters`);
  assert(validSemver(release.version), `${release.id}: invalid release version "${release.version}"`);
  assert(Number.isInteger(release.api_version) && release.api_version >= 0 && release.api_version <= 0xffffffff, `${release.id}@${release.version}: invalid api_version`);
  assert(Array.isArray(release.content_types) && release.content_types.length > 0 &&
    release.content_types.every((value) => ["anime", "manga"].includes(value)) &&
    new Set(release.content_types).size === release.content_types.length,
    `${release.id}@${release.version}: invalid content_types`);
  assert(Array.isArray(release.capabilities) && release.capabilities.length > 0 &&
    release.capabilities.every((value) => ["ongoing", "complete", "trending", "upcoming", "search", "genres", "genre_search", "details", "media", "resolve"].includes(value)) &&
    new Set(release.capabilities).size === release.capabilities.length,
    `${release.id}@${release.version}: invalid capabilities`);
  const hosts = release.resolve_hosts;
  assert(hosts === undefined || (Array.isArray(hosts) && hosts.length > 0 && hosts.length <= 16 &&
    new Set(hosts).size === hosts.length && hosts.every((host) => typeof host === "string" && host.length > 0 && host.length <= 253)),
    `${release.id}@${release.version}: invalid resolve_hosts`);
  assert((hosts !== undefined) === release.capabilities.includes("resolve"),
    `${release.id}@${release.version}: resolve_hosts must be present exactly when the resolve capability is`);
  assert(typeof release.sha256 === "string" && /^[a-f0-9]{64}$/.test(release.sha256),
    `${release.id}@${release.version}: sha256 must be 64 lowercase hexadecimal characters`);
}

function main() {
  const checkOnly = process.argv.includes("--check");
  const extensions = discoverExtensions();
  const byId = new Map(extensions.map((item) => [item.manifest.id, item]));
  const releaseData = readJson(RELEASES_FILE);
  assert(releaseData.schema_version === 1 && Array.isArray(releaseData.releases),
    "catalog/releases.json must contain schema_version 1 and a releases array");

  const seen = new Set();
  for (const release of releaseData.releases) {
    validateRelease(release, new Set(byId.keys()));
    const key = `${release.id}@${release.version}`;
    assert(!seen.has(key), `duplicate release record: ${key}`);
    seen.add(key);
  }

  for (const { manifest, metadata } of extensions) {
    for (const required of metadata.requires ?? []) {
      assert(required !== manifest.id, `${manifest.id}: metadata.requires must not list the extension itself`);
      const target = byId.get(required);
      assert(target, `${manifest.id}: metadata.requires names unknown extension "${required}"`);
      assert(target.manifest.capabilities.includes("resolve"),
        `${manifest.id}: metadata.requires "${required}" is not a resolver package (no resolve capability)`);
    }
  }

  const latest = new Map();
  for (const release of releaseData.releases) {
    const current = latest.get(release.id);
    if (!current || compareVersions(release.version, current.version) > 0) {
      latest.set(release.id, release);
    }
  }

  const catalog = {
    schema_version: 1,
    extensions: [...latest.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((release) => {
        const { metadata } = byId.get(release.id);
        return {
          id: release.id,
          name: release.name,
          version: release.version,
          description: metadata.description,
          api_version: release.api_version,
          content_types: release.content_types,
          capabilities: release.capabilities,
          ...(release.resolve_hosts ? { resolve_hosts: release.resolve_hosts } : {}),
          ...(metadata.requires && metadata.requires.length > 0 ? { requires: metadata.requires } : {}),
          ...(metadata.icon !== undefined ? { icon: metadata.icon } : {}),
          ...(metadata.assets && Object.keys(metadata.assets).length > 0 ? {
            assets: Object.fromEntries(Object.entries(metadata.assets).map(([kind, assetPath]) => {
              const format = path.posix.extname(assetPath).slice(1).toLowerCase();
              const tag = `${release.id}-v${release.version}`;
              return [kind, {
                url: `https://raw.githubusercontent.com/${REPOSITORY}/${tag}/extensions/${release.id}/${assetPath}`,
                format
              }];
            }))
          } : {}),
          ...(metadata.homepage !== undefined ? { homepage: metadata.homepage } : {}),
          ...(metadata.maintainers !== undefined ? { maintainers: metadata.maintainers } : {}),
          package: {
            url: `https://github.com/${REPOSITORY}/releases/download/${release.id}-v${release.version}/${release.id}-${release.version}.zip`,
            sha256: release.sha256
          }
        };
      })
  };

  const output = JSON.stringify(catalog, null, 2) + "\n";
  if (checkOnly) {
    assert(fs.existsSync(OUTPUT_FILE), "catalog/catalog.json is missing; run npm run catalog:generate");
    assert(fs.readFileSync(OUTPUT_FILE, "utf8") === output,
      "catalog/catalog.json is out of date; run npm run catalog:generate");
    console.log(`Catalog is valid (${catalog.extensions.length} published extension(s)).`);
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, output);
  console.log(`Generated catalog/catalog.json (${catalog.extensions.length} published extension(s)).`);
}

try {
  main();
} catch (error) {
  console.error("Catalog error: " + error.message);
  process.exitCode = 1;
}
