-- GestiMarket — migration 021 (0.43 « Rayons vrais »)
-- Produits en 3D dans les rayons : la forme et la taille viennent du nom et de la catégorie ; le commerçant peut
-- les corriger. Vide : automatique.

-- Forme de l'article : vide = automatique ; box (boîte), round (bouteille, conserve), soft (sachet, vêtement, fruit).
ALTER TABLE products ADD COLUMN shape3d   TEXT;
-- Hauteur réelle de l'article, en centimètres ; vide = taille habituelle de ce type de produit.
ALTER TABLE products ADD COLUMN height_cm REAL;
