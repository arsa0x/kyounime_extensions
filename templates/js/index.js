// @ts-check

// A kyounime extension: an ES module whose default export implements the
// capabilities listed in manifest.json.
//
// Globals provided by the app: `Http` (network, limited to `allowed_origins`
// in manifest.json) and `Document` (HTML parsing with CSS selectors).
// Their types are in types/ (your editor picks them up through jsconfig.json).
//
// This template returns sample data so `kyounime run .` works right away.
// Replace the bodies with real scraping, for example:
//
//   const http = new Http("https://example.com");   // add the origin to the manifest
//   const response = await http.get("/ongoing", { query: { page } });
//
//   const doc = new Document(response.text);
//
//   const items = doc.select("article.item").map((el) => ({
//     id: el.selectFirst("a")?.attr("href") ?? "",
//     title: el.selectFirst("h2")?.normalizedText ?? "",
//     poster: el.selectFirst("img")?.attr("src"),
//     banner: el.selectFirst(".banner img")?.attr("src"),
//   }));

/** @type {import("@kyounime").ContentSummary[]} */
const SAMPLE = [
  {
    id: "sample-1",
    title: "Sample title one",
    poster: "https://example.com/1.jpg",
    banner: "https://example.com/banner-1.jpg",
  },
  {
    id: "sample-2",
    title: "Sample title two",
    poster: "https://example.com/2.jpg",
  },
];

export default /** @type {import("@extension").Extension} */ ({
  async search({ page, query }) {
    return {
      items: SAMPLE,
      has_next: false,
    };
  },
});
