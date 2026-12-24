# Essai de l'Assistant boutique : 60 demandes, 3 modèles

Compare Opus 5.6, Sonnet 5.6 et Haiku 5.5 avec **les mêmes consignes, outils et règles que la fonction `gm-ai`** (`supabase/functions/gm-ai/assistant.ts`), sur une fausse boutique de 36 produits. Aucune donnée réelle, aucune marque.

| Fichier | Contenu |
|---|---|
| `demandes.mjs` | 34 demandes écrites, 8 photos de produits, 10 factures, 8 plans, et la notation de chacune |
| `boutique.mjs` | la fausse boutique ; répond comme l'appareil serveur |
| `images.py` | dessine les factures, croquis et rayons (Pillow, polices de Windows) |
| `essai.mjs` | joue les demandes, note, calcule le coût en francs et conseille le modèle le moins cher qui réussit aussi bien |

```
npm install
python images.py
npm run verifier      # contrôle sans IA, gratuit
npm run essai         # l'essai (payant, s'arrête à 4 $)
```

- Connexion : `ant auth login` (compte Claude Console), ou la variable `ANTHROPIC_API_KEY`. Jamais de clé dans un fichier.
- Du moins cher au plus cher : un modèle plus cher ne joue que les types de demandes où aucun moins cher ne réussit 95 %. `node essai.mjs --complet --max-usd 10` joue tout partout.
- Étagère en photo (0.45) : `python images.py`, puis `node essai.mjs --etageres --verifier` (gratuit) et `node essai.mjs --etageres --modeles haiku --max-usd 0.2 --nom etageres` (7 demandes, payant).
- De vraies photos d'étagères : les garder **hors du dépôt**, avec un fichier `attendu.json` à côté (`[{ "id": "r1", "photo": "rayon.jpg", "levels": 5, "sections": [1, 2], "models": ["gondole"] }]`), puis `node essai.mjs --photos <dossier> --modeles haiku --max-usd 0.03 --nom reelles`. Essai du 24/12/2026 : 7 photos de rayons, 4 justes en entier, étages justes 6 fois sur 7, cases 5 fois sur 7 ; chaque erreur était marquée « à vérifier ».
- Interrompu ? La même commande (`node essai.mjs --nom <nom>`) reprend où elle s'était arrêtée.
- Résultats : `resultats/<nom>.md` et `.json` (hors git). Reporter ensuite les modèles et les prix dans la Console Eden Dev → Assistant boutique → Réglages.
- Les images sont dessinées : avant l'ouverture à tous, refaire l'essai avec 10 vraies photos prises en boutique (factures froissées, rayons mal éclairés).
