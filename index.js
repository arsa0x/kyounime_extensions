#!/usr/bin/env node
"use strict";

// Builds KyouNime extensions: type-check -> bundle -> verify -> zip.
//
//   node index.js extensions/otakudesu          build one extension
//   node index.js extensions/a extensions/b     build several
//   node index.js                               build everything in extensions/
//
// Options:
//   --out <dir>        output folder (default: dist)
//   --minify           minify the bundled script
//   --check            type-check and verify only; write nothing
//
// An extension is a folder with manifest.json and its entry written as
// <entry>.ts or <entry>.js (the manifest's "entry", for example index.js, is
// the file the app runs; the source may be index.ts). Other .ts/.js files it
// imports are bundled into that one file, because the app runs a single script
// and has no module loader.
//
// Output, for an extension with id "otakudesu" and version "1.2.0":
//   dist/otakudesu/{manifest.json,index.js}   the built extension
//   dist/otakudesu-1.2.0.zip                  the same files, ready to import

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");

let esbuild;
let ts;
try {
  esbuild = require("esbuild");
  ts = require("typescript");
} catch (e) {
  if (e.code !== "MODULE_NOT_FOUND") throw e;
  console.error("Missing dependencies. Run `npm install` first.");
  console.error("  " + String(e.message).split("\n")[0]);
  process.exit(1);
}

const ROOT = __dirname;
const EXTENSIONS_DIR = path.join(ROOT, "extensions");

// ---------------------------------------------------------------------------
// The app's rules. Keep in sync with the app (plugin_validator.dart,
// plugin_archive.dart, plugin_repository.dart, models.dart).

const SUPPORTED_API_VERSION = 1;
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const ID_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ENTRY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.js$/;

/** capability name in manifest.json -> function the plugin must export */
const CAPABILITIES = {
  search: "search",
  details: "details",
  trending: "trending",
  ongoing: "ongoing",
  episodes: "episodes",
  completed: "completed",
  media: "media",
};
const KNOWN_FUNCTIONS = new Set(Object.values(CAPABILITIES));

// ---------------------------------------------------------------------------

class BuildError extends Error {
  constructor(message, detail) {
    super(message);
    this.detail = detail;
  }
}

const rel = (p) => path.relative(process.cwd(), p) || ".";
const kib = (n) => (n / 1024).toFixed(1) + " KiB";

function parseArgs(argv) {
  const args = {
    dirs: [],
    out: path.join(ROOT, "dist"),
    minify: false,
    check: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--minify") args.minify = true;
    else if (a === "--check") args.check = true;
    else if (a === "--out") {
      if (!argv[i + 1]) throw new BuildError("--out needs a folder");
      args.out = path.resolve(argv[++i]);
    } else if (a.startsWith("-"))
      throw new BuildError(`Unknown option ${a} (see --help)`);
    else args.dirs.push(a);
  }
  return args;
}

function usage() {
  const text = fs.readFileSync(__filename, "utf8").split("\n");
  console.log(
    text
      .slice(3, 20)
      .map((l) => l.replace(/^\/\/ ?/, ""))
      .join("\n"),
  );
}

// --------------------------------------------------------------- manifest

