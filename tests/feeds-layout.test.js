import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILDER = path.join(ROOT, "index.js");

/** A package whose manifest can be bent per test. */
function createPackage(t, changes = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kyounime-layout-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const extension = path.join(temp, "fixture");
  fs.mkdirSync(extension);

  const manifest = {
    id: "fixture",
    name: "Fixture",
    version: "1.0.0",
    api_version: 1,
    content_types: ["anime"],
    capabilities: ["search", "ongoing", "trending"],
    ...changes,
  };
  for (const key of Object.keys(manifest)) {
    if (manifest[key] === undefined) delete manifest[key];
  }

  fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(extension, "index.js"), "export default { search: () => null };\n");

  return { extension, output: path.join(temp, "dist") };
}

function build({ extension, output }) {
  return spawnSync(process.execPath, [BUILDER, extension, "--out", output], {
    encoding: "utf8",
  });
}

function accepted(t, changes) {
  const built = createPackage(t, changes);
  const result = build(built);

  assert.equal(result.status, 0, result.stderr);

  return { built, result };
}

function rejected(t, changes, pattern) {
  const result = build(createPackage(t, changes));

  assert.equal(result.status, 1, `expected a failure for ${JSON.stringify(changes)}`);
  assert.match(result.stderr, pattern);
}

const FEEDS = [
  { id: "popular", name: "Terpopuler" },
  { id: "schedule", name: "Jadwal rilis", content_type: "anime" },
];

test("accepts feeds and a layout, and keeps them in the built manifest", (t) => {
  const layout = {
    sections: [
      { component: "carousel", feed: "trending" },
      { component: "horizontal", feed: "popular", title: "Pilihan" },
      { component: "horizontal", feed: "schedule" },
      { component: "grid", feed: "ongoing", title: "Terbaru" },
    ],
  };
  const { built, result } = accepted(t, { feeds: FEEDS, layout });

  assert.doesNotMatch(result.stderr, /warning/);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(built.output, "fixture", "manifest.json"), "utf8"),
  );
  assert.deepEqual(manifest.feeds, FEEDS);
  assert.deepEqual(manifest.layout, layout);
});

test("a manifest without feeds or layout is still fine", (t) => {
  accepted(t, {});
});

test("a layout can use the listing capabilities without declaring feeds", (t) => {
  accepted(t, {
    layout: { sections: [{ component: "grid", feed: "ongoing" }] },
  });
});

test("rejects bad feeds", (t) => {
  const cases = [
    [{ feeds: "popular" }, /"feeds" must be an array/],
    [{ feeds: ["popular"] }, /must be an object/],
    [{ feeds: [{ id: "Bad Id", name: "x" }] }, /invalid id/],
    [{ feeds: [{ id: "_x", name: "x" }] }, /invalid id/],
    [{ feeds: [{ id: "a".repeat(65), name: "x" }] }, /invalid id/],
    [{ feeds: [{ name: "x" }] }, /invalid id/],
    [{ feeds: [{ id: "a", name: "x" }, { id: "a", name: "y" }] }, /declared more than once/],
    [{ feeds: [{ id: "a", name: "" }] }, /1-60 characters/],
    [{ feeds: [{ id: "a", name: "   " }] }, /1-60 characters/],
    [{ feeds: [{ id: "a" }] }, /1-60 characters/],
    [{ feeds: [{ id: "a", name: "x".repeat(61) }] }, /1-60 characters/],
    [{ feeds: [{ id: "a", name: "line\nbreak" }] }, /control characters/],
    [{ feeds: [{ id: "a", name: "x", content_type: "manga" }] }, /not in content_types/],
    [{ feeds: [{ id: "a", name: "x", icon: "star" }] }, /unknown key "icon"/],
    [{ feeds: [{ id: "ongoing", name: "Terbaru" }] }, /already offered by the "ongoing" capability/],
    [{ feeds: [{ id: "search", name: "x" }] }, /reserved/],
    [{ feeds: [{ id: "media", name: "x" }] }, /reserved/],
  ];

  for (const [changes, pattern] of cases) {
    rejected(t, changes, pattern);
  }

  const many = Array.from({ length: 17 }, (_, index) => ({ id: `f${index}`, name: "Feed" }));
  rejected(t, { feeds: many }, /at most 16 entries/);
});

test("a standard id can be declared as a feed when the capability is not", (t) => {
  accepted(t, {
    capabilities: ["search"],
    feeds: [{ id: "ongoing", name: "Terbaru" }],
  });
});

test("rejects bad layouts", (t) => {
  const section = (component, feed, extra = {}) => ({ component, feed, ...extra });
  const cases = [
    [{ layout: [] }, /"layout" must be an object/],
    [{ layout: { sections: [] } }, /1-12 sections/],
    [{ layout: { sections: "grid" } }, /1-12 sections/],
    [{ layout: { sections: [section("mosaic", "ongoing")] } }, /unknown component "mosaic"/],
    [{ layout: { sections: [section(3, "ongoing")] } }, /unknown component 3/],
    [{ layout: { sections: [section("grid", "nope")] } }, /does not offer/],
    [{ layout: { sections: [section("grid", "upcoming")] } }, /does not offer/],
    [
      { layout: { sections: [section("horizontal", "ongoing"), section("carousel", "ongoing")] } },
      /more than once/,
    ],
    [
      { layout: { sections: [section("grid", "ongoing"), section("horizontal", "trending")] } },
      /grid section must be the last/,
    ],
    [{ layout: { sections: [section("grid", "ongoing", { title: "" })] } }, /title of layout section 1/],
    [{ layout: { sections: [section("grid", "ongoing", { title: "a\tb" })] } }, /control characters/],
    [{ layout: { sections: [section("grid", "ongoing", { subtitle: "x" })] } }, /unknown key "subtitle"/],
    [{ layout: { sections: [section("grid", "ongoing")], theme: "dark" } }, /unknown key "theme"/],
  ];

  for (const [changes, pattern] of cases) {
    rejected(t, changes, pattern);
  }

  const feeds = Array.from({ length: 13 }, (_, index) => ({ id: `f${index}`, name: "Feed" }));
  rejected(
    t,
    {
      feeds,
      layout: { sections: feeds.map((feed) => section("horizontal", feed.id)) },
    },
    /1-12 sections/,
  );
});

test("warns about a custom feed that the layout leaves out", (t) => {
  const { result } = accepted(t, {
    feeds: FEEDS,
    layout: { sections: [section("grid", "popular")] },
  });

  assert.match(result.stderr, /warning {2}feed "schedule" is not in the layout/);
  // A standard feed left out is not lost: the Anime and Manga pages show it.
  assert.doesNotMatch(result.stderr, /feed "ongoing"/);
});

function section(component, feed) {
  return { component, feed };
}
