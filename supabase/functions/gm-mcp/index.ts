// GestiMarket — passerelle de l'assistant IA (0.41) : connecteur MCP « GestiMarket » pour Claude, ChatGPT…
//
// Adresse publique : https://mcp.gestimarket.shop/mcp (relais Cloudflare vers cette fonction).
// Protocole : MCP en HTTP (JSON-RPC 2.0, réponses JSON, sans session ni flux SSE).
// Connexion : OAuth 2.1 du compte GestiMarket (serveur OAuth de Supabase Auth). Sans jeton valable, réponse 401
// avec « WWW-Authenticate: Bearer resource_metadata=… » : l'assistant ouvre la page d'accord gestimarket.shop/autoriser/.
//
// Chaque outil est une LECTURE relayée vers le poste serveur de la boutique (https://<tunnel>/assistant/<outil>),
// avec le jeton de la propriétaire : la boutique revérifie tout elle-même (signature, compte, activation, catégories).
// Rien n'est gardé ici : ni les questions, ni les réponses. Seule l'heure des questions sert à limiter le débit.
// Comptes de démonstration (gm_mcp_demo) : données d'exemple fixes, pour les vérificateurs de Claude et ChatGPT.
//
// Réglages (facultatifs) : MCP_PUBLIC_URL (défaut https://mcp.gestimarket.shop) ; gm_config.openai_apps_challenge
// (jeton de vérification du domaine demandé par OpenAI).
import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const PUBLIC = (Deno.env.get("MCP_PUBLIC_URL") ?? "https://mcp.gestimarket.shop").replace(/\/+$/, "");
const RESOURCE = `${PUBLIC}/mcp`;
const METADATA = `${PUBLIC}/.well-known/oauth-protected-resource/mcp`;
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const JWKS = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const PER_HOUR = 120;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS, ...extra } });
}

function unauthorized(why: string) {
  return json({ error: "invalid_token", error_description: why }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${METADATA}", error="invalid_token", error_description="${why}"`,
  });
}

// ───────────────────────────── Outils (lecture seule) ─────────────────────────────

const SHOP = {
  type: "string",
  description: "Shop code (e.g. GM-000123) or name. Needed only when the owner has several shops (see list_shops).",
};
const PERIOD = {
  type: "string",
  enum: ["today", "yesterday", "last_7_days", "last_30_days", "this_month", "last_month", "custom"],
  description: "Period of the figures (default today). With custom, give from and to.",
};
const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date YYYY-MM-DD (period custom only)." };

type Tool = { name: string; title: string; description: string; inputSchema: Record<string, unknown> };

