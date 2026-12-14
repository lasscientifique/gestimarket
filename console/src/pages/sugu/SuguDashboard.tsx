import { RefreshCw } from "lucide-react";
import type { Me, Nav } from "../../App";
import { rpc } from "../../lib/sb";
import { money } from "../../lib/fmt";
import { Badge, ErrorBox, Spinner, Stat, useLoad } from "../../ui";

type Dash = {
  buyers: { total: number; new_month: number };
  shops: { total: number; online: number; verified: number; new_month: number };
  orders: { today: number; month: number; sales_today: number; sales_month: number; commission_month: number; in_progress: number };
  todo: {
    payouts: number; payouts_amount: number; refunds: number; refunds_amount: number;
    disputes: number; disputes_open: number; verifications: number; brands: number;
  };
  settings: { payment_test_mode: boolean; ai_search: boolean; commission_rate: number };
};

export function SuguDashboard({ me, nav }: { me: Me; nav: Nav }) {
  const { data: d, error, busy, reload } = useLoad(() => rpc<Dash>("sugu_console_dashboard"), []);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!d) return <Spinner />;
  const money_ = me.role !== "assistance";
  const help = me.role !== "paiements";

  return (
    <div className="stack-lg">
      <div className="page-head">
        <p className="muted">
          Sugu Eden aujourd'hui.{" "}
          {d.settings.payment_test_mode && <Badge tone="warning">Paiements en mode test</Badge>}{" "}
          <Badge tone={d.settings.ai_search ? "success" : "default"}>Recherche IA {d.settings.ai_search ? "allumée" : "en pause"}</Badge>
        </p>
        <button className="btn btn-sm" onClick={reload} disabled={busy}>
          <RefreshCw size={15} /> Actualiser
        </button>
      </div>

      <h3 className="card-title">À faire</h3>
      <div className="stats">
        {money_ && (
          <Stat label="Retraits à payer" value={d.todo.payouts} tone={d.todo.payouts ? "danger" : "success"}
            hint={d.todo.payouts ? money(d.todo.payouts_amount) : "aucun vendeur en attente"} onClick={() => nav("sugu-money", "payouts")} />
        )}
        {money_ && (
          <Stat label="Remboursements à faire" value={d.todo.refunds} tone={d.todo.refunds ? "danger" : "success"}
            hint={d.todo.refunds ? money(d.todo.refunds_amount) : "aucune cliente en attente"} onClick={() => nav("sugu-money", "refunds")} />
        )}
        {help && (
          <Stat label="Litiges à trancher" value={d.todo.disputes} tone={d.todo.disputes ? "danger" : "success"}
            hint={`${d.todo.disputes_open} en cours entre cliente et vendeur`} onClick={() => nav("sugu-disputes")} />
        )}
        {help && (
          <Stat label="Papiers à vérifier" value={d.todo.verifications} tone={d.todo.verifications ? "warning" : "default"}
            hint="pièce d'identité et selfie" onClick={() => nav("sugu-shops", "pending")} />
        )}
        <Stat label="Marques proposées" value={d.todo.brands} tone={d.todo.brands ? "warning" : "default"} hint="page Catalogue (lot 2)" />
      </div>

      <h3 className="card-title">Activité</h3>
      <div className="stats">
        <Stat label="Commandes aujourd'hui" value={d.orders.today} hint={money(d.orders.sales_today)} />
        <Stat label="Commandes du mois" value={d.orders.month} tone="info" hint={money(d.orders.sales_month)} />
        <Stat label="En cours de livraison" value={d.orders.in_progress} hint="à confirmer, prêtes ou en route" />
        <Stat label="Commission du mois" value={money(d.orders.commission_month)} tone="success"
          hint={`commandes livrées · taux ${Math.round(Number(d.settings.commission_rate ?? 0) * 1000) / 10} %`} />
        <Stat label="Boutiques en ligne" value={d.shops.online} hint={`${d.shops.total} en tout · ${d.shops.verified} vérifiée(s)`} onClick={() => nav("sugu-shops")} />
        <Stat label="Clientes" value={d.buyers.total} hint={`${d.buyers.new_month} nouvelle(s) ce mois`} />
      </div>
    </div>
  );
}
