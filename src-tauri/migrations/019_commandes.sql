-- 0.40 « Commandes à l'avance » : gâteaux, traiteur, plats réservés pour une date et une heure.
--
-- Une seule table pour toutes les commandes (décision D15) : `kind` vaut « advance » (commande à
-- l'avance) ; « table » et « takeaway » serviront au service à table.
-- Les produits, déclinaisons, conditionnements et photos sont notés sans clé étrangère : une fiche
-- archivée, une couleur retirée ou une photo remplacée ne bloquent jamais une commande.

CREATE TABLE orders (
    id                     INTEGER PRIMARY KEY AUTOINCREMENT,
    number                 TEXT    NOT NULL UNIQUE,
    kind                   TEXT    NOT NULL DEFAULT 'advance' CHECK (kind IN ('advance', 'table', 'takeaway')),
    customer_id            INTEGER REFERENCES customers(id),
    status                 TEXT    NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'ready', 'collected', 'cancelled')),
    due_at                 TEXT,              -- date et heure de retrait « AAAA-MM-JJ HH:MM »
    delivery               INTEGER NOT NULL DEFAULT 0,
    address                TEXT,
    description            TEXT,
    photo_id               INTEGER,
    note                   TEXT,
    subtotal               INTEGER NOT NULL DEFAULT 0,
    discount               INTEGER NOT NULL DEFAULT 0,
    total                  INTEGER NOT NULL DEFAULT 0,
    sale_id                INTEGER REFERENCES sales(id),
    client_ref             TEXT    UNIQUE,
    created_by             INTEGER NOT NULL REFERENCES users(id),
    created_at             TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at             TEXT,
    ready_at               TEXT,
    collected_at           TEXT,
    cancelled_at           TEXT,
    cancelled_by           INTEGER REFERENCES users(id),
    cancel_reason          TEXT,
    -- Acompte d'une commande annulée (ou en trop au retrait) : laissé en fonds sur le compte du client,
    -- rendu, ou gardé par la boutique (vente « Acompte conservé »).
    deposit_outcome        TEXT    CHECK (deposit_outcome IN ('funds', 'refund', 'kept')),
    deposit_outcome_amount INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_orders_status_due ON orders(status, due_at);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_sale ON orders(sale_id);

-- Lignes : produit du catalogue (prix figé à la commande) ou article libre (product_id NULL).
CREATE TABLE order_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id   INTEGER,
    variant_id   INTEGER,
    packaging_id INTEGER,
    name         TEXT    NOT NULL,
    unit         TEXT    NOT NULL DEFAULT 'pce',
    quantity     REAL    NOT NULL,
    unit_price   INTEGER NOT NULL,
    discount     INTEGER NOT NULL DEFAULT 0,
    total        INTEGER NOT NULL,
    note         TEXT
);
CREATE INDEX idx_order_items_order ON order_items(order_id);

-- Acompte : un règlement client relié à sa commande (kind « deposit », ou « deposit_refund » quand il
-- est rendu, montant négatif). Il entre dans la caisse, le Z et les rapports comme un versement, mais
-- ne change pas le solde du compte : il reste réservé à la commande (décision D14).
ALTER TABLE customer_payments ADD COLUMN order_id INTEGER REFERENCES orders(id);
CREATE INDEX idx_customer_payments_order ON customer_payments(order_id);
