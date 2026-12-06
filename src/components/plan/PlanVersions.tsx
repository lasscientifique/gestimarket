import { useCallback, useEffect, useState } from "react";
import { History, RotateCcw, Save, Trash2 } from "lucide-react";
import { api } from "../../api";
import { useApp } from "../../context/AppContext";
import { dateTime } from "../../lib/format";
import { tl, tm } from "../../lib/i18n";
import { Field, Modal } from "../ui";
import type { PlanVersion } from "../../types";

/**
 * Versions du plan : enregistrer le plan tel qu'il est, et y revenir plus tard.
 * Une copie est aussi faite toute seule avant les gros changements (meuble garni supprimé,
 * niveau supprimé, plan redessiné par l'assistant, dessin du bâtiment changé).
 */
export function PlanVersions({ onClose, onRestored }: { onClose: () => void; onRestored: () => void }) {
  const { toast, confirm, askPin } = useApp();
  const [versions, setVersions] = useState<PlanVersion[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setVersions(await api.planVersions());
    } catch (e) {
      toast.error(e);
      setVersions([]);
    }
  }, [toast]);
  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const v = await api.planSaveVersion(name.trim());
      setName("");
      toast.success(tl("Version « {0} » enregistrée.", [v.name]));
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (v: PlanVersion) => {
    const ok = await confirm({
      title: tl("Revenir à cette version"),
      message: tl(
        "Le plan redeviendra comme le {0} (« {1} »). Le plan actuel est d'abord gardé dans les versions : vous pourrez y revenir. Le stock ne change pas.",
        [dateTime(v.created_at), tm(v.name)],
      ),
      confirmLabel: tl("Revenir"),
    });
    if (!ok) return;
    const pin = await askPin({ title: tl("Retour à une version du plan"), level: "manager" });
    if (!pin) return;
    setBusy(true);
    try {
      const r = await api.planRestoreVersion(v.id, pin);
      toast.success(
        r.unplaced
          ? tl("Plan revenu à « {0} ». {1} produit(s) n'ont plus d'emplacement : voir « Produits non rangés ».", [tm(v.name), r.unplaced])
          : tl("Plan revenu à « {0} ».", [tm(v.name)]),
      );
      onRestored();
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (v: PlanVersion) => {
    const ok = await confirm({
      title: tl("Supprimer la version"),
      message: tl("Supprimer la version « {0} » ? Le plan actuel ne change pas.", [tm(v.name)]),
      danger: true,
      confirmLabel: tl("Supprimer"),
    });
    if (!ok) return;
    try {
      await api.planDeleteVersion(v.id);
      await load();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <Modal title={<><History size={18} />  {tl("Versions du plan")}</>} onClose={onClose} width={680}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {tl("Enregistrez le plan avant un gros changement : vous pourrez y revenir. Les niveaux, les meubles et les produits rangés reviennent comme avant ; le stock ne change pas.")}{" "}
        {tl("Une copie est aussi faite toute seule avant un gros changement (meuble garni ou niveau supprimé, plan redessiné par l'assistant).")}
      </p>
      <div className="row-gap" style={{ alignItems: "flex-end", marginBottom: 14 }}>
        <div style={{ flex: "1 1 220px" }}>
          <Field label={tl("Nom de la version")}>
            <input
              value={name}
              maxLength={80}
              placeholder={tl("Ex. : avant les fêtes")}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </Field>
        </div>
        <button className="btn btn-primary" disabled={!name.trim() || busy} onClick={save} style={{ marginBottom: 2 }}>
          <Save size={15} />  {tl("Enregistrer cette version")}
        </button>
      </div>

      {versions === null ? (
        <p className="muted">{tl("Chargement…")}</p>
      ) : versions.length === 0 ? (
        <div className="empty">
          <History size={26} />
          <strong>{tl("Aucune version pour l'instant")}</strong>
          <span className="small">{tl("Donnez un nom puis « Enregistrer cette version ».")}</span>
        </div>
      ) : (
        <div className="table-scroll" style={{ maxHeight: 380 }}>
          <table className="table compact">
            <thead>
              <tr>
                <th>{tl("Date")}</th>
                <th>{tl("Version")}</th>
                <th>{tl("Contenu")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{dateTime(v.created_at)}</td>
                  <td>
                    <strong>{tm(v.name)}</strong>
                    {v.auto && <span className="badge" title={tl("Copie faite toute seule avant un gros changement")}>{tl("auto")}</span>}
                    {v.username && <div className="muted small">{v.username}</div>}
                  </td>
                  <td className="small">
                    {tl("{0} niveau(x), {1} meuble(s), {2} rangement(s)", [v.floors, v.fixtures, v.placed])}
                  </td>
                  <td className="actions">
                    <button className="btn btn-sm" disabled={busy} onClick={() => restore(v)}>
                      <RotateCcw size={14} />  {tl("Revenir")}
                    </button>
                    <button className="icon-btn" title={tl("Supprimer")} disabled={busy} onClick={() => remove(v)}>
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
