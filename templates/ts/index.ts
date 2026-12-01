// A KyouNime extension: an ES module whose default export implements the
// capabilities listed in manifest.json.
//
// Globals provided by the app: `Http` (network, limited to `allowed_origins`
// in manifest.json) and `Document` (HTML parsing with CSS selectors).
// Their types are in types/.
//
// This template returns sample data so it can be checked and run immediately.
// Replace the sample data and implementation with requests and parsing for
// the target website. Add every contacted origin to manifest.json.

import type { Extension } from "@extension";
import type { ContentSummary } from "@kyounime";

const SAMPLE: ContentSummary[] = [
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

const extension = {
  search({ page, query }) {
    return {
      items: SAMPLE,
      has_next: false,
    };
  },
} satisfies Extension;

export default extension;
