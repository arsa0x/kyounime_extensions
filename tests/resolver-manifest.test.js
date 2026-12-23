import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILDER = path.join(ROOT, "index.js");

/** A resolver package whose manifest can be bent per test. */
function createPackage(t, changes = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kyounime-resolver-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const extension = path.join(temp, "fixture");
  fs.mkdirSync(extension);

  const manifest = {
    id: "fixture",
    name: "Fixture",
    version: "1.0.0",
    api_version: 1,
    content_types: ["anime"],
    capabilities: ["resolve"],
    resolve_hosts: ["player.example.com", "*.example.net"],
    ...changes,
  };
  for (const key of Object.keys(manifest)) {
    if (manifest[key] === undefined) delete manifest[key];
  }

  fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(extension, "index.js"), "export default { resolve: () => null };\n");

  return { extension, output: path.join(temp, "dist") };
}

function build({ extension, output }) {
  return execFileSync(process.execPath, [BUILDER, extension, "--out", output], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function rejects(t, changes, pattern) {
  assert.throws(() => build(createPackage(t, changes)), (error) => {
    assert.equal(error.status, 1);
    assert.match(String(error.stderr), pattern);
    return true;
  });
}

test("accepts a resolver package", (t) => {
  const built = createPackage(t);

  build(built);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(built.output, "fixture", "manifest.json"), "utf8"),
  );
  assert.deepEqual(manifest.resolve_hosts, ["player.example.com", "*.example.net"]);
});

test("resolve needs resolve_hosts", (t) => {
  rejects(t, { resolve_hosts: undefined }, /"resolve_hosts" is required with the resolve capability/);
  rejects(t, { resolve_hosts: [] }, /1 to 16 host patterns/);
});

test("resolve_hosts is only allowed with resolve", (t) => {
  rejects(t, { capabilities: ["search"] }, /only allowed with the resolve capability/);
});

test("rejects bad resolve_hosts", (t) => {
  for (const hosts of [
    ["https://player.example.com"],
    ["player.example.com:8443"],
    ["player.example.com/embed"],
    ["*.com"],
    ["*"],
    ["a.*.example.com"],
    ["*.127.0.0"],
    [""],
    [42],
    "player.example.com",
  ]) {
    rejects(t, { resolve_hosts: hosts }, /resolve_hosts/);
  }
});

test("rejects duplicate resolve_hosts, whatever the case", (t) => {
  rejects(t, { resolve_hosts: ["player.example.com", "PLAYER.example.com"] }, /more than once/);
});

test("rejects more than 16 resolve_hosts", (t) => {
  const many = Array.from({ length: 17 }, (_, index) => `host${index}.example.com`);

  rejects(t, { resolve_hosts: many }, /1 to 16 host patterns/);
});
