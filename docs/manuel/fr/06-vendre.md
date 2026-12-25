# Vendre à la caisse

## La journée à la caisse

1. **Ouvrir la caisse** : Sessions de caisse → Ouvrir, en déclarant le fond de caisse.
2. **Encaisser** chaque client (ci-dessous). De l'argent sort du tiroir dans la journée ? Enregistrez-le avec **Entrée / sortie** : GestiMarket demande à quoi il sert.
3. **Fermer la caisse** le soir : comptez les espèces, GestiMarket calcule l'écart. Le rapport Z de la journée est numéroté et ne peut plus être modifié. Le bouton WhatsApp, sur la ligne du rapport Z, prépare le **bilan de la caisse** pour la propriétaire (sans la marge).

**Qui peut vendre ?** Tout le monde : caissière, gestionnaire et administrateur. Un patron seul vend avec son propre compte : menu **Caisse**, puis **Ouvrir la caisse**. Chacun a sa caisse : le fond, l'écart et le rapport Z sont à son nom. Le compte administrateur montre aussi les marges et les réglages : déconnectez-vous avant de laisser l'appareil à quelqu'un.

## Encaisser un client

1. **Scanner** les articles : douchette, caméra du téléphone (bouton appareil photo), ou toucher les vignettes. Tapez `3*code` pour ajouter 3 articles d'un coup.
2. **Client** (facultatif) : F4. Obligatoire pour une vente sur le compte client.
3. **Encaisser** : F9. Choisissez le moyen de paiement. « Paiement partiel » combine plusieurs moyens (espèces + Orange Money…).
4. **Ticket** : imprimez-le ou envoyez-le par WhatsApp, puis « Nouvelle vente ».

| Touche | Action |
|---|---|
| F2 | Rechercher un produit |
| F4 | Choisir le client |
| F8 | Tickets mis en attente |
| F9 ou F12 | Encaisser |
| Ctrl + K | Où est ce produit ? (partout) |

## Ticket par WhatsApp

À la fin de la vente, **Envoyer par WhatsApp** prépare le ticket en message : articles, total, paiement, monnaie rendue. Le même bouton existe dans l'**historique des ventes**, les **retours** et les **avoirs** (avec le code de l'avoir).

- Vérifiez le numéro du client, puis **Ouvrir WhatsApp**. Le message est prêt : **appuyez vous-même sur Envoyer**. GestiMarket ne sait pas si le message est parti.
- Client de passage : tapez son numéro. Il n'est **pas gardé**, sauf si vous cochez **Créer sa fiche client avec ce numéro**. Laissé vide, vous choisissez le contact dans WhatsApp.
- Le message part du WhatsApp ouvert sur l'appareil (téléphone, ou WhatsApp sur le PC), sans frais de GestiMarket.
- Un très long ticket est raccourci (« … et 12 autre(s) article(s) ») ; le total est toujours là.

## Article sans fiche (article libre)

Un article n'est pas encore enregistré dans GestiMarket ? Vendez-le quand même :
- bouton **Article libre** (icône paquet +) près de la recherche, ou **Vendre sans fiche** quand la recherche ne trouve rien ;
- un **code-barres inconnu** scanné ouvre directement la fenêtre, avec le code gardé ;
- tapez le **nom** (facultatif : « Article divers »), le **prix** et la **quantité**.

Le ticket et l'écran client montrent le nom tapé. Il n'y a **pas de mouvement de stock**, la TVA est le taux par défaut de la boutique et la marge n'est pas comptée. Chaque article libre est inscrit au **journal d'activité**.

Le gestionnaire retrouve ces articles dans **Produits → À enregistrer** pour créer leur fiche (nom, prix et code-barres déjà remplis) ou les ignorer. Dans Paramètres → Sécurité, l'article libre peut être permis à tout le monde, demander le **code PIN** d'un gestionnaire ou de l'administrateur, ou être désactivé.

## Paiements mobiles

Orange Money, Moov Money, Sarali, Wave… se règlent dans Paramètres → Paiements. Le QR code marchand s'affiche sur l'écran client : le client scanne et paie, la caissière saisit la référence reçue par SMS.

