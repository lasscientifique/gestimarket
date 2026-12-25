// Types partagés avec le backend Rust (mêmes noms de champs, en snake_case).
// Les montants sont des entiers dans la plus petite unité de la devise.

export type Role = "admin" | "manager" | "cashier";
/** « mm:<id> » : opérateur de mobile money configuré par la boutique (Wave, MTN MoMo…). */
export type PaymentMethod =
  | "cash"
  | "orange_money"
  | "mobile_money"
  | "card"
  | "other"
  | "credit_note"
  // Fonds du compte client (puis dette dans la limite du plafond) et bonus du programme client fidèle.
  | "account"
  | "loyalty"
  | `mm:${string}`;
/** Mode de paiement résumé d'une vente : un moyen, « mixed » (plusieurs) ou « credit » (rien payé). */
export type SaleMethod = PaymentMethod | "credit" | "mixed";

export interface SessionUser {
  id: number;
  username: string;
  full_name: string;
  role: Role;
  has_pin: boolean;
  /** Langue choisie (fr, en) ; vide : langue de la boutique. */
  lang?: string | null;
}

export interface User extends SessionUser {
  active: boolean;
  created_at: string;
  last_login_at: string | null;
  /** Accès depuis Internet autorisé par l'administrateur, et téléphones autorisés pour la personne. */
  internet_access: boolean;
  devices: number;
}

/** Poste de l'équipe (première configuration) : le PIN n'est connu qu'à sa création. */
export interface TeamMember {
  role: Role;
  full_name: string;
  username: string;
  pin: string;
}

/** Compte affiché sur l'écran de connexion (ou dans la fenêtre de validation). */
export interface LoginUser {
  id: number;
  username: string;
  full_name: string;
  role: Role;
  has_pin: boolean;
  /** Administrateur sans PIN (mise à jour depuis la 0.13) : ancien mot de passe une dernière fois. */
  legacy_password: boolean;
}

/** Téléphone (ou navigateur) autorisé à se connecter depuis Internet. */
export interface TrustedDevice {
  id: number;
  user_id: number | null;
  user_name: string | null;
  method: "account" | "code";
  label: string;
  created_at: string;
  last_used_at: string | null;
}

export interface LoginInfo {
  internet: boolean;
  device: TrustedDevice | null;
  /** Ce poste serveur est relié à un compte boutique. */
  account: boolean;
}

export interface AccessCode {
  code: string;
  expires_at: string;
  full_name: string;
  username: string;
}

export type Settings = Record<string, string>;

export interface Category {
  id: number;
  parent_id: number | null;
  parent_name: string | null;
  name: string;
  color: string;
  image_id: number | null;
  sort_order: number;
  /** Chemin complet « Alimentation › Riz › Riz local ». */
  path: string;
  /** 0 = catégorie principale. */
  depth: number;
  active: boolean;
  /** Produits actifs de la catégorie et de toute sa descendance. */
  product_count: number;
  direct_count: number;
  children_count: number;
}

export interface Packaging {
  id: number | null;
  name: string;
  /** Nombre d'unités de base contenues (12 bouteilles, 50 kg…). */
  quantity: number;
  barcode: string | null;
  sale_price: number;
  /** Prix de gros du conditionnement (0 : aucun), à partir de `wholesale_min_qty` conditionnements. */
  wholesale_price?: number;
  wholesale_min_qty?: number;
}

export interface ScanResult {
  product: Product;
  packaging: Packaging | null;
  /** Code-barres d'une couleur ou taille. */
  variant: Variant | null;
}

/** Couleur et/ou taille d'un produit, avec son stock (compris dans celui du produit). */
export interface Variant {
  id: number;
  product_id: number;
  /** Code de la palette (« rouge »). */
  color: string | null;
  /** Valeur du second axe (« M », « 42 », « 128 Go »). */
  size: string | null;
  barcode: string | null;
  /** Prix propre (null : prix du produit). */
  price: number | null;
  stock: number;
  /** Une des photos du produit. */
  photo_id: number | null;
  active: boolean;
  /** « Rouge, M » (français). */
  label: string;
}

export interface VariantInput {
  id: number | null;
  color: string | null;
  size: string | null;
  barcode: string | null;
  price: number | null;
  stock: number;
  photo_id: number | null;
  active: boolean;
}

export interface BusinessProfile {
  id: string;
  label: string;
  description: string;
  categories: number[];
  features: string[];
  track_stock: boolean;
  /** Meubles proposés en tête de la palette du plan (codes des types). */
  fixtures?: string[];
  /** Nom du rayon sur le plan (activités combinées) et taille habituelle de la salle (largeur, profondeur). */
  department?: string;
  department_en?: string;
  size?: [number, number];
}

export interface CatalogueSummary {
  index: number;
  name: string;
  subcategories: number;
  total: number;
  examples: string[];
}

export interface TemplateNode {
  name: string;
  children: TemplateNode[];
}

/** Case d'un meuble du plan (étage × case). bloc = code du meuble. */
export interface Location {
  id: number;
  bloc: string;
  etage: string;
  rangee: string;
  label: string | null;
  product_count: number;
  stock_value: number;
  fixture_id: number;
  fixture_name: string;
  fixture_type: string;
  category: FixtureCategory;
  floor_id: number;
  floor_name: string;
  level: number;
  section: number;
}

// ───────────── Plan de la boutique ─────────────

export type FixtureCategory = "rayon" | "froid" | "presentation" | "rangement" | "zone" | "batiment" | "salle" | "cuisine";

export type FloorStyle = "tiles" | "concrete" | "wood" | "vinyl";

export interface Floor {
  id: number;
  name: string;
  sort: number;
  width: number;
  depth: number;
  /** Vue 3D : hauteur des murs (mètres) et revêtement du sol. */
  wall_height: number;
  floor_style: FloorStyle;
  /** Dessin du bâtiment (photo, PDF) en fond, et son cadrage en mètres. */
  backdrop_id: number | null;
  backdrop: Backdrop | null;
}

export interface Backdrop {
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
}

export interface FixtureType {
  id: number;
  code: string;
  name: string;
  category: FixtureCategory;
  prefix: string;
  color: string;
  width: number;
  depth: number;
  levels: number;
  sections: number;
  storage: boolean;
  builtin: boolean;
  sort: number;
  used: number;
  /** Forme 3D : code d'un meuble de base (gondole, refrigerateur…) ou pièces d'un meuble composé (« compose:… »). */
  model: string;
  /** Hauteur par défaut (mètres). */
  height: number;
  /** Places assises (tables, banquettes, comptoir de bar) ; 0 : aucune. */
  seats: number;
}

