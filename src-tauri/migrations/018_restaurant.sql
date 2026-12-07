-- GestiMarket — migration 018
-- Restaurant et pâtisserie dessinés sur le plan : familles « Salle » (tables, chaises, banquettes, parasols)
-- et « Cuisine et laboratoire » (plans de travail, cuisinière, fours, plonge), places assises des tables
-- (couverts) et entrée principale d'un niveau (départ du chemin « Localiser un produit »).
-- La liste des familles est figée par une contrainte : la table des types est reconstruite (mêmes id).

CREATE TABLE fixture_types_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    category    TEXT    NOT NULL CHECK (category IN ('rayon', 'froid', 'presentation', 'rangement', 'zone', 'batiment', 'salle', 'cuisine')),
    prefix      TEXT    NOT NULL,                -- début des codes des meubles : FR1, FR2… ; tables : T1, T2…
    color       TEXT    NOT NULL DEFAULT '#64748b',
    width       REAL    NOT NULL DEFAULT 1,      -- taille par défaut (mètres) ; tables : chaises tirées comprises
    depth       REAL    NOT NULL DEFAULT 1,
    levels      INTEGER NOT NULL DEFAULT 1,
    sections    INTEGER NOT NULL DEFAULT 1,
    storage     INTEGER NOT NULL DEFAULT 1,      -- 0 : mur, porte, pièce, table… (aucun produit)
    builtin     INTEGER NOT NULL DEFAULT 0,
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    model       TEXT    NOT NULL DEFAULT '',     -- forme 3D : code d'un meuble de base
    height      REAL    NOT NULL DEFAULT 1.8,    -- mètres
    seats       INTEGER NOT NULL DEFAULT 0       -- places assises (tables, banquettes, comptoir de bar)
);
INSERT INTO fixture_types_new (id, code, name, category, prefix, color, width, depth, levels, sections, storage, builtin, sort, created_at, model, height)
SELECT id, code, name, category, prefix, color, width, depth, levels, sections, storage, builtin, sort, created_at, model, height
FROM fixture_types;
DROP TABLE fixture_types;
ALTER TABLE fixture_types_new RENAME TO fixture_types;

-- Places d'une table posée (vide : celles de son type ; une table de 4 poussée à 5).
ALTER TABLE fixtures ADD COLUMN seats INTEGER;
-- Porte : entrée principale du niveau (le chemin « Localiser un produit » part de là).
ALTER TABLE fixtures ADD COLUMN main_entry INTEGER NOT NULL DEFAULT 0;

