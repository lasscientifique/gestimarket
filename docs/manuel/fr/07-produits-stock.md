# Produits, stock et plan de la boutique

## Produits

- **Ajouter** : Produits → Nouveau produit : nom, catégorie, prix d'achat et de vente, stock, seuil d'alerte, photo. Le code-barres est créé tout seul si le produit n'en a pas.
- **Formats** (carton, pack) et **prix de gros** par quantité ou pour les clients grossistes.
- **Couleurs et tailles** (fiche produit) : choisissez les couleurs dans la palette, puis le type de taille (taille, pointure, âge, capacité, contenance ou modèle) et les tailles. Chaque combinaison (par exemple Rouge, M) a **son stock**, et au besoin **son code-barres** et **son prix**. Le stock du produit devient le total. Changer le stock ou le prix d'une combinaison déjà enregistrée demande le code PIN d'un responsable.
  - **En caisse**, toucher le produit demande la couleur et la taille (celles épuisées sont grisées) ; scanner le code-barres d'une combinaison l'ajoute directement.
  - **Réception** : une ligne par combinaison, tapez seulement les quantités reçues. **Inventaire** (Stock → Ajuster) : choisissez la couleur ou la taille comptée. Les **retours** et les **annulations** remettent le stock à la bonne combinaison.
- **À enregistrer** : les articles vendus en caisse sans fiche (article libre) apparaissent en haut de la page Produits. « Créer la fiche » ouvre une fiche déjà remplie (nom, dernier prix, code-barres scanné) ; « Ignorer » les retire de la liste. Leurs ventes restent dans l'historique.
- **Importer** un catalogue depuis Excel (CSV) : Produits → Importer.
- **Étiquettes** de rayon et de produits avec code-barres : sélectionnez les produits, puis Étiquettes.

## Sugu Eden : vos produits sur la place de marché d'Eden Dev

Avec les formules **PRO** et **BUSINESS**, la boutique montre les produits de son choix sur **Sugu Eden**, le site où les acheteurs de la ville cherchent un produit, voient son prix et sa disponibilité, puis **commandent par WhatsApp ou par téléphone, directement à la boutique**. Aucun paiement ne passe par Eden Dev.

