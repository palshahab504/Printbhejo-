const MAX_BYTES = 10 * 1024 * 1024;

async function readLimitedBody(request) {
  if (!request.body) throw new Error("empty");
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error("too_large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function validImage(bytes, type) {
  if (type === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === "image/png") return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  if (type === "image/webp") return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/remove-bg" || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }
    if (!env.IMAGES) return new Response("Service unavailable", { status: 503 });
    const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) {
      return new Response("Unsupported photo format", { status: 415 });
    }
    try {
      const bytes = await readLimitedBody(request);
      if (!validImage(bytes, type)) return new Response("Invalid photo file", { status: 415 });
      const output = await env.IMAGES.input(bytes)
        .transform({ segment: "foreground" })
        .output({ format: "image/png" });
      const response = await output.response();
      return new Response(response.body, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "no-store, private",
          "X-Content-Type-Options": "nosniff"
        }
      });
    } catch (error) {
      if (error?.message === "too_large") return new Response("Photo must be 10 MB or smaller", { status: 413 });
      return new Response("Background removal failed", { status: 502, headers: { "Cache-Control": "no-store" } });
    }
  }
};
