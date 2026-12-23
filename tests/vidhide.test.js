import assert from "node:assert/strict";
import test from "node:test";

import {
  extractStream,
  isVidhide,
  joinUrl,
  resolveVidhide,
  unpack,
} from "../shared/resolvers/vidhide.js";

const PAGE = "https://odvidhide.com/embed/id";

/** Stands in for the host `Http`, answering from `routes`. */
function fakeHttp(t, routes) {
  const requests = [];
  globalThis.Http = class {
    constructor(origin) {
      this.origin = origin;
    }
    async get(path, { headers }) {
      const url = this.origin + path;
      requests.push({ url, headers });
      const { status = 200, text = "", location } = routes[url];
      return {
        statusCode: status,
        ok: status >= 200 && status < 300,
        text,
        headers: location ? { location } : {},
      };
    }
  };
  t.after(() => delete globalThis.Http);
  return requests;
}

test("matches Vidhide hosts without matching look-alikes", () => {
  assert.ok(isVidhide(PAGE));
  assert.ok(isVidhide("https://cdn.odvidhide.com/e/1"));
  for (const url of [
    "https://notodvidhide.com/e/1",
    "https://odvidhide.com.evil.test/e/1",
    "http://odvidhide.com/e/1",
    "https://user@odvidhide.com/e/1",
  ]) {
    assert.ok(!isVidhide(url), url);
  }
});

test("joins relative URLs and refuses other schemes", () => {
  assert.equal(joinUrl(PAGE, "//cdn.example/v.m3u8?t=1"), "https://cdn.example/v.m3u8?t=1");
  assert.equal(joinUrl(PAGE, "/a/./b/../v.m3u8"), "https://odvidhide.com/a/v.m3u8");
  assert.equal(joinUrl(PAGE, "v.m3u8"), "https://odvidhide.com/embed/v.m3u8");
  assert.equal(joinUrl(PAGE, "javascript:alert(1)"), undefined);
  assert.equal(joinUrl(PAGE, "data:text/plain,hello"), undefined);
});

test("unpacks Packer blocks, even with a short dictionary", () => {
  assert.deepEqual(
    unpack("eval(function(p,a,c,k,e,d){return p}('0 1 2',10,3,'hls4|file'.split('|'),0,{}))"),
    ["hls4 file 2"],
  );
});

test("prefers hls4 across scripts and skips unusable candidates", () => {
  assert.equal(
    extractStream(
      '<script>a={hls3:"/hls3/s.m3u8"}</script><script>a={hls4:"/hls4/s.m3u8"}</script>',
      PAGE,
    ),
    "https://odvidhide.com/hls4/s.m3u8",
  );
  assert.equal(
    extractStream('<script>a={hls4:"javascript:alert(1)",hls3:"/h/m.m3u8"}</script>', PAGE),
    "https://odvidhide.com/h/m.m3u8",
  );
  assert.equal(extractStream('<script>a={file:"/poster.jpg"}</script>', PAGE), undefined);
});

test("resolves a page after a redirect without leaking source cookies", async (t) => {
  const requests = fakeHttp(t, {
    [PAGE]: { status: 302, location: "https://s1.odvidhide.com/v/id" },
    "https://s1.odvidhide.com/v/id": {
      text: '<script>p={hls2:"/hls2/01/master.txt"}</script>',
    },
  });

  const stream = await resolveVidhide({
    url: PAGE,
    label: "vidhide 720p",
    headers: { Referer: "https://otakudesu.blog/episode/x/", Cookie: "secret=1" },
  });

  assert.equal(stream.url, "https://s1.odvidhide.com/hls2/01/master.txt");
  assert.equal(stream.format, "hls");
  assert.equal(stream.label, "vidhide 720p");
  assert.equal(stream.headers.referer, "https://s1.odvidhide.com/v/id");
  assert.equal(stream.headers.origin, "https://s1.odvidhide.com");
  assert.equal(requests[0].headers.referer, "https://otakudesu.blog/episode/x/");
  assert.ok(!("cookie" in requests[0].headers));
});

test("declines other providers and reports a changed layout", async (t) => {
  fakeHttp(t, { [PAGE]: { text: "<html></html>" } });

  assert.equal(await resolveVidhide({ url: "https://mega.nz/embed/x" }), null);
  await assert.rejects(resolveVidhide({ url: PAGE }), /no stream found/);
});
