-- 0.47 « L'argent de la boutique » : dépenses, dettes aux fournisseurs, bénéfice net.

-- ───────────── Dépenses ─────────────
CREATE TABLE expense_types (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    UNIQUE,                     -- type proposé par GestiMarket (vide : ajouté par la boutique)
    name        TEXT    NOT NULL,
    private     INTEGER NOT NULL DEFAULT 0,         -- 1 : vu par l'administrateur seulement (salaires)
    in_profit   INTEGER NOT NULL DEFAULT 1,         -- 0 : ne diminue pas le bénéfice (TVA reversée)
    active      INTEGER NOT NULL DEFAULT 1,
    sort        INTEGER NOT NULL DEFAULT 100
);
INSERT INTO expense_types (code, name, private, in_profit, sort) VALUES
    ('rent',      'Loyer',                          0, 1, 10),
    ('salaries',  'Salaires',                       1, 1, 20),
    ('power',     'Électricité et eau',             0, 1, 30),
    ('internet',  'Internet et téléphone',          0, 1, 40),
    ('transport', 'Transport et carburant',         0, 1, 50),
    ('packaging', 'Emballages',                     0, 1, 60),
    ('repairs',   'Entretien et réparations',       0, 1, 70),
    ('equipment', 'Matériel',                       0, 1, 80),
    ('taxes',     'Impôts et taxes',                0, 1, 90),
    ('ads',       'Publicité',                      0, 1, 110),
    ('fees',      'Frais bancaires et mobile money', 0, 1, 120),
    ('other',     'Autre',                          0, 1, 900),
    ('vat',       'TVA reversée',                   0, 0, 910);

-- Dépenses qui reviennent : un rappel, jamais un enregistrement automatique.
CREATE TABLE expense_models (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    type_id     INTEGER NOT NULL REFERENCES expense_types(id),
    label       TEXT,
    amount      INTEGER NOT NULL CHECK (amount > 0),   -- dernier montant enregistré
    months      INTEGER NOT NULL DEFAULT 1,
    source      TEXT    NOT NULL DEFAULT 'safe',
    since       TEXT    NOT NULL,                      -- premier mois attendu (AAAA-MM)
    active      INTEGER NOT NULL DEFAULT 1,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE expenses (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    number           TEXT    NOT NULL UNIQUE,           -- D20261225-0001
    type_id          INTEGER NOT NULL REFERENCES expense_types(id),
    amount           INTEGER NOT NULL CHECK (amount > 0),
    spent_on         TEXT    NOT NULL,                  -- jour du paiement (AAAA-MM-JJ)
    first_month      TEXT    NOT NULL,                  -- premier mois où elle compte (AAAA-MM)
    months           INTEGER NOT NULL DEFAULT 1 CHECK (months BETWEEN 1 AND 60),
    source           TEXT    NOT NULL CHECK (source IN ('till', 'safe', 'mobile_money', 'bank')),
    note             TEXT,
    photo_id         INTEGER REFERENCES media(id) ON DELETE SET NULL,
    model_id         INTEGER REFERENCES expense_models(id) ON DELETE SET NULL,
    cash_movement_id INTEGER REFERENCES cash_movements(id),   -- payée avec le tiroir-caisse
    user_id          INTEGER NOT NULL REFERENCES users(id),
    created_at       TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    cancelled_at     TEXT,
    cancelled_by     INTEGER REFERENCES users(id),
    cancel_reason    TEXT
);
CREATE INDEX idx_expenses_spent ON expenses(spent_on);
CREATE INDEX idx_expenses_month ON expenses(first_month);
CREATE INDEX idx_expenses_photo ON expenses(photo_id) WHERE photo_id IS NOT NULL;

-- À quoi sert une sortie d'espèces. Vide : à classer (sorties d'avant la 0.47).
ALTER TABLE cash_movements ADD COLUMN purpose TEXT CHECK (purpose IN ('expense', 'supplier', 'bank', 'owner'));
CREATE INDEX idx_cash_movements_created ON cash_movements(created_at);

-- ───────────── Fournisseurs ─────────────
-- on_account = 1 : la réception compte dans ce que la boutique doit. 0 : considérée comme payée (réceptions d'avant).
ALTER TABLE purchases ADD COLUMN on_account INTEGER NOT NULL DEFAULT 0;
ALTER TABLE purchases ADD COLUMN invoice_number TEXT;
ALTER TABLE purchases ADD COLUMN due_on TEXT;
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id, on_account);

