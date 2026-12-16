// GestiMarket — relais https://mcp.gestimarket.shop → passerelle Supabase « gm-mcp » (assistant IA, 0.41).
// Ne lit ni ne garde rien : la requête (méthode, en-têtes utiles, corps) est transmise telle quelle, la réponse aussi.
const ORIGIN = "https://wpuchfnyuyujdflbmqpn.supabase.co/functions/v1/gm-mcp";
const PASS = ["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"];

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const headers = new Headers();
    for (const name of PASS) {
      const v = request.headers.get(name);
      if (v) headers.set(name, v);
    }
    const init = { method: request.method, headers, redirect: "manual" };
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) init.body = await request.arrayBuffer();
    const r = await fetch(ORIGIN + url.pathname + url.search, init);
    const out = new Headers(r.headers);
    out.delete("set-cookie");
    out.set("Cache-Control", "no-store");
    return new Response(r.body, { status: r.status, headers: out });
  },
};