/** Meuble posé sur le plan : position, taille (mètres) et rotation (degrés). */
export interface Fixture {
  id: number;
  floor_id: number;
  type_id: number;
  type_code: string;
  type_name: string;
  category: FixtureCategory;
  storage: boolean;
  code: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  color: string;
  custom_color: string | null;
  levels: number;
  sections: number;
  notes: string | null;
  product_count: number;
  /** Forme 3D et hauteur (celle du meuble, sinon celle du type). */
  model: string;
  height: number;
  custom_height: number | null;
  /** Places assises (celles du meuble, sinon celles du type). */
  seats: number;
  custom_seats: number | null;
  /** Porte : entrée principale du niveau (départ du chemin « Localiser un produit »). */
  main_entry: boolean;
  /** Sièges d'une table : vide = chaises ; club, rotin, plastique (fauteuils), tabouret. */
  seat_style: string | null;
}

/** Forme d'un article en 3D : boîte, bouteille ou conserve, article souple (sachet, vêtement, fruit). */
export type Shape3d = "box" | "round" | "soft";

/** Produit rangé dans une case (vue 3D). Champs absents : vides. */
export interface ShelfItem {
  id: number;
  name: string;
  price: number;
  unit: string;
  /** Absent : stock non suivi, le rayon paraît plein. */
  stock?: number;
  image_id?: number;
  /** Forme et hauteur choisies par le commerçant ; absentes : automatiques. */
  shape?: Shape3d;
  height_cm?: number;
  category?: string;
  parent_category?: string;
  color?: string;
  sugu_code?: string;
  /** Emplacement principal : garni en premier. */
  primary: boolean;
}

/** Case garnie (vue 3D) : nombre de produits, couleur de leur catégorie, photo du premier. */
export interface CellFill {
  fixture_id: number;
  level: number;
  section: number;
  products: number;
  color: string | null;
  image_id: number | null;
  /** Produits de la case (absents si l'appareil serveur a une version avant la 0.43). */
  items?: ShelfItem[];
}

/** État du stock d'un meuble (affichage « État du stock » du plan). */
export interface FixtureStatus {
  fixture_id: number;
  products: number;
  out_of_stock: number;
  low_stock: number;
  expiring: number;
  /** Produits différents à signaler. */
  alerts: number;
}

export type StockState = "out" | "low" | "expiring";

export interface FloorStatus {
  alert_days: number;
  fixtures: FixtureStatus[];
  cells: { fixture_id: number; level: number; section: number; status: StockState }[];
}

/** Produit à signaler dans un meuble. */
export interface StockAlert {
  product_id: number;
  name: string;
  unit: string;
  stock: number;
  min_stock: number;
  expiry_date: string | null;
  status: StockState;
  expiring: boolean;
  etage: string;
  rangee: string;
}

/** Ventes d'un meuble sur une période (produits attribués à leur emplacement principal). */
export interface FixtureSales {
  fixture_id: number;
  revenue: number;
  margin: number;
  quantity: number;
  products: number;
}

export interface SalesMap {
  from: string;
  to: string;
  total: number;
  unplaced: number;
  fixtures: FixtureSales[];
}

/** Assistant « Créer ma boutique ». */
export interface LayoutInput {
  floor_id: number | null;
  name?: string | null;
  width: number;
  depth: number;
  entry: "bottom" | "top" | "left" | "right";
  storage_room: boolean;
  business_type?: string | null;
  /** Hauteur sous plafond (mètres). */
  height?: number;
  /** Niveau à l'étage : escalier, ni porte d'entrée ni caisse. */
  upstairs?: boolean;
  /** Activités (la principale d'abord, 3 au plus) ; vide : celles de la boutique. */
  activities?: string[];
  /** Métier de bouche en activité principale : table, fastfood ; boutique, salon ; bar, maquis. */
  format?: string;
  /** Couverts souhaités (0 : autant que la salle en permet). */
  covers?: number;
  /** Terrasse devant l'entrée : profondeur en mètres (0 : aucune). */
  terrace?: number;
  /** Cuisine ou laboratoire au fond (oui par défaut). */
  kitchen?: boolean;
  /** Comptoir de bar dans la salle d'un restaurant. */
  bar?: boolean;
  /** Sièges des tables : chaise, rotin (fauteuils), plastique, mixte (chaises et coins salon). */
  seat?: string;
}

export interface LayoutPreview {
  floor: Floor;
  fixtures: Fixture[];
}

export interface StorePlanData {
  floors: Floor[];
  types: FixtureType[];
  fixtures: Fixture[];
  /** Produits suivis en stock sans emplacement. */
  unplaced: number;
}

export interface SlotProduct {
  product_id: number;
  name: string;
  barcode: string | null;
  image_id: number | null;
  stock: number;
  unit: string;
  primary: boolean;
}

export interface Slot {
  id: number;
  level: number;
  section: number;
  etage: string;
  rangee: string;
  label: string | null;
  products: SlotProduct[];
}

export interface FixtureContents {
  fixture: Fixture;
  slots: Slot[];
}

/** Copie enregistrée du plan (niveaux, meubles, cases, produits rangés). */
export interface PlanVersion {
  id: number;
  name: string;
  /** Copie faite toute seule avant un gros changement (sinon : enregistrée par quelqu'un). */
  auto: boolean;
  username: string | null;
  floors: number;
  fixtures: number;
  /** Nombre de rangements (produit dans une case). */
  placed: number;
  created_at: string;
}

/** Résultat d'un retour à une version du plan. */
export interface PlanRestored {
  floors: number;
  fixtures: number;
  placed: number;
  /** Produits actifs qui n'ont plus d'emplacement après le retour. */
  unplaced: number;
}

/** Emplacement d'un produit sur le plan (le principal d'abord). */
export interface Place {
  location_id: number;
  primary: boolean;
  fixture_id: number;
  fixture_code: string;
  fixture_name: string;
  type_name: string;
  category: FixtureCategory;
  floor_id: number;
  floor_name: string;
  level: number;
  section: number;
  etage: string;
  rangee: string;
  levels: number;
  sections: number;
}

