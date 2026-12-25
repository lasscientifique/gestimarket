# Dépenses, fournisseurs et bénéfice

GestiMarket calcule ce qu'il vous reste vraiment : les ventes, moins le coût des marchandises, moins les pertes, moins les dépenses. Pour que ce chiffre soit juste, il faut trois habitudes : **donner un prix d'achat à chaque produit**, **enregistrer les dépenses** et **saisir les réceptions**.

## Enregistrer une dépense

Menu **Dépenses → Nouvelle dépense** (gestionnaire ou administrateur) : type, montant, date, et avec quel argent c'est payé (coffre ou poche, mobile money, banque). La photo du reçu est facultative.

- **Payé d'avance ?** Tapez le nombre de mois. Un loyer de 450 000 F payé pour 3 mois compte 150 000 F par mois. Pour un frigo ou un ordinateur, tapez 24 ou 36 mois (60 au plus).
- **Tous les mois** : cochez « Me le rappeler ». GestiMarket vous le rappelle sur la page Dépenses et sur le tableau de bord, tant que la dépense du mois n'est pas enregistrée.
- **Salaires** : ce type est privé, seul l'administrateur le voit. Le bouton **Types** permet d'ajouter vos types et de choisir ceux qui sont privés.
- **Une erreur ?** Le type, les mois et la note se corrigent. Pour changer le montant, annulez la dépense (motif et code PIN) puis refaites-la : l'ancienne reste visible, barrée.
- **Les achats de marchandises ne sont pas des dépenses** : saisissez-les dans Achats / réceptions, sinon ils seraient comptés deux fois.

## L'argent qui sort du tiroir

Quand la dépense est payée avec l'argent de la caisse, c'est **la personne en caisse** qui l'enregistre : Sessions de caisse → **Entrée / sortie** → Sortie. GestiMarket demande à quoi sert l'argent :

| Choix | Effet |
|---|---|
| Dépense de la boutique | Elle apparaît toute seule dans Dépenses et diminue le bénéfice |
| Paiement d'un fournisseur | Ce que vous lui devez diminue |
| Versement à la banque ou au coffre | Le bénéfice ne change pas |
| Retrait du propriétaire | Le bénéfice ne change pas |

Les sorties faites avant la version 0.48 n'ont pas d'usage connu : l'administrateur les range avec **Classer**, en haut de la page Dépenses.

## Ce que vous devez aux fournisseurs

1. **À la réception** (Achats / réceptions → Nouvelle réception), choisissez le fournisseur et dites ce qui est payé : **tout**, **une partie** ou **rien**. Ajoutez le numéro de sa facture et la date où vous devez payer.
2. **La fiche du fournisseur** (menu Fournisseurs, touchez son nom) montre ce que vous lui devez et chaque ligne : réceptions, paiements, marchandises rendues.
3. **Payer** : depuis sa fiche si l'argent vient du coffre, du mobile money ou de la banque ; depuis la caisse si l'argent vient du tiroir. Le paiement règle d'abord la dette la plus ancienne. Payé en trop, le reste devient une **avance** pour la prochaine réception.
4. **Vous deviez déjà de l'argent avant GestiMarket ?** Bouton **Dette de départ** sur sa fiche.
5. **Marchandise abîmée ou erreur de saisie** : ouvrez la réception, puis **Rendre au fournisseur**. Le stock et la dette diminuent.

Le tableau de bord prévient quand un paiement est en retard ou à faire dans les 7 jours. Les réceptions saisies avant la version 0.48 sont considérées comme payées.

## Le bénéfice

**Rapports → Bénéfice** (administrateur seulement), pour un mois ou une année. Il s'imprime et s'exporte vers Excel.

- **Marge brute** : les ventes, moins la TVA, moins le coût des marchandises vendues. La marge est maintenant calculée **hors TVA** partout, car la TVA revient à l'État.
- **Bénéfice net** : la marge brute, moins les produits perdus, les manquants d'inventaire, les écarts de caisse, les bonus fidélité utilisés et les dépenses.
- **L'encadré orange « À savoir »** dit ce qui rend le chiffre incertain : dépense habituelle pas encore enregistrée, sortie de caisse non classée, produit vendu sans prix d'achat, article libre. Lisez-le avant de décider.
- **Le bénéfice n'est pas l'argent en caisse** : une partie est en stock, ou chez des clients qui n'ont pas encore payé. Ces montants sont donnés à côté.

**Premier inventaire** : si vous comptez la boutique pour la première fois, cochez **C'est mon stock de départ** avant de valider. Les écarts ne sont alors ni une perte ni un gain. L'administrateur peut changer ce choix après la validation.

Ces chiffres vous aident à gérer la boutique. Ils ne remplacent pas la comptabilité demandée par les impôts.

