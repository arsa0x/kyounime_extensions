#!/usr/bin/env node

// Build KyouNime extension packages.
//
//   npm run build
//   node index.js extensions/otakudesu
//   node index.js extensions/otakudesu --out /tmp/extensions --minify
//   node index.js --check
//
// Each package contains manifest.json and the single bundled script named by
// manifest.entry. Rust Core remains the final authority for installation and
// runtime validation; this tool validates the same manifest/package limits
// and prepares deterministic ZIP files.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EXTENSIONS_DIR = path.join(ROOT, "extensions");

const SUPPORTED_API_VERSION = 1;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 256;
const MAX_ASSET_BYTES = 512 * 1024;
const MAX_TOTAL_ASSETS_BYTES = 5 * 1024 * 1024;

const CAPABILITIES = new Set([
  "ongoing",
  "complete",
  "trending",
  "upcoming",
  "search",
  "genres",
  "genre_search",
  "details",
  "media",
  "resolve",
]);
const CONTENT_TYPES = new Set(["anime", "manga"]);

// Feeds and the source page layout (same rules as the core's manifest check).
const LISTING_CAPABILITIES = ["ongoing", "trending", "complete", "upcoming"];
const LAYOUT_COMPONENTS = new Set(["carousel", "horizontal", "grid"]);
const MAX_FEEDS = 16;
const MAX_LAYOUT_SECTIONS = 12;
const MAX_LABEL_CHARS = 60;

class BuildError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "BuildError";
    this.detail = detail;
  }
}

const rel = (file) => path.relative(process.cwd(), file) || ".";
const kib = (bytes) => (bytes / 1024).toFixed(1) + " KiB";

function parseArgs(argv) {
  const args = {
    dirs: [],
    out: path.join(ROOT, "dist"),
    minify: false,
    check: false,
    all: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "-h" || arg === "--help") args.help = true;
    else if (arg === "--minify") args.minify = true;
    else if (arg === "--check") args.check = true;
    else if (arg === "--all") args.all = true;
    else if (arg === "--out") {
      if (!argv[i + 1] || argv[i + 1].startsWith("-")) {
        throw new BuildError("--out needs a directory");
      }
      args.out = path.resolve(argv[++i]);
    } else if (arg.startsWith("-")) {
      throw new BuildError(`Unknown option ${arg} (see --help)`);
    } else {
      args.dirs.push(path.resolve(arg));
    }
  }

  return args;
}

function usage() {
  console.log(`KyouNime extension builder

Usage:
  npm run build
  node index.js [extension-directory ...] [options]

Options:
  --out <dir>   Output directory (default: dist)
  --minify      Minify the bundled script
  --check       Validate and bundle without writing output
  --all         Build every extension under extensions/
  -h, --help    Show this help

The source may be JavaScript or TypeScript. manifest.json determines the
output script path through its "entry" field. Imported local modules are
bundled because the KyouNime runtime loads one script per extension.`);
}

// --------------------------------------------------------------- manifest

function requiredString(manifest, key, maxLength) {
  const value = manifest[key];

  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BuildError(
      `manifest "${key}" is required and must be a non-empty string`,
    );
  }

  if ([...value].length > maxLength) {
    throw new BuildError(
      `manifest "${key}" is too long (maximum ${maxLength} characters)`,
    );
  }

  return value;
}

function normalizeOrigin(value) {
  if (typeof value !== "string") {
    throw new BuildError("allowed_origins must contain only strings");
  }

  if (value.includes("*")) return normalizeWildcardOrigin(value);

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new BuildError(`allowed origin "${value}" is not a valid URL`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BuildError(`allowed origin "${value}" must use HTTP or HTTPS`);
  }
  if (!url.hostname || url.username || url.password) {
    throw new BuildError(
      `allowed origin "${value}" must not contain credentials and must have a host`,
    );
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new BuildError(
      `allowed origin "${value}" must not contain a path, query, or fragment`,
    );
  }

  // WHATWG URL normalizes host casing and removes default ports, matching
  // reqwest::Url::origin().ascii_serialization() in Rust Core.
  return url.origin;
}