export interface Product {
  id: number;
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: number | null;
  category_name: string | null;
  category_color: string | null;
  parent_category_id: number | null;
  parent_category_name: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  unit: string;
  purchase_price: number;
  sale_price: number;
  tax_rate: number;
  stock: number;
  min_stock: number;
  track_stock: boolean;
  active: boolean;
  image_id: number | null;
  location_id: number | null;
  bloc: string | null;
  etage: string | null;
  rangee: string | null;
  location_label: string | null;
  /** Meuble du plan de l'emplacement principal. */
  fixture_id: number | null;
  fixture_name: string | null;
  /** Autres emplacements (réserve, frigo…). */
  other_places: number;
  expiry_date: string | null;
  brand: string | null;
  sku: string | null;
  category_path: string | null;
  packagings: Packaging[];
  /** Prix de gros (0 : aucun) et quantité minimale (0 : client grossiste seulement). */
  wholesale_price: number;
  wholesale_min_qty: number;
  /** Publié sur Sugu Eden, au prix Sugu Eden s'il est donné (sinon au prix de vente). */
  sugu_publish: boolean;
  sugu_price: number | null;
  /** Classement Sugu Eden (sous-catégorie « femmes/vetements/robes »). */
  sugu_code: string | null;
  sugu_condition: "new" | "used" | "refurbished";
  sugu_audience: "women" | "men" | "unisex" | "kids" | null;
  sugu_keywords: string | null;
  /** Photos en plus de la principale (image_id), dans l'ordre. */
  photos: number[];
  /** Couleurs et tailles (vide : aucune) et type du second axe (size, shoe, age, storage, volume, model). */
  variants: Variant[];
  variant_axis: string | null;
  /** Liens de vidéos (TikTok, YouTube, Facebook, Instagram). */
  video_links: string[];
  /** Vue 3D : forme de l'article (vide : automatique) et hauteur réelle en centimètres. */
  shape3d?: Shape3d | null;
  height_cm?: number | null;
  created_at: string;
  updated_at: string;
}

/** Classement Sugu Eden : Catégorie (niveau 1) → Section (2) → Sous-catégorie (3). */
export interface SuguNode {
  code: string;
  parent: string | null;
  level: 1 | 2 | 3;
  name: string;
  synonyms: string;
}

export interface SuguTaxonomy {
  version: number;
  items: SuguNode[];
  /** Catégories du type de commerce de la boutique, proposées en premier. */
  favored: string[];
}

export interface SuguSuggestion {
  code: string;
  label: string;
  score: number;
}

/** Sugu Eden : place de marché d'Eden Dev (Paramètres → Sugu Eden). */
export interface SuguStatus {
  enabled: boolean;
  allowed: boolean;
  linked: boolean;
  here: boolean;
  accepted_at: string | null;
  whatsapp: string;
  description: string;
  stock_mode: "available" | "quantity";
  stock_margin: number;
  chosen: number;
  online: number;
  pending: number;
  shop_url: string | null;
  busy: boolean;
  last_ok_at: string | null;
  last_error: string | null;
}

export interface ProductInput {
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: number | null;
  supplier_id: number | null;
  unit: string;
  purchase_price: number;
  sale_price: number;
  tax_rate: number;
  min_stock: number;
  track_stock: boolean;
  active: boolean;
  image_id: number | null;
  location_id: number | null;
  expiry_date: string | null;
  brand: string | null;
  sku: string | null;
  packagings?: Packaging[];
  initial_stock?: number;
  wholesale_price?: number;
  wholesale_min_qty?: number;
  video_links?: string[];
}

export interface ImportRow {
  barcode: string | null;
  name: string;
  category: string | null;
  subcategory: string | null;
  unit: string | null;
  purchase_price: number | null;
  sale_price: number | null;
  tax_rate: number | null;
  stock: number | null;
  min_stock: number | null;
  bloc: string | null;
  etage: string | null;
  rangee: string | null;
  expiry_date: string | null;
  brand: string | null;
  sku: string | null;
}

export interface ImportResult {
  created: number;
  updated: number;
  errors: string[];
}

export interface StockMovement {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  kind: string;
  quantity: number;
  stock_after: number;
  unit_cost: number | null;
  reference: string | null;
  note: string | null;
  user_name: string | null;
  created_at: string;
}

export interface StockSummary {
  product_count: number;
  value_cost: number;
  value_sale: number;
  /** Marge si tout le stock est vendu, hors TVA (absente avant la 0.47). */
  margin?: number;
  low_stock_count: number;
  out_of_stock_count: number;
}

export interface Supplier {
  id: number;
  name: string;
  contact: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  active: boolean;
  created_at: string;
  product_count: number;
  purchases_total: number;
  /** Ce que la boutique lui doit, avance déjà payée, prochaine date prévue (absents avant la 0.47). */
  owed?: number;
  advance?: number;
  next_due?: string | null;
}

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  credit_limit: number;
  balance: number;
  loyalty_points: number;
  active: boolean;
  created_at: string;
  purchases_total: number;
  last_purchase_at: string | null;
  /** Client grossiste : toujours au prix de gros. */
  wholesale: boolean;
  /** Programme client fidèle : bonus disponible, achats des 12 derniers mois qui comptent, étoiles (0 à 5). */
  loyalty_bonus: number;
  purchases_12m: number;
  stars: number;
  card_code: string | null;
  /** Dernier rappel de dette (absent d'un serveur avant la 0.46). */
  reminded_at?: string | null;
}

/** Mouvement du bonus fidélité d'un client. */
export interface LoyaltyMove {
  id: number;
  kind: "earn" | "spend" | "cancel" | "return" | "expire" | "convert" | "debt_paid";
  amount: number;
  sale_id: number | null;
  sale_number: string | null;
  note: string | null;
  created_at: string;
}

export interface StatementLine {
  date: string;
  /** Achat, versement, fonds rendus, retour remis sur le compte ; acompte de commande (réservé, sans effet
   *  sur le solde), acompte rendu, acompte laissé en fonds sur le compte. */
  kind: "sale" | "payment" | "refund" | "return" | "deposit" | "deposit_refund" | "deposit_funds";
  reference: string;
  sale_id: number | null;
  total: number;
  debt_change: number;
  method: string | null;
}

export interface SaleItem {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  quantity: number;
  /** Quantité en unités de base (ex. 1 carton = 12). */
  base_quantity: number | null;
  packaging_id: number | null;
  unit_price: number;
  discount: number;
  tax_rate: number;
  total: number;
  /** Prix appliqué : normal, gros ou promotion. */
  price_kind: PriceKind;
  /** Prix normal quand un prix de gros ou une promotion s'applique. */
  regular_price: number | null;
  /** Quantité déjà retournée. */
  returned_quantity: number;
  /** Couleur ou taille vendue. */
  variant_id: number | null;
}

/** « free » : article libre, vendu en caisse sans fiche produit (prix tapé, pas de stock). */
export type PriceKind = "retail" | "wholesale" | "promo" | "free" | "order";

/** Prix d'une ligne du panier calculé par le serveur (gros, promotion du jour). */
export interface QuoteLine {
  product_id: number;
  packaging_id: number | null;
  variant_id: number | null;
  unit_price: number;
  regular_price: number;
  kind: PriceKind;
  promotion_id: number | null;
  promotion_name: string | null;
}

