/** Texte simplifié : sans accents, en minuscules, mots séparés par une seule espace (et une à chaque bout). */
export const plain = (s: string) => ` ${s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9.,]+/g, " ").trim()} `;
