import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { isVidhide, resolveVidhide } from "../shared/resolvers/vidhide.js";
import {
  absoluteUrl,
  extractStream,
  findCandidates,
  formatOf,
  splitUrl,
  unpackPacked,
} from "../shared/resolvers/vidhide-extract.js";
import { pack } from "./helpers/packer.js";

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "vidhide",
);
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const PAGE = "https://odvidhide.com/embed/id";

// ------------------------------------------------------------- urls

test("splitUrl reads http(s) addresses and refuses everything else", () => {
  assert.deepEqual(splitUrl("HTTPS://OdVidHide.com/embed/id?x=1#frag"), {
    scheme: "https",
    origin: "https://odvidhide.com",
    host: "odvidhide.com",
    path: "/embed/id",
    query: "?x=1",
    pathAndQuery: "/embed/id?x=1",
  });
  assert.equal(splitUrl("https://odvidhide.com")?.pathAndQuery, "/");

  for (const bad of ["javascript:alert(1)", "ftp://x.test/a", "//x.test/a", "https://u:p@x.test/", "https://x .test/", ""]) {
    assert.equal(splitUrl(bad), null, bad);
  }
});

test("absoluteUrl resolves values against the page and refuses other schemes", () => {
  const page = "https://odvidhide.com/embed/deep/id";

  assert.equal(absoluteUrl(page, "https://cdn.example/a.m3u8"), "https://cdn.example/a.m3u8");
  assert.equal(absoluteUrl(page, "//cdn.example/a.m3u8"), "https://cdn.example/a.m3u8");
  assert.equal(absoluteUrl(page, "/stream/a.m3u8"), "https://odvidhide.com/stream/a.m3u8");
  assert.equal(absoluteUrl(page, "a.m3u8"), "https://odvidhide.com/embed/deep/a.m3u8");
  assert.equal(absoluteUrl(page, "../a.m3u8"), "https://odvidhide.com/embed/a.m3u8");
  assert.equal(absoluteUrl(page, "./b/../a.m3u8"), "https://odvidhide.com/embed/deep/a.m3u8");

  for (const bad of ["javascript:alert(1)", "data:text/plain,hello", "ftp://x.test/a", "", "  "]) {
    assert.equal(absoluteUrl(page, bad), null, JSON.stringify(bad));
  }
  assert.equal(absoluteUrl("not a url", "/a"), null);
});

test("formatOf names HLS playlists even when they are called master.txt", () => {
  assert.equal(formatOf("https://c.example/v/index.m3u8?t=1"), "hls");
  assert.equal(formatOf("https://c.example/hls3/01/123/master.txt"), "hls");
  assert.equal(formatOf("https://c.example/other/master.txt"), undefined);
  assert.equal(formatOf("https://c.example/a.mpd"), "dash");
  assert.equal(formatOf("https://c.example/a.MP4"), "mp4");
  assert.equal(formatOf("https://c.example/a.webm"), "webm");
  assert.equal(formatOf("https://c.example/stream/42"), undefined);
});

// ------------------------------------------------------------- unpacking

test("unpackPacked survives a dictionary shorter than the payload", () => {
  const script = `eval(function(p,a,c,k,e,d){return p}('0 1 2',10,3,'hls4|file'.split('|'),0,{}))`;

  assert.deepEqual(unpackPacked(script), ["hls4 file 2"]);
});

test("unpackPacked reads several blocks and the double-quoted shape", () => {
  const several =
    `eval(function(p,a,c,k,e,d){return p}('0',10,1,'hls4'.split('|'),0,{}));` +
    `eval(function(p,a,c,k,e,d){return p}('0',10,1,'hls3'.split('|'),0,{}))`;
  assert.deepEqual(unpackPacked(several), ["hls4", "hls3"]);

  const doubled = `eval(function(p,a,c,k,e,d){return p}("0 1",10,2,"hls4|x".split("|"),0,{}))`;
  assert.deepEqual(unpackPacked(doubled), ["hls4 x"]);
});

test("unpackPacked ignores words that only exist on Object.prototype", () => {
  const script = `eval(function(p,a,c,k,e,d){return p}('constructor __proto__ 0',10,1,'hls4'.split('|'),0,{}))`;

  assert.deepEqual(unpackPacked(script), ["constructor __proto__ hls4"]);
});

test("unpackPacked refuses absurd radixes and counts", () => {
  assert.deepEqual(unpackPacked(`}('0',1,1,'a'.split('|'),0,{})`), []);
  assert.deepEqual(unpackPacked(`}('0',63,1,'a'.split('|'),0,{})`), []);
  assert.deepEqual(unpackPacked(`}('0',10,100001,'a'.split('|'),0,{})`), []);
});

test("unpackPacked gives back what the packer hid, for every radix", () => {
  const source = `var links = {"hls4":"/hls4/a/master.txt?t=1","hls3":"https://cdn.example/x.m3u8"}; var it's = "quote\\\\slash";`;

  for (const radix of [2, 10, 36, 62]) {
    const [unpacked] = unpackPacked(pack(source, radix));
    assert.equal(unpacked, source, `radix ${radix}`);
  }
});