export interface CreditNote {
  id: number;
  number: string;
  code: string;
  customer_id: number | null;
  customer_name: string | null;
  /** Téléphone de la fiche du client (absent d'un serveur avant la 0.46). */
  customer_phone?: string | null;
  amount: number;
  balance: number;
  status: "active" | "used" | "cancelled";
  expires_on: string;
  created_at: string;
  return_number: string | null;
}

export interface SaleReturn {
  id: number;
  number: string;
  sale_id: number;
  sale_number: string;
  customer_name: string | null;
  /** Téléphone de la fiche du client (absent d'un serveur avant la 0.46). */
  customer_phone?: string | null;
  user_name: string;
  approved_by_name: string | null;
  session_id: number | null;
  total: number;
  tax_total: number;
  refund_method: string;
  refund_reference: string | null;
  reason: string;
  created_at: string;
  credit_note: CreditNote | null;
  items: { product_name: string; quantity: number; total: number; restock: boolean }[];
}

export interface ReturnInput {
  sale_id: number;
  items: { sale_item_id: number; quantity: number; restock: boolean }[];
  refund_method: string;
  refund_reference: string | null;
  reason: string;
}

export interface Promotion {
  id: number;
  name: string;
  kind: "percent" | "price";
  value: number;
  product_id: number | null;
  product_name: string | null;
  regular_price: number | null;
  category_id: number | null;
  category_name: string | null;
  starts_on: string;
  ends_on: string;
  active: boolean;
  state: "current" | "upcoming" | "ended" | "off";
}

export interface PromotionInput {
  id: number | null;
  name: string;
  kind: "percent" | "price";
  value: number;
  product_id: number | null;
  category_id: number | null;
  starts_on: string;
  ends_on: string;
  active: boolean;
}

/** Contenu d'un rapport X (caisse en cours) ou Z (figé à la clôture). */
export interface ZData {
  number?: number;
  shop_name: string;
  session_id: number;
  cashier: string;
  opened_at: string;
  closed_at: string | null;
  sales: {
    count: number; gross: number; line_discounts: number; ticket_discounts: number; total: number; tax_total: number;
    promo_savings: number; wholesale_total: number; credit: number; cancelled_count: number; cancelled_total: number;
  };
  payments: { method: string; count: number; amount: number }[];
  taxes: { rate: number; base: number; tax: number }[];
  returns: { count: number; total: number; tax_total: number; damaged: number; by_method: { method: string; count: number; amount: number }[] };
  net_total: number;
  customer_payments: { cash: number; electronic: number };
  cash: {
    opening: number; sales: number; customer_payments: number; cash_in: number; cash_out: number; refunds: number;
    expected: number; counted: number | null; difference: number | null;
    /** Usage des sorties (absent des rapports d'avant la 0.47). */
    cash_out_detail?: { purpose: CashPurpose | null; amount: number }[];
  };
}

export interface ZReport {
  number: number;
  session_id: number;
  user_name: string | null;
  created_at: string;
  data: ZData;
  /** Empreinte conforme (contenu et chaînage avec le rapport précédent). */
  intact: boolean;
}

export interface SalePayment {
  id: number;
  method: PaymentMethod;
  amount: number;
  tendered: number;
  reference: string | null;
  phone: string | null;
}

export interface PaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
  phone?: string | null;
}

export interface ElectronicPayment {
  date: string;
  source: "sale" | "customer_payment";
  sale_id: number | null;
  document: string;
  method: PaymentMethod;
  amount: number;
  reference: string | null;
  phone: string | null;
  customer_name: string | null;
  user_name: string | null;
}

export interface Sale {
  id: number;
  number: string;
  customer_id: number | null;
  customer_name: string | null;
  /** Téléphone de la fiche du client (absent d'un serveur avant la 0.46). */
  customer_phone?: string | null;
  user_id: number;
  user_name: string;
  session_id: number | null;
  subtotal: number;
  discount: number;
  tax_total: number;
  total: number;
  cost_total: number;
  amount_paid: number;
  change_due: number;
  credit_amount: number;
  payment_method: SaleMethod;
  status: "completed" | "cancelled";
  note: string | null;
  created_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  items_count: number;
  /** Montant déjà rendu par des retours. */
  returned_total: number;
  /** Part payée avec les fonds du compte client (la part mise en dette est credit_amount). */
  account_amount: number;
  /** Bonus fidélité gagné sur cette vente. */
  loyalty_earned: number;
  /** Compte du client aujourd'hui : solde (> 0 dette, < 0 fonds), bonus disponible, étoiles. */
  customer_balance: number | null;
  customer_bonus: number | null;
  customer_stars: number | null;
  items: SaleItem[];
  payments: SalePayment[];
}

export interface SaleInput {
  items: {
    product_id: number;
    quantity: number;
    discount?: number;
    packaging_id?: number | null;
    variant_id?: number | null;
    /** Article libre (sans fiche produit) : prix unitaire, nom et code-barres scanné. */
    free_price?: number | null;
    free_name?: string | null;
    free_code?: string | null;
  }[];
  customer_id: number | null;
  discount: number;
  payments: PaymentInput[];
  note: string | null;
  /** Numéro unique du ticket (même vente renvoyée après une coupure : enregistrée une fois). */
  client_ref?: string | null;
  /** PIN du responsable qui valide une remise au-delà du seuil. */
  discount_pin?: string | null;
  /** PIN du responsable qui valide les articles libres (réglage « free_item_level »). */
  free_pin?: string | null;
}

/** Article vendu en caisse sans fiche produit, à enregistrer (liste « À enregistrer » des produits). */
export interface FreeItem {
  /** « code:… » (code-barres scanné) ou « nom:… ». */
  key: string;
  name: string;
  code: string | null;
  quantity: number;
  times: number;
  amount: number;
  last_price: number;
  last_sold_at: string;
}

export interface PurchaseItem {
  id: number;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_cost: number;
  total: number;
  expiry_date: string | null;
  variant_id: number | null;
  /** Déjà rendu au fournisseur. */
  returned_quantity?: number;
}

export interface Purchase {
  id: number;
  number: string;
  supplier_id: number | null;
  supplier_name: string | null;
  user_name: string;
  total: number;
  note: string | null;
  created_at: string;
  items_count: number;
  items: PurchaseItem[];
  invoice_number?: string | null;
  due_on?: string | null;
  /** Faux : réception considérée comme payée (avant la 0.47, ou sans fournisseur). */
  on_account?: boolean;
  returned_total?: number;
  /** Reste à payer au fournisseur. */
  left?: number;
}

