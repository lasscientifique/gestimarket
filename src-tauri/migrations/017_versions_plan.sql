-- Versions du plan de la boutique (0.38) : copie du plan (niveaux, meubles, cases et rangement des produits),
-- enregistrée à la main ou automatiquement avant une grosse opération, pour pouvoir y revenir.
-- Le stock, les ventes et les produits ne sont jamais copiés ni remis : seul le plan l'est.
CREATE TABLE plan_versions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    auto        INTEGER NOT NULL DEFAULT 0,      -- 1 : copie automatique (avant une grosse opération)
    username    TEXT,
    floors      INTEGER NOT NULL DEFAULT 0,      -- résumé affiché dans la liste
    fixtures    INTEGER NOT NULL DEFAULT 0,
    placed      INTEGER NOT NULL DEFAULT 0,
    media_ids   TEXT    NOT NULL DEFAULT '',     -- « ,12,15, » : dessins du bâtiment gardés pour cette version
    data        TEXT    NOT NULL,                -- JSON (voir services/plan_versions.rs)
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_plan_versions_auto ON plan_versions(auto, id);
