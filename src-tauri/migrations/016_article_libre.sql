-- 0.36 : « Article libre » : vendre en caisse un article qui n'a pas encore de fiche produit.
-- Ses lignes de vente pointent vers une fiche système cachée « Articles libres » (products.is_system = 1,
-- créée à la première vente d'un article libre, sans stock, jamais listée) ; le nom tapé et le prix
-- restent sur la ligne (sale_items.product_name, unit_price ; price_kind = 'free').
ALTER TABLE products   ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;
-- Code-barres scanné en caisse, inconnu du catalogue, et suivi de la liste « À enregistrer »
-- (1 : fiche créée ou article ignoré par un responsable).
ALTER TABLE sale_items ADD COLUMN free_code TEXT;
ALTER TABLE sale_items ADD COLUMN free_done INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_sale_items_free ON sale_items(free_done) WHERE price_kind = 'free';