/** Only `https://*.domain.tld`, as Rust Core accepts it. */
function normalizeWildcardOrigin(value) {
  const match = /^https:\/\/\*\.([^/?#@:*]+)\/?$/.exec(value);
  const domain = match?.[1].toLowerCase();
  let valid = false;

  if (domain?.includes(".") && !domain.startsWith(".") && !domain.endsWith(".")) {
    try {
      // Rejects anything the URL parser would rewrite, including IP shorthands.
      valid =
        new URL(`https://${domain}/`).hostname === domain &&
        !/^[\d.]+$/.test(domain);
    } catch {
      valid = false;
    }
  }

  if (!valid) {
    throw new BuildError(
      `allowed origin "${value}" is not a valid wildcard: use https://*.domain.tld`,
    );
  }
  return `https://*.${domain}`;
}

function validateEntry(entry) {
  if (typeof entry !== "string" || entry.length === 0) {
    throw new BuildError('manifest "entry" must be a non-empty string');
  }

  if (
    entry.startsWith("/") ||
    entry.startsWith("\\") ||
    entry.includes(":") ||
    entry.includes("\0") ||
    entry
      .split(/[\\/]/)
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new BuildError(
      `invalid entry "${entry}": expected a safe relative path without empty, "." or ".." components`,
    );
  }

  if (!entry.endsWith(".js") && !entry.endsWith(".mjs")) {
    throw new BuildError(
      `invalid entry "${entry}": the entry must end in .js or .mjs`,
    );
  }

  return entry;
}

const FORBIDDEN_IMAGE_HEADERS = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function checkLabel(what, value) {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    [...value].length > MAX_LABEL_CHARS
  ) {
    throw new BuildError(`${what} must be 1-${MAX_LABEL_CHARS} characters`);
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new BuildError(`${what} must not contain control characters`);
  }
}

function checkKeys(object, allowed, what) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      throw new BuildError(
        `${what} has an unknown key "${key}". Allowed: ${allowed.join(", ")}`,
      );
    }
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates `feeds` and `layout`. Returns notes: problems that do not stop
 * the build but that the author should know about.
 */
function validateFeedsAndLayout(manifest, contentTypes, capabilities) {
  const notes = [];
  const declared = manifest.feeds === undefined ? [] : manifest.feeds;

  if (!Array.isArray(declared) || declared.length > MAX_FEEDS) {
    throw new BuildError(
      `manifest "feeds" must be an array with at most ${MAX_FEEDS} entries`,
    );
  }

  const feedIds = new Set();
  const customIds = [];

  for (const [index, feed] of declared.entries()) {
    const where = `manifest "feeds[${index}]"`;
    if (!isPlainObject(feed)) throw new BuildError(`${where} must be an object`);
    checkKeys(feed, ["id", "name", "content_type"], where);

    if (typeof feed.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(feed.id)) {
      throw new BuildError(
        `${where} has an invalid id. Use 1-64 characters of a-z, 0-9, "_" or "-", starting with a letter or digit`,
      );
    }
    if (feedIds.has(feed.id)) {
      throw new BuildError(`feed "${feed.id}" is declared more than once`);
    }
    feedIds.add(feed.id);

    checkLabel(`name of feed "${feed.id}"`, feed.name);

    if (feed.content_type !== undefined && !contentTypes.has(feed.content_type)) {
      throw new BuildError(
        `feed "${feed.id}" has content_type ${JSON.stringify(feed.content_type)}, which is not in content_types`,
      );
    }

    if (LISTING_CAPABILITIES.includes(feed.id)) {
      if (capabilities.has(feed.id)) {
        throw new BuildError(
          `feed "${feed.id}" is already offered by the "${feed.id}" capability: declare it once`,
        );
      }
    } else if (CAPABILITIES.has(feed.id)) {
      throw new BuildError(
        `feed id "${feed.id}" is reserved: it is the name of a capability`,
      );
    }

    if (!LISTING_CAPABILITIES.includes(feed.id)) customIds.push(feed.id);
  }

  // Every feed the app can show: a declared listing capability is a feed too.
  const known = new Set(feedIds);
  for (const id of LISTING_CAPABILITIES) {
    if (capabilities.has(id)) known.add(id);
  }

  if (manifest.layout === undefined) return notes;

  if (!isPlainObject(manifest.layout)) {
    throw new BuildError('manifest "layout" must be an object');
  }
  checkKeys(manifest.layout, ["sections"], 'manifest "layout"');

  const sections = manifest.layout.sections;
  if (
    !Array.isArray(sections) ||
    sections.length === 0 ||
    sections.length > MAX_LAYOUT_SECTIONS
  ) {
    throw new BuildError(
      `manifest "layout.sections" must be an array of 1-${MAX_LAYOUT_SECTIONS} sections`,
    );
  }

  const used = new Set();
  for (const [index, section] of sections.entries()) {
    const where = `layout section ${index + 1}`;
    if (!isPlainObject(section)) throw new BuildError(`${where} must be an object`);
    checkKeys(section, ["component", "feed", "title"], where);

    if (typeof section.component !== "string" || !LAYOUT_COMPONENTS.has(section.component)) {
      throw new BuildError(
        `${where} has an unknown component ${JSON.stringify(section.component)}. Supported: ${[...LAYOUT_COMPONENTS].join(", ")}`,
      );
    }
    if (typeof section.feed !== "string" || !known.has(section.feed)) {
      throw new BuildError(
        `${where} uses feed ${JSON.stringify(section.feed)}, which this extension does not offer`,
      );
    }
    if (used.has(section.feed)) {
      throw new BuildError(`layout uses feed "${section.feed}" more than once`);
    }
    used.add(section.feed);

    if (section.title !== undefined) checkLabel(`title of ${where}`, section.title);

    if (section.component === "grid" && index !== sections.length - 1) {
      throw new BuildError(
        "a grid section must be the last one: it keeps growing as pages load",
      );
    }
  }

  for (const id of customIds) {
    if (!used.has(id)) {
      notes.push(
        `feed "${id}" is not in the layout, so the source page never shows it`,
      );
    }
  }

  return notes;
}