test("unpackPacked agrees with the page's own unpacking function", () => {
  const html = fixture("packed.html");
  const script = /<script[^>]*>(.*?)<\/script>/s.exec(html)[1];

  // Run the page's script with a stand-in for eval that captures the result.
  const captured = [];
  vm.runInNewContext(script, { eval: (code) => captured.push(code) });

  assert.equal(captured.length, 1);
  assert.deepEqual(unpackPacked(script), captured);
});

// ------------------------------------------------------------- extraction

test("findCandidates ranks hls4 above hls3 above hls2 above file", () => {
  const found = findCandidates(
    `{ file: "https://c.example/a.m3u8", hls2: "/2", hls3: "/3", hls4: "/4" }`,
  );

  assert.deepEqual(
    found.map(({ priority, value }) => [priority, value]).sort((a, b) => a[0] - b[0]),
    [[0, "/4"], [1, "/3"], [2, "/2"], [3, "https://c.example/a.m3u8"]],
  );
});

test("findCandidates ignores a `file` that is not a playlist", () => {
  assert.deepEqual(findCandidates(`{ file: "https://ads.example/banner.jpg" }`), []);
  assert.deepEqual(findCandidates(`{ file: "/hls3/01/1/master.txt" }`).map((c) => c.value), ["/hls3/01/1/master.txt"]);
});

test("extracts an hls4 URL from a plain player configuration", () => {
  const html = `<script>var player = { "hls4": "//cdn.example/video.m3u8?token=1" };</script>`;

  assert.equal(extractStream(html, PAGE), "https://cdn.example/video.m3u8?token=1");
});

test("extracts a relative URL against the page", () => {
  const html = `<script>var player = { hls3: "/stream/index.m3u8" };</script>`;

  assert.equal(extractStream(html, PAGE), "https://odvidhide.com/stream/index.m3u8");
});

test("falls back when the preferred candidate is not an http address", () => {
  const html = `<script>var links = { hls4: "javascript:alert(1)", hls3: "/hls/stream/master.m3u8" };</script>`;

  assert.equal(extractStream(html, PAGE), "https://odvidhide.com/hls/stream/master.m3u8");
});

test("prefers hls4 even when it comes from a later script", () => {
  const html =
    `<script>var links = { hls3: "/hls3/stream.m3u8" };</script>` +
    `<script>var links = { hls4: "/hls4/stream.m3u8" };</script>`;

  assert.equal(extractStream(html, PAGE), "https://odvidhide.com/hls4/stream.m3u8");
});

test("uses the sources file as a last resort", () => {
  const html = `<script>var player = { sources: [{ file: "https://cdn.example/video.m3u8" }] };</script>`;

  assert.equal(extractStream(html, PAGE), "https://cdn.example/video.m3u8");
});

test("finds the stream when the packed payload escaped its quotes", () => {
  const html = `<script>var s = '{\\"hls4\\":\\"/hls4/a/master.txt\\"}';</script>`;

  assert.equal(extractStream(html, PAGE), "https://odvidhide.com/hls4/a/master.txt");
});

test("extracts from a plain page, hls4 first", () => {
  assert.equal(
    extractStream(fixture("plain-config.html"), PAGE),
    "https://cdn.example/hls4/01/123/master.m3u8?t=abc",
  );
});

test("extracts from a packed page, hls4 first, relative to the page", () => {
  assert.equal(
    extractStream(fixture("packed.html"), "https://odvidhide.com/embed/777"),
    "https://odvidhide.com/hls4/01/777/master.txt?t=zz",
  );
});

test("finds nothing on a page without a stream", () => {
  assert.equal(extractStream(fixture("no-stream.html"), PAGE), null);
});

// ------------------------------------------------------------- resolve()

const UA_PATTERN = /Chrome\/120/;

/**
 * A stand-in for the host's `Http`: it only reaches the allowed_origins (like the real runtime does), never follows redirects, and serves
 * canned answers.
 */
function installHttp(routes) {
  const requests = [];

  globalThis.Http = class {
    constructor(base, options) {
      const host = new URL(base).host;

      if (new URL(base).protocol !== "https:" || !(host === "odvidhide.com" || host.endsWith(".odvidhide.com"))) {
        throw new Error(`origin ${base} is not in the extension's allowed_origins`);
      }

      this.base = base;
      this.options = options;
    }

    async get(path) {
      const url = this.base + path;
      requests.push({ url, headers: this.options?.headers ?? {} });

      const answer = routes[url];
      if (!answer) return { statusCode: 404, ok: false, text: "", headers: {} };

      return { statusCode: 200, ok: true, text: "", headers: {}, ...answer };
    }
  };

  return requests;
}

test.afterEach(() => {
  delete globalThis.Http;
});

