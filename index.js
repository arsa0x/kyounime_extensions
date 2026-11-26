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

const CAPABILITIES = new Set([
  "ongoing",
  "trending",
  "search",
  "details",
  "media",
]);
const CONTENT_TYPES = new Set(["anime", "manga"]);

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
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "-h" || arg === "--help") args.help = true;
    else if (arg === "--minify") args.minify = true;
    else if (arg === "--check") args.check = true;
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

function validateEntry(entry) {
  if (typeof entry !== "string" || entry.length === 0) {
    throw new BuildError('manifest "entry" must be a non-empty string');
  }

  if (
    entry.startsWith("/") ||
    entry.startsWith("\\") ||
    entry.includes(":") ||
    entry.includes("\0") ||
    entry.split(/[\\/]/).some((part) => part === "" || part === "." || part === "..")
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
    throw new BuildError(
      "manifest.json is not valid JSON: " + error.message,
    );
  }

  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest)
  ) {
    throw new BuildError("manifest.json must contain a JSON object");
  }

  const id = requiredString(manifest, "id", 64);
  if (
    !/^[a-z0-9][a-z0-9._-]*$/.test(id) ||
    id.endsWith(".")
  ) {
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
    throw new BuildError(
      'manifest "content_types" must be a non-empty array',
    );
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
    throw new BuildError(
      'manifest "capabilities" must be a non-empty array',
    );
  }

  const capabilities = new Set();
  for (const capability of manifest.capabilities) {
    if (
      typeof capability !== "string" ||
      !CAPABILITIES.has(capability)
    ) {
      throw new BuildError(
        `unknown capability "${capability}". Supported: ${[...CAPABILITIES].join(", ")}`,
      );
    }
    capabilities.add(capability);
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

  return {
    id,
    name,
    version,
    apiVersion: manifest.api_version,
    contentTypes: [...contentTypes],
    capabilities: [...capabilities],
    entry,
    allowedOrigins: origins,
    text,
  };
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
      value =
        value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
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
  const source = findSource(dir, manifest.entry);
  console.log(
    `  id       ${manifest.id} ${manifest.version} [${manifest.capabilities.join(", ")}]`,
  );
  console.log(`  source   ${rel(source.file)} (${source.language})`);

  const { js, notes } = await bundle(source, args.minify);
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

  if (args.check) return;

  const manifestBuffer = Buffer.from(manifest.text, "utf8");
  const totalBytes = manifestBuffer.length + script.length;
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new BuildError(
      `the uncompressed package is ${kib(totalBytes)}; Rust Core allows at most 16 MiB total`,
    );
  }

  const zip = makeZip([
    { name: "manifest.json", data: manifestBuffer },
    { name: manifest.entry, data: script },
  ]);

  if (zip.length > MAX_ARCHIVE_BYTES) {
    throw new BuildError(
      `the ZIP is ${kib(zip.length)}; Rust Core allows at most 16 MiB`,
    );
  }

  const outputFolder = path.join(args.out, manifest.id);
  const outputEntry = path.join(outputFolder, ...manifest.entry.split("/"));
  const zipPath = path.join(
    args.out,
    `${manifest.id}-${manifest.version}.zip`,
  );

  fs.mkdirSync(path.dirname(outputEntry), { recursive: true });
  fs.mkdirSync(args.out, { recursive: true });
  fs.rmSync(outputFolder, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outputEntry), { recursive: true });
  fs.writeFileSync(path.join(outputFolder, "manifest.json"), manifest.text);
  fs.writeFileSync(outputEntry, script);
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

  const dirs = args.dirs.length ? args.dirs : discover();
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