function validateImageHeaders(value) {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    throw new BuildError('manifest "image_headers" must be an array');
  }

  for (const [index, rule] of value.entries()) {
    if (
      rule === null ||
      typeof rule !== "object" ||
      Array.isArray(rule) ||
      !Array.isArray(rule.hosts) ||
      rule.hosts.length === 0 ||
      rule.headers === null ||
      typeof rule.headers !== "object" ||
      Array.isArray(rule.headers)
    ) {
      throw new BuildError(`manifest "image_headers[${index}]" must contain non-empty hosts and a headers object`);
    }

    for (const pattern of rule.hosts) {
      if (typeof pattern !== "string" || !pattern) {
        throw new BuildError(`manifest "image_headers[${index}].hosts" must contain non-empty host patterns`);
      }

      const wildcard = pattern.startsWith("*.");
      const host = (wildcard ? pattern.slice(2) : pattern).toLowerCase();
      if (
        host.includes("*") ||
        host.startsWith(".") ||
        host.endsWith(".")
      ) {
        throw new BuildError(`invalid image header host pattern "${pattern}"`);
      }

      let url;
      try {
        url = new URL(`https://${host}/`);
      } catch {
        throw new BuildError(`invalid image header host pattern "${pattern}"`);
      }
      if (
        url.hostname !== host ||
        url.port ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        (wildcard && (!host.includes(".") || /^[0-9.]+$/.test(host)))
      ) {
        throw new BuildError(`invalid image header host pattern "${pattern}"`);
      }
    }

    const seen = new Set();
    for (const [name, headerValue] of Object.entries(rule.headers)) {
      if (
        typeof name !== "string" ||
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)
      ) {
        throw new BuildError(`invalid image header name "${name}"`);
      }
      const normalized = name.toLowerCase();
      if (seen.has(normalized)) {
        throw new BuildError(`duplicate image header name "${name}"`);
      }
      seen.add(normalized);
      if (FORBIDDEN_IMAGE_HEADERS.has(normalized)) {
        throw new BuildError(`image header "${name}" is not allowed`);
      }
      if (
        typeof headerValue !== "string" ||
        [...headerValue].some((character) => { const code = character.charCodeAt(0); return code !== 9 && (code < 32 || code > 126) && (code < 128 || code > 255); })
      ) {
        throw new BuildError(`invalid value for image header "${name}"`);
      }
    }
  }
}