-- Le solde d'un fournisseur se calcule : dette de départ + réceptions − paiements − marchandises rendues + remboursements.
CREATE TABLE supplier_payments (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    number           TEXT    NOT NULL UNIQUE,           -- PF20261225-0001
    supplier_id      INTEGER NOT NULL REFERENCES suppliers(id),
    kind             TEXT    NOT NULL CHECK (kind IN ('payment', 'opening', 'refund')),
    amount           INTEGER NOT NULL CHECK (amount > 0),
    source           TEXT    CHECK (source IN ('till', 'safe', 'mobile_money', 'bank')),  -- vide : dette de départ
    purchase_id      INTEGER REFERENCES purchases(id),        -- payé à la réception
    cash_movement_id INTEGER REFERENCES cash_movements(id),
    due_on           TEXT,                                    -- dette de départ : à payer avant
    note             TEXT,
    user_id          INTEGER NOT NULL REFERENCES users(id),
    created_at       TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    cancelled_at     TEXT,
    cancelled_by     INTEGER REFERENCES users(id),
    cancel_reason    TEXT
);
CREATE INDEX idx_supplier_payments_supplier ON supplier_payments(supplier_id);

CREATE TABLE purchase_returns (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    number       TEXT    NOT NULL UNIQUE,               -- RF20261225-0001
    purchase_id  INTEGER NOT NULL REFERENCES purchases(id),
    supplier_id  INTEGER REFERENCES suppliers(id),
    total        INTEGER NOT NULL,
    reason       TEXT    NOT NULL,
    user_id      INTEGER NOT NULL REFERENCES users(id),
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_purchase_returns_purchase ON purchase_returns(purchase_id);

CREATE TABLE purchase_return_items (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id        INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
    purchase_item_id INTEGER NOT NULL REFERENCES purchase_items(id),
    product_id       INTEGER NOT NULL REFERENCES products(id),
    variant_id       INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name     TEXT    NOT NULL,
    quantity         REAL    NOT NULL CHECK (quantity > 0),
    unit_cost        INTEGER NOT NULL,
    total            INTEGER NOT NULL
);
CREATE INDEX idx_purchase_return_items_item ON purchase_return_items(purchase_item_id);

-- ───────────── Bénéfice ─────────────
-- 0 : inventaire de départ, ses écarts ne sont ni une perte ni un gain.
ALTER TABLE inventories ADD COLUMN in_profit INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_cash_sessions_closed ON cash_sessions(closed_at);

-- La marge se compte désormais hors TVA. Un article libre garde une marge nulle : son coût, qui valait le prix payé
-- par le client, perd la même taxe. Rien ne change pour une boutique sans TVA.
UPDATE sales SET cost_total = cost_total - (
        SELECT COALESCE(SUM(CAST(ROUND(si.total * si.tax_rate / (100.0 + si.tax_rate)) AS INTEGER)), 0)
        FROM sale_items si
        WHERE si.sale_id = sales.id AND si.tax_rate > 0 AND si.unit_cost > 0
          AND si.product_id IN (SELECT id FROM products WHERE is_system = 1))
 WHERE id IN (SELECT sale_id FROM sale_items
               WHERE tax_rate > 0 AND unit_cost > 0 AND product_id IN (SELECT id FROM products WHERE is_system = 1));
UPDATE return_items SET cost = MAX(total - tax, 0)
 WHERE cost > 0 AND product_id IN (SELECT id FROM products WHERE is_system = 1);
UPDATE returns SET cost_total = (SELECT COALESCE(SUM(ri.cost), 0) FROM return_items ri WHERE ri.return_id = returns.id)
 WHERE id IN (SELECT return_id FROM return_items WHERE product_id IN (SELECT id FROM products WHERE is_system = 1));
UPDATE sale_items SET unit_cost = MAX(CAST(ROUND(unit_price * 100.0 / (100.0 + tax_rate)) AS INTEGER), 1)
 WHERE tax_rate > 0 AND unit_cost > 0 AND product_id IN (SELECT id FROM products WHERE is_system = 1);
