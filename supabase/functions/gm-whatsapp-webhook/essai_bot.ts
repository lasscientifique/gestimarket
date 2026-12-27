// GestiMarket — demande d'essai gratuit par WhatsApp (robot de questions).
//
// Le commerçant écrit ESSAI (ou TRIAL) au numéro d'Eden Dev. Le robot pose une question à la fois, avec des boutons
// ou une liste, puis montre le résumé et les conditions. « J'accepte » crée la demande dans gm_demandes_essai
// (source « whatsapp »), comme une demande du site.
//
// Ce module ne fait que la logique : il reçoit l'état gardé en base (gm_essai_wa) et le message du client, et rend
// le nouvel état, les messages à envoyer et, à la fin, la demande. Il n'appelle ni Meta ni la base : il se teste
// seul (node scripts/test-essai-bot.mjs).
//
// Règles :
//   - le robot ne démarre que sur le mot ESSAI ou TRIAL (et quelques variantes), ou quand Eden Dev envoie le
//     questionnaire depuis la Console à un commerçant qui l'a accepté (bouton « Commencer » du modèle) : les autres
//     conversations d'Eden Dev ne changent pas ;
//   - la question suivante est toujours la première question du plan sans réponse : RETOUR enlève la dernière
//     réponse, « Corriger » enlève la réponse choisie ; le plan dépend du type de commerce et du pays ;
//   - limites de WhatsApp : 3 boutons de 20 caractères, liste de 10 lignes de 24 caractères (72 pour la description).
// Les questions et les réponses gardées dans la fiche sont en français (comme le site), quelle que soit la langue de
// la conversation.

export type Lang = "fr" | "en";
type T = { fr: string; en: string };
const t = (fr: string, en: string): T => ({ fr, en });

export type Incoming = {
  id: string;
  type: string; // text, interactive, audio, image…
  text?: string; // texte tapé
  replyId?: string; // bouton ou ligne de liste touchée
  replyTitle?: string;
};

export type Session = {
  lang: Lang;
  answers: Record<string, string>;
  history: string[]; // ordre des réponses (pour RETOUR)
  step: string; // question posée en ce moment, « recap », « reprise » ou « corriger »
  pos?: number; // numéro de la question, pour la Console
  total?: number;
};

export type Out =
  | { kind: "text"; body: string }
  | { kind: "buttons"; body: string; buttons: { id: string; title: string }[] }
  | { kind: "list"; body: string; button: string; rows: { id: string; title: string; description?: string }[] };

export type Demande = {
  langue: Lang;
  nom: string;
  boutique: string;
  pays: string;
  ville: string;
  quartier: string;
  email: string;
  types: string[];
  demarrage: string;
  fiche: { titre: string; lignes: { q: string; r: string }[] }[];
};

export type Result = { session: Session | null; send: Out[]; finish?: Demande };

// ───────────────────────────── Questions ─────────────────────────────

type Opt = { title: T; fr: string; desc?: T }; // fr = réponse gardée dans la fiche
type Question = {
  id: string;
  q: T; // texte de la question
  label: string; // libellé de la fiche (français)
  section: string; // titre de la section de la fiche
  kind: "text" | "choice";
  opts?: Opt[];
  optional?: boolean; // texte : NON accepté
  check?: (v: string) => boolean;
  bad?: T; // message si check refuse
  max?: number;
  fromNumber?: (n: number) => number; // nombre tapé → choix (ex. « 3 » vendeurs → « 2 ou 3 »)
};

const opt = (fr: string, en: string, full?: string, desc?: T): Opt => ({ title: t(fr, en), fr: full ?? fr, desc });
const OUI_NON = [opt("Oui", "Yes"), opt("Non", "No")];
const JE_VOUDRAIS = [opt("Oui", "Yes"), opt("Non", "No"), opt("Je voudrais", "I would like to")];
const FREQ = [opt("Souvent", "Often"), opt("Parfois", "Sometimes"), opt("Jamais", "Never")];