function readManifest(dir) {
  const file = path.join(dir, "manifest.json");
  if (!fs.existsSync(file)) {
    throw new BuildError(`manifest.json not found in ${rel(dir)}`);
  }

  const text = fs.readFileSync(file, "utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES) {
    throw new BuildError("manifest.json is too large (limit 64 KiB)");
  }

  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new BuildError("manifest.json is not valid JSON: " + error.message);
  }

  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest)
  ) {
    throw new BuildError("manifest.json must contain a JSON object");
  }

  const id = requiredString(manifest, "id", 64);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || id.endsWith(".")) {
    throw new BuildError(
      `invalid id "${id}": use 1-64 lowercase ASCII letters, digits, ".", "_" or "-", starting with a letter or digit and not ending in "."`,
    );
  }

  const name = requiredString(manifest, "name", 100);
  const version = requiredString(manifest, "version", 32);

  if (
    !Number.isInteger(manifest.api_version) ||
    manifest.api_version < 0 ||
    manifest.api_version > 0xffffffff
  ) {
    throw new BuildError(
      'manifest "api_version" must be an unsigned 32-bit integer',
    );
  }
  if (manifest.api_version !== SUPPORTED_API_VERSION) {
    throw new BuildError(
      `manifest targets API v${manifest.api_version}; this tooling supports v${SUPPORTED_API_VERSION}`,
    );
  }

  if (
    !Array.isArray(manifest.content_types) ||
    manifest.content_types.length === 0
  ) {
    throw new BuildError('manifest "content_types" must be a non-empty array');
  }

  const contentTypes = new Set();
  for (const contentType of manifest.content_types) {
    if (typeof contentType !== "string" || !CONTENT_TYPES.has(contentType)) {
      throw new BuildError(
        `unknown content type "${contentType}". Supported: ${[...CONTENT_TYPES].join(", ")}`,
      );
    }
    if (contentTypes.has(contentType)) {
      throw new BuildError(
        `manifest "content_types" contains duplicate "${contentType}"`,
      );
    }
    contentTypes.add(contentType);
  }

  if (
    !Array.isArray(manifest.capabilities) ||
    manifest.capabilities.length === 0
  ) {
    throw new BuildError('manifest "capabilities" must be a non-empty array');
  }

  const capabilities = new Set();
  for (const capability of manifest.capabilities) {
    if (typeof capability !== "string" || !CAPABILITIES.has(capability)) {
      throw new BuildError(
        `unknown capability "${capability}". Supported: ${[...CAPABILITIES].join(", ")}`,
      );
    }
    capabilities.add(capability);
  }

  if (capabilities.has("resolve") && !capabilities.has("media")) {
    throw new BuildError(
      'the "resolve" capability needs "media": it resolves what media returns',
    );
  }

  const entry =
    manifest.entry === undefined ? "index.js" : validateEntry(manifest.entry);

  const allowedOrigins =
    manifest.allowed_origins === undefined ? [] : manifest.allowed_origins;
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length > 16) {
    throw new BuildError(
      'manifest "allowed_origins" must be an array with at most 16 entries',
    );
  }
  const origins = allowedOrigins.map(normalizeOrigin);
  validateImageHeaders(manifest.image_headers);
  const notes = validateFeedsAndLayout(manifest, contentTypes, capabilities);

  return {
    id,
    name,
    version,
    apiVersion: manifest.api_version,
    contentTypes: [...contentTypes],
    capabilities: [...capabilities],
    entry,
    allowedOrigins: origins,
    notes,
    text,
  };
}

// ------------------------------------------------------------- metadata