1. **Paramètres → Sugu Eden** (administrateur) : numéro WhatsApp des commandes, présentation de la boutique, stock montré (« En stock / Épuisé » ou la quantité, avec une marge de sécurité), puis l'accord et **Publier ma boutique sur Sugu Eden**. Nom, pays, ville et adresse sont ceux du compte de la boutique ; le logo, celui de Paramètres → Apparence.
2. **Choisir les produits** : dans la fiche produit, cochez **Publier sur Sugu Eden** (prix Sugu Eden facultatif : vide, c'est le prix de vente) ; ou sélectionnez plusieurs produits dans la liste, puis **Publier sur Sugu Eden**. Une petite icône de sac marque les produits publiés.
3. Le PC serveur (ou le poste unique) envoie tout seul, toutes les 2 minutes, ce qui a changé : photos, nom, prix, classement, disponibilité. Une vente en caisse met à jour la disponibilité.

**Bien décrire un produit pour Sugu Eden** (fiche produit) :

- **Photos** : une photo principale et jusqu'à **7 autres** (« Autres photos »), dans l'ordre voulu. Sugu Eden les montre toutes.
- **Classement sur Sugu Eden** : Catégorie → Section → Sous-catégorie (par exemple Femmes › Vêtements › Robes). GestiMarket **propose** un classement d'après le nom, le rayon et la marque ; vous pouvez aussi chercher un mot (« robe ») ou parcourir les catégories, celles de votre type de commerce en premier. Les rayons de votre boutique ne changent pas.
- **État** (neuf, occasion, reconditionné), **Pour qui** (femme, homme, enfant…) et **mots-clés** que les acheteurs tapent.
- **Couleurs et tailles** : Sugu Eden montre les pastilles de couleur, les tailles disponibles (les épuisées sont barrées) et le prix de chacune ; la photo choisie pour une couleur s'affiche quand l'acheteur la touche, et le message WhatsApp indique la couleur et la taille voulues. Les acheteurs peuvent filtrer un rayon par couleur.
- **Vidéos** : jusqu'à 3 liens de vidéos TikTok, YouTube, Facebook ou Instagram, montrés sous la description.
- Liste des produits : le filtre **Sugu : à compléter** montre les produits publiés sans classement ou sans photo ; **Classer sur Sugu Eden** classe plusieurs produits sélectionnés d'un coup.

**Retirer la boutique de Sugu Eden** (même onglet) efface aussitôt la boutique et ses produits du site. À la fin de l'abonnement PRO ou BUSINESS, la boutique n'est plus montrée.

## Stock

- **Alertes** : produits sous le seuil ou en rupture, et produits bientôt périmés (Stock & inventaire, tableau de bord).
- **Ajuster** : perte, casse, correction d'un seul article. Chaque mouvement est noté avec son auteur.
- **Achats** : Achats / réceptions → nouvelle réception du fournisseur. Le stock augmente et le prix d'achat moyen (CMUP) est recalculé. Dites aussi ce qui est payé au fournisseur : voir « Dépenses, fournisseurs et bénéfice ».

## Inventaire guidé

Compter la boutique sans la fermer : **Stock & inventaire → Inventaire guidé**. Commencez par un seul meuble, quelques minutes suffisent.

1. Un gestionnaire ou l'administrateur touche **Nouvel inventaire** et choisit **un meuble**, **un niveau**, **une catégorie** ou **toute la boutique**. Tant qu'un inventaire est ouvert, le menu **Inventaire** apparaît chez tout le personnel.
2. Chacun touche **Compter** sur son téléphone, sa tablette ou un poste, choisit un meuble, puis **scanne** ou touche chaque article et tape la quantité trouvée. Les cartons et les unités se tapent ensemble (2 cartons + 5) ; les couleurs et les tailles se comptent une par une. **Suivant** enchaîne avec l'article d'après.
3. Le meuble affiche son avancement (12 sur 18). On peut s'arrêter et reprendre plus tard, ou compter à plusieurs en même temps.
4. Un responsable ouvre **Écarts et validation** : manquants et surplus, avec leur valeur au prix d'achat. Il recompte les lignes douteuses, puis **Valider** avec son code PIN (cochez « C'est mon stock de départ » si c'est le premier inventaire de la boutique). Le stock est corrigé tout de suite et l'inventaire ne peut plus être modifié.

**À savoir** :

- **Le stock attendu n'est pas montré** pendant le comptage : on écrit ce qu'on voit. Seuls les gestionnaires et l'administrateur voient les écarts.
- **Les ventes continuent.** Seul l'écart trouvé au moment du comptage est appliqué : une vente faite après ne fausse rien. Si le stock d'un article bouge entre deux places, ou à cause d'une perte ou d'une correction, l'article passe **À recompter**.
- Un article **rangé à deux endroits** (rayon et réserve) se compte aux deux. S'il manque une place, il est **Incomplet** et ne change pas.
- Un article **sans emplacement** se compte en une fois : tout ce qu'il y a dans la boutique et la réserve.
- Un article **non compté** garde son stock. Il est listé à part ; s'il n'y en a vraiment plus, touchez **Zéro**.
- **Sans téléphone** : **Feuille à imprimer** donne une page par meuble, à remplir au stylo puis à saisir.
- La liste des écarts s'imprime et s'exporte vers Excel, même après la validation. Dans les mouvements de stock, chaque correction porte le numéro de l'inventaire.

## Plan de la boutique

Plan de la boutique : posez les meubles (gondoles, frigos, présentoirs…) à leurs dimensions, sur un ou plusieurs étages, puis rangez les produits dans leurs **étages** et **cases**. Le plan s'affiche vu de dessus ou en **3D**, avec l'état du stock ou les ventes de chaque meuble.

**Vos vrais produits en 3D** : dans la vue 3D, chaque case montre ses produits, à leur taille, avec leur photo et une étiquette de prix. Le rayon **se vide quand le stock baisse** ; en rupture, la place reste vide avec son étiquette. Un produit sans photo porte un emballage simple, à la couleur de sa catégorie, avec son nom.

- **Une bonne photo** : l'article **seul**, **de face**, **bien éclairé**, sur un **fond uni** (une feuille blanche suffit). GestiMarket retire le fond et fabrique l'article en 3D sur l'appareil, sans Internet.
- **Fiche produit**, encadré **En 3D dans les rayons** : l'aperçu tourne, et un message dit si la photo est à reprendre. La **forme** (boîte, bouteille ou conserve, souple) et la **hauteur** sont trouvées toutes seules avec la photo, le nom (« 1 L », « 5 kg ») et la catégorie ; corrigez-les seulement si besoin.
- **Préparer les produits** (Plan de la boutique) ou **Préparer la 3D** (Produits) : la liste des bonnes photos, des photos à reprendre et des produits sans photo. Changez la photo, la forme ou la hauteur sur place ; c'est enregistré aussitôt.

**Vos étagères, d'après une photo** : en mode modification, le bouton **D'après une photo** ouvre l'Assistant boutique (4 crédits, avec Internet). Photographiez l'étagère entière, bien en face. L'assistant décrit le meuble pièce par pièce (pieds ou montants, tablettes, paniers en fil ou caisses, fond, côtés, panneau du haut, roulettes et couleurs), compte ses étages et ses cases, et reconnaît les produits dont le nom se lit. Un meuble fermé (frigo, vitrine, armoire) reprend le meuble de base le plus proche. **Tapez la largeur** : une photo ne donne pas les mètres ; la hauteur suit les proportions. Corrigez ce qui est en orange, dites combien vous en avez de pareilles, puis **Poser sur le plan**. Une pièce est différente ? Ouvrez **Le dessin n'est pas tout à fait pareil ?** et corrigez-la : le dessin change tout de suite. C'est un meuble très proche du vôtre, pas une copie exacte de la photo. Sans photo ni crédit, **Nouveau meuble personnalisé** propose le même choix de pièces dans **Dessin en 3D** : **Construit pièce par pièce**. Il reste dans **Mes meubles** : les prochaines étagères pareilles se posent sans photo ni crédit.

**Restaurant et pâtisserie en 3D** : sans photo, gâteaux, tartes, éclairs, croissants, pains, pizzas, sandwichs et plats ont déjà leur vraie forme, reconnue par le nom ou la catégorie. Les tables sont dressées : assiettes, couverts, serviettes et verres.

**Poser un meuble** : glissez-le de la palette sur le plan, ou cliquez dessus : il se pose au centre de la vue, à la place libre la plus proche. Au doigt (tablette, téléphone) : touchez le meuble dans la palette, puis l'endroit du plan. Sur téléphone, la palette s'ouvre par le bouton **Meubles** ; cherchez un meuble par son nom. Le panneau du meuble règle sa position (**X**, **Y**), son **angle**, son **niveau** et ses **places**. **Sélection** (au doigt) : un cadre ou des appuis choisissent plusieurs meubles. **Ctrl + C** puis **Ctrl + V** copie des meubles, aussi vers un autre niveau ; **Dupliquer le niveau** copie tout un étage avec ses meubles.

**Restaurant, pâtisserie, bar** : la palette a deux familles de plus. **Salle** : tables rondes, carrées et rectangulaires, box, banquettes, mange-debout, chaises, tabourets, fauteuils (club, en rotin, en plastique), canapés de 2 et 3 places, poufs, chaises hautes pour bébé, coins salon (fauteuils et table basse, ou canapé, fauteuils et table basse) et parasols. **Cuisine et laboratoire** : plans de travail, cuisinière, fours, four à pain, échelle pâtissière, plonge. Une table est numérotée par son code (**T1**, **T2**…) ; son nombre de places se change dans son panneau (une table de 4 poussée à 5), comme ses **sièges** : chaises, fauteuils club, fauteuils en rotin ou fauteuils plastique (tabourets pour un mange-debout). Des fauteuils prennent plus de place : la table s'agrandit autour de son plateau, et un message prévient si la place manque. Un coin salon est numéroté comme une table. Le plan compte les **couverts du niveau** ; l'impression et le PDF listent les tables et leurs places. Dans **Créer ma boutique**, un restaurant, une pâtisserie ou un bar choisit son **format** (restaurant à table ou fast-food ; vente ou salon de thé ; bar ou maquis), les **couverts souhaités**, une **terrasse** devant l'entrée, la **cuisine** ou le **laboratoire** au fond et les **sièges** : chaises, fauteuils, fauteuils plastique (proposés d'office pour un maquis) ou chaises et coins salon près de l'entrée.