export interface CashSession {
  id: number;
  user_id: number;
  user_name: string;
  opened_at: string;
  closed_at: string | null;
  opening_amount: number;
  expected_amount: number | null;
  counted_amount: number | null;
  difference: number | null;
  status: "open" | "closed";
  note: string | null;
  sales_count: number;
  sales_total: number;
  cash_sales: number;
  orange_money_sales: number;
  mobile_money_sales: number;
  card_sales: number;
  other_sales: number;
  credit_sales: number;
  customer_payments_cash: number;
  customer_payments_electronic: number;
  cash_in: number;
  cash_out: number;
  credit_note_sales: number;
  /** Ventes payées avec les fonds du compte client, et avec le bonus fidélité. */
  account_sales: number;
  loyalty_sales: number;
  /** Ventes payées avec l'acompte d'une commande (encaissé plus tôt). */
  deposit_sales: number;
  returns_count: number;
  returns_total: number;
  refunds_cash: number;
  expected_now: number;
  /** Numéro du rapport Z (caisse clôturée). */
  z_number: number | null;
}

export interface CashMovement {
  id: number;
  kind: "in" | "out";
  amount: number;
  reason: string;
  user_name: string | null;
  created_at: string;
  purpose?: CashPurpose | null;
}

// ───────────── L'argent de la boutique (0.47) ─────────────

/** À quoi sert une sortie d'espèces ; seule une dépense diminue le bénéfice. */
export type CashPurpose = "expense" | "supplier" | "bank" | "owner";
/** Avec quel argent c'est payé. */
export type MoneySource = "till" | "safe" | "mobile_money" | "bank";

export interface CashMovementInput {
  kind: "in" | "out";
  amount: number;
  reason: string;
  purpose?: CashPurpose;
  type_id?: number;
  months?: number;
  supplier_id?: number;
}

export interface ExpenseType {
  id: number;
  /** Type proposé par GestiMarket : son nom est traduit tant qu'il n'a pas été changé. */
  code: string | null;
  name: string;
  private: boolean;
  in_profit: boolean;
  active: boolean;
}

export interface CashOutOptions {
  types: ExpenseType[];
  suppliers: { id: number; name: string }[];
}

export interface Expense {
  id: number;
  number: string;
  type_id: number;
  type_code: string | null;
  type_name: string;
  private: boolean;
  in_profit: boolean;
  amount: number;
  spent_on: string;
  /** « AAAA-MM » : premier mois où elle compte, et nombre de mois. */
  first_month: string;
  months: number;
  source: MoneySource;
  note: string | null;
  has_photo: boolean;
  user_name: string;
  created_at: string;
  cancelled_at: string | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
  can_cancel: boolean;
  /** Part comptée dans le mois affiché. */
  counted: number;
}

export interface ExpenseInput {
  type_id: number;
  amount: number;
  spent_on: string;
  first_month: string | null;
  months: number;
  source: MoneySource;
  note: string | null;
  photo: { mime: string; data: string } | null;
  model_id: number | null;
  remind: boolean;
}

export interface ExpenseTypeTotal {
  type_id: number;
  code: string | null;
  name: string;
  private: boolean;
  in_profit: boolean;
  amount: number;
}

/** Dépense habituelle pas encore enregistrée pour ce mois. */
export interface ExpenseReminder {
  model_id: number;
  month: string;
  type_id: number;
  type_code: string | null;
  type_name: string;
  label: string | null;
  amount: number;
  months: number;
  source: MoneySource;
}

export interface ExpenseMonth {
  month: string;
  items: Expense[];
  paid_total: number;
  counted_total: number;
  by_type: ExpenseTypeTotal[];
  reminders: ExpenseReminder[];
  private_hidden: boolean;
}

export interface UnclassifiedOut {
  id: number;
  amount: number;
  reason: string;
  user_name: string | null;
  created_at: string;
}

/** Ligne du compte d'un fournisseur. */
export interface SupplierEntry {
  kind: "opening" | "purchase" | "payment" | "return" | "refund";
  id: number;
  number: string;
  date: string;
  amount: number;
  source: MoneySource | null;
  note: string | null;
  due_on: string | null;
  user_name: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  can_cancel: boolean;
  left: number;
  /** Ce que la boutique doit après cette ligne (négatif : avance). */
  balance: number;
}

export interface SupplierStatement {
  supplier_id: number;
  supplier_name: string;
  owed: number;
  advance: number;
  has_opening: boolean;
  entries: SupplierEntry[];
}

export interface SuppliersDue {
  owed: number;
  advance: number;
  late_count: number;
  late_total: number;
  soon_count: number;
  soon_total: number;
  items: { supplier_id: number; supplier_name: string; purchase_id: number | null; number: string | null; due_on: string; left: number; late: boolean }[];
}

/** Chiffres d'une période, du chiffre d'affaires au bénéfice net. */
export interface ProfitFigures {
  revenue: number;
  tax_total: number;
  cost_total: number;
  gross_margin: number;
  losses: number;
  /** Négatif : manquants. */
  inventory: number;
  cash_difference: number;
  loyalty_used: number;
  expenses_total: number;
  net: number;
}

export interface ProfitReport extends ProfitFigures {
  period: string;
  from: string;
  to: string;
  damaged_cost: number;
  expenses: ExpenseTypeTotal[];
  outside: ExpenseTypeTotal[];
  months: (ProfitFigures & { month: string })[];
  finished: boolean;
  missing: ExpenseReminder[];
  unclassified_count: number;
  unclassified_total: number;
  no_cost: { product_id: number; name: string; revenue: number }[];
  no_cost_count: number;
  no_cost_total: number;
  free_total: number;
  customers_debt: number;
  customers_funds: number;
  suppliers_owed: number;
  suppliers_advance: number;
  stock_value: number;
}

export interface DayPoint {
  date: string;
  revenue: number;
  margin: number;
  count: number;
}

export interface TopProduct {
  product_id: number;
  name: string;
  unit: string;
  quantity: number;
  revenue: number;
  margin: number;
}

export interface Dashboard {
  today_revenue: number;
  today_margin: number;
  today_count: number;
  yesterday_revenue: number;
  month_revenue: number;
  month_margin: number;
  month_count: number;
  /** TVA du mois, déjà retirée de la marge (absente avant la 0.48). */
  month_tax?: number;
  /** Retours déjà déduits des chiffres ci-dessus (absents d'un serveur avant la 0.46). */
  today_returns?: number;
  month_returns?: number;
  customers_debt: number;
  /** Fonds déposés par les clients (argent gardé pour eux). */
  customers_funds: number;
  stock: StockSummary;
  daily: DayPoint[];
  top_products: TopProduct[];
  low_stock: { id: number; name: string; unit: string; stock: number; min_stock: number }[];
  expiring: { id: number; name: string; unit: string; stock: number; expiry_date: string; days_left: number }[];
  today_payments: Breakdown[];
  /** Argent rendu aujourd'hui, par moyen (les encaissements restent bruts). */
  today_refunds?: Breakdown[];
  recent_sales: Sale[];
  /** Absents d'un serveur avant la 0.47. */
  suppliers_due?: SuppliersDue;
  expense_reminders?: ExpenseReminder[];
}

