export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin");
  const requestOrigin = new URL(request.url).origin;
  if (origin && origin !== requestOrigin) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!env.BACKGROUND_REMOVER) {
    return new Response("Background removal service is not configured", {
      status: 503,
      headers: { "Cache-Control": "no-store" }
    });
  }
  const upstream = new Request("https://background-remover/api/remove-bg", request);
  return env.BACKGROUND_REMOVER.fetch(upstream);
}
