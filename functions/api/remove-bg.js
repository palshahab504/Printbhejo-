function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

// Diagnostic endpoint: opening /api/remove-bg in the Preview browser
// confirms that the Pages Function is deployed and whether its binding exists.
export function onRequestGet({ env }) {
  return json({
    ok: true,
    function: "printbhejo-remove-bg",
    environment: "preview-or-production",
    serviceBindingConfigured: Boolean(env.BACKGROUND_REMOVER)
  });
}

export async function onRequestPost({ request, env }) {
  const requestId = crypto.randomUUID();
  console.log("remove-bg request received", { requestId, method: request.method });

  const origin = request.headers.get("Origin");
  const requestOrigin = new URL(request.url).origin;
  if (origin && origin !== requestOrigin) {
    console.warn("remove-bg rejected origin", { requestId });
    return json({ error: "Forbidden", requestId }, 403);
  }

  if (!env.BACKGROUND_REMOVER) {
    console.error("remove-bg service binding missing", { requestId });
    return json({ error: "Background removal service is not configured", requestId }, 503);
  }

  try {
    const upstream = new Request("https://background-remover/api/remove-bg", request);
    upstream.headers.set("X-PrintBhejo-Request-Id", requestId);
    const response = await env.BACKGROUND_REMOVER.fetch(upstream);
    console.log("remove-bg worker response", { requestId, status: response.status });
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-PrintBhejo-Request-Id", requestId);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  } catch (error) {
    console.error("remove-bg service call failed", {
      requestId,
      error: error instanceof Error ? error.message : String(error)
    });
    return json({ error: "Background removal service call failed", requestId }, 502);
  }
}
