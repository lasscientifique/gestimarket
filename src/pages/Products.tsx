import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Search, Pencil, Archive, Tags, Box, Download, Wand2, Trash2, Upload, Printer, MapPin, Package, Camera, ShoppingBag, Palette, PackagePlus, EyeOff } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { Badge, Empty, Field, ImageField, LocationBadge, Modal, PageHeader, Thumb, useShowMore } from "../components/ui";
import { ImportModal } from "../components/ImportModal";
import { LabelsModal } from "../components/LabelsModal";
import { LocationSelect } from "../components/LocationSelect";
import { CategorySelect, categoryPath } from "../components/CategorySelect";
import { HelpTip } from "../components/Help";
import { CameraScanner } from "../components/CameraScanner";
import { exportCsv } from "../lib/files";
import { csvMoney, currencySymbol, dateOnly, daysUntil, minorToInput, money, parseNumber, percent, qty, taxRates, toCsv, toMinor, UNIT_GROUPS } from "../lib/format";
import type { Category, FreeItem, Location, Packaging, Product, Shape3d, Supplier } from "../types";
import { tl } from "../lib/i18n";
import { useLicense } from "../lib/license";
import { SuguPicker } from "../components/SuguPicker";
import { ProductPhotos } from "../components/ProductPhotos";
import { Product3D, heightOf, heightText } from "../components/Product3D";
import { VariantsEditor, rowsFromVariants, rowsToInput, variantsNeedPin, type VariantRow } from "../components/Variants";

const PrepareProducts = lazy(() => import("../components/PrepareProducts"));