export interface Breakdown {
  label: string;
  count: number;
  amount: number;
  margin: number;
}

// ───────────── Inventaire guidé (0.46) ─────────────

export interface Inventory {
  id: number;
  number: string;
  name: string;
  scope: "all" | "floor" | "fixture" | "category";
  scope_id: number | null;
  status: "open" | "applied" | "cancelled";
  note: string | null;
  created_by_name: string | null;
  created_at: string;
  closed_by_name: string | null;
  closed_at: string | null;
  /** Lignes à compter et comptées (un article rangé à deux endroits fait deux lignes). */
  total: number;
  counted: number;
  missing_value: number | null;
  surplus_value: number | null;
  /** Faux : inventaire de départ, ses écarts ne comptent pas dans le bénéfice (absent avant la 0.47). */
  in_profit?: boolean;
}

export interface InventoryOverview {
  inventory: Inventory;
  fixtures: { fixture_id: number | null; code: string | null; name: string | null; floor_name: string | null; total: number; counted: number; recount: number }[];
}

/** Ligne à compter : jamais le stock attendu. */
export interface InventoryRow {
  product_id: number;
  variant_id: number | null;
  location_id: number | null;
  name: string;
  color: string | null;
  size: string | null;
  unit: string;
  barcode: string | null;
  image_id: number | null;
  fixture_id: number | null;
  fixture_code: string | null;
  fixture_name: string | null;
  etage: string | null;
  rangee: string | null;
  quantity: number | null;
  recount: boolean;
  user_id: number | null;
  user_name: string | null;
  counted_at: string | null;
  packagings: { name: string; quantity: number }[];
  places: number;
}

export interface InventorySheet {
  rows: InventoryRow[];
  total: number;
}

export interface InventoryFilter {
  fixture_id?: number;
  unplaced?: boolean;
  product_id?: number;
  search?: string;
  todo?: boolean;
  full?: boolean;
}

export interface ReviewLine {
  product_id: number;
  variant_id: number | null;
  name: string;
  color: string | null;
  size: string | null;
  unit: string;
  status: "diff" | "incomplete" | "recount" | "uncounted";
  expected: number;
  counted: number | null;
  diff: number | null;
  value: number | null;
  sold_after: boolean;
  places: { location_id: number | null; bloc: string | null; etage: string | null; rangee: string | null; fixture_name: string | null; quantity: number | null; recount: boolean }[];
}

export interface InventoryReview {
  inventory: Inventory;
  lines: ReviewLine[];
  counted: number;
  exact: number;
  missing_value: number;
  surplus_value: number;
  uncounted: number;
  uncounted_zero: number;
}

/** Bilan d'une journée (retours déduits), envoyé le soir au propriétaire. */
export interface DaySummary {
  date: string;
  gross_sales: number;
  sales_count: number;
  returns_count: number;
  returns_total: number;
  revenue: number;
  margin: number;
  payments: Breakdown[];
  refunds: Breakdown[];
  customer_payments: number;
  closed_sessions: number;
  cash_difference: number;
  open_sessions: number;
  out_of_stock_count: number;
  out_of_stock: string[];
  /** Dépenses payées ce jour et dettes fournisseurs (absents avant la 0.47). */
  expenses_count?: number;
  expenses_total?: number;
  suppliers_due?: SuppliersDue;
}

export interface SalesReport {
  from: string;
  to: string;
  /** Ventes avant retours, retours de la période, coût des articles rendus abîmés (absents avant la 0.46). */
  gross_sales?: number;
  returns_count?: number;
  returns_total?: number;
  damaged_cost?: number;
  /** Chiffre d'affaires net : ventes moins retours. */
  revenue: number;
  sales_count: number;
  discount_total: number;
  tax_total: number;
  cost_total: number;
  margin: number;
  credit_total: number;
  cancelled_count: number;
  cancelled_total: number;
  purchases_total: number;
  customer_payments_total: number;
  /** Articles libres (vendus sans fiche produit) : montant et nombre de lignes ; marge non comptée. */
  free_total: number;
  free_lines: number;
  by_day: DayPoint[];
  by_payment: Breakdown[];
  refunds?: Breakdown[];
  by_category: Breakdown[];
  by_user: Breakdown[];
  /** Remises par caissier : ventes concernées, montant (lignes + ticket), validées par un responsable. */
  discounts_by_user: DiscountRow[];
  top_products: TopProduct[];
}

/** Sauvegarde automatique (poste qui a la base). */
export interface BackupStatus {
  dir: string | null;
  is_default: boolean;
  default_dir: string | null;
  last: string | null;
  error: string | null;
  /** Pas de sauvegarde automatique réussie depuis 48 h (ou jamais). */
  stale: boolean;
  /** Copies protégées par un mot de passe (fichiers .gmsave). */
  protected: boolean;
}

/** Conditions d'utilisation, licence et données personnelles : version acceptée par la boutique. */
export interface TermsStatus {
  current: string;
  accepted: string | null;
  accepted_at: string | null;
  accepted_by: string | null;
  up_to_date: boolean;
}

/** Contenu d'une sauvegarde, lu avant de la restaurer. */
export interface BackupInfo {
  file: string;
  size: number;
  protected: boolean;
  /** Protégée : le mot de passe est nécessaire pour la lire. */
  needs_password: boolean;
  shop_name: string | null;
  products: number;
  customers: number;
  sales: number;
  users: number;
  last_activity: string | null;
  /** Faite par une version plus récente de GestiMarket. */
  newer: boolean;
}

/** Copie de sauvegarde gardée sur cet appareil. */
export interface BackupFile {
  name: string;
  path: string;
  size: number;
  modified: string | null;
  protected: boolean;
  /** Copie faite juste avant une restauration. */
  safety: boolean;
}

export interface DiscountRow {
  label: string;
  count: number;
  amount: number;
  approved: number;
}

export interface AuditEntry {
  id: number;
  username: string | null;
  action: string;
  entity: string | null;
  entity_id: number | null;
  details: string | null;
  created_at: string;
}

export interface CashierStats {
  session: CashSession | null;
  items_sold: number;
  average_basket: number;
  biggest_sale: number;
  discounts_total: number;
  cancelled_count: number;
  cancelled_total: number;
  customers_count: number;
  hourly: { hour: number; count: number; total: number }[];
  top_products: { name: string; unit: string; quantity: number; total: number }[];
  recent: { id: number; number: string; created_at: string; total: number; status: string; customer_name: string | null; items: number }[];
  today_count: number;
  today_total: number;
  today_returns?: number;
}

