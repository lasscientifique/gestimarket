// Forme, taille et matière d'un article en 3D, d'après son nom, sa catégorie et ce que le commerçant a choisi.
// Règles simples et sans Internet ; un choix du commerçant (fiche produit) passe toujours devant.
import type { Shape3d } from "../../types";
import { foodOf, type Food } from "./foods";
import { plain } from "./text";

/** Aspect de la surface : reflets du plastique, du métal, du carton… */
export type Matter = "plastic" | "metal" | "card" | "glass" | "soft" | "cloth" | "natural" | "glaze";

export interface ArticleInfo {
  name: string;
  category?: string | null;
  parent_category?: string | null;
  sugu_code?: string | null;
  shape?: Shape3d | null;
  height_cm?: number | null;
}

export interface ArticleSpec {
  /** Vide : la photo décide. */
  shape: Shape3d | null;
  /** La forme vient du commerçant : la photo ne la change pas. */
  chosen: boolean;
  /** Hauteur réelle, en mètres. */
  height: number;
  /** Largeur ÷ hauteur habituelle (la photo la remplace). */
  ratio: number;
  /** Profondeur ÷ largeur (boîtes et articles souples). */
  depth: number;
  matter: Matter;
  /** Vendu en vrac ou à la pièce sans emballage : posé en tas dans un bac. */
  loose: boolean;
  /** Pâtisserie, pain, snack ou plat servi : dessiné tel quel quand il n'a pas de photo. */
  food: Food | null;
}

