// Replace the example origin, paths, and selectors with the target website.
const BASE_URL = "https://example.com";
const http = new Http(BASE_URL);

export default {
  async ongoing({ page }) {
    const path = page <= 1 ? "/ongoing/" : `/ongoing/page/${page}/`;
    const response = await http.get(path);

    if (!response.ok) {
      throw new Error(`HTTP ${response.statusCode} while requesting ${path}`);
    }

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
};
