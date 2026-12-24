// Pâtisseries, pains, snacks et plats servis : ces articles n'ont pas d'emballage, donc pas d'étiquette à dessiner.
// Ici, l'application les reconnaît à leur nom et connaît leur taille habituelle ; `foodPaint.ts` les dessine.
import type { Matter } from "./shapes";

export type FoodKind =
  | "slice" | "eclair" | "chou" | "cupcake" | "muffin" | "macaron" | "donut" | "cookie"
  | "croissant" | "painChocolat" | "raisin" | "brioche" | "baguette" | "bread" | "toast" | "bun"
  | "sandwich" | "burger" | "tart" | "pizza" | "crepe" | "loaf" | "cake"
  | "samoussa" | "turnover" | "roll" | "skewer" | "fritter" | "cup" | "plate";

export interface Food {
  kind: FoodKind;
  shape: "box" | "round" | "soft";
  /** Hauteur habituelle (cm), largeur ÷ hauteur, profondeur ÷ largeur. */
  cm: number;
  ratio: number;
  depth: number;
  matter: Matter;
  /** Vu d'en haut autant que de face : son image a un dessus. */
  topped: boolean;
  /** Posé à plat sur un plateau ou une étagère (croissant, beignet, chausson). */
  lies: boolean;
  /** Se vend aussi au poids (pain de 250 g, gâteau d'un kilo) ; les autres, avec un poids, sont en paquet. */
  weighed: boolean;
}

const food = (kind: FoodKind, shape: Food["shape"], cm: number, ratio: number, o: Partial<Food> = {}): Food => ({
  kind, shape, cm, ratio, depth: 0.7, matter: "natural", topped: false, lies: false, weighed: false, ...o,
});
const top = { topped: true } as const;
const glaze = { matter: "glaze" } as const;

const SLICE = food("slice", "box", 6, 1.55, { ...glaze, depth: 0.62 });
const BREAD = food("bread", "soft", 8.5, 3.2, { depth: 0.3, weighed: true });
const PLATE = food("plate", "round", 6, 4.4, top);
const CUP = food("cup", "round", 7.5, 1.95, { ...glaze, ...top });

/** Du plus précis au plus général : la première règle qui convient l'emporte. */
const LIST: [RegExp, Food][] = [
  // Pâtisseries individuelles et parts, avant « gâteau » et « chocolat ».
  [/ (parts? de (gateau|cake|tarte|flan)|tranches? de (gateau|cake)|gateaux? individuels?|mille ?feuilles?|operas?|tiramisus?|brownies?|fondants?|moelleux|flans?) /, SLICE],
  [/ eclairs? /, food("eclair", "soft", 4.5, 3, { ...glaze, depth: 0.34 })],
  [/ (choux? (a la creme|chantilly|vanille|chocolat|creme|patissiers?|au chocolat|a la vanille)|profiteroles?|religieuses?|paris brest) /, food("chou", "round", 6, 1.15)],
  [/ cupcakes? /, food("cupcake", "round", 8, 0.9)],
  [/ (muffins?|madeleines?|financiers?) /, food("muffin", "round", 7, 1.1)],
  [/ macarons? /, food("macaron", "round", 3.2, 1.4)],
  [/ (donuts?|doughnuts?|beignets? americains?) /, food("donut", "soft", 9, 1, { ...glaze, depth: 0.34, lies: true })],
  [/ cookies? /, food("cookie", "round", 1.6, 5.6, top)],
  // Viennoiseries et pains.
  [/ croissants? /, food("croissant", "soft", 7.5, 1.85, { depth: 0.36, lies: true })],
  [/ (pains? (au )?choco(lat)?|chocolatines?) /, food("painChocolat", "soft", 5.5, 2.1, { depth: 0.62 })],
  [/ (pains? aux? raisins?|escargots? aux? raisins?|roules? (a la )?cannelle) /, food("raisin", "round", 3, 3.7, top)],
  [/ (brioches?) /, food("brioche", "round", 8, 1.15, { weighed: true })],
  [/ baguettes? /, food("baguette", "soft", 6.5, 8, { depth: 0.125, weighed: true })],
  [/ pains? (de mie|carres?) /, food("toast", "soft", 10, 2.4, { depth: 0.42, weighed: true })],
  [/ pains? (a |pour |de )?(hamburgers?|burgers?|hot ?dogs?) /, food("bun", "round", 5, 2)],
  [/ (sandwichs?|sandwiches|paninis?|croques? monsieur|fajitas?) /, food("sandwich", "soft", 7.5, 2.9, { depth: 0.32 })],
  [/ (hamburgers?|burgers?|cheeseburgers?) /, food("burger", "round", 9, 1.22)],
  // Tartes, pizzas, galettes.
  [/ tartelettes? /, food("tart", "round", 3, 3.2, { ...glaze, ...top })],
  [/ (tartes?|quiches?|cheesecakes?|clafoutis) /, food("tart", "round", 3.8, 6.4, { ...glaze, ...top, weighed: true })],
  [/ (mini pizzas?|pizzettes?) /, food("pizza", "round", 1.8, 6.5, top)],
  [/ pizzas? /, food("pizza", "round", 2.4, 12, { ...top, weighed: true })],
  [/ (crepes?|galettes?|pancakes?|farimassa|froufrou) /, food("crepe", "round", 1.6, 9, top)],
  // Gâteaux entiers.
  [/ (cakes?|quatre quarts|buches?) /, food("loaf", "soft", 9, 2.5, { depth: 0.38, weighed: true })],
  [/ gateaux? de haricots? /, food("fritter", "soft", 5.5, 1.12, { depth: 0.86 })],
  [/ (gateaux?|entremets?|fraisiers?|framboisiers?|foret noire|red velvet|charlottes?|bavarois|pieces? montees?) /, food("cake", "round", 11, 2.35, { ...glaze, ...top, weighed: true })],
  // Snacks salés.
  [/ (samoussas?|samosas?) /, food("samoussa", "soft", 6.5, 1.2, { depth: 0.32, lies: true })],
  [/ (pastels?|fatayas?|chaussons? (aux?|a la|a)|rissoles?|empanadas?) /, food("turnover", "soft", 6, 1.75, { depth: 0.3, lies: true })],
  [/ (nems?|rouleaux? de printemps|chawarmas?|shawarmas?|tacos|wraps?|kebabs?|hot ?dogs?) /, food("roll", "soft", 5, 3.4, { depth: 0.29 })],
  [/ brochettes? /, food("skewer", "soft", 3.6, 6.4, { depth: 0.13 })],
  [/ (beignets?|boulettes?|accras?|bugnes?) /, food("fritter", "soft", 5.5, 1.12, { depth: 0.86 })],
  // Boissons chaudes servies à table.
  [/ (expressos?|espressos?|cappuccinos?|cafes? (noirs?|au lait|cremes?|long|court|serre|gourmand)|latte|the (vert )?a la menthe|(tasses?|verres?) de (the|cafe|chocolat)|chocolats? chauds?|boissons? chaudes?) /, CUP],
  // Plats servis à l'assiette.
  [
    / (plats? (du jour|cuisines?|de (riz|poisson|poulet|viande|legumes))|assiettes? de (riz|poisson|poulet|viande|legumes|frites)|tieb\w*|thieb\w*|thiep|ceebu\w*|riz (au )?(gras|sauce|cantonais|yassa|jollof)|jollof|yassa|mafe|tigadegue\w*|attieke|garba|foutou|fufu|aloco|alloco|kedjenou|poulets? (braises?|rotis?|yassa|dg|frites)|poissons? (braises?|frits?)|steaks? frites|frites|spaghettis? (bolognaise|sauce|carbonara)|pates (bolognaise|carbonara)|lasagnes?|omelettes?|salades? (cesar|nicoise|composee|mixte)|couscous (poulet|viande|royal|mouton|poisson)|soupes? (de|du)) /,
    PLATE,
  ],
  [/ (pains?|miches?|tapalapa) /, BREAD],
];