function readMetadata(dir, entry) {
  const file = path.join(dir, "metadata.json");
  if (!fs.existsSync(file)) return { text: null, assets: [] };
  if (!fs.lstatSync(file).isFile())
    throw new BuildError("metadata.json must be a regular file");

  const text = fs.readFileSync(file, "utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES) {
    throw new BuildError("metadata.json is too large (limit 64 KiB)");
  }

  let metadata;
  try {
    metadata = JSON.parse(text);
  } catch (error) {
    throw new BuildError("metadata.json is not valid JSON: " + error.message);
  }
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata)
  ) {
    throw new BuildError("metadata.json must contain a JSON object");
  }

  const allowed = new Set([
    "description",
    "icon",
    "assets",
    "homepage",
    "maintainers",
  ]);
  for (const key of Object.keys(metadata)) {
    if (!allowed.has(key))
      throw new BuildError(`metadata.json contains unsupported field "${key}"`);
  }
  if (
    typeof metadata.description !== "string" ||
    !metadata.description.trim() ||
    metadata.description.length > 300
  ) {
    throw new BuildError(
      'metadata "description" must contain 1-300 characters',
    );
  }

  for (const key of ["icon", "homepage"]) {
    const value = metadata[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !value.trim()) {
      throw new BuildError(`metadata "${key}" must be an HTTPS URL or null`);
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new BuildError(`metadata "${key}" is not a valid URL`);
    }
    if (url.protocol !== "https:" || !url.hostname) {
      throw new BuildError(`metadata "${key}" must use HTTPS`);
    }
  }

  if (
    metadata.maintainers !== undefined &&
    (!Array.isArray(metadata.maintainers) ||
      !metadata.maintainers.every(
        (item) => typeof item === "string" && item.trim(),
      ))
  ) {
    throw new BuildError(
      'metadata "maintainers" must be an array of non-empty strings',
    );
  }

  const assets = [];
  const declaredPaths = new Set();
  let totalAssetBytes = 0;
  if (metadata.assets !== undefined) {
    if (
      metadata.assets === null ||
      typeof metadata.assets !== "object" ||
      Array.isArray(metadata.assets)
    ) {
      throw new BuildError('metadata "assets" must be an object');
    }

    for (const [kind, assetPath] of Object.entries(metadata.assets).sort(
      ([a], [b]) => a.localeCompare(b),
    )) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(kind))
        throw new BuildError(`invalid asset kind "${kind}"`);
      if (typeof assetPath !== "string" || !assetPath.trim()) {
        throw new BuildError(
          `metadata.assets.${kind} must be a relative file path`,
        );
      }
      if (
        assetPath.startsWith("/") ||
        assetPath.includes(String.fromCharCode(92)) ||
        assetPath.includes(":") ||
        assetPath.includes("\0") ||
        assetPath
          .split("/")
          .some(
            (part) =>
              !part ||
              part === "." ||
              part === ".." ||
              !/^[A-Za-z0-9._-]+$/.test(part),
          )
      ) {
        throw new BuildError(`metadata.assets.${kind} has an unsafe path`);
      }
      if (
        assetPath === "manifest.json" ||
        assetPath === "metadata.json" ||
        assetPath === entry
      ) {
        throw new BuildError(
          `metadata.assets.${kind} conflicts with a reserved package file`,
        );
      }
      if (declaredPaths.has(assetPath))
        throw new BuildError(
          `asset path "${assetPath}" is declared more than once`,
        );
      declaredPaths.add(assetPath);

      const absolute = path.resolve(dir, ...assetPath.split("/"));
      const relative = path.relative(dir, absolute);
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative)
      ) {
        throw new BuildError(
          `metadata.assets.${kind} resolves outside the extension directory`,
        );
      }

      let current = dir;
      for (const part of assetPath.split("/")) {
        current = path.join(current, part);
        let stat;
        try {
          stat = fs.lstatSync(current);
        } catch {
          throw new BuildError(`metadata asset not found: ${assetPath}`);
        }
        if (stat.isSymbolicLink())
          throw new BuildError(
            `metadata asset must not use symlinks: ${assetPath}`,
          );
        if (current !== absolute && !stat.isDirectory()) {
          throw new BuildError(
            `metadata asset parent is not a directory: ${assetPath}`,
          );
        }
      }

      const stat = fs.lstatSync(absolute);
      if (!stat.isFile())
        throw new BuildError(
          `metadata asset is not a regular file: ${assetPath}`,
        );
      if (stat.size > MAX_ASSET_BYTES)
        throw new BuildError(
          `asset "${assetPath}" exceeds the 512 KiB per-asset limit`,
        );

      const extension = path.posix.extname(assetPath).toLowerCase();
      const data = fs.readFileSync(absolute);
      const isPng =
        extension === ".png" &&
        data.length >= 8 &&
        data
          .subarray(0, 8)
          .equals(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
      const isWebp =
        extension === ".webp" &&
        data.length >= 12 &&
        data.toString("ascii", 0, 4) === "RIFF" &&
        data.toString("ascii", 8, 12) === "WEBP";
      if (!isPng && !isWebp) {
        throw new BuildError(
          `asset "${assetPath}" must be a valid PNG or WebP file matching its extension`,
        );
      }

      totalAssetBytes += data.length;
      if (totalAssetBytes > MAX_TOTAL_ASSETS_BYTES)
        throw new BuildError(
          "extension assets exceed the 5 MiB total asset limit",
        );
      assets.push({ name: assetPath, data });
    }
  }

  return { text, assets };
}

