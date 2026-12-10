import { isRemote, isTauri } from "./transport";

/** État de mise à jour renvoyé par « update_status ». */
export type UpdateStatus = { current: string; latest: string | null; newer: boolean; url: string };

const parse = (v: string) => v.split(".").map((n) => Number(n) || 0);

/** a est une version plus ancienne que b (« 0.32.0 » < « 0.40.0 »). */
export function olderVersion(a: string, b: string) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/**
 * Version de CET appareil. Un PC client, un téléphone ou une tablette relié au poste serveur a sa propre version :
 * « update_status » répond pour le poste serveur, donc la version installée et « plus récente ? » sont recalculées
 * ici. Dans un navigateur, l'interface vient du poste serveur : sa réponse est la bonne.
 */
export function deviceUpdateStatus(s: UpdateStatus): UpdateStatus {
  if (!isTauri || !isRemote()) return s;
  const current = __APP_VERSION__;
  return { ...s, current, newer: !!s.latest && olderVersion(current, s.latest) };
}
