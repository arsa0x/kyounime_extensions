// Replace the example origin and selectors with the target website.
const BASE_URL = "https://example.com";
const http = new Http(BASE_URL);

async function request(path) {
  const response = await http.get(path);
  if (!response.ok) {
    throw new Error(`HTTP ${response.statusCode} while requesting ${path}`);
  }
  return response;
}

export default {
  async ongoing({ page }) {
    const response = await request(page <= 1 ? "/ongoing/" : `/ongoing/page/${page}/`);
    const document = new Document(response.text);

    const items = document.select(".item").map((element) => {
      const anchor = element.selectFirst("a");
      const image = element.selectFirst("img");

      return {
        id: anchor?.attr("href") ?? "",
        title: element.selectFirst(".title")?.normalizedText ?? "",
        cover: image?.attr("src"),
        url: anchor?.attr("href"),
      };
    }).filter((item) => item.id && item.title);

    return {
      items,
      has_next: document.selectFirst("a.next") !== undefined,
    };
  },

  async search({ query, page }) {
    // Replace this with the source website's search request and parser.
    throw new Error("Search is not implemented yet");
  },

  async details({ id }) {
    // Return the content details for the supplied content ID.
    throw new Error("Details are not implemented yet");
  },
};
