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
- **Ajuster** : perte, casse, inventaire. Chaque mouvement est noté avec son auteur.
- **Achats** : Achats / réceptions → nouvelle réception du fournisseur. Le stock augmente et le prix d'achat moyen (CMUP) est recalculé.

## Plan de la boutique

Plan de la boutique : posez les meubles (gondoles, frigos, présentoirs…) à leurs dimensions, sur un ou plusieurs étages, puis rangez les produits dans leurs **étages** et **cases**. Le plan s'affiche vu de dessus ou en **3D**, avec l'état du stock ou les ventes de chaque meuble.

**Versions du plan** : en mode modification, le bouton **Versions** enregistre le plan tel qu'il est, sous un nom (par exemple « Avant les fêtes »). **Revenir** remet les niveaux, les meubles et les produits rangés comme dans cette version (code PIN de gestionnaire). Le plan actuel est d'abord gardé dans les versions : vous pouvez donc annuler ce retour. Le stock ne change pas. Une copie **auto** est aussi faite toute seule avant un gros changement : meuble garni ou niveau supprimé, plan redessiné par l'assistant, dessin du bâtiment changé.

**3D lente** : si la 3D saccade en « Réaliste », elle passe toute seule en « Simple » (une seule fois sur l'appareil) ; le bouton en haut de la 3D la remet en « Réaliste ».

## Localiser un produit

**Ctrl + K** ou Localiser un produit : tapez le nom ou scannez le code-barres.

- **Dessus** : le meuble clignote sur le plan.
- **3D et chemin** : la boutique en 3D, avec le chemin depuis l'entrée.
- **Visite** : la caméra part de l'entrée, à hauteur d'homme, et **marche toute seule** jusqu'au meuble, puis montre l'étage et la case. Pause, recommencer, vitesse ×2, « Regarder autour » pour marcher librement, plein écran sur téléphone.