/** Ces mots annoncent un produit emballé, un ustensile ou un ingrédient, pas l'aliment lui-même. */
const PACKED =
  / (farines?|levures?|moules?|mix|preparations?|poudre|secs?|seche|seches|sachets?|paquets?|boites?|cartons?|surgelee?s?|biscuits?|bougies?|emballages?|couteaux?|planches?|corbeilles?|paniers?|arome|essence|colorants?|soudure|electrodes?|lampes?|(en|de) bois|chinoises?|assaisonnements?|epices?|cubes?|bouillons?|savon|jouets?|livres?|machines?|fours?|papiers?|sacs?|concentre|conserves?|soluble|moulu|capsules?|dosettes?|infusions?|chips|crackers?|porte|support|presentoirs?|cloche) /;
/** Au début du nom : « Sauce burger », « Pâte à pizza », « Assiette à dessert », « Yaourt fraisier »… */
const STARTS =
  /^ (sauces?|fromages?|mozzarella|pates? (a|feuilletee|brisee|sablee)|garnitures?|cadres?|pelles?|spatules?|roulettes?|fourchettes?|plateaux?|decors?|decorations?|toppers?|sirops?|jus|glaces?|sorbets?|cremes?|yaourts?|tisanes?|bonbons?|fermetures?|parfums?|gels?|laits?|huiles?|chaussures?|robes?|sacs?|pagnes?|tissus?|nappes?) /;
/** Rayons où un nom d'aliment désigne autre chose (rouge à lèvres « macaron », jouet « pizza »…). */
const ELSEWHERE = /vetement|habillement|tissu|textile|\bmode\b|jouet|beaute|cosmetique|parfum|quincaillerie|electro|telephon|auto|moto|librairie|papeterie|mercerie|bijou|chaussure|pharmacie|hygiene|entretien|ustensile|vaisselle|emballage/;

/**
 * L'aliment annoncé par ce nom, ou, à défaut (`known` faux : le nom ne dit rien), par sa catégorie. Textes simplifiés
 * (minuscules, sans accents, une espace à chaque bout) ; `amount` : un poids ou une contenance est écrit dans le nom.
 */
export function foodOf(name: string, where: string, amount: boolean, known: boolean): Food | null {
  if (ELSEWHERE.test(where) || STARTS.test(name) || PACKED.test(name)) return null;
  const f = LIST.find(([re]) => re.test(name))?.[1];
  if (f) return amount && !f.weighed ? null : f;
  if (known || amount) return null;
  // « Reine », dans la catégorie « Pizzas » ; « Le délice de Bamako », dans « Pâtisserie ».
  const c = LIST.find(([re]) => re.test(where))?.[1];
  if (c) return c;
  if (/ (patisseries?|desserts?|gourmandises?) /.test(where)) return / (boulangeries?|viennoiseries?) /.test(where) ? BREAD : SLICE;
  if (/ (boulangeries?|viennoiseries?) /.test(where)) return BREAD;
  return / (plats?|restauration|restaurants?|grillades?|accompagnements?|entrees?) /.test(where) ? PLATE : null;
}