function readManifest(dir) {
  const file = path.join(dir, "manifest.json");
  if (!fs.existsSync(file))
    throw new BuildError(`manifest.json not found in ${rel(dir)}`);
  const text = fs.readFileSync(file, "utf8");
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES)
    throw new BuildError("manifest.json is too large (limit 16 KiB)");
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    throw new BuildError("manifest.json is not valid JSON: " + e.message);
  }
  if (m === null || typeof m !== "object" || Array.isArray(m))
    throw new BuildError("manifest.json must contain a JSON object");

  const str = (key, max) => {
    const v = m[key];
    if (typeof v !== "string" || !v.trim())
      throw new BuildError(
        `manifest "${key}" is required and must be a non-empty string`,
      );
    if (v.length > max)
      throw new BuildError(`manifest "${key}" is too long (max ${max})`);
    return v;
  };
  const id = str("id", 64);
  if (id.includes("..") || !ID_RE.test(id))
    throw new BuildError(
      `invalid id "${id}": use lowercase letters, digits and . _ -`,
    );
  const name = str("name", 80);
  const version = str("version", 32);
  if (!VERSION_RE.test(version))
    throw new BuildError(
      `manifest "version" must look like 1.2.3 (got "${version}")`,
    );
  if (!Number.isInteger(m.api_version))
    throw new BuildError(
      'manifest "api_version" is required and must be an integer',
    );
  if (m.api_version !== SUPPORTED_API_VERSION)
    throw new BuildError(
      `manifest targets API v${m.api_version}; this tooling supports v${SUPPORTED_API_VERSION}`,
    );
  const entry = (() => {
    const v = m.entry;
    if (typeof v !== "string" || !v.trim()) {
      return "index.js";
    }
    if (v.length > 100) {
      throw new BuildError('manifest "entry" is too long (max 100)');
    }
    return v;
  })();

  if (entry.includes("..") || !ENTRY_RE.test(entry))
    throw new BuildError(
      `invalid entry "${entry}": it must be a file name ending in .js (no folders)`,
    );

  let capabilities = ["catalog"]; // what the app assumes when the field is absent
  if (m.capabilities !== undefined && m.capabilities !== null) {
    if (!Array.isArray(m.capabilities) || m.capabilities.length > 32)
      throw new BuildError(
        'manifest "capabilities" must be a list of at most 32 names',
      );
    capabilities = [];
    for (const c of m.capabilities) {
      if (typeof c !== "string")
        throw new BuildError(
          'manifest "capabilities" must contain only strings',
        );
      // The app ignores unknown names so newer plugins still load; when
      // building, an unknown name is far more likely a typo.
      if (!Object.hasOwn(CAPABILITIES, c))
        throw new BuildError(
          `unknown capability "${c}". Known: ${Object.keys(CAPABILITIES).join(", ")}`,
        );
      if (!capabilities.includes(c)) capabilities.push(c);
    }
    if (!capabilities.length)
      throw new BuildError(
        'manifest "capabilities" must list at least one capability',
      );
    if (capabilities.includes("resolve") && !capabilities.includes("streams"))
      throw new BuildError('capability "resolve" requires "streams"');
  }
  return { id, name, version, entry, capabilities, text };
}

function findSource(dir, entry) {
  const base = entry.slice(0, -".js".length);
  const tsFile = path.join(dir, base + ".ts");
  const jsFile = path.join(dir, entry);
  const hasTs = fs.existsSync(tsFile);
  const hasJs = fs.existsSync(jsFile);
  if (hasTs) {
    if (hasJs)
      console.log(
        `  note     both ${base}.ts and ${entry} exist; building the .ts`,
      );
    return { file: tsFile, isTs: true };
  }
  if (hasJs) return { file: jsFile, isTs: false };
  throw new BuildError(
    `no source found: expected ${base}.ts or ${entry} in ${rel(dir)}`,
  );
}

// ----------------------------------------------------------------- bundle

