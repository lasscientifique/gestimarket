// Fausse boutique : mêmes outils de lecture et mêmes réponses que l'appareil serveur (src-tauri/src/shop_ai.rs). Données inventées.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const P = (id, name, category, unit, price, purchase_price, stock, place, packagings = []) => ({ id, name, category, unit, price, purchase_price, stock, place, packagings: packagings.map(([pid, n, contains, p]) => ({ id: pid, name: n, contains, price: p })) });
export const PRODUCTS = [
  P(1, "Riz parfumé 5 kg", "Épicerie", "sac", 3500, 2900, 24, "G1 · É1 · C1"),
  P(2, "Riz brisé 25 kg", "Épicerie", "sac", 12500, 11000, 8, "G1 · É1 · C2"),
  P(3, "Sucre en poudre 1 kg", "Épicerie", "pce", 700, 560, 60, "G1 · É2 · C1", [[31, "Carton de 10", 10, 6500]]),
  P(4, "Sucre en morceaux 1 kg", "Épicerie", "boîte", 850, 680, 22, "G1 · É2 · C2"),
  P(5, "Huile végétale 1 L", "Épicerie", "bouteille", 1200, 950, 35, "G1 · É3 · C1", [[32, "Carton de 12", 12, 13800]]),
  P(6, "Huile végétale 5 L", "Épicerie", "bidon", 5500, 4700, 9, "G1 · É3 · C2"),
  P(7, "Lait en poudre 400 g", "Épicerie", "boîte", 2200, 1800, 14, "G2 · É1 · C1"),
  P(8, "Lait concentré sucré 1 kg", "Épicerie", "boîte", 1500, 1200, 30, "G2 · É1 · C2"),
  P(9, "Savon de Marseille 300 g", "Hygiène", "pce", 500, 350, 80, "E2 · É1 · C1", [[33, "Carton de 24", 24, 10800]]),
  P(10, "Savon liquide mains 500 ml", "Hygiène", "flacon", 1250, 900, 16, "E2 · É1 · C2"),
  P(11, "Savon noir 1 kg", "Hygiène", "pot", 1000, 700, 0, "E2 · É1 · C3"),
  P(12, "Eau minérale 1,5 L", "Boissons", "bouteille", 400, 280, 120, "FR1 · É5 · C1", [[34, "Pack de 6", 6, 2200]]),
  P(13, "Jus d'orange 1 L", "Boissons", "bouteille", 1000, 750, 25, "FR1 · É3 · C1"),
  P(14, "Soda cola 33 cl", "Boissons", "canette", 350, 240, 96, "FR1 · É4 · C1"),
  P(15, "Café moulu 250 g", "Épicerie", "paquet", 1900, 1500, 9, "G2 · É2 · C1"),
  P(16, "Thé vert 25 sachets", "Épicerie", "boîte", 1100, 800, 19, "G2 · É2 · C2"),
  P(17, "Tomate concentrée 400 g", "Épicerie", "boîte", 600, 450, 40, "G2 · É3 · C1"),
  P(18, "Spaghetti 500 g", "Épicerie", "paquet", 450, 340, 70, "G2 · É3 · C2"),
  P(19, "Mayonnaise 500 ml", "Épicerie", "pot", 1800, 1400, 6, "G2 · É4 · C1"),
  P(20, "Oignons", "Fruits et légumes", "kg", 500, 350, 45.5, "B1 · É1 · C1"),
  P(21, "Mangues", "Fruits et légumes", "kg", 750, 500, 20, "B1 · É1 · C2"),
  P(22, "Pain de mie 500 g", "Boulangerie", "paquet", 900, 700, 5, "G3 · É1 · C1"),
  P(23, "Couches bébé taille 3", "Bébé", "paquet", 4500, 3700, 11, "E1 · É2 · C1"),
  P(24, "Piles AA (lot de 4)", "Divers", "lot", 1000, 600, 30, "C1 · É1 · C1"),
  P(25, "Ampoule LED 12 W", "Divers", "pce", 1200, 800, 18, "C1 · É1 · C2"),
  P(26, "Allumettes", "Divers", "boîte", 50, 30, 200, "C1 · É1 · C3"),
  P(27, "Dentifrice 100 ml", "Hygiène", "tube", 800, 550, 33, "E2 · É2 · C1"),
  P(28, "Brosse à dents souple", "Hygiène", "pce", 500, 300, 27, "E2 · É2 · C2"),
  P(29, "Javel 1 L", "Entretien", "bouteille", 600, 420, 40, "E3 · É1 · C1"),
  P(30, "Lessive en poudre 500 g", "Entretien", "sachet", 1000, 750, 28, "E3 · É2 · C1"),
  P(31, "Cahier 200 pages", "Papeterie", "pce", 600, 400, 50, "E4 · É1 · C1"),
  P(32, "Stylo bleu", "Papeterie", "pce", 100, 50, 150, "E4 · É1 · C2"),
  P(33, "Bouillon cube (boîte de 60)", "Épicerie", "boîte", 1800, 1500, 12, "G2 · É4 · C2"),
  P(34, "Sel fin 500 g", "Épicerie", "paquet", 200, 120, 44, "G1 · É4 · C1"),
  P(35, "Farine de blé 1 kg", "Épicerie", "paquet", 650, 500, 31, "G1 · É4 · C2"),
  P(36, "Sardines à l'huile 125 g", "Épicerie", "boîte", 500, 380, 64, "G2 · É5 · C1"),
];
export const CATEGORIES = [...new Set(PRODUCTS.map((p) => p.category))];