const VOUS = "Vous", BOUTIQUE = "Votre boutique", FONCTIONNEMENT = "Votre fonctionnement", ESSAI = "Votre essai";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const NON_RE = /^(non|no|aucun|aucune|pas d'?e-?mail|none|-|0)$/;

// Types de commerce : 10 lignes au plus. bloc = questions du métier ; fr = libellé gardé (comme le site).
const TYPES: (Opt & { bloc: string; famille: string })[] = [
  { ...opt("Boutique, alimentation", "Shop, groceries", "Boutique de quartier / supérette",
      t("Supérette, magasin, fruits et légumes, boucherie", "Mini-market, general store, fresh food")), bloc: "alimentation", famille: "Boutique, alimentation" },
  { ...opt("Restaurant, bar, maquis", "Restaurant, bar, café", "Restaurant / fast-food / bar / maquis",
      t("Restaurant, fast-food, café, traiteur, cantine", "Restaurant, fast food, café, caterer")), bloc: "restaurant", famille: "Restauration" },
  { ...opt("Boulangerie, pâtisserie", "Bakery, pastry shop", "Boulangerie / pâtisserie"), bloc: "patisserie", famille: "Boulangerie, pâtisserie" },
  { ...opt("Pharmacie, vétérinaire", "Pharmacy, vet shop", "Pharmacie / agro-vétérinaire",
      t("Pharmacie, parapharmacie, agro-vétérinaire", "Pharmacy, health shop, agro-veterinary")), bloc: "pharmacie", famille: "Pharmacie" },
  { ...opt("Grossiste, dépôt", "Wholesale, depot", "Grossiste / demi-grossiste"), bloc: "grossiste", famille: "Grossiste" },
  { ...opt("Mode, beauté", "Fashion, beauty", "Vêtements / chaussures / cosmétiques",
      t("Vêtements, chaussures, cosmétiques, bijoux", "Clothes, shoes, cosmetics, jewellery")), bloc: "mode", famille: "Mode et beauté" },
  { ...opt("Téléphones, électronique", "Phones, electronics", "Téléphonie / électronique / électroménager"), bloc: "electronique", famille: "Électronique" },
  { ...opt("Quincaillerie, matériaux", "Hardware, materials", "Quincaillerie / matériaux / pièces auto",
      t("Quincaillerie, matériaux, pièces auto et moto, meubles", "Hardware, building materials, car parts, furniture")), bloc: "quincaillerie", famille: "Équipement" },
  { ...opt("Librairie, papeterie", "Books, stationery", "Librairie / papeterie / imprimerie"), bloc: "librairie", famille: "Bureau et école" },
  { ...opt("Services, autre", "Services, other", "Services / autre",
      t("Coiffure, couture, garage, location, hôtel, autre", "Hair, tailoring, garage, rental, hotel, other")), bloc: "services", famille: "Services" },
];

const METIER_TITRE: Record<string, string> = {
  alimentation: "Boutique, alimentation",
  restaurant: "Restaurant, fast-food, bar, maquis, café, traiteur",
  patisserie: "Boulangerie, pâtisserie",
  pharmacie: "Pharmacie, parapharmacie, agro-vétérinaire",
  grossiste: "Grossiste, demi-grossiste",
  mode: "Vêtements, chaussures, cosmétiques, bijoux",
  electronique: "Téléphonie, électronique, électroménager",
  quincaillerie: "Quincaillerie, matériaux, pièces auto et moto, meubles",
  librairie: "Librairie, papeterie, imprimerie",
  services: "Services : coiffure, couture, garage, location, hôtel",
};

function metier(bloc: string, id: string, fr: string, en: string, opts?: Opt[]): Question {
  return opts
    ? { id, q: t(fr, en), label: fr, section: METIER_TITRE[bloc], kind: "choice", opts }
    : { id, q: t(fr, en), label: fr, section: METIER_TITRE[bloc], kind: "text", max: 200, check: (v) => v.length >= 2 };
}

const METIERS: Record<string, Question[]> = {
  alimentation: [
    metier("alimentation", "ali_codes", "Vos produits ont-ils un code-barres ?", "Do your products have a barcode?",
      [opt("Presque tous", "Almost all"), opt("Une partie", "Some"), opt("Aucun", "None")]),
    metier("alimentation", "ali_poids", "Vendez-vous au poids (riz, sucre, viande, légumes…) ?", "Do you sell by weight (rice, sugar, meat, vegetables…)?", OUI_NON),
    metier("alimentation", "ali_date", "Avez-vous des produits avec une date limite ?", "Do you have products with an expiry date?", OUI_NON),
  ],
  restaurant: [
    metier("restaurant", "resto_service", "Type de service", "Type of service",
      [opt("Sur place", "Eat in"), opt("À emporter", "Takeaway"), opt("Les deux", "Both")]),
    metier("restaurant", "resto_tables", "Nombre de tables", "Number of tables",
      [opt("Moins de 10", "Under 10"), opt("10 à 30", "10 to 30"), opt("Plus de 30", "Over 30")]),
    metier("restaurant", "resto_livraison", "Livrez-vous vos clients ?", "Do you deliver?",
      [opt("Oui, nos livreurs", "Yes, our riders", "Oui, nos livreurs"), opt("Par une appli", "Through an app", "Par une application de livraison"), opt("Non", "No")]),
  ],
  patisserie: [
    metier("patisserie", "pat_fabrique", "Fabriquez-vous sur place ?", "Do you bake on site?",
      [opt("Oui", "Yes"), opt("Non, nous revendons", "No, we resell")]),
    metier("patisserie", "pat_gateaux", "Commandes de gâteaux à l'avance (anniversaires, mariages, baptêmes) ?",
      "Cakes ordered in advance (birthdays, weddings, naming ceremonies)?", FREQ),
    metier("patisserie", "pat_vente", "Vente", "Sold", [opt("À la pièce", "By the piece"), opt("Au poids", "By weight"), opt("Les deux", "Both")]),
  ],
  pharmacie: [
    metier("pharmacie", "pha_lots", "Suivez-vous les lots et les dates de péremption ?", "Do you track batches and expiry dates?", JE_VOUDRAIS),
    metier("pharmacie", "pha_unite", "Vendez-vous à la plaquette et à la boîte ?", "Do you sell by the strip and by the box?", OUI_NON),
    metier("pharmacie", "pha_tiers", "Tiers payant (AMO, assurances, mutuelles) ?", "Third-party payment (AMO, insurers)?", OUI_NON),
  ],
  grossiste: [
    metier("grossiste", "gro_prix", "Avez-vous plusieurs prix (détail, demi-gros, gros) ?", "Do you have several prices (retail, semi-wholesale, wholesale)?", OUI_NON),
    metier("grossiste", "gro_credit", "Vos clients revendeurs achètent-ils à crédit ?", "Do your reseller customers buy on credit?", FREQ),
    metier("grossiste", "gro_bons", "Faites-vous des bons de livraison ou des factures ?", "Do you issue delivery notes or invoices?", OUI_NON),
  ],
  mode: [
    metier("mode", "mod_tailles", "Vos articles ont-ils des tailles, pointures ou couleurs ?", "Do your items come in sizes or colours?", OUI_NON),
    metier("mode", "mod_reseaux", "Vendez-vous aussi sur WhatsApp, Facebook, Instagram ou TikTok ?", "Do you also sell on WhatsApp, Facebook, Instagram or TikTok?", OUI_NON),
    metier("mode", "mod_retours", "Acceptez-vous les retours ou les échanges ?", "Do you accept returns or exchanges?", OUI_NON),
  ],
  electronique: [
    metier("electronique", "ele_serie", "Notez-vous les numéros de série ou les IMEI ?", "Do you record serial numbers or IMEIs?", JE_VOUDRAIS),
    metier("electronique", "ele_garantie", "Donnez-vous une garantie ?", "Do you give a warranty?", OUI_NON),
    metier("electronique", "ele_reparations", "Faites-vous des réparations ?", "Do you do repairs?", OUI_NON),
  ],
  quincaillerie: [
    metier("quincaillerie", "qui_unites", "Vendez-vous au mètre, au kilo ou au sac ?", "Do you sell by the metre, kilo or bag?", OUI_NON),
    metier("quincaillerie", "qui_devis", "Faites-vous des devis et des factures pour des entreprises ?", "Do you make quotes and invoices for companies?", OUI_NON),
    metier("quincaillerie", "qui_pieces", "Vendez-vous des pièces auto ou moto ?", "Do you sell car or motorbike parts?", OUI_NON),
  ],
  librairie: [
    metier("librairie", "lib_rentree", "La rentrée scolaire est-elle votre grosse période ?", "Is back-to-school your busiest time?", OUI_NON),
    metier("librairie", "lib_listes", "Préparez-vous des listes de fournitures pour les écoles ?", "Do you prepare school supply lists?", OUI_NON),
    metier("librairie", "lib_services", "Vendez-vous des services (photocopie, impression, reliure) ?", "Do you sell services (photocopying, printing, binding)?", OUI_NON),
  ],
  services: [
    metier("services", "ser_activite", "Votre activité, en quelques mots ?", "Your business, in a few words?"),
    metier("services", "ser_vend", "Que vendez-vous surtout ?", "What do you mostly sell?",
      [opt("Des services", "Services"), opt("Des produits", "Products"), opt("Les deux", "Both")]),
    metier("services", "ser_rdv", "Travaillez-vous sur rendez-vous ou sur réservation ?", "Do you work by appointment or booking?", OUI_NON),
  ],
};

const Q: Record<string, Question> = {
  nom: { id: "nom", q: t("Votre nom et prénom ?", "Your full name?"), label: "Nom et prénom", section: VOUS, kind: "text", max: 80,
    check: (v) => v.length >= 2 && /\p{L}/u.test(v), bad: t("Écrivez votre nom et prénom.", "Please write your full name.") },
  boutique: { id: "boutique", q: t("Le nom de votre boutique ?", "The name of your shop?"), label: "Nom de la boutique", section: BOUTIQUE,
    kind: "text", max: 80, check: (v) => v.length >= 2, bad: t("Écrivez le nom de la boutique.", "Please write the shop's name.") },
  pays: { id: "pays", q: t("Dans quel pays est la boutique ?", "Which country is the shop in?"), label: "Pays", section: BOUTIQUE,
    kind: "text", max: 60, check: (v) => v.length >= 2 && /\p{L}/u.test(v), bad: t("Écrivez le nom du pays.", "Please write the country.") },
  ville: { id: "ville", q: t("Votre ville et votre quartier ? (exemple : Bamako, Kalaban Coura)", "Your city and district? (for example: Bamako, Kalaban Coura)"),
    label: "Ville", section: BOUTIQUE, kind: "text", max: 120, check: (v) => v.length >= 2 && /\p{L}/u.test(v),
    bad: t("Écrivez au moins la ville.", "Please write at least the city.") },
  type: { id: "type", q: t("Votre type de commerce ?", "Your type of business?"), label: "Type de commerce", section: BOUTIQUE, kind: "choice", opts: TYPES },
  articles: { id: "articles", q: t("Nombre d'articles différents en vente (environ) ?", "Number of different items for sale (about)?"),
    label: "Nombre d'articles différents en vente (environ)", section: FONCTIONNEMENT, kind: "choice",
    opts: [opt("Moins de 100", "Under 100"), opt("100 à 500", "100 to 500"), opt("500 à 2 000", "500 to 2,000"), opt("Plus de 2 000", "Over 2,000")],
    fromNumber: (n) => (n < 100 ? 0 : n <= 500 ? 1 : n <= 2000 ? 2 : 3) },
  appareils: { id: "appareils", q: t("Quels appareils avez-vous pour la boutique ?", "Which devices do you have for the shop?"),
    label: "Appareils disponibles", section: FONCTIONNEMENT, kind: "choice", opts: [
      opt("Ordinateur Windows", "Windows computer"), opt("Tablette Android", "Android tablet"), opt("Téléphone Android", "Android phone"),
      opt("Ordinateur et téléphone", "Computer and phone"), opt("Tablette et téléphone", "Tablet and phone"),
      opt("iPhone ou Mac", "iPhone or Mac"), opt("Rien pour l'instant", "Nothing yet")] },
  internet: { id: "internet", q: t("Avez-vous Internet à la boutique (Wi-Fi ou 4G) ?", "Do you have Internet at the shop (Wi-Fi or 4G)?"),
    label: "Internet dans la boutique", section: FONCTIONNEMENT, kind: "choice",
    opts: [opt("Oui", "Yes"), opt("Parfois", "Sometimes"), opt("Non", "No")] },
  vendeurs: { id: "vendeurs", q: t("Combien de personnes utiliseront le logiciel ?", "How many people will use the software?"),
    label: "Personnes qui utiliseront le logiciel", section: FONCTIONNEMENT, kind: "choice",
    opts: [opt("1", "1"), opt("2 ou 3", "2 or 3"), opt("4 ou plus", "4 or more")],
    fromNumber: (n) => (n <= 1 ? 0 : n <= 3 ? 1 : 2) },
  paiements: { id: "paiements", q: t("Comment vos clients paient-ils ?", "How do your customers pay?"),
    label: "Comment vos clients paient-ils ?", section: FONCTIONNEMENT, kind: "choice", opts: [
      opt("Espèces seulement", "Cash only"), opt("Espèces et Orange Money", "Cash and Orange Money"),
      opt("Aussi Wave ou Moov", "Also Wave or Moov", "Espèces, Orange Money, Wave ou Moov"),
      opt("Mobile money et carte", "Mobile money and card", "Espèces, mobile money et carte bancaire"), opt("Autre", "Other")] },
  credit: { id: "credit", q: t("Vendez-vous à crédit (carnet de dettes) ?", "Do you sell on credit (debt book)?"),
    label: "Vendez-vous à crédit (carnet de dettes) ?", section: FONCTIONNEMENT, kind: "choice", opts: FREQ },
  besoin: { id: "besoin", q: t("Qu'est-ce qui vous aiderait le plus ?", "What would help you most?"),
    label: "Ce qui vous aiderait le plus", section: FONCTIONNEMENT, kind: "choice", opts: [
      opt("Caisse rapide, tickets", "Fast till, receipts"), opt("Stock et ruptures", "Stock, running out"),
      opt("Vols et pertes", "Theft and losses"), opt("Dettes des clients", "Customer debts"),
      opt("Plusieurs caisses", "Several tills"), opt("Suivre de chez moi", "Follow from home", "Suivre la boutique depuis chez moi"),
      opt("Bénéfices, rapports", "Profits, reports"), opt("Fidélité des clients", "Customer loyalty"), opt("Autre", "Other")] },
  demarrage: { id: "demarrage", q: t("Comment voulez-vous commencer ?", "How would you like to start?"), label: "Comment voulez-vous commencer ?",
    section: ESSAI, kind: "choice", opts: [
      opt("Seul(e) avec guide", "Myself with guide", "J'installe seul(e) avec le guide"),
      opt("Aide à distance", "Remote help", "Eden Dev m'aide par WhatsApp ou appel vidéo"),
      opt("Visite d'Eden Dev", "Eden Dev visit", "Eden Dev vient dans la boutique")] },
  email: { id: "email", q: t("Votre adresse e-mail ? Elle sert à créer le compte de la boutique. Écrivez NON si vous n'en avez pas.",
      "Your e-mail address? It is used to create the shop account. Write NO if you don't have one."),
    label: "Adresse e-mail", section: VOUS, kind: "text", max: 120, optional: true,
    check: (v) => EMAIL_RE.test(v), bad: t("Cette adresse e-mail est incomplète. Écrivez-la de nouveau, ou NON.", "This e-mail address is incomplete. Write it again, or NO.") },
};

const typeOf = (a: Record<string, string>) => TYPES.find((x) => x.fr === a.type);

/** Questions dans l'ordre, selon les réponses déjà données (type de commerce) et le numéro (pays). */
export function plan(answers: Record<string, string>, phone: string): Question[] {
  const ty = typeOf(answers);
  return [
    Q.nom, Q.boutique, ...(phone.startsWith("223") ? [] : [Q.pays]), Q.ville, Q.type,
    ...(ty ? METIERS[ty.bloc] : []),
    Q.articles, Q.appareils, Q.internet, Q.vendeurs, Q.paiements, Q.credit, Q.besoin, Q.demarrage, Q.email,
  ];
}

// ───────────────────────────── Textes ─────────────────────────────

const TX = {
  intro: t(
    "Bonjour 👋 Merci de vouloir essayer GestiMarket, le logiciel de caisse et de stock d'Eden Dev !\n\n" +
      "Je vous pose une quinzaine de questions courtes (4 minutes) pour préparer votre *essai gratuit de 14 jours*. Touchez les boutons ou écrivez.\n" +
      "À tout moment : *RETOUR* pour la question précédente, *STOP* pour arrêter.\n\n" +
      "Vos réponses servent seulement à préparer votre essai : https://gestimarket.shop/confidentialite/\n" +
      "English? Write TRIAL.",
    "Hello 👋 Thank you for wanting to try GestiMarket, Eden Dev's till and stock software!\n\n" +
      "I will ask you about 15 short questions (4 minutes) to prepare your *free 14-day trial*. Tap the buttons or type.\n" +
      "At any time: *BACK* for the previous question, *STOP* to stop.\n\n" +
      "Your answers are only used to prepare your trial: https://gestimarket.shop/en/privacy/\n" +
      "Français ? Écrivez ESSAI.",
  ),
  choisir: t("Choisir", "Choose"),
  pasCompris: t("Je n'ai pas compris. Touchez un des choix ci-dessous.", "I didn't understand. Please tap one of the choices below."),
  vocal: t("Je ne lis que les messages écrits. Touchez un choix ou écrivez votre réponse.", "I can only read written messages. Tap a choice or type your answer."),
  stop: t("D'accord, j'arrête. Vos réponses sont effacées. Écrivez ESSAI quand vous voulez recommencer.",
    "All right, I'll stop. Your answers are deleted. Write TRIAL whenever you want to start again."),
  reprise: t("Vous avez déjà commencé une demande d'essai. On reprend où vous en étiez ?", "You have already started a trial request. Shall we continue where you left off?"),
  reprendre: t("Reprendre", "Continue"),
  recommencer: t("Recommencer", "Start again"),
  rienAvant: t("C'est la première question.", "This is the first question."),
  resume: t("Voici votre demande :", "Here is your request:"),
  accord: t(
    "En touchant *J'accepte*, vous acceptez :\n" +
      "• les conditions de l'essai gratuit : https://gestimarket.shop/conditions-essai/\n" +
      "• les conditions d'utilisation et la politique de confidentialité de GestiMarket : https://gestimarket.shop/conditions/ et https://gestimarket.shop/confidentialite/\n" +
      "• qu'Eden Dev vous contacte par WhatsApp, par téléphone ou par e-mail au sujet de cet essai.\n" +
      "Votre nom tient lieu de signature.",
    "By tapping *I accept*, you accept:\n" +
      "• the free trial terms: https://gestimarket.shop/en/trial-terms/\n" +
      "• GestiMarket's terms of use and privacy policy: https://gestimarket.shop/en/terms/ and https://gestimarket.shop/en/privacy/\n" +
      "• that Eden Dev contacts you by WhatsApp, phone or e-mail about this trial.\n" +
      "Your name stands as your signature.",
  ),
  accepte: t("J'accepte", "I accept"),
  corriger: t("Corriger", "Correct"),
  plusTard: t("Plus tard", "Later"),
  plusTardOk: t("D'accord. Vos réponses sont gardées 7 jours : écrivez ESSAI pour reprendre.", "All right. Your answers are kept for 7 days: write TRIAL to continue."),
  quoiCorriger: t("Quelle réponse voulez-vous corriger ?", "Which answer would you like to correct?"),
  merci: t(
    "✅ Demande *{n}* reçue, merci !\n\nEden Dev vous écrit ici sous 1 jour ouvré pour préparer l'essai avec vous. Gardez ce numéro.\n\n" +
      "Vous pouvez déjà télécharger GestiMarket : https://gestimarket.shop/telecharger/",
    "✅ Request *{n}* received, thank you!\n\nEden Dev will write to you here within 1 working day to prepare the trial with you. Keep this number.\n\n" +
      "You can already download GestiMarket: https://gestimarket.shop/en/download/",
  ),
  refus: t("D'accord, merci de votre réponse. Nous ne vous enverrons plus ce questionnaire. Si vous changez d'avis, écrivez ESSAI.",
    "All right, thank you for your answer. We will not send you this questionnaire again. If you change your mind, write TRIAL."),
  limite: t("Vous avez déjà envoyé plusieurs demandes aujourd'hui. Eden Dev vous répond ici très vite.",
    "You have already sent several requests today. Eden Dev will answer you here very soon."),
  erreur: t("La demande n'a pas pu être enregistrée. Touchez de nouveau J'accepte, ou écrivez-nous ici : Eden Dev vous répond.",
    "The request could not be saved. Tap I accept again, or write to us here: Eden Dev will answer you."),
};

// Résumé : ces réponses, dans cet ordre.
const RESUME: [string, T][] = [
  ["nom", t("Nom", "Name")], ["boutique", t("Boutique", "Shop")], ["pays", t("Pays", "Country")], ["ville", t("Ville", "City")],
  ["type", t("Commerce", "Business")], ["appareils", t("Appareils", "Devices")], ["vendeurs", t("Utilisateurs", "Users")],
  ["demarrage", t("Démarrage", "Start")], ["email", t("E-mail", "E-mail")],
];
// « Corriger » : 10 lignes au plus.
const CORRIGEABLES = ["nom", "boutique", "ville", "type", "articles", "appareils", "vendeurs", "paiements", "demarrage", "email"];
const NOMS: Record<string, T> = {
  nom: t("Nom", "Name"), boutique: t("Nom de la boutique", "Shop name"), ville: t("Ville et quartier", "City and district"),
  type: t("Type de commerce", "Type of business"), articles: t("Nombre d'articles", "Number of items"), appareils: t("Appareils", "Devices"),
  vendeurs: t("Utilisateurs", "Users"), paiements: t("Paiements", "Payments"), demarrage: t("Démarrage", "Start"), email: t("E-mail", "E-mail"),
};

// ───────────────────────────── Mots ─────────────────────────────

/** Texte simplifié : minuscules, sans accents ni ponctuation. */
export function norm(s: string | undefined): string {
  return (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9@.' -]+/g, " ")
    .replace(/\s+/g, " ").trim();
}
const words = (s: string) => norm(s).replace(/[.']/g, " ").replace(/\s+/g, " ").trim();

const TRIGGERS_FR = ["essai", "essai gratuit", "essayer", "je veux essayer", "demande d essai", "demande essai", "essai gestimarket"];
const TRIGGERS_EN = ["trial", "free trial", "gestimarket trial", "i want to try", "trial request"];

/** Langue du mot de départ, ou null si le message ne démarre pas le robot (le message entier doit être le mot). */
export function trigger(text: string | undefined): Lang | null {
  const w = words(text ?? "");
  if (TRIGGERS_FR.includes(w)) return "fr";
  if (TRIGGERS_EN.includes(w)) return "en";
  return null;
}
const IGNORED = ["reaction", "system", "unsupported", "request_welcome", "ephemeral", "errors"];
const isStop = (w: string) => ["stop", "arret", "arreter", "annuler", "quitter", "cancel", "quit"].includes(w);
const isBack = (w: string) => ["retour", "back", "precedent", "previous"].includes(w);

// ───────────────────────────── Questionnaire envoyé par la Console ─────────────────────────────

/** Valeurs rendues par les boutons du modèle « gm_questionnaire_essai » (données par la base à gm-cartes). */
export const INVITE = { go: "essai:go", no: "essai:non" };

/**
 * Réponse à l'invitation. sure = bouton du modèle ; sinon, mot tapé : il ne compte que si la base trouve une
 * invitation qui attend encore sa réponse (« stop » ou « commencer » dans une autre conversation ne fait rien).
 */
export function inviteAnswer(button: { payload?: string; text?: string } | undefined, text?: string): { answer: "commence" | "refus"; sure: boolean } | null {
  if (button) {
    const w = words(button.text ?? "");
    if (button.payload === INVITE.go || w === "commencer") return { answer: "commence", sure: true };
    if (button.payload === INVITE.no || w === "non merci") return { answer: "refus", sure: true };
    return null; // autre modèle (« Recevoir ma commande »)
  }
  const w = words(text ?? "");
  if (w === "commencer") return { answer: "commence", sure: false };
  if (w === "non merci" || isStop(w)) return { answer: "refus", sure: false };
  return null;
}

/** Début du questionnaire, comme si le commerçant avait écrit ESSAI. */
export const startMessage = (id: string): Incoming => ({ id, type: "text", text: "ESSAI" });

export const refused = (): Out => ({ kind: "text", body: TX.refus.fr });

// ───────────────────────────── Messages ─────────────────────────────

function ask(s: Session, phone: string): Out[] {
  const p = plan(s.answers, phone);
  const i = p.findIndex((x) => !(x.id in s.answers));
  if (i < 0) return recap(s);
  const qq = p[i];
  const total = p.length + (typeOf(s.answers) ? 0 : 3); // chaque métier a 3 questions
  s.step = qq.id;
  s.pos = i + 1;
  s.total = total;
  const body = `(${i + 1}/${total}) ${qq.q[s.lang]}`;
  if (qq.kind === "text") return [{ kind: "text", body }];
  return [choices(body, qq.id, qq.opts!, s.lang)];
}

function choices(body: string, id: string, opts: Opt[], l: Lang): Out {
  if (opts.length <= 3) return { kind: "buttons", body, buttons: opts.map((o, k) => ({ id: `${id}:${k}`, title: o.title[l] })) };
  return {
    kind: "list", body, button: TX.choisir[l],
    rows: opts.map((o, k) => ({ id: `${id}:${k}`, title: o.title[l], ...(o.desc ? { description: o.desc[l] } : {}) })),
  };
}

function shown(s: Session, key: string): string {
  const v = s.answers[key] ?? "";
  if (key === "type") return typeOf(s.answers)?.title[s.lang] ?? v;
  if (key === "email" && !v) return s.lang === "fr" ? "aucune" : "none";
  if (key === "ville" && s.answers.quartier) return `${v}, ${s.answers.quartier}`;
  if (s.lang === "fr") return v;
  // Réponse en anglais pour le résumé (la fiche garde le français).
  for (const qq of [...Object.values(Q), ...Object.values(METIERS).flat()]) {
    if (qq.id !== key || !qq.opts) continue;
    const o = qq.opts.find((x) => x.fr === v);
    if (o) return o.title.en;
  }
  return v;
}

function recap(s: Session): Out[] {
  s.step = "recap";
  s.pos = s.total;
  const lines = RESUME.filter(([k]) => k in s.answers).map(([k, lab]) => `• ${lab[s.lang]} : ${shown(s, k)}`);
  return [
    { kind: "text", body: `${TX.resume[s.lang]}\n\n${lines.join("\n")}` },
    { kind: "buttons", body: TX.accord[s.lang], buttons: [
      { id: "recap:ok", title: TX.accepte[s.lang] }, { id: "recap:fix", title: TX.corriger[s.lang] }, { id: "recap:later", title: TX.plusTard[s.lang] }] },
  ];
}

const fixName = (s: Session, k: string) =>
  k === "ville" && "pays" in s.answers ? t("Pays et ville", "Country and city")[s.lang] : NOMS[k][s.lang];

function fixMenu(s: Session): Out[] {
  s.step = "corriger";
  return [{
    kind: "list", body: TX.quoiCorriger[s.lang], button: TX.choisir[s.lang],
    rows: CORRIGEABLES.filter((k) => k in s.answers).map((k) => ({ id: `fix:${k}`, title: fixName(s, k) })),
  }];
}

/** Choix touché ou tapé (titre, libellé ou numéro). */
function pick(qq: Question, m: Incoming, l: Lang): Opt | null {
  const opts = qq.opts ?? [];
  if (m.replyId) {
    const [id, k] = m.replyId.split(":");
    return id === qq.id ? opts[Number(k)] ?? null : null;
  }
  const w = words(m.text ?? "");
  if (!w) return null;
  const byTitle = opts.find((o) => [o.title[l], o.title.fr, o.title.en, o.fr].some((x) => words(x) === w));
  if (byTitle) return byTitle;
  const n = Number(w.replace(/\s/g, ""));
  if (!Number.isInteger(n) || n < 0) return null;
  if (qq.fromNumber) return opts[qq.fromNumber(n)] ?? null; // un nombre de personnes ou d'articles
  return n >= 1 && n <= opts.length ? opts[n - 1] : null; // numéro du choix
}

function store(s: Session, qq: Question, value: string) {
  if (qq.id === "type" && s.answers.type !== value) {
    // Nouveau type : les questions de l'ancien métier sont reposées.
    for (const k of Object.keys(s.answers)) if (Object.values(METIERS).flat().some((x) => x.id === k)) delete s.answers[k];
    s.history = s.history.filter((k) => k in s.answers);
  }
  s.answers[qq.id] = value;
  s.history = s.history.filter((k) => k !== qq.id).concat(qq.id);
}

function fresh(lang: Lang): Session {
  return { lang, answers: {}, history: [], step: "" };
}

// ───────────────────────────── Conversation ─────────────────────────────

/**
 * Un message du client. session = état gardé (null si aucune conversation en cours). Rend l'état à garder (null =
 * effacer) et les messages à envoyer. Sans conversation en cours, seul le mot de départ fait réagir le robot.
 */
export function handle(session: Session | null, m: Incoming, phone: string): Result {
  const start = m.type === "text" ? trigger(m.text) : null;

  if (!session) {
    if (!start) return { session: null, send: [] };
    const s = fresh(start);
    return { session: s, send: [{ kind: "text", body: TX.intro[s.lang] }, ...ask(s, phone)] };
  }

  const s: Session = structuredClone(session);
  if (start) {
    // Mot de départ pendant une conversation : changer de langue, ou proposer de reprendre.
    if (start !== s.lang && Object.keys(s.answers).length === 0) {
      s.lang = start;
      return { session: s, send: [{ kind: "text", body: TX.intro[s.lang] }, ...ask(s, phone)] };
    }
    s.lang = start;
    s.step = "reprise";
    return { session: s, send: [{ kind: "buttons", body: TX.reprise[s.lang], buttons: [
      { id: "reprise:go", title: TX.reprendre[s.lang] }, { id: "reprise:new", title: TX.recommencer[s.lang] }] }] };
  }

  if (IGNORED.includes(m.type)) return { session: session, send: [] }; // réaction, message système : rien à dire
  if (m.type !== "text" && m.type !== "interactive") {
    return { session: s, send: [{ kind: "text", body: TX.vocal[s.lang] }, ...again(s, phone)] };
  }

  const w = words(m.text ?? "");
  if (m.type === "text" && isStop(w)) return { session: null, send: [{ kind: "text", body: TX.stop[s.lang] }] };
  if (m.type === "text" && isBack(w) && s.step === "corriger") return { session: s, send: recap(s) };
  if (m.type === "text" && isBack(w)) {
    const last = s.history.pop();
    if (!last) return { session: s, send: [{ kind: "text", body: TX.rienAvant[s.lang] }, ...ask(s, phone)] };
    delete s.answers[last];
    if (last === "ville") delete s.answers.quartier;
    return { session: s, send: ask(s, phone) };
  }

  if (s.step === "reprise") {
    if (m.replyId === "reprise:new" || words(m.text ?? "") === words(TX.recommencer[s.lang])) {
      const n = fresh(s.lang);
      return { session: n, send: [{ kind: "text", body: TX.intro[n.lang] }, ...ask(n, phone)] };
    }
    return { session: s, send: ask(s, phone) };
  }

  if (s.step === "recap") {
    const id = m.replyId ?? (words(m.text ?? "") === words(TX.accepte[s.lang]) || ["oui", "yes", "j accepte", "i accept", "ok"].includes(w)
      ? "recap:ok" : words(m.text ?? "") === words(TX.corriger[s.lang]) ? "recap:fix" : words(m.text ?? "") === words(TX.plusTard[s.lang]) ? "recap:later" : "");
    if (id === "recap:ok") return { session: s, send: [], finish: demande(s) };
    if (id === "recap:fix") return { session: s, send: fixMenu(s) };
    if (id === "recap:later") return { session: s, send: [{ kind: "text", body: TX.plusTardOk[s.lang] }] };
    return { session: s, send: [{ kind: "text", body: TX.pasCompris[s.lang] }, ...recap(s)] };
  }

  if (s.step === "corriger") {
    const k = m.replyId?.startsWith("fix:") ? m.replyId.slice(4)
      : CORRIGEABLES.find((x) => x in s.answers && words(fixName(s, x)) === w) ?? "";
    if (!k || !(k in s.answers)) return { session: s, send: [{ kind: "text", body: TX.pasCompris[s.lang] }, ...fixMenu(s)] };
    const gone = k === "ville" ? ["ville", "quartier", "pays"] : [k];
    for (const x of gone) delete s.answers[x];
    s.history = s.history.filter((x) => !gone.includes(x));
    return { session: s, send: ask(s, phone) };
  }

  const qq = plan(s.answers, phone).find((x) => x.id === s.step);
  if (!qq) return { session: s, send: ask(s, phone) };

  if (qq.kind === "choice") {
    const o = pick(qq, m, s.lang);
    if (!o) return { session: s, send: [{ kind: "text", body: TX.pasCompris[s.lang] }, ...again(s, phone)] };
    store(s, qq, o.fr);
    return { session: s, send: ask(s, phone) };
  }

  // Question à écrire.
  if (m.type !== "text") return { session: s, send: again(s, phone) };
  let v = (m.text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, qq.max ?? 120);
  if (qq.optional && NON_RE.test(norm(v))) v = "";
  else if (qq.id === "email") v = v.toLowerCase();
  if (v && qq.check && !qq.check(v)) {
    return { session: s, send: [{ kind: "text", body: (qq.bad ?? TX.pasCompris)[s.lang] }, ...again(s, phone)] };
  }
  if (!v && !qq.optional) return { session: s, send: again(s, phone) };
  if (qq.id === "ville") {
    const [ville, ...reste] = v.split(/[,–-]/);
    store(s, qq, ville.trim() || v);
    s.answers.quartier = reste.join(",").trim();
  } else store(s, qq, v);
  return { session: s, send: ask(s, phone) };
}

/** La question en cours, de nouveau (après un message pas compris). */
function again(s: Session, phone: string): Out[] {
  if (s.step === "recap") return recap(s);
  if (s.step === "corriger") return fixMenu(s);
  return ask(s, phone);
}

/** Messages après l'enregistrement de la demande (numéro reçu) ou son refus. */
export function finished(lang: Lang, r: { numero?: string; error?: string }): Out[] {
  if (r.numero) return [{ kind: "text", body: TX.merci[lang].replace("{n}", r.numero) }];
  if (r.error === "limite" || r.error === "plein") return [{ kind: "text", body: TX.limite[lang] }];
  return [{ kind: "text", body: TX.erreur[lang] }];
}

// ───────────────────────────── Demande ─────────────────────────────

function demande(s: Session): Demande {
  const a = s.answers;
  const ty = typeOf(a);
  const sections = new Map<string, { q: string; r: string }[]>();
  const add = (titre: string, q: string, r: string) => {
    if (!r) return;
    if (!sections.has(titre)) sections.set(titre, []);
    sections.get(titre)!.push({ q, r });
  };
  add(VOUS, "Nom et prénom", a.nom);
  add(VOUS, "Adresse e-mail", a.email);
  add(VOUS, "Langue de la conversation", s.lang === "fr" ? "Français" : "Anglais");
  add(BOUTIQUE, "Nom de la boutique", a.boutique);
  add(BOUTIQUE, "Pays", a.pays ?? "Mali");
  add(BOUTIQUE, "Ville", a.ville);
  add(BOUTIQUE, "Quartier et repère", a.quartier);
  add(BOUTIQUE, "Type de commerce", ty ? `${ty.fr}${a.ser_activite ? ` : ${a.ser_activite}` : ""}` : a.type);
  if (ty) for (const qq of METIERS[ty.bloc]) add(qq.section, qq.label, a[qq.id]);
  for (const k of ["articles", "appareils", "internet", "vendeurs", "paiements", "credit", "besoin"]) add(FONCTIONNEMENT, Q[k].label, a[k]);
  add(ESSAI, Q.demarrage.label, a.demarrage);
  add(ESSAI, "Demande faite", "Par WhatsApp");
  return {
    langue: s.lang,
    nom: a.nom,
    boutique: a.boutique,
    pays: a.pays ?? "Mali",
    ville: a.ville,
    quartier: a.quartier ?? "",
    email: a.email ?? "",
    types: [ty ? ty.fr : a.type],
    demarrage: a.demarrage ?? "",
    fiche: [...sections].map(([titre, lignes]) => ({ titre, lignes })),
  };
}