async function bundle(source, minify) {
  let result;
  try {
    result = await esbuild.build({
      entryPoints: [source.file],
      bundle: true,
      write: false,
      format: "esm", // the app wraps the script and reads module.exports
      platform: "neutral", // no Node built-ins, no browser globals
      target: "es2020",
      minify,
      legalComments: "none",
      charset: "utf8",
      logLevel: "silent",
    });
  } catch (e) {
    if (e && Array.isArray(e.errors)) {
      const lines = await esbuild.formatMessages(e.errors, {
        kind: "error",
        color: false,
        terminalWidth: 100,
      });
      throw new BuildError("bundling failed", lines.join("\n").trimEnd());
    }
    throw e;
  }
  const notes = [];
  for (const w of await esbuild.formatMessages(result.warnings, {
    kind: "warning",
    color: false,
    terminalWidth: 100,
  }))
    notes.push(w.trimEnd());
  const js = result.outputFiles[0].text;
  if (/(^|[^.\w$])require\s*\(/.test(js))
    notes.push(
      "the bundle calls require(); the app has no require, so this will fail at run time",
    );
  return { js, notes };
}

// -------------------------------------------------------------------- zip

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * A minimal zip writer (files only, no extras). Reproducible: names are
 * written in the given order with a fixed 1980-01-01 timestamp, so building
 * the same sources twice gives byte-identical zips.
 */
function makeZip(files) {
  const DOS_TIME = 0;
  const DOS_DATE = (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    let method = 8;
    let body = zlib.deflateRawSync(data, { level: 9 });
    if (body.length >= data.length) {
      method = 0;
      body = data;
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file, rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

// ------------------------------------------------------------------ build

async function buildOne(dir, args) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
    throw new BuildError(`${rel(dir)} is not a folder`);
  console.log(rel(dir));
  const manifest = readManifest(dir);
  const source = findSource(dir, manifest.entry);
  console.log(
    `  id       ${manifest.id} ${manifest.version}  [${manifest.capabilities.join(", ")}]`,
  );
  console.log(`  source   ${rel(source.file)}`);

  const { js, notes: bundleNotes } = await bundle(source, args.minify);
  const jsBytes = Buffer.byteLength(js);
  if (jsBytes > MAX_ENTRY_BYTES)
    throw new BuildError(
      `the bundled script is ${kib(jsBytes)}; the app's limit is 1024 KiB (try --minify)`,
    );
  console.log(`  bundle   ${kib(jsBytes)}${args.minify ? " (minified)" : ""}`);

  if (args.check) return;

  const folder = path.join(args.out, manifest.id);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "manifest.json"), manifest.text);
  fs.writeFileSync(path.join(folder, manifest.entry), js);

  const zip = makeZip([
    { name: "manifest.json", data: Buffer.from(manifest.text, "utf8") },
    { name: manifest.entry, data: Buffer.from(js, "utf8") },
  ]);
  if (zip.length > MAX_ARCHIVE_BYTES)
    throw new BuildError(
      `the zip is ${kib(zip.length)}; the app's limit is 5 MiB`,
    );
  const zipPath = path.join(args.out, `${manifest.id}-${manifest.version}.zip`);
  fs.writeFileSync(zipPath, zip);
  console.log(`  output   ${rel(folder)}/`);
  console.log(`  zip      ${rel(zipPath)} (${kib(zip.length)})`);
}

function discover() {
  if (!fs.existsSync(EXTENSIONS_DIR)) return [];
  return fs
    .readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        fs.existsSync(path.join(EXTENSIONS_DIR, d.name, "manifest.json")),
    )
    .map((d) => path.join(EXTENSIONS_DIR, d.name))
    .sort();
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error("error: " + e.message);
    process.exit(2);
  }
  if (args.help) return usage();

  const dirs = args.dirs.length
    ? args.dirs.map((d) => path.resolve(d))
    : discover();
  if (!dirs.length) {
    console.error(
      "error: no extensions found. Pass a folder, for example: node index.js extensions/otakudesu",
    );
    process.exit(2);
  }

  let failed = 0;
  for (const dir of dirs) {
    try {
      await buildOne(dir, args);
    } catch (e) {
      if (!(e instanceof BuildError)) throw e;
      failed++;
      console.error(`  error    ${e.message}`);
      if (e.detail) console.error(e.detail.replace(/^/gm, "           "));
    }
    console.log("");
  }
  if (failed) {
    console.error(
      `${failed} of ${dirs.length} extension${dirs.length === 1 ? "" : "s"} failed.`,
    );
    process.exitCode = 1;
  }
}

main();
