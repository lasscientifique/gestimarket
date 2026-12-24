-- GestiMarket — migration 022 (0.46 « Gestion au quotidien »)

-- Retours déduits des rapports : lecture rapide des lignes d'un retour et des retours d'un client.
CREATE INDEX idx_return_items_return ON return_items(return_id);
CREATE INDEX idx_returns_customer    ON returns(customer_id);

-- Dernier rappel de dette préparé pour ce client (WhatsApp de la boutique).
ALTER TABLE customers ADD COLUMN reminded_at TEXT;

-- ───────────── Inventaire guidé ─────────────
CREATE TABLE inventories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    number      TEXT    NOT NULL UNIQUE,            -- INV20261224-0001
    name        TEXT    NOT NULL,                   -- ce qui est compté : « Toute la boutique », « GO1 », « Boissons »
    scope       TEXT    NOT NULL CHECK (scope IN ('all', 'floor', 'fixture', 'category')),
    scope_id    INTEGER,                            -- niveau, meuble ou catégorie (vide : toute la boutique)
    status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'cancelled')),
    note        TEXT,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    closed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- responsable qui a validé (PIN) ou abandonné
    closed_at   TEXT
);

-- Une ligne par produit (ou couleur, taille) et par place comptée. Le stock du produit est un total : l'écart est
-- la somme des places comptées moins le stock au moment du comptage, et c'est cet écart qui est appliqué.
CREATE TABLE inventory_counts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    inventory_id INTEGER NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
    product_id   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_id   INTEGER REFERENCES product_variants(id) ON DELETE CASCADE,
    location_id  INTEGER,                           -- case du plan ; vide : produit sans emplacement
    quantity     REAL    NOT NULL CHECK (quantity >= 0),
    stock_at     REAL    NOT NULL,                  -- stock connu au moment du comptage
    movement_at  INTEGER NOT NULL DEFAULT 0,        -- dernier mouvement de stock de l'article à ce moment
    unit_cost    INTEGER,                           -- prix d'achat, figé à la validation
    applied      INTEGER NOT NULL DEFAULT 0,        -- 1 : écart appliqué au stock
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE UNIQUE INDEX idx_inventory_counts_place
    ON inventory_counts(inventory_id, product_id, IFNULL(variant_id, 0), IFNULL(location_id, 0));
CREATE INDEX idx_inventory_counts_product ON inventory_counts(product_id);