INSERT INTO fixture_types (code, name, category, prefix, color, width, depth, levels, sections, storage, builtin, sort, model, height, seats) VALUES
    ('table_carree_2',     'Table carrée 2 places',             'salle',     'T',  '#c08a4f', 0.8, 1.7, 1, 1, 0, 1, 70, 'table_carree_2',     0.75, 2),
    ('table_carree_4',     'Table carrée 4 places',             'salle',     'T',  '#c08a4f', 1.8, 1.8, 1, 1, 0, 1, 71, 'table_carree_4',     0.75, 4),
    ('table_rect_4',       'Table rectangulaire 4 places',      'salle',     'T',  '#b7793f', 1.3, 1.8, 1, 1, 0, 1, 72, 'table_rect_4',       0.75, 4),
    ('table_rect_6',       'Table rectangulaire 6 places',      'salle',     'T',  '#b7793f', 1.9, 1.8, 1, 1, 0, 1, 73, 'table_rect_6',       0.75, 6),
    ('table_ronde_2',      'Table ronde 2 places',              'salle',     'T',  '#a8763e', 0.8, 1.6, 1, 1, 0, 1, 74, 'table_ronde_2',      0.75, 2),
    ('table_ronde_4',      'Table ronde 4 places',              'salle',     'T',  '#a8763e', 1.9, 1.9, 1, 1, 0, 1, 75, 'table_ronde_4',      0.75, 4),
    ('table_ronde_6',      'Table ronde 6 places',              'salle',     'T',  '#a8763e', 2.2, 2.2, 1, 1, 0, 1, 76, 'table_ronde_6',      0.75, 6),
    ('box_4',              'Banquette et table (box) 4 places', 'salle',     'T',  '#9f1239', 1.2, 1.7, 1, 1, 0, 1, 77, 'box_4',              1.2,  4),
    ('banquette',          'Banquette murale',                  'salle',     'BQ', '#9f1239', 2.0, 0.6, 1, 1, 0, 1, 78, 'banquette',          1.1,  3),
    ('mange_debout',       'Mange-debout',                      'salle',     'T',  '#a16207', 0.7, 0.7, 1, 1, 0, 1, 79, 'mange_debout',       1.1,  2),
    ('chaise',             'Chaise',                            'salle',     'CH', '#92400e', 0.45, 0.5, 1, 1, 0, 1, 80, 'chaise',            0.9,  1),
    ('tabouret',           'Tabouret de bar',                   'salle',     'TB', '#78350f', 0.4, 0.4, 1, 1, 0, 1, 81, 'tabouret',           0.8,  1),
    ('parasol',            'Parasol (terrasse)',                'salle',     'PS', '#f97316', 2.5, 2.5, 1, 1, 0, 1, 82, 'parasol',            2.5,  0),
    ('comptoir_bar',       'Comptoir de bar',                   'rangement', 'CB', '#7c2d12', 3.0, 1.1, 2, 4, 1, 1, 45, 'comptoir_bar',       1.1,  4),
    ('comptoir_commande',  'Comptoir de commande',              'rangement', 'CM', '#0f766e', 2.0, 0.7, 2, 3, 1, 1, 46, 'comptoir_commande',  1.05, 0),
    ('vitrine_gateaux',    'Vitrine à gâteaux réfrigérée',      'froid',     'VG', '#f9a8d4', 1.5, 0.9, 3, 4, 1, 1, 25, 'vitrine_gateaux',    1.35, 0),
    ('plan_travail',       'Plan de travail inox',              'cuisine',   'PT', '#a1a1aa', 1.8, 0.7, 1, 3, 1, 1, 90, 'plan_travail',       0.9,  0),
    ('cuisiniere',         'Cuisinière / piano',                'cuisine',   'CU', '#3f3f46', 1.2, 0.8, 1, 1, 0, 1, 91, 'cuisiniere',         0.9,  0),
    ('four',               'Four (pâtisserie, à étages)',       'cuisine',   'FO', '#52525b', 1.0, 1.0, 1, 1, 0, 1, 92, 'four',               1.8,  0),
    ('four_pain',          'Four à pain (à sole)',              'cuisine',   'FP', '#9a3412', 2.0, 1.8, 1, 1, 0, 1, 93, 'four_pain',          2.0,  0),
    ('echelle_patissiere', 'Échelle pâtissière',                'cuisine',   'EP', '#d4d4d8', 0.6, 0.8, 8, 1, 1, 1, 94, 'echelle_patissiere', 1.8,  0),
    ('plonge',             'Plonge / évier',                    'cuisine',   'PL', '#94a3b8', 1.2, 0.7, 1, 1, 0, 1, 95, 'plonge',             0.9,  0),
    ('zone_salle',         'Salle des clients',                 'zone',      'ZS', '#fef9c3', 8.0, 6.0, 1, 1, 0, 1, 56, 'zone_salle',         0.02, 0),
    ('zone_cuisine',       'Cuisine',                           'zone',      'ZC', '#fee2e2', 4.0, 3.0, 1, 1, 0, 1, 57, 'zone_cuisine',       0.02, 0),
    ('zone_labo',          'Laboratoire / fournil',             'zone',      'ZL', '#ffedd5', 4.0, 3.0, 1, 1, 0, 1, 58, 'zone_labo',          0.02, 0),
    ('zone_toilettes',     'Toilettes',                         'zone',      'ZT', '#e0f2fe', 2.0, 1.5, 1, 1, 0, 1, 59, 'zone_toilettes',     0.02, 0);
