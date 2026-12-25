import { tl } from "./i18n";
/** Textes d'aide affichés par les boutons « ? » (écrans et actions). */

export interface PageHelp {
  title: string;
  purpose: string;
  steps: string[];
  tips?: string[];
}

export const PAGE_HELP: Record<string, PageHelp> = {
  dashboard: {
    title: tl("Tableau de bord"),
    purpose: tl("Vue d'ensemble de l'activité du jour et du mois : chiffre d'affaires, marge, alertes de stock et de péremption, créances clients et encaissements par moyen de paiement."),
    steps: [
      tl("Consultez chaque matin les alertes : produits en rupture, sous le seuil ou bientôt périmés."),
      tl("Comparez le chiffre d'affaires du jour à celui de la veille (flèche verte ou rouge)."),
      tl("Cliquez sur « Voir tout » ou « Gérer le stock » pour agir directement."),
    ],
    tips: [
      tl("Les chiffres se mettent à jour automatiquement toutes les minutes ; « Actualiser » force la mise à jour."),
      tl("« Envoyer le bilan » (administrateur) prépare le résumé de la journée dans WhatsApp : ventes, retours, marge, encaissements, ruptures."),
    ],
  },
  pos: {
    title: tl("Caisse"),
    purpose: tl("Encaisser les clients rapidement : scan des articles, remises, client, paiement (espèces, Orange Money / Sarali, carte, crédit) et ticket."),
    steps: [
      tl("Ouvrez la caisse en début de journée en déclarant le fond de caisse."),
      tl("Scannez les articles avec la douchette, avec la caméra du téléphone / de la tablette (bouton appareil photo), ou touchez les vignettes. Tapez « 3*code » pour en ajouter 3 d'un coup."),
      tl("F4 : associer un client (obligatoire pour une vente à crédit)."),
      tl("F9 : encaisser. Choisissez le moyen de paiement ; « Paiement partiel » permet de combiner plusieurs moyens."),
      tl("Imprimez le ticket ou envoyez-le par WhatsApp, puis « Nouvelle vente »."),
    ],
    tips: [
      tl("F2 : revenir à la recherche · F8 : tickets en attente · Ctrl+K : où se trouve un produit ?"),
      tl("Retirer un article, diminuer une quantité, vider le ticket ou faire une remise demande un code PIN (réglable dans Paramètres → Sécurité)."),
      tl("Le pavé numérique de l'encaissement permet de tout faire au doigt sur un écran tactile."),
      tl("Le bouton « Écran client » affiche le panier et le total sur un 2ᵉ écran tourné vers le client."),
      tl("Touchez une ligne du ticket pour modifier la quantité (décimales pour les produits au kg) ou faire une remise."),
      tl("Article pas encore enregistré ou code-barres inconnu : bouton « Article libre » (icône paquet +) ; tapez son nom et son prix. Le gestionnaire crée sa fiche plus tard dans Produits → À enregistrer."),
    ],
  },
  finder: {
    title: tl("Localiser un produit"),
    purpose: tl("Retrouver immédiatement où se trouve un produit : le meuble clignote sur le plan de la boutique, la vue de face montre l'étage et la case."),
    steps: [
      tl("Tapez le nom, la catégorie, ou scannez le code-barres."),
      tl("Lisez le meuble, l'étage et la case en grand ; le meuble clignote sur le plan. Ses autres emplacements (réserve, frigo) sont listés."),
      tl("Vue 3D : l'article sort du rayon et tourne devant vous, avec son prix et son stock ; « Remettre en rayon » (✕) le range."),
    ],
    tips: [
      tl("Disponible depuis n'importe quel écran avec Ctrl+K, même pour les caissiers."),
      tl("Scannez l'étiquette d'une case pour voir son contenu."),
      tl("« Je suis ici » (vue 3D) : touchez le sol à l'endroit où vous êtes ; le chemin et la visite partent de là."),
    ],
  },

  sales: {
    title: tl("Historique des ventes"),
    purpose: tl("Retrouver une vente, la consulter, réimprimer son ticket ou l'annuler (gérant)."),
    steps: [tl("Choisissez la période."), tl("Cherchez par n° de ticket, nom de client, ID de transaction Orange Money ou téléphone."), tl("Double-cliquez sur une vente pour le détail.")],
    tips: [tl("« Envoyer par WhatsApp », dans le détail d'une vente, prépare le ticket pour le client, sans papier."), tl("Un caissier ne voit que ses propres ventes."), tl("L'annulation remet les articles en stock et annule la dette du client ; le motif est obligatoire et tracé.")],
  },
  cash: {
    title: tl("Sessions de caisse"),
    purpose: tl("Contrôler l'argent du tiroir : fond de caisse, entrées et sorties d'espèces, clôture avec comptage et calcul de l'écart. Chacun a sa propre caisse, le patron aussi ; l'administrateur peut clôturer la caisse d'une personne absente."),
    steps: [
      tl("Ouvrir : déclarez les espèces présentes dans le tiroir."),
      tl("Pendant la journée : enregistrez chaque sortie (dépense, fournisseur, banque, retrait du propriétaire) ou entrée (appoint de monnaie)."),
      tl("Clôturer : comptez les billets et pièces ; le logiciel calcule l'excédent ou le manquant."),
    ],
    tips: [
      tl("Les paiements Orange Money et carte n'entrent pas dans le tiroir : ils sont détaillés à part."),
      tl("Rapport X : les chiffres de la caisse en cours, sans la fermer. Rapport Z : imprimé et figé à chaque clôture, numéroté, impossible à modifier."),
      tl("Le bouton WhatsApp d'un rapport Z prépare le bilan de la caisse pour la propriétaire, sans la marge."),
    ],
  },
  returns: {
    title: tl("Retours & avoirs"),
    purpose: tl("Reprendre tout ou partie d'une vente : l'article revient en rayon ou part en perte s'il est abîmé, et le client est remboursé en espèces, par le moyen de paiement de la vente, ou en avoir."),
    steps: [
      tl("Caisse ouverte, ouvrez la vente (Historique des ventes) et choisissez « Retour d'articles »."),
      tl("Elle indique les quantités rendues, l'état de chaque article et le motif."),
      tl("Un gestionnaire ou l'administrateur valide avec son code PIN ; le ticket de retour (et le bon d'avoir) s'impriment."),
    ],
    tips: [
      tl("Retour possible pendant 7 jours après la vente, avoir valable 90 jours : réglable dans Paramètres → Ventes & ticket."),
      tl("L'avoir se scanne en caisse comme moyen de paiement, en une ou plusieurs fois ; il n'est pas remboursé en espèces."),
      tl("Une vente à crédit est reprise sur la dette du client. Une vente qui a eu un retour ne peut plus être annulée."),
    ],
  },
  promotions: {
    title: tl("Promotions"),
    purpose: tl("Baisser un prix pour une période : remise en pourcentage sur un article ou une catégorie entière, ou prix promo sur un article."),
    steps: [
      tl("Nommez la promotion et choisissez l'article ou la catégorie."),
      tl("Indiquez la remise (%) ou le prix promo, puis le premier et le dernier jour."),
      tl("En caisse, le prix baisse tout seul ; le ticket montre l'ancien prix et l'économie."),
    ],
    tips: [tl("Le prix le plus bas l'emporte : prix normal, prix de gros ou promotion."), tl("Une promotion désactivée reste dans la liste pour la reprendre plus tard.")],
  },
  customers: {
    title: tl("Clients"),
    purpose: tl("Suivre les clients réguliers : achats, dettes (crédit), règlements et points de fidélité."),
    steps: [tl("Créez le client (nom, téléphone)."), tl("Un gérant fixe son plafond de crédit (0 = crédit interdit)."), tl("Encaissez ses règlements avec le bouton « main avec pièces ».")],
    tips: [
      tl("Le relevé de compte liste tous les achats et règlements."),
      tl("Dette à réclamer : « Rappeler la dette par WhatsApp » (gestionnaire, administrateur) prépare un message poli ; la date du dernier rappel reste affichée."),
    ],
  },
  orders: {
    title: tl("Commandes à l'avance"),
    purpose: tl("Noter une commande à retirer plus tard (gâteau, plateau traiteur, repas de fête) : client, date et heure de retrait, modèle, acompte. Le jour venu, la caisse la retire et encaisse le reste."),
    steps: [
      tl("« Nouvelle commande » : choisissez le client, la date et l'heure de retrait, puis les produits ou un article sur mesure avec son prix. Ajoutez la description, une photo du modèle et l'acompte reçu."),
      tl("En caisse, le bouton « Mettre en commande » (calendrier, à côté de « Attente ») transforme le panier en commande."),
      tl("Imprimez le bon pour le client et la fiche de préparation (sans les prix) pour le laboratoire ou la cuisine. Marquez la commande « Prête » quand elle est faite ; « Prévenir » ouvre WhatsApp avec un message prêt à envoyer."),
      tl("Au retrait, ouvrez « Commandes » en caisse, choisissez « Retrait » et encaissez le reste : la vente reprend les prix de la commande et l'acompte déjà payé."),
    ],
    tips: [
      tl("L'acompte entre dans la caisse et le rapport Z du jour où il est reçu ; il reste réservé à la commande et ne rembourse aucune dette."),
      tl("Le prix est figé à la commande : un changement de prix du produit avant le retrait ne la change pas."),
      tl("Commande annulée avec un acompte : il reste sur le compte du client (il le dépense en caisse), il lui est rendu, ou la boutique le garde. Rendre ou garder demande le PIN d'un gestionnaire."),
      tl("Le tableau de bord rappelle les commandes du jour, de demain et en retard ; en caisse, le bouton « Commandes » montre le nombre de commandes à retirer aujourd'hui ou en retard."),
    ],
  },
  products: {
    title: tl("Produits"),
    purpose: tl("Gérer le catalogue : code-barres obligatoire, photos, catégories, marque, référence, prix, conditionnements (carton, sac…), stock, emplacement et péremption."),
    steps: [
      tl("Créez d'abord vos catégories (bouton « Catégories ») ou chargez le catalogue prédéfini."),
      tl("Créez les produits ou importez votre fichier Excel (« Importer »). Chaque produit a un code-barres : scannez l'emballage ou gardez le code interne proposé."),
      tl("Conditionnements : ajoutez « Carton de 12 » ou « Sac de 50 kg » avec leur propre code-barres et prix ; la caisse décompte le stock automatiquement."),
      tl("Cochez des produits pour imprimer leurs étiquettes ou les ranger en une fois dans un emplacement."),
      tl("Avec une photo, la fiche montre l'article en 3D, tel qu'il paraîtra dans les rayons. « Préparer la 3D » passe tous les produits en revue : bonnes photos, photos à reprendre, produits sans photo."),
    ],
    tips: [
      tl("Le stock ne se modifie pas ici : utilisez « Achats / réceptions » ou « Stock & inventaire » pour garder la traçabilité."),
      tl("« À enregistrer » (en haut) : articles vendus en caisse sans fiche. « Créer la fiche » la pré-remplit avec le nom, le dernier prix et le code-barres scanné."),
    ],
  },
  locations: {
    title: tl("Plan de la boutique"),
    purpose:
      tl("Dessiner la boutique comme un plan d'architecte (pièces, murs, portes, rayons, frigos, congélateurs, vitrines, réserve…) et y ranger les produits : il suffit ensuite de regarder le plan pour trouver un produit."),
    steps: [
      tl("« Créer ma boutique » : donnez la longueur, la largeur et la hauteur de la salle et le côté de l'entrée ; GestiMarket propose un plan selon vos activités (murs, caisse, frigos, allées, réserve). Rien n'est enregistré avant « Garder ce plan »."),
      tl("Boutique à plusieurs activités (ex. supérette + quincaillerie) : la salle est partagée en rayons (60/40 ou 50/25/25), chacun avec ses meubles et son nom au sol."),
      tl("Trois vues : « Dessus » (plan précis et imprimable), « 3D » (tourner autour, zoomer) et « Visite » (marcher dans les allées)."),
      tl("« Modifier le plan » : prenez un meuble dans la palette et posez-le sur le plan (glisser, ou cliquer pour le poser au centre de la vue). Au doigt : touchez le meuble, puis l'endroit du plan ; sur téléphone, la palette s'ouvre par le bouton « Meubles »."),
      tl("Déplacez-le, agrandissez-le par son coin, tournez-le (R), donnez-lui un nom, un nombre d'étages et de cases. Son panneau règle aussi sa position (X, Y), son angle et son niveau."),
      tl("Restaurant, pâtisserie, bar : « Créer ma boutique » propose un format (à table, fast-food, salon de thé, maquis…), les couverts, une terrasse et la cuisine ou le laboratoire au fond. Les tables sont numérotées par leur code (T1, T2…) et le plan compte les couverts."),
      tl("Double-cliquez sur un meuble : vue de face. Glissez les produits dans les cases (poser), d'une case à l'autre (déplacer), ✕ pour les retirer (prendre)."),
      tl("Un produit peut avoir plusieurs emplacements (rayon, réserve, frigo) : ★ choisit l'emplacement principal."),
    ],
    tips: [
      tl("En 3D, un meuble déplacé s'aligne tout seul sur les murs et ses voisins ; s'il chevauche un autre meuble, il revient à sa place."),
      tl("« Répéter ×3 » crée une rangée de meubles identiques avec des allées de 1,30 m."),
      tl("En 3D, les rayons montrent vos vrais produits, à leur taille, avec leur prix ; ils se vident quand le stock baisse. Une case en rupture reste vide avec son étiquette."),
      tl("Une photo qui donne un bel article en 3D : l'article seul, de face, bien éclairé, sur un fond uni. « Préparer les produits » montre celles à reprendre."),
      tl("Trois qualités de 3D : « Réaliste », « Équilibrée » et « Simple ». Sur un appareil lent, GestiMarket descend tout seul d'une qualité ; si la 3D reste lente, il propose le plan vu de dessus."),
      tl("Ctrl+C puis Ctrl+V copie des meubles, aussi vers un autre niveau ; « Dupliquer le niveau » copie tout un étage avec ses meubles."),
      tl("Cochez « Entrée principale du niveau » sur une porte : le chemin de « Localiser un produit » part de là."),
      tl("Créez vos propres meubles (« Meuble personnalisé ») et choisissez leur dessin en 3D : vous n'êtes pas limité à la palette."),
      tl("Plusieurs niveaux : rez-de-chaussée, étage (on y arrive par un escalier), entrepôt…"),
      tl("« Dessin du bâtiment » (en modification) : importez la photo ou le PDF du plan de l'architecte ; il s'affiche sous le plan, se recale par une mesure connue, puis vous posez les meubles par-dessus."),
      tl("« Exporter » : photo (PNG) de la vue 3D ou du plan, ou PDF détaillé (plan coté, liste des meubles avec leurs dimensions, vue 3D, contenu des meubles en option)."),
      tl("Imprimez les étiquettes des cases (vue de face) : leur QR code se scanne dans « Localiser un produit »."),
    ],
  },

  stock: {
    title: tl("Stock & inventaire"),
    purpose: tl("Surveiller les niveaux de stock, les dates de péremption et l'historique de tous les mouvements."),
    steps: [tl("Onglet Alertes : produits à réapprovisionner."), tl("Onglet Péremption : produits à vendre en priorité ou à retirer."), tl("« Ajuster / inventorier » : saisir la quantité comptée, une perte ou un retour."), tl("« Inventaire guidé » : compter un meuble, un niveau, une catégorie ou toute la boutique, à plusieurs.")],
    tips: [tl("Chaque ajustement est tracé (qui, quand, pourquoi) dans les mouvements et le journal d'activité.")],
  },
  inventory: {
    title: tl("Inventaire guidé"),
    purpose: tl("Vérifier que le stock du logiciel correspond à ce qu'il y a vraiment en rayon : on compte meuble par meuble, GestiMarket montre les manquants et les surplus, un responsable valide."),
    steps: [
      tl("Un responsable touche « Nouvel inventaire » et choisit un meuble, un niveau, une catégorie ou toute la boutique."),
      tl("Chacun ouvre « Compter » sur son téléphone ou sur un poste, choisit un meuble, scanne ou touche chaque article, puis tape la quantité trouvée (cartons et unités ensemble)."),
      tl("« Écarts et validation » : recomptez les lignes douteuses, puis validez avec le code PIN d'un gestionnaire ou de l'administrateur. Le stock est corrigé tout de suite."),
    ],
    tips: [
      tl("La vente continue pendant l'inventaire. Si le stock d'un article bouge entre deux comptages, GestiMarket demande de le recompter."),
      tl("Le stock attendu n'est pas montré pendant le comptage : on écrit ce qu'on voit vraiment."),
      tl("Sans téléphone : « Feuille à imprimer » donne une page par meuble, à remplir au stylo puis à saisir."),
      tl("Un article oublié garde son stock. Il est listé à part, avec un bouton « Zéro » s'il n'y en a vraiment plus."),
    ],
  },
  purchases: {
    title: tl("Achats / réceptions"),
    purpose: tl("Enregistrer les livraisons des fournisseurs : le stock augmente et les coûts d'achat se mettent à jour."),
    steps: [
      tl("Choisissez le fournisseur."),
      tl("Scannez les produits reçus ; indiquez quantités, coûts, date de péremption."),
      tl("Dites si la marchandise est payée : en entier, en partie ou pas encore. Le reste s'ajoute à ce que vous devez au fournisseur."),
      tl("Validez la réception."),
    ],
    tips: [
      tl("Le coût d'achat est recalculé au coût moyen pondéré (CMUP) pour une marge juste."),
      tl("Produits abîmés ou erreur de saisie : ouvrez la réception puis « Rendre au fournisseur ». Le stock et la dette diminuent."),
      tl("Payé avec l'argent du tiroir ? Choisissez « Pas encore », puis enregistrez la sortie en caisse : « Paiement d'un fournisseur »."),
    ],
  },
  suppliers: {
    title: tl("Fournisseurs"),
    purpose: tl("Carnet d'adresses des fournisseurs, total des achats et ce que vous devez à chacun."),
    steps: [
      tl("Créez le fournisseur."),
      tl("Associez-le aux produits (fiche produit) et aux réceptions."),
      tl("Touchez son nom pour voir son compte : réceptions, paiements, reste à payer. « Payer » enregistre un paiement."),
    ],
    tips: [
      tl("Vous lui deviez déjà de l'argent avant ? « Dette de départ » dans son compte."),
      tl("Un paiement règle d'abord la dette la plus ancienne. Payé en trop, l'argent devient une avance pour la prochaine réception."),
      tl("Une dette avec une date apparaît sur le tableau de bord 7 jours avant, puis en rouge si elle est en retard."),
    ],
  },
  expenses: {
    title: tl("Dépenses"),
    purpose: tl("Tout ce que coûte la boutique en dehors des marchandises : loyer, salaires, électricité, transport, impôts… C'est ce qui permet de connaître le vrai bénéfice."),
    steps: [
      tl("« Nouvelle dépense » : choisissez le type, le montant, et avec quel argent c'est payé."),
      tl("Loyer payé 3 mois d'avance ? Tapez 3 dans « Pour combien de mois ? » : chaque mois ne compte que sa part."),
      tl("Cochez « Me le rappeler chaque mois » pour le loyer ou les salaires : GestiMarket vous les rappelle tant qu'ils ne sont pas enregistrés."),
    ],
    tips: [
      tl("Payé avec l'argent du tiroir : la personne en caisse l'enregistre avec « Entrée / sortie ». La dépense apparaît ici toute seule."),
      tl("Les salaires sont privés : seul l'administrateur les voit. Il choisit les types privés avec le bouton « Types »."),
      tl("Une erreur ? Annulez la dépense puis refaites-la : elle reste visible, barrée, avec le motif."),
      tl("N'enregistrez pas ici les achats de marchandises : ils passent par Achats / réceptions."),
    ],
  },
  profit: {
    title: tl("Bénéfice"),
    purpose: tl("Ce qu'il reste une fois tout payé : ventes, moins le coût des marchandises vendues, moins les pertes, moins les dépenses."),
    steps: [
      tl("Choisissez un mois ou une année."),
      tl("Lisez d'abord l'encadré orange : il dit ce qui manque pour que le chiffre soit juste."),
      tl("« Le calcul » montre chaque étape, du chiffre d'affaires au bénéfice net."),
    ],
    tips: [
      tl("Un produit sans prix d'achat fausse le bénéfice : complétez-le dans Produits."),
      tl("Payer un fournisseur, verser à la banque ou retirer de l'argent pour vous ne change pas le bénéfice."),
      tl("Ce chiffre aide à gérer la boutique. Il ne remplace pas la comptabilité demandée par les impôts."),
    ],
  },
  reports: {
    title: tl("Rapports"),
    purpose: tl("Analyser l'activité sur une période : ventes, marge, TVA, moyens de paiement, catégories, caissiers, meilleurs produits."),
    steps: [tl("Choisissez une période (boutons rapides ou dates)."), tl("Imprimez ou exportez vers Excel.")],
    tips: [
      tl("Les retours sont déduits le jour où l'article est rendu, comme dans le rapport Z : le chiffre d'affaires affiché est net."),
      tl("Par caissier, un retour est déduit chez la personne qui avait fait la vente. Un article rendu abîmé est une perte : son coût reste compté."),
    ],
  },
  payments: {
    title: tl("Paiements mobiles"),
    purpose: tl("Rapprocher les encaissements Orange Money / Sarali, mobile money et carte avec le relevé de votre opérateur."),
    steps: [tl("Choisissez la période et le moyen de paiement."), tl("Comparez chaque ID de transaction avec votre relevé Orange."), tl("Exportez la liste vers Excel si besoin.")],
    tips: [tl("Les lignes « ID manquant » sont à vérifier en priorité.")],
  },
  users: {
    title: tl("Personnel"),
    purpose: tl("Les postes de la boutique : chacun a un identifiant et un code PIN (pas de mot de passe, pas de compte en ligne ; seule la boutique a un compte chez Eden Dev)."),
    steps: [
      tl("Au départ : un administrateur, un gestionnaire et une caissière. Ajoutez-en avec « + Gestionnaire » et « + Caissière » : l'identifiant et le PIN sont proposés, imprimez la fiche d'accès."),
      tl("Caissier / caissière : vend (caisse, clients, ses ventes, sa session de caisse, son tableau de bord)."),
      tl("Gestionnaire : vend aussi, et s'occupe des produits (ajout, modification, suppression), catégories, plan de la boutique, stock, achats, fournisseurs."),
      tl("Administrateur : contrôle total — vente, tableau de bord, rapports, personnel, paramètres, annulations ; il valide les actions des autres avec son PIN."),
      tl("Pour chaque personne : nouveau code PIN (clé), code d'accès téléphone (téléphone), blocage (cadenas), ses actions (horloge), suppression (corbeille)."),
      tl("Accès depuis Internet : générez un code d'accès de 8 lettres et chiffres et transmettez-le ; sur son téléphone, la personne tape son identifiant, son PIN et ce code, une seule fois."),
    ],
    tips: [
      tl("Un patron ou un gestionnaire peut tenir la caisse. Avant de la laisser à quelqu'un, déconnectez-vous : votre compte montre vos chiffres et vos réglages."),
      tl("Chacun peut changer son propre PIN (menu Mon code PIN) ; l'administrateur en donne un nouveau en cas d'oubli."),
      tl("PIN administrateur oublié : lien sur l'écran de connexion, avec l'e-mail et le mot de passe du compte boutique."),
      tl("Un compte qui a travaillé reste dans l'historique après sa suppression ; bloquez-le plutôt s'il doit revenir."),
      tl("Au magasin, aucun téléphone n'a besoin d'être autorisé. Retirez un téléphone perdu dans la liste « Téléphones autorisés »."),
    ],
  },
  audit: {
    title: tl("Journal d'activité"),
    purpose: tl("Traçabilité des opérations sensibles : connexions, annulations, ajustements de stock, changements de prix et de paramètres."),
    steps: [tl("Filtrez par période ou recherchez un utilisateur, une action.")],
  },
  categories: {
    title: tl("Catégories"),
    purpose: tl("Organiser le catalogue en arbre sans limite de niveaux : Catégorie → Sous-catégorie → Famille → … (ex. Alimentation › Riz › Riz local)."),
    steps: [
      tl("« Charger le catalogue » : ajoutez en un clic les 32 catégories prédéfinies et leurs sous-catégories (sans doublon)."),
      tl("« + » sur une ligne : ajoute une sous-catégorie dedans. Le crayon : renommer, changer la couleur, la photo ou déplacer vers une autre catégorie."),
      tl("L'œil masque une catégorie (et sa descendance) en caisse sans la supprimer."),
      tl("Exportez / importez l'arborescence en Excel (CSV) : une ligne par chemin « Catégorie > Sous-catégorie > Famille »."),
    ],
    tips: [
      tl("Filtre « Vides » : catégories sans aucun produit (à remplir ou à masquer)."),
      tl("Supprimer une catégorie supprime ses sous-catégories ; les produits sont conservés, sans catégorie (filtre « Sans catégorie » dans Produits)."),
    ],
  },
  settings: {
    title: tl("Paramètres"),
    purpose: tl("Réglages du magasin, organisés en onglets : commerce, apparence (logo, nom, couleur), Orange Money, ventes et ticket, sécurité et codes PIN, réseau et écran client, sauvegarde."),
    steps: [
      tl("Choisissez un onglet, modifiez les champs, puis « Enregistrer les modifications » en haut : votre code PIN d'administrateur est demandé."),
      tl("Apparence : ajoutez votre logo, choisissez la couleur du thème et le style du menu. Sans choix, le thème par défaut est conservé."),
      tl("Le mode réseau s'enregistre séparément (bouton dédié) et redémarre l'application."),
    ],
  },
  poste: {
    title: tl("Poste & réseau"),
    purpose: tl("Voir et régler ce poste : son rôle (serveur, client, poste unique), sa liaison avec le serveur, l'écran client, et la liste de tous les appareils connectés."),
    steps: [
      tl("Sur le PC qui garde la base : mode « Poste serveur ». Les autres PC : « Poste client » avec le code du commerce (dans la boutique ou ailleurs, par Internet) ou l'adresse du serveur."),
      tl("Les tablettes et téléphones ouvrent l'adresse du serveur (ou scannent le QR code) : rien à installer."),
      tl("« Synchronisé » signifie que l'appareil travaille en direct sur la base du serveur : ventes et stock sont partagés instantanément."),
      tl("Écran client : ouvrez-le sur un 2ᵉ écran, ou affichez l'adresse indiquée sur une TV / tablette."),
    ],
    tips: [
      tl("Point d'accès d'un téléphone : connectez le serveur et tous les appareils au même point d'accès, puis utilisez l'adresse affichée."),
      tl("Donnez un nom différent à chaque poste, sinon les écrans clients se mélangent."),
    ],
  },
  my_dashboard: {
    title: tl("Mon tableau de bord"),
    purpose: tl("Les chiffres de VOTRE session de caisse : ventes, panier moyen, articles vendus, répartition espèces / Orange Money / carte, espèces attendues dans le tiroir."),
    steps: [
      tl("Consultez « Espèces attendues » avant de clôturer : c'est ce que le tiroir doit contenir."),
      tl("Les ventes par heure montrent les moments d'affluence."),
      tl("Les annulations de la session sont listées : elles sont faites par l'administrateur avec motif."),
    ],
    tips: [tl("Sans caisse ouverte, ce sont les chiffres de votre dernière session qui s'affichent."), tl("Les chiffres se mettent à jour automatiquement toutes les 30 secondes.")],
  },
  display: {
    title: tl("Écran client"),
    purpose: tl("Afficher au client ses articles, les prix, le total, le montant reçu et la monnaie, sur un 2ᵉ écran, un moniteur, une TV ou un projecteur."),
    steps: [
      tl("2ᵉ écran branché sur la caisse : Caisse → bouton « Écran client »."),
      tl("TV ou PC du réseau : ouvrez dans le navigateur l'adresse indiquée dans Paramètres → Écran client."),
    ],
  },
};

