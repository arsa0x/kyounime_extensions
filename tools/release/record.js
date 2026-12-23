#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

function fail(message) {
  console.error("Release metadata error: " + message);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
}

const [mode, first, second, third] = process.argv.slice(2);

if (mode === "create") {
  const extensionDir = first;
  const sha256 = second;
  const output = third;
  if (!extensionDir || !sha256 || !output) {
    fail("usage: record.js create <extension-dir> <sha256> <output>");
  }
  if (!/^[a-f0-9]{64}$/.test(sha256)) fail("invalid SHA-256 digest");

  const manifest = readJson(path.join(extensionDir, "manifest.json"));
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(manifest.id ?? "")) {
    fail("manifest has an invalid extension id");
  }
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(manifest.version ?? "")) {
    fail("manifest version must be stable MAJOR.MINOR.PATCH SemVer");
  }
  if (path.basename(extensionDir) !== manifest.id) {
    fail("extension directory name must match manifest.id");
  }

  const record = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    api_version: manifest.api_version,
    content_types: manifest.content_types,
    capabilities: manifest.capabilities,
    ...(manifest.resolve_hosts ? { resolve_hosts: manifest.resolve_hosts } : {}),
    sha256,
  };
  fs.writeFileSync(output, JSON.stringify(record, null, 2) + "\n");
  console.log(`Prepared release snapshot for ${record.id}@${record.version}.`);
} else if (mode === "append") {
  const recordFile = first;
  if (!recordFile) fail("usage: record.js append <release-record.json>");
  const record = readJson(recordFile);
  const file = "catalog/releases.json";
  const data = readJson(file);
  if (data.schema_version !== 1 || !Array.isArray(data.releases)) {
    fail("catalog/releases.json has an unsupported format");
  }

  const existing = data.releases.find(
    (item) => item.id === record.id && item.version === record.version,
  );
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(record)) {
      console.log(`${record.id}@${record.version} is already recorded.`);
      process.exit(0);
    }
    fail(`${record.id}@${record.version} already exists with different metadata; refusing to overwrite an immutable release`);
  }

  data.releases.push(record);
  data.releases.sort((a, b) =>
    a.id.localeCompare(b.id) || a.version.localeCompare(b.version, "en", { numeric: true }),
  );
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  console.log(`Recorded ${record.id}@${record.version}.`);
} else {
  fail("expected mode 'create' or 'append'");
}