**Entrée principale** : cochez **Entrée principale du niveau** sur une porte : le chemin de « Localiser un produit » part de là.

**Versions du plan** : en mode modification, le bouton **Versions** enregistre le plan tel qu'il est, sous un nom (par exemple « Avant les fêtes »). **Revenir** remet les niveaux, les meubles et les produits rangés comme dans cette version (code PIN de gestionnaire). Le plan actuel est d'abord gardé dans les versions : vous pouvez donc annuler ce retour. Le stock ne change pas. Une copie **auto** est aussi faite toute seule avant un gros changement : meuble garni ou niveau supprimé, plan redessiné par l'assistant, dessin du bâtiment changé.

**3D lente** : la 3D a trois qualités, **Réaliste**, **Équilibrée** et **Simple** ; le bouton en haut de la 3D en change. Un ordinateur commence en « Réaliste », un téléphone en « Équilibrée ». Si la 3D saccade, GestiMarket descend tout seul d'une qualité. Si elle reste lente en « Simple », un bandeau propose le plan vu de dessus, plus fluide ; ce choix est retenu sur l'appareil.

## Localiser un produit

**Ctrl + K** ou Localiser un produit : tapez le nom ou scannez le code-barres.

Plus rapide encore : dans **Produits**, **Stock** ou le détail d'une ligne à la caisse, touchez l'**emplacement** du produit (par exemple G1·É2·C1) : son étagère s'ouvre aussitôt.

**Plein écran** : le bouton, au-dessus du plan de la boutique et du produit localisé, montre le plan sur tout l'écran ; **Réduire** ou **Échap** revient à la page.

- **Dessus** : le meuble clignote sur le plan.
- **3D et chemin** : la boutique en 3D, avec le chemin depuis l'entrée. L'article **sort du rayon et tourne** devant vous, avec son prix et son stock ; ✕ le remet en rayon. **Je suis ici** : touchez le sol à l'endroit où vous êtes ; le chemin et la visite partent de là.
- **Visite** : la caméra part de l'entrée, à hauteur d'homme, et **marche toute seule** jusqu'au meuble, puis montre l'étage et la case. Pause, recommencer, vitesse ×2, « Regarder autour » pour marcher librement, plein écran sur téléphone.
