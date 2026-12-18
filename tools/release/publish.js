#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");

function fail(message) {
  console.error(`Release error: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const { capture = false, allowFailure = false, ...spawnOptions } = options;
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    ...spawnOptions,
  });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) {
    if (allowFailure) return result;
    fail(`${command} ${args.join(" ")} failed`);
  }
  return result;
}

function output(command, args) {
  return run(command, args, { capture: true }).stdout.trim();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`cannot read ${file}: ${error.message}`);
  }
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function selectExtensions(args) {
  const dryRun = args.includes("--dry-run");
  const selectors = args.filter((arg) => arg !== "--dry-run");
  if (selectors.length === 1 && selectors[0] === "--all") {
    return {
      dryRun,
      ids: fs.readdirSync(path.join(ROOT, "extensions"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() &&
          fs.existsSync(path.join(ROOT, "extensions", entry.name, "manifest.json")))
        .map((entry) => entry.name).sort(),
    };
  }
  if (selectors.length !== 1 || selectors[0].startsWith("-")) {
    fail("usage: npm run release -- --all [--dry-run] | <extension-id> [--dry-run]");
  }
  return { dryRun, ids: selectors };
}

function validateManifest(id) {
  const dir = path.join(ROOT, "extensions", id);
  const manifest = readJson(path.join(dir, "manifest.json"));
  if (manifest.id !== id) fail(`${id}: directory and manifest IDs do not match`);
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(manifest.version ?? "")) {
    fail(`${id}: version must be stable MAJOR.MINOR.PATCH SemVer`);
  }
  return { id, dir, manifest, version: manifest.version, tag: `${id}-v${manifest.version}` };
}

function ensureRepositoryReady({ requireGitHubCli = true } = {}) {
  if (output("git", ["branch", "--show-current"]) !== "main") {
    fail("run releases from the main branch");
  }
  if (output("git", ["status", "--porcelain"])) {
    fail("working tree must be clean before publishing");
  }
  run("git", ["fetch", "origin", "main"]);
  const local = output("git", ["rev-parse", "HEAD"]);
  const remote = output("git", ["rev-parse", "origin/main"]);
  if (local !== remote) fail("local main must match origin/main; pull or push changes before releasing");
  if (requireGitHubCli) run("gh", ["auth", "status"]);
}

function buildAll(selected) {
  fs.mkdirSync(DIST, { recursive: true });
  return selected.map((item) => {
    console.log(`\nBuilding ${item.id}@${item.version}...`);
    run("node", ["index.js", `extensions/${item.id}`, "--out", "dist"]);
    const zip = path.join(DIST, `${item.id}-${item.version}.zip`);
    if (!fs.existsSync(zip)) fail(`${item.id}: builder did not produce ${path.relative(ROOT, zip)}`);
    const digest = sha256(zip);
    const sums = path.join(DIST, "release-assets", item.id, "SHA256SUMS");
    fs.mkdirSync(path.dirname(sums), { recursive: true });
    fs.writeFileSync(sums, `${digest}  ${path.basename(zip)}\n`);
    const record = path.join(DIST, `${item.id}-release-record.json`);
    run("node", ["tools/release/record.js", "create", `extensions/${item.id}`, digest, record]);
    return { ...item, zip, sums, record, digest };
  });
}

function releaseExists(tag) {
  return run("gh", ["release", "view", tag], { allowFailure: true, capture: true }).status === 0;
}

function verifyExistingRelease(item, tempDir) {
  const names = output("gh", ["release", "view", item.tag, "--json", "assets", "-q", ".assets[].name"])
    .split("\n").filter(Boolean).sort();
  const expected = [path.basename(item.zip), path.basename(item.sums)].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    fail(`${item.tag} already exists but its assets do not match the expected package; refusing to overwrite an immutable release`);
  }
  run("gh", ["release", "download", item.tag, "--pattern", path.basename(item.zip), "--pattern", "SHA256SUMS", "--dir", tempDir]);
  const downloadedZip = path.join(tempDir, path.basename(item.zip));
  const downloadedSums = path.join(tempDir, "SHA256SUMS");
  if (!fs.existsSync(downloadedZip) || !fs.existsSync(downloadedSums) ||
      !fs.readFileSync(downloadedZip).equals(fs.readFileSync(item.zip)) ||
      !fs.readFileSync(downloadedSums).equals(fs.readFileSync(item.sums))) {
    fail(`${item.tag} exists with different release contents; refusing to mutate it`);
  }
  console.log(`Already published and verified: ${item.tag}`);
}

function ensureTagMatchesMain(item) {
  const refs = run("git", ["ls-remote", "origin", `refs/tags/${item.tag}`, `refs/tags/${item.tag}^{}`], { capture: true }).stdout
    .trim().split("\n").filter(Boolean);
  if (refs.length === 0) return;
  const peeled = refs.find((line) => line.endsWith(`refs/tags/${item.tag}^{}`));
  const target = peeled ?? refs[0];
  const tagCommit = target.split(/\s+/)[0];
  const head = output("git", ["rev-parse", "HEAD"]);
  if (tagCommit !== head) {
    fail(`${item.tag} already points to a different commit; refusing to publish packages built from another revision`);
  }
}

function publishAll(packages) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kyounime-release-"));
  try {
    for (const item of packages) {
      if (releaseExists(item.tag)) {
        // Published artifacts are immutable; matching assets are sufficient for a safe rerun.
        // The original release tag may legitimately point to an older source commit.
        verifyExistingRelease(item, tempDir);
      } else {
        // A new release must never reuse a tag created from another source revision.
        ensureTagMatchesMain(item);
        console.log(`\nPublishing ${item.tag}...`);
        run("gh", ["release", "create", item.tag, item.zip, item.sums,
          "--title", `${item.id} v${item.version}`, "--generate-notes"]);
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function updateCatalog(packages) {
  for (const item of packages) {
    run("node", ["tools/release/record.js", "append", item.record]);
  }
  run("npm", ["run", "catalog:generate"]);
  run("npm", ["run", "catalog:check"]);

  const changed = output("git", ["status", "--porcelain", "--", "catalog/releases.json", "catalog/catalog.json"]);
  if (!changed) {
    console.log("\nCatalog already contains all selected releases.");
    return;
  }

  run("git", ["add", "catalog/releases.json", "catalog/catalog.json"]);
  run("git", ["commit", "-m", "chore(catalog): publish extension release batch"]);
  run("git", ["push", "origin", "main"]);
}

function main() {
  const { ids: selectedIds, dryRun } = selectExtensions(process.argv.slice(2));
  if (selectedIds.length === 0) fail("no extensions found");
  const uniqueIds = [...new Set(selectedIds)];
  if (uniqueIds.length !== selectedIds.length) fail("duplicate extension IDs were selected");

  ensureRepositoryReady({ requireGitHubCli: !dryRun });
  run("npm", ["run", "check"]);
  const selected = uniqueIds.map(validateManifest);
  const packages = buildAll(selected);
  if (dryRun) {
    console.log("\nDry run complete. Packages built; no GitHub Releases or catalog changes were published:");
    for (const item of packages) console.log(`- ${item.tag} (${path.basename(item.zip)}, SHA-256 ${item.digest})`);
    return;
  }
  publishAll(packages);
  updateCatalog(packages);
  console.log(`\nPublished ${packages.length} extension release(s) and synchronized the catalog.`);
}

main();