const TOOLS: Tool[] = [
  {
    name: "list_shops",
    title: "List my shops",
    description:
      "List the GestiMarket shops of the signed-in owner: name, code, whether the shop's server device is online, " +
      "and which data the owner allows the assistant to read. Use it first when the owner has several shops.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_sales_summary",
    title: "Sales summary",
    description:
      "Sales figures of a GestiMarket shop for a period: revenue, number of sales, gross margin, discounts, part sold on " +
      "credit, cancelled sales, debt repayments by customers, purchases from suppliers, totals by payment method (cash, " +
      "Orange Money, Wave, card…) and by day. Amounts are in the shop's currency (field currency).",
    inputSchema: { type: "object", properties: { shop: SHOP, period: PERIOD, from: DATE, to: DATE }, additionalProperties: false },
  },
  {
    name: "get_top_products",
    title: "Best-selling products",
    description: "Best-selling products of a GestiMarket shop over a period: quantity sold, revenue and margin.",
    inputSchema: {
      type: "object",
      properties: { shop: SHOP, period: PERIOD, from: DATE, to: DATE, limit: { type: "integer", minimum: 1, maximum: 30, description: "Number of products (default 10)." } },
      additionalProperties: false,
    },
  },
  {
    name: "get_stock_alerts",
    title: "Stock alerts",
    description:
      "Stock alerts of a GestiMarket shop: products out of stock, products at or below their minimum stock, products " +
      "expiring soon, and the value of the stock.",
    inputSchema: {
      type: "object",
      properties: {
        shop: SHOP,
        expiry_days: { type: "integer", minimum: 0, maximum: 365, description: "Expiry window in days (default: the shop's setting)." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Products per list (default 30)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_products",
    title: "Find a product",
    description:
      "Find products of a GestiMarket shop by name or barcode: sale price, purchase price, stock, category, supplier and " +
      "where the product is placed in the shop (fixture, floor, shelf).",
    inputSchema: {
      type: "object",
      properties: {
        shop: SHOP,
        query: { type: "string", minLength: 2, description: "Product name or barcode." },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "Number of products (default 5)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "list_customer_debts",
    title: "Customer debts",
    description:
      "Customers who owe money to a GestiMarket shop (credit sales), largest debts first, with the total; also the funds " +
      "customers deposited with the shop. Names and amounts only: no phone numbers or addresses.",
    inputSchema: {
      type: "object",
      properties: { shop: SHOP, limit: { type: "integer", minimum: 1, maximum: 100, description: "Number of customers (default 30)." } },
      additionalProperties: false,
    },
  },
  {
    name: "get_customer_statement",
    title: "Customer statement",
    description: "Account statement of one customer of a GestiMarket shop, found by name: credit purchases, payments and current balance.",
    inputSchema: {
      type: "object",
      properties: {
        shop: SHOP,
        name: { type: "string", minLength: 2, description: "Customer name (full or partial)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Number of recent lines (default 20)." },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "list_pickup_orders",
    title: "Orders to collect",
    description:
      "Advance orders of a GestiMarket shop (cakes, special orders…): to collect today, tomorrow, late, ready, upcoming or all " +
      "open ones, with deposit and remaining balance, plus the count of each list.",
    inputSchema: {
      type: "object",
      properties: {
        shop: SHOP,
        view: { type: "string", enum: ["open", "today", "tomorrow", "late", "ready", "upcoming"], description: "List to show (default open)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Number of orders (default 20)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_cash_status",
    title: "Tills and closings",
    description:
      "Tills (cash sessions) of a GestiMarket shop over a period: open or closed, cashier, sales by payment method, expected " +
      "and counted cash, and the difference found at closing.",
    inputSchema: { type: "object", properties: { shop: SHOP, period: PERIOD, from: DATE, to: DATE }, additionalProperties: false },
  },
];

const LISTED = TOOLS.map((t) => ({
  ...t,
  annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

const INSTRUCTIONS =
  "GestiMarket is a point-of-sale, stock and shop-layout app used by shops in West Africa. These tools read the " +
  "signed-in owner's shop data live from the shop's own server device; they are all read-only and change nothing. " +
  "Amounts are in the shop's currency (field currency, usually XOF = FCFA, without decimals). If a tool says the shop's " +
  "server is offline or the assistant is turned off, tell the owner what to do in plain words.";

// ───────────────────────────── Boutiques du compte ─────────────────────────────

type Store = { code: string; name: string; status: string; internet: boolean; hostname: string | null; online: boolean };
type Account = { demo: boolean; stores: Store[] };

function text(t: string, isError = false) {
  return { content: [{ type: "text", text: t }], isError };
}

function data(value: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value && typeof value === "object" && !Array.isArray(value) ? value : { result: value },
    isError: false,
  };
}

function pickStore(stores: Store[], wanted: unknown): Store | string {
  if (!stores.length) {
    return "Aucune boutique GestiMarket sur ce compte. / No GestiMarket shop on this account.";
  }
  const w = typeof wanted === "string" ? wanted.trim().toLowerCase() : "";
  if (!w) {
    if (stores.length === 1) return stores[0];
    return `Plusieurs boutiques sur ce compte : précisez « shop » parmi ${stores.map((s) => `${s.name} (${s.code})`).join(", ")}.`;
  }
  const found = stores.find((s) => s.code.toLowerCase() === w) ??
    stores.find((s) => s.name.toLowerCase() === w) ??
    stores.find((s) => s.name.toLowerCase().includes(w));
  return found ?? `Boutique « ${wanted} » introuvable sur ce compte : ${stores.map((s) => `${s.name} (${s.code})`).join(", ")}.`;
}

/** Poste injoignable : allumé (il a donné signe de vie depuis moins de 90 s) mais tunnel coupé, ou vraiment éteint. */
function unreachable(store: Store) {
  return store.online
    ? `Le poste serveur de la boutique ${store.name} est allumé, mais son « Accès depuis Internet » ne répond pas : ` +
      "sur ce poste, ouvrez Paramètres → Réseau & mobile et remettez « Accès depuis Internet » en marche, puis réessayez."
    : `Le poste serveur de la boutique ${store.name} est éteint ou sans Internet : l'assistant pourra le lire dès qu'il sera rallumé et connecté.`;
}

/** Question relayée au poste serveur de la boutique ; il revérifie le jeton et les réglages. */
async function askShop(store: Store, tool: string, args: Record<string, unknown>, token: string) {
  if (store.status !== "active") return text(`La boutique ${store.name} est suspendue : contactez Eden Dev.`, true);
  if (!store.internet) {
    return text(`L'assistant IA demande la formule PRO ou BUSINESS pour la boutique ${store.name} (accès depuis Internet).`, true);
  }
  if (!store.hostname) {
    return text(
      `La boutique ${store.name} n'a pas encore d'adresse Internet : activez « Accès depuis Internet » sur son poste serveur ` +
        "(Paramètres → Réseau & mobile).",
      true,
    );
  }
  const offline = unreachable(store);
  let r: Response;
  try {
    r = await fetch(`https://${store.hostname}/assistant/${tool}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return text(offline, true);
  }
  const body = await r.json().catch(() => null) as { ok?: unknown; error?: string } | null;
  if (r.ok && body && "ok" in body) return data({ shop: store.name, ...(body.ok as Record<string, unknown>) });
  if (body?.error) return text(body.error, true);
  // Tunnel sans poste derrière (502, 530…), ou ancienne version de GestiMarket sans assistant (page de l'application).
  if (r.status === 404 || r.status === 405 || (r.ok && !body)) {
    return text(`La boutique ${store.name} doit installer GestiMarket 0.41 ou plus récent pour l'assistant IA.`, true);
  }
  return text(offline, true);
}

async function listShops(account: Account, token: string) {
  const shops = await Promise.all(account.stores.map(async (s) => {
    const base = { name: s.name, code: s.code, plan_includes_assistant: s.internet, server_online: s.online };
    // Poste sans signe de vie récent : inutile de l'attendre 20 s, on dit pourquoi l'assistant ne le lit pas.
    if (!s.online && s.status === "active" && s.internet && s.hostname) return { ...base, assistant: unreachable(s) };
    const info = await askShop(s, "shop_info", {}, token);
    return info.isError
      ? { ...base, assistant: (info.content[0] as { text: string }).text }
      : { ...base, assistant: "on", ...(("structuredContent" in info ? info.structuredContent : {}) as Record<string, unknown>) };
  }));
  return data({ shops, count: shops.length });
}

// ───────────────────────────── Boutique de démonstration ─────────────────────────────

const DEMO_PRODUCTS = [
  { name: "Lait Bonnet Rouge 400 g", barcode: "6111245590012", unit: "boîte", sale_price: 2250, purchase_price: 1900, stock: 46, min_stock: 10, category_name: "Épicerie", places_in_shop: [{ fixture_code: "G3", fixture_name: "Gondole 3", floor_name: "Rez-de-chaussée", etage: "2", primary: true }] },
  { name: "Riz parfumé 5 kg", barcode: "6111245590029", unit: "sac", sale_price: 4500, purchase_price: 3900, stock: 3, min_stock: 8, category_name: "Céréales", places_in_shop: [{ fixture_code: "P1", fixture_name: "Palette 1", floor_name: "Rez-de-chaussée", primary: true }] },
  { name: "Huile Dinor 1 L", barcode: "6111245590036", unit: "bouteille", sale_price: 1500, purchase_price: 1250, stock: 0, min_stock: 12, category_name: "Épicerie", places_in_shop: [{ fixture_code: "G2", fixture_name: "Gondole 2", floor_name: "Rez-de-chaussée", etage: "1", primary: true }] },
  { name: "Sucre en morceaux 1 kg", barcode: "6111245590043", unit: "paquet", sale_price: 900, purchase_price: 750, stock: 31, min_stock: 10, category_name: "Épicerie", places_in_shop: [] },
  { name: "Yaourt nature", barcode: "6111245590050", unit: "pot", sale_price: 350, purchase_price: 250, stock: 24, min_stock: 12, category_name: "Frais", places_in_shop: [{ fixture_code: "F1", fixture_name: "Frigo 1", floor_name: "Rez-de-chaussée", etage: "3", primary: true }] },
];

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Période de la démo : même règle que le poste serveur (assistant.rs, fn period). */
function demoPeriod(args: Record<string, unknown>, today: Date): { from: Date; to: Date } | string {
  const back = (n: number) => new Date(today.getTime() - n * DAY);
  const firstOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const day = (k: string) => {
    const v = String(args[k] ?? "").trim();
    const d = new Date(`${v}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(d.getTime()) && isoDay(d) === v ? d : null;
  };
  switch (String(args.period ?? "today")) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: back(1), to: back(1) };
    case "last_7_days": return { from: back(6), to: today };
    case "last_30_days": return { from: back(29), to: today };
    case "this_month": return { from: firstOf(today), to: today };
    case "last_month": {
      const end = new Date(firstOf(today).getTime() - DAY);
      return { from: firstOf(end), to: end };
    }
    case "custom": {
      const from = day("from"), to = day("to");
      if (!from) return "Date « from » attendue au format AAAA-MM-JJ.";
      if (!to) return "Date « to » attendue au format AAAA-MM-JJ.";
      if (from > to) return "La date de début doit précéder la date de fin.";
      if ((to.getTime() - from.getTime()) / DAY > 366) return "Période trop longue : un an au plus.";
      return { from, to };
    }
    default: return `Période inconnue : ${args.period}.`;
  }
}

/** Jours de la période, du plus récent au plus ancien, avec un léger écart d'un jour à l'autre (aujourd'hui : 1). */
function demoDays(from: Date, to: Date) {
  const swing = [0, 2, -1, 1, -2];
  const days: { date: string; f: number }[] = [];
  for (let t = to.getTime(), i = 0; t >= from.getTime(); t -= DAY, i++) {
    days.push({ date: isoDay(new Date(t)), f: 1 + swing[i % 5] * 0.04 });
  }
  return days;
}

function demo(tool: string, args: Record<string, unknown>) {
  const now = new Date();
  const todayDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const today = isoDay(todayDate);
  const common = { shop: "Boutique de démonstration (Bamako)", currency: "XOF", demo: true };
  // Ventes, meilleurs produits et caisses suivent la période demandée (chiffres du jour type × jours).
  let span: { from: string; to: string; days: { date: string; f: number }[]; k: number } | null = null;
  if (tool === "get_sales_summary" || tool === "get_top_products" || tool === "get_cash_status") {
    const p = demoPeriod(args, todayDate);
    if (typeof p === "string") return text(p, true);
    const days = demoDays(p.from, p.to);
    span = { from: isoDay(p.from), to: isoDay(p.to), days, k: days.reduce((s, d) => s + d.f, 0) };
  }
  const x = (v: number, step = 50) => Math.round((v * (span?.k ?? 1)) / step) * step;
  const n = (v: number) => Math.round(v * (span?.k ?? 1));
  switch (tool) {
    case "list_shops":
      return data({ shops: [{ name: common.shop, code: "GM-DEMO", plan_includes_assistant: true, server_online: true, assistant: "on", categories_allowed: ["sales", "stock", "customers", "orders", "cash"] }], count: 1, demo: true });
    case "get_sales_summary": {
      const s = span!;
      const byDay = s.days.slice(0, 62).map((d) => ({ date: d.date, revenue: Math.round((187500 * d.f) / 50) * 50, count: Math.round(64 * d.f) }));
      const revenue = s.days.length <= 62 ? byDay.reduce((t, d) => t + d.revenue, 0) : x(187500);
      const om = x(61000), wave = x(12000), credit = x(12000);
      return data({ ...common, from: s.from, to: s.to, revenue, sales_count: n(64), margin: x(31200), discount_total: x(1500), credit_total: credit,
        cancelled_count: n(1), cancelled_total: x(2250), customer_payments_total: x(8000), purchases_total: s.days.length > 1 ? x(95000) : 0,
        by_payment_method: [{ label: "Espèces", count: n(41), amount: revenue - om - wave - credit }, { label: "Orange Money", count: n(17), amount: om },
          { label: "Wave", count: n(4), amount: wave }, { label: "Crédit", count: n(2), amount: credit }],
        ...(s.days.length > 1 ? { by_day: byDay.slice().reverse() } : {}) });
    }
    case "get_top_products":
      return data({ ...common, from: span!.from, to: span!.to, products: [
        { name: "Lait Bonnet Rouge 400 g", unit: "boîte", quantity: n(22), revenue: x(49500), margin: x(7700) },
        { name: "Riz parfumé 5 kg", unit: "sac", quantity: n(9), revenue: x(40500), margin: x(5400) },
        { name: "Yaourt nature", unit: "pot", quantity: n(48), revenue: x(16800), margin: x(4800) },
      ] });
    case "get_stock_alerts":
      return data({ ...common, summary: { product_count: 412, value_cost: 6350000, value_sale: 7480000, low_stock_count: 1, out_of_stock_count: 1 },
        out_of_stock: [{ name: "Huile Dinor 1 L", unit: "bouteille", stock: 0, min_stock: 12 }],
        low_stock: [{ name: "Riz parfumé 5 kg", unit: "sac", stock: 3, min_stock: 8 }],
        expiring_within_days: 30, expiring: [{ name: "Yaourt nature", unit: "pot", stock: 24, min_stock: 12, expiry_date: today }] });
    case "search_products": {
      const q = String(args.query ?? "").trim().toLowerCase();
      if (q.length < 2) return text("Indiquez « query » (2 lettres au moins).", true);
      return data({ ...common, products: DEMO_PRODUCTS.filter((p) => p.name.toLowerCase().includes(q) || p.barcode.includes(q)) });
    }
    case "list_customer_debts":
      return data({ ...common, customers_with_debt: 3, total_debt: 47500, customers: [
        { name: "Awa Traoré", debt: 25000, credit_limit: 50000, last_purchase_at: `${today} 10:42:00` },
        { name: "Moussa Keïta", debt: 15000, credit_limit: 30000, last_purchase_at: `${today} 09:15:00` },
        { name: "Fatoumata Diallo", debt: 7500, credit_limit: 20000, last_purchase_at: `${today} 08:05:00` },
      ], customers_with_deposited_funds: 1, deposited_funds_total: 10000 });
    case "get_customer_statement": {
      const name = String(args.name ?? "").trim().toLowerCase();
      if (!"awa traoré".includes(name) || name.length < 2) {
        return data({ ...common, found: false, notes: "Clients de démonstration : Awa Traoré, Moussa Keïta, Fatoumata Diallo." });
      }
      return data({ ...common, found: true, customer: "Awa Traoré", balance: 25000, lines: [
        { date: `${today} 08:30:00`, kind: "sale", reference: "V-000231", total: 30000, debt_change: 30000, method: "credit" },
        { date: `${today} 10:42:00`, kind: "payment", reference: "P-000045", total: 5000, debt_change: -5000, method: "orange_money" },
      ] });
    }
    case "list_pickup_orders":
      return data({ ...common, view: String(args.view ?? "open"), counts: { due: 2, today: 2, tomorrow: 1, late: 0, ready: 1, open: 3, deposits_held: 15000 },
        orders: [
          { number: "C-0012", kind: "pickup", customer_name: "Mariam Coulibaly", status: "ready", due_at: `${today} 17:00`, delivery: false, description: "Gâteau d'anniversaire, 20 parts", total: 25000, deposit: 10000, balance_due: 15000 },
          { number: "C-0013", kind: "pickup", customer_name: "Ibrahim Sangaré", status: "todo", due_at: `${today} 18:30`, delivery: true, description: "10 sacs de riz 5 kg", total: 45000, deposit: 5000, balance_due: 40000 },
        ] });
    case "get_cash_status": {
      // Une caisse par jour : celle d'aujourd'hui encore ouverte, les autres clôturées (un petit écart un jour sur cinq).
      const sessions = span!.days.slice(0, 31).map((d, i) => {
        const total = Math.round((187500 * d.f) / 50) * 50, om = Math.round((61000 * d.f) / 50) * 50, wave = Math.round((12000 * d.f) / 50) * 50;
        const cash = total - om - wave - 12000;
        const base = { user_name: "Kadiatou (caisse 1)", opened_at: `${d.date} 07:58:00`, opening_amount: 20000, sales_count: Math.round(64 * d.f),
          sales_total: total, cash_sales: cash, orange_money_sales: om, mobile_money_sales: wave, card_sales: 0 };
        if (d.date === today) return { ...base, status: "open" };
        const gap = i % 5 === 3 ? -500 : 0;
        return { ...base, status: "closed", closed_at: `${d.date} 20:15:00`, expected_amount: 20000 + cash, counted_amount: 20000 + cash + gap, difference: gap };
      });
      return data({ ...common, from: span!.from, to: span!.to, open_sessions: sessions.filter((s) => s.status === "open").length, sessions,
        notes: "difference : écart entre l'argent compté et l'attendu à la clôture (négatif : il manque de l'argent)." });
    }
    default:
      return text(`Outil inconnu : ${tool}.`, true);
  }
}

// ───────────────────────────── MCP (JSON-RPC) ─────────────────────────────

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

async function callTool(uid: string, token: string, params: Record<string, unknown>) {
  const name = String(params.name ?? "");
  const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
  if (!TOOLS.some((t) => t.name === name)) return text(`Outil inconnu : ${name}.`, true);
  const { data: allowed, error: hitError } = await sb.rpc("gm_mcp_hit", { p_uid: uid, p_max: PER_HOUR });
  if (hitError) return text("Service GestiMarket indisponible : réessayez dans un instant.", true);
  if (!allowed) return text(`Trop de questions : ${PER_HOUR} par heure au plus. Réessayez dans un moment.`, true);
  const { data: account, error } = await sb.rpc("gm_mcp_stores", { p_uid: uid });
  if (error || !account) return text("Service GestiMarket indisponible : réessayez dans un instant.", true);
  const acc = account as Account;
  if (acc.demo) return demo(name, args);
  if (name === "list_shops") return await listShops(acc, token);
  const store = pickStore(acc.stores, args.shop);
  if (typeof store === "string") return text(store, true);
  const { shop: _shop, ...rest } = args;
  return await askShop(store, name, rest, token);
}

async function handle(msg: Rpc, uid: string, token: string): Promise<Record<string, unknown> | null> {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (msg.id === undefined) return null; // notification (notifications/initialized…) : pas de réponse
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "gestimarket", title: "GestiMarket", version: "1.0.0", websiteUrl: "https://gestimarket.shop/assistant-ia/" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: LISTED });
    case "tools/call":
      return ok(await callTool(uid, token, msg.params ?? {}));
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

async function mcp(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return unauthorized("Sign in with your GestiMarket account");
  let uid: string;
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: ISSUER, algorithms: ["ES256"] });
    if (payload.role !== "authenticated" || !payload.client_id || !payload.sub) {
      return unauthorized("This token was not issued to an assistant");
    }
    uid = String(payload.sub);
  } catch {
    return unauthorized("Token expired or invalid");
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m as Rpc, uid, token)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await handle(body as Rpc, uid, token);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}

async function challenge() {
  const { data } = await sb.from("gm_config").select("value").eq("key", "openai_apps_challenge").maybeSingle();
  const v = String(data?.value ?? "").trim();
  return v ? new Response(v, { headers: { "Content-Type": "text/plain" } }) : new Response("Not found", { status: 404 });
}

Deno.serve(async (req: Request) => {
  const path = new URL(req.url).pathname.replace(/^\/gm-mcp/, "").replace(/\/+$/, "") || "/";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
    return json({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      resource_name: "GestiMarket",
      resource_documentation: "https://gestimarket.shop/assistant-ia/",
    });
  }
  if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) {
    // Clients plus anciens : métadonnées du serveur OAuth cherchées sur l'adresse du connecteur.
    const r = await fetch(`${SUPABASE_URL}/.well-known/oauth-authorization-server/auth/v1`);
    return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json", ...CORS } });
  }
  if (path === "/.well-known/openai-apps-challenge") return await challenge();
  if (path === "/mcp") {
    if (req.method !== "POST") return json({ error: "Use POST (MCP Streamable HTTP, JSON responses)." }, 405, { Allow: "POST" });
    try {
      return await mcp(req);
    } catch (e) {
      console.error("gm-mcp", e instanceof Error ? e.message : "erreur");
      return json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }, 500);
    }
  }
  if (path === "/") {
    return new Response(null, { status: 302, headers: { Location: "https://gestimarket.shop/assistant-ia/", ...CORS } });
  }
  return json({ error: "Not found" }, 404);
});