/** Comme la base de la boutique : tous les mots doivent être présents, majuscules ASCII sans importance, accents comptés. */
const ascii = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
export function search(query) {
  const words = ascii(query.trim()).split(/\s+/).slice(0, 6);
  return PRODUCTS.filter((p) => words.every((w) => ascii(`${p.name}\n${p.category}`).includes(w)));
}

// Mode d'emploi : même recherche que `guide` dans shop_ai.rs.
const DOCS = {
  fr: ["assistant/fr.md", ...["01-bienvenue", "02-installer", "03-demarrage", "04-installation-boutique", "05-telephone-serveur-tv", "06-vendre", "07-produits-stock", "08-clients", "09-proprietaire-abonnement", "10-securite-aide"].map((f) => `manuel/fr/${f}.md`)],
  en: ["assistant/en.md", ...["01-welcome", "02-install", "03-first-start", "04-shop-setup", "05-phone-server-tv", "06-selling", "07-products-stock", "08-customers", "09-owner-subscription", "10-security-help"].map((f) => `manuel/en/${f}.md`)],
};
const STOP = " comment faire fait pour dans avec sans une des les que qui quoi est sont mon mes ton ses son sur par pas plus veux veut peux peut puis quand cette aide how the and for with can what you your this that where from does ";
const SAME = { rabai: "remis", reduc: "remis", recu: "ticke", rembo: "retou", rendr: "retou", passe: "pin", mdp: "pin", perim: "perem", vendr: "vente", scann: "scan", doudo: "douch", empla: "local" };
const stems = (t) =>
  t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, " ").split(/\s+/)
    .filter((w) => w.length > 2 || /^f\d$/.test(w)).filter((w) => !STOP.includes(` ${w} `)).map((w) => SAME[w.slice(0, 5)] ?? w.slice(0, 5));
const sections = {};
function load(lang) {
  if (sections[lang]) return sections[lang];
  const list = [];
  for (const f of DOCS[lang]) {
    let chapter = "";
    for (const line of readFileSync(fileURLToPath(new URL(`../../docs/${f}`, import.meta.url)), "utf8").split(/\r?\n/)) {
      if (line.startsWith("# ")) list.push({ chapter: (chapter = line.slice(2).trim()), title: chapter, text: "" });
      else if (line.startsWith("## ")) list.push({ chapter, title: line.slice(3).trim(), text: "" });
      else if (list.length && !/^\s*(!\[|<)/.test(line)) list.at(-1).text += line + "\n";
    }
  }
  return (sections[lang] = list.filter((s) => s.text.trim()).map((s) => ({ ...s, a: stems(s.title), b: stems(s.text) })));
}
export function guide(query, lang = "fr", n = 3) {
  const list = load(lang);
  const scores = list.map(() => 0);
  for (const w of new Set(stems(query))) {
    const found = list.filter((s) => s.a.includes(w) || s.b.includes(w)).length;
    if (!found) continue;
    const weight = 1 + Math.log(list.length / found);
    list.forEach((s, i) => (scores[i] += weight * ((s.a.includes(w) ? 4 : 0) + Math.min(3, s.b.filter((x) => x === w).length) / 1.5)));
  }
  const best = list.map((s, i) => [scores[i] / (1 + s.text.length / 6000), s]).filter(([x]) => x > 0).sort((a, b) => b[0] - a[0]);
  return best.slice(0, n).filter(([x]) => x >= best[0][0] * 0.35).map(([, s]) => ({ chapter: s.chapter, title: s.title, text: s.text.trim().slice(0, 3500) }));
}

export const SALES = { from: "2026-12-22", to: "2026-12-22", currency: "F", sales_count: 47, revenue: 184500, average_ticket: 3926, refunds: 0, profit: 39200 };
export function run(name, a, role, lang) {
  const refuse = (text) => ({ text, error: true });
  const ok = (v) => ({ text: JSON.stringify(v).slice(0, 14000), error: false });
  if (role === "cashier" && !["search_products", "read_guide"].includes(name)) return refuse("Accès refusé.");
  if (role === "manager" && name === "sales_report") return refuse("Accès refusé.");
  switch (name) {
    case "search_products":
      return ok({
        results: a.queries.slice(0, 15).filter((q) => q.trim()).map((q) => {
          const found = search(q);
          return {
            query: q,
            products: found.slice(0, 6).map(({ purchase_price, packagings, ...p }) => ({ ...p, ...(role === "cashier" ? {} : { purchase_price }), ...(packagings.length ? { packagings } : {}) })),
            more: found.length > 6,
          };
        }),
      });
    case "read_guide":
      return ok({ sections: guide(a.topic, lang) });
    case "list_categories":
      return ok({ categories: CATEGORIES });
    case "stock_alerts":
      return ok({ out_of_stock: [{ name: "Savon noir 1 kg", stock: 0, min_stock: 5 }], low_stock: [{ name: "Pain de mie 500 g", stock: 5, min_stock: 10 }], expiring: [{ name: "Pain de mie 500 g", expiry_date: "2026-12-26" }] });
    case "sales_report":
      return ok({ ...SALES, from: a.from, to: a.to, ...(a.report === "top_products" ? { products: [{ name: "Riz parfumé 5 kg", quantity: 12, revenue: 42000 }] } : {}) });
    default:
      return refuse("Outil inconnu.");
  }
}
