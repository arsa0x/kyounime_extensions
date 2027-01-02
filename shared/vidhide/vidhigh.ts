import { encrypt, decrypt } from "./crypto.js";

const STREAM_PRIORITY = ["hls", "hls_alt", "tiktok", "tiktok_alt"] as const;

function selectStream(stream: unknown): string {
  if (!stream || typeof stream !== "object") throw new Error("No playable stream found");
  const values = stream as Record<string, unknown>;
  for (const key of STREAM_PRIORITY) {
    const url = values[key];
    if (typeof url === "string" && url.startsWith("https://")) return url;
  }
  throw new Error("No playable stream found");
}

export async function resolveVidhigh(url: string): Promise<string> {
  // The caller already followed redirects and supplied the final embed URL.
  const page = Url.parse(url);
  const id = page.pathname.split("/").filter(Boolean).pop();
  if (!id) throw new Error("Video ID not found");

  const headers = { referer: page.href, origin: page.origin };
  const http = new Http(page.origin, { headers, cookies: true });
  const streamResponse = await http.get("/api/stream", { query: { s: id } });
  log('[vidhigh] stream API', { status: streamResponse.statusCode });
  if (!streamResponse.ok) {
    throw new Error(`Stream API failed: ${streamResponse.statusCode}`);
  }

  const trackingResponse = await http.get("/api/stream/tracking", {
    query: { c: encrypt(id, page.hostname), transport: "body" },
  });
  log('[vidhigh] tracking API', { status: trackingResponse.statusCode, hasHeader: !!trackingResponse.headers['x-tracking'] });
  if (!trackingResponse.ok) {
    throw new Error(`Tracking API failed: ${trackingResponse.statusCode}`);
  }

  let tracking = trackingResponse.headers["x-tracking"];
  if (!tracking) {
    const body: unknown = JSON.parse(trackingResponse.text);
    if (body && typeof body === "object" && "tracking" in body && typeof body.tracking === "string") {
      tracking = body.tracking;
    }
  }
  if (!tracking) throw new Error("Tracking payload not found");

  const data: unknown = JSON.parse(decrypt(tracking, page.hostname));
  if (!data || typeof data !== "object" || !("stream" in data)) {
    throw new Error("Invalid stream payload");
  }
  const stream = selectStream(data.stream);
  log('[vidhigh] selected stream', { host: Url.parse(stream).hostname });
  return stream;
}