// --------------------------------------------------------------- source

function findSource(dir, entry) {
  const extension = entry.endsWith(".mjs") ? ".mjs" : ".js";
  const base = entry.slice(0, -extension.length);
  const tsFile = path.join(dir, base + ".ts");
  const sourceFile = path.join(dir, entry);

  if (fs.existsSync(tsFile) && fs.statSync(tsFile).isFile()) {
    return { file: tsFile, language: "TypeScript" };
  }
  if (fs.existsSync(sourceFile) && fs.statSync(sourceFile).isFile()) {
    return { file: sourceFile, language: "JavaScript" };
  }

  throw new BuildError(
    `no source found: expected ${rel(tsFile)} or ${rel(sourceFile)}`,
  );
}

// ---------------------------------------------------------------- bundle

async function bundle(source, minify) {
  let result;

  try {
    result = await esbuild.build({
      entryPoints: [source.file],
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
      target: "es2020",
      minify,
      legalComments: "none",
      charset: "utf8",
      logLevel: "silent",
    });
  } catch (error) {
    if (error && Array.isArray(error.errors)) {
      const messages = await esbuild.formatMessages(error.errors, {
        kind: "error",
        color: false,
        terminalWidth: 100,
      });
      throw new BuildError("bundling failed", messages.join("\n").trimEnd());
    }
    throw error;
  }

  const warnings = await esbuild.formatMessages(result.warnings, {
    kind: "warning",
    color: false,
    terminalWidth: 100,
  });

  return {
    js: result.outputFiles[0].text,
    notes: warnings.map((warning) => warning.trimEnd()),
  };
}

// ------------------------------------------------------------------- zip

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A deterministic ZIP writer with no external dependencies. */
function makeZip(files) {
  if (files.length > MAX_ARCHIVE_ENTRIES) {
    throw new BuildError(
      `the package contains more than ${MAX_ARCHIVE_ENTRIES} entries`,
    );
  }

  const DOS_TIME = 0;
  const DOS_DATE = (1 << 5) | 1; // 1980-01-01
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of files) {
    const nameBuffer = Buffer.from(name, "utf8");
    if (nameBuffer.length > 0xffff) {
      throw new BuildError(`ZIP entry name is too long: ${name}`);
    }

    const crc = crc32(data);
    let method = 8;
    let body = zlib.deflateRawSync(data, { level: 9 });
    if (body.length >= data.length) {
      method = 0;
      body = data;
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);

    offset += local.length + nameBuffer.length + body.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuffer, end]);
}

// ------------------------------------------------------------------ build

