import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILDER = path.join(ROOT, "index.js");

function createFixture(t, assets = {
  icon: "assets/icon.png",
  banner: "assets/banner.webp",
}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kyounime-assets-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const extension = path.join(temp, "fixture");
  const output = path.join(temp, "dist");
  fs.mkdirSync(path.join(extension, "assets"), { recursive: true });
  fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify({
    id: "fixture",
    name: "Fixture",
    version: "1.0.0",
    api_version: 1,
    content_types: ["manga"],
    capabilities: ["search"],
    entry: "index.js",
  }, null, 2));
  fs.writeFileSync(path.join(extension, "index.js"), "export const init = () => {};\n");
  fs.writeFileSync(path.join(extension, "metadata.json"), JSON.stringify({
    description: "Asset package test fixture.",
    assets,
    homepage: null,
    maintainers: ["test"],
  }, null, 2));

  fs.writeFileSync(path.join(extension, "assets", "icon.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(path.join(extension, "assets", "banner.webp"),
    Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]));

  return { extension, output };
}

function readZipEntries(file) {
  const zip = fs.readFileSync(file);
  const entries = new Map();
  let offset = 0;

  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const bodyStart = nameStart + nameLength + extraLength;
    const name = zip.toString("utf8", nameStart, nameStart + nameLength);
    const body = zip.subarray(bodyStart, bodyStart + compressedSize);
    const data = method === 8 ? inflateRawSync(body) : body;
    entries.set(name, data);
    offset = bodyStart + compressedSize;
  }

  return entries;
}

function runBuilder(extension, output) {
  return execFileSync(process.execPath, [BUILDER, extension, "--out", output], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

test("packages metadata and declared PNG/WebP assets", (t) => {
  const { extension, output } = createFixture(t);
  runBuilder(extension, output);

  const zipPath = path.join(output, "fixture-1.0.0.zip");
  const entries = readZipEntries(zipPath);

  assert.ok(entries.has("manifest.json"));
  assert.ok(entries.has("metadata.json"));
  assert.ok(entries.has("index.js"));
  assert.deepEqual(entries.get("assets/icon.png"),
    fs.readFileSync(path.join(extension, "assets", "icon.png")));
  assert.deepEqual(entries.get("assets/banner.webp"),
    fs.readFileSync(path.join(extension, "assets", "banner.webp")));
  assert.ok(fs.existsSync(path.join(output, "fixture", "assets", "icon.png")));
});

test("rejects unsafe asset paths", (t) => {
  const { extension, output } = createFixture(t, { icon: "../escape.png" });
  assert.throws(() => runBuilder(extension, output), (error) => {
    assert.equal(error.status, 1);
    assert.match(String(error.stderr), /unsafe path/);
    return true;
  });
});

test("rejects a file whose bytes do not match its declared image format", (t) => {
  const { extension, output } = createFixture(t, { icon: "assets/icon.png" });
  fs.writeFileSync(path.join(extension, "assets", "icon.png"),
    Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]));
  assert.throws(() => runBuilder(extension, output), (error) => {
    assert.equal(error.status, 1);
    assert.match(String(error.stderr), /valid PNG or WebP/);
    return true;
  });
});