export interface PosteInfo {
  id: string;
  name: string;
  kind: "desktop" | "mobile" | "browser" | "display" | string;
  device: string;
  mode: string;
  ip: string;
  /** local = même réseau que le serveur ; internet = adresse publique (tunnel). */
  route: "local" | "internet" | string;
  version: string;
  page: string;
  user: string | null;
  first_seen_at: string;
  last_seen_at: string;
  seen_ago: number;
  online: boolean;
  duplicate_name: boolean;
}

/** Ligne d'un ticket en cours partagé entre caisses. */
export interface LiveCartLine {
  product_id: number;
  packaging_id: number | null;
  variant_id?: number | null;
  name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  discount: number;
  total: number;
  /** Article libre (sans fiche produit) : nom tapé, prix et code-barres scanné. */
  free_name?: string | null;
  free_price?: number | null;
  free_code?: string | null;
}

export interface LiveCartContent {
  lines: LiveCartLine[];
  customer: Customer | null;
  discount: number;
  total: number;
  items: number;
}

export interface LiveCart {
  poste_id: string;
  poste: string;
  user_id: number;
  user_name: string;
  cart: LiveCartContent;
  total: number;
  items: number;
  lines: number;
  status: "cart" | "payment" | string;
  updated_at: string;
  seen_ago: number;
}

export interface CloudStatus {
  running: boolean;
  enabled: boolean;
  shop_code: string;
  last_ok_at: string | null;
  last_try_at: string | null;
  last_error: string | null;
  url: string | null;
  public_url: string | null;
  /** Résultat du dernier test de l'adresse publique, fait depuis le poste serveur. */
  public_ok: boolean | null;
  public_ms: number | null;
  public_error: string | null;
}

/** Accès depuis Internet de la boutique : automatique selon la formule (tunnel Cloudflare d'Eden Dev). */
export interface TunnelStatus {
  /** Poste serveur (seul lui porte l'adresse Internet). */
  server: boolean;
  /** La formule comprend l'accès depuis Internet (PRO, BUSINESS). */
  allowed: boolean;
  /** La boutique ne l'a pas coupé. */
  enabled: boolean;
  /** Adresse reçue d'Eden Dev. */
  configured: boolean;
  running: boolean;
  /** Module d'accès installé sur ce PC. */
  module: boolean;
  /** Téléchargement du module en cours (pourcentage). */
  installing: number | null;
  /** PC relié avant la 0.27 : la propriétaire doit se reconnecter une fois. */
  needs_link: boolean;
  url: string;
  error: string | null;
}

/** Assistant IA (0.41) : Claude, ChatGPT… lisent la boutique pour la propriétaire. */
export interface AssistantStatus {
  /** La formule comprend l'accès depuis Internet (PRO, BUSINESS). */
  allowed: boolean;
  /** Poste relié à un compte GestiMarket. */
  linked: boolean;
  enabled: boolean;
  scopes: string[];
  /** Adresse du connecteur à ajouter dans l'assistant. */
  mcp_url: string;
  questions_30_days: number;
  last_question: { at: string; what: string } | null;
}

/** Boutique de ce PC (5 au maximum, chacune dans sa fenêtre). */
export interface BoutiqueInfo {
  slot: number;
  name: string;
  configured: boolean;
  open: boolean;
  current: boolean;
}

export interface BoutiquesInfo {
  current: number;
  max: number;
  boutiques: BoutiqueInfo[];
  can_create: boolean;
}

// ───────────── Abonnement, licence et compte boutique (Eden Dev) ─────────────

export type PlanCode = "free" | "starter" | "pro" | "business";
export type LicenseFeature = "write" | "server" | "internet" | "customer_display" | "logo" | "sugu";

export interface LicenseStatus {
  /** Identifiant de ce PC (et de cette boutique sur le PC) : K7QM-2XPA-9DTR */
  pc_id: string;
  /** none, not_yet, active, expired, trial (essai sans Internet), trial_over */
  phase: string;
  plan: PlanCode;
  plan_label: string;
  licensed_plan: string | null;
  features: LicenseFeature[];
  max_postes: number;
  read_only: boolean;
  store_code: string | null;
  store_name: string | null;
  starts_at: string | null;
  expires_at: string | null;
  days_left: number | null;
  message: string;
  warning: string | null;
  level: "ok" | "warning" | "danger";
  clock_warning: string | null;
  load_error: string | null;
  /** Essai gratuit sans Internet (en cours ou terminé). */
  trial: boolean;
  account: { email: string; store_code: string; store_name: string };
  last_sync: string | null;
  last_sync_error: string | null;
  /** Dernière réponse d'Eden Dev : ok, none, unregistered, suspended */
  remote_status: string | null;
  postes_used?: number;
}

export interface PlanInfo {
  code: PlanCode;
  label: string;
  price_month: number;
  max_postes: number;
  features: LicenseFeature[];
  description: string;
  /** Prix mensuel par devise (XOF et XAF = price_month), fixés par Eden Dev. */
  prices?: Record<string, number>;
}

export interface AccountOptions {
  shop_types: { code: string; label: string }[];
  countries: { code: string; label: string; currency: string }[];
  plans: PlanInfo[];
  payment_instructions: string;
  trial_days: number;
  /** Compte créé et ouvert avec un numéro WhatsApp (activé par Eden Dev : gm_config.whatsapp_enabled). */
  whatsapp?: boolean;
  /** Numéro WhatsApp de GestiMarket (+223…) : la personne lui écrit d'abord, puis le code lui est répondu. */
  whatsapp_number?: string;
  /** Moyens de paiement de l'abonnement (réglés par Eden Dev dans gm_config). */
  payment?: {
    om_merchant_code: string;
    om_merchant_name: string;
    om_qr_payload: string;
    /** Numéros marchands Wave et Moov Money d'Eden Dev (0.33, réglés dans la Console Eden Dev ; vides : fermés). */
    wave_merchant_number?: string;
    wave_merchant_name?: string;
    moov_merchant_number?: string;
    moov_merchant_name?: string;
    /** Carte bancaire (Visa, Mastercard, par Cybersource) ouverte pour cette boutique. */
    card_enabled: boolean;
    /** Boutique d'essai de la carte chez Eden Dev (0.34.1) : carte ouverte pour elle seule. */
    card_test?: boolean;
    /** Devise par défaut de la carte bancaire, et devises acceptées par le profil Cybersource. */
    card_currency?: string;
    card_currencies?: string[];
    /** Paiement direct par CinetPay (0.34) : Orange Money, Moov Money, carte bancaire ; validé tout seul. */
    cinetpay_enabled?: boolean;
    /** PI-SPI de la BCEAO (0.35) : alias du compte d'Eden Dev (vide : fermé), nom affiché, numéro facultatif. */
    pispi_alias?: string;
    pispi_name?: string;
    pispi_phone?: string;
  };
}