test("resolve returns the stream with the playback headers Vidhide's CDN expects", async () => {
  const requests = installHttp({ [PAGE]: { text: fixture("plain-config.html") } });

  const result = await resolveVidhide({
    url: PAGE,
    label: "Server 1",
    headers: { referer: "https://source.example/ep", "Accept-Language": "id" },
  });

  assert.deepEqual(result, {
    url: "https://cdn.example/hls4/01/123/master.m3u8?t=abc",
    format: "hls",
    label: "Server 1",
    headers: {
      referer: PAGE,
      origin: "https://odvidhide.com",
      "user-agent": requests[0].headers["user-agent"],
    },
  });
  assert.match(result.headers["user-agent"], UA_PATTERN);

  // The page was fetched with the shared headers and a browser User-Agent.
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.referer, "https://source.example/ep");
  assert.equal(requests[0].headers["accept-language"], "id");
  assert.match(requests[0].headers["user-agent"], UA_PATTERN);
});

test("resolve marks a master.txt playlist as HLS for the app", async () => {
  installHttp({ ["https://odvidhide.com/embed/777"]: { text: fixture("packed.html") } });

  const result = await resolveVidhide({ url: "https://odvidhide.com/embed/777", headers: {} });

  assert.equal(result.url, "https://odvidhide.com/hls4/01/777/master.txt?t=zz");
  assert.equal(result.format, "hls");
  assert.equal("label" in result, false);
});

test("resolve keeps a user-agent that was shared with it", async () => {
  const requests = installHttp({ [PAGE]: { text: fixture("plain-config.html") } });

  await resolveVidhide({ url: PAGE, headers: { "user-agent": "Custom/1.0" } });

  assert.equal(requests[0].headers["user-agent"], "Custom/1.0");
});

test("resolve follows a redirect to another host it handles, and uses the final page", async () => {
  const requests = installHttp({
    [PAGE]: { statusCode: 302, ok: false, headers: { location: "https://www.odvidhide.com/v/moved" } },
    "https://www.odvidhide.com/v/moved": {
      text: `<script>var l = { hls3: "/rel/index.m3u8" };</script>`,
    },
  });

  const result = await resolveVidhide({ url: PAGE, headers: {} });

  assert.equal(requests.length, 2);
  assert.equal(result.url, "https://www.odvidhide.com/rel/index.m3u8");
  assert.equal(result.headers.referer, "https://www.odvidhide.com/v/moved");
  assert.equal(result.headers.origin, "https://www.odvidhide.com");
});

test("resolve refuses to follow a redirect to a host that is not allowed", async () => {
  installHttp({
    [PAGE]: { statusCode: 302, ok: false, headers: { location: "https://evil.example/steal" } },
  });

  await assert.rejects(
    () => resolveVidhide({ url: PAGE, headers: { referer: "https://source.example/" } }),
    /redirected to evil\.example, which is not in allowed_origins/,
  );
});

test("resolve gives up on a redirect loop", async () => {
  installHttp({
    [PAGE]: { statusCode: 302, ok: false, headers: { location: PAGE } },
  });

  await assert.rejects(() => resolveVidhide({ url: PAGE, headers: {} }), /too many times/);
});

test("resolve reports a failing page, a page without a stream, and a bad URL", async () => {
  installHttp({
    [PAGE]: { statusCode: 500, ok: false, text: "oops" },
    "https://odvidhide.com/embed/gone": { text: fixture("no-stream.html") },
  });

  await assert.rejects(() => resolveVidhide({ url: PAGE, headers: {} }), /HTTP 500/);
  await assert.rejects(
    () => resolveVidhide({ url: "https://odvidhide.com/embed/gone", headers: {} }),
    /no stream found/,
  );
});

test("extracts URLs whose slashes are JSON-escaped", () => {
  const html = String.raw`<script>var l = {"hls4":"https:\/\/cdn.example\/hls4\/a.m3u8?t=1"};</script>`;

  assert.equal(extractStream(html, PAGE), "https://cdn.example/hls4/a.m3u8?t=1");
});

test("unpackPacked separates words that were glued to an escape", () => {
  // `\nvar` is a newline followed by `var` once the literal is evaluated.
  const [unpacked] = unpackPacked(pack("a\nvar b = 1;\nvar c = 2;", 36));

  assert.equal(unpacked, "a\nvar b = 1;\nvar c = 2;");
});

test("declines pages of other providers without fetching them", async () => {
  const requests = installHttp({});

  for (const url of [
    "https://mega.nz/embed/x",
    "https://notodvidhide.com/e/1",
    "https://odvidhide.com.evil.test/e/1",
    "http://odvidhide.com/e/1",
    "javascript:alert(1)",
  ]) {
    assert.equal(isVidhide(url), false, url);
    assert.equal(await resolveVidhide({ url, headers: {} }), null, url);
  }
  assert.equal(requests.length, 0);
});

test("resolve does not send the source's cookies to the embed page", async () => {
  const requests = installHttp({ [PAGE]: { text: fixture("plain-config.html") } });

  await resolveVidhide({ url: PAGE, headers: { Cookie: "secret=1", Referer: "https://source.example/" } });

  assert.ok(!("cookie" in requests[0].headers));
  assert.equal(requests[0].headers.referer, "https://source.example/");
});
