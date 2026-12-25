import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowLeft, Ban, Camera, Check, ChevronRight, ClipboardCheck, ClipboardList, Coins, Download, Eraser, MapPinOff, Play, Plus, Printer, RotateCcw, Search, ShieldCheck, TrendingDown, TrendingUp,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { CameraScanner } from "../components/CameraScanner";
import { HelpTip } from "../components/Help";
import { Badge, Empty, Field, Loading, Modal, PageHeader, StatCard, Thumb } from "../components/ui";
import { blocShort, csvMoney, dateTime, locationText, money, parseNumber, qty, toCsv } from "../lib/format";
import { exportCsv } from "../lib/files";
import { getLang, tl, tm } from "../lib/i18n";
import { printHtml } from "../lib/receipt";
import { variantLabel } from "../lib/variants";
import { every, isPhoneLike } from "../lib/visibility";
import type { Category, Inventory, InventoryOverview, InventoryReview, InventoryRow, InventorySheet, Packaging, ReviewLine, StorePlanData } from "../types";

type Item = { name: string; color: string | null; size: string | null };
const itemName = (i: Item) => [i.name, variantLabel(i, getLang())].filter(Boolean).join(" — ");
const invName = (i: Inventory) => (i.scope === "all" ? tl("Toute la boutique") : tm(i.name));
const rowKey = (r: InventoryRow) => `${r.product_id}-${r.variant_id ?? 0}-${r.location_id ?? 0}`;
const place = (r: InventoryRow, short = false) => (r.fixture_id ? locationText({ bloc: r.fixture_code, etage: r.etage, rangee: r.rangee, fixture_name: r.fixture_name }, short) : tl("Sans emplacement"));
const htmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="inv-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Inventaire guidé : liste, comptage meuble par meuble, écarts. L'adresse garde l'étape (retour du téléphone). */
export default function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const { user } = useApp();
  const id = Number(params.get("id")) || null;
  const view = params.get("view");
  const go = (next: Record<string, string>) => setParams(next);
  if (id && view === "review" && user?.role !== "cashier") return <Review id={id} onBack={(open) => go(open ? { id: String(id) } : {})} />;
  if (id) return <CountView key={id} id={id} place={params.get("f")} go={(extra) => go(extra ? { id: String(id), ...extra } : {})} />;
  return <InventoryList open={(i, review) => go({ id: String(i), ...(review ? { view: "review" } : {}) })} />;
}

// ───────────── Liste et nouveau ─────────────

