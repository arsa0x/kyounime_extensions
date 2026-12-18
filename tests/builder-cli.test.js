import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILDER = path.join(ROOT, "index.js");

test("--all builds every discovered extension", (t) => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "kyounime-all-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [BUILDER, "--all", "--out", output], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const extensions = fs.readdirSync(path.join(ROOT, "extensions"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(ROOT, "extensions", entry.name, "manifest.json")));
  assert.ok(extensions.length > 0, "test requires at least one extension");
  for (const extension of extensions) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extensions", extension.name, "manifest.json"), "utf8"));
    assert.ok(fs.existsSync(path.join(output, `${manifest.id}-${manifest.version}.zip`)));
  }
});

test("--all cannot be combined with explicit extension directories", () => {
  const result = spawnSync(process.execPath, [BUILDER, "--all", "extensions/otakudesu", "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot be combined/);
});