/** Aides courtes des boutons et champs importants. */
export const TIPS: Record<string, string> = {
  categories:
    tl("Arborescence sans limite : Catégorie (Alimentation) → Sous-catégorie (Riz) → Famille (Riz local)… Filtrer sur une catégorie affiche les produits de toute sa descendance."),
  sku: tl("Code article interne de votre magasin (ex. RIZ-001). Il complète le code-barres et se cherche partout."),
  shape3d:
    tl("L'article tel qu'il paraîtra dans les rayons en 3D. GestiMarket devine sa forme et sa taille avec la photo, le nom et la catégorie ; corrigez-les seulement si besoin. Une bonne photo : l'article seul, de face, bien éclairé, sur un fond uni."),
  packagings:
    tl("Le même produit vendu en plusieurs formats : « Carton de 12 » contient 12 bouteilles. Scanner le code du carton ajoute 1 carton au ticket et retire 12 bouteilles du stock."),
  variants:
    tl("Une robe en 3 couleurs et 5 tailles : chaque combinaison (Rouge, M…) a son stock, et au besoin son code-barres et son prix. En caisse, toucher le produit demande la couleur et la taille ; scanner le code d'une combinaison l'ajoute directement. Le stock du produit est le total."),
  business_type:
    tl("Le logiciel s'adapte à votre commerce : catégories proposées, fonctions affichées (péremption, marques, conditionnements, quantités décimales, services) et plan de départ. Une boutique peut combiner jusqu'à 3 activités : la première touchée est la principale. Vous pouvez changer à tout moment."),
  camera_scan:
    tl("Utilise la caméra du téléphone, de la tablette ou la webcam. Vidéo en direct sur l'adresse https (port 7879) ; sinon prenez le code en photo."),
  mobile_app:
    tl("L'application GestiMarket du téléphone retrouve ce PC serveur grâce au service d'Eden Dev : la propriétaire avec son compte, le personnel avec le code du commerce. Sur le Wi-Fi de la boutique, le téléphone passe par le réseau local ; ailleurs, par l'accès depuis Internet (formules PRO et BUSINESS)."),
  other_tills:
    tl("Les tickets en cours des autres caisses, en direct. « Suivre » affiche les articles au fur et à mesure ; « Reprendre ce client » transfère son ticket sur votre caisse pour l'encaisser sans tout ressaisir (panne, problème de paiement, file d'attente)."),
  code_entry:
    tl("Code-barres illisible ? Tapez les chiffres sous le code-barres puis Entrée. « 3*code » ajoute 3 articles d'un coup."),
  hold: tl("Met le ticket de côté (client parti chercher un article) pour servir le client suivant. Reprenez-le avec « En attente » ou F8."),
  partial:
    tl("Combine plusieurs moyens de paiement : saisissez la première partie (ex. 5 000 en Orange Money), cliquez « Paiement partiel », puis complétez (ex. le reste en espèces)."),
  om_reference:
    tl("Après paiement, le client reçoit un SMS de confirmation avec un ID de transaction. Saisissez-le ou scannez-le : il prouve le paiement, ne peut pas être réutilisé et sert au rapprochement."),
  om_qr:
    tl("Photographiez l'autocollant QR code marchand fourni par Orange et ajoutez la photo ici : il s'affiche en caisse et sur l'écran client pour que le client paie en scannant."),
  generate_blocs:
    tl("Pose en une fois plusieurs gondoles sur le plan. Exemple : rayons A à C, étages 1 à 5, cases 1 à 6 = 3 rayons de 30 cases."),
  import: tl("Importez votre catalogue depuis Excel (CSV). Téléchargez le modèle pour connaître les colonnes : catégorie, sous-catégorie, bloc, étage, rangée…"),
  labels: tl("Imprime des étiquettes code-barres ou QR code (planche A4) ou des étiquettes de rayon (prix + emplacement) pour les produits cochés."),
  inventory_count: tl("Scannez l'article (douchette ou caméra) ou tapez son nom. Un article scanné ailleurs qu'à sa place s'ouvre quand même, avec l'endroit prévu par le plan. « Ajouter » additionne à ce qui est déjà compté, « Recompter » le remplace."),
  whatsapp_messages: tl("GestiMarket écrit le message et ouvre WhatsApp ; c'est vous qui appuyez sur Envoyer. Le message part du WhatsApp de cet appareil, sans frais de GestiMarket."),
  cash_close: tl("Comptez les espèces du tiroir et saisissez le total : le logiciel compare au montant attendu et enregistre l'écart."),
  cash_movement: tl("Enregistrez toute sortie d'espèces (dépense, fournisseur, banque, retrait du propriétaire) ou entrée (appoint de monnaie) pour que la caisse reste juste."),
  credit_limit: tl("Montant maximum de dette autorisé pour ce client. 0 = vente à crédit interdite. Seul un gérant peut le modifier."),
  cmup: tl("Coût moyen unitaire pondéré : le nouveau coût d'achat tient compte de l'ancien stock et du prix du nouveau lot."),
  expiry: tl("Date de péremption du lot le plus proche. Une alerte apparaît au tableau de bord quand elle approche."),
  network:
    tl("Poste unique : tout sur ce PC. Serveur : ce PC garde la base et la partage aux autres caisses (Wi-Fi ou câble). Client : ce PC utilise la base du serveur."),
  customer_display:
    tl("Ouvre une fenêtre plein écran sur le 2ᵉ écran (tourné vers le client) : articles, prix, total, montant reçu et monnaie à rendre."),
  backup_password: tl("Mot de passe des sauvegardes : chaque copie (automatique ou envoyée ailleurs) est chiffrée. Pour la restaurer sur un autre appareil, il faut ce mot de passe. Notez-le sur papier : sans lui, la copie est perdue."),
  backup_restore: tl("Restaurer : choisissez le fichier de sauvegarde (clé USB, Google Drive, WhatsApp, carte SD) ou une copie de cet appareil. Son contenu est montré avant. Les données actuelles sont copiées dans le dossier des sauvegardes, puis remplacées. Chacun se reconnecte avec les codes PIN de la sauvegarde."),
  auto_backup: tl("Une copie de la base est faite chaque jour dans ce dossier. Choisissez une clé USB, un disque externe ou un dossier synchronisé (Drive, OneDrive)."),
  allow_negative: tl("Si coché, on peut vendre un produit même si le stock indique 0 (stock mal saisi). Déconseillé : le stock devient faux."),
  require_session: tl("Oblige chaque caissier à ouvrir sa caisse (fond de caisse) avant de vendre : indispensable pour contrôler les espèces."),
  loyalty: tl("Anciens points : 1 point par tranche dépensée. Le programme client fidèle (étoiles et bonus) les remplace : convertissez les points en bonus."),
  loyalty_program: tl("Le client gagne des étoiles (0 à 5) avec ses achats des 12 derniers mois, et un bonus de 0,5 % à 1 % de chaque achat payé, selon ses étoiles. Le bonus paie tout ou partie d'un achat en caisse. Formules PRO et BUSINESS."),
  customer_account: tl("Solde du compte du client : en rouge, sa dette ; en vert, les fonds qu'il a déposés. Un versement rembourse d'abord la dette, puis ajoute des fonds, dépensés en caisse avec « Compte client »."),
  barcode: tl("Obligatoire : la caisse retrouve le produit en scannant ou en tapant ce code. Pas de code sur l'emballage (vrac, fait maison) ? Gardez le code interne proposé, puis imprimez son étiquette (code-barres ou QR code)."),
  bulk_location: tl("Range tous les produits cochés dans la case choisie (emplacement principal)."),
  plan: tl("Vue de dessus de la boutique, à l'échelle (un carreau = 1 mètre) ; le chiffre sur un meuble indique le nombre de produits rangés."),
  cancel_sale: tl("Annule la vente : les articles reviennent en stock et la dette éventuelle du client est retirée. Motif obligatoire, action tracée."),
  wholesale: tl("Prix pour les revendeurs : il s'applique en caisse à partir de la quantité indiquée (ex. 10 sacs), ou dès la première unité pour un client marqué « grossiste »."),
};