**PI-SPI (BCEAO)** : le paiement instantané de toutes les banques et de tous les portefeuilles de l'UEMOA (Orange Money, Moov Money, Sama Money, banques…).
- Dans Paramètres → Paiements → Autres opérateurs, ajoutez **PI-SPI (toutes banques)** et saisissez l'**alias PI-SPI** de la boutique (36 caractères). Il se trouve dans l'application de votre banque ou de votre portefeuille : PI-SPI → Détails du compte. Vous pouvez aussi coller le texte de votre QR PI-SPI.
- En caisse, GestiMarket affiche un **QR avec le montant exact et la référence de la vente**, aussi sur l'écran client. Le client le scanne avec son application, le montant est déjà rempli.
- Vérifiez l'arrivée du paiement sur le téléphone de la boutique, puis validez la vente. La référence de la vente est gardée avec le paiement.
- **Imprimer le QR du comptoir** donne un QR fixe : le client saisit lui-même le montant.
- PI-SPI fonctionne en francs CFA (XOF).

## Remises et contrôles

- Une remise au-delà du seuil (5 % par défaut) est validée par le **code PIN d'un responsable**.
- Retirer un article ou vider le ticket peut demander un code PIN (Paramètres → Sécurité).
- Le même ticket envoyé deux fois (réseau qui coupe) n'est enregistré qu'une fois.

## Autres caisses

Le bouton « Autres caisses » montre en direct les tickets des collègues. Un client peut être **repris** sur une autre caisse (avec son code PIN).

## Retours et avoirs

Historique des ventes ou Retours & avoirs : choisissez la vente, les articles rendus, puis le remboursement : espèces, **avoir** (bon numéroté, payable en caisse) ou sur le compte du client. Un article abîmé n'est pas remis en stock.

**Dans les chiffres** : le tableau de bord et les rapports déduisent un retour **le jour où l'article est rendu**, comme le rapport Z. Le chiffre d'affaires affiché est donc **net** ; les ventes avant retours et l'argent rendu sont montrés à côté. Dans les ventes par caissier, le retour est déduit chez la personne qui avait vendu. Un article rendu abîmé est une perte : son coût reste compté (« Articles rendus abîmés »).

Jusqu'à la version 0.45, les retours n'étaient pas déduits des rapports. Un ancien mois avec des retours affiche donc aujourd'hui un chiffre **plus bas** qu'avant : c'est le chiffre juste.

## Commandes à l'avance

Gâteau d'anniversaire, plateau traiteur, repas de fête : le client commande aujourd'hui et retire plus tard. Menu **Commandes à l'avance**, ou en caisse le bouton **Mettre en commande** (calendrier, à côté de « Attente ») qui reprend le panier.
- Choisissez le **client** (ou créez-le avec son téléphone WhatsApp), la **date et l'heure de retrait**, et la livraison avec l'adresse s'il y en a une.
- Ajoutez les **produits**, ou un **article sur mesure** avec son prix tapé. Chaque ligne peut avoir une note (« écrire Joyeux anniversaire », « sans piment »). Ajoutez la **description** et une **photo du modèle**.
- Le **prix est figé** à la commande : s'il change avant le retrait, la commande garde son prix.
- L'**acompte** (espèces ou paiement mobile) entre dans la caisse et le rapport Z du jour où il est reçu. Il reste réservé à la commande : il ne rembourse pas une dette du client. On peut ajouter un acompte plus tard.

Imprimez le **bon de commande** pour le client et la **fiche de préparation** (sans les prix, avec la photo) pour le laboratoire ou la cuisine ; **Liste à préparer** additionne les quantités des commandes affichées. Quand la commande est faite, marquez-la **Prête** ; **Prévenir** ouvre WhatsApp avec un message prêt pour le client.

Les onglets Aujourd'hui, Demain, À venir, En retard et Prêtes trient les commandes. Le tableau de bord les rappelle, et en caisse le bouton **Commandes** montre combien sont à retirer aujourd'hui ou en retard.

**Retrait** : en caisse, bouton **Commandes**, puis **Retrait** sur la commande. La vente reprend les prix de la commande, déduit l'acompte, et le caissier encaisse le reste (espèces avec la monnaie à rendre, paiement mobile, ou sur le compte du client). Si l'acompte dépasse le total, le surplus reste en fonds sur le compte du client. Annuler cette vente remet la commande « Prête ».

**Annulation** : le motif est obligatoire. S'il y a un acompte, choisissez : **laissé sur le compte du client** (il le dépense en caisse), **rendu** (espèces de la caisse ou paiement mobile) ou **gardé par la boutique** (dédommagement compté dans les ventes). Rendre ou garder demande le code PIN d'un gestionnaire ou de l'administrateur.