export type SubscriptionMethod = "carte_bon" | "orange_money" | "wave" | "moov_money" | "carte_visa" | "cinetpay" | "pispi";
/** Paiements mobiles déclarés par la boutique et validés par Eden Dev. */
export type MobileMoneyMethod = "orange_money" | "wave" | "moov_money";

/** Paiement de l'abonnement (gm_pc_payments). */
export interface SubscriptionPayment {
  id: string;
  created_at: string;
  method: SubscriptionMethod | string;
  plan: PlanCode;
  plan_label: string;
  months: number | null;
  amount: number;
  currency?: string;
  /** pending (carte en cours), declared (à valider par Eden Dev), validated, refused */
  status: "pending" | "declared" | "validated" | "refused";
  note: string;
  starts_at: string | null;
  ends_at: string | null;
  abandoned: boolean;
}

export interface VoucherResult {
  voucher: { serial: string; plan: PlanCode; plan_label: string; months: number; starts_at: string; ends_at: string };
  sync_error: string | null;
}

export interface CardStart {
  payment_id: string;
  amount: number;
  currency: string;
  plan_label: string;
  months: number;
  /** Paiement direct CinetPay : page de paiement à ouvrir (la carte bancaire ouvre la sienne toute seule). */
  payment_url?: string;
  /** Carte bancaire : Cybersource en mode essai chez Eden Dev (carte de test, aucun argent). */
  test?: boolean;
}

export interface StoreInput {
  name: string;
  owner_name: string;
  phone: string;
  country: string;
  city: string;
  address: string;
  shop_type: string;
}

export interface AccountStore {
  code: string;
  name: string;
  owner_name: string;
  phone: string;
  country: string;
  city: string;
  address: string;
  shop_type: string;
  status: string;
  currency: string | null;
  plan: PlanCode | null;
  plan_label: string | null;
  ends_at: string | null;
  trial: boolean | null;
  pcs: number;
}

export interface AccountLinkResult {
  status: "linked" | "confirm_email" | "confirm_phone";
  /** « confirm_email » / « confirm_phone » : adresse ou numéro WhatsApp auquel le code a été envoyé. */
  email?: string;
  store?: AccountStore;
  sync_error?: string | null;
}

/** Connexion au compte (e-mail ou numéro WhatsApp) : boutiques, ou compte pas encore confirmé (code à taper). */
export interface AccountLoginResult {
  status: "ok" | "confirm_email" | "confirm_phone";
  email: string;
  stores?: AccountStore[];
}

export interface SessionInfo {
  id: string;
  user: string;
  role: Role;
  ip: string;
  route: "local" | "internet";
  local: boolean;
  active: boolean;
  idle_secs: number;
  since: string;
}

/** Application Android servie par le Wi-Fi de la boutique (0.37). */
export interface ApkWifiStatus {
  /** Version de GestiMarket du poste serveur (celle de l'application servie). */
  version: string;
  /** Prête sur le Wi-Fi de la boutique. */
  ready: boolean;
  /** Déjà préparée une fois : chaque nouvelle version est téléchargée toute seule. */
  prepared: boolean;
  size: number;
  running: boolean;
  bytes: number;
  total: number;
  error: string | null;
  /** http://<adresse du poste serveur>:<port>/app/android, si prête et serveur en marche. */
  lan_url: string | null;
  /** Même version sur Internet (GitHub). */
  internet_url: string;
}

// ───────────── Commandes à l'avance (0.40) ─────────────

export type OrderStatus = "todo" | "ready" | "collected" | "cancelled";
export type OrderView = "today" | "tomorrow" | "upcoming" | "late" | "ready" | "open" | "collected" | "cancelled" | "all";

export interface OrderItem {
  id: number;
  /** Vide : article libre (gâteau sur mesure…). */
  product_id: number | null;
  variant_id: number | null;
  packaging_id: number | null;
  name: string;
  unit: string;
  quantity: number;
  /** Prix figé à la commande. */
  unit_price: number;
  discount: number;
  total: number;
  note: string | null;
}

export interface OrderPayment {
  id: number;
  kind: "deposit" | "deposit_refund";
  amount: number;
  method: string;
  reference: string | null;
  user_name: string | null;
  created_at: string;
}

export interface Order {
  id: number;
  number: string;
  kind: "advance" | "table" | "takeaway";
  customer_id: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  status: OrderStatus;
  /** « AAAA-MM-JJ HH:MM » */
  due_at: string | null;
  delivery: boolean;
  address: string | null;
  description: string | null;
  photo_id: number | null;
  note: string | null;
  subtotal: number;
  discount: number;
  total: number;
  /** Acomptes reçus, moins les acomptes rendus. */
  deposit: number;
  /** Reste à payer au retrait. */
  balance_due: number;
  sale_id: number | null;
  sale_number: string | null;
  created_by: number;
  created_by_name: string;
  created_at: string;
  ready_at: string | null;
  collected_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  deposit_outcome: "funds" | "refund" | "kept" | null;
  deposit_outcome_amount: number;
  items: OrderItem[];
  payments: OrderPayment[];
}

export interface OrderSummary {
  /** À retirer aujourd'hui ou déjà en retard. */
  due: number;
  today: number;
  tomorrow: number;
  late: number;
  ready: number;
  open: number;
  deposits_held: number;
}

export interface OrderItemInput {
  /** Ligne déjà enregistrée : elle garde son prix figé. */
  id?: number | null;
  product_id?: number | null;
  quantity: number;
  packaging_id?: number | null;
  variant_id?: number | null;
  discount?: number | null;
  free_price?: number | null;
  free_name?: string | null;
  note?: string | null;
}

export interface OrderPaymentInput {
  amount: number;
  method: string;
  reference?: string | null;
  phone?: string | null;
}

export interface OrderInput {
  customer_id: number;
  due_at: string;
  delivery: boolean;
  address: string | null;
  description: string | null;
  photo_id: number | null;
  note: string | null;
  discount: number | null;
  items: OrderItemInput[];
  client_ref?: string | null;
  deposit?: OrderPaymentInput | null;
  free_pin?: string | null;
  discount_pin?: string | null;
}

export interface OrderCancelInput {
  reason: string;
  outcome: "funds" | "refund" | "kept" | null;
  method?: string | null;
  reference?: string | null;
  phone?: string | null;
}
