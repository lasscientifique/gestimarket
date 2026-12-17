-- GestiMarket — migration 020
-- Fauteuils et coins salon dans la famille « Salle » : fauteuils (club, rotin, plastique), canapés, pouf, chaise haute,
-- coins salon numérotés comme des tables (T…). Sièges choisis pour chaque table : chaises (vide), fauteuils club,
-- rotin ou plastique, tabourets (mange-debout).

-- Sièges d'une table : vide = chaises ; club, rotin, plastique, tabouret.
ALTER TABLE fixtures ADD COLUMN seat_style TEXT;

INSERT INTO fixture_types (code, name, category, prefix, color, width, depth, levels, sections, storage, builtin, sort, model, height, seats) VALUES
    ('salon_2',            'Coin salon 2 places (fauteuils et table basse)',          'salle', 'T',   '#8b5e3c', 0.8,  1.6,  1, 1, 0, 1, 79, 'salon_2',            0.85, 2),
    ('salon_4',            'Salon 4 places (canapé, fauteuils et table basse)',       'salle', 'T',   '#8b5e3c', 1.8,  1.8,  1, 1, 0, 1, 79, 'salon_4',            0.85, 4),
    ('fauteuil_club',      'Fauteuil club',                                           'salle', 'FT',  '#7c3f1d', 0.8,  0.8,  1, 1, 0, 1, 83, 'fauteuil_club',      0.8,  1),
    ('fauteuil_rotin',     'Fauteuil en rotin',                                       'salle', 'FT',  '#c8a165', 0.65, 0.65, 1, 1, 0, 1, 84, 'fauteuil_rotin',     0.85, 1),
    ('fauteuil_plastique', 'Fauteuil plastique (terrasse, maquis)',                   'salle', 'FT',  '#e5e7eb', 0.58, 0.58, 1, 1, 0, 1, 85, 'fauteuil_plastique', 0.8,  1),
    ('canape_2',           'Canapé 2 places',                                         'salle', 'CP',  '#9f1239', 1.5,  0.85, 1, 1, 0, 1, 86, 'canape_2',           0.85, 2),
    ('canape_3',           'Canapé 3 places',                                         'salle', 'CP',  '#9f1239', 2.1,  0.85, 1, 1, 0, 1, 87, 'canape_3',           0.85, 3),
    ('pouf',               'Pouf',                                                    'salle', 'PF',  '#d97706', 0.45, 0.45, 1, 1, 0, 1, 88, 'pouf',               0.45, 1),
    ('chaise_haute',       'Chaise haute (bébé)',                                     'salle', 'CHB', '#0ea5e9', 0.5,  0.55, 1, 1, 0, 1, 89, 'chaise_haute',       1.0,  1);