async function buildOne(dir, args) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new BuildError(`${rel(dir)} is not a directory`);
  }

  console.log(rel(dir));
  const manifest = readManifest(dir);
  const metadata = readMetadata(dir, manifest.entry);
  const source = findSource(dir, manifest.entry);
  console.log(
    `  id       ${manifest.id} ${manifest.version} [${manifest.capabilities.join(", ")}]`,
  );
  console.log(`  source   ${rel(source.file)} (${source.language})`);

  const { js, notes: bundleNotes } = await bundle(source, args.minify);
  const notes = [...manifest.notes, ...bundleNotes];
  const script = Buffer.from(js, "utf8");

  if (script.length > MAX_ENTRY_BYTES) {
    throw new BuildError(
      `the bundled script is ${kib(script.length)}; Rust Core allows at most 4 MiB per file`,
    );
  }

  for (const note of notes) {
    console.warn("  warning  " + note.replace(/\n/g, "\n           "));
  }

  console.log(
    `  bundle   ${kib(script.length)}${args.minify ? " (minified)" : ""}`,
  );

  const manifestBuffer = Buffer.from(manifest.text, "utf8");
  const metadataBuffer =
    metadata.text === null ? null : Buffer.from(metadata.text, "utf8");
  const packageFiles = [
    { name: "manifest.json", data: manifestBuffer },
    { name: manifest.entry, data: script },
    ...(metadataBuffer
      ? [{ name: "metadata.json", data: metadataBuffer }]
      : []),
    ...metadata.assets,
  ].sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = packageFiles.reduce(
    (sum, file) => sum + file.data.length,
    0,
  );
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new BuildError(
      `the uncompressed package is ${kib(totalBytes)}; Rust Core allows at most 16 MiB total`,
    );
  }

  const zip = makeZip(packageFiles);

  if (zip.length > MAX_ARCHIVE_BYTES) {
    throw new BuildError(
      `the ZIP is ${kib(zip.length)}; Rust Core allows at most 16 MiB`,
    );
  }

  if (args.check) return;

  const outputFolder = path.join(args.out, manifest.id);
  const outputEntry = path.join(outputFolder, ...manifest.entry.split("/"));
  const zipPath = path.join(args.out, `${manifest.id}-${manifest.version}.zip`);

  fs.mkdirSync(path.dirname(outputEntry), { recursive: true });
  fs.mkdirSync(args.out, { recursive: true });
  fs.rmSync(outputFolder, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outputEntry), { recursive: true });
  fs.writeFileSync(path.join(outputFolder, "manifest.json"), manifest.text);
  fs.writeFileSync(outputEntry, script);
  if (metadataBuffer)
    fs.writeFileSync(path.join(outputFolder, "metadata.json"), metadataBuffer);
  for (const asset of metadata.assets) {
    const outputAsset = path.join(outputFolder, ...asset.name.split("/"));
    fs.mkdirSync(path.dirname(outputAsset), { recursive: true });
    fs.writeFileSync(outputAsset, asset.data);
  }
  fs.writeFileSync(zipPath, zip);

  console.log(`  output   ${rel(outputFolder)}/`);
  console.log(`  zip      ${rel(zipPath)} (${kib(zip.length)})`);
}

function discover() {
  if (!fs.existsSync(EXTENSIONS_DIR)) return [];

  return fs
    .readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(EXTENSIONS_DIR, entry.name, "manifest.json")),
    )
    .map((entry) => path.join(EXTENSIONS_DIR, entry.name))
    .sort();
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error("error: " + error.message);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    usage();
    return;
  }

  if (args.all && args.dirs.length > 0) {
    console.error("error: --all cannot be combined with extension directories");
    process.exitCode = 2;
    return;
  }

  const dirs = args.all || args.dirs.length === 0 ? discover() : args.dirs;
  if (dirs.length === 0) {
    console.error(
      "error: no extensions found. Pass a folder, for example: node index.js extensions/otakudesu",
    );
    process.exitCode = 2;
    return;
  }

  let failed = 0;
  const seenIds = new Set();

  for (const dir of dirs) {
    try {
      const manifest = readManifest(dir);
      if (seenIds.has(manifest.id)) {
        throw new BuildError(
          `duplicate extension id "${manifest.id}" in this build invocation`,
        );
      }
      seenIds.add(manifest.id);
      await buildOne(dir, args);
    } catch (error) {
      if (!(error instanceof BuildError)) throw error;
      failed++;
      console.error(`  error    ${error.message}`);
      if (error.detail) {
        console.error(error.detail.replace(/^/gm, "           "));
      }
    }
    console.log("");
  }

  if (failed > 0) {
    console.error(
      `${failed} of ${dirs.length} extension${dirs.length === 1 ? "" : "s"} failed.`,
    );
    process.exitCode = 1;
  }
}

main();
