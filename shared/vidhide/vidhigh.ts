const STREAM_PRIORITY = ["hls", "hls_alt", "tiktok", "tiktok_alt"];

function selectStream(stream) {
  for (const key of STREAM_PRIORITY) {
    const url = stream?.[key];

    if (typeof url === "string" && url.startsWith("https://")) {
      return url;
    }
  }

  throw new Error("No playable stream found");
}

export async function resolveVidhigh(url) {
  const page = await fetch(url, {
    redirect: "follow",
  });

  if (!page.ok) {
    throw new Error(`Failed to load embed: ${page.status}`);
  }

  const finalUrl = new URL(page.url);
  const origin = finalUrl.origin;
  const hostname = finalUrl.hostname;

  const id = finalUrl.pathname.split("/").filter(Boolean).pop();

  if (!id) {
    throw new Error("Video ID not found");
  }

  const headers = {
    Referer: finalUrl.href,
    Origin: origin,
  };

  // Fetch stream metadata
  const streamUrl = new URL("/api/stream", origin);
  streamUrl.searchParams.set("s", id);

  const streamResponse = await fetch(streamUrl, {
    headers,
  });

  if (!streamResponse.ok) {
    throw new Error(`Stream API failed: ${streamResponse.status}`);
  }

  const metadata = await streamResponse.json();

  // Encrypt video ID
  const encrypted = encrypt(id, hostname);

  // Fetch encrypted tracking data
  const trackingUrl = new URL("/api/stream/tracking", origin);
  trackingUrl.searchParams.set("c", encrypted);
  trackingUrl.searchParams.set("transport", "body");

  const trackingResponse = await fetch(trackingUrl, {
    headers,
  });

  if (!trackingResponse.ok) {
    throw new Error(`Tracking API failed: ${trackingResponse.status}`);
  }

  let tracking = trackingResponse.headers.get("x-tracking");

  if (!tracking) {
    const body = await trackingResponse.json();
    tracking = body.tracking;
  }

  if (!tracking) {
    throw new Error("Tracking payload not found");
  }

  const decrypted = decrypt(tracking, hostname);

  const data =
    typeof decrypted === "string" ? JSON.parse(decrypted) : decrypted;

  return selectStream(data.stream);
}