/** Contenance lue dans le nom (« 1,5 L », « 33 cl », « 500 ml », « 5 kg », « 400 g ») en litres ou en kilos. */
export function quantityIn(name: string): { litres?: number; kilos?: number } {
  const m = /(\d+(?:[.,]\d+)?)\s*(kg|kilos?|g|gr|grammes?|litres?|l|cl|ml)(?![a-z0-9])/.exec(plain(name));
  if (!m) return {};
  const n = parseFloat(m[1].replace(",", "."));
  if (!(n > 0)) return {};
  const u = m[2];
  if (u === "ml") return { litres: n / 1000 };
  if (u === "cl") return { litres: n / 100 };
  if (u[0] === "l") return { litres: n };
  return { kilos: u[0] === "k" ? n : n / 1000 };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Bouteille : 50 cl ≈ 21 cm, 1 L ≈ 27 cm, 1,5 L ≈ 32 cm, 5 L ≈ 34 cm, 20 L ≈ 45 cm. */
const bottleCm = (l: number) => (l <= 2 ? clamp(27.5 * Math.pow(l, 0.36), 7, 36) : clamp(31 + 5 * Math.log(l / 2), 31, 50));
/** Conserve ou pot : 70 g ≈ 6 cm, 400 g ≈ 11 cm, 800 g ≈ 12,5 cm, 2,2 kg ≈ 15,5 cm. */
const tinCm = (kg: number) => clamp(13 * Math.pow(kg, 0.26), 5, 26);
/** Sac ou sachet : 100 g ≈ 11 cm, 1 kg ≈ 22 cm, 5 kg ≈ 40 cm, 25 kg ≈ 72 cm, 50 kg ≈ 90 cm. */
const bagCm = (kg: number) => clamp(22 * Math.pow(kg, 0.37), 7, 95);
/** Boîte en carton : 100 g ≈ 10 cm, 500 g ≈ 18 cm, 1 kg ≈ 23 cm. */
const boxCm = (kg: number) => clamp(23 * Math.pow(kg, 0.33), 6, 45);

interface Rule {
  /** Mots cherchés (sans accents) dans le nom, puis dans la catégorie. */
  words: RegExp;
  shape: Shape3d;
  /** Hauteur habituelle (cm), ou calculée d'après la contenance (litres ou kilos, sinon `cm`). */
  cm: number;
  size?: (q: number) => number;
  ratio: number;
  depth?: number;
  matter: Matter;
  loose?: boolean;
}

/** Du plus précis au plus général : la première règle qui convient l'emporte. */
const RULES: Rule[] = [
  // Livres, papeterie
  { words: / (cahier|carnet|livre|roman|coran|bible|manuel|registre|agenda|bloc.?notes?|journal|magazine|bd)s? /, shape: "box", cm: 22, ratio: 0.72, depth: 0.08, matter: "card" },
  { words: / (rame|papier a4|ramette)s? /, shape: "box", cm: 30, ratio: 0.71, depth: 0.25, matter: "card" },
  { words: / (stylo|bic|crayon|marqueur|feutre|surligneur|pinceau)s? /, shape: "round", cm: 14, ratio: 0.09, matter: "plastic" },
  { words: / (cartouche|toner)s? /, shape: "box", cm: 13, ratio: 1.2, depth: 0.6, matter: "card" },
  { words: / (sac a dos|cartable|valise|sac a main|sacoche|pochette|portefeuille|sac de voyage)s? /, shape: "soft", cm: 36, ratio: 0.85, depth: 0.4, matter: "soft" },
  // Vêtements, tissus, chaussures
  { words: / (chaussure|basket|sandale|tapette|claquette|mocassin|botte|bottine|escarpin|babouche|tong|soulier|sneaker|chaussures? de sport)s? /, shape: "soft", cm: 13, ratio: 2.1, depth: 0.42, matter: "soft" },
  { words: / (robe|boubou|bazin|abaya|djellaba|combinaison|manteau|pagne cousu|kaftan|caftan)s? /, shape: "soft", cm: 115, ratio: 0.5, depth: 0.12, matter: "cloth" },
  { words: / (pantalon|jean|jogging|legging|culotte bebe|jupe|short|bermuda)s? /, shape: "soft", cm: 85, ratio: 0.45, depth: 0.12, matter: "cloth" },
  { words: / (tee.?shirt|t.?shirt|chemise|chemisier|polo|tunique|pull|sweat|veste|blouson|haut|top|maillot|debardeur|gilet|ensemble|body|pyjama|uniforme|tenue)s? /, shape: "soft", cm: 68, ratio: 0.95, depth: 0.12, matter: "cloth" },
  { words: / (pagne|wax|tissu|bogolan|voile|foulard|hijab|serviette|drap|nappe|rideau|couverture|echarpe|torchon)s? /, shape: "soft", cm: 26, ratio: 1.15, depth: 0.3, matter: "cloth" },
  { words: / (casquette|chapeau|bonnet|turban|beret)s? /, shape: "soft", cm: 13, ratio: 1.7, depth: 0.8, matter: "cloth" },
  { words: / (chaussette|sous.?vetement|slip|calecon|soutien.?gorge|culotte|ceinture|cravate|gant)s? /, shape: "soft", cm: 18, ratio: 0.8, depth: 0.2, matter: "cloth" },
  // Bijoux, montres, téléphones, électronique
  { words: / (bague|collier|bracelet|boucles? d.?oreilles?|bijou|bijoux|montre|chaine en or|pendentif|broche|lunettes?)s? /, shape: "soft", cm: 8, ratio: 1, depth: 0.25, matter: "metal" },
  { words: / (coque|housse|verre trempe|protection ecran|chargeur|cable|adaptateur|ecouteurs?|carte memoire|cle usb|carte sim|kit pieton|airpods?|casque audio|casque)s? /, shape: "box", cm: 16, ratio: 0.55, depth: 0.3, matter: "card" },
  { words: / (telephone|smartphone|iphone|galaxy|tecno|itel|infinix|redmi|samsung|portable|mobile|nokia)s? /, shape: "box", cm: 16, ratio: 0.52, depth: 0.12, matter: "glass" },
  { words: / (tablette (tactile|android)|ipad|ordinateur|laptop|pc portable|macbook|notebook)s? /, shape: "box", cm: 26, ratio: 1.45, depth: 0.09, matter: "metal" },
  { words: / (televiseur|television|tele|smart tv|ecran|moniteur) /, shape: "box", cm: 58, ratio: 1.7, depth: 0.1, matter: "plastic" },
  { words: / (refrigerateur|frigo|congelateur|cuisiniere|machine a laver|lave.?linge|gaziniere)s? /, shape: "box", cm: 90, ratio: 0.62, depth: 0.95, matter: "metal" },
  { words: / (ventilateur|mixeur|blender|bouilloire|cafetiere|fer a repasser|micro.?ondes?|robot|friteuse|rice cooker|climatiseur|split|radio|enceinte|haut.?parleur|baffle|decodeur|modem|routeur)s? /, shape: "box", cm: 32, ratio: 0.9, depth: 0.75, matter: "card" },
  { words: / (ampoule|lampe|torche|led|projecteur)s? /, shape: "box", cm: 13, ratio: 0.55, depth: 1, matter: "card" },
  { words: / (batterie auto|batterie solaire|batterie|panneau solaire|onduleur|groupe electrogene)s? /, shape: "box", cm: 22, ratio: 1.2, depth: 0.65, matter: "plastic" },
  { words: / (pile|piles)( |s )/, shape: "box", cm: 11, ratio: 0.7, depth: 0.2, matter: "card" },
  // Quincaillerie, auto, maison
  { words: / (bouteille de gaz|gaz butane|butane)s? /, shape: "round", cm: 52, ratio: 0.6, matter: "metal" },
  { words: / (peinture|vernis|laque|enduit|solvant|diluant|mastic|colle)s? /, shape: "round", cm: 18, size: (q) => clamp(17 * Math.pow(q, 0.3), 8, 40), ratio: 0.9, matter: "metal" },
  { words: / (huile moteur|lubrifiant|liquide de frein|lave.?glace|antigel|graisse)s? /, shape: "box", cm: 27, size: bottleCm, ratio: 0.55, depth: 0.45, matter: "plastic" },
  { words: / (ciment|platre|engrais|charbon|aliment (de |pour )?(betail|volaille)|provende|farine de poisson)s? /, shape: "soft", cm: 72, size: bagCm, ratio: 0.62, depth: 0.28, matter: "soft" },
  { words: / (pneu|jante|chambre a air)s? /, shape: "soft", cm: 62, ratio: 1, depth: 0.3, matter: "natural" },
  { words: / (marteau|tournevis|pince|cle|scie|perceuse|metre|cadenas|serrure|robinet|vis|clou|boulon|charniere|prise|interrupteur|rallonge|disjoncteur|filtre|bougie d allumage|plaquette)s? /, shape: "box", cm: 20, ratio: 0.6, depth: 0.25, matter: "card" },
  { words: / (seau|bassine|bidon|poubelle|marmite|casserole|cocotte|bol|assiette|gobelet|tasse|verre|thermos|glaciere|plateau)s? /, shape: "round", cm: 20, size: bottleCm, ratio: 1.05, matter: "plastic" },
  { words: / (balai|raclette|serpilliere|balayette)s? /, shape: "soft", cm: 120, ratio: 0.25, depth: 0.2, matter: "plastic" },
  { words: / (jouet|poupee|voiture telecommandee|puzzle|lego|jeu|jeux|peluche|ballon)s? /, shape: "box", cm: 24, ratio: 1, depth: 0.45, matter: "card" },
  // Bébé, hygiène
  { words: / (couche|couches|pampers|serviettes? hygieniques?|lingettes?|papier (toilette|hygienique)|essuie.?tout|sopalin|mouchoirs?|coton)s? /, shape: "soft", cm: 26, ratio: 1.05, depth: 0.5, matter: "soft" },
  { words: / (biberon|tetine)s? /, shape: "round", cm: 18, ratio: 0.4, matter: "plastic" },
  { words: / (shampo+ing|shampoing|gel douche|lait de corps|lait corporel|lotion|huile de (coco|ricin|massage)|apres.?shampoing|defrisant|antiseptique|gel hydroalcoolique)s? /, shape: "round", cm: 21, size: bottleCm, ratio: 0.36, matter: "plastic" },
  { words: / (jus|nectar|lait uht)( [^ ]+)* (brique|tetra)/, shape: "box", cm: 23, size: (q) => clamp(23 * Math.pow(q, 0.38), 9, 25), ratio: 0.42, depth: 0.75, matter: "card" },
  // « Lait … 400 g » : du lait en poudre, en boîte ronde ; « Tomate … 400 g » : du concentré, en conserve.
  { words: /^ (lait|nido)( [^ ]+)* [0-9.,]+ ?(g|gr|kg) /, shape: "round", cm: 14, size: (q) => clamp(18 * Math.pow(q, 0.27), 6, 28), ratio: 0.72, matter: "metal" },
  { words: /^ (double )?tomates?( [^ ]+)* [0-9.,]+ ?(g|gr) /, shape: "round", cm: 11, size: tinCm, ratio: 0.82, matter: "metal" },
  { words: / (lait uht|lait entier|lait demi|lait ecreme|lait 1 ?l|creme liquide)s? /, shape: "box", cm: 21, size: (q) => clamp(21 * Math.pow(q, 0.38), 9, 24), ratio: 0.42, depth: 0.85, matter: "card" },
  { words: / (yaourt|yogourt|creme fraiche|glace|lait caille|degue|dessert|margarine|beurre)s? /, shape: "round", cm: 8, ratio: 0.95, matter: "plastic" },
  { words: / (dentifrice|creme|pommade|gel|tube|baume)s? /, shape: "box", cm: 17, ratio: 0.28, depth: 0.85, matter: "card" },
  { words: / (savon|savonnette)s? /, shape: "box", cm: 6.5, ratio: 1.55, depth: 0.45, matter: "card" },
  { words: / (parfum|eau de toilette|eau de parfum|deodorant|spray|laque cheveux|vernis a ongles|rouge a levres|mascara)s? /, shape: "round", cm: 13, ratio: 0.42, matter: "glass" },
  { words: / (meche|perruque|tresse|extension|rajout)s? /, shape: "soft", cm: 42, ratio: 0.35, depth: 0.2, matter: "soft" },
  { words: / (detergent|lessive|poudre a laver|omo|madar)s? /, shape: "soft", cm: 24, size: bagCm, ratio: 0.72, depth: 0.32, matter: "soft" },
  { words: / (javel|liquide vaisselle|desinfectant|nettoyant|adoucissant|insecticide|deboucheur|gresil)s? /, shape: "round", cm: 27, size: bottleCm, ratio: 0.34, matter: "plastic" },
  // Santé
  { words: / (sirop|collyre|solution buvable|suspension|flacon)s? /, shape: "round", cm: 13, size: bottleCm, ratio: 0.42, matter: "glass" },
  { words: / (comprime|gelule|cp|medicament|paracetamol|ibuprofene|amoxicilline|antibiotique|pansement|compresse|thermometre|tensiometre|preservatif|vitamine|artemether|mg)s? /, shape: "box", cm: 6.5, ratio: 1.75, depth: 0.32, matter: "card" },
  // Boissons
  { words: / (canette|cannette|boite 33|energy|red ?bull|en boite)s? /, shape: "round", cm: 12, ratio: 0.55, matter: "metal" },
  { words: / (eau|soda|coca|cola|fanta|sprite|limonade|biere|vin|champagne|jus|nectar|boisson|bissap|gingembre|sirop de|the glace|malt|bouteille|tonic|schweppes|whisky|rhum|vodka|liqueur|huile|vinaigre|ketchup|sauce|mayonnaise|miel)s? /, shape: "round", cm: 27, size: bottleCm, ratio: 0.3, matter: "plastic" },
  { words: / (cube|bouillon)s? /, shape: "box", cm: 8, ratio: 1.3, depth: 0.6, matter: "card" },
  { words: / (concentre de tomate|tomates? concentree|double concentre|conserve|sardine|thon|mais doux|petits? pois|haricots? en|pate d.?arachide|chocolat a tartiner|confiture|nescafe|cafe soluble|lait concentre|lait en poudre|nido|milo|cacao|corned.?beef|boite)s? /, shape: "round", cm: 11, size: tinCm, ratio: 0.82, matter: "metal" },
  // Frais, boulangerie, vrac
  { words: / (mangue|orange|pomme|banane|papaye|ananas|pasteque|melon|citron|tomate|oignon|pomme de terre|patate|carotte|chou|aubergine|avocat|salade|concombre|poivron|piment|gombo|ail|gingembre frais|igname|manioc|plantain|raisin|fraise|kiwi|goyave|courge|haricots? verts?|legume|fruit|noix de coco|coco)s?( fraiche?s?| locale?s?| au kilo| kg)? /, shape: "soft", cm: 8.5, ratio: 1.05, depth: 0.95, matter: "natural", loose: true },
  // Aliments emballés et matériel de boulangerie (l'aliment lui-même est reconnu avant, voir foods.ts).
  { words: / (moule|four|plaque de cuisson|emporte piece)s? /, shape: "box", cm: 12, ratio: 1.9, depth: 0.8, matter: "metal" },
  { words: / pates? (a|feuilletee|brisee|sablee) /, shape: "box", cm: 7, ratio: 3, depth: 0.4, matter: "card" },
  { words: / (pizza|tarte|quiche)s? /, shape: "box", cm: 28, ratio: 1, depth: 0.15, matter: "card" },
  { words: / (pain|baguette|croissant|brioche|viennoiserie|beignet|gateau|patisserie|tarte|cake|sandwich|pizza|burger)s? /, shape: "soft", cm: 9, ratio: 1.9, depth: 0.8, matter: "natural" },
  { words: / (oeuf|oeufs|plateau d oeufs|alveole) /, shape: "box", cm: 7, ratio: 4.2, depth: 1, matter: "card" },
  { words: / (viande|boeuf|mouton|poulet|poisson|capitaine|crevette|saucisse|jambon|steak|abats)s? /, shape: "soft", cm: 9, ratio: 1.9, depth: 0.6, matter: "soft" },
  // Épicerie
  { words: / (cereale|corn ?flakes|biscuit|gateaux? secs?|the|infusion|cafe|sucre en morceaux|sucre morceaux|chocolat|tablette|chewing.?gum|spaghetti|pates|pate|couscous|semoule)s? /, shape: "box", cm: 18, size: boxCm, ratio: 0.68, depth: 0.32, matter: "card" },
  { words: / (riz|sucre|farine|mil|sorgho|fonio|mais|sel|haricot|niebe|lentille|arachide|semoule|couscous|lait en sachet|epice|poivre|macaroni|coquillettes?|vermicelle|levure|chips|bonbon|snack|sachet|sac|paquet|croquette)s? /, shape: "soft", cm: 24, size: bagCm, ratio: 0.68, depth: 0.32, matter: "soft" },
];

/** Classement Sugu Eden ou catégorie : une forme habituelle quand le nom ne dit rien. */
const BY_CATEGORY: [RegExp, Omit<Rule, "words">][] = [
  [/chaussure/, { shape: "soft", cm: 13, ratio: 2.1, depth: 0.42, matter: "soft" }],
  [/vetement|pret.a.porter|traditionnel|lingerie|mode|couture|textile|habillement/, { shape: "soft", cm: 68, ratio: 0.9, depth: 0.12, matter: "cloth" }],
  [/sac|bagage|maroquinerie/, { shape: "soft", cm: 34, ratio: 0.9, depth: 0.4, matter: "soft" }],
  [/bijou|montre|joaillerie|horlogerie/, { shape: "soft", cm: 8, ratio: 1, depth: 0.25, matter: "metal" }],
  [/telephone|smartphone/, { shape: "box", cm: 16, ratio: 0.52, depth: 0.14, matter: "glass" }],
  [/electromenager|informatique|ordinateur|audio|video|electronique|gaming/, { shape: "box", cm: 28, ratio: 1, depth: 0.6, matter: "card" }],
  [/livre|librairie|scolaire|papeterie|bureau/, { shape: "box", cm: 22, ratio: 0.72, depth: 0.12, matter: "card" }],
  [/boisson|jus|eaux?|sodas?|vins?|bieres?/, { shape: "round", cm: 27, size: bottleCm, ratio: 0.3, matter: "plastic" }],
  [/fruit|legume|vrac/, { shape: "soft", cm: 8.5, ratio: 1.05, depth: 0.95, matter: "natural", loose: true }],
  [/viande|poisson|boucherie|charcuterie/, { shape: "soft", cm: 9, ratio: 1.9, depth: 0.6, matter: "soft" }],
  [/boulangerie|patisserie|pain/, { shape: "soft", cm: 9, ratio: 1.8, depth: 0.8, matter: "natural" }],
  [/laitier|fromage|yaourt/, { shape: "round", cm: 10, ratio: 0.85, matter: "plastic" }],
  [/conserve/, { shape: "round", cm: 11, size: tinCm, ratio: 0.82, matter: "metal" }],
  [/medicament|pharmacie|parapharmacie|sante/, { shape: "box", cm: 7.5, ratio: 1.6, depth: 0.35, matter: "card" }],
  [/parfum/, { shape: "round", cm: 13, ratio: 0.45, matter: "glass" }],
  [/beaute|cosmetique|cheveux|soins?|hygiene|entretien|menager|detergent/, { shape: "round", cm: 20, size: bottleCm, ratio: 0.38, matter: "plastic" }],
  [/peinture/, { shape: "round", cm: 18, ratio: 0.9, matter: "metal" }],
  [/quincaillerie|bricolage|outil|plomberie|electricite|auto|moto|pieces?/, { shape: "box", cm: 20, ratio: 0.75, depth: 0.4, matter: "card" }],
  [/epicerie|cereale|alimenta|snack|confiserie|biscuit/, { shape: "box", cm: 19, size: boxCm, ratio: 0.7, depth: 0.35, matter: "card" }],
  [/jouet|enfant|bebe/, { shape: "box", cm: 22, ratio: 0.9, depth: 0.45, matter: "card" }],
];

const FALLBACK: Omit<Rule, "words"> = { shape: "box", cm: 20, ratio: 0.72, depth: 0.42, matter: "card" };
/** Matière quand le commerçant a choisi une autre forme que celle attendue. */
const MATTER_OF: Record<Shape3d, Matter> = { box: "card", round: "plastic", soft: "soft" };

/** Forme, taille et matière d'un article. */
export function articleSpec(a: ArticleInfo): ArticleSpec {
  const name = plain(a.name);
  const where = plain([a.category, a.parent_category, a.sugu_code?.replace(/[/-]/g, " ")].filter(Boolean).join(" "));
  const byName = RULES.find((r) => r.words.test(name));
  const byCategory = byName ? null : BY_CATEGORY.find(([re]) => re.test(where))?.[1];
  const r = byName ?? byCategory ?? FALLBACK;
  const known = !!(byName || byCategory);
  const q = quantityIn(a.name);
  const amount = q.litres ?? q.kilos;
  const cm = a.height_cm || (r.size && amount ? r.size(amount) : r.cm);
  const chosen = !!a.shape;
  const food = foodOf(name, where, amount !== undefined, !!byName);
  // Une autre forme choisie par le commerçant : l'article redevient un emballage ordinaire.
  if (food && (!chosen || a.shape === food.shape))
    return { shape: food.shape, chosen, height: clamp(a.height_cm || food.cm, 1, 300) / 100, ratio: food.ratio, depth: food.depth, matter: food.matter, loose: false, food };
  const same = !chosen || a.shape === r.shape;
  return {
    shape: a.shape ?? (known ? r.shape : null),
    chosen,
    height: clamp(cm, 1, 300) / 100,
    ratio: same ? r.ratio : a.shape === "round" ? 0.42 : 0.75,
    depth: r.depth ?? (a.shape === "box" ? 0.45 : 0.35),
    matter: same ? r.matter : MATTER_OF[a.shape!],
    loose: !!r.loose && (a.shape ?? r.shape) === "soft",
    food: null,
  };
}