function InventoryList({ open }: { open: (id: number, review: boolean) => void }) {
  const { user, toast } = useApp();
  const manager = user?.role !== "cashier";
  const [list, setList] = useState<Inventory[] | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => {
    api.inventoryList().then(setList).catch((e) => { toast.error(e); setList([]); });
  }, [toast]);
  useEffect(load, [load]);
  if (!list) return <Loading />;
  const current = list.filter((i) => i.status === "open");
  const past = list.filter((i) => i.status !== "open");

  return (
    <div className="page">
      <PageHeader
        help="inventory"
        title={tl("Inventaire guidé")}
        subtitle={tl("Comptez meuble par meuble, à plusieurs et sans fermer la boutique ; un responsable valide les écarts.")}
        actions={manager ? <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} />  {tl("Nouvel inventaire")}</button> : undefined}
      />
      {current.length === 0 && (
        <div className="card">
          <Empty title={tl("Aucun inventaire en cours")}>
            {manager ? tl("Commencez par un seul meuble : quelques minutes suffisent, et la vente continue.") : tl("Un responsable ouvre l'inventaire ; il apparaît alors ici.")}
          </Empty>
        </div>
      )}
      <div className="inv-cards">
        {current.map((i) => (
          <div className="card inv-card" key={i.id}>
            <div className="card-header">
              <h3>{invName(i)}</h3>
              <Badge tone="success">{tl("En cours")}</Badge>
            </div>
            <Progress done={i.counted} total={i.total} />
            <p className="muted small">{tl("{0} ligne(s) comptée(s) sur {1}", [i.counted, i.total])} · {i.number} · {dateTime(i.created_at)}{i.created_by_name && ` · ${i.created_by_name}`}</p>
            <div className="row-end">
              {manager && <button className="btn" onClick={() => open(i.id, true)}><ClipboardCheck size={16} />  {tl("Écarts")}</button>}
              <button className="btn btn-primary" onClick={() => open(i.id, false)}><Play size={16} />  {tl("Compter")}</button>
            </div>
          </div>
        ))}
      </div>
      {manager && past.length > 0 && (
        <>
          <h3 className="section-title">{tl("Inventaires terminés")}</h3>
          <div className="card no-pad">
            <table className="table">
              <thead>
                <tr><th>{tl("Inventaire")}</th><th>{tl("Terminé le")}</th><th>{tl("Par")}</th><th className="num">{tl("Manquants")}</th><th className="num">{tl("Surplus")}</th><th></th></tr>
              </thead>
              <tbody>
                {past.map((i) => (
                  <tr key={i.id} onDoubleClick={() => open(i.id, true)}>
                    <td><strong>{invName(i)}</strong><div className="muted small mono">{i.number}</div></td>
                    <td className="nowrap">{dateTime(i.closed_at)}</td>
                    <td>{i.closed_by_name ?? "—"}</td>
                    {i.status === "applied" ? (
                      <>
                        <td className="num text-danger">{i.missing_value ? money(-i.missing_value) : "—"}</td>
                        <td className="num text-success">{i.surplus_value ? money(i.surplus_value) : "—"}</td>
                      </>
                    ) : (
                      <td className="num" colSpan={2}><Badge>{tl("Abandonné")}</Badge></td>
                    )}
                    <td className="actions"><button className="btn btn-sm" onClick={() => open(i.id, true)}>{tl("Voir")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {creating && <CreateModal onClose={() => setCreating(false)} onCreated={(i) => open(i.id, false)} />}
    </div>
  );
}

const SCOPES = [
  { id: "fixture", label: tl("Un meuble") },
  { id: "floor", label: tl("Un niveau") },
  { id: "category", label: tl("Une catégorie") },
  { id: "all", label: tl("Toute la boutique") },
] as const;

function CreateModal({ onClose, onCreated }: { onClose: () => void; onCreated: (i: Inventory) => void }) {
  const { toast } = useApp();
  const [plan, setPlan] = useState<StorePlanData | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [scope, setScope] = useState<Inventory["scope"]>("fixture");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([api.planGet(), api.listCategories()])
      .then(([p, c]) => {
        setPlan(p);
        setCategories(c);
        // Boutique sans plan : on compte par catégorie.
        if (!p.fixtures.some((f) => f.product_count > 0)) setScope("category");
      })
      .catch(toast.error);
  }, [toast]);
  const options = useMemo(() => {
    if (!plan) return [];
    if (scope === "floor") return plan.floors.map((f) => ({ id: f.id, label: tm(f.name) }));
    if (scope === "category") return categories.map((c) => ({ id: c.id, label: c.path }));
    if (scope === "fixture") {
      return plan.fixtures
        .filter((f) => f.product_count > 0)
        .map((f) => ({ id: f.id, label: `${blocShort(f.code)} · ${tm(f.name)} (${f.product_count})` }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    }
    return [];
  }, [plan, categories, scope]);

  const submit = async () => {
    setBusy(true);
    try {
      onCreated(await api.inventoryCreate({ scope, scope_id: scope === "all" ? null : Number(target) }));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={<><ClipboardList size={18} />  {tl("Nouvel inventaire")}</>}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || (scope !== "all" && !target)} onClick={submit}>{tl("Commencer")}</button>
        </>
      }
    >
      <div className="inv-scopes" role="radiogroup" aria-label={tl("Que voulez-vous compter ?")}>
        {SCOPES.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={scope === s.id} className={`btn ${scope === s.id ? "btn-primary" : ""}`} onClick={() => { setScope(s.id); setTarget(""); }}>
            {s.label}
          </button>
        ))}
      </div>
      {scope !== "all" && (
        <Field label={scope === "fixture" ? tl("Meuble") : scope === "floor" ? tl("Niveau") : tl("Catégorie")} hint={plan && options.length === 0 ? tl("Rien à choisir ici : comptez par catégorie ou toute la boutique.") : undefined}>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{tl("Choisir…")}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </Field>
      )}
      <p className="muted small">{tl("La vente continue pendant le comptage : seul l'écart trouvé au moment où vous comptez sera appliqué. Comptez plutôt quand il y a peu de clients.")}</p>
    </Modal>
  );
}

// ───────────── Compter ─────────────

type Target = { rows: InventoryRow[]; packaging?: Packaging | null; elsewhere?: boolean };

function CountView({ id, place: where, go }: { id: number; place: string | null; go: (extra?: Record<string, string>) => void }) {
  const { user, toast, settings } = useApp();
  const manager = user?.role !== "cashier";
  const [data, setData] = useState<InventoryOverview | null>(null);
  const [sheet, setSheet] = useState<InventorySheet | null>(null);
  const [todo, setTodo] = useState(true);
  const [search, setSearch] = useState("");
  const [camera, setCamera] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    api.inventoryOverview(id).then((d) => live && setData(d)).catch((e) => { toast.error(e); if (live) go(); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);
  // Plusieurs personnes comptent en même temps : l'avancement se met à jour tout seul.
  useEffect(() => every(20_000, refresh), [refresh]);

  const text = search.trim();
  useEffect(() => {
    if (!where && !text) return setSheet(null);
    let live = true;
    const t = setTimeout(() => {
      api
        .inventorySheet(id, { ...(where === "none" ? { unplaced: true } : where ? { fixture_id: Number(where) } : {}), ...(text ? { search: text } : { todo }) })
        .then((s) => live && setSheet(s))
        .catch(toast.error);
    }, text ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [id, where, todo, text, tick, toast]);

  /** Code scanné : l'article à la place où l'on se trouve, sinon à sa place prévue. */
  const scan = async (code: string): Promise<boolean> => {
    try {
      const found = await api.scanCode(code);
      if (!found) {
        toast.error(tl("Code inconnu : {0}", [code]));
        return false;
      }
      const all = (await api.inventorySheet(id, { product_id: found.product.id })).rows.filter((r) => !found.variant || r.variant_id === found.variant.id);
      if (all.length === 0) {
        toast.error(tl("« {0} » n'est pas dans cet inventaire.", [found.product.name]));
        return false;
      }
      const here = all.filter((r) => (where === "none" ? !r.fixture_id : String(r.fixture_id) === where));
      setCamera(false);
      setTarget({ rows: here.length ? here : all, packaging: found.packaging, elsewhere: !!where && here.length === 0 });
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    }
  };
  const submitSearch = async () => {
    if (!text) return;
    // Douchette : le code tapé suivi d'Entrée ouvre directement l'article.
    if (/^[\w-]{4,}$/.test(text) && /\d/.test(text)) {
      if (await scan(text)) setSearch("");
    } else if (sheet?.rows.length === 1) setTarget({ rows: sheet.rows });
  };

  if (!data) return <Loading />;
  const inv = data.inventory;
  const fixtures = [...data.fixtures].sort((a, b) =>
    a.fixture_id === null ? 1 : b.fixture_id === null ? -1 : (a.code ?? "").localeCompare(b.code ?? "", undefined, { numeric: true }),
  );
  const current = where ? fixtures.find((f) => (where === "none" ? f.fixture_id === null : String(f.fixture_id) === where)) : undefined;
  const fixtureLabel = (f: { fixture_id: number | null; code: string | null; name: string | null }) => (f.fixture_id ? `${blocShort(f.code ?? "")} · ${tm(f.name ?? "")}` : tl("Sans emplacement"));

  const saved = (row: InventoryRow, next: boolean) => {
    refresh();
    // Enchaîner : l'article suivant à compter sur la même feuille.
    const list = sheet?.rows ?? [];
    const after = next && where ? list.slice(list.findIndex((r) => rowKey(r) === rowKey(row)) + 1).find((r) => r.quantity === null || r.recount) : undefined;
    setTarget(after ? { rows: [after] } : null);
  };

  const printSheets = async () => {
    try {
      const { rows } = await api.inventorySheet(id, { full: true, ...(where === "none" ? { unplaced: true } : where ? { fixture_id: Number(where) } : {}) });
      const groups = new Map<string, InventoryRow[]>();
      for (const r of rows) groups.set(String(r.fixture_id ?? "none"), [...(groups.get(String(r.fixture_id ?? "none")) ?? []), r]);
      printHtml(
        [...groups.values()]
          .map((g, i) => `
          <div class="report-print"${i ? ' style="break-before: page"' : ""}>
            <h1>${htmlEsc(settings.shop_name)} — ${tl("Feuille de comptage")}</h1>
            <p>${htmlEsc(fixtureLabel({ fixture_id: g[0].fixture_id, code: g[0].fixture_code, name: g[0].fixture_name }))} · ${inv.number} · ${tl("Compté par : ____________  Le : ____________")}</p>
            <table><thead><tr><th>${tl("Case")}</th><th>${tl("Article")}</th><th>${tl("Code-barres")}</th><th>${tl("Unité")}</th><th style="width:28%">${tl("Quantité comptée")}</th></tr></thead><tbody>
            ${g.map((r) => `<tr><td>${htmlEsc([r.etage && tl("É{0}", [r.etage]), r.rangee && tl("C{0}", [r.rangee])].filter(Boolean).join(" · "))}</td><td>${htmlEsc(itemName(r))}</td><td>${htmlEsc(r.barcode ?? "")}</td><td>${htmlEsc(r.unit)}</td><td></td></tr>`).join("")}
            </tbody></table>
          </div>`)
          .join(""),
      );
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="page">
      <PageHeader
        help="inventory"
        title={current ? fixtureLabel(current) : invName(inv)}
        subtitle={current ? tl("{0} ligne(s) comptée(s) sur {1}", [current.counted, current.total]) : `${inv.number} · ${tl("{0} ligne(s) comptée(s) sur {1}", [inv.counted, inv.total])}`}
        actions={
          <>
            <button className="btn" onClick={() => (where ? go({}) : go())}><ArrowLeft size={16} />  {where ? tl("Tous les meubles") : tl("Inventaires")}</button>
            {manager && <button className="btn" onClick={printSheets}><Printer size={16} />  {tl("Feuille à imprimer")}</button>}
            {manager && !where && <button className="btn btn-primary" onClick={() => go({ view: "review" })}><ClipboardCheck size={16} />  {tl("Écarts et validation")}</button>}
          </>
        }
      />
      <Progress done={current ? current.counted : inv.counted} total={current ? current.total : inv.total} />
      <div className="toolbar inv-bar">
        <div className="search-box">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submitSearch()} placeholder={tl("Scanner ou chercher un article…")} autoFocus={!isPhoneLike()} />
        </div>
        <button className="btn btn-primary" onClick={() => setCamera(true)}><Camera size={16} />  {tl("Scanner")}</button>
        {where && !text && (
          <label className="check"><input type="checkbox" checked={todo} onChange={(e) => setTodo(e.target.checked)} />  {tl("Reste à compter")}</label>
        )}
        {where && <HelpTip k="inventory_count" side="left" />}
      </div>

      {!where && !text ? (
        <div className="inv-fixtures">
          {fixtures.map((f) => (
            <button key={f.fixture_id ?? "none"} className={`inv-fixture ${f.counted === f.total ? "done" : ""}`} onClick={() => go({ f: f.fixture_id ? String(f.fixture_id) : "none" })}>
              <span className="inv-code">{f.fixture_id ? blocShort(f.code ?? "") : <MapPinOff size={18} />}</span>
              <span className="inv-fixture-text">
                <strong>{f.fixture_id ? tm(f.name ?? "") : tl("Sans emplacement")}</strong>
                <span className="muted small">
                  {tl("{0} sur {1}", [f.counted, f.total])}{f.floor_name && ` · ${tm(f.floor_name)}`}
                  {f.recount > 0 && <span className="text-danger"> · {tl("{0} à recompter", [f.recount])}</span>}
                </span>
                <Progress done={f.counted} total={f.total} />
              </span>
              {f.counted === f.total ? <Check size={18} className="text-success" /> : <ChevronRight size={18} className="muted" />}
            </button>
          ))}
        </div>
      ) : !sheet ? (
        <Loading />
      ) : sheet.rows.length === 0 ? (
        <div className="card">
          <Empty title={text ? tl("Aucun article trouvé") : todo ? tl("Tout est compté ici") : tl("Aucun article")}>
            {!text && todo && where && <button className="btn" onClick={() => go({})}>{tl("Meuble suivant")}</button>}
          </Empty>
        </div>
      ) : (
        <div className="card no-pad inv-rows">
          {sheet.rows.map((r) => (
            <button key={rowKey(r)} className="inv-row" onClick={() => setTarget({ rows: [r] })}>
              <Thumb imageId={r.image_id} name={r.name} size={40} />
              <span className="inv-row-text">
                <strong>{itemName(r)}</strong>
                <span className="muted small">
                  {where && r.fixture_id ? [r.etage && tl("Étage {0}", [r.etage]), r.rangee && tl("Case {0}", [r.rangee])].filter(Boolean).join(" · ") : place(r)}
                  {r.places > 1 && ` · ${tl("rangé à {0} endroits", [r.places])}`}
                </span>
              </span>
              {r.recount ? (
                <Badge tone="warning">{tl("À recompter")}</Badge>
              ) : r.quantity !== null ? (
                <Badge tone="success">{qty(r.quantity)} {r.unit}</Badge>
              ) : (
                <span className="inv-todo">{tl("Compter")}</span>
              )}
            </button>
          ))}
          {sheet.total > sheet.rows.length && <p className="muted small inv-more">{tl("{0} lignes en tout : cherchez ou scannez l'article.", [sheet.total])}</p>}
        </div>
      )}

      {camera && <CameraScanner title={tl("Scanner un article")} onCode={scan} onClose={() => setCamera(false)} />}
      {target && target.rows.length > 1 && (
        <Modal title={target.rows[0].name} onClose={() => setTarget(null)} width={480}>
          <p className="muted small">{tl("Que comptez-vous ?")}</p>
          <div className="inv-rows">
            {target.rows.map((r) => (
              <button key={rowKey(r)} className="inv-row" onClick={() => setTarget({ rows: [r], packaging: target.packaging })}>
                <span className="inv-row-text"><strong>{variantLabel(r, getLang()) || place(r)}</strong>{(r.color || r.size) && <span className="muted small">{place(r)}</span>}</span>
                {r.recount ? <Badge tone="warning">{tl("À recompter")}</Badge> : r.quantity !== null ? <Badge tone="success">{qty(r.quantity)}</Badge> : <ChevronRight size={18} className="muted" />}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {target && target.rows.length === 1 && (
        <CountModal
          key={rowKey(target.rows[0])}
          inventory={id}
          row={target.rows[0]}
          packaging={target.packaging}
          elsewhere={target.elsewhere}
          canNext={!!where}
          onClose={() => setTarget(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}

function CountModal({ inventory, row, packaging, elsewhere, canNext, onClose, onSaved }: {
  inventory: number;
  row: InventoryRow;
  packaging?: Packaging | null;
  elsewhere?: boolean;
  canNext: boolean;
  onClose: () => void;
  onSaved: (row: InventoryRow, next: boolean) => void;
}) {
  const { toast, user } = useApp();
  const counted = row.quantity !== null;
  const [add, setAdd] = useState(false);
  const [units, setUnits] = useState("");
  const [packs, setPacks] = useState<string[]>(() => row.packagings.map((p) => (packaging && p.name === packaging.name && p.quantity === packaging.quantity ? "1" : "")));
  const [busy, setBusy] = useState(false);
  const num = (s: string) => (s.trim() === "" ? 0 : parseNumber(s));
  const total = row.packagings.reduce((s, p, i) => s + num(packs[i] ?? "") * p.quantity, num(units));
  const typed = units.trim() !== "" || packs.some((p) => p.trim() !== "");
  const ok = typed && Number.isFinite(total) && total >= 0 && num(units) >= 0 && packs.every((p) => num(p) >= 0);
  const ref = { inventory_id: inventory, product_id: row.product_id, variant_id: row.variant_id, location_id: row.location_id };

  const run = async (action: () => Promise<unknown>, next: boolean) => {
    setBusy(true);
    try {
      await action();
      onSaved(row, next);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  const save = (next: boolean) => run(() => api.inventoryCount({ ...ref, quantity: total, add: counted && add }), next);

  return (
    <Modal
      title={itemName(row)}
      onClose={onClose}
      width={460}
      footer={
        <>
          {counted && (user?.role !== "cashier" || row.user_id === user.id) && (
            <button className="btn" disabled={busy} onClick={() => run(() => api.inventoryUncount(ref), false)}><Eraser size={15} />  {tl("Effacer")}</button>
          )}
          {canNext && <button className="btn" disabled={!ok || busy} onClick={() => save(false)}>{tl("Enregistrer")}</button>}
          <button className="btn btn-primary" disabled={!ok || busy} onClick={() => save(canNext)}><Check size={16} />  {canNext ? tl("Suivant") : tl("Enregistrer")}</button>
        </>
      }
    >
      <form className="inv-form" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) save(canNext); }}>
        <p className="muted small inv-where">{place(row)}</p>
        {elsewhere && <div className="alert alert-info">{tl("D'après le plan, cet article est rangé ici : {0}.", [place(row)])}</div>}
        {!row.fixture_id && <p className="muted small">{tl("Article sans emplacement : comptez tout ce qu'il y a dans la boutique et la réserve.")}</p>}
        {row.places > 1 && <div className="alert alert-info">{tl("Rangé à {0} endroits : comptez chacun d'eux, sinon l'article reste incomplet.", [row.places])}</div>}
        {row.recount && <div className="alert alert-warning">{tl("Le stock a bougé pendant le comptage : comptez de nouveau tout ce qu'il y a à cette place.")}</div>}
        {counted && !row.recount && (
          <>
            <div className="alert alert-success">{tl("Déjà compté : {0} {1}", [qty(row.quantity!), row.unit])}{row.user_name && ` · ${row.user_name}`}</div>
            <div className="segmented">
              <button type="button" className={add ? "" : "active"} onClick={() => setAdd(false)}><RotateCcw size={14} />  {tl("Recompter")}</button>
              <button type="button" className={add ? "active" : ""} onClick={() => setAdd(true)}><Plus size={14} />  {tl("Ajouter")}</button>
            </div>
          </>
        )}
        {row.packagings.map((p, i) => (
          <Field key={i} label={`${p.name} (${qty(p.quantity)} ${row.unit})`}>
            <input className="input-lg" inputMode="decimal" placeholder="0" value={packs[i] ?? ""} onChange={(e) => setPacks((l) => l.map((v, k) => (k === i ? e.target.value : v)))} />
          </Field>
        ))}
        <Field label={row.packagings.length ? tl("Au détail ({0})", [row.unit]) : tl("Quantité ({0})", [row.unit])}>
          <input className="input-lg" inputMode="decimal" placeholder="0" value={units} onChange={(e) => setUnits(e.target.value)} autoFocus />
        </Field>
        <div className="kv kv-strong"><span>{tl("Total")}</span><span>{ok ? `${qty(total + (counted && add ? row.quantity! : 0))} ${row.unit}` : "—"}</span></div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ───────────── Écarts et validation ─────────────

function Review({ id, onBack }: { id: number; onBack: (open: boolean) => void }) {
  const { toast, askPin, confirm, settings, user } = useApp();
  const [r, setR] = useState<InventoryReview | null>(null);
  const [recount, setRecount] = useState<InventoryRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const load = useCallback(() => {
    api.inventoryReview(id).then(setR).catch((e) => { toast.error(e); onBack(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(load, [load]);
  if (!r) return <Loading />;
  const inv = r.inventory;
  const open = inv.status === "open";
  const of = (s: ReviewLine["status"]) => r.lines.filter((l) => l.status === s);
  const diffs = of("diff").sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0));
  const [redo, missing, uncounted] = [of("recount"), of("incomplete"), of("uncounted")];
  const signed = (n: number) => `${n > 0 ? "+" : ""}${qty(n)}`;

  const act = async (fn: () => Promise<InventoryReview | void>, done: string) => {
    setBusy(true);
    try {
      const next = await fn();
      if (next) setR(next);
      toast.success(done);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const zero = async (list: ReviewLine[]) => {
    const names = list.slice(0, 5).map(itemName).join(", ") + (list.length > 5 ? "…" : "");
    if (!(await confirm({ title: tl("Mettre à zéro"), message: tl("Vous avez cherché et il n'y en a plus aucun : {0}. Leur stock passera à zéro à la validation.", [names]), danger: true, confirmLabel: tl("Mettre à zéro") }))) return;
    act(() => api.inventoryZero(id, list.map((l) => ({ product_id: l.product_id, variant_id: l.variant_id }))), tl("Comptés à zéro."));
  };
  const apply = async () => {
    const left = redo.length + missing.length + r.uncounted;
    const pin = await askPin({
      title: tl("Valider l'inventaire"),
      level: "manager",
      message: (
        <>
          {tl("{0} article(s) à corriger. Le stock change tout de suite et l'inventaire ne pourra plus être modifié.", [diffs.length])}
          {left > 0 && <> <strong>{tl("{0} article(s) pas entièrement comptés ne changeront pas.", [left])}</strong></>}
          {starting && <> {tl("Stock de départ : les écarts ne seront pas comptés dans le bénéfice.")}</>}
        </>
      ),
    });
    if (pin) act(() => api.inventoryApply(id, pin, starting), tl("Inventaire validé : le stock est corrigé."));
  };
  const cancel = async () => {
    if (!(await confirm({ title: tl("Abandonner l'inventaire"), message: tl("Le stock ne changera pas, et ce qui a été compté ne servira pas."), danger: true, confirmLabel: tl("Abandonner") }))) return;
    await act(() => api.inventoryCancel(id), tl("Inventaire abandonné."));
    onBack(false);
  };
  const openRecount = async (l: ReviewLine) => {
    try {
      setRecount((await api.inventorySheet(id, { product_id: l.product_id })).rows.filter((x) => x.variant_id === l.variant_id));
    } catch (e) {
      toast.error(e);
    }
  };

  const STATUS: Record<ReviewLine["status"], string> = { diff: tl("Écart"), recount: tl("À recompter"), incomplete: tl("Incomplet"), uncounted: tl("Non compté") };
  const doExport = async () => {
    const dec = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));
    const csv = toCsv(
      [tl("Article"), tl("État"), tl("Stock attendu"), tl("Compté"), tl("Écart"), tl("Unité"), tl("Valeur au prix d'achat")],
      r.lines.map((l) => [itemName(l), STATUS[l.status], dec(l.expected), dec(l.counted), dec(l.diff), l.unit, l.value === null ? "" : csvMoney(l.value)]),
    );
    try {
      if (await exportCsv(`inventaire-${inv.number}.csv`, csv)) toast.success(tl("Export terminé."));
    } catch (e) {
      toast.error(e);
    }
  };
  const doPrint = () =>
    printHtml(`
      <div class="report-print">
        <h1>${htmlEsc(settings.shop_name)} — ${tl("Inventaire {0}", [inv.number])}</h1>
        <p>${htmlEsc(invName(inv))} · ${open ? tl("en cours") : inv.status === "applied" ? tl("validé le {0} par {1}", [dateTime(inv.closed_at), htmlEsc(inv.closed_by_name ?? "—")]) : tl("abandonné")}</p>
        <p>${tl("Articles comptés : {0}, dont justes : {1}", [r.counted, r.exact])} · ${tl("Manquants : {0}", [money(r.missing_value)])} · ${tl("Surplus : {0}", [money(r.surplus_value)])}</p>
        <table><thead><tr><th>${tl("Article")}</th><th>${tl("État")}</th><th>${tl("Attendu")}</th><th>${tl("Compté")}</th><th>${tl("Écart")}</th><th>${tl("Valeur")}</th></tr></thead><tbody>
        ${[...diffs, ...redo, ...missing, ...uncounted].map((l) => `<tr><td>${htmlEsc(itemName(l))}</td><td>${STATUS[l.status]}</td><td>${qty(l.expected)} ${htmlEsc(l.unit)}</td><td>${l.counted === null ? "" : qty(l.counted)}</td><td>${l.diff === null ? "" : signed(l.diff)}</td><td>${l.value === null ? "" : money(l.value)}</td></tr>`).join("")}
        </tbody></table>
      </div>`);

  /** Où l'article est rangé, et ce qui y a été compté. */
  const places = (l: ReviewLine): ReactNode =>
    l.places.length > 0 && (
      <div className="muted small">
        {l.places.map((p, i) => (
          <span key={i}>{i > 0 && " · "}{p.bloc ? locationText(p, true) : tl("Sans emplacement")} : {p.quantity === null ? <strong>{tl("à compter")}</strong> : p.recount ? <strong>{tl("à recompter")}</strong> : qty(p.quantity)}</span>
        ))}
      </div>
    );
  const simple = (title: string, hint: string, list: ReviewLine[], actions: (l: ReviewLine) => ReactNode, head?: ReactNode, count = list.length) =>
    list.length > 0 && (
      <div className="card no-pad">
        <div className="card-header inv-section"><h3>{title} ({count})</h3>{head}</div>
        <p className="muted small inv-hint">{hint}</p>
        <div className="inv-rows">
          {list.slice(0, 200).map((l) => (
            <div key={`${l.product_id}-${l.variant_id ?? 0}`} className="inv-row static">
              <span className="inv-row-text"><strong>{itemName(l)}</strong>{open ? places(l) : l.counted !== null && <span className="muted small">{tl("compté : {0}", [qty(l.counted)])}</span>}</span>
              {open && <span className="nowrap muted small">{tl("stock : {0} {1}", [qty(l.expected), l.unit])}</span>}
              {open && actions(l)}
            </div>
          ))}
          {list.length > 200 && <p className="muted small inv-more">{tl("… et {0} autre(s) article(s)", [count - 200])}</p>}
        </div>
      </div>
    );

  return (
    <div className="page">
      <PageHeader
        help="inventory"
        title={tl("Écarts : {0}", [invName(inv)])}
        subtitle={open ? `${inv.number} · ${tl("{0} ligne(s) comptée(s) sur {1}", [inv.counted, inv.total])}` : `${inv.number} · ${inv.status === "applied" ? tl("validé le {0} par {1}", [dateTime(inv.closed_at), inv.closed_by_name ?? "—"]) : tl("abandonné le {0}", [dateTime(inv.closed_at)])}`}
        actions={
          <>
            <button className="btn" onClick={() => onBack(open)}><ArrowLeft size={16} />  {open ? tl("Continuer à compter") : tl("Inventaires")}</button>
            <button className="btn" onClick={doExport}><Download size={16} />  {tl("Exporter")}</button>
            <button className="btn" onClick={doPrint}><Printer size={16} />  {tl("Imprimer")}</button>
            {open && <button className="btn btn-danger-outline" disabled={busy} onClick={cancel}><Ban size={16} />  {tl("Abandonner")}</button>}
            {open && <button className="btn btn-primary" disabled={busy || r.counted === 0} onClick={apply}><ShieldCheck size={16} />  {tl("Valider")}</button>}
          </>
        }
      />
      <div className="stats inv-stats">
        <StatCard label={tl("Articles comptés")} value={r.counted} hint={tl("dont {0} sans écart", [r.exact])} icon={<ClipboardCheck size={18} />} />
        <StatCard label={tl("Manquants")} value={money(-r.missing_value)} icon={<TrendingDown size={18} />} tone={r.missing_value ? "danger" : "default"} hint={tl("au prix d'achat")} />
        <StatCard label={tl("Surplus")} value={money(r.surplus_value)} icon={<TrendingUp size={18} />} hint={tl("au prix d'achat")} />
        <StatCard label={tl("Écart total")} value={money(r.surplus_value - r.missing_value)} icon={<Coins size={18} />} tone="accent" />
      </div>

      {open && r.counted > 0 && (
        <label className="check inv-start">
          <input type="checkbox" checked={starting} onChange={(e) => setStarting(e.target.checked)} />
          <span>{tl("C'est mon stock de départ (premier inventaire)")}<br /><span className="muted small">{tl("À cocher si vous saisissez votre stock pour la première fois : les écarts ne sont pas des pertes, ils ne changeront pas le bénéfice.")}</span></span>
        </label>
      )}
      {inv.status === "applied" && inv.in_profit !== undefined && (
        <p className="muted small">
          {inv.in_profit ? tl("Les écarts de cet inventaire comptent dans le bénéfice.") : tl("Stock de départ : les écarts de cet inventaire ne comptent pas dans le bénéfice.")}{" "}
          {user?.role === "admin" && (
            <button className="link-btn" disabled={busy} onClick={() => act(() => api.inventorySetInProfit(id, !inv.in_profit), tl("Bénéfice mis à jour."))}>
              {inv.in_profit ? tl("C'était mon stock de départ") : tl("Les compter")}
            </button>
          )}
        </p>
      )}

      <div className="card no-pad">
        <div className="card-header inv-section"><h3>{tl("Écarts")} ({diffs.length})</h3></div>
        {diffs.length === 0 ? (
          <Empty title={r.counted ? tl("Aucun écart : tout est juste") : tl("Rien n'est encore entièrement compté")} />
        ) : (
          <div className="inv-rows">
            {diffs.map((l) => (
              <div key={`${l.product_id}-${l.variant_id ?? 0}`} className="inv-row static">
                <span className="inv-row-text">
                  <strong>{itemName(l)}</strong>
                  <span className="muted small">{tl("compté {0} pour {1} attendu(s)", [qty(l.counted ?? 0), qty(l.expected)])}</span>
                  {l.places.length > 1 && places(l)}
                  {open && l.sold_after && (l.diff ?? 0) < 0 && <span className="small text-warning">{tl("Vendu juste après le comptage : il était peut-être déjà dans un panier.")}</span>}
                </span>
                <span className={`inv-diff ${(l.diff ?? 0) < 0 ? "text-danger" : "text-success"}`}>
                  <strong>{signed(l.diff ?? 0)} {l.unit}</strong>
                  <span className="small">{money(l.value ?? 0)}</span>
                </span>
                {open && <button className="icon-btn" title={tl("Recompter")} onClick={() => openRecount(l)}><RotateCcw size={16} /></button>}
              </div>
            ))}
          </div>
        )}
      </div>
      {simple(tl("À recompter"), tl("Le stock a bougé pendant le comptage (vente entre deux places, perte ou correction) : l'écart serait faux."), redo, (l) => <button className="btn btn-sm" onClick={() => openRecount(l)}>{tl("Recompter")}</button>)}
      {simple(
        open ? tl("Incomplets") : tl("Non appliqués"),
        open ? tl("Ces articles sont rangés à plusieurs endroits et il manque une place.") : tl("Ces articles n'étaient pas entièrement comptés à la validation : leur stock n'a pas changé."),
        missing,
        (l) => <><button className="btn btn-sm" onClick={() => openRecount(l)}>{tl("Compter")}</button><button className="btn btn-sm" onClick={() => zero([l])}>{tl("Zéro ailleurs")}</button></>,
      )}
      {simple(
        tl("Non comptés"),
        tl("Leur stock ne changera pas. S'il n'y en a vraiment plus, mettez-les à zéro."),
        uncounted,
        (l) => <><button className="btn btn-sm" onClick={() => openRecount(l)}>{tl("Compter")}</button><button className="btn btn-sm" onClick={() => zero([l])}>{tl("Zéro")}</button></>,
        r.uncounted === uncounted.length && uncounted.length > 1 && <button className="btn btn-sm" disabled={busy} onClick={() => zero(uncounted)}>{tl("Tout mettre à zéro")}</button>,
        r.uncounted,
      )}

      {recount && recount.length > 1 && (
        <Modal title={itemName(recount[0])} onClose={() => { setRecount(null); load(); }} width={480}>
          <p className="muted small">{tl("Comptez chaque place, l'une après l'autre.")}</p>
          <div className="inv-rows">
            {recount.map((x) => (
              <button key={rowKey(x)} className="inv-row" onClick={() => setRecount([x])}>
                <span className="inv-row-text"><strong>{place(x)}</strong></span>
                {x.recount ? <Badge tone="warning">{tl("À recompter")}</Badge> : x.quantity !== null ? <Badge tone="success">{qty(x.quantity)}</Badge> : <ChevronRight size={18} className="muted" />}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {recount && recount.length === 1 && (
        <CountModal
          key={rowKey(recount[0])}
          inventory={id}
          row={recount[0]}
          canNext={false}
          onClose={() => setRecount(null)}
          onSaved={async (row) => {
            load();
            // Article à plusieurs places : on revient au choix tant qu'il en reste.
            const rows = row.places > 1 ? (await api.inventorySheet(id, { product_id: row.product_id }).catch(() => null))?.rows.filter((x) => x.variant_id === row.variant_id) : undefined;
            setRecount(rows?.some((x) => x.recount || x.quantity === null) ? rows : null);
          }}
        />
      )}
    </div>
  );
}
