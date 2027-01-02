import "./helpers/url.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  extractVideo,
  isDesustream,
  resolveDesustream,
} from "../extensions/otakudesu/desustream.js";

const PAGE = "https://desustream.info/dstream/odcdn/?id=abc";

function fakeHttp(t, answer) {
  const requests = [];
  globalThis.Http = class {
    constructor(origin, { headers }) {
      this.origin = origin;
      this.headers = headers;
    }
    async get(path) {
      requests.push({ url: this.origin + path, headers: this.headers });
      return { statusCode: 200, ok: true, headers: {}, ...answer };
    }
  };
  t.after(() => delete globalThis.Http);
  return requests;
}

test("matches player pages only", () => {
  assert.ok(isDesustream(PAGE));
  assert.ok(!isDesustream("https://mega.nz/embed/x"));
  assert.ok(!isDesustream("http://desustream.info/dstream/odcdn/"));
});

test("reads a videoURL constant or a player file option", () => {
  assert.equal(
    extractVideo('<script>const videoURL = "https://cdn.example/a_720p.mp4";</script>', PAGE)?.url,
    "https://cdn.example/a_720p.mp4",
  );
  assert.equal(
    extractVideo('new Playerjs({poster:"x",file:"https:\\/\\/a.example/b.mp4"})', PAGE)?.url,
    "https://a.example/b.mp4",
  );
  assert.equal(extractVideo('tracks:[{file:"/subs.vtt"}]', PAGE), null);
});

test("resolves a page without forwarding cookies", async (t) => {
  const requests = fakeHttp(t, { text: 'const videoURL="https://cdn.example/a.mp4"' });

  const stream = await resolveDesustream({
    url: PAGE,
    label: "odcdn 720p",
    headers: { Referer: "https://otakudesu.show/episode/x/", Cookie: "s=1" },
  });

  assert.equal(stream.url, "https://cdn.example/a.mp4");
  assert.equal(stream.format, "mp4");
  assert.equal(stream.headers.referer, PAGE);
  assert.equal(requests[0].url, PAGE);
  assert.ok(!("cookie" in requests[0].headers));
});

test("declines other pages and reports unsupported players", async (t) => {
  fakeHttp(t, { text: "<html></html>" });

  assert.equal(await resolveDesustream({ url: "https://mega.nz/embed/x" }), null);
  await assert.rejects(resolveDesustream({ url: PAGE }), /no video address/);
});

test("uses the type of a <source> whose address has no extension", () => {
  const html =
    '<video controls><source src="https://r.googlevideo.example/videoplayback?expire=1&amp;mime=video/mp4" type="video/mp4"></video>';

  assert.deepEqual(extractVideo(html, PAGE), {
    url: "https://r.googlevideo.example/videoplayback?expire=1&mime=video/mp4",
    format: "mp4",
  });
});