export default function ProductsPage() {
  const { toast, confirm, askPin, showPlace } = useApp();
  // Sugu Eden (formules PRO et BUSINESS) : publication des produits choisis sur la place de marché d'Eden Dev.
  const suguAllowed = !!useLicense()?.features.includes("sugu");
  const navigate = useNavigate();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [filter, setFilter] = useState<"" | "low" | "unplaced" | "nocat" | "archived" | "sugu">("");
  const [classify, setClassify] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [modal, setModal] = useState<null | "new" | "import" | "labels" | "3d" | Product>(null);
  const shown = useShowMore(products, `${search}|${categoryId}|${filter}`);
  // Articles vendus à la caisse sans fiche (article libre) : le gestionnaire crée leur fiche ou les ignore.
  const [freeItems, setFreeItems] = useState<FreeItem[]>([]);
  const [freeAll, setFreeAll] = useState(false);
  const [freeCreate, setFreeCreate] = useState<FreeItem | null>(null);
  const loadFree = useCallback(() => {
    api.listFreeItems().then(setFreeItems).catch(() => setFreeItems([]));
  }, []);
  useEffect(loadFree, [loadFree]);
  const freeDone = async (item: FreeItem, created: boolean) => {
    try {
      await api.freeItemsDone(item.key, created);
      if (!created) toast.success(tl("« {0} » retiré de la liste.", [item.name]));
    } catch (e) {
      if (!created) toast.error(e);
    }
    loadFree();
  };

  const load = useCallback(() => {
    api
      .listProducts({
        search,
        category_id: categoryId,
        low_stock: filter === "low",
        without_location: filter === "unplaced",
        without_category: filter === "nocat",
        include_inactive: filter === "archived",
        sugu_incomplete: filter === "sugu",
        limit: 5000,
      })
      .then(setProducts)
      .catch(toast.error);
  }, [search, categoryId, filter, toast]);

  const loadRefs = useCallback(() => {
    api.listCategories().then(setCategories).catch(toast.error);
    api.listSuppliers().then(setSuppliers).catch(toast.error);
    api.listLocations().then(setLocations).catch(toast.error);
  }, [toast]);

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(loadRefs, [loadRefs]);

  const archive = async (p: Product) => {
    if (!(await confirm({ title: tl("Archiver le produit"), message: tl("« {0} » ne sera plus proposé à la vente. L'historique est conservé.", [p.name]), confirmLabel: tl("Archiver"), danger: true })))
      return;
    try {
      const pin = await askPin({ title: tl("Archiver le produit"), level: "manager" });
      if (!pin) return;
      await api.archiveProduct(p.id, pin);
      toast.success(tl("Produit archivé."));
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allSelected = products.length > 0 && products.every((p) => selected.has(p.id));

  const suguPublish = async (on: boolean) => {
    try {
      const n = await api.suguPublish([...selected], on);
      toast.success(on ? tl("{0} produit(s) seront publiés sur Sugu Eden.", [n]) : tl("{0} produit(s) seront retirés de Sugu Eden.", [n]));
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  const selectedProducts = products.filter((p) => selected.has(p.id));

  const doExport = async () => {
    const csv = toCsv(
      ["Code-barres", "Référence", "Désignation", "Marque", "Catégorie", "Unité", "Prix d'achat", "Prix de vente", "TVA %", "Stock", "Seuil d'alerte", "Bloc", "Étage", "Rangée", "Péremption", "Fournisseur", "Actif"],
      products.map((p) => [
        p.barcode,
        p.sku,
        p.name,
        p.brand,
        categoryPath(p),
        p.unit,
        csvMoney(p.purchase_price),
        csvMoney(p.sale_price),
        p.tax_rate,
        String(p.stock).replace(".", ","),
        String(p.min_stock).replace(".", ","),
        p.bloc,
        p.etage,
        p.rangee,
        p.expiry_date ? dateOnly(p.expiry_date) : "",
        p.supplier_name,
        p.active ? "oui" : "non",
      ]),
    );
    try {
      if (await exportCsv("produits.csv", csv)) toast.success(tl("Export terminé."));
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="page">
      <PageHeader
        help="products"
        title={tl("Produits")}
        subtitle={tl("{0} produit(s)", [products.length])}
        actions={
          <>
            <button className="btn" onClick={() => setModal("import")}><Upload size={16} />  {tl("Importer")}</button>
            <HelpTip k="import" />
            <button className="btn" onClick={doExport}><Download size={16} />  {tl("Exporter")}</button>
            <button className="btn" onClick={() => navigate("/categories")}><Tags size={16} />  {tl("Catégories")}</button>
            <HelpTip k="categories" />
            <button className="btn" onClick={() => setModal("3d")} title={tl("Photos, formes et tailles des articles dans les rayons en 3D")}><Box size={16} />  {tl("Préparer la 3D")}</button>
            <button className="btn btn-primary" onClick={() => setModal("new")}><Plus size={16} />  {tl("Nouveau produit")}</button>
          </>
        }
      />

      <div className="toolbar">
        <div className="search-box">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Nom, code-barres, marque, référence ou catégorie…")} autoFocus />
        </div>
        <CategorySelect categories={categories} value={categoryId} onChange={setCategoryId} emptyLabel={tl("Toutes les catégories")} />
        <div className="segmented inline-seg">
          <button className={filter === "" ? "active" : ""} onClick={() => setFilter("")}>{tl("Actifs")}</button>
          <button className={filter === "low" ? "active" : ""} onClick={() => setFilter("low")}>{tl("Stock bas")}</button>
          <button className={filter === "unplaced" ? "active" : ""} onClick={() => setFilter("unplaced")}>{tl("Non rangés")}</button>
          <button className={filter === "nocat" ? "active" : ""} onClick={() => setFilter("nocat")}>{tl("Sans catégorie")}</button>
          <button className={filter === "archived" ? "active" : ""} onClick={() => setFilter("archived")}>{tl("+ Archivés")}</button>
          {suguAllowed && (
            <button className={filter === "sugu" ? "active" : ""} onClick={() => setFilter("sugu")} title={tl("Produits publiés sur Sugu Eden sans classement ou sans photo")}>
              <ShoppingBag size={13} />  {tl("Sugu : à compléter")}
            </button>
          )}
        </div>
      </div>

      {selected.size > 0 && (
        <div className="selection-bar">
          <strong>{selected.size}  {tl("sélectionné(s)")}</strong>
          <button className="btn btn-sm" onClick={() => setModal("labels")}><Printer size={14} />  {tl("Imprimer les étiquettes")}</button>
          <HelpTip k="labels" />
          <HelpTip k="bulk_location" />
          <BulkLocation
            locations={locations}
            onApply={async (loc) => {
              try {
                await api.assignLocation(loc, [...selected]);
                toast.success(tl("Emplacement appliqué."));
                load();
                loadRefs();
              } catch (e) {
                toast.error(e);
              }
            }}
          />
          {suguAllowed && (
            <>
              <button className="btn btn-sm" onClick={() => suguPublish(true)}><ShoppingBag size={14} />  {tl("Publier sur Sugu Eden")}</button>
              <button className="btn btn-sm" onClick={() => suguPublish(false)}>{tl("Retirer de Sugu Eden")}</button>
              <button className="btn btn-sm" onClick={() => setClassify(true)}>{tl("Classer sur Sugu Eden")}</button>
            </>
          )}
          <button className="btn btn-sm" onClick={() => setSelected(new Set())}>{tl("Désélectionner")}</button>
        </div>
      )}

      {freeItems.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h3><PackagePlus size={18} />  {tl("À enregistrer")} <Badge tone="warning">{freeItems.length}</Badge></h3>
            <span className="muted small">{tl("Articles vendus à la caisse sans fiche produit (article libre). Créez leur fiche pour suivre leur stock et leur marge.")}</span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>{tl("Article")}</th>
                <th className="num">{tl("Quantité vendue")}</th>
                <th className="num">{tl("Montant")}</th>
                <th className="num">{tl("Dernier prix")}</th>
                <th>{tl("Dernière vente")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {(freeAll ? freeItems : freeItems.slice(0, 5)).map((i) => (
                <tr key={i.key}>
                  <td>
                    <strong>{i.name}</strong>
                    <div className="muted small mono">{i.code ?? tl("sans code-barres")} · {tl("{0} vente(s)", [i.times])}</div>
                  </td>
                  <td className="num">{qty(i.quantity)}</td>
                  <td className="num">{money(i.amount)}</td>
                  <td className="num">{money(i.last_price)}</td>
                  <td>{dateOnly(i.last_sold_at)}</td>
                  <td className="actions">
                    <button className="btn btn-sm btn-primary" onClick={() => setFreeCreate(i)}><Plus size={14} />  {tl("Créer la fiche")}</button>
                    <button className="btn btn-sm" title={tl("Ne plus proposer cet article (sa vente reste dans l'historique)")} onClick={() => freeDone(i, false)}>
                      <EyeOff size={14} />  {tl("Ignorer")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {freeItems.length > 5 && (
            <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => setFreeAll((v) => !v)}>
              {freeAll ? tl("Voir moins") : tl("Voir les {0} articles", [freeItems.length])}
            </button>
          )}
        </div>
      )}

      <div className="card no-pad">
        {products.length === 0 ? (
          <Empty title={tl("Aucun produit")}>{tl("Créez un produit ou importez votre catalogue depuis Excel.")}</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(products.map((p) => p.id)))} />
                </th>
                <th>{tl("Produit")}</th>
                <th>{tl("Catégorie")}</th>
                <th>{tl("Emplacement")}</th>
                <th className="num">{tl("Prix d'achat")}</th>
                <th className="num">{tl("Prix de vente")}</th>
                <th className="num">{tl("Marge")}</th>
                <th className="num">{tl("Stock")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.visible.map((p) => {
                // Marge hors TVA : la taxe payée par le client revient à l'État.
                const net = p.sale_price / (1 + (p.tax_rate || 0) / 100);
                const margin = net - p.purchase_price;
                const rate = net > 0 ? (margin / net) * 100 : 0;
                const days = p.expiry_date ? daysUntil(p.expiry_date) : null;
                return (
                  <tr key={p.id} className={`${!p.active ? "row-cancelled" : ""} ${selected.has(p.id) ? "row-selected" : ""}`} onDoubleClick={() => setModal(p)}>
                    <td><input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} /></td>
                    <td>
                      <div className="cell-product">
                        <Thumb imageId={p.image_id} name={p.name} color={p.category_color} size={40} />
                        <div>
                          <strong>{p.name}</strong>
                          {p.sugu_publish && p.active && (
                            <span className="sugu-mark" title={tl("Publié sur Sugu Eden")}><ShoppingBag size={13} /></span>
                          )}
                          <div className="muted small mono">
                            {p.barcode ?? tl("sans code-barres")}
                            {p.sku && <> · {p.sku}</>}
                            {p.brand && <> · {p.brand}</>}
                            {p.packagings.length > 0 && <Badge tone="info"><Package size={11} /> {p.packagings.map((k) => k.name).join(", ")}</Badge>}
                            {p.variants.length > 0 && <Badge tone="info"><Palette size={11} /> {tl("{0} couleurs / tailles", [p.variants.length])}</Badge>}
                            {days !== null && days <= 30 && (
                              <Badge tone={days < 0 ? "danger" : "warning"}>{days < 0 ? tl("Périmé") : tl("Périme dans {0} j", [days])}</Badge>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      {p.category_name ? (
                        <span className="cat"><span className="dot" style={{ background: p.category_color ?? "#999" }} />{categoryPath(p)}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td><LocationBadge p={p} short onOpen={() => showPlace(p)} /></td>
                    <td className="num">{money(p.purchase_price)}</td>
                    <td className="num"><strong>{money(p.sale_price)}</strong></td>
                    <td className={`num ${margin < 0 ? "text-danger" : ""}`}>{percent(rate)}</td>
                    <td className="num">
                      {!p.track_stock ? (
                        <span className="muted">{tl("non suivi")}</span>
                      ) : (
                        <Badge tone={p.stock <= 0 ? "danger" : p.stock <= p.min_stock ? "warning" : "success"}>
                          {qty(p.stock)} {p.unit}
                        </Badge>
                      )}
                    </td>
                    <td className="actions">
                      <button className="icon-btn" title={tl("Modifier")} onClick={() => setModal(p)}><Pencil size={16} /></button>
                      {p.active && <button className="icon-btn danger" title={tl("Archiver")} onClick={() => archive(p)}><Archive size={16} /></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {shown.more}
      </div>

      {(modal === "new" || (modal && typeof modal === "object")) && (
        <ProductForm
          product={modal === "new" ? null : (modal as Product)}
          categories={categories}
          suppliers={suppliers}
          locations={locations}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            load();
            loadRefs();
          }}
        />
      )}
      {freeCreate && (
        <ProductForm
          product={null}
          prefill={{ name: freeCreate.name, barcode: freeCreate.code, sale_price: freeCreate.last_price }}
          categories={categories}
          suppliers={suppliers}
          locations={locations}
          onClose={() => setFreeCreate(null)}
          onSaved={() => {
            const item = freeCreate;
            setFreeCreate(null);
            freeDone(item, true);
            load();
            loadRefs();
          }}
        />
      )}
      {modal === "3d" && (
        <Suspense fallback={null}>
          <PrepareProducts
            onClose={(changed) => {
              setModal(null);
              if (changed) load();
            }}
          />
        </Suspense>
      )}
      {modal === "import" && <ImportModal onClose={() => setModal(null)} onDone={() => { load(); loadRefs(); }} />}
      {modal === "labels" && <LabelsModal products={selectedProducts} onClose={() => setModal(null)} />}
      {classify && (
        <ClassifyModal
          products={selectedProducts}
          onClose={() => setClassify(false)}
          onDone={() => {
            setClassify(false);
            load();
          }}
        />
      )}
    </div>
  );
}

/** Même classement Sugu Eden pour les produits choisis (suggestions d'après le premier). */
function ClassifyModal({ products, onClose, onDone }: { products: Product[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = products[0];
  const apply = async () => {
    if (!code) return;
    setBusy(true);
    try {
      const n = await api.suguClassify(products.map((p) => p.id), code);
      toast.success(tl("{0} produit(s) classé(s) sur Sugu Eden.", [n]));
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={tl("Classer sur Sugu Eden ({0} produit(s))", [products.length])} onClose={onClose} width={620}>
      <SuguPicker value={code} onChange={setCode} hint={first ? { name: first.name, aisle: categoryPath(first) ?? "", brand: first.brand ?? "" } : undefined} />
      <div className="row-start" style={{ marginTop: 14 }}>
        <button className="btn btn-primary" disabled={!code || busy} onClick={apply}>{tl("Appliquer")}</button>
        <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
      </div>
    </Modal>
  );
}

function BulkLocation({ locations, onApply }: { locations: Location[]; onApply: (id: number | null) => void }) {
  const [value, setValue] = useState<number | null>(null);
  return (
    <span className="bulk-loc">
      <MapPin size={14} />
      <LocationSelect locations={locations} value={value} onChange={setValue} emptyLabel={tl("Ranger dans…")} />
      <button className="btn btn-sm btn-primary" disabled={!value} onClick={() => onApply(value)}>{tl("Appliquer")}</button>
    </span>
  );
}

function ProductForm({
  product,
  prefill,
  categories,
  suppliers,
  locations,
  onClose,
  onSaved,
}: {
  product: Product | null;
  /** Nouvelle fiche pré-remplie (article libre vendu à la caisse). */
  prefill?: { name: string; barcode: string | null; sale_price: number };
  categories: Category[];
  suppliers: Supplier[];
  locations: Location[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast, settings, askPin, hasFeature } = useApp();
  const suguAllowed = !!useLicense()?.features.includes("sugu");
  const restaurant = settings.business_type === "restaurant";
  const [f, setF] = useState({
    barcode: product?.barcode ?? prefill?.barcode ?? "",
    name: product?.name ?? prefill?.name ?? "",
    description: product?.description ?? "",
    brand: product?.brand ?? "",
    sku: product?.sku ?? "",
    category_id: product?.category_id ?? null,
    supplier_id: product?.supplier_id ?? null,
    location_id: product?.location_id ?? null,
    image_id: product?.image_id ?? null,
    expiry_date: product?.expiry_date ?? "",
    unit: product?.unit ?? (restaurant ? "plat" : "pce"),
    purchase_price: product ? minorToInput(product.purchase_price) : "",
    sale_price: product ? minorToInput(product.sale_price) : prefill ? minorToInput(prefill.sale_price) : "",
    tax_rate: String(product?.tax_rate ?? settings.default_tax_rate ?? "0"),
    min_stock: String(product?.min_stock ?? "0"),
    track_stock: product?.track_stock ?? !restaurant,
    active: product?.active ?? true,
    initial_stock: "",
    wholesale_price: product?.wholesale_price ? minorToInput(product.wholesale_price) : "",
    wholesale_min_qty: product?.wholesale_min_qty ? String(product.wholesale_min_qty).replace(".", ",") : "",
    sugu_publish: product?.sugu_publish ?? false,
    sugu_price: product?.sugu_price ? minorToInput(product.sugu_price) : "",
    sugu_code: product?.sugu_code ?? null,
    sugu_condition: product?.sugu_condition ?? "new",
    sugu_audience: product?.sugu_audience ?? "",
    sugu_keywords: product?.sugu_keywords ?? "",
  });
  const [photos, setPhotos] = useState<number[]>(product?.photos ?? []);
  // Article en 3D : forme et hauteur choisies (vides : automatiques). Absentes si l'appareil serveur est plus ancien.
  const [shape, setShape] = useState<Shape3d | null>(product?.shape3d ?? null);
  const [height, setHeight] = useState(() => heightText(product?.height_cm));
  const shown3d = !product || product.shape3d !== undefined;
  const category = categories.find((c) => c.id === f.category_id);
  // Couleurs et tailles, type de taille (second axe) et liens de vidéos.
  const [variantRows, setVariantRows] = useState<VariantRow[]>(() => rowsFromVariants(product?.variants ?? []));
  const [axis, setAxis] = useState<string | null>(product?.variant_axis ?? null);
  const [variantsOpen, setVariantsOpen] = useState(false);
  const [videos, setVideos] = useState<string[]>(product?.video_links ?? []);
  const [packs, setPacks] = useState<
    (Omit<Packaging, "sale_price" | "quantity" | "wholesale_price" | "wholesale_min_qty"> & { price: string; qty: string; wprice: string; wqty: string })[]
  >(
    (product?.packagings ?? []).map((k) => ({
      ...k,
      price: minorToInput(k.sale_price),
      qty: String(k.quantity).replace(".", ","),
      wprice: k.wholesale_price ? minorToInput(k.wholesale_price) : "",
      wqty: k.wholesale_min_qty ? String(k.wholesale_min_qty).replace(".", ",") : "",
    })),
  );
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<null | "product" | number>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const showPacks = hasFeature("packagings") || packs.length > 0;
  const showVariants = hasFeature("variants") || variantRows.length > 0 || variantsOpen;

  // Nouveau produit : un code-barres interne est proposé d'emblée (remplaçable par un scan).
  useEffect(() => {
    if (!product) api.generateBarcode().then((c) => setF((x) => (x.barcode ? x : { ...x, barcode: c }))).catch(() => undefined);
  }, [product]);

  const cost = toMinor(f.purchase_price || "0");
  const price = toMinor(f.sale_price || "0");
  // Prix saisis hors taxe (paramètre de la boutique) : le prix de vente enregistré reste TTC.
  const enterHt = settings.prices_include_tax === "0";
  const rateNum = parseNumber(f.tax_rate) || 0;
  const [ht, setHt] = useState(() => (product ? minorToInput(Math.round(product.sale_price / (1 + (product.tax_rate || 0) / 100))) : ""));
  const setPriceHt = (value: string, rate = rateNum) => {
    setHt(value);
    setF((x) => ({ ...x, sale_price: value ? minorToInput(Math.round(toMinor(value) * (1 + rate / 100))) : "" }));
  };
  const setRate = (value: string) => {
    set("tax_rate", value);
    if (enterHt && ht) setPriceHt(ht, parseNumber(value) || 0);
  };
  const rates = taxRates(settings.tax_rates);
  // Marge hors TVA : la taxe payée par le client revient à l'État.
  const priceNet = Math.round(price / (1 + rateNum / 100));
  const marginRate = priceNet > 0 ? ((priceNet - cost) / priceNet) * 100 : 0;
  const unitKnown = UNIT_GROUPS.some((g) => g.units.includes(f.unit));

  const submit = async () => {
    if (!f.barcode.trim()) return toast.error(tl("Le code-barres est obligatoire : scannez le produit ou générez un code."));
    const cm = heightOf(height);
    if (Number.isNaN(cm)) return toast.error(tl("La hauteur doit être comprise entre 1 et 300 cm."));
    setBusy(true);
    try {
      // Changer un prix ou désactiver un produit existant demande une confirmation par PIN ; changer le stock ou le
      // prix d'une couleur ou taille aussi (le même code sert aux deux).
      let pin: string | undefined;
      const priceChange = !!product && (cost !== product.purchase_price || price !== product.sale_price || toMinor(f.wholesale_price || "0") !== product.wholesale_price || (product.active && !f.active));
      const variantChange = !!product && variantsNeedPin(product.variants, variantRows);
      if (priceChange || variantChange) {
        const p = await askPin({
          title: priceChange ? tl("Modification de prix") : tl("Couleurs et tailles"),
          level: "manager",
          message: priceChange && product
            ? <>{tl("Prix de vente :")} {money(product.sale_price)} → <strong>{money(price)}</strong>{tl(". Confirmez avec votre code PIN.")}</>
            : tl("Le stock ou le prix de couleurs ou tailles change. Confirmez avec votre code PIN."),
        });
        if (!p) return;
        pin = p;
      }
      const saved = await api.saveProduct(product?.id ?? null, {
        barcode: f.barcode.trim(),
        name: f.name,
        description: f.description.trim() || null,
        brand: f.brand.trim() || null,
        sku: f.sku.trim() || null,
        category_id: f.category_id,
        supplier_id: f.supplier_id,
        location_id: f.location_id,
        image_id: f.image_id,
        expiry_date: f.expiry_date || null,
        unit: f.unit,
        purchase_price: cost,
        sale_price: price,
        tax_rate: parseNumber(f.tax_rate) || 0,
        min_stock: parseNumber(f.min_stock) || 0,
        track_stock: f.track_stock,
        active: f.active,
        // Avec des couleurs ou tailles, le stock est celui de chacune (enregistré ensuite).
        initial_stock: product ? undefined : variantRows.length ? 0 : parseNumber(f.initial_stock) || 0,
        video_links: videos.map((v) => v.trim()).filter(Boolean),
        wholesale_price: toMinor(f.wholesale_price || "0"),
        wholesale_min_qty: parseNumber(f.wholesale_min_qty) || 0,
        packagings: packs
          .filter((k) => k.name.trim())
          .map((k) => ({
            id: k.id,
            name: k.name.trim(),
            quantity: parseNumber(k.qty) || 0,
            barcode: k.barcode?.trim() || null,
            sale_price: toMinor(k.price || "0"),
            wholesale_price: toMinor(k.wprice || "0"),
            wholesale_min_qty: parseNumber(k.wqty) || 0,
          })),
      }, pin);
      // Sugu Eden : publication et prix propre (vide : le prix de vente).
      const suguPrice = f.sugu_price.trim() ? toMinor(f.sugu_price) : null;
      const sugu = {
        on: f.sugu_publish,
        price: suguPrice,
        code: f.sugu_code,
        condition: f.sugu_condition,
        audience: f.sugu_audience || null,
        keywords: f.sugu_keywords.trim() || null,
      };
      const before = {
        on: product?.sugu_publish ?? false,
        price: product?.sugu_price ?? null,
        code: product?.sugu_code ?? null,
        condition: product?.sugu_condition ?? "new",
        audience: product?.sugu_audience ?? null,
        keywords: product?.sugu_keywords ?? null,
      };
      if (JSON.stringify(sugu) !== JSON.stringify(before)) await api.suguProduct(saved.id, sugu);
      // Autres photos (Sugu Eden les montre toutes).
      if (JSON.stringify(photos) !== JSON.stringify(product?.photos ?? [])) await api.productPhotosSet(saved.id, photos);
      if (shape !== (product?.shape3d ?? null) || cm !== (product?.height_cm ?? null)) await api.productShapeSet(saved.id, { shape, height_cm: cm });
      // Couleurs et tailles (après les photos : une couleur montre une des photos du produit).
      const variantsInput = rowsToInput(variantRows);
      const variantAxis = variantRows.length ? axis : null;
      if (
        JSON.stringify(variantsInput) !== JSON.stringify(rowsToInput(rowsFromVariants(product?.variants ?? []))) ||
        variantAxis !== (product?.variant_axis ?? null)
      ) {
        await api.productVariantsSet(saved.id, variantAxis, variantsInput, pin);
      }
      toast.success(product ? tl("Produit modifié.") : tl("Produit créé."));
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const setPack = (i: number, k: string, v: string) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  return (
    <Modal
      title={product ? tl("Modifier « {0} »", [product.name]) : tl("Nouveau produit")}
      onClose={onClose}
      width={880}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={submit}>{tl("Enregistrer")}</button>
        </>
      }
    >
      {scan !== null && (
        <CameraScanner
          title={scan === "product" ? tl("Scanner le code du produit") : tl("Scanner le code du conditionnement")}
          onCode={(c) => (scan === "product" ? set("barcode", c) : setPack(scan, "barcode", c))}
          onClose={() => setScan(null)}
        />
      )}
      <div className="product-form">
        <div className="product-form-side">
          <ImageField value={f.image_id} onChange={(id) => set("image_id", id)} size={180} maxSize={1000} label={tl("Photo principale")} />
          <ProductPhotos value={photos} onChange={setPhotos} />
          {shown3d && (
            <Product3D
              info={{ name: f.name, category: category?.name, parent_category: category?.parent_name, sugu_code: f.sugu_code, color: category?.color }}
              imageId={f.image_id}
              shape={shape}
              height={height}
              onShape={setShape}
              onHeight={setHeight}
            />
          )}
          <div className="side-box">
            <span className="field-label"><MapPin size={14} />  {tl("Emplacement en magasin")}</span>
            <LocationSelect locations={locations} value={f.location_id} onChange={(id) => set("location_id", id)} />
            {locations.length === 0 && <span className="field-hint">{tl("Posez d'abord vos meubles dans « Plan de la boutique ».")}</span>}
          </div>
        </div>
        <div className="form-grid">
          <Field label={tl("Désignation *")} span={2}>
            <input value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus />
          </Field>
          <Field label={<>{tl("Code-barres *")} <HelpTip k="barcode" /></>} hint={tl("Scannez l'emballage (EAN) ou gardez le code interne généré")}>
            <div className="input-group">
              <input className="mono" value={f.barcode} onChange={(e) => set("barcode", e.target.value)} placeholder={tl("Scanner ou saisir")} />
              <button className="btn" type="button" title={tl("Scanner avec la caméra")} onClick={() => setScan("product")}>
                <Camera size={16} />
              </button>
              <button className="btn" type="button" title={tl("Générer un nouveau code interne")} onClick={() => api.generateBarcode().then((c) => set("barcode", c)).catch(toast.error)}>
                <Wand2 size={16} />
              </button>
            </div>
          </Field>
          <Field label={tl("Unité de vente")} hint={tl("Unité de base du stock")}>
            <select value={f.unit} onChange={(e) => set("unit", e.target.value)}>
              {!unitKnown && <option value={f.unit}>{f.unit}</option>}
              {UNIT_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.units.map((u) => <option key={u} value={u}>{u}</option>)}
                </optgroup>
              ))}
            </select>
          </Field>
          {hasFeature("brand") && (
            <Field label={tl("Marque")}>
              <input value={f.brand} onChange={(e) => set("brand", e.target.value)} placeholder={tl("Ex. Uncle Ben's, Nestlé…")} />
            </Field>
          )}
          {hasFeature("sku") && (
            <Field label={<>{tl("Référence interne")} <HelpTip k="sku" /></>}>
              <input className="mono" value={f.sku} onChange={(e) => set("sku", e.target.value)} placeholder={tl("Ex. RIZ-001")} />
            </Field>
          )}
          <Field label={tl("Catégorie / sous-catégorie / famille")}>
            <CategorySelect categories={categories} value={f.category_id} onChange={(id) => set("category_id", id)} activeOnly />
          </Field>
          <Field label={tl("Fournisseur principal")}>
            <select value={f.supplier_id ?? ""} onChange={(e) => set("supplier_id", e.target.value ? Number(e.target.value) : null)}>
              <option value="">{tl("— Aucun —")}</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label={tl("Prix d'achat ({0})", [currencySymbol()])} hint={rateNum > 0 ? tl("Hors TVA si vous la récupérez, sinon le prix payé.") : undefined}>
            <input inputMode="decimal" value={f.purchase_price} onChange={(e) => set("purchase_price", e.target.value)} />
          </Field>
          {enterHt ? (
            <Field label={tl("Prix de vente HT ({0}) *", [currencySymbol()])} hint={price > 0 ? tl("TTC : {0} · marge : {1} ({2})", [money(price), money(priceNet - cost), percent(marginRate)]) : undefined}>
              <input inputMode="decimal" value={ht} onChange={(e) => setPriceHt(e.target.value)} />
            </Field>
          ) : (
            <Field label={tl("Prix de vente TTC ({0}) *", [currencySymbol()])} hint={price > 0 ? (rateNum > 0 ? tl("Marge hors TVA : {0} ({1})", [money(priceNet - cost), percent(marginRate)]) : tl("Marge : {0} ({1})", [money(priceNet - cost), percent(marginRate)])) : undefined}>
              <input inputMode="decimal" value={f.sale_price} onChange={(e) => set("sale_price", e.target.value)} />
            </Field>
          )}
          <Field label={tl("Taxe (%)")} hint={enterHt ? tl("Ajoutée au prix HT") : tl("Prix TTC : la TVA est incluse")}>
            {rates.length ? (
              <select value={f.tax_rate} onChange={(e) => setRate(e.target.value)}>
                {!rates.some((r) => String(r.rate) === String(rateNum)) && <option value={f.tax_rate}>{f.tax_rate} %</option>}
                {rates.map((r) => (
                  <option key={r.name} value={String(r.rate)}>{r.name} ({r.rate} %)</option>
                ))}
              </select>
            ) : (
              <input inputMode="decimal" value={f.tax_rate} onChange={(e) => setRate(e.target.value)} />
            )}
          </Field>
          <Field label={<>{tl("Prix de gros TTC ({0})", [currencySymbol()])} <HelpTip k="wholesale" /></>} hint={tl("Vide : pas de prix de gros")}>
            <input inputMode="decimal" value={f.wholesale_price} onChange={(e) => set("wholesale_price", e.target.value)} placeholder={tl("Ex. prix pour les revendeurs")} />
          </Field>
          {f.wholesale_price && (
            <Field label={tl("Prix de gros à partir de ({0})", [f.unit])} hint={tl("Vide : seulement pour les clients grossistes")}>
              <input inputMode="decimal" value={f.wholesale_min_qty} onChange={(e) => set("wholesale_min_qty", e.target.value)} placeholder="10" />
            </Field>
          )}
          <Field label={tl("Seuil d'alerte de stock")}>
            <input inputMode="decimal" value={f.min_stock} onChange={(e) => set("min_stock", e.target.value)} />
          </Field>
          {(hasFeature("expiry") || f.expiry_date) && (
            <Field label={<>{tl("Date de péremption")} <HelpTip k="expiry" /></>}>
              <input type="date" value={f.expiry_date} onChange={(e) => set("expiry_date", e.target.value)} />
            </Field>
          )}
          {!product && f.track_stock && variantRows.length === 0 && (
            <Field label={tl("Stock initial ({0})", [f.unit])} hint={tl("Ensuite : « Achats / réceptions »")}>
              <input inputMode="decimal" value={f.initial_stock} onChange={(e) => set("initial_stock", e.target.value)} placeholder="0" />
            </Field>
          )}
          {showPacks && (
            <div className="span-2 packs-box">
              <div className="packs-head">
                <span className="field-label"><Package size={14} />  {tl("Conditionnements")} <HelpTip k="packagings" /></span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPacks((l) => [...l, { id: null, name: "", qty: "", price: "", barcode: "", wprice: "", wqty: "" }])}
                >
                  <Plus size={13} />  {tl("Ajouter")}</button>
              </div>
              {packs.length === 0 ? (
                <p className="muted small">{tl("Vendez aussi par carton, sac, pack… Ex. « Carton de 12 » = 12")} {f.unit}{tl(", avec son propre code-barres et son prix.")}</p>
              ) : (
                <table className="table compact">
                  <thead>
                    <tr>
                      <th>{tl("Nom")}</th>
                      <th className="num">{tl("Contient (")}{f.unit})</th>
                      <th>{tl("Code-barres")}</th>
                      <th className="num">{tl("Prix (")}{currencySymbol()})</th>
                      <th className="num">{tl("Gros (prix · à partir de)")}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {packs.map((k, i) => {
                      const q = parseNumber(k.qty) || 0;
                      const unitTotal = q * price;
                      const pp = toMinor(k.price || "0");
                      return (
                        <tr key={i}>
                          <td><input value={k.name} onChange={(e) => setPack(i, "name", e.target.value)} placeholder={tl("Carton de 12")} /></td>
                          <td className="num"><input inputMode="decimal" className="num" style={{ width: 80 }} value={k.qty} onChange={(e) => setPack(i, "qty", e.target.value)} placeholder="12" /></td>
                          <td>
                            <div className="input-group">
                              <input className="mono" value={k.barcode ?? ""} onChange={(e) => setPack(i, "barcode", e.target.value)} placeholder={tl("Auto")} />
                              <button type="button" className="btn btn-sm" title={tl("Scanner")} onClick={() => setScan(i)}><Camera size={13} /></button>
                              <button type="button" className="btn btn-sm" title={tl("Générer")} onClick={() => api.generateBarcode().then((c) => setPack(i, "barcode", c)).catch(toast.error)}><Wand2 size={13} /></button>
                            </div>
                          </td>
                          <td className="num">
                            <input inputMode="decimal" className="num" style={{ width: 100 }} value={k.price} onChange={(e) => setPack(i, "price", e.target.value)} placeholder={unitTotal ? minorToInput(unitTotal) : ""} />
                            {pp > 0 && unitTotal > pp && <div className="muted small">−{money(unitTotal - pp)}  {tl("vs détail")}</div>}
                          </td>
                          <td className="num">
                            <input inputMode="decimal" className="num" style={{ width: 90 }} value={k.wprice} onChange={(e) => setPack(i, "wprice", e.target.value)} placeholder={tl("prix")} />
                            <input inputMode="decimal" className="num" style={{ width: 60, marginLeft: 4 }} value={k.wqty} onChange={(e) => setPack(i, "wqty", e.target.value)} placeholder={tl("qté")} title={tl("Nombre de conditionnements à partir duquel le prix de gros s'applique (vide : clients grossistes)")} />
                          </td>
                          <td><button type="button" className="icon-btn danger" onClick={() => setPacks((l) => l.filter((_, j) => j !== i))}><Trash2 size={14} /></button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {showVariants ? (
            <VariantsEditor
              rows={variantRows}
              axis={axis}
              onChange={setVariantRows}
              onAxis={setAxis}
              photos={[...(f.image_id ? [f.image_id] : []), ...photos]}
              unit={f.unit}
              price={price}
              track={f.track_stock}
            />
          ) : (
            <div className="span-2">
              <button type="button" className="btn btn-sm" onClick={() => setVariantsOpen(true)}>
                <Palette size={14} />  {tl("Ajouter des couleurs ou des tailles")}</button>
            </div>
          )}
          <Field label={tl("Description")} span={2}>
            <textarea rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          {(suguAllowed || f.sugu_publish) && (
            <div className="span-2 sugu-product">
              <label className="check">
                <input type="checkbox" checked={f.sugu_publish} onChange={(e) => set("sugu_publish", e.target.checked)} />
                <ShoppingBag size={15} />  {tl("Publier sur Sugu Eden (la place de marché d'Eden Dev)")}
              </label>
              {f.sugu_publish && (
                <>
                  <Field label={tl("Prix sur Sugu Eden")} hint={tl("Vide : le prix de vente ({0}). Photo, nom, catégorie et disponibilité sont publiés avec.", [money(price)])}>
                    <input inputMode="decimal" className="num" value={f.sugu_price} onChange={(e) => set("sugu_price", e.target.value)} placeholder={minorToInput(price)} />
                  </Field>
                  <Field label={tl("État")}>
                    <select value={f.sugu_condition} onChange={(e) => set("sugu_condition", e.target.value as typeof f.sugu_condition)}>
                      <option value="new">{tl("Neuf")}</option>
                      <option value="used">{tl("Occasion")}</option>
                      <option value="refurbished">{tl("Reconditionné")}</option>
                    </select>
                  </Field>
                  <Field label={tl("Pour qui")}>
                    <select value={f.sugu_audience ?? ""} onChange={(e) => set("sugu_audience", e.target.value as typeof f.sugu_audience)}>
                      <option value="">{tl("Tout le monde")}</option>
                      <option value="women">{tl("Femme")}</option>
                      <option value="men">{tl("Homme")}</option>
                      <option value="unisex">{tl("Homme et femme")}</option>
                      <option value="kids">{tl("Enfant")}</option>
                    </select>
                  </Field>
                  <div className="span-2 sugu-classement">
                    <span className="field-label">{tl("Classement sur Sugu Eden")}</span>
                    <SuguPicker
                      value={f.sugu_code}
                      onChange={(code) => {
                        set("sugu_code", code);
                        // Public proposé d'après la catégorie (Femmes, Hommes, Enfants), s'il n'est pas choisi.
                        const top = code?.split("/")[0];
                        const guess = top === "femmes" ? "women" : top === "hommes" ? "men" : top === "enfants" ? "kids" : "";
                        if (guess && !f.sugu_audience) set("sugu_audience", guess as typeof f.sugu_audience);
                      }}
                      hint={{ name: f.name, aisle: categories.find((c) => c.id === f.category_id)?.path ?? "", brand: f.brand }}
                    />
                  </div>
                  <Field label={tl("Mots-clés de recherche")} span={2} hint={tl("Mots que les acheteurs tapent : « iphone, apple, 128 go ». Séparés par des virgules.")}>
                    <input value={f.sugu_keywords} maxLength={200} onChange={(e) => set("sugu_keywords", e.target.value)} />
                  </Field>
                  <Field label={tl("Vidéos du produit (3 au plus)")} span={2} hint={tl("Copiez le lien d'une vidéo TikTok, YouTube, Facebook ou Instagram : Sugu Eden la montre avec les photos.")}>
                    <div className="video-links">
                      {[...videos, ""].slice(0, 3).map((v, i) => (
                        <input
                          key={i}
                          value={v}
                          maxLength={300}
                          inputMode="url"
                          placeholder="https://www.tiktok.com/@…"
                          onChange={(e) => setVideos((l) => {
                            const next = [...l];
                            next[i] = e.target.value;
                            return next.filter((x, j) => x.trim() || j < next.length - 1);
                          })}
                        />
                      ))}
                    </div>
                  </Field>
                </>
              )}
            </div>
          )}
          <label className="check span-2">
            <input type="checkbox" checked={f.track_stock} onChange={(e) => set("track_stock", e.target.checked)} />
            {tl("Suivre le stock (décocher pour un service, un plat ou un article non stocké)")}</label>
          {product && (
            <label className="check span-2">
              <input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} />  {tl("Produit actif (proposé à la vente)")}</label>
          )}
        </div>
      </div>
    </Modal>
  );
}
