//! Tests d'intégration de la logique métier sur une base SQLite en mémoire.

use rusqlite::Connection;

use crate::db;
use crate::services::*;
use crate::state::SessionUser;

/// PIN de l'administrateur des tests.
const ADMIN_PIN: &str = "258036";

fn setup() -> (Connection, SessionUser) {
    let mut conn = db::open_in_memory().unwrap();
    let admin = auth::initial_setup(
        &mut conn,
        auth::SetupInput {
            shop_name: "Boutique Test".into(),
            shop_phone: None,
            shop_address: None,
            currency_symbol: "FCFA".into(),
            currency_decimals: 0,
            full_name: "Admin Test".into(),
            username: None,
            pin: ADMIN_PIN.into(),
            team: Some(vec![]),
            lang: None,
            country: None,
            currency_code: None,
            currency_position: None,
        },
    )
    .unwrap()
    .user;
    (conn, admin)
}

/// Compte caissier : il ouvre sa caisse et vend.
fn cashier(conn: &Connection, admin: &SessionUser) -> SessionUser {
    let id = users::create(conn, admin, users::UserInput {
        username: Some("caisse".into()), full_name: "Caissière Test".into(), role: "cashier".into(), active: Some(true), pin: Some("4826".into()), internet_access: None,
    }).unwrap();
    SessionUser { id, username: "caisse".into(), full_name: "Caissière Test".into(), role: "cashier".into(), has_pin: false, lang: None }
}

fn product(conn: &mut Connection, user: &SessionUser, name: &str, cost: i64, price: i64, qty: f64) -> i64 {
    catalog::save_product(
        conn,
        user,
        None,
        catalog::ProductInput {
            barcode: None,
            name: name.into(),
            description: None,
            category_id: None,
            supplier_id: None,
            image_id: None,
            location_id: None,
            expiry_date: None,
            unit: None,
            purchase_price: cost,
            sale_price: price,
            tax_rate: Some(18.0),
            min_stock: Some(2.0),
            track_stock: Some(true),
            active: Some(true),
            initial_stock: Some(qty),
            brand: None,
            sku: None,
            packagings: None,
            wholesale_price: None,
            wholesale_min_qty: None,
            video_links: None,
        },
    )
    .unwrap()
    .id
}

fn sale_input(items: Vec<(i64, f64)>, method: &str, paid: i64, customer: Option<i64>) -> sales::SaleInput {
    sales::SaleInput {
        items: items
            .into_iter()
            .map(|(product_id, quantity)| sales::SaleItemInput { product_id, quantity, ..Default::default() })
            .collect(),
        customer_id: customer,
        discount: None,
        payments: if method == "credit" || paid == 0 {
            vec![]
        } else {
            vec![sales::PaymentInput {
                method: method.into(),
                amount: paid,
                reference: if method == "orange_money" { Some(format!("OM{paid}")) } else { None },
                phone: None,
            }]
        },
        note: None,
        client_ref: None,
        discount_pin: None,
        free_pin: None,
        order: None,
    }
}

fn stock_of(conn: &Connection, id: i64) -> f64 {
    catalog::get_product(conn, id).unwrap().stock
}

#[test]
fn login_by_identifier_and_pin() {
    let (conn, _) = setup();
    let admin = auth::account_by_username(&conn, "ADMIN").unwrap().expect("identifiant insensible à la casse");
    assert!(auth::check_pin(&conn, &admin, ADMIN_PIN).unwrap().is_some());
    assert!(auth::check_pin(&conn, &admin, "135790").unwrap().is_none());
    assert!(!auth::needs_setup(&conn).unwrap());
    // PIN : 6 chiffres pour l'administrateur, 4 à 6 pour les autres, jamais trop simple.
    assert!(auth::validate_pin("4826", "admin").is_err());
    assert!(auth::validate_pin("4826", "cashier").is_ok() && auth::validate_pin("482613", "manager").is_ok());
    assert!(auth::validate_pin("123456", "admin").is_err() && auth::validate_pin("1111", "cashier").is_err());
    assert!(auth::validate_pin("12a4", "cashier").is_err() && auth::validate_pin("4826137", "cashier").is_err());
    for _ in 0..50 {
        assert!(auth::validate_pin(&auth::random_pin(4), "cashier").is_ok());
        assert!(auth::validate_pin(&auth::random_pin(6), "admin").is_ok());
    }
    // Plus de mot de passe.
    assert!(auth::login_password(&conn, "admin", "secret123").is_err());
}

#[test]
fn sale_requires_open_cash_session() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let err = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "cash", 3500, None)).unwrap_err();
    assert!(err.to_string().contains("session de caisse"));
}

#[test]
fn full_sale_flow_updates_stock_cash_and_cancel_restores() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let riz = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let huile = product(&mut conn, &admin, "Huile 1L", 900, 1200, 5.0);
    cash::open(&conn, &caisse, 10_000).unwrap();

    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(riz, 2.0), (huile, 1.0)], "cash", 10_000, None)).unwrap();
    assert_eq!(sale.total, 8200);
    assert_eq!(sale.change_due, 1800);
    assert_eq!(sale.cost_total, 6900);
    assert_eq!(sale.items.len(), 2);
    assert!(sale.number.starts_with('V'));
    assert_eq!(stock_of(&conn, riz), 8.0);
    assert_eq!(stock_of(&conn, huile), 4.0);
    // TVA incluse : 8200 * 18 / 118 ≈ 1251
    assert_eq!(sale.tax_total, 1251);

    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.cash_sales, 8200);
    assert_eq!(session.expected_now, 18_200);

    let cancelled = sales::cancel_sale(&mut conn, &admin, sale.id, "Erreur de saisie").unwrap();
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(stock_of(&conn, riz), 10.0);
    assert_eq!(stock_of(&conn, huile), 5.0);
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.expected_now, 10_000);
    assert!(sales::cancel_sale(&mut conn, &admin, sale.id, "encore").is_err());
}

#[test]
fn insufficient_stock_is_rejected() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Sucre", 500, 700, 3.0);
    cash::open(&conn, &caisse, 0).unwrap();
    // Deux lignes du même produit dépassant le stock au total.
    let err = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 2.0), (p, 2.0)], "cash", 5000, None)).unwrap_err();
    assert!(err.to_string().contains("Stock insuffisant"));
    assert_eq!(stock_of(&conn, p), 3.0, "rien ne doit être écrit en cas d'erreur");
}

#[test]
fn credit_sale_respects_limit_and_payments_reduce_debt() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Lait", 400, 600, 50.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let client = partners::save_customer(
        &conn,
        &admin,
        None,
        partners::CustomerInput { name: "Awa".into(), phone: None, email: None, address: None, notes: None, credit_limit: Some(5000), wholesale: None },
    )
    .unwrap();

    // Paiement partiel : 1000 en espèces, le reste (2000) à crédit.
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 5.0)], "cash", 1000, Some(client.id))).unwrap();
    assert_eq!(sale.credit_amount, 2000);
    assert_eq!(partners::get_customer(&conn, client.id).unwrap().balance, 2000);

    // Sans client, un paiement insuffisant est refusé.
    assert!(sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "cash", 100, None)).is_err());

    // Dépassement du plafond (2000 + 3600 > 5000).
    assert!(sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 6.0)], "credit", 0, Some(client.id))).is_err());

    // Espèces : refusées sans caisse ouverte (l'argent entre dans son tiroir)
    let pay = |m: &str| partners::CustomerPaymentInput { customer_id: client.id, amount: 1500, method: m.into(), reference: None, phone: None, note: None };
    assert!(partners::record_payment(&mut conn, &admin, pay("cash")).is_err());
    let c = partners::record_payment(
        &mut conn,
        &caisse,
        partners::CustomerPaymentInput { customer_id: client.id, amount: 1500, method: "cash".into(), reference: None, phone: None, note: None },
    )
    .unwrap();
    assert_eq!(c.balance, 500);
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.expected_now, 1000 + 1500);
    assert_eq!(partners::statement(&conn, client.id).unwrap().len(), 2);
}

#[test]
fn purchase_increases_stock_with_weighted_average_cost() {
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Savon", 100, 200, 10.0);
    let supplier = partners::save_supplier(
        &conn,
        &admin,
        None,
        partners::SupplierInput { name: "Grossiste SA".into(), contact: None, phone: None, email: None, address: None, notes: None },
    )
    .unwrap();
    let purchase = purchases::create_purchase(
        &mut conn,
        &admin,
        purchases::PurchaseInput {
            supplier_id: Some(supplier),
            items: vec![purchases::PurchaseItemInput { product_id: p, quantity: 10.0, unit_cost: 160, expiry_date: Some("2030-01-15".into()), variant_id: None }],
            note: None,
            update_costs: Some(true),
            new_sale_prices: Some(vec![(p, 250)]),
            payment: None,
            invoice_number: None,
            due_on: None,
        },
    )
    .unwrap();
    assert_eq!(purchase.total, 1600);
    let prod = catalog::get_product(&conn, p).unwrap();
    assert_eq!(prod.stock, 20.0);
    assert_eq!(prod.purchase_price, 130, "CMUP = (10×100 + 10×160) / 20");
    assert_eq!(prod.sale_price, 250);
    assert_eq!(prod.supplier_id, Some(supplier));
    assert_eq!(prod.expiry_date.as_deref(), Some("2030-01-15"));
}

#[test]
fn stock_adjustment_and_movements() {
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Biscuits", 50, 100, 20.0);
    let s = stock::adjust(
        &mut conn,
        &admin,
        stock::AdjustInput { product_id: p, mode: "set".into(), quantity: 17.0, kind: "adjustment".into(), note: Some("Inventaire".into()), variant_id: None },
    )
    .unwrap();
    assert_eq!(s, 17.0);
    stock::adjust(
        &mut conn,
        &admin,
        stock::AdjustInput { product_id: p, mode: "remove".into(), quantity: 2.0, kind: "loss".into(), note: None, variant_id: None },
    )
    .unwrap();
    let moves = stock::list_movements(&conn, &stock::MovementFilter { product_id: Some(p), ..Default::default() }).unwrap();
    assert_eq!(moves.len(), 3); // initial + ajustement + perte
    assert_eq!(moves[0].stock_after, 15.0);
    let summary = stock::summary(&conn).unwrap();
    assert_eq!(summary.value_cost, 750);
}

#[test]
fn cash_session_close_computes_difference() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Pain", 150, 250, 100.0);
    cash::open(&conn, &caisse, 5000).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 4.0)], "cash", 1000, None)).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 2.0)], "mobile_money", 500, None)).unwrap();
    cash::add_movement(&conn, &caisse, cash::CashMovementInput { kind: "out".into(), amount: 2000, reason: "Achat sacs".into(), ..Default::default() }).unwrap();
    let closed = cash::close(&conn, &caisse, cash::CloseInput { counted_amount: 3900, note: None }).unwrap();
    assert_eq!(closed.expected_amount, Some(4000));
    assert_eq!(closed.difference, Some(-100));
    assert_eq!(closed.mobile_money_sales, 500);
    assert!(cash::current_session(&conn, &caisse).unwrap().is_none());
}

#[test]
fn reports_and_barcodes() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Café", 1000, 1500, 10.0);
    cash::open(&conn, &caisse, 0).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 2.0)], "card", 3000, None)).unwrap();
    let dash = reports::dashboard(&conn, &admin).unwrap();
    assert_eq!(dash.today_revenue, 3000);
    assert_eq!(dash.today_margin, 542, "3 000 − 458 de TVA − 2 000 d'achat");
    assert_eq!(dash.daily.len(), 14);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let report = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!(report.revenue, 3000);
    assert_eq!(report.top_products[0].quantity, 2.0);
    assert_eq!(report.by_payment[0].label, "card");

    let code = catalog::generate_barcode(&conn).unwrap();
    assert_eq!(code.len(), 13);
    assert_eq!(catalog::ean13_check_digit("400638133393"), 1); // EAN réel : 4006381333931
    assert_ne!(catalog::generate_barcode(&conn).unwrap(), code);
}

#[test]
fn users_keep_at_least_one_admin() {
    let (conn, admin) = setup();
    let cashier_id = users::create(
        &conn,
        &admin,
        users::UserInput { username: Some("fatou".into()), full_name: "Fatou".into(), role: "cashier".into(), active: Some(true), pin: Some("4826".into()), internet_access: None },
    )
    .unwrap();
    assert!(cashier_id > 0);
    let err = users::update(
        &conn,
        &admin,
        admin.id,
        users::UserInput { username: None, full_name: "Admin".into(), role: "manager".into(), active: Some(true), pin: None, internet_access: None },
    );
    assert!(err.is_err());
    let fatou = auth::account_by_username(&conn, "fatou").unwrap().unwrap();
    assert!(auth::check_pin(&conn, &fatou, "4826").unwrap().is_some());
}


#[test]
fn split_payment_cash_and_orange_money_with_unique_reference() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Lait en poudre", 2000, 2500, 20.0);
    cash::open(&conn, &caisse, 5000).unwrap();
    let pay = |method: &str, amount: i64, reference: Option<&str>| sales::PaymentInput {
        method: method.into(),
        amount,
        reference: reference.map(String::from),
        phone: Some("70 00 00 00".into()),
    };
    let mut input = sale_input(vec![(p, 4.0)], "cash", 0, None); // total 10 000
    input.payments = vec![pay("orange_money", 6000, Some("MP2610.1234.A1")), pay("cash", 5000, None)];
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(sale.total, 10_000);
    assert_eq!(sale.payment_method, "mixed");
    assert_eq!(sale.change_due, 1000, "6000 OM + 5000 espèces → 1000 rendus");
    assert_eq!(sale.payments.len(), 2);
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.cash_sales, 4000);
    assert_eq!(session.orange_money_sales, 6000);
    assert_eq!(session.expected_now, 9000);

    // Même ID de transaction réutilisé → refusé.
    let mut again = sale_input(vec![(p, 1.0)], "cash", 0, None);
    again.payments = vec![pay("orange_money", 2500, Some("mp2610.1234.a1"))];
    let err = sales::create_sale(&mut conn, &caisse, again).unwrap_err();
    assert!(err.to_string().contains("déjà été utilisé"), "{err}");

    // Orange Money sans ID de transaction → refusé (paramètre par défaut).
    let mut no_ref = sale_input(vec![(p, 1.0)], "cash", 0, None);
    no_ref.payments = vec![pay("orange_money", 2500, None)];
    assert!(sales::create_sale(&mut conn, &caisse, no_ref).is_err());

    // Paiement électronique supérieur au total → refusé.
    let mut over = sale_input(vec![(p, 1.0)], "cash", 0, None);
    over.payments = vec![pay("orange_money", 3000, Some("X1"))];
    assert!(sales::create_sale(&mut conn, &caisse, over).is_err());

    // Recherche d'une vente par ID de transaction et liste de rapprochement.
    let found = sales::list_sales(&conn, &sales::SaleFilter { search: Some("1234.A1".into()), ..Default::default() }).unwrap();
    assert_eq!(found.len(), 1);
    let om = sales::list_electronic(&conn, &sales::ElectronicFilter { method: Some("orange_money".into()), ..Default::default() }).unwrap();
    assert_eq!(om.len(), 1);
    assert_eq!(om[0].amount, 6000);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let report = reports::sales_report(&conn, &today, &today).unwrap();
    assert!(report.by_payment.iter().any(|b| b.label == "orange_money" && b.amount == 6000));
}

#[test]
fn configured_mobile_operator_payment() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Riz 1 kg", 500, 800, 50.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let ops = r#"[{"id":"wave","name":"Wave","require_ref":true},{"id":"moov","name":"Moov Money","enabled":false}]"#;
    let mut values = std::collections::BTreeMap::new();
    values.insert("mobile_operators".to_string(), ops.to_string());
    settings::update(&mut conn, &admin, values).unwrap();
    // Liste illisible ou identifiant en double → refusée.
    let mut bad = std::collections::BTreeMap::new();
    bad.insert("mobile_operators".to_string(), r#"[{"id":"wave","name":"A"},{"id":"wave","name":"B"}]"#.to_string());
    assert!(settings::update(&mut conn, &admin, bad).is_err());

    let pay = |method: &str, reference: Option<&str>| sales::PaymentInput {
        method: method.into(),
        amount: 800,
        reference: reference.map(String::from),
        phone: None,
    };
    let mut ok = sale_input(vec![(p, 1.0)], "cash", 0, None);
    ok.payments = vec![pay("mm:wave", Some("T-WAVE-1"))];
    let sale = sales::create_sale(&mut conn, &caisse, ok).unwrap();
    assert_eq!(sale.payment_method, "mm:wave");

    // ID de transaction exigé, opérateur désactivé ou inconnu → refusé.
    for (method, reference) in [("mm:wave", None), ("mm:moov", Some("T2")), ("mm:mtn", Some("T3"))] {
        let mut input = sale_input(vec![(p, 1.0)], "cash", 0, None);
        input.payments = vec![pay(method, reference)];
        assert!(sales::create_sale(&mut conn, &caisse, input).is_err(), "{method}");
    }
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.mobile_money_sales, 800);
    let wave = sales::list_electronic(&conn, &sales::ElectronicFilter { method: Some("mm:wave".into()), ..Default::default() }).unwrap();
    assert_eq!(wave.len(), 1);
}

#[test]
fn locations_assignment_and_search() {
    let (mut conn, admin) = setup();
    let created = locations::generate(
        &mut conn,
        &admin,
        locations::GenerateInput { bloc: "2".into(), bloc_to: None, etage_from: 1, etage_to: 2, rangee_from: 1, rangee_to: 5, label: Some("Boissons".into()) },
    )
    .unwrap();
    assert_eq!(created, 10);
    let all = locations::list(&conn).unwrap();
    assert_eq!(all.len(), 10);
    let target = all.iter().find(|l| l.etage == "2" && l.rangee == "4").unwrap().id;
    let p = product(&mut conn, &admin, "Jus d'orange 1L", 600, 900, 12.0);
    locations::assign(&mut conn, &admin, Some(target), vec![p]).unwrap();
    let found = catalog::list_products(&conn, &catalog::ProductFilter { search: Some("orange jus".into()), ..Default::default() }).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].bloc.as_deref(), Some("2"));
    assert_eq!(found[0].etage.as_deref(), Some("2"));
    assert_eq!(found[0].rangee.as_deref(), Some("4"));
    let in_bloc = catalog::list_products(&conn, &catalog::ProductFilter { bloc: Some("2".into()), ..Default::default() }).unwrap();
    assert_eq!(in_bloc.len(), 1);
    // Suppression de l'emplacement : le produit n'est plus rangé mais existe toujours.
    locations::delete(&conn, &admin, target).unwrap();
    assert_eq!(catalog::get_product(&conn, p).unwrap().location_id, None);
}

#[test]
fn import_products_creates_and_updates() {
    let (mut conn, admin) = setup();
    let row = |code: &str, name: &str, price: i64, stock: f64| catalog::ImportRow {
        barcode: Some(code.into()),
        name: name.into(),
        category: Some("Épicerie".into()),
        subcategory: Some("Condiments".into()),
        unit: None,
        purchase_price: Some(price - 100),
        sale_price: Some(price),
        tax_rate: None,
        stock: Some(stock),
        min_stock: Some(2.0),
        bloc: Some("1".into()),
        etage: Some("1".into()),
        rangee: Some("3".into()),
        expiry_date: None,
        brand: None,
        sku: None,
    };
    let r = catalog::import_products(&mut conn, &admin, vec![row("111", "Sel 1kg", 300, 10.0), row("222", "Poivre", 500, 4.0)]).unwrap();
    assert_eq!((r.created, r.updated, r.errors.len()), (2, 0, 0));
    let r = catalog::import_products(&mut conn, &admin, vec![row("111", "Sel fin 1kg", 350, 7.0)]).unwrap();
    assert_eq!((r.created, r.updated), (0, 1));
    let sel = catalog::find_by_barcode(&conn, "111").unwrap().unwrap();
    assert_eq!(sel.name, "Sel fin 1kg");
    assert_eq!(sel.sale_price, 350);
    assert_eq!(sel.stock, 7.0);
    assert_eq!(sel.category_name.as_deref(), Some("Condiments"));
    assert_eq!(sel.parent_category_name.as_deref(), Some("Épicerie"));
    assert_eq!(sel.rangee.as_deref(), Some("3"));
    // Rayon « 1 » créé sur le plan : 1 étage × 3 cases.
    assert_eq!(sel.fixture_name.as_deref(), Some("Rayon 1"));
    assert_eq!(locations::list(&conn).unwrap().len(), 3);
}

#[test]
fn import_in_a_restaurant_leaves_dishes_without_stock_untracked() {
    let (mut conn, admin) = setup();
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('business_type', 'restaurant')", []).unwrap();
    let row = |name: &str, stock: Option<f64>| catalog::ImportRow {
        barcode: None,
        name: name.into(),
        category: Some("Burgers".into()),
        subcategory: None,
        unit: None,
        purchase_price: Some(1500),
        sale_price: Some(3000),
        tax_rate: None,
        stock,
        min_stock: None,
        bloc: None,
        etage: None,
        rangee: None,
        expiry_date: None,
        brand: None,
        sku: None,
    };
    let r = catalog::import_products(&mut conn, &admin, vec![row("Burger classique", None), row("Soda 33 cl", Some(24.0))]).unwrap();
    assert_eq!((r.created, r.errors.len()), (2, 0));
    let id = |name: &str| -> i64 { conn.query_row("SELECT id FROM products WHERE name = ?1", [name], |r| r.get(0)).unwrap() };
    // Le plat sans stock se vend sans limite ; la boisson comptée garde son stock.
    assert!(!catalog::get_product(&conn, id("Burger classique")).unwrap().track_stock);
    let soda = catalog::get_product(&conn, id("Soda 33 cl")).unwrap();
    assert!(soda.track_stock);
    assert_eq!(soda.stock, 24.0);
}

#[test]
fn images_are_stored_and_cleaned_up() {
    let (mut conn, admin) = setup();
    // PNG 1×1 transparent
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    let a = media::save(&conn, "image/png", png).unwrap();
    let b = media::save(&conn, "image/png", &format!("data:image/png;base64,{png}")).unwrap();
    assert!(media::get(&conn, a).unwrap().is_some());
    assert!(media::save(&conn, "application/pdf", png).is_err());
    let p = product(&mut conn, &admin, "Biscuit", 100, 150, 5.0);
    let edit = |image: Option<i64>| catalog::ProductInput {
        barcode: None,
        name: "Biscuit".into(),
        description: None,
        category_id: None,
        supplier_id: None,
        unit: None,
        purchase_price: 100,
        sale_price: 150,
        tax_rate: None,
        min_stock: None,
        track_stock: Some(true),
        active: Some(true),
        image_id: image,
        location_id: None,
        expiry_date: Some(chrono::Local::now().format("%Y-%m-%d").to_string()),
        initial_stock: None,
        brand: None,
        sku: None,
        packagings: None,
        wholesale_price: None,
        wholesale_min_qty: None,
        video_links: None,
    };
    let prod = catalog::save_product(&mut conn, &admin, Some(p), edit(Some(a))).unwrap();
    assert_eq!(prod.image_id, Some(a));
    catalog::save_product(&mut conn, &admin, Some(p), edit(Some(b))).unwrap();
    assert!(media::get(&conn, a).unwrap().is_none(), "l'ancienne photo est supprimée");
    // Produit qui périme aujourd'hui → alerte au tableau de bord.
    let dash = reports::dashboard(&conn, &admin).unwrap();
    assert_eq!(dash.expiring.len(), 1);
    assert_eq!(dash.expiring[0].days_left, 0);
}

#[test]
fn migration_from_version_1_keeps_existing_data() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(db::migration_sql(0)).unwrap();
    conn.execute_batch("PRAGMA user_version = 1; PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(
        "INSERT INTO users (id, username, full_name, password_hash, role) VALUES (1, 'admin', 'Admin', 'x', 'admin');
         INSERT INTO customers (id, name, credit_limit, balance) VALUES (1, 'Client', 10000, 500);
         INSERT INTO products (id, name, sale_price, stock) VALUES (1, 'Riz', 1000, 5);
         INSERT INTO sales (id, number, user_id, subtotal, total, amount_paid, change_due, payment_method, customer_id, credit_amount)
              VALUES (1, 'V1', 1, 2000, 2000, 2000, 0, 'mobile_money', NULL, 0),
                     (2, 'V2', 1, 1000, 1000, 1500, 500, 'cash', NULL, 0),
                     (3, 'V3', 1, 500, 500, 0, 0, 'credit', 1, 500);
         INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, total) VALUES (1, 1, 'Riz', 2, 1000, 2000), (2, 1, 'Riz', 1, 1000, 1000);
         INSERT INTO customer_payments (customer_id, amount, method) VALUES (1, 100, 'cash');",
    )
    .unwrap();
    db::migrate_for_test(&conn).unwrap();
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
    assert_eq!(count("PRAGMA user_version"), 23);
    assert_eq!(count("SELECT COUNT(*) FROM sales"), 3);
    assert_eq!(count("SELECT COUNT(*) FROM sale_items"), 2, "pas de suppression en cascade");
    assert_eq!(count("SELECT COUNT(*) FROM sale_payments"), 2);
    assert_eq!(count("SELECT amount FROM sale_payments WHERE sale_id = 2"), 1000);
    assert_eq!(count("SELECT COUNT(*) FROM customer_payments"), 1);
    assert_eq!(count("PRAGMA foreign_keys"), 1);
    assert_eq!(count("SELECT COUNT(*) FROM pragma_foreign_key_check"), 0);
    let sale = sales::get_sale(&conn, 1).unwrap();
    assert_eq!(sale.payments[0].method, "mobile_money");
}

#[test]
fn searches_with_several_criteria() {
    let (mut conn, admin) = setup();
    product(&mut conn, &admin, "Savon liquide", 500, 800, 5.0);
    let r = catalog::list_products(&conn, &catalog::ProductFilter { search: Some("savon".into()), ..Default::default() }).unwrap();
    assert_eq!(r.len(), 1);
    partners::save_customer(&conn, &admin, None, partners::CustomerInput { name: "Moussa".into(), phone: Some("76 12".into()), email: None, address: None, notes: None, credit_limit: None, wholesale: None }).unwrap();
    assert_eq!(partners::list_customers(&conn, &partners::CustomerFilter { search: Some("76".into()), with_debt: None, with_funds: None }).unwrap().len(), 1);
    assert_eq!(audit::list(&conn, &audit::AuditFilter { search: Some("Création de produit".into()), ..Default::default() }).unwrap().len(), 1);
    assert!(partners::list_suppliers(&conn, Some("x".into())).unwrap().is_empty());
}

#[test]
fn subcategories_and_letter_blocs() {
    let (mut conn, admin) = setup();
    let cat = |name: &str, parent: Option<i64>| catalog::CategoryInput { name: name.into(), color: None, image_id: None, parent_id: parent, sort_order: None, active: None };
    let boissons = catalog::save_category(&conn, &admin, None, cat("Boissons", None)).unwrap();
    let jus = catalog::save_category(&conn, &admin, None, cat("Jus", Some(boissons))).unwrap();
    let eaux = catalog::save_category(&conn, &admin, None, cat("Eaux", Some(boissons))).unwrap();
    // 3e niveau autorisé (profondeur illimitée), doublon dans la même catégorie interdit
    let bio = catalog::save_category(&conn, &admin, None, cat("Bio", Some(jus))).unwrap();
    // Impossible de déplacer une catégorie dans sa propre descendance
    assert!(catalog::save_category(&conn, &admin, Some(boissons), cat("Boissons", Some(bio))).is_err());
    assert!(catalog::save_category(&conn, &admin, None, cat("jus", Some(boissons))).is_err());
    // même nom autorisé sous une autre catégorie
    let epicerie = catalog::save_category(&conn, &admin, None, cat("Épicerie", None)).unwrap();
    catalog::save_category(&conn, &admin, None, cat("Jus", Some(epicerie))).unwrap();

    let p = product(&mut conn, &admin, "Jus d'ananas", 500, 800, 10.0);
    let mut prod = catalog::get_product(&conn, p).unwrap();
    let mut input = catalog::ProductInput {
        barcode: None, name: prod.name.clone(), description: None, category_id: Some(jus), supplier_id: None,
        unit: None, purchase_price: 500, sale_price: 800, tax_rate: None, min_stock: None, track_stock: Some(true),
        active: Some(true), image_id: None, location_id: None, expiry_date: None, initial_stock: None, brand: None, sku: None, packagings: None, wholesale_price: None, wholesale_min_qty: None,
        video_links: None,
    };
    prod = catalog::save_product(&mut conn, &admin, Some(p), input).unwrap();
    assert_eq!(prod.parent_category_name.as_deref(), Some("Boissons"));
    // Filtrer sur la catégorie principale inclut ses sous-catégories
    let f = |c| catalog::ProductFilter { category_id: Some(c), ..Default::default() };
    assert_eq!(catalog::list_products(&conn, &f(boissons)).unwrap().len(), 1);
    assert_eq!(catalog::list_products(&conn, &f(eaux)).unwrap().len(), 0);
    let cats = catalog::list_categories(&conn).unwrap();
    assert_eq!(cats.iter().find(|c| c.id == boissons).unwrap().children_count, 2);
    assert_eq!(cats.iter().find(|c| c.id == boissons).unwrap().product_count, 1);
    // Suppression de la catégorie principale : sous-catégories supprimées, produit conservé sans catégorie
    catalog::delete_category(&mut conn, &admin, boissons).unwrap();
    assert_eq!(catalog::get_product(&conn, p).unwrap().category_id, None);
    input = catalog::ProductInput {
        barcode: None, name: "x".into(), description: None, category_id: Some(eaux), supplier_id: None, unit: None,
        purchase_price: 1, sale_price: 1, tax_rate: None, min_stock: None, track_stock: None, active: None,
        image_id: None, location_id: None, expiry_date: None, initial_stock: None, brand: None, sku: None, packagings: None, wholesale_price: None, wholesale_min_qty: None,
        video_links: None,
    };
    assert!(catalog::save_product(&mut conn, &admin, None, input).is_err(), "la sous-catégorie n'existe plus");

    // Blocs de A à C, 2 étages, 3 rangées = 18 emplacements
    let n = locations::generate(&mut conn, &admin, locations::GenerateInput {
        bloc: "a".into(), bloc_to: Some("C".into()), etage_from: 1, etage_to: 2, rangee_from: 1, rangee_to: 3, label: None,
    }).unwrap();
    assert_eq!(n, 18);
    let blocs: std::collections::BTreeSet<String> = locations::list(&conn).unwrap().into_iter().map(|l| l.bloc).collect();
    assert_eq!(blocs.into_iter().collect::<Vec<_>>(), vec!["A", "B", "C"]);
    assert!(locations::bloc_series("F", Some("A")).is_err());
}

#[test]
fn remote_sessions_and_customer_display() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (conn, _) = setup();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let anon = Origin::Remote(None);
    // Sans jeton : refus
    assert!(crate::rpc::dispatch(&state, &anon, "list_products", json!({})).is_err());
    // Connexion réseau → jeton
    let r = crate::rpc::dispatch(&state, &anon, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    let token = r["token"].as_str().unwrap().to_string();
    let me = Origin::Remote(Some(token.clone()));
    assert!(crate::rpc::dispatch(&state, &me, "list_products", json!({"filter": {"search": "x"}})).is_ok());
    // La session locale n'est pas ouverte par une connexion réseau
    assert!(crate::rpc::dispatch(&state, &Origin::Local, "list_products", json!({})).is_err());
    // Écran client : mise à jour par la caisse connectée, lecture libre
    crate::rpc::dispatch(&state, &me, "display_update", json!({"poste": "Caisse 2", "state": {"total": 1500}})).unwrap();
    let d = crate::rpc::dispatch(&state, &anon, "display_state", json!({"poste": "Caisse 2"})).unwrap();
    assert_eq!(d["total"], 1500);
    assert!(crate::rpc::dispatch(&state, &anon, "display_update", json!({"poste": "X", "state": {}})).is_err());
    // Changer son PIN ne doit pas fermer la session réseau (même jeton).
    assert!(crate::rpc::dispatch(&state, &me, "change_my_pin", json!({"current": "135790", "pin": "739104"})).is_err());
    crate::rpc::dispatch(&state, &me, "change_my_pin", json!({"current": ADMIN_PIN, "pin": "739104"})).unwrap();
    assert!(crate::rpc::dispatch(&state, &me, "list_products", json!({})).is_ok());
    // Déconnexion → jeton invalide
    crate::rpc::dispatch(&state, &me, "logout", json!({})).unwrap();
    assert!(crate::rpc::dispatch(&state, &me, "list_products", json!({})).is_err());
    assert!(crate::rpc::dispatch(&state, &anon, "inconnue", json!({})).is_err());
}

#[test]
fn pin_confirmation_roles_and_lockout() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Farine 1kg", 400, 600, 20.0);
    let caissier = users::create(&conn, &admin, users::UserInput {
        username: Some("fatou".into()), full_name: "Fatou".into(), role: "cashier".into(), active: Some(true), pin: Some("4826".into()), internet_access: None,
    }).unwrap();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let local = Origin::Local;
    let rpc = |o: &Origin, cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, o, cmd, a);

    // Administrateur : action critique sans PIN → refus ; avec son PIN → OK
    rpc(&local, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    let adjust = json!({"input": {"product_id": p, "mode": "set", "quantity": 18.0, "kind": "adjustment", "note": null}});
    assert!(rpc(&local, "adjust_stock", adjust.clone()).unwrap_err().to_string().contains("PIN requis"));
    let mut with_pin = adjust.clone();
    with_pin["pin"] = json!(ADMIN_PIN);
    assert_eq!(rpc(&local, "adjust_stock", with_pin).unwrap(), json!(18.0));

    // Caissière : connexion par PIN, vente, annulation validée par l'administrateur choisi
    rpc(&local, "logout", json!({})).unwrap();
    let users = rpc(&local, "list_login_users", json!({})).unwrap();
    assert_eq!(users.as_array().unwrap().len(), 2);
    assert!(rpc(&local, "login_pin", json!({"user_id": caissier, "pin": "9157"})).is_err());
    let r = rpc(&local, "login_pin", json!({"user_id": caissier, "pin": "4826"})).unwrap();
    assert_eq!(r["user"]["role"], "cashier");
    // La caissière n'a pas accès au tableau de bord (administrateur)
    assert!(rpc(&local, "dashboard", json!({})).is_err());
    rpc(&local, "open_cash_session", json!({"amount": 0})).unwrap();
    let sale = rpc(&local, "create_sale", json!({"input": {"items": [{"product_id": p, "quantity": 2.0}], "customer_id": null, "discount": 0,
        "payments": [{"method": "cash", "amount": 1200}], "note": null}})).unwrap();
    let id = sale["id"].as_i64().unwrap();
    // Responsables proposés pour valider : l'administrateur seulement.
    let approvers = rpc(&local, "list_approvers", json!({"level": "admin"})).unwrap();
    assert_eq!(approvers.as_array().unwrap().len(), 1);
    assert_eq!(approvers[0]["id"].as_i64(), Some(admin.id));
    // Son propre PIN ne suffit pas ; le PIN de l'administrateur sans le choisir non plus ;
    // l'administrateur choisi dans la liste, avec son PIN : oui.
    assert!(rpc(&local, "cancel_sale", json!({"id": id, "reason": "erreur", "pin": "4826"})).unwrap_err().to_string().contains("choisissez"));
    assert!(rpc(&local, "cancel_sale", json!({"id": id, "reason": "erreur", "pin": ADMIN_PIN})).is_err());
    assert!(rpc(&local, "cancel_sale", json!({"id": id, "reason": "erreur", "pin": format!("{caissier}:4826")})).is_err());
    let cancelled = rpc(&local, "cancel_sale", json!({"id": id, "reason": "erreur", "pin": format!("{}:{ADMIN_PIN}", admin.id)})).unwrap();
    assert_eq!(cancelled["status"], "cancelled");
    // Même PIN que l'administrateur (autorisé : chacun choisit le sien) : il ne vaut que pour elle.
    rpc(&local, "change_my_pin", json!({"current": "4826", "pin": ADMIN_PIN})).unwrap();
    let ok = rpc(&local, "verify_pin", json!({"pin": ADMIN_PIN, "level": "cashier", "action": "Suppression d'article"})).unwrap();
    assert_eq!(ok["full_name"], "Fatou");
    assert!(rpc(&local, "verify_pin", json!({"pin": ADMIN_PIN, "level": "admin"})).is_err());
    // Blocage du compte après 5 PIN faux
    for _ in 0..5 {
        let _ = rpc(&local, "verify_pin", json!({"pin": "9157", "level": "cashier"}));
    }
    let locked = rpc(&local, "verify_pin", json!({"pin": ADMIN_PIN, "level": "cashier"})).unwrap_err();
    assert!(locked.to_string().contains("Trop de codes PIN"), "{locked}");
    // L'administrateur, lui, n'est pas bloqué.
    let boss = rpc(&local, "verify_pin", json!({"pin": format!("{}:{ADMIN_PIN}", admin.id), "level": "admin"})).unwrap();
    assert_eq!(boss["role"], "admin");
}

#[test]
fn barcode_is_mandatory_and_packagings_sell_in_base_units() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    // Code-barres vide → généré automatiquement
    let eau = product(&mut conn, &admin, "Eau 1,5L", 250, 400, 30.0);
    let p = catalog::get_product(&conn, eau).unwrap();
    let code = p.barcode.clone().expect("code-barres généré");
    assert!(!code.is_empty());
    // Conditionnement : 1 carton = 12 bouteilles, code propre
    let input = catalog::ProductInput {
        barcode: Some(code.clone()), name: p.name.clone(), description: None, category_id: None, supplier_id: None,
        unit: Some("bouteille".into()), purchase_price: 250, sale_price: 400, tax_rate: None, min_stock: None,
        track_stock: Some(true), active: Some(true), image_id: None, location_id: None, expiry_date: None,
        initial_stock: None, brand: Some("Kirène".into()), sku: Some("EAU-15".into()),
        packagings: Some(vec![catalog::Packaging { id: None, name: "Carton de 12".into(), quantity: 12.0, barcode: Some("CART-EAU".into()), sale_price: 4500, wholesale_price: 0, wholesale_min_qty: 0.0 }]),
        wholesale_price: None,
        wholesale_min_qty: None,
        video_links: None,
    };
    let saved = catalog::save_product(&mut conn, &admin, Some(eau), input).unwrap();
    assert_eq!(saved.packagings.len(), 1);
    assert_eq!(saved.brand.as_deref(), Some("Kirène"));
    // Le code du carton ne peut pas être réutilisé comme code produit
    let dup = catalog::ProductInput {
        barcode: Some("CART-EAU".into()), name: "Autre".into(), description: None, category_id: None, supplier_id: None,
        unit: None, purchase_price: 1, sale_price: 1, tax_rate: None, min_stock: None, track_stock: None, active: None,
        image_id: None, location_id: None, expiry_date: None, initial_stock: None, brand: None, sku: None, packagings: None, wholesale_price: None, wholesale_min_qty: None,
        video_links: None,
    };
    assert!(catalog::save_product(&mut conn, &admin, None, dup).is_err());
    // Scan
    let s = catalog::scan(&conn, "CART-EAU").unwrap().unwrap();
    assert_eq!(s.product.id, eau);
    let pack = s.packaging.unwrap();
    assert!(catalog::scan(&conn, &code).unwrap().unwrap().packaging.is_none());
    // Vente d'un carton + 2 bouteilles
    cash::open(&conn, &caisse, 0).unwrap();
    let mut input = sale_input(vec![(eau, 1.0), (eau, 2.0)], "cash", 10_000, None);
    input.items[0].packaging_id = pack.id;
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(sale.total, 4500 + 800);
    assert_eq!(stock_of(&conn, eau), 30.0 - 14.0);
    sales::cancel_sale(&mut conn, &admin, sale.id, "test").unwrap();
    assert_eq!(stock_of(&conn, eau), 30.0);
    // Anciens produits sans code-barres : complétés au démarrage
    conn.execute("UPDATE products SET barcode = NULL WHERE id = ?1", [eau]).unwrap();
    assert_eq!(catalog::fill_missing_barcodes(&conn).unwrap(), 1);
    assert!(catalog::get_product(&conn, eau).unwrap().barcode.is_some());
}

#[test]
fn catalogue_business_types_and_category_tree() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let tree = templates::catalogue();
    assert!(tree.len() >= 32);
    assert_eq!(templates::profiles().len(), 22);
    let (mut conn, admin) = setup();
    // Chaque profil propose des meubles de la palette du plan et des catégories du catalogue.
    for profile in templates::profiles() {
        assert!(profile.categories.iter().all(|&i| i >= 1 && i <= tree.len()), "{}", profile.id);
        for code in &profile.fixtures {
            let n: i64 = conn.query_row("SELECT COUNT(*) FROM fixture_types WHERE code = ?1 AND builtin = 1", [code], |r| r.get(0)).unwrap();
            assert_eq!(n, 1, "{} : meuble {code} inconnu", profile.id);
        }
    }
    let created = templates::seed(&mut conn, &admin, &[1, 2]).unwrap();
    assert!(created > 10);
    // Pas de doublon au second chargement
    assert_eq!(templates::seed(&mut conn, &admin, &[1, 2]).unwrap(), 0);
    assert!(templates::seed(&mut conn, &admin, &[999]).is_err());
    // Catalogue anglais : même arborescence (les index des profils restent valables).
    fn shape(n: &templates::TemplateNode) -> Vec<usize> {
        std::iter::once(n.children.len()).chain(n.children.iter().flat_map(shape)).collect()
    }
    let en = templates::catalogue_in("en");
    assert_eq!(en.len(), tree.len());
    assert!(en.iter().zip(&tree).all(|(a, b)| shape(a) == shape(b)));
    assert_eq!(en[1].name, "Beverages");
    // Import de chemins sur plusieurs niveaux
    let n = templates::import_paths(&mut conn, &admin, vec!["Quincaillerie > Plomberie > Tuyaux PVC".into(), "Quincaillerie > Plomberie".into()]).unwrap();
    assert_eq!(n, 3);
    let cats = catalog::list_categories(&conn).unwrap();
    let tuyaux = cats.iter().find(|c| c.name == "Tuyaux PVC").unwrap();
    assert_eq!(tuyaux.depth, 2);
    assert_eq!(tuyaux.path, "Quincaillerie › Plomberie › Tuyaux PVC");
    // Masquer une branche masque sa descendance
    let quinc = cats.iter().find(|c| c.name == "Quincaillerie").unwrap().id;
    catalog::set_category_active(&conn, &admin, quinc, false).unwrap();
    let cats = catalog::list_categories(&conn).unwrap();
    assert!(!cats.iter().find(|c| c.name == "Tuyaux PVC").unwrap().active);
    // Type de commerce via RPC
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    crate::rpc::dispatch(&state, &Origin::Local, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    let r = crate::rpc::dispatch(&state, &Origin::Local, "set_business_type", json!({"id": "restaurant", "seed": true})).unwrap();
    assert_eq!(r["settings"]["business_type"], "restaurant");
    assert_eq!(r["settings"]["enabled_features"], "services");
    assert!(r["created"].as_i64().unwrap() > 0);
    let p = crate::rpc::dispatch(&state, &Origin::Remote(None), "business_profiles", json!({})).unwrap();
    assert_eq!(p["profiles"].as_array().unwrap().len(), 22);
}

#[test]
fn owner_and_manager_sell_from_their_own_till() {
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Savon", 200, 350, 50.0);
    let id = users::create(&conn, &admin, users::UserInput {
        username: Some("gerant".into()), full_name: "Gérant".into(), role: "manager".into(), active: Some(true), pin: Some("7391".into()), internet_access: None,
    }).unwrap();
    let gerant = SessionUser { id, username: "gerant".into(), full_name: "Gérant".into(), role: "manager".into(), has_pin: true, lang: None };
    let caisse = cashier(&conn, &admin);
    // Sans caisse ouverte, personne n'encaisse : même règle pour tous.
    for u in [&admin, &gerant, &caisse] {
        assert!(sales::create_sale(&mut conn, u, sale_input(vec![(p, 1.0)], "cash", 350, None)).unwrap_err().to_string().contains("Aucune session de caisse ouverte"));
    }
    // Chacun a sa caisse : fond et ventes ne se mélangent pas.
    for (u, float, n) in [(&admin, 1000, 1.0), (&gerant, 2000, 2.0), (&caisse, 3000, 3.0)] {
        cash::open(&conn, u, float).unwrap();
        sales::create_sale(&mut conn, u, sale_input(vec![(p, n)], "cash", 5000, None)).unwrap();
    }
    for (u, expected) in [(&admin, 1350), (&gerant, 2700), (&caisse, 4050)] {
        let s = cash::current_session(&conn, u).unwrap().unwrap();
        assert_eq!((s.sales_count, s.expected_now), (1, expected), "{}", u.username);
    }
    assert!(cash::open(&conn, &admin, 0).unwrap_err().to_string().contains("déjà"));
    // Le patron rend un article depuis sa propre caisse, puis la clôture : écart et rapport Z à son nom.
    let sale = sales::list_sales(&conn, &sales::SaleFilter { user_id: Some(admin.id), ..Default::default() }).unwrap()[0].id;
    let item = sales::get_sale(&conn, sale).unwrap().items[0].id;
    returns::create_return(&mut conn, &admin, &admin, returns::ReturnInput {
        sale_id: sale, items: vec![returns::ReturnItemInput { sale_item_id: item, quantity: 1.0, restock: true }], refund_method: "cash".into(), refund_reference: None, reason: "Défaut".into(),
    }).unwrap();
    let closed = cash::close(&conn, &admin, cash::CloseInput { counted_amount: 1000, note: None }).unwrap();
    assert_eq!(closed.difference, Some(0));
    assert_eq!(closed.user_name, admin.full_name);
    assert!(closed.z_number.is_some());
}

#[test]
fn cashier_dashboard_and_forced_close() {
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Savon", 200, 350, 50.0);
    let caisse = cashier(&conn, &admin);
    let stats = cash::cashier_stats(&conn, &caisse).unwrap();
    assert!(stats.session.is_none());
    cash::open(&conn, &caisse, 1000).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 2.0)], "cash", 1000, None)).unwrap();
    let s2 = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 4.0)], "cash", 2000, None)).unwrap();
    sales::cancel_sale(&mut conn, &admin, s2.id, "erreur").unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "card", 350, None)).unwrap();
    let st = cash::cashier_stats(&conn, &caisse).unwrap();
    let session = st.session.as_ref().unwrap();
    assert_eq!(session.sales_count, 2);
    assert_eq!(session.sales_total, 1050);
    assert_eq!(st.average_basket, 525);
    assert_eq!(st.biggest_sale, 700);
    assert_eq!((st.cancelled_count, st.cancelled_total), (1, 1400));
    assert_eq!(st.items_sold, 3.0);
    assert_eq!(st.top_products[0].name, "Savon");
    assert_eq!(st.recent.len(), 3);
    assert_eq!(st.today_total, 1050);
    // Clôture forcée par l'administrateur
    let closed = cash::force_close(&conn, &admin, session.id, cash::CloseInput { counted_amount: 1700, note: None }).unwrap();
    assert_eq!(closed.difference, Some(0));
    assert!(cash::force_close(&conn, &admin, session.id, cash::CloseInput { counted_amount: 0, note: None }).is_err());
    // Après clôture, le tableau de bord montre la dernière session
    assert_eq!(cash::cashier_stats(&conn, &caisse).unwrap().session.unwrap().status, "closed");
}

#[test]
fn live_cart_take_over_between_cashiers() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (conn, admin) = setup();
    users::create(&conn, &admin, users::UserInput { username: Some("fatou".into()), full_name: "Fatou".into(), role: "cashier".into(), active: Some(true), pin: Some("9753".into()), internet_access: None }).unwrap();
    users::create(&conn, &admin, users::UserInput { username: Some("mariam".into()), full_name: "Mariam".into(), role: "cashier".into(), active: Some(true), pin: Some("2468".into()), internet_access: None }).unwrap();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let rpc = |o: &Origin, cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, o, cmd, a);
    let anon = Origin::Remote(None);
    let login = |u: &str, pin: &str| {
        let t = rpc(&anon, "login", json!({"username": u, "pin": pin})).unwrap()["token"].as_str().unwrap().to_string();
        Origin::Remote(Some(t))
    };
    let mariam = login("mariam", "2468");
    let fatou = login("fatou", "9753");
    // Présence sans connexion
    let r = rpc(&anon, "poste_heartbeat", json!({"id": "tab-1", "name": "Tablette 1", "kind": "mobile", "__ip": "192.168.1.30"})).unwrap();
    assert_eq!(r["online"], 1);
    assert!(rpc(&anon, "list_postes", json!({})).is_err(), "liste réservée aux utilisateurs connectés");
    assert_eq!(rpc(&fatou, "list_postes", json!({})).unwrap()["postes"][0]["ip"], "192.168.1.30");
    assert_eq!(rpc(&fatou, "list_postes", json!({})).unwrap()["postes"][0]["route"], "local");
    // Téléphone passé par le tunnel : route « internet » renvoyée au poste et affichée dans la liste
    let r = rpc(&anon, "poste_heartbeat", json!({"id": "tel-1", "name": "Téléphone 1", "kind": "mobile", "__ip": "41.73.10.20", "__route": "internet"})).unwrap();
    assert_eq!(r["route"], "internet");
    let postes = rpc(&fatou, "list_postes", json!({})).unwrap()["postes"].clone();
    let tel = postes.as_array().unwrap().iter().find(|p| p["id"] == "tel-1").unwrap().clone();
    assert_eq!(tel["route"], "internet");
    assert_eq!(tel["ip"], "41.73.10.20");
    // Mariam encaisse ; Fatou la voit et reprend son client
    let cart = json!({"lines": [{"product_id": 1, "packaging_id": null, "name": "Riz", "unit": "pce", "quantity": 2.0, "unit_price": 650, "discount": 0, "total": 1300}], "customer": null, "discount": 0, "total": 1300, "items": 2.0});
    rpc(&mariam, "live_cart_update", json!({"poste_id": "p-m", "poste": "Caisse 1", "cart": cart, "status": "payment"})).unwrap();
    let list = rpc(&fatou, "live_carts", json!({"except": "p-f"})).unwrap();
    assert_eq!(list[0]["user_name"], "Mariam");
    assert_eq!(list[0]["status"], "payment");
    assert!(rpc(&fatou, "live_cart_take", json!({"poste_id": "p-m"})).is_err(), "PIN obligatoire");
    let taken = rpc(&fatou, "live_cart_take", json!({"poste_id": "p-m", "pin": "9753"})).unwrap();
    assert_eq!(taken["total"], 1300);
    let r = rpc(&mariam, "live_cart_update", json!({"poste_id": "p-m", "poste": "Caisse 1", "cart": cart, "status": "payment"})).unwrap();
    assert_eq!(r["taken_by"], "Fatou");
    // L'administrateur vend aussi : il reprend un ticket avec son PIN (jamais avec un mauvais code).
    let t = rpc(&anon, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap()["token"].as_str().unwrap().to_string();
    rpc(&mariam, "live_cart_update", json!({"poste_id": "p-m", "poste": "Caisse 1", "cart": cart, "status": "cart"})).unwrap();
    let owner = Origin::Remote(Some(t));
    assert!(rpc(&owner, "live_cart_take", json!({"poste_id": "p-m", "pin": "0000"})).is_err());
    assert_eq!(rpc(&owner, "live_cart_take", json!({"poste_id": "p-m", "pin": ADMIN_PIN})).unwrap()["total"], 1300);
}

#[test]
fn cloud_payload_lists_addresses() {
    let p = crate::cloud::payload("Kanu", 7878, &["192.168.1.10".into(), "10.0.0.5".into()], "", 3);
    assert_eq!(p["url"], "http://192.168.1.10:7878");
    assert_eq!(p["https_url"], "https://192.168.1.10:7879");
    assert_eq!(p["urls"].as_array().unwrap().len(), 2);
    assert!(p["public_url"].is_null());
    assert_eq!(p["postes_online"], 3);
}

#[test]
fn postes_limit_login_throttle_and_internet_restrictions() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (conn, admin) = setup();
    users::create(&conn, &admin, users::UserInput { username: Some("awa".into()), full_name: "Awa".into(), role: "cashier".into(), active: Some(true), pin: Some("4826".into()), internet_access: None }).unwrap();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let anon = Origin::Remote(None);
    let awa = auth::account_by_username(&state.conn(), "awa").unwrap().unwrap().session();
    let boss = auth::account_by_username(&state.conn(), "admin").unwrap().unwrap().session();

    // 2 postes : deux appareils connectés, le troisième est refusé.
    let t1 = state.set_user(&anon, Some(awa.clone())).unwrap();
    assert!(state.ensure_slot(&anon, &awa, 2).is_ok());
    state.set_user(&anon, Some(awa.clone())).unwrap();
    assert!(state.ensure_slot(&anon, &awa, 2).unwrap_err().to_string().contains("Nombre maximal"));
    // Un appareil qui se reconnecte (même jeton) reprend sa propre place.
    assert!(state.ensure_slot(&Origin::Remote(Some(t1)), &awa, 2).is_ok());
    // Ce PC compte aussi comme un poste ; l'administrateur peut toujours s'y connecter pour libérer des places.
    assert!(state.ensure_slot(&Origin::Local, &awa, 2).is_err());
    assert!(state.ensure_slot(&Origin::Local, &boss, 2).is_ok());
    // Liste des postes et déconnexion d'un appareil par l'administrateur.
    let sessions = state.sessions();
    assert_eq!(sessions.len(), 2);
    assert!(sessions.iter().all(|s| s.active && !s.local));
    assert!(state.kick(&sessions[0].id).is_some());
    assert!(state.kick(&sessions[0].id).is_none());
    assert_eq!(state.active_sessions(), 1);
    assert!(state.ensure_slot(&anon, &awa, 2).is_ok());

    // Anti force brute : 5 PIN faux bloquent cet appareil, et ce compte depuis tous les appareils.
    let login = |ip: &str, user: &str, pin: &str| crate::rpc::dispatch(&state, &anon, "login", json!({"username": user, "pin": pin, "__ip": ip}));
    for _ in 0..5 {
        assert!(login("41.73.10.20", "awa", "9157").is_err());
    }
    assert!(login("41.73.10.20", "awa", "4826").unwrap_err().to_string().contains("Trop d'essais"));
    assert!(login("192.168.1.20", "awa", "4826").unwrap_err().to_string().contains("pour ce compte"));
    assert!(login("192.168.1.20", "admin", ADMIN_PIN).is_ok());

    // Depuis Internet : ni liste du personnel, ni connexion par PIN, paramètres publics seulement.
    let net = json!({"__route": "internet"});
    assert_eq!(crate::rpc::dispatch(&state, &anon, "list_login_users", net.clone()).unwrap().as_array().unwrap().len(), 0);
    assert_eq!(crate::rpc::dispatch(&state, &anon, "list_login_users", json!({})).unwrap().as_array().unwrap().len(), 2);
    let pin = crate::rpc::dispatch(&state, &anon, "login_pin", json!({"user_id": 1, "pin": ADMIN_PIN, "__route": "internet"}));
    assert!(pin.unwrap_err().to_string().contains("Internet"));
    let typed = crate::rpc::dispatch(&state, &anon, "login", json!({"username": "admin", "pin": ADMIN_PIN, "__route": "internet", "__ip": "41.73.10.30"}));
    assert!(typed.unwrap_err().to_string().contains("pas encore autorisé"));
    let s = crate::rpc::dispatch(&state, &anon, "get_settings", net).unwrap();
    assert!(s.get("shop_name").is_some() && s.get("supabase_key").is_none() && s.get("om_merchant_number").is_none());
    assert!(crate::rpc::dispatch(&state, &anon, "get_settings", json!({})).unwrap().get("om_merchant_number").is_some());
}

#[test]
fn plan_versions_save_restore_undo_and_auto_copies() {
    let (mut conn, admin) = setup();
    let types = plan::get(&conn).unwrap().types;
    let fridge = types.iter().find(|t| t.code == "refrigerateur").unwrap().id;
    let gondole = types.iter().find(|t| t.code == "gondole").unwrap().id;
    let fr = plan::create_fixture(&conn, Some(&admin), plan::FixtureInput { type_id: Some(fridge), x: Some(2.0), y: Some(3.0), ..Default::default() }).unwrap();
    let fr_slot = plan::contents(&conn, fr.id).unwrap().slots[2].id;
    let coca = product(&mut conn, &admin, "Coca 33cl", 300, 500, 24.0);
    plan::put(&mut conn, &admin, plan::PutInput { product_id: coca, location_id: fr_slot, from_location_id: None, primary: None }).unwrap();

    // Version nommée : nom obligatoire.
    assert!(plan_versions::save(&conn, &admin, "  ").is_err());
    let v1 = plan_versions::save(&conn, &admin, "Avant les travaux").unwrap();
    assert_eq!((v1.fixtures, v1.placed, v1.auto, v1.floors), (1, 1, false, 1));

    // Travaux : frigo déplacé, gondole ajoutée (Coca aussi en gondole), frigo garni supprimé → copie automatique.
    plan::move_fixtures(&mut conn, vec![plan::Geometry { id: fr.id, x: 8.0, y: 1.0, w: 0.7, h: 0.7, rotation: 90 }]).unwrap();
    let go = plan::create_fixture(&conn, Some(&admin), plan::FixtureInput { type_id: Some(gondole), x: Some(5.0), y: Some(6.0), ..Default::default() }).unwrap();
    let go_slot = plan::contents(&conn, go.id).unwrap().slots[0].id;
    plan::put(&mut conn, &admin, plan::PutInput { product_id: coca, location_id: go_slot, from_location_id: None, primary: None }).unwrap();
    let stock = catalog::get_product(&conn, coca).unwrap().stock;
    plan::delete_fixture(&mut conn, &admin, fr.id).unwrap();
    let versions = plan_versions::list(&conn).unwrap();
    assert_eq!(versions.len(), 2);
    assert!(versions[0].auto && versions[0].name.contains("FR1"), "copie automatique avant la suppression du meuble garni");
    // Produit créé après la version, rangé dans la gondole.
    let fanta = product(&mut conn, &admin, "Fanta 33cl", 300, 500, 10.0);
    plan::put(&mut conn, &admin, plan::PutInput { product_id: fanta, location_id: go_slot, from_location_id: None, primary: None }).unwrap();

    // Retour à « Avant les travaux » : le frigo revient à sa place avec son numéro, la gondole disparaît,
    // Coca retrouve sa case du frigo, Fanta (créé depuis) n'a plus de place. Stock inchangé.
    let r = plan_versions::restore(&mut conn, &admin, v1.id).unwrap();
    assert_eq!((r.floors, r.fixtures, r.placed, r.unplaced), (1, 1, 1, 1), "le Fanta a perdu sa place (gondole absente)");
    let back = plan::get_fixture(&conn, fr.id).unwrap();
    assert_eq!((back.x, back.y, back.rotation, back.code.as_str()), (fr.x, fr.y, fr.rotation, "FR1"));
    assert!(plan::get(&conn).unwrap().fixtures.iter().all(|f| f.id != go.id));
    let places = plan::product_places(&conn, coca).unwrap();
    assert_eq!((places.len(), places[0].fixture_id, places[0].location_id, places[0].primary), (1, fr.id, fr_slot, true));
    assert!(plan::product_places(&conn, fanta).unwrap().is_empty());
    assert_eq!(catalog::get_product(&conn, coca).unwrap().stock, stock, "le stock ne bouge jamais");

    // Le retour a gardé l'état d'avant : on l'annule en revenant à cette copie.
    let undo = plan_versions::list(&conn).unwrap().into_iter().find(|v| v.name.starts_with("Avant le retour")).unwrap();
    assert!(undo.auto);
    plan_versions::restore(&mut conn, &admin, undo.id).unwrap();
    assert!(plan::get(&conn).unwrap().fixtures.iter().all(|f| f.id != fr.id), "le frigo était supprimé");
    assert_eq!(plan::product_places(&conn, coca).unwrap()[0].fixture_id, go.id);
    assert_eq!(plan::product_places(&conn, fanta).unwrap()[0].fixture_id, go.id);

    // Supprimer une version ; copies automatiques limitées, une seule par rafale.
    plan_versions::delete(&conn, &admin, v1.id).unwrap();
    assert!(plan_versions::list(&conn).unwrap().iter().all(|v| v.id != v1.id));
    assert!(plan_versions::auto_save(&conn, None, "Rafale", true).unwrap().is_none(), "copie automatique toute récente");
    for i in 0..20 {
        plan_versions::auto_save(&conn, None, &format!("Copie {i}"), false).unwrap();
    }
    let autos = plan_versions::list(&conn).unwrap().iter().filter(|v| v.auto).count() as i64;
    assert_eq!(autos, plan_versions::KEEP_AUTO);
}

#[test]
fn store_plan_put_take_move_and_resize() {
    let (mut conn, admin) = setup();
    let types = plan::get(&conn).unwrap().types;
    let fridge_type = types.iter().find(|t| t.code == "refrigerateur").unwrap().id;
    let wall_type = types.iter().find(|t| t.code == "mur").unwrap().id;

    // Frigo posé sur le plan : code FR1, 5 étages × 1 case, cases créées.
    let fr = plan::create_fixture(&conn, Some(&admin), plan::FixtureInput { type_id: Some(fridge_type), x: Some(2.0), y: Some(3.0), ..Default::default() }).unwrap();
    assert_eq!((fr.code.as_str(), fr.levels, fr.sections, fr.storage), ("FR1", 5, 1, true));
    assert_eq!(plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(fridge_type), ..Default::default() }).unwrap().code, "FR2");
    let wall = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(wall_type), ..Default::default() }).unwrap();
    assert!(!wall.storage);
    let slots = plan::contents(&conn, fr.id).unwrap().slots;
    assert_eq!(slots.len(), 5);
    assert!(plan::contents(&conn, wall.id).unwrap().slots.is_empty(), "un mur n'a pas de cases");
    let slot = |level: i64| slots.iter().find(|s| s.level == level).unwrap().id;

    // Poser : 1er emplacement = principal ; 2e = autre emplacement (rayon + frigo).
    let p = product(&mut conn, &admin, "Coca 33cl", 300, 500, 24.0);
    let places = plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: slot(3), from_location_id: None, primary: None }).unwrap();
    assert_eq!(places.len(), 1);
    assert!(places[0].primary);
    assert_eq!(plan::slot_text(&conn, slot(3)).unwrap(), "Réfrigérateur vitré FR1 · Étage 3");
    let places = plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: slot(1), from_location_id: None, primary: None }).unwrap();
    assert_eq!(places.iter().map(|x| (x.level, x.primary)).collect::<Vec<_>>(), vec![(3, true), (1, false)]);
    let prod = catalog::get_product(&conn, p).unwrap();
    assert_eq!((prod.fixture_name.as_deref(), prod.other_places), (Some("Réfrigérateur vitré FR1"), 1));
    assert_eq!(plan::get(&conn).unwrap().fixtures.iter().find(|f| f.id == fr.id).unwrap().product_count, 1);

    // Déplacer l'emplacement principal de l'étage 3 à l'étage 5.
    let places = plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: slot(5), from_location_id: Some(slot(3)), primary: None }).unwrap();
    assert_eq!(places.iter().map(|x| (x.level, x.primary)).collect::<Vec<_>>(), vec![(5, true), (1, false)]);
    // L'autre emplacement devient principal.
    let places = plan::set_primary(&mut conn, &admin, p, slot(1)).unwrap();
    assert_eq!(places.iter().map(|x| (x.level, x.primary)).collect::<Vec<_>>(), vec![(1, true), (5, false)]);

    // Réduire le frigo à 2 étages : refusé (étage 5 occupé). Prendre le produit de l'étage 5, puis réduire.
    let shrink = |conn: &mut Connection| plan::update_fixture(conn, &admin, fr.id, plan::FixtureInput { levels: Some(2), ..Default::default() });
    assert!(shrink(&mut conn).unwrap_err().to_string().contains("contiennent encore des produits"));
    let places = plan::take(&mut conn, &admin, p, slot(5)).unwrap();
    assert_eq!(places.len(), 1);
    let fr2 = shrink(&mut conn).unwrap();
    assert_eq!(fr2.levels, 2);
    assert_eq!(plan::contents(&conn, fr.id).unwrap().slots.len(), 2);
    // Changer le code du meuble change le libellé de ses cases.
    plan::update_fixture(&mut conn, &admin, fr.id, plan::FixtureInput { code: Some("frb".into()), name: Some("Frigo boissons".into()), ..Default::default() }).unwrap();
    assert_eq!(catalog::get_product(&conn, p).unwrap().bloc.as_deref(), Some("FRB"));
    assert!(plan::update_fixture(&mut conn, &admin, fr.id, plan::FixtureInput { code: Some("FR2".into()), ..Default::default() }).is_err(), "code déjà pris");

    // Glisser-déposer : position, taille, rotation.
    plan::move_fixtures(&mut conn, vec![plan::Geometry { id: fr.id, x: 8.5, y: 1.0, w: 0.8, h: 0.7, rotation: -90 }]).unwrap();
    let moved = plan::get_fixture(&conn, fr.id).unwrap();
    assert_eq!((moved.x, moved.rotation), (8.5, 270));

    // Supprimer le meuble : le produit garde son autre emplacement, qui devient principal.
    let other = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(fridge_type), ..Default::default() }).unwrap();
    let other_slot = plan::contents(&conn, other.id).unwrap().slots[0].id;
    plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: other_slot, from_location_id: None, primary: None }).unwrap();
    assert_eq!(plan::delete_fixture(&mut conn, &admin, fr.id).unwrap(), 1);
    let places = plan::product_places(&conn, p).unwrap();
    assert_eq!((places.len(), places[0].primary, places[0].fixture_id), (1, true, other.id));

    // Meuble personnalisé : créé, posé, puis impossible à supprimer tant qu'il est posé.
    let custom = plan::save_type(&conn, &admin, None, plan::TypeInput {
        name: "Frigo à boissons Coca".into(), category: "froid".into(), prefix: "fb".into(), color: "#dc2626".into(),
        width: 0.6, depth: 0.6, levels: 4, sections: 2, ..Default::default()
    }).unwrap();
    let fb = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(custom), ..Default::default() }).unwrap();
    assert_eq!((fb.code.as_str(), fb.levels * fb.sections), ("FB1", 8));
    assert!(plan::delete_type(&conn, &admin, custom).is_err());
    plan::delete_fixture(&mut conn, &admin, fb.id).unwrap();
    plan::delete_type(&conn, &admin, custom).unwrap();
    assert!(plan::delete_type(&conn, &admin, fridge_type).is_err(), "meuble de base");

    // Niveaux du bâtiment : le dernier ne se supprime pas.
    let first = plan::get(&conn).unwrap().floors[0].id;
    let up = plan::save_floor(&conn, &admin, None, plan::FloorInput { name: "1er étage".into(), width: 15.0, depth: 10.0, ..Default::default() }).unwrap();
    assert_eq!(plan::get(&conn).unwrap().floors.len(), 2);
    plan::delete_floor(&conn, &admin, up).unwrap();
    assert!(plan::delete_floor(&conn, &admin, first).is_err());
}

#[test]
fn migration_6_turns_blocs_into_plan_fixtures() {
    let conn = Connection::open_in_memory().unwrap();
    for i in 0..5 {
        conn.execute_batch(db::migration_sql(i)).unwrap();
    }
    conn.execute_batch("PRAGMA user_version = 5; PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(
        "INSERT INTO locations (id, bloc, etage, rangee, label) VALUES
             (1, 'A', '1', '1', 'Boissons'), (2, 'A', '1', '2', NULL), (3, 'A', '2', '1', NULL), (4, 'B', '', '', NULL);
         INSERT INTO products (id, name, sale_price, location_id) VALUES (1, 'Coca', 500, 3), (2, 'Riz', 900, 4), (3, 'Sel', 200, NULL);",
    )
    .unwrap();
    db::migrate_for_test(&conn).unwrap();
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
    assert_eq!(count("PRAGMA user_version"), 23);
    assert_eq!(count("SELECT COUNT(*) FROM pragma_foreign_key_check"), 0);
    assert_eq!(count("SELECT COUNT(*) FROM fixtures"), 2);
    // Bloc A : 2 étages × 2 cases (la case manquante de l'étage 2 est créée).
    assert_eq!(count("SELECT COUNT(*) FROM locations l JOIN fixtures f ON f.id = l.fixture_id WHERE f.code = 'A'"), 4);
    let coca = catalog::get_product(&conn, 1).unwrap();
    assert_eq!((coca.bloc.as_deref(), coca.etage.as_deref(), coca.rangee.as_deref()), (Some("A"), Some("2"), Some("1")));
    assert_eq!(coca.fixture_name.as_deref(), Some("Boissons"));
    let riz = catalog::get_product(&conn, 2).unwrap();
    assert_eq!(riz.fixture_name.as_deref(), Some("Rayon B"));
    assert_eq!(plan::product_places(&conn, 1).unwrap()[0].level, 2);
    assert_eq!(locations::list(&conn).unwrap().len(), 5);
}

#[test]
fn plan_3d_heights_models_and_layout_wizard() {
    fn rect(f: &plan::Fixture) -> (f64, f64, f64, f64) {
        let (w, h) = if f.rotation % 180 == 90 { (f.h, f.w) } else { (f.w, f.h) };
        let (cx, cy) = (f.x + f.w / 2.0, f.y + f.h / 2.0);
        (cx - w / 2.0, cy - h / 2.0, w, h)
    }
    let (mut conn, admin) = setup();
    let plan0 = plan::get(&conn).unwrap();
    let fridge = plan0.types.iter().find(|t| t.code == "refrigerateur").unwrap();
    assert_eq!((fridge.model.as_str(), fridge.height), ("refrigerateur", 2.0));
    assert_eq!(plan0.floors[0].wall_height, 3.0);
    // Hauteur propre d'un meuble, puis retour à celle du type.
    let fr = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(fridge.id), height: Some(1.6), ..Default::default() }).unwrap();
    assert_eq!((fr.height, fr.custom_height), (1.6, Some(1.6)));
    let fr = plan::update_fixture(&mut conn, &admin, fr.id, plan::FixtureInput { height: Some(0.0), ..Default::default() }).unwrap();
    assert_eq!((fr.height, fr.custom_height, fr.model.as_str()), (2.0, None, "refrigerateur"));
    // Meuble personnalisé : forme 3D au choix ; forme inconnue refusée.
    let custom = plan::save_type(&conn, &admin, None, plan::TypeInput {
        name: "Frigo Coca".into(), category: "froid".into(), prefix: "FC".into(), color: "#dc2626".into(),
        width: 0.6, depth: 0.6, levels: 4, sections: 1, model: Some("congelateur_armoire".into()), height: Some(1.9), seats: None,
    }).unwrap();
    let t = plan::get(&conn).unwrap().types.into_iter().find(|t| t.id == custom).unwrap();
    assert_eq!((t.model.as_str(), t.height), ("congelateur_armoire", 1.9));
    assert!(plan::save_type(&conn, &admin, None, plan::TypeInput {
        name: "X".into(), category: "rayon".into(), prefix: "X".into(), color: "#000000".into(),
        width: 1.0, depth: 1.0, levels: 1, sections: 1, model: Some("soucoupe".into()), height: None, seats: None,
    }).is_err());
    // Meuble construit pièce par pièce : gardé tel quel et suivi par le meuble posé ; pièce inconnue, absente ou en double refusée.
    let basket = "compose:frame=legs;support=basket;back=none;sides=none;header=perforated;base=wheels;dividers=no;tilt=0;upper=100;low=7;high=70;cs=#1c1e21;cb=;ch=;cr=";
    let composed = |category: &str, model: String| plan::save_type(&conn, &admin, None, plan::TypeInput {
        name: "Étagère à paniers".into(), category: category.into(), prefix: "EP".into(), color: "#1c1e21".into(),
        width: 0.62, depth: 0.36, levels: 5, sections: 1, model: Some(model), height: Some(1.72), seats: None,
    });
    let own = composed("rayon", basket.into()).unwrap();
    let placed = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(own), ..Default::default() }).unwrap();
    assert_eq!((placed.model.as_str(), placed.levels, placed.storage), (basket, 5, true));
    for (from, to) in [("support=basket", "support=hamac"), ("tilt=0", "tilt=90"), ("cs=#1c1e21", "cs=#1c1eé"), ("cs=#1c1e21", "cs=noir"), (";cr=", ""), (";cr=", ";cs="), ("high=70", "high=70;x=1")] {
        assert!(composed("rayon", basket.replace(from, to)).is_err(), "{from} -> {to}");
    }
    assert!(composed("batiment", basket.into()).is_err());
    plan::delete_fixture(&mut conn, &admin, placed.id).unwrap();
    // Murs et sol d'un niveau.
    let first = plan0.floors[0].id;
    plan::save_floor(&conn, &admin, Some(first), plan::FloorInput {
        name: "RDC".into(), width: 20.0, depth: 12.0, wall_height: Some(3.5), floor_style: Some("wood".into()),
    }).unwrap();
    let f0 = plan::get(&conn).unwrap().floors.into_iter().find(|f| f.id == first).unwrap();
    assert_eq!((f0.wall_height, f0.floor_style.as_str()), (3.5, "wood"));
    assert!(plan::save_floor(&conn, &admin, Some(first), plan::FloorInput {
        name: "RDC".into(), width: 20.0, depth: 12.0, floor_style: Some("lave".into()), ..Default::default()
    }).is_err());

    // Assistant : boutique complète pour chaque côté d'entrée, sans débordement ni chevauchement.
    settings::set(&conn, "business_type", "supermarket").unwrap();
    for entry in ["bottom", "top", "left", "right"] {
        let input = plan::LayoutInput {
            floor_id: None, name: Some(format!("Test {entry}")), width: 14.0, depth: 10.0, entry: entry.into(),
            storage_room: true, business_type: None, ..Default::default()
        };
        let floor_id = plan::generate_layout(&mut conn, &admin, input).unwrap();
        let p = plan::get(&conn).unwrap();
        let floor = p.floors.iter().find(|f| f.id == floor_id).unwrap();
        assert_eq!((floor.width, floor.depth), (16.0, 12.0));
        let items: Vec<&plan::Fixture> = p.fixtures.iter().filter(|f| f.floor_id == floor_id).collect();
        let n = |code: &str| items.iter().filter(|f| f.type_code == code).count();
        assert_eq!(n("caisse"), 1, "{entry}");
        assert!(n("porte") >= 2 && n("gondole") >= 2 && n("refrigerateur") >= 2 && n("mur") >= 5, "{entry}");
        for f in &items {
            let r = rect(f);
            assert!(
                r.0 >= -0.01 && r.1 >= -0.01 && r.0 + r.2 <= floor.width + 0.01 && r.1 + r.3 <= floor.depth + 0.01,
                "{entry} : {} déborde",
                f.code
            );
        }
        let storage: Vec<&plan::Fixture> = items.iter().copied().filter(|f| f.storage).collect();
        for (i, a) in storage.iter().enumerate() {
            for b in &storage[i + 1..] {
                let (ra, rb) = (rect(a), rect(b));
                let clash = ra.0 + 0.02 < rb.0 + rb.2 && rb.0 + 0.02 < ra.0 + ra.2 && ra.1 + 0.02 < rb.1 + rb.3 && rb.1 + 0.02 < ra.1 + ra.3;
                assert!(!clash, "{entry} : {} chevauche {}", a.code, b.code);
            }
        }
    }
    // Petite boutique de quartier ; salle trop petite refusée.
    let small = plan::generate_layout(&mut conn, &admin, plan::LayoutInput {
        floor_id: None, name: None, width: 4.0, depth: 5.0, entry: "bottom".into(), storage_room: true,
        business_type: Some("boutique".into()), ..Default::default()
    }).unwrap();
    let p = plan::get(&conn).unwrap();
    assert!(p.fixtures.iter().any(|f| f.floor_id == small && f.type_code == "caisse"));
    assert!(plan::generate_layout(&mut conn, &admin, plan::LayoutInput {
        floor_id: None, name: None, width: 1.0, depth: 5.0, entry: "bottom".into(), storage_room: false, business_type: None, ..Default::default()
    }).is_err());

    // Contenu des cases pour la vue 3D ; un niveau garni ne se redessine pas.
    let gondola = p.fixtures.iter().find(|f| f.type_code == "gondole").unwrap();
    let slot = plan::contents(&conn, gondola.id).unwrap().slots[0].id;
    let prod = product(&mut conn, &admin, "Lait UHT", 500, 700, 10.0);
    plan::put(&mut conn, &admin, plan::PutInput { product_id: prod, location_id: slot, from_location_id: None, primary: None }).unwrap();
    let fill = plan::floor_fill(&conn, gondola.floor_id).unwrap();
    assert_eq!(fill.len(), 1);
    assert_eq!((fill[0].fixture_id, fill[0].level, fill[0].section, fill[0].products), (gondola.id, 1, 1, 1));
    let it = &fill[0].items[0];
    assert_eq!((it.id, it.name.as_str(), it.price, it.stock, it.primary), (prod, "Lait UHT", 700, Some(10.0), true));
    assert_eq!((it.shape.as_deref(), it.height_cm), (None, None), "forme et taille automatiques au départ");
    let again = plan::LayoutInput {
        floor_id: Some(gondola.floor_id), name: None, width: 10.0, depth: 8.0, entry: "bottom".into(), storage_room: false,
        business_type: None, ..Default::default()
    };
    assert!(plan::generate_layout(&mut conn, &admin, again).is_err());
}

/// 0.43 « Rayons vrais » : forme et taille d'un article, contenu réel de chaque case, nouvelle photo.
#[test]
fn products_in_3d_shape_height_and_shelf_contents() {
    let (mut conn, admin) = setup();
    let set = |conn: &mut Connection, id: i64, shape: Option<&str>, height_cm: Option<f64>, image_id: Option<i64>| {
        catalog::set_shape3d(conn, &admin, id, &catalog::Shape3dInput { shape: shape.map(Into::into), height_cm, image_id })
    };
    let huile = product(&mut conn, &admin, "Huile 1 L", 900, 1200, 6.0);
    let sucre = product(&mut conn, &admin, "Sucre 1 kg", 500, 650, 3.0);
    let p = set(&mut conn, huile, Some("round"), Some(28.5), None).unwrap();
    assert_eq!((p.shape3d.as_deref(), p.height_cm), (Some("round"), Some(28.5)));
    assert!(set(&mut conn, huile, Some("cube"), None, None).is_err(), "forme inconnue");
    assert!(set(&mut conn, huile, None, Some(900.0), None).is_err(), "taille impossible");
    assert!(set(&mut conn, huile, None, None, Some(9999)).is_err(), "photo inconnue");
    let kept = catalog::get_product(&conn, huile).unwrap();
    assert_eq!((kept.shape3d.as_deref(), kept.height_cm), (Some("round"), Some(28.5)), "un refus ne change rien");

    // Nouvelle photo : l'ancienne est effacée quand plus rien ne l'utilise. Enregistrer la fiche ensuite (comme le
    // ferait un appareil resté en 0.42) garde la forme et la taille.
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let (one, two) = (media::save(&conn, "image/png", png).unwrap(), media::save(&conn, "image/png", png).unwrap());
    set(&mut conn, huile, Some("round"), Some(28.5), Some(one)).unwrap();
    let p = set(&mut conn, huile, Some("round"), Some(28.5), Some(two)).unwrap();
    assert_eq!(p.image_id, Some(two));
    assert!(media::get(&conn, one).unwrap().is_none(), "ancienne photo effacée");
    // Sans photo donnée, celle du produit reste ; zéro centimètre veut dire « automatique ».
    let p = set(&mut conn, huile, None, Some(0.0), None).unwrap();
    assert_eq!((p.shape3d, p.height_cm, p.image_id), (None, None, Some(two)));

    // Deux produits dans la même case, l'un des deux aussi dans une autre : emplacement principal reconnu.
    let types = plan::get(&conn).unwrap().types;
    let shelf = types.iter().find(|t| t.code == "gondole").unwrap().id;
    let go = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(shelf), ..Default::default() }).unwrap();
    let slots = plan::contents(&conn, go.id).unwrap().slots;
    for (pid, slot) in [(sucre, 0), (huile, 0), (huile, 1)] {
        plan::put(&mut conn, &admin, plan::PutInput { product_id: pid, location_id: slots[slot].id, from_location_id: None, primary: None }).unwrap();
    }
    let fill = plan::floor_fill(&conn, go.floor_id).unwrap();
    assert_eq!(fill.len(), 2);
    let names = |c: &plan::CellFill| c.items.iter().map(|i| (i.name.clone(), i.primary)).collect::<Vec<_>>();
    let shared = fill.iter().find(|c| c.products == 2).unwrap();
    assert_eq!(names(shared), vec![("Huile 1 L".to_string(), true), ("Sucre 1 kg".to_string(), true)], "photo d'abord");
    let other = fill.iter().find(|c| c.products == 1).unwrap();
    assert_eq!(names(other), vec![("Huile 1 L".to_string(), false)]);
    // Vente du dernier sucre : la case reste, son stock tombe à zéro.
    conn.execute("UPDATE products SET stock = 0 WHERE id = ?1", [sucre]).unwrap();
    let fill = plan::floor_fill(&conn, go.floor_id).unwrap();
    let empty = fill.iter().flat_map(|c| &c.items).find(|i| i.id == sucre).unwrap();
    assert_eq!(empty.stock, Some(0.0));
}

#[test]
fn default_team_staff_management_and_deletion() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    // Équipe par défaut : administrateur, gestionnaire et caissière, avec leur PIN.
    let mut conn = db::open_in_memory().unwrap();
    let input = |pin: &str| auth::SetupInput {
        shop_name: "Boutique".into(), shop_phone: None, shop_address: None, currency_symbol: "FCFA".into(), currency_decimals: 0,
        full_name: "Awa Traoré".into(), username: None, pin: pin.into(), team: None, lang: None, country: None,
        currency_code: None, currency_position: None,
    };
    assert!(auth::initial_setup(&mut conn, input("4826")).unwrap_err().to_string().contains("6 chiffres"));
    let setup = auth::initial_setup(&mut conn, input(ADMIN_PIN)).unwrap();
    let team: Vec<(String, String)> = setup.team.iter().map(|m| (m.role.clone(), m.username.clone())).collect();
    assert_eq!(team, vec![("manager".into(), "gestionnaire".into()), ("cashier".into(), "caisse1".into())]);
    let all = users::list(&conn).unwrap();
    assert_eq!(all.len(), 3);
    assert!(all.iter().all(|u| u.has_pin));
    assert_eq!(all.iter().filter(|u| u.internet_access).count(), 1, "Internet : l'administrateur seulement, au départ");
    let caisse1 = auth::account_by_username(&conn, "caisse1").unwrap().unwrap();
    assert!(auth::check_pin(&conn, &caisse1, &setup.team[1].pin).unwrap().is_some());
    // Postes suivants proposés par le logiciel.
    assert_eq!(users::next_username(&conn, "cashier").unwrap(), "caisse2");
    assert_eq!(users::next_username(&conn, "manager").unwrap(), "gestionnaire2");
    let admin = setup.user;
    assert!(users::create(&conn, &admin, users::UserInput {
        username: Some("caisse2".into()), full_name: "Caissière 2".into(), role: "cashier".into(), ..Default::default()
    }).is_err(), "PIN obligatoire");
    let c2 = users::create(&conn, &admin, users::UserInput {
        username: Some("caisse2".into()), full_name: "Caissière 2".into(), role: "cashier".into(), pin: Some("5173".into()), ..Default::default()
    }).unwrap();
    assert!(users::create(&conn, &admin, users::UserInput {
        username: Some("CAISSE2".into()), full_name: "X".into(), role: "cashier".into(), pin: Some("5173".into()), ..Default::default()
    }).is_err(), "identifiant déjà pris");
    // Devenir administrateur : nouveau PIN de 6 chiffres exigé.
    assert!(users::update(&conn, &admin, c2, users::UserInput { full_name: "Caissière 2".into(), role: "admin".into(), ..Default::default() }).is_err());
    // Nouveau PIN donné par l'administrateur.
    users::reset_pin(&conn, &admin, c2, "6284").unwrap();
    assert!(users::reset_pin(&conn, &admin, admin.id, "6284").is_err(), "administrateur : 6 chiffres");
    let a2 = auth::account_by_id(&conn, c2).unwrap().unwrap();
    assert!(auth::check_pin(&conn, &a2, "6284").unwrap().is_some());

    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let rpc = |o: &Origin, cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, o, cmd, a);
    let anon = Origin::Remote(None);
    let boss = Origin::Local;
    rpc(&boss, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    let sugg = rpc(&boss, "suggest_staff", json!({"role": "cashier"})).unwrap();
    assert_eq!(sugg["username"], "caisse3");
    assert_eq!(sugg["pin"].as_str().unwrap().len(), 4);
    // Blocage : la session de la personne est fermée et elle ne peut plus se connecter.
    let t = rpc(&anon, "login", json!({"username": "caisse2", "pin": "6284"})).unwrap()["token"].as_str().unwrap().to_string();
    let c2o = Origin::Remote(Some(t));
    assert!(rpc(&c2o, "list_products", json!({})).is_ok());
    rpc(&boss, "save_user", json!({"id": c2, "input": {"full_name": "Caissière 2", "role": "cashier", "active": false}, "pin": ADMIN_PIN})).unwrap();
    assert!(rpc(&c2o, "list_products", json!({})).is_err());
    assert!(rpc(&anon, "login", json!({"username": "caisse2", "pin": "6284"})).unwrap_err().to_string().contains("bloqué"));
    // Suppression : compte qui a travaillé (connexions au journal) → gardé pour l'historique, identifiant libéré.
    let r = rpc(&boss, "delete_user", json!({"id": c2, "pin": ADMIN_PIN})).unwrap();
    assert_eq!(r["erased"], false);
    assert!(rpc(&anon, "login", json!({"username": "caisse2", "pin": "6284"})).is_err());
    assert_eq!(rpc(&boss, "list_users", json!({})).unwrap().as_array().unwrap().len(), 3);
    let c3 = rpc(&boss, "save_user", json!({"input": {"username": "caisse2", "full_name": "Nouvelle", "role": "cashier", "pin": "7395"}, "pin": ADMIN_PIN}));
    assert!(c3.is_ok(), "identifiant réutilisable : {c3:?}");
    // Compte jamais utilisé → effacé.
    let id = state.conn().query_row("SELECT id FROM users WHERE username = 'caisse2'", [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(rpc(&boss, "delete_user", json!({"id": id, "pin": ADMIN_PIN})).unwrap()["erased"], true);
    // Le dernier administrateur ne peut être ni supprimé ni bloqué.
    assert!(rpc(&boss, "delete_user", json!({"id": admin.id, "pin": ADMIN_PIN})).is_err());
    // Actions d'une personne (journal filtré).
    let log = rpc(&boss, "list_audit_log", json!({"filter": {"user_id": c2}})).unwrap();
    assert!(log.as_array().unwrap().iter().all(|e| e["username"] == "caisse2"));
    assert!(!log.as_array().unwrap().is_empty());
}

#[test]
fn internet_phones_access_codes_and_admin_pin_reset() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (conn, admin) = setup();
    let fatou = users::create(&conn, &admin, users::UserInput {
        username: Some("fatou".into()), full_name: "Fatou".into(), role: "cashier".into(), pin: Some("4826".into()), ..Default::default()
    }).unwrap();
    users::create(&conn, &admin, users::UserInput {
        username: Some("moussa".into()), full_name: "Moussa".into(), role: "manager".into(), pin: Some("7395".into()), ..Default::default()
    }).unwrap();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let rpc = |o: &Origin, cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, o, cmd, a);
    let anon = Origin::Remote(None);
    let net = |mut a: serde_json::Value| {
        a["__route"] = json!("internet");
        a["__ip"] = json!("41.73.10.40");
        a
    };
    // Sans téléphone autorisé : refus, même avec le bon PIN.
    assert!(rpc(&anon, "login", net(json!({"username": "fatou", "pin": "4826"}))).unwrap_err().to_string().contains("pas encore autorisé"));
    let info = rpc(&anon, "login_info", net(json!({}))).unwrap();
    assert_eq!((info["internet"].as_bool(), info["device"].is_null()), (Some(true), true));

    // L'administrateur génère un code d'accès (8 lettres et chiffres) pour Fatou.
    let boss = Origin::Local;
    rpc(&boss, "login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    assert!(rpc(&boss, "create_access_code", json!({"user_id": fatou})).is_err(), "PIN administrateur exigé");
    let code = rpc(&boss, "create_access_code", json!({"user_id": fatou, "pin": ADMIN_PIN})).unwrap();
    let code = code["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 8);
    let fatou_row = rpc(&boss, "list_users", json!({})).unwrap();
    let fr = fatou_row.as_array().unwrap().iter().find(|u| u["username"] == "fatou").unwrap().clone();
    assert_eq!(fr["internet_access"], true, "le code autorise l'accès Internet");
    // Code faux, puis bon code (tapé en minuscules avec un tiret) : le téléphone est autorisé et connecté.
    let authz = |code: &str, pin: &str| rpc(&anon, "authorize_device_code", net(json!({"username": "fatou", "pin": pin, "code": code, "label": "Tecno de Fatou"})));
    assert!(authz("ABCDEFGH", "4826").unwrap_err().to_string().contains("Code d'accès"));
    assert!(authz(&code, "9157").is_err());
    let typed = format!("{}-{}", &code[..4], &code[4..]).to_lowercase();
    let r = authz(&typed, "4826").unwrap();
    let device = r["device"].as_str().unwrap().to_string();
    assert_eq!(r["user"]["username"], "fatou");
    assert!(authz(&code, "4826").is_err(), "un code ne sert qu'une fois");
    // Ensuite : identifiant + PIN suffisent sur ce téléphone, pour Fatou seulement.
    let info = rpc(&anon, "login_info", net(json!({"device": device}))).unwrap();
    assert_eq!(info["device"]["user_name"], "Fatou");
    let t = rpc(&anon, "login", net(json!({"username": "fatou", "pin": "4826", "device": device}))).unwrap()["token"].as_str().unwrap().to_string();
    let phone = Origin::Remote(Some(t));
    assert!(rpc(&phone, "list_products", json!({})).is_ok());
    assert!(rpc(&anon, "login", net(json!({"username": "moussa", "pin": "7395", "device": device}))).unwrap_err().to_string().contains("autre personne"));
    // L'administrateur retire le téléphone : la session se ferme, la connexion est refusée.
    let devices = rpc(&boss, "list_devices", json!({})).unwrap();
    assert_eq!(devices.as_array().unwrap().len(), 1);
    assert_eq!(devices[0]["label"], "Tecno de Fatou");
    rpc(&boss, "revoke_device", json!({"id": devices[0]["id"]})).unwrap();
    assert!(rpc(&phone, "list_products", json!({})).is_err());
    assert!(rpc(&anon, "login", net(json!({"username": "fatou", "pin": "4826", "device": device}))).is_err());

    // Téléphone autorisé par le compte boutique : tout le personnel qui a l'accès Internet.
    let (_, owner_device) = devices::register(&state.conn(), None, "account", "Téléphone de la patronne").unwrap();
    assert!(rpc(&anon, "login", net(json!({"username": "admin", "pin": ADMIN_PIN, "device": owner_device}))).is_ok());
    let refused = rpc(&anon, "login", net(json!({"username": "moussa", "pin": "7395", "device": owner_device}))).unwrap_err();
    assert!(refused.to_string().contains("pas autorisé pour ce compte"), "{refused}");
    // Au magasin (réseau local), pas besoin de téléphone autorisé.
    assert!(rpc(&anon, "login", json!({"username": "moussa", "pin": "7395"})).is_ok());

    // PIN administrateur oublié : refait après vérification du compte boutique (6 chiffres, compte débloqué).
    let conn = state.conn();
    assert!(auth::reset_admin_pin(&conn, None, "4826").is_err());
    assert!(auth::reset_admin_pin(&conn, Some("fatou"), "618273").is_err(), "seulement un administrateur");
    let r = auth::reset_admin_pin(&conn, None, "618273").unwrap();
    assert_eq!(r.username, "admin");
    let a = auth::account_by_username(&conn, "admin").unwrap().unwrap();
    assert!(auth::check_pin(&conn, &a, "618273").unwrap().is_some());
}

#[test]
fn migration_to_pin_only_staff() {
    let conn = Connection::open_in_memory().unwrap();
    for i in 0..8 {
        conn.execute_batch(db::migration_sql(i)).unwrap();
    }
    conn.execute_batch("PRAGMA user_version = 8; PRAGMA foreign_keys = ON;").unwrap();
    let pin = auth::hash_password("4826").unwrap();
    let pwd = auth::hash_password("secret123").unwrap();
    conn.execute(
        "INSERT INTO users (id, username, full_name, password_hash, pin_hash, role) VALUES
             (1, 'admin', 'Admin', ?2, NULL, 'admin'), (2, 'awa', 'Awa', ?2, ?1, 'cashier'), (3, 'issa', 'Issa', ?2, NULL, 'manager')",
        rusqlite::params![pin, pwd],
    )
    .unwrap();
    db::migrate_for_test(&conn).unwrap();
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
    assert_eq!(count("PRAGMA user_version"), 23);
    // Plus de mot de passe, sauf pour l'administrateur qui n'a pas encore de PIN.
    assert_eq!(count("SELECT COUNT(*) FROM users WHERE password_hash <> ''"), 1);
    assert_eq!(count("SELECT internet_access FROM users WHERE id = 1"), 1);
    assert_eq!(count("SELECT internet_access FROM users WHERE id = 2"), 0);
    let awa = auth::account_by_username(&conn, "awa").unwrap().unwrap();
    assert!(auth::check_pin(&conn, &awa, "4826").unwrap().is_some());
    let issa = auth::account_by_username(&conn, "issa").unwrap().unwrap();
    assert!(auth::check_pin(&conn, &issa, "4826").unwrap_err().to_string().contains("l'administrateur doit"));
    // L'administrateur sans PIN : ancien mot de passe une dernière fois, puis création de son PIN (6 chiffres).
    let admin = auth::login_password(&conn, "admin", "secret123").unwrap();
    assert!(auth::set_own_pin(&conn, &admin, "secret123", "4826").is_err());
    auth::set_own_pin(&conn, &admin, "secret123", "604813").unwrap();
    assert!(auth::login_password(&conn, "admin", "secret123").is_err());
    let users = auth::login_users(&conn).unwrap();
    assert!(users.iter().all(|u| !u.legacy_password));
}

#[test]
fn several_activities_and_layout_preview() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (conn, admin) = setup();
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let rpc = |cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, &Origin::Local, cmd, a);
    rpc("login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    // Premier choix sans PIN ; supérette + quincaillerie : fonctions et catégories réunies.
    let r = rpc("set_business_type", json!({"ids": ["superette", "hardware"], "seed": true})).unwrap();
    assert_eq!(r["settings"]["business_type"], "superette");
    assert_eq!(r["settings"]["business_types"], "superette,hardware");
    let features = r["settings"]["enabled_features"].as_str().unwrap().to_string();
    assert!(features.contains("expiry") && features.contains("sku"), "{features}");
    // Changer ensuite demande le PIN ; plus de 3 activités refusé.
    assert!(rpc("set_business_type", json!({"ids": ["bar"]})).is_err());
    assert!(rpc("set_business_type", json!({"ids": ["bar", "restaurant", "kiosk", "phones"], "pin": ADMIN_PIN})).is_err());

    // Aperçu : rien n'est enregistré ; rayons nommés ; hauteur sous plafond respectée.
    let floors = plan::get(&state.conn()).unwrap().floors.len();
    let preview = rpc("plan_preview_layout", json!({"input": {"width": 12.0, "depth": 9.0, "height": 2.6, "entry": "bottom", "storage_room": true}})).unwrap();
    assert_eq!(plan::get(&state.conn()).unwrap().floors.len(), floors);
    assert_eq!(preview["floor"]["wall_height"], 2.6);
    let fx = preview["fixtures"].as_array().unwrap();
    let names: Vec<&str> = fx.iter().filter(|f| f["type_code"] == "zone_vente").map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Alimentation", "Quincaillerie"]);
    assert!(fx.iter().all(|f| f["type_code"] == "zone_vente" || f["type_code"] == "zone_reserve" || f["height"].as_f64().unwrap() <= 2.6 + 1e-9));
    assert!(fx.iter().any(|f| f["type_code"] == "gondole") && fx.iter().any(|f| f["type_code"] == "rack"));
    // Garder ce plan : même proposition, enregistrée, avec la hauteur des murs.
    let floor_id = rpc("plan_generate_layout", json!({"input": {"name": "Rez-de-chaussée", "width": 12.0, "depth": 9.0, "height": 2.6, "entry": "bottom", "storage_room": true}})).unwrap();
    let p = plan::get(&state.conn()).unwrap();
    let floor = p.floors.iter().find(|f| Some(f.id) == floor_id.as_i64()).unwrap();
    assert_eq!((floor.name.as_str(), floor.wall_height, floor.width, floor.depth), ("Rez-de-chaussée", 2.6, 14.0, 11.0));
    let saved = p.fixtures.iter().filter(|f| f.floor_id == floor.id).count();
    assert_eq!(saved, fx.len());
    let rack_heights: Vec<f64> = p.fixtures.iter().filter(|f| f.floor_id == floor.id && f.type_code == "rack").map(|f| f.height).collect();
    assert!(!rack_heights.is_empty() && rack_heights.iter().all(|h| (*h - 2.5).abs() < 1e-9), "{rack_heights:?}");
    // Étage : escalier, ni porte d'entrée ni caisse.
    let up = rpc("plan_preview_layout", json!({"input": {"width": 8.0, "depth": 6.0, "entry": "left", "upstairs": true, "activities": ["fashion"]}})).unwrap();
    let up = up["fixtures"].as_array().unwrap();
    assert!(up.iter().any(|f| f["type_code"] == "escalier") && !up.iter().any(|f| f["type_code"] == "caisse"));

    // Dessin du bâtiment en fond : posé, puis retiré (l'image est supprimée).
    let media = rpc("upload_image", json!({"mime": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="})).unwrap();
    let fid = floor.id;
    assert!(rpc("plan_set_backdrop", json!({"input": {"floor_id": fid, "media_id": media, "x": 1.0, "y": 1.0, "w": 0.1, "h": 8.0}})).is_err());
    rpc("plan_set_backdrop", json!({"input": {"floor_id": fid, "media_id": media, "x": 1.0, "y": 1.0, "w": 12.0, "h": 9.0, "opacity": 0.5}})).unwrap();
    let f = plan::get(&state.conn()).unwrap().floors.into_iter().find(|f| f.id == fid).unwrap();
    assert_eq!(f.backdrop_id, media.as_i64());
    assert_eq!(f.backdrop.unwrap()["w"], 12.0);
    rpc("plan_set_backdrop", json!({"input": {"floor_id": fid, "media_id": null}})).unwrap();
    // La copie automatique « Avant : dessin du bâtiment changé » garde l'image (on peut y revenir) ;
    // l'image est effacée avec la dernière version qui l'utilise.
    let media_left = || -> i64 { state.conn().query_row("SELECT COUNT(*) FROM media", [], |r| r.get(0)).unwrap() };
    assert_eq!(media_left(), 1);
    let versions = plan_versions::list(&state.conn()).unwrap();
    assert!(versions.iter().any(|v| v.auto && v.name == "Avant : dessin du bâtiment changé"));
    for v in versions {
        plan_versions::delete(&state.conn(), &admin, v.id).unwrap();
    }
    assert_eq!(media_left(), 0);
}

// ───────────────────────────── 0.15 : prix de gros, promotions, retours, avoirs, rapports Z ─────────────────────────────

fn customer(conn: &Connection, user: &SessionUser, name: &str, wholesale: bool) -> partners::Customer {
    partners::save_customer(
        conn,
        user,
        None,
        partners::CustomerInput {
            name: name.into(),
            phone: None,
            email: None,
            address: None,
            notes: None,
            credit_limit: None,
            wholesale: Some(wholesale),
        },
    )
    .unwrap()
}

fn promotion(name: &str, kind: &str, value: i64, product_id: Option<i64>, category_id: Option<i64>, from: &str, to: &str) -> promotions::PromotionInput {
    promotions::PromotionInput {
        id: None,
        name: name.into(),
        kind: kind.into(),
        value,
        product_id,
        category_id,
        starts_on: from.into(),
        ends_on: to.into(),
        active: None,
    }
}

#[test]
fn wholesale_prices_promotions_and_quotes() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let riz = product(&mut conn, &admin, "Riz 25kg", 9000, 12_000, 100.0);
    conn.execute("UPDATE products SET wholesale_price = 11000, wholesale_min_qty = 5 WHERE id = ?1", [riz]).unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let quote = |conn: &Connection, qty: f64, customer: Option<i64>| {
        sales::quote(conn, &[sales::QuoteItem { product_id: riz, quantity: qty, packaging_id: None, variant_id: None }], customer).unwrap().remove(0).price
    };

    // Prix de gros à partir de 5 sacs ; tout de suite pour un client grossiste.
    assert_eq!((quote(&conn, 4.0, None).unit_price, quote(&conn, 4.0, None).kind), (12_000, "retail"));
    assert_eq!((quote(&conn, 5.0, None).unit_price, quote(&conn, 5.0, None).kind), (11_000, "wholesale"));
    let grossiste = customer(&conn, &admin, "Grossiste Diallo", true);
    assert!(grossiste.wholesale);
    assert_eq!(quote(&conn, 1.0, Some(grossiste.id)).kind, "wholesale");
    // Une caissière ne peut pas faire d'un client un grossiste.
    assert!(!customer(&conn, &caisse, "Client", true).wholesale);
    // Prix de gros supérieur au prix normal : refusé.
    let p = catalog::get_product(&conn, riz).unwrap();
    let bad = catalog::ProductInput {
        barcode: p.barcode.clone(), name: p.name.clone(), description: None, category_id: None, supplier_id: None, unit: None,
        purchase_price: 9000, sale_price: 12_000, tax_rate: None, min_stock: None, track_stock: Some(true), active: Some(true),
        image_id: None, location_id: None, expiry_date: None, initial_stock: None, brand: None, sku: None, packagings: None,
        wholesale_price: Some(13_000), wholesale_min_qty: Some(5.0),
        video_links: None,
    };
    assert!(catalog::save_product(&mut conn, &admin, Some(riz), bad).is_err());

    // Promotion de catégorie -20 % (catégorie parente) : 9 600, plus bas que le prix de gros.
    let cereales = templates::find_or_create(&conn, "Céréales", None, "#a16207", 0).unwrap().0;
    let riz_cat = templates::find_or_create(&conn, "Riz", Some(cereales), "#a16207", 0).unwrap().0;
    conn.execute("UPDATE products SET category_id = ?1 WHERE id = ?2", [riz_cat, riz]).unwrap();
    let promo = promotions::save(&conn, &admin, promotion("Fin d'année", "percent", 20, None, Some(cereales), &today, &today)).unwrap();
    assert_eq!(promo.state, "current");
    let p = quote(&conn, 5.0, None);
    assert_eq!((p.unit_price, p.kind, p.regular_price), (9600, "promo", 12_000));
    assert_eq!(p.promotion_name.as_deref(), Some("Fin d'année"));
    // Prix promo : sur un article seulement, et inférieur au prix normal.
    assert!(promotions::save(&conn, &admin, promotion("X", "price", 12_000, Some(riz), None, &today, &today)).is_err());
    assert!(promotions::save(&conn, &admin, promotion("X", "price", 9000, None, Some(cereales), &today, &today)).is_err());
    assert!(promotions::save(&conn, &admin, promotion("X", "percent", 95, Some(riz), None, &today, &today)).is_err());
    // Promotion à venir : sans effet aujourd'hui.
    let later = promotions::save(&conn, &admin, promotion("Plus tard", "price", 5000, Some(riz), None, "2999-01-01", "2999-01-31")).unwrap();
    assert_eq!(later.state, "upcoming");
    assert_eq!(quote(&conn, 1.0, None).unit_price, 9600);

    // La vente enregistre le prix appliqué et le prix normal.
    cash::open(&conn, &caisse, 0).unwrap();
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(riz, 2.0)], "cash", 20_000, None)).unwrap();
    assert_eq!(sale.total, 19_200);
    assert_eq!((sale.items[0].price_kind.as_str(), sale.items[0].regular_price), ("promo", Some(12_000)));
    // Promotion supprimée : prix normal.
    promotions::delete(&conn, &admin, promo.id).unwrap();
    assert_eq!(quote(&conn, 2.0, None).kind, "retail");
}

#[test]
fn returns_credit_notes_and_z_reports() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let manager_id = users::create(&conn, &admin, users::UserInput {
        username: Some("gerant".into()), full_name: "Gérant".into(), role: "manager".into(), active: Some(true), pin: Some("7391".into()), internet_access: None,
    }).unwrap();
    let gerant = SessionUser { id: manager_id, username: "gerant".into(), full_name: "Gérant".into(), role: "manager".into(), has_pin: true, lang: None };
    let riz = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let huile = product(&mut conn, &admin, "Huile 1L", 900, 1200, 5.0);
    let session = cash::open(&conn, &caisse, 10_000).unwrap();
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(riz, 2.0), (huile, 2.0)], "cash", 10_000, None)).unwrap();
    assert_eq!(sale.total, 9400);
    let item = |name: &str| sale.items.iter().find(|i| i.product_name.starts_with(name)).unwrap().id;
    let ret = |items: Vec<(i64, f64, bool)>, method: &str| returns::ReturnInput {
        sale_id: sale.id,
        items: items.into_iter().map(|(sale_item_id, quantity, restock)| returns::ReturnItemInput { sale_item_id, quantity, restock }).collect(),
        refund_method: method.into(),
        refund_reference: None,
        reason: "Client mécontent".into(),
    };

    // Seule une caissière rend (caisse ouverte).
    assert!(returns::create_return(&mut conn, &gerant, &gerant, ret(vec![(item("Riz"), 1.0, true)], "cash")).is_err());
    // Espèces : 1 riz remis en rayon, 1 huile abîmée (pas remise en stock).
    let r = returns::create_return(&mut conn, &caisse, &gerant, ret(vec![(item("Riz"), 1.0, true), (item("Huile"), 1.0, false)], "cash")).unwrap();
    assert_eq!(r.total, 4700);
    assert!(r.number.starts_with('R'));
    assert_eq!(r.approved_by_name.as_deref(), Some("Gérant"));
    assert_eq!(stock_of(&conn, riz), 9.0);
    assert_eq!(stock_of(&conn, huile), 3.0);
    let s = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!((s.returns_count, s.refunds_cash, s.expected_now), (1, 4700, 10_000 + 9400 - 4700));
    // Pas plus que ce qui reste ; une vente avec retour ne s'annule plus.
    assert!(returns::create_return(&mut conn, &caisse, &gerant, ret(vec![(item("Riz"), 2.0, true)], "cash")).is_err());
    assert!(sales::cancel_sale(&mut conn, &admin, sale.id, "test").is_err());
    let again = sales::get_sale(&conn, sale.id).unwrap();
    assert_eq!(again.returned_total, 4700);
    assert_eq!(again.items.iter().map(|i| i.returned_quantity).sum::<f64>(), 2.0);

    // Avoir : créé par un retour, utilisé en partie, recrédité si la vente est annulée.
    let r2 = returns::create_return(&mut conn, &caisse, &gerant, ret(vec![(item("Riz"), 1.0, true)], "credit_note")).unwrap();
    let note = r2.credit_note.expect("avoir créé");
    assert_eq!((note.amount, note.balance, note.status.as_str()), (3500, 3500, "active"));
    assert!(note.code.starts_with(&note.number) && note.code.len() == note.number.len() + 5);
    assert!(sales::credit_note_by_code(&conn, &note.number).is_err(), "le numéro seul ne suffit pas");
    let pay = |method: &str, amount: i64, reference: &str| sales::PaymentInput { method: method.into(), amount, reference: Some(reference.into()), phone: None };
    let mut input = sale_input(vec![(huile, 1.0)], "cash", 0, None);
    input.payments = vec![pay("credit_note", 1200, &note.code.to_lowercase())];
    let s2 = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(s2.payments[0].method, "credit_note");
    assert_eq!(sales::credit_note_by_code(&conn, &note.code).unwrap().balance, 2300);
    let mut input = sale_input(vec![(riz, 1.0)], "cash", 0, None);
    input.payments = vec![pay("credit_note", 3500, &note.code)];
    assert!(sales::create_sale(&mut conn, &caisse, input).is_err(), "plus que le reste de l'avoir");
    sales::cancel_sale(&mut conn, &admin, s2.id, "erreur").unwrap();
    assert_eq!(sales::credit_note_by_code(&conn, &note.code).unwrap().balance, 3500);
    conn.execute("UPDATE credit_notes SET expires_on = '2000-01-01' WHERE id = ?1", [note.id]).unwrap();
    let mut input = sale_input(vec![(huile, 1.0)], "cash", 0, None);
    input.payments = vec![pay("credit_note", 1200, &note.code)];
    assert!(sales::create_sale(&mut conn, &caisse, input).unwrap_err().to_string().contains("expiré"));

    // Délai de retour dépassé (7 jours par défaut).
    conn.execute("UPDATE sales SET created_at = '2000-01-01 10:00:00' WHERE id = ?1", [sale.id]).unwrap();
    let late = returns::create_return(&mut conn, &caisse, &gerant, ret(vec![(item("Huile"), 1.0, true)], "cash")).unwrap_err();
    assert!(late.to_string().contains("jours"));

    // Rapport X, puis Z à la clôture : numéroté, chaîné, non modifiable.
    let x = zreport::build(&conn, session.id).unwrap();
    assert_eq!(x["returns"]["count"], 2);
    assert_eq!(x["returns"]["damaged"], 1200);
    assert_eq!(x["sales"]["cancelled_count"], 1);
    let expected = x["cash"]["expected"].as_i64().unwrap();
    let closed = cash::close(&conn, &caisse, cash::CloseInput { counted_amount: expected, note: None }).unwrap();
    assert_eq!(closed.z_number, Some(1));
    cash::open(&conn, &caisse, 5000).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(huile, 1.0)], "cash", 1200, None)).unwrap();
    let closed = cash::close(&conn, &caisse, cash::CloseInput { counted_amount: 6200, note: None }).unwrap();
    assert_eq!(closed.z_number, Some(2));
    let list = zreport::list(&conn, &zreport::ZFilter::default()).unwrap();
    assert_eq!(list.iter().map(|z| z.number).collect::<Vec<_>>(), vec![2, 1]);
    assert!(list.iter().all(|z| z.intact));
    assert_eq!(list[1].data["net_total"], 9400 - 8200);
    assert_eq!(list[0].data["cash"]["difference"], 0);
    assert!(conn.execute("UPDATE z_reports SET data = '{}' WHERE number = 1", []).is_err());
    assert!(conn.execute("DELETE FROM z_reports", []).is_err());
}

/// 0.46 : les retours sont déduits partout où l'on compte des ventes, le jour où l'article est rendu.
#[test]
fn returns_are_deducted_from_reports_and_dashboard() {
    let (mut conn, admin) = setup();
    let awa = cashier(&conn, &admin);
    let id = users::create(&conn, &admin, users::UserInput {
        username: Some("caisse2".into()), full_name: "Binta Test".into(), role: "cashier".into(), active: Some(true), pin: Some("7391".into()), internet_access: None,
    }).unwrap();
    let binta = SessionUser { id, username: "caisse2".into(), full_name: "Binta Test".into(), role: "cashier".into(), has_pin: true, lang: None };
    let riz = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let huile = product(&mut conn, &admin, "Huile 1L", 900, 1200, 5.0);
    let client = customer(&conn, &admin, "Moussa", false);
    let s1 = cash::open(&conn, &awa, 0).unwrap().id;
    let s2 = cash::open(&conn, &binta, 10_000).unwrap().id;
    let sale = sales::create_sale(&mut conn, &awa, sale_input(vec![(riz, 2.0), (huile, 2.0)], "cash", 9400, Some(client.id))).unwrap();
    let item = |name: &str| sale.items.iter().find(|i| i.product_name.starts_with(name)).unwrap().id;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let before = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!((before.gross_sales, before.revenue, before.margin, before.returns_count), (9400, 9400, 166, 0));

    // Binta rend à sa caisse des articles vendus par Awa : 1 riz remis en rayon, 1 huile abîmée.
    let ret = returns::create_return(&mut conn, &binta, &admin, returns::ReturnInput {
        sale_id: sale.id,
        items: vec![
            returns::ReturnItemInput { sale_item_id: item("Riz"), quantity: 1.0, restock: true },
            returns::ReturnItemInput { sale_item_id: item("Huile"), quantity: 1.0, restock: false },
        ],
        refund_method: "cash".into(),
        refund_reference: None,
        reason: "Client mécontent".into(),
    }).unwrap();
    assert_eq!(ret.total, 4700);

    let r = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!((r.gross_sales, r.returns_count, r.returns_total, r.revenue, r.sales_count), (9400, 1, 4700, 4700, 1));
    // Marges hors TVA (18 %). Riz : son coût revient en rayon ; huile abîmée : tout le prix rendu est perdu.
    assert_eq!((r.margin, r.cost_total, r.damaged_cost), (166 - (4700 - 717 - 3000), 7800 - 3000, 900));
    assert_eq!(r.tax_total, sale.tax_total - ret.tax_total);
    // Encaissements bruts, argent rendu à côté.
    assert_eq!(r.by_payment.iter().map(|b| (b.label.as_str(), b.amount)).collect::<Vec<_>>(), vec![("cash", 9400)]);
    assert_eq!(r.refunds.iter().map(|b| (b.label.as_str(), b.count, b.amount)).collect::<Vec<_>>(), vec![("cash", 1, 4700)]);
    // Le retour est retiré à celle qui avait vendu ; chaque tableau retombe sur le total net.
    assert_eq!(r.by_user.iter().map(|b| (b.label.as_str(), b.count, b.amount, b.margin)).collect::<Vec<_>>(), vec![("Caissière Test", 1, 4700, -817)]);
    assert_eq!((r.by_category.iter().map(|b| b.amount).sum::<i64>(), r.by_category.iter().map(|b| b.margin).sum::<i64>()), (4700, -817));
    assert_eq!((r.by_day[0].revenue, r.by_day[0].margin, r.by_day[0].count), (4700, -817, 1));
    let top = |id: i64| r.top_products.iter().find(|p| p.product_id == id).map(|p| (p.quantity, p.revenue, p.margin));
    assert_eq!((top(riz), top(huile)), (Some((1.0, 3500, -34)), Some((1.0, 1200, -783))));

    let d = reports::dashboard(&conn, &admin).unwrap();
    assert_eq!((d.today_revenue, d.today_margin, d.today_count, d.today_returns), (4700, -817, 1, 4700));
    assert_eq!((d.month_revenue, d.month_returns, d.daily[13].revenue), (4700, 4700, 4700));
    assert_eq!((d.today_payments[0].amount, d.today_refunds[0].amount), (9400, 4700));
    let map = plan::sales_map(&conn, &today, &today).unwrap();
    assert_eq!((map.total, map.unplaced), (4700, 4700));
    assert_eq!(partners::get_customer(&conn, client.id).unwrap().purchases_total, 4700);
    let ia = crate::assistant::run(&conn, "get_sales_summary", &serde_json::json!({})).unwrap();
    assert_eq!((&ia["revenue"], &ia["gross_sales"], &ia["returns_total"]), (&4700.into(), &9400.into(), &4700.into()));
    // Tableau de bord d'un caissier : comme son rapport Z, la caisse qui a rendu l'argent.
    let st = cash::cashier_stats(&conn, &binta).unwrap();
    assert_eq!((st.today_total, st.today_returns), (-4700, 4700));
    assert_eq!(cash::cashier_stats(&conn, &awa).unwrap().today_total, 9400);
    // La somme des rapports Z de la journée est le chiffre d'affaires net.
    let net = |id: i64| zreport::build(&conn, id).unwrap()["net_total"].as_i64().unwrap();
    assert_eq!(net(s1) + net(s2), r.revenue);

    // Bilan du soir : mêmes chiffres, écarts des caisses clôturées, ruptures du moment.
    product(&mut conn, &admin, "Farine 1 kg", 400, 500, 0.0);
    cash::close(&conn, &binta, cash::CloseInput { counted_amount: 5000, note: None }).unwrap();
    let b = reports::day_summary(&conn, &today).unwrap();
    assert_eq!((b.gross_sales, b.returns_total, b.revenue, b.margin, b.sales_count, b.returns_count), (9400, 4700, 4700, -817, 1, 1));
    assert_eq!((b.closed_sessions, b.cash_difference, b.open_sessions), (1, -300, 1));
    assert_eq!((b.out_of_stock_count, b.out_of_stock.clone()), (1, vec!["Farine 1 kg".to_string()]));
    assert!(reports::day_summary(&conn, "hier").is_err());

    // Vente d'hier rendue aujourd'hui : hier ne change pas, le retour compte aujourd'hui.
    conn.execute("UPDATE sales SET created_at = datetime(created_at, '-1 day') WHERE id = ?1", [sale.id]).unwrap();
    let yesterday = (chrono::Local::now().date_naive() - chrono::Duration::days(1)).to_string();
    let y = reports::sales_report(&conn, &yesterday, &yesterday).unwrap();
    assert_eq!((y.revenue, y.margin, y.returns_total), (9400, 166, 0));
    let t = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!((t.gross_sales, t.revenue, t.margin, t.sales_count), (0, -4700, -983, 0));
    assert!(t.top_products.is_empty());
    assert_eq!(t.by_user.iter().map(|b| (b.count, b.amount)).collect::<Vec<_>>(), vec![(0, -4700)]);
    let both = reports::sales_report(&conn, &yesterday, &today).unwrap();
    assert_eq!((both.revenue, both.margin), (4700, -817));
}

/// Article libre rendu : son montant quitte les ventes, sans toucher la marge (jamais comptée).
#[test]
fn returned_free_item_leaves_the_report() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    cash::open(&conn, &caisse, 0).unwrap();
    let mut input = sale_input(vec![], "cash", 1000, None);
    input.items.push(sales::SaleItemInput { quantity: 1.0, free_price: Some(1000), free_name: Some("Bassine".into()), ..Default::default() });
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    returns::create_return(&mut conn, &caisse, &admin, returns::ReturnInput {
        sale_id: sale.id,
        items: vec![returns::ReturnItemInput { sale_item_id: sale.items[0].id, quantity: 1.0, restock: true }],
        refund_method: "cash".into(),
        refund_reference: None,
        reason: "Erreur".into(),
    }).unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let r = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!((r.gross_sales, r.revenue, r.margin, r.free_total, r.free_lines), (1000, 0, 0, 0, 1));
}

#[test]
fn discounts_need_validation_and_sales_are_not_duplicated() {
    let (mut conn, admin) = setup();
    let p = product(&mut conn, &admin, "Riz 5 kg", 2000, 4000, 50.0);
    let caisse = cashier(&conn, &admin);
    let gerant_id = users::create(&conn, &admin, users::UserInput {
        username: Some("gerant".into()), full_name: "Gérant Test".into(), role: "manager".into(), active: Some(true), pin: Some("5937".into()), internet_access: None,
    }).unwrap();
    let gerant = SessionUser { id: gerant_id, username: "gerant".into(), full_name: "Gérant Test".into(), role: "manager".into(), has_pin: true, lang: None };
    cash::open(&conn, &caisse, 0).unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let with_line_discount = |d: i64| {
        let mut input = sale_input(vec![(p, 2.0)], "cash", 8000, None);
        input.items[0].discount = Some(d);
        input
    };

    // 2 × 4 000 = 8 000 : remise de 400 (5 %) sans validation.
    let mut input = sale_input(vec![(p, 2.0)], "cash", 8000, None);
    input.discount = Some(400);
    assert_eq!(sales::create_sale(&mut conn, &caisse, input).unwrap().total, 7600);
    // 10 % : refusée sans validation, même envoyée directement au serveur (sans passer par l'écran).
    let err = sales::create_sale(&mut conn, &caisse, with_line_discount(800)).unwrap_err().to_string();
    assert!(err.contains("10 %") && err.contains("gestionnaire"), "{err}");
    // Ligne et ticket cumulés : 300 + 300 = 7,5 % → refusée aussi.
    let mut input = with_line_discount(300);
    input.discount = Some(300);
    assert!(sales::create_sale(&mut conn, &caisse, input).unwrap_err().to_string().contains("7,5 %"));
    // Une caissière ne valide pas ; le gérant oui (son PIN est vérifié par rpc), et c'est tracé.
    assert!(sales::create_sale_with(&mut conn, &caisse, with_line_discount(800), Some(&caisse)).is_err());
    let s = sales::create_sale_with(&mut conn, &caisse, with_line_discount(800), Some(&gerant)).unwrap();
    assert_eq!(s.total, 7200);
    let approved: Option<i64> = conn.query_row("SELECT discount_approved_by FROM sales WHERE id = ?1", [s.id], |r| r.get(0)).unwrap();
    assert_eq!(approved, Some(gerant_id));
    let trace: String = conn
        .query_row("SELECT details FROM audit_log WHERE action = 'Remise' AND entity_id = ?1", [s.id], |r| r.get(0))
        .unwrap();
    assert!(trace.contains("10 %") && trace.contains("validée par Gérant Test"), "{trace}");
    // Seuil réglable : à 10 %, la même remise passe sans validation.
    settings::set(&conn, "discount_free_percent", "10").unwrap();
    sales::create_sale(&mut conn, &caisse, with_line_discount(800)).unwrap();

    // Même ticket envoyé deux fois (réseau coupé pendant l'encaissement) : une seule vente, stock décompté une fois.
    let mut input = sale_input(vec![(p, 1.0)], "cash", 4000, None);
    input.client_ref = Some("caisse1-k3x9".into());
    let first = sales::create_sale(&mut conn, &caisse, input).unwrap();
    let stock_after = stock_of(&conn, p);
    let mut again = sale_input(vec![(p, 1.0)], "cash", 4000, None);
    again.client_ref = Some("caisse1-k3x9".into());
    let second = sales::create_sale(&mut conn, &caisse, again).unwrap();
    assert_eq!((first.id, first.number.clone()), (second.id, second.number));
    assert_eq!(stock_of(&conn, p), stock_after);
    // Le numéro d'un autre ne rend pas sa vente.
    let mut other = sale_input(vec![(p, 1.0)], "cash", 4000, None);
    other.client_ref = Some("caisse1-k3x9".into());
    assert!(sales::create_sale(&mut conn, &gerant, other).unwrap_err().to_string().contains("autre vente"));

    // Rapport : remises par caissier (lignes + ticket), dont celles validées par un responsable.
    let r = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!(r.discount_total, 2000);
    assert_eq!(r.discounts_by_user.len(), 1);
    let d = &r.discounts_by_user[0];
    assert_eq!((d.label.as_str(), d.count, d.amount, d.approved), ("Caissière Test", 3, 2000, 1));
}

#[test]
fn armchairs_sofas_and_table_seats() {
    let (mut conn, admin) = setup();
    let floor = plan::save_floor(&conn, &admin, None, plan::FloorInput { name: "Salle".into(), width: 12.0, depth: 8.0, wall_height: None, floor_style: None }).unwrap();
    let types = plan::get(&conn).unwrap().types;
    let ty = |code: &str| types.iter().find(|t| t.code == code && t.builtin).unwrap_or_else(|| panic!("meuble {code} absent")).id;
    let new = |conn: &Connection, code: &str, x: f64, y: f64, seat: Option<&str>| {
        plan::create_fixture(conn, Some(&admin), plan::FixtureInput { type_id: Some(ty(code)), floor_id: Some(floor), x: Some(x), y: Some(y), seat_style: seat.map(String::from), ..Default::default() }).unwrap()
    };
    let geo = |f: &plan::Fixture, x: f64, y: f64| plan::Geometry { id: f.id, x, y, w: f.w, h: f.h, rotation: f.rotation };

    // Sièges d'une table : gardés quand on change autre chose, « chaise » les remet par défaut.
    let t1 = new(&conn, "table_carree_4", 1.0, 1.0, Some("Rotin"));
    assert_eq!(t1.seat_style.as_deref(), Some("rotin"));
    let t1 = plan::update_fixture(&mut conn, &admin, t1.id, plan::FixtureInput { name: Some("Table du coin".into()), ..Default::default() }).unwrap();
    assert_eq!(t1.seat_style.as_deref(), Some("rotin"));
    let t1 = plan::update_fixture(&mut conn, &admin, t1.id, plan::FixtureInput { seat_style: Some("club".into()), w: Some(2.4), h: Some(2.4), ..Default::default() }).unwrap();
    assert_eq!((t1.seat_style.as_deref(), t1.w), (Some("club"), 2.4));
    assert!(plan::update_fixture(&mut conn, &admin, t1.id, plan::FixtureInput { seat_style: Some("trône".into()), ..Default::default() }).is_err());
    let t2 = new(&conn, "table_ronde_2", 6.0, 1.0, Some("chaise"));
    assert_eq!(t2.seat_style, None);

    // Coins salon : numérotés comme des tables ; fauteuils, pouf, chaise haute : une place chacun.
    let s4 = new(&conn, "salon_4", 8.0, 4.0, None);
    assert!(s4.code.starts_with('T') && s4.seats == 4, "{} : {} places", s4.code, s4.seats);
    assert_eq!(new(&conn, "salon_2", 1.0, 5.0, None).seats, 2);
    for code in ["fauteuil_club", "fauteuil_rotin", "fauteuil_plastique", "pouf", "chaise_haute"] {
        assert_eq!(new(&conn, code, 10.0, 7.0, None).seats, 1, "{code}");
    }
    let cp = new(&conn, "canape_3", 4.0, 6.0, None);
    assert!(cp.code.starts_with("CP") && cp.seats == 3);

    // Un fauteuil se pose contre une table sans la gêner ; un canapé, lui, barre le passage.
    let ft = new(&conn, "fauteuil_club", 5.0, 5.0, None);
    plan::move_fixtures(&mut conn, vec![geo(&ft, 1.2, 1.2)]).unwrap();
    let err = plan::move_fixtures(&mut conn, vec![geo(&cp, 1.0, 1.0)]).unwrap_err().to_string();
    assert!(err.contains("Place occupée"), "{err}");

    // Niveau dupliqué : les tables gardent leurs sièges.
    let copy = plan::duplicate_floor(&mut conn, &admin, floor).unwrap();
    let plan = plan::get(&conn).unwrap();
    let twin = plan.fixtures.iter().find(|f| f.floor_id == copy && f.type_id == t1.type_id).unwrap();
    assert_eq!(twin.seat_style.as_deref(), Some("club"));
}

#[test]
fn plan_refuses_overlaps_and_shows_stock_and_sales() {
    let (mut conn, admin) = setup();
    let floor = plan::save_floor(&conn, &admin, None, plan::FloorInput { name: "Salle test".into(), width: 10.0, depth: 6.0, wall_height: None, floor_style: None }).unwrap();
    let types = plan::get(&conn).unwrap().types;
    let ty = |code: &str| types.iter().find(|t| t.code == code).unwrap().id;
    let new = |conn: &Connection, code: &str, x: f64, y: f64| {
        plan::create_fixture(conn, Some(&admin), plan::FixtureInput { type_id: Some(ty(code)), floor_id: Some(floor), x: Some(x), y: Some(y), ..Default::default() }).unwrap()
    };
    let geo = |f: &plan::Fixture, x: f64, y: f64| plan::Geometry { id: f.id, x, y, w: f.w, h: f.h, rotation: f.rotation };
    let go1 = new(&conn, "gondole", 1.0, 1.0);
    let go2 = new(&conn, "gondole", 1.0, 3.0);
    let zone = new(&conn, "zone_vente", 0.0, 0.0);

    // Vue de dessus comme en 3D : chevauchement refusé, sortie du niveau refusée ; rien n'a bougé.
    let err = plan::move_fixtures(&mut conn, vec![geo(&go2, 1.5, 1.5)]).unwrap_err().to_string();
    assert!(err.contains(&format!("Place occupée par {}", go1.name)), "{err}");
    let err = plan::move_fixtures(&mut conn, vec![geo(&go2, 8.0, 3.0)]).unwrap_err().to_string();
    assert!(err.contains("sortirait du niveau « Salle test »"), "{err}");
    assert_eq!((plan::get_fixture(&conn, go2.id).unwrap().x, plan::get_fixture(&conn, go2.id).unwrap().y), (1.0, 3.0));
    // Une pièce se pose librement ; des meubles déplacés ensemble sont contrôlés à leurs nouvelles places.
    plan::move_fixtures(&mut conn, vec![geo(&zone, 0.5, 0.0)]).unwrap();
    plan::move_fixtures(&mut conn, vec![geo(&go1, 5.0, 3.0), geo(&go2, 5.0, 5.0)]).unwrap();
    // Plan dessiné avant la 0.17 : deux meubles qui se chevauchaient déjà peuvent encore bouger.
    conn.execute("UPDATE fixtures SET x = 5.5, y = 3.3 WHERE id = ?1", [go2.id]).unwrap();
    plan::move_fixtures(&mut conn, vec![geo(&go2, 5.6, 3.3)]).unwrap();
    // Une nouvelle taille passe par le même contrôle.
    let err = plan::update_fixture(&mut conn, &admin, go1.id, plan::FixtureInput { w: Some(6.0), ..Default::default() }).unwrap_err().to_string();
    assert!(err.contains("sortirait du niveau"), "{err}");
    plan::move_fixtures(&mut conn, vec![geo(&go2, 1.0, 1.0)]).unwrap();

    // Meuble posé sur un autre (dupliquer, palette) : il prend la place libre la plus proche.
    let dup = plan::create_fixture_free(&conn, Some(&admin), plan::FixtureInput { type_id: Some(ty("gondole")), floor_id: Some(floor), x: Some(1.2), y: Some(1.2), ..Default::default() }).unwrap();
    assert_eq!((dup.x, dup.y), (1.2, 1.9), "juste sous la gondole occupée");

    // État du stock : rupture, stock bas, péremption proche (le plus grave colore la case).
    let slots = plan::contents(&conn, go1.id).unwrap().slots;
    let out = product(&mut conn, &admin, "Lait en poudre", 900, 1200, 0.0);
    let low = product(&mut conn, &admin, "Sucre 1kg", 500, 700, 1.0);
    let ok = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let exp = product(&mut conn, &admin, "Yaourt", 200, 300, 10.0);
    conn.execute("UPDATE products SET expiry_date = date('now', 'localtime', '+3 days') WHERE id = ?1", [exp]).unwrap();
    for (p, s) in [(out, 0), (low, 0), (ok, 1), (exp, 2)] {
        plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: slots[s].id, from_location_id: None, primary: None }).unwrap();
    }
    let st = plan::floor_status(&conn, floor).unwrap();
    assert_eq!(st.alert_days, 30);
    let f = st.fixtures.iter().find(|f| f.fixture_id == go1.id).unwrap();
    assert_eq!((f.products, f.out_of_stock, f.low_stock, f.expiring, f.alerts), (4, 1, 1, 1, 3));
    let cell = |s: usize| st.cells.iter().find(|c| c.fixture_id == go1.id && c.level == slots[s].level && c.section == slots[s].section).map(|c| c.status);
    assert_eq!((cell(0), cell(1), cell(2)), (Some("out"), None, Some("expiring")));
    let alerts = plan::fixture_alerts(&conn, go1.id).unwrap();
    assert_eq!(
        alerts.iter().map(|a| (a.name.as_str(), a.status)).collect::<Vec<_>>(),
        vec![("Lait en poudre", "out"), ("Sucre 1kg", "low"), ("Yaourt", "expiring")]
    );
    let in_fixture = catalog::list_products(&conn, &catalog::ProductFilter { fixture_id: Some(go1.id), ..Default::default() }).unwrap();
    assert_eq!(in_fixture.len(), 4, "étiquettes de rayon du meuble");

    // Carte des ventes : chaque vente compte pour le meuble de l'emplacement principal ; un produit non rangé à part.
    let caisse = cashier(&conn, &admin);
    cash::open(&conn, &caisse, 0).unwrap();
    let loose = product(&mut conn, &admin, "Pain", 100, 150, 20.0);
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(ok, 2.0), (loose, 4.0)], "cash", 10_000, None)).unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let map = plan::sales_map(&conn, &today, &today).unwrap();
    assert_eq!((map.total, map.unplaced), (7600, 600));
    let s = map.fixtures.iter().find(|s| s.fixture_id == go1.id).unwrap();
    assert_eq!((s.revenue, s.margin, s.quantity, s.products), (7000, -68, 2.0, 1));
    assert!(plan::sales_map(&conn, "2026-13-01", &today).is_err());
    assert!(plan::sales_map(&conn, &today, "2020-01-01").is_err());
}

// ───────────────────────────── 0.19 : compte client et programme client fidèle ─────────────────────────────

fn client(conn: &Connection, admin: &SessionUser, name: &str, limit: i64) -> i64 {
    partners::save_customer(
        conn,
        admin,
        None,
        partners::CustomerInput { name: name.into(), phone: None, email: None, address: None, notes: None, credit_limit: Some(limit), wholesale: None },
    )
    .unwrap()
    .id
}

fn pay(method: &str, amount: i64) -> sales::PaymentInput {
    sales::PaymentInput { method: method.into(), amount, reference: None, phone: None }
}

fn money_in(customer_id: i64, amount: i64) -> partners::CustomerPaymentInput {
    partners::CustomerPaymentInput { customer_id, amount, method: "cash".into(), reference: None, phone: None, note: None }
}

#[test]
fn customer_account_funds_first_then_debt_within_limit() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Riz", 400, 1000, 100.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let awa = client(&conn, &admin, "Awa", 0);

    // Versement de 5 000 sans dette : des fonds sur le compte (solde négatif), l'argent entre dans le tiroir.
    let c = partners::record_payment(&mut conn, &caisse, money_in(awa, 5000)).unwrap();
    assert_eq!(c.balance, -5000);
    assert_eq!(cash::current_session(&conn, &caisse).unwrap().unwrap().expected_now, 5000);

    // Achat de 3 000 payé avec le compte : les fonds baissent, rien n'entre dans le tiroir.
    let mut input = sale_input(vec![(p, 3.0)], "credit", 0, Some(awa));
    input.payments = vec![pay("account", 3000)];
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!((sale.account_amount, sale.credit_amount, sale.payment_method.as_str()), (3000, 0, "account"));
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, -2000);
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!((session.account_sales, session.expected_now), (3000, 5000));

    // Sans plafond de crédit, le reste non payé ne prend que les fonds : 3 000 pour 2 000 disponibles, refusé.
    let err = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 3.0)], "credit", 0, Some(awa))).unwrap_err();
    assert!(err.to_string().contains("Fonds insuffisants"), "{err}");
    // 2 000 en espèces + 1 000 pris sur le compte.
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 3.0)], "cash", 2000, Some(awa))).unwrap();
    assert_eq!((sale.account_amount, sale.credit_amount), (1000, 0));
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, -1000);

    // Plafond de 2 000 : d'abord les fonds (1 000), puis 2 000 de dette ; au-delà du plafond, refusé.
    partners::save_customer(
        &conn,
        &admin,
        Some(awa),
        partners::CustomerInput { name: "Awa".into(), phone: None, email: None, address: None, notes: None, credit_limit: Some(2000), wholesale: None },
    )
    .unwrap();
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 3.0)], "credit", 0, Some(awa))).unwrap();
    assert_eq!((sale.account_amount, sale.credit_amount), (1000, 2000));
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, 2000);
    assert!(sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "credit", 0, Some(awa))).is_err());

    // Annulation : le compte revient comme avant la vente (1 000 de fonds).
    sales::cancel_sale(&mut conn, &admin, sale.id, "Erreur de saisie").unwrap();
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, -1000);

    // Un compte ou un bonus ne s'utilise pas sans client.
    let mut input = sale_input(vec![(p, 1.0)], "credit", 0, None);
    input.payments = vec![pay("account", 1000)];
    assert!(sales::create_sale(&mut conn, &caisse, input).is_err());

    // Relevé : versement, achats payés avec le compte.
    let st = partners::statement(&conn, awa).unwrap();
    assert!(st.iter().any(|l| l.kind == "payment" && l.total == 5000 && l.debt_change == -5000));
    assert!(st.iter().any(|l| l.kind == "sale" && l.debt_change == 3000));

    // Un client qui a encore des fonds ne s'archive pas.
    assert!(partners::archive_customer(&conn, &admin, awa).unwrap_err().to_string().contains("fonds"));
}

#[test]
fn customer_payment_repays_debt_first_and_funds_can_be_refunded() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Lait", 400, 1000, 50.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let moussa = client(&conn, &admin, "Moussa", 5000);
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 2.0)], "credit", 0, Some(moussa))).unwrap();
    assert_eq!(partners::get_customer(&conn, moussa).unwrap().balance, 2000);

    // Versement de 3 000 : 2 000 remboursent la dette, 1 000 deviennent des fonds.
    let c = partners::record_payment(&mut conn, &caisse, money_in(moussa, 3000)).unwrap();
    assert_eq!(c.balance, -1000);

    // Fonds rendus : jamais plus que les fonds, espèces sorties du tiroir.
    assert!(partners::refund_funds(&mut conn, &caisse, &admin, money_in(moussa, 1500)).is_err());
    let c = partners::refund_funds(&mut conn, &caisse, &admin, money_in(moussa, 600)).unwrap();
    assert_eq!(c.balance, -400);
    assert_eq!(cash::current_session(&conn, &caisse).unwrap().unwrap().expected_now, 3000 - 600);
    let st = partners::statement(&conn, moussa).unwrap();
    assert!(st.iter().any(|l| l.kind == "refund" && l.total == 600 && l.debt_change == 600));

    // Retour d'une vente faite sur le compte : il revient sur le compte (pas en espèces).
    let sale = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "credit", 0, Some(moussa))).unwrap();
    assert_eq!((sale.account_amount, sale.credit_amount), (400, 600));
    let item = sale.items[0].id;
    let back = |method: &str| returns::ReturnInput {
        sale_id: sale.id,
        items: vec![returns::ReturnItemInput { sale_item_id: item, quantity: 1.0, restock: true }],
        refund_method: method.into(),
        refund_reference: None,
        reason: "Erreur".into(),
    };
    assert!(returns::create_return(&mut conn, &caisse, &admin, back("cash")).is_err());
    returns::create_return(&mut conn, &caisse, &admin, back("debt")).unwrap();
    assert_eq!(partners::get_customer(&conn, moussa).unwrap().balance, -400);
}

#[test]
fn loyalty_program_settings_stars_and_bonus_rates() {
    assert!(loyalty::Program::parse("1", "1", "0.5", "3,10,25,50,100", "500", "12").is_err());
    assert!(loyalty::Program::parse("1", "0.5", "1", "3,10,10,50,100", "500", "12").is_err());
    assert!(loyalty::Program::parse("1", "0.5", "1", "3,10,25,50", "500", "12").is_err());
    assert!(loyalty::Program::parse("1", "0.5", "1", "3,10,25,50,100", "500", "200").is_err());
    let p = loyalty::Program::parse("1", "0,5", "1", "3,10,25,50,100", "500", "12").unwrap();
    assert_eq!((p.stars_for(2), p.stars_for(3), p.stars_for(25), p.stars_for(500)), (0, 1, 3, 5));
    assert_eq!((p.bonus_for(0, 10_000), p.bonus_for(5, 10_000), p.bonus_for(1, 10_000)), (50, 100, 60));
    assert_eq!((p.bonus_for(0, 199), p.bonus_for(0, 0)), (0, 0));

    // Réglages enregistrés : refusés s'ils sont incohérents.
    let (mut conn, admin) = setup();
    let mut values = std::collections::BTreeMap::new();
    values.insert("loyalty_rate_min".to_string(), "2".to_string());
    values.insert("loyalty_rate_max".to_string(), "1".to_string());
    assert!(settings::update(&mut conn, &admin, values).is_err());
}

#[test]
fn loyalty_bonus_earned_spent_cancelled_and_returned() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Riz", 400, 1000, 1000.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let awa = client(&conn, &admin, "Awa", 0);

    // Programme désactivé : pas de bonus.
    let s0 = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 1.0)], "cash", 1000, Some(awa))).unwrap();
    assert_eq!(s0.loyalty_earned, 0);
    sales::cancel_sale(&mut conn, &admin, s0.id, "Essai").unwrap();

    let mut values = std::collections::BTreeMap::new();
    values.insert("loyalty_enabled".to_string(), "1".to_string());
    values.insert("loyalty_star_steps".to_string(), "1,2,3,4,5".to_string());
    settings::update(&mut conn, &admin, values).unwrap();

    // 0 étoile : 0,5 % de 10 000 = 50 ; le client passe à 1 étoile.
    let s1 = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 10.0)], "cash", 10_000, Some(awa))).unwrap();
    assert_eq!(s1.loyalty_earned, 50);
    let c = partners::get_customer(&conn, awa).unwrap();
    assert_eq!((c.stars, c.loyalty_bonus), (1, 50));
    // 1 étoile : 0,6 % de 10 000 = 60.
    let s2 = sales::create_sale(&mut conn, &caisse, sale_input(vec![(p, 10.0)], "cash", 10_000, Some(awa))).unwrap();
    assert_eq!(s2.loyalty_earned, 60);
    assert_eq!((s2.customer_bonus, s2.customer_stars), (Some(110), Some(2)));

    // 100 de bonus + 900 en espèces : bonus gagné sur 900 seulement (2 étoiles : 0,7 % → 6).
    let mut input = sale_input(vec![(p, 1.0)], "cash", 900, Some(awa));
    input.payments.push(pay("loyalty", 100));
    let s3 = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!((s3.loyalty_earned, s3.payment_method.as_str()), (6, "mixed"));
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 110 - 100 + 6);
    assert_eq!(cash::current_session(&conn, &caisse).unwrap().unwrap().loyalty_sales, 100);
    // Plus de bonus que disponible : refusé.
    let mut input = sale_input(vec![(p, 1.0)], "cash", 0, Some(awa));
    input.payments = vec![pay("loyalty", 1000)];
    assert!(sales::create_sale(&mut conn, &caisse, input).unwrap_err().to_string().contains("Bonus"));

    // Annulation : bonus dépensé rendu, bonus gagné retiré.
    sales::cancel_sale(&mut conn, &admin, s3.id, "Erreur").unwrap();
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 110);
    let h = loyalty::history(&conn, awa).unwrap();
    assert!(h.iter().any(|m| m.kind == "spend" && m.amount == -100));
    assert!(h.iter().any(|m| m.kind == "earn" && m.amount == 60 && m.sale_id == Some(s2.id)));

    // Retour de la moitié de s2 en espèces : la moitié du bonus gagné (30) est retirée.
    let item = s2.items[0].id;
    let ret = returns::create_return(
        &mut conn,
        &caisse,
        &admin,
        returns::ReturnInput {
            sale_id: s2.id,
            items: vec![returns::ReturnItemInput { sale_item_id: item, quantity: 5.0, restock: true }],
            refund_method: "cash".into(),
            refund_reference: None,
            reason: "Abîmé".into(),
        },
    )
    .unwrap();
    assert_eq!((ret.total, ret.loyalty_refund), (5000, 0));
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 80);

    // Vente payée entièrement avec le bonus puis rendue : le bonus revient, aucune espèce ne sort.
    let mut input = sale_input(vec![(p, 0.05)], "cash", 0, Some(awa));
    input.payments = vec![pay("loyalty", 50)];
    let s4 = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 30);
    let before = cash::current_session(&conn, &caisse).unwrap().unwrap().expected_now;
    let ret = returns::create_return(
        &mut conn,
        &caisse,
        &admin,
        returns::ReturnInput {
            sale_id: s4.id,
            items: vec![returns::ReturnItemInput { sale_item_id: s4.items[0].id, quantity: 0.05, restock: true }],
            refund_method: "cash".into(),
            refund_reference: None,
            reason: "Erreur".into(),
        },
    )
    .unwrap();
    assert_eq!(ret.loyalty_refund, 50);
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 80);
    assert_eq!(cash::current_session(&conn, &caisse).unwrap().unwrap().expected_now, before);
}

#[test]
fn loyalty_points_conversion_expiry_and_card() {
    let (mut conn, admin) = setup();
    let awa = client(&conn, &admin, "Awa", 0);
    conn.execute("UPDATE customers SET loyalty_points = 12 WHERE id = ?1", [awa]).unwrap();
    assert_eq!(loyalty::convert_points(&mut conn, &admin, 25).unwrap(), 1);
    let c = partners::get_customer(&conn, awa).unwrap();
    assert_eq!((c.loyalty_points, c.loyalty_bonus), (0, 300));
    assert!(loyalty::convert_points(&mut conn, &admin, 0).is_err());

    // Programme désactivé : rien n'expire.
    assert_eq!(loyalty::expire_all(&conn).unwrap(), 0);
    // Programme activé, dernier bonus gagné il y a 13 mois : le bonus expire (12 mois par défaut).
    settings::set(&conn, "loyalty_enabled", "1").unwrap();
    assert_eq!(loyalty::expire_all(&conn).unwrap(), 0);
    conn.execute("UPDATE loyalty_moves SET created_at = datetime('now', 'localtime', '-13 months')", []).unwrap();
    assert_eq!(loyalty::expire_all(&conn).unwrap(), 1);
    assert_eq!(partners::get_customer(&conn, awa).unwrap().loyalty_bonus, 0);
    assert!(loyalty::history(&conn, awa).unwrap().iter().any(|m| m.kind == "expire" && m.amount == -300));

    // Carte de fidélité : un code par client, retrouvé au scan (majuscules ou non).
    let code = loyalty::card_code(&conn, awa).unwrap();
    assert!(code.starts_with("CL") && code.len() == 13, "{code}");
    assert_eq!(loyalty::card_code(&conn, awa).unwrap(), code);
    assert_eq!(loyalty::customer_by_card(&conn, &code.to_lowercase()).unwrap(), Some(awa));
    assert_eq!(loyalty::customer_by_card(&conn, "CL999999-XXXX").unwrap(), None);
}

/// Grosse boutique (après 2 ans) : 20 000 produits, 5 000 clients, 50 000 ventes et 200 000 lignes.
/// Les recherches et les écrans principaux doivent rester rapides. Lancé à part sur GitHub :
/// `cargo test perf_grosse_boutique -- --ignored --nocapture`.
#[test]
#[ignore]
fn perf_grosse_boutique() {
    use std::time::Instant;
    let (mut conn, admin) = setup();
    let t0 = Instant::now();
    {
        let tx = conn.transaction().unwrap();
        for c in 0..40 {
            tx.execute("INSERT INTO categories (name, color) VALUES (?1, '#64748b')", [format!("Rayon {c}")]).unwrap();
        }
        {
            let mut p = tx
                .prepare("INSERT INTO products (barcode, name, category_id, purchase_price, sale_price, stock, min_stock) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 5)")
                .unwrap();
            for i in 0..20_000i64 {
                p.execute(rusqlite::params![
                    format!("200{:010}", i),
                    format!("Produit {i} marque {} format {}", i % 97, i % 13),
                    1 + i % 40,
                    100 + i % 900,
                    150 + i % 1200,
                    (i % 50) as f64,
                ])
                .unwrap();
            }
        }
        {
            let mut c = tx.prepare("INSERT INTO customers (name, phone) VALUES (?1, ?2)").unwrap();
            for i in 0..5_000i64 {
                c.execute(rusqlite::params![format!("Client {i}"), format!("7{:07}", i)]).unwrap();
            }
        }
        {
            let mut s = tx
                .prepare(
                    "INSERT INTO sales (number, customer_id, user_id, subtotal, total, cost_total, amount_paid, payment_method, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?4, 'cash', datetime('now', 'localtime', ?6))",
                )
                .unwrap();
            let mut l = tx
                .prepare(
                    "INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost, total)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .unwrap();
            for v in 0..50_000i64 {
                let ago = format!("-{} minutes", v * 21); // environ 2 ans de ventes
                s.execute(rusqlite::params![format!("P{v:08}"), if v % 3 == 0 { Some(1 + v % 5000) } else { None }, admin.id, 4 * 500, 4 * 350, ago]).unwrap();
                let sale = tx.last_insert_rowid();
                for k in 0..4i64 {
                    let pid = 1 + (v * 7 + k * 131) % 20_000;
                    l.execute(rusqlite::params![sale, pid, format!("Produit {pid}"), 1.0, 500, 350, 500]).unwrap();
                }
            }
        }
        tx.commit().unwrap();
    }
    conn.execute_batch("ANALYZE").unwrap();
    println!("données créées en {:?}", t0.elapsed());

    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let month_ago = (chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d").to_string();
    let mut slow = Vec::new();
    let mut time = |what: &str, limit_ms: u128, f: &mut dyn FnMut()| {
        let t = Instant::now();
        f();
        let ms = t.elapsed().as_millis();
        println!("{what} : {ms} ms (objectif {limit_ms} ms)");
        if ms > limit_ms {
            slow.push(format!("{what} : {ms} ms > {limit_ms} ms"));
        }
    };
    // Objectifs en version de test (non optimisée) : le moteur de la base, lui, est optimisé.
    time("recherche caisse « marque 42 »", 300, &mut || {
        let f = catalog::ProductFilter { search: Some("marque 42".into()), limit: Some(80), ..Default::default() };
        assert!(!catalog::list_products(&conn, &f).unwrap().is_empty());
    });
    time("code-barres scanné", 50, &mut || {
        assert!(catalog::find_by_barcode(&conn, "2000000012345").unwrap().is_some());
    });
    time("caisse, rayon ouvert", 300, &mut || {
        let f = catalog::ProductFilter { category_id: Some(7), limit: Some(80), ..Default::default() };
        assert!(!catalog::list_products(&conn, &f).unwrap().is_empty());
    });
    time("écran Produits (5 000 lignes)", 1500, &mut || {
        let f = catalog::ProductFilter { limit: Some(5000), ..Default::default() };
        assert_eq!(catalog::list_products(&conn, &f).unwrap().len(), 5000);
    });
    time("tableau de bord", 1500, &mut || {
        reports::dashboard(&conn, &admin).unwrap();
    });
    time("rapport des 30 derniers jours", 1500, &mut || {
        reports::sales_report(&conn, &month_ago, &today).unwrap();
    });
    time("bénéfice de l'année", 3000, &mut || {
        profit::report(&conn, &admin, &today[..4]).unwrap();
    });
    time("ventes du jour", 300, &mut || {
        let f = sales::SaleFilter { from: Some(today.clone()), to: Some(today.clone()), limit: Some(5000), ..Default::default() };
        sales::list_sales(&conn, &f).unwrap();
    });
    time("résumé du stock", 500, &mut || {
        stock::summary(&conn).unwrap();
    });
    time("recherche client", 300, &mut || {
        let f = partners::CustomerFilter { search: Some("Client 42".into()), ..Default::default() };
        assert!(!partners::list_customers(&conn, &f).unwrap().is_empty());
    });
    let mut inv_id = 0;
    time("inventaire de toute la boutique (20 000 articles)", 1500, &mut || {
        inv_id = inventory::create(&mut conn, &admin, inventory::CreateInput { scope: "all".into(), scope_id: None }).unwrap().id;
    });
    time("compter un article", 300, &mut || {
        let input = inventory::CountInput { inventory_id: inv_id, product_id: 5, variant_id: None, location_id: None, quantity: 3.0, add: false };
        inventory::count(&mut conn, &admin, input).unwrap();
    });
    time("écarts de l'inventaire", 1500, &mut || {
        assert_eq!(inventory::review(&conn, inv_id).unwrap().counted, 1);
    });
    assert!(slow.is_empty(), "écrans trop lents avec une grosse boutique : {}", slow.join(" ; "));
}

/// Inventaire guidé : meuble par meuble, boutique ouverte ; seul l'écart au moment du comptage est appliqué.
#[test]
fn guided_inventory_counts_places_and_keeps_sales() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    cash::open(&conn, &caisse, 0).unwrap();
    let coca = product(&mut conn, &admin, "Coca 33 cl", 300, 500, 20.0);
    let riz = product(&mut conn, &admin, "Riz 5 kg", 3000, 3500, 10.0);
    let savon = product(&mut conn, &admin, "Savon", 200, 300, 5.0);
    let sel = product(&mut conn, &admin, "Sel", 100, 150, 0.0);
    let the = product(&mut conn, &admin, "Thé vert", 400, 600, 7.0);
    let types = plan::get(&conn).unwrap().types;
    let kind = |code: &str| types.iter().find(|t| t.code == code).unwrap().id;
    let go = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(kind("gondole")), ..Default::default() }).unwrap();
    let fr = plan::create_fixture(&conn, None, plan::FixtureInput { type_id: Some(kind("refrigerateur")), x: Some(8.0), ..Default::default() }).unwrap();
    let slot = |conn: &Connection, f: i64, n: usize| plan::contents(conn, f).unwrap().slots[n].id;
    let (go1, go2, fr1) = (slot(&conn, go.id, 0), slot(&conn, go.id, 1), slot(&conn, fr.id, 0));
    for (p, l) in [(coca, go1), (coca, fr1), (riz, go2)] {
        plan::put(&mut conn, &admin, plan::PutInput { product_id: p, location_id: l, from_location_id: None, primary: None }).unwrap();
    }
    let stock = |conn: &Connection, p: i64| catalog::get_product(conn, p).unwrap().stock;
    let sell = |conn: &mut Connection, p: i64| {
        let price = catalog::get_product(conn, p).unwrap().sale_price;
        sales::create_sale(conn, &caisse, sale_input(vec![(p, 1.0)], "cash", price, None)).unwrap();
    };
    let new = |conn: &mut Connection, scope: &str, scope_id: Option<i64>| inventory::create(conn, &admin, inventory::CreateInput { scope: scope.into(), scope_id });

    assert!(new(&mut conn, "fixture", Some(9999)).is_err(), "meuble inconnu");
    // Un seul meuble : ses articles, à toutes leurs places (le coca est aussi au frigo).
    let small = new(&mut conn, "fixture", Some(go.id)).unwrap();
    assert_eq!((small.total, small.counted), (3, 0));
    inventory::cancel(&conn, &admin, small.id).unwrap();
    let inv = new(&mut conn, "all", None).unwrap();
    assert!(new(&mut conn, "all", None).is_err(), "déjà en cours");
    assert_eq!(inv.total, 6);
    let o = inventory::overview(&conn, inv.id).unwrap();
    let mut by_fixture: Vec<_> = o.fixtures.iter().map(|f| (f.code.clone().unwrap_or_default(), f.total)).collect();
    by_fixture.sort();
    assert_eq!(by_fixture, vec![("".into(), 3), ("FR1".into(), 1), ("GO1".into(), 2)]);
    assert_eq!(o.fixtures.last().unwrap().fixture_id, None, "sans emplacement : à la fin");

    let count = |conn: &mut Connection, who: &SessionUser, p: i64, l: Option<i64>, quantity: f64, add: bool| {
        inventory::count(conn, who, inventory::CountInput { inventory_id: inv.id, product_id: p, variant_id: None, location_id: l, quantity, add })
    };
    let status = |conn: &Connection, p: i64| {
        let r = inventory::review(conn, inv.id).unwrap();
        r.lines.iter().find(|l| l.product_id == p).map(|l| (l.status, l.expected, l.counted, l.diff))
    };
    assert!(count(&mut conn, &caisse, riz, None, 8.0, false).is_err(), "le riz est rangé sur la gondole");
    assert!(count(&mut conn, &caisse, riz, Some(go2), -1.0, false).is_err());

    // Riz : 8 comptés pour 10, puis un vendu pendant l'inventaire.
    count(&mut conn, &caisse, riz, Some(go2), 8.0, false).unwrap();
    sell(&mut conn, riz);
    assert_eq!(status(&conn, riz), Some(("diff", 10.0, Some(8.0), Some(-2.0))));
    assert!(count(&mut conn, &caisse, riz, Some(go2), 1.0, true).is_err(), "le stock a bougé : pas d'ajout");

    // Coca à deux places : incomplet, puis une vente entre les deux comptages oblige à recompter la première.
    count(&mut conn, &caisse, coca, Some(go1), 5.0, false).unwrap();
    assert_eq!(status(&conn, coca).unwrap().0, "incomplete");
    sell(&mut conn, coca);
    assert_eq!(status(&conn, coca).unwrap().0, "recount");
    count(&mut conn, &admin, coca, Some(fr1), 13.0, false).unwrap();
    assert_eq!(status(&conn, coca).unwrap().0, "recount");
    let rows = count(&mut conn, &caisse, coca, Some(go1), 4.0, false).unwrap().rows;
    assert_eq!((rows.len(), rows.iter().all(|r| !r.recount && r.places == 2)), (2, true));
    assert_eq!(status(&conn, coca), Some(("diff", 19.0, Some(17.0), Some(-2.0))));
    count(&mut conn, &admin, coca, Some(fr1), 1.0, true).unwrap();
    assert_eq!(status(&conn, coca), Some(("diff", 19.0, Some(18.0), Some(-1.0))));

    // Savon : perte notée après le comptage, à recompter ; compte juste ensuite.
    count(&mut conn, &admin, savon, None, 5.0, false).unwrap();
    stock::adjust(&mut conn, &admin, stock::AdjustInput { product_id: savon, mode: "remove".into(), quantity: 1.0, kind: "loss".into(), note: None, variant_id: None }).unwrap();
    assert_eq!(status(&conn, savon).unwrap().0, "recount");
    let mine = |p: i64, l: Option<i64>| inventory::UncountInput { inventory_id: inv.id, product_id: p, variant_id: None, location_id: l };
    assert!(inventory::uncount(&conn, &caisse, mine(savon, None)).is_err(), "compté par quelqu'un d'autre");
    count(&mut conn, &admin, savon, None, 4.0, false).unwrap();
    assert_eq!(status(&conn, savon), None, "compte juste : pas dans les écarts");

    // Feuille : ce qui reste, sans le stock attendu ; recherche.
    let todo = inventory::sheet(&conn, inv.id, &inventory::SheetFilter { todo: true, ..Default::default() }).unwrap();
    let mut left: Vec<i64> = todo.rows.iter().map(|r| r.product_id).collect();
    left.sort_unstable();
    assert_eq!((left, todo.total), (vec![sel, the], 2));
    let found = inventory::sheet(&conn, inv.id, &inventory::SheetFilter { search: Some(" COCA ".into()), ..Default::default() }).unwrap();
    assert_eq!(found.total, 2);

    let r = inventory::review(&conn, inv.id).unwrap();
    assert_eq!((r.counted, r.exact, r.uncounted, r.uncounted_zero), (3, 1, 1, 1));
    assert_eq!((r.missing_value, r.surplus_value), (2 * 3000 + 300, 0));
    // Thé introuvable : mis à zéro après vérification.
    let r = inventory::zero(&mut conn, &admin, inv.id, vec![inventory::ItemRef { product_id: the, variant_id: None }]).unwrap();
    assert_eq!((r.uncounted, r.missing_value), (0, 2 * 3000 + 300 + 7 * 400));

    // Validation : les ventes faites depuis le comptage ne sont pas perdues.
    sell(&mut conn, riz);
    let done = inventory::apply(&mut conn, &admin, admin.id, inv.id, false).unwrap();
    assert_eq!((stock(&conn, riz), stock(&conn, coca), stock(&conn, savon), stock(&conn, the), stock(&conn, sel)), (6.0, 18.0, 4.0, 0.0, 0.0));
    assert_eq!((done.inventory.status.as_str(), done.counted, done.exact, done.missing_value), ("applied", 4, 1, 9100));
    let moves = stock::list_movements(&conn, &stock::MovementFilter { product_id: Some(riz), ..Default::default() }).unwrap();
    assert!(moves.iter().any(|m| m.reference.as_deref() == Some(inv.number.as_str()) && m.quantity == -2.0));
    // Figé : ni nouvelle validation, ni nouveau comptage ; le rapport ne change plus.
    assert!(inventory::apply(&mut conn, &admin, admin.id, inv.id, false).is_err());
    assert!(count(&mut conn, &caisse, riz, Some(go2), 1.0, false).is_err());
    assert!(inventory::cancel(&conn, &admin, inv.id).is_err());
    conn.execute("UPDATE products SET purchase_price = 1, stock = 99 WHERE id = ?1", [riz]).unwrap();
    assert_eq!(inventory::review(&conn, inv.id).unwrap().missing_value, 9100);
    let all = inventory::list(&conn, &admin, false).unwrap();
    assert_eq!(all.iter().map(|i| (i.status.as_str(), i.missing_value)).collect::<Vec<_>>(), vec![("applied", Some(9100)), ("cancelled", None)]);
    assert!(inventory::list(&conn, &caisse, false).unwrap().is_empty(), "en caisse : seulement les inventaires en cours");
}

/// Deux inventaires qui se croisent, et les couleurs ou tailles : jamais deux corrections pour le même écart.
#[test]
fn guided_inventory_variants_and_overlap() {
    let (mut conn, admin) = setup();
    let robe = product(&mut conn, &admin, "Robe wax", 8000, 12_000, 0.0);
    let list = [variant_input(None, "rouge", "M", 3.0), variant_input(None, "rouge", "L", 2.0)];
    variants::set_variants(&mut conn, &admin, robe, Some("size".into()), &list).unwrap();
    let ids: Vec<i64> = variants::of_product(&conn, robe).unwrap().iter().map(|v| v.id).collect();
    conn.execute("INSERT INTO categories (name, color) VALUES ('Robes', '#64748b')", []).unwrap();
    let cat = conn.last_insert_rowid();
    conn.execute("UPDATE products SET category_id = ?1 WHERE id = ?2", [cat, robe]).unwrap();
    let a = inventory::create(&mut conn, &admin, inventory::CreateInput { scope: "category".into(), scope_id: Some(cat) }).unwrap();
    let b = inventory::create(&mut conn, &admin, inventory::CreateInput { scope: "all".into(), scope_id: None }).unwrap();
    assert_eq!((a.total, b.total), (2, 2));
    for inv in [a.id, b.id] {
        inventory::count(&mut conn, &admin, inventory::CountInput { inventory_id: inv, product_id: robe, variant_id: Some(ids[0]), location_id: None, quantity: 1.0, add: false }).unwrap();
    }
    inventory::apply(&mut conn, &admin, admin.id, a.id, false).unwrap();
    assert_eq!((variant_stock(&conn, robe, ids[0]), variant_stock(&conn, robe, ids[1])), (1.0, 2.0), "la taille L, non comptée, ne change pas");
    assert_eq!(catalog::get_product(&conn, robe).unwrap().stock, 3.0);
    // Le deuxième inventaire avait compté avant cette correction : à recompter, rien à appliquer.
    let r = inventory::review(&conn, b.id).unwrap();
    assert_eq!(r.lines.iter().filter(|l| l.status == "recount").count(), 1);
    assert!(inventory::apply(&mut conn, &admin, admin.id, b.id, false).is_err());
    assert_eq!(variant_stock(&conn, robe, ids[0]), 1.0);
}

/// En caisse on compte, même depuis un autre appareil ; les écarts et la validation restent aux responsables.
#[test]
fn guided_inventory_rights() {
    use crate::state::{AppState, Origin};
    use serde_json::json;
    let (mut conn, admin) = setup();
    cashier(&conn, &admin);
    let p = product(&mut conn, &admin, "Riz", 400, 600, 10.0);
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let rpc = |cmd: &str, a: serde_json::Value| crate::rpc::dispatch(&state, &Origin::Local, cmd, a);
    rpc("login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    let inv = rpc("inventory_create", json!({"input": {"scope": "all", "scope_id": null}})).unwrap();
    let id = inv["id"].clone();
    rpc("logout", json!({})).unwrap();
    rpc("login", json!({"username": "caisse", "pin": "4826"})).unwrap();
    assert_eq!(rpc("inventory_list", json!({"brief": true})).unwrap().as_array().unwrap().len(), 1);
    let rows = rpc("inventory_count", json!({"input": {"inventory_id": id, "product_id": p, "variant_id": null, "location_id": null, "quantity": 9}})).unwrap();
    assert_eq!(rows["rows"][0]["quantity"], 9.0);
    assert!(rows["rows"][0].get("stock").is_none() && !rows.to_string().contains("expected"), "le stock attendu n'est pas montré");
    for (cmd, a) in [
        ("inventory_review", json!({"id": id})),
        ("inventory_zero", json!({"id": id, "items": []})),
        ("inventory_apply", json!({"id": id, "pin": "4826"})),
        ("inventory_cancel", json!({"id": id})),
        ("inventory_create", json!({"input": {"scope": "all", "scope_id": null}})),
        ("day_summary", json!({"date": "2026-12-24"})),
        ("customer_reminded", json!({"id": 1})),
    ] {
        assert!(rpc(cmd, a).is_err(), "{cmd} : interdit en caisse");
    }
    rpc("logout", json!({})).unwrap();
    rpc("login", json!({"username": "admin", "pin": ADMIN_PIN})).unwrap();
    assert!(rpc("inventory_apply", json!({"id": id})).is_err(), "PIN obligatoire");
    let done = rpc("inventory_apply", json!({"id": id, "pin": ADMIN_PIN})).unwrap();
    assert_eq!((done["missing_value"].as_i64(), done["inventory"]["closed_by_name"].as_str()), (Some(400), Some("Admin Test")));
}

fn variant_stock(conn: &Connection, product: i64, id: i64) -> f64 {
    variants::of(conn, product, id).unwrap().stock
}

fn variant_input(id: Option<i64>, color: &str, size: &str, stock: f64) -> variants::VariantInput {
    variants::VariantInput {
        id,
        color: Some(color.into()),
        size: Some(size.into()),
        barcode: None,
        price: None,
        stock,
        photo_id: None,
        active: true,
    }
}

#[test]
fn couleurs_et_tailles_stock_ventes_retours_receptions() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let robe = product(&mut conn, &admin, "Robe wax", 8000, 12_000, 4.0);
    let size = || Some("size".to_string());
    let v = variant_input;
    // Taille sans type de taille, couleur inconnue, doublon : refusés.
    assert!(variants::set_variants(&mut conn, &admin, robe, None, &[v(None, "rouge", "M", 1.0)]).is_err());
    assert!(variants::set_variants(&mut conn, &admin, robe, size(), &[v(None, "violet-fluo", "M", 1.0)]).is_err());
    assert!(variants::set_variants(&mut conn, &admin, robe, size(), &[v(None, "rouge", "M", 1.0), v(None, "rouge", "m", 2.0)]).is_err());
    assert!(variants::set_variants(&mut conn, &admin, robe, Some("couleur".into()), &[v(None, "rouge", "M", 1.0)]).is_err());

    // Le stock du produit (4) devient celui des déclinaisons : 3 rouges M + 2 bleues L.
    let mut bleu = v(None, "bleu", "L", 2.0);
    bleu.barcode = Some("ROBE-BLEU-L".into());
    bleu.price = Some(13_000);
    let list = variants::set_variants(&mut conn, &admin, robe, size(), &[v(None, "rouge", "M", 3.0), bleu]).unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].label, "Rouge, M");
    assert_eq!(stock_of(&conn, robe), 5.0);
    let (rouge, bleu) = (list[0].id, list[1].id);
    let p = catalog::get_product(&conn, robe).unwrap();
    assert_eq!((p.variants.len(), p.variant_axis.as_deref()), (2, Some("size")));

    // Toucher au stock ou au prix d'une déclinaison existante demande le PIN ; en ajouter une, non.
    let mut again: Vec<variants::VariantInput> = list
        .iter()
        .map(|x| variants::VariantInput {
            id: Some(x.id),
            color: x.color.clone(),
            size: x.size.clone(),
            barcode: x.barcode.clone(),
            price: x.price,
            stock: x.stock,
            photo_id: None,
            active: true,
        })
        .collect();
    again.push(v(None, "noir", "XL", 1.0));
    assert!(!variants::needs_pin(&conn, robe, &again).unwrap());
    again[0].stock = 4.0;
    assert!(variants::needs_pin(&conn, robe, &again).unwrap());

    // Photo d'une couleur : seulement une des photos du produit.
    conn.execute("INSERT INTO media (mime, data) VALUES ('image/png', x'00')", []).unwrap();
    let photo = conn.last_insert_rowid();
    let mut with_photo = v(Some(rouge), "rouge", "M", 3.0);
    with_photo.photo_id = Some(photo);
    assert!(variants::needs_pin(&conn, robe, &[with_photo.clone()]).unwrap(), "la bleue (2 en stock) serait retirée");
    assert!(variants::set_variants(&mut conn, &admin, robe, size(), &[with_photo]).is_err());

    // Code-barres déjà pris par une déclinaison d'un autre produit : refusé. Scanné : la déclinaison.
    let pagne = product(&mut conn, &admin, "Pagne", 1000, 2000, 1.0);
    let mut dup = v(None, "noir", "S", 0.0);
    dup.barcode = Some("ROBE-BLEU-L".into());
    assert!(variants::set_variants(&mut conn, &admin, pagne, size(), &[dup]).is_err());
    let scan = catalog::scan(&conn, "ROBE-BLEU-L").unwrap().unwrap();
    assert_eq!((scan.product.id, scan.variant.map(|x| x.id)), (robe, Some(bleu)));
    assert_eq!(catalog::list_products(&conn, &catalog::ProductFilter { search: Some("ROBE-BLEU".into()), ..Default::default() }).unwrap().len(), 1);

    // Vente : prix et stock de la déclinaison, et stock du produit.
    cash::open(&conn, &caisse, 0).unwrap();
    let mut input = sale_input(vec![(robe, 1.0), (robe, 2.0)], "cash", 50_000, None);
    input.items[0].variant_id = Some(bleu);
    input.items[1].variant_id = Some(rouge);
    let quote = sales::quote(&conn, &[sales::QuoteItem { product_id: robe, quantity: 1.0, packaging_id: None, variant_id: Some(bleu) }], None).unwrap();
    assert_eq!(quote[0].price.unit_price, 13_000);
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(sale.total, 13_000 + 2 * 12_000);
    assert_eq!(sale.items[0].product_name, "Robe wax (Bleu, L)");
    assert_eq!(sale.items[0].variant_id, Some(bleu));
    assert_eq!(stock_of(&conn, robe), 2.0);
    assert_eq!((variant_stock(&conn, robe, rouge), variant_stock(&conn, robe, bleu)), (1.0, 1.0));
    // Plus que le stock de la couleur : refusé, même si le produit en a. Déclinaison d'un autre produit : refusée.
    let mut input = sale_input(vec![(robe, 2.0)], "cash", 50_000, None);
    input.items[0].variant_id = Some(bleu);
    assert!(sales::create_sale(&mut conn, &caisse, input).is_err());
    let mut input = sale_input(vec![(pagne, 1.0)], "cash", 50_000, None);
    input.items[0].variant_id = Some(bleu);
    assert!(sales::create_sale(&mut conn, &caisse, input).is_err());

    // Retour de la robe bleue, remise en rayon.
    let back = returns::ReturnInput {
        sale_id: sale.id,
        items: vec![returns::ReturnItemInput { sale_item_id: sale.items[0].id, quantity: 1.0, restock: true }],
        refund_method: "cash".into(),
        refund_reference: None,
        reason: "Taille".into(),
    };
    returns::create_return(&mut conn, &caisse, &admin, back).unwrap();
    assert_eq!((variant_stock(&conn, robe, bleu), stock_of(&conn, robe)), (2.0, 3.0));

    // Réception de 5 rouges M.
    let reception = purchases::PurchaseInput {
        supplier_id: None,
        items: vec![purchases::PurchaseItemInput { product_id: robe, quantity: 5.0, unit_cost: 8000, expiry_date: None, variant_id: Some(rouge) }],
        note: None,
        update_costs: Some(false),
        new_sale_prices: None,
        payment: None,
        invoice_number: None,
        due_on: None,
    };
    let purchase = purchases::create_purchase(&mut conn, &admin, reception).unwrap();
    assert_eq!(purchase.items[0].product_name, "Robe wax (Rouge, M)");
    assert_eq!((variant_stock(&conn, robe, rouge), stock_of(&conn, robe)), (6.0, 8.0));

    // Inventaire d'une couleur : 4 rouges comptées.
    let count = stock::AdjustInput {
        product_id: robe,
        mode: "set".into(),
        quantity: 4.0,
        kind: "adjustment".into(),
        note: None,
        variant_id: Some(rouge),
    };
    stock::adjust(&mut conn, &admin, count).unwrap();
    assert_eq!((variant_stock(&conn, robe, rouge), stock_of(&conn, robe)), (4.0, 6.0));
    let moves = stock::list_movements(&conn, &stock::MovementFilter { product_id: Some(robe), ..Default::default() }).unwrap();
    assert!(moves.iter().any(|m| m.product_name == "Robe wax (Rouge, M)" && m.quantity == -2.0));

    // Vente annulée : la couleur retrouve son stock.
    let mut input = sale_input(vec![(robe, 1.0)], "cash", 12_000, None);
    input.items[0].variant_id = Some(rouge);
    let s2 = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(variant_stock(&conn, robe, rouge), 3.0);
    sales::cancel_sale(&mut conn, &admin, s2.id, "Erreur").unwrap();
    assert_eq!(variant_stock(&conn, robe, rouge), 4.0);

    // Plus de couleurs ni de tailles : le stock du produit reste, les ventes passées gardent leur libellé.
    variants::set_variants(&mut conn, &admin, robe, None, &[]).unwrap();
    let p = catalog::get_product(&conn, robe).unwrap();
    assert!(p.variants.is_empty() && p.variant_axis.is_none());
    assert_eq!(p.stock, 6.0);
    let old = sales::get_sale(&conn, sale.id).unwrap();
    assert_eq!((old.items[0].product_name.as_str(), old.items[0].variant_id), ("Robe wax (Bleu, L)", None));
}

#[test]
fn liens_de_videos() {
    let ok = |l: &[&str]| catalog::clean_video_links(&l.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(
        ok(&["https://www.youtube.com/watch?v=abc", " https://vm.tiktok.com/ZM123/ ", ""]).unwrap().as_deref(),
        Some(r#"["https://www.youtube.com/watch?v=abc","https://vm.tiktok.com/ZM123/"]"#)
    );
    assert_eq!(ok(&[]).unwrap(), None);
    assert!(ok(&["http://youtube.com/x"]).is_err(), "https seulement");
    assert!(ok(&["https://evil.com/youtube.com"]).is_err());
    assert!(ok(&["https://notyoutube.com/x"]).is_err());
    assert!(ok(&["https://youtu.be/a", "https://youtu.be/b", "https://youtu.be/c", "https://youtu.be/d"]).is_err(), "3 au plus");
}

#[test]
fn free_items_are_sold_without_a_product_sheet() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let riz = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    cash::open(&conn, &caisse, 0).unwrap();
    let free = |name: Option<&str>, price: i64, quantity: f64, code: Option<&str>| sales::SaleItemInput {
        quantity,
        free_price: Some(price),
        free_name: name.map(String::from),
        free_code: code.map(String::from),
        ..Default::default()
    };

    // Riz (avec fiche) + savon et article sans nom, sans fiche : prix tapés, pas de stock, marge non comptée.
    let mut input = sale_input(vec![(riz, 1.0)], "cash", 10_000, None);
    input.items.push(free(Some("Savon Mon Caprice"), 500, 2.0, Some("6111000123456")));
    input.items.push(free(None, 250, 1.0, None));
    let sale = sales::create_sale(&mut conn, &caisse, input).unwrap();
    assert_eq!(sale.total, 3500 + 1000 + 250);
    assert_eq!(sale.cost_total, 3000 + 1000 + 250, "marge des articles libres non comptée");
    assert_eq!(stock_of(&conn, riz), 9.0);
    let names: Vec<&str> = sale.items.iter().map(|i| i.product_name.as_str()).collect();
    assert_eq!(names, ["Riz 5kg", "Savon Mon Caprice", "Article divers"]);
    assert_eq!(sale.items[1].price_kind, "free");
    let log: String = conn
        .query_row("SELECT details FROM audit_log WHERE action = 'Article libre' ORDER BY id LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert!(log.contains("Savon Mon Caprice") && log.contains("6111000123456"), "{log}");

    // La fiche système « Articles libres » n'est listée nulle part et ne se modifie pas.
    let all = catalog::list_products(&conn, &catalog::ProductFilter { include_inactive: Some(true), ..Default::default() }).unwrap();
    assert_eq!(all.len(), 1);
    assert!(catalog::archive_product(&conn, &admin, sale.items[1].product_id).is_err());
    assert_eq!(catalog::fill_missing_barcodes(&conn).unwrap(), 0);

    // Le même savon revendu : un seul article à enregistrer, quantités cumulées, dernier nom et dernier prix.
    let mut input = sale_input(vec![], "cash", 600, None);
    input.items.push(free(Some("savon mon caprice"), 600, 1.0, Some("6111000123456")));
    sales::create_sale(&mut conn, &caisse, input).unwrap();
    let todo = catalog::list_free_items(&conn).unwrap();
    assert_eq!(todo.len(), 2);
    assert_eq!(todo[0].code.as_deref(), Some("6111000123456"));
    assert_eq!((todo[0].quantity, todo[0].times, todo[0].last_price), (3.0, 2, 600));
    assert_eq!(todo[0].name, "savon mon caprice");
    assert_eq!(todo[1].name, "Article divers");

    // Article ignoré par un responsable ; une fiche au même nom retire le savon de la liste.
    assert_eq!(catalog::free_items_done(&mut conn, &admin, &todo[1].key, false).unwrap(), 1);
    assert!(catalog::free_items_done(&mut conn, &admin, &todo[1].key, false).is_err(), "déjà traité");
    assert_eq!(catalog::list_free_items(&conn).unwrap().len(), 1);
    product(&mut conn, &admin, "Savon Mon Caprice", 350, 500, 12.0);
    assert!(catalog::list_free_items(&conn).unwrap().is_empty());

    // Réglage : PIN d'un gestionnaire exigé, ou articles libres désactivés.
    settings::set(&conn, "free_item_level", "manager").unwrap();
    let one = || {
        let mut input = sale_input(vec![], "cash", 500, None);
        input.items.push(free(Some("Bic bleu"), 500, 1.0, None));
        input
    };
    let err = sales::create_sale(&mut conn, &caisse, one()).unwrap_err().to_string();
    assert!(err.contains("gestionnaire"), "{err}");
    let gerant_id = users::create(&conn, &admin, users::UserInput {
        username: Some("gerant".into()), full_name: "Gérant Test".into(), role: "manager".into(), active: Some(true), pin: Some("5937".into()), internet_access: None,
    }).unwrap();
    let gerant = SessionUser { id: gerant_id, username: "gerant".into(), full_name: "Gérant Test".into(), role: "manager".into(), has_pin: true, lang: None };
    assert!(sales::create_sale_approved(&mut conn, &caisse, one(), None, Some(&caisse)).is_err());
    let s = sales::create_sale_approved(&mut conn, &caisse, one(), None, Some(&gerant)).unwrap();
    let trace: String = conn
        .query_row("SELECT details FROM audit_log WHERE action = 'Article libre' AND entity_id = ?1", [s.id], |r| r.get(0))
        .unwrap();
    assert!(trace.contains("validé par Gérant Test"), "{trace}");
    settings::set(&conn, "free_item_level", "off").unwrap();
    let err = sales::create_sale_approved(&mut conn, &caisse, one(), None, Some(&gerant)).unwrap_err().to_string();
    assert!(err.contains("désactivée"), "{err}");
    let mut bad = std::collections::BTreeMap::new();
    bad.insert("free_item_level".to_string(), "tous".to_string());
    assert!(settings::update(&mut conn, &admin, bad).is_err());

    // Prix nul refusé.
    settings::set(&conn, "free_item_level", "cashier").unwrap();
    let mut input = sale_input(vec![], "cash", 500, None);
    input.items.push(free(None, 0, 1.0, None));
    assert!(sales::create_sale(&mut conn, &caisse, input).is_err());

    // Rapport : montant des articles libres, à part, et leur catégorie.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let report = reports::sales_report(&conn, &today, &today).unwrap();
    assert_eq!((report.free_total, report.free_lines), (1000 + 250 + 600 + 500, 4));
    assert!(report.by_category.iter().any(|b| b.label == "Articles libres" && b.amount == 2350 && b.margin == 0));
}

// ───────────────────────────── Commandes à l'avance (0.40) ─────────────────────────────

fn order_customer(conn: &Connection, admin: &SessionUser, name: &str) -> i64 {
    partners::save_customer(conn, admin, None, partners::CustomerInput {
        name: name.into(), phone: Some("70 00 00 00".into()), email: None, address: None, notes: None, credit_limit: None, wholesale: None,
    })
    .unwrap()
    .id
}

fn order_input(customer_id: i64, items: Vec<orders::OrderItemInput>, deposit: i64, client_ref: Option<&str>) -> orders::OrderInput {
    orders::OrderInput {
        customer_id,
        due_at: (chrono::Local::now() + chrono::Duration::days(1)).format("%Y-%m-%dT16:30").to_string(),
        delivery: false,
        address: None,
        description: Some("Écrire : Joyeux anniversaire Awa".into()),
        photo_id: None,
        note: None,
        discount: None,
        items,
        client_ref: client_ref.map(String::from),
        deposit: (deposit > 0).then(|| orders::DepositInput { amount: deposit, method: "cash".into(), reference: None, phone: None }),
        free_pin: None,
        discount_pin: None,
    }
}

fn expected_cash(conn: &Connection, user: &SessionUser) -> i64 {
    cash::current_session(conn, user).unwrap().unwrap().expected_now
}

#[test]
fn advance_order_deposit_is_reserved_then_pays_the_pickup_sale() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let gateau = product(&mut conn, &admin, "Gâteau chocolat", 4000, 10_000, 5.0);
    let awa = order_customer(&conn, &admin, "Awa");
    // Ancienne dette : l'acompte ne la rembourse pas.
    conn.execute("UPDATE customers SET balance = 3000, credit_limit = 50000 WHERE id = ?1", [awa]).unwrap();
    cash::open(&conn, &caisse, 0).unwrap();

    let items = || vec![
        orders::OrderItemInput { product_id: Some(gateau), quantity: 2.0, note: Some("Rose et blanc".into()), ..Default::default() },
        orders::OrderItemInput { quantity: 1.0, free_price: Some(5000), free_name: Some("Décor et bougies".into()), ..Default::default() },
    ];
    let o = orders::save(&mut conn, &caisse, None, order_input(awa, items(), 10_000, Some("cmd-1")), None, None).unwrap();
    assert!(o.number.starts_with("CMD"));
    assert_eq!((o.status.as_str(), o.total, o.deposit, o.balance_due), ("todo", 25_000, 10_000, 15_000));
    assert_eq!(o.items.len(), 2);
    assert_eq!(o.items[1].product_id, None);
    assert!(o.due_at.as_deref().unwrap().ends_with(" 16:30"));
    // Même commande renvoyée après une coupure : enregistrée une seule fois, acompte compris.
    let again = orders::save(&mut conn, &caisse, None, order_input(awa, items(), 10_000, Some("cmd-1")), None, None).unwrap();
    assert_eq!(again.id, o.id);
    let deposits: i64 = conn.query_row("SELECT COUNT(*) FROM customer_payments WHERE order_id = ?1", [o.id], |r| r.get(0)).unwrap();
    assert_eq!(deposits, 1);
    // L'acompte est dans le tiroir, mais le compte du client ne bouge pas (dette intacte).
    assert_eq!(expected_cash(&conn, &caisse), 10_000);
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, 3000);
    let st = partners::statement(&conn, awa).unwrap();
    assert!(st.iter().any(|l| l.kind == "deposit" && l.debt_change == 0 && l.reference == o.number));
    let sum = orders::summary(&conn).unwrap();
    assert_eq!((sum.tomorrow, sum.open, sum.deposits_held), (1, 1, 10_000));
    assert_eq!(orders::list(&conn, &orders::OrderFilter { view: Some("tomorrow".into()), ..Default::default() }).unwrap().len(), 1);
    // Acompte au-delà du montant : refusé.
    let too_much = orders::DepositInput { amount: 20_000, method: "cash".into(), reference: None, phone: None };
    assert!(orders::add_deposit(&mut conn, &caisse, o.id, too_much).is_err());

    // Le prix change après la commande : le prix figé reste.
    conn.execute("UPDATE products SET sale_price = 12000 WHERE id = ?1", [gateau]).unwrap();
    let o = orders::set_ready(&conn, &caisse, o.id, true).unwrap();
    assert_eq!(o.status, "ready");

    // Retrait : la vente est payée d'abord par l'acompte, le reste en espèces.
    let pay = |amount: i64| vec![sales::PaymentInput { method: "cash".into(), amount, reference: None, phone: None }];
    let collect = |payments| orders::CollectInput { payments, client_ref: Some("retrait-1".into()), note: None };
    let sale = orders::collect(&mut conn, &caisse, o.id, collect(pay(20_000))).unwrap();
    assert_eq!(sale.total, 25_000);
    assert_eq!(sale.items[0].unit_price, 10_000, "prix figé à la commande");
    assert_eq!(sale.items[0].price_kind, "order");
    assert_eq!(sale.change_due, 5000);
    assert_eq!(sale.credit_amount, 0);
    let deposit_line = sale.payments.iter().find(|p| p.method == "deposit").unwrap();
    assert_eq!(deposit_line.amount, 10_000);
    assert_eq!(stock_of(&conn, gateau), 3.0);
    assert_eq!(expected_cash(&conn, &caisse), 25_000, "acompte une seule fois, plus le reste");
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, 3000);
    let o = orders::get(&conn, o.id).unwrap();
    assert_eq!((o.status.as_str(), o.sale_id, o.balance_due), ("collected", Some(sale.id), 0));
    // Même retrait renvoyé : la même vente ; un autre retrait : refusé.
    assert_eq!(orders::collect(&mut conn, &caisse, o.id, collect(pay(20_000))).unwrap().id, sale.id);
    assert!(orders::collect(&mut conn, &caisse, o.id, orders::CollectInput { payments: pay(20_000), client_ref: None, note: None }).is_err());
    let session = cash::current_session(&conn, &caisse).unwrap().unwrap();
    assert_eq!(session.deposit_sales, 10_000);

    // Vente annulée : la commande redevient « prête » avec son acompte, le stock revient.
    sales::cancel_sale(&mut conn, &admin, sale.id, "Erreur de caisse").unwrap();
    let o = orders::get(&conn, o.id).unwrap();
    assert_eq!((o.status.as_str(), o.sale_id, o.deposit), ("ready", None, 10_000));
    assert_eq!(stock_of(&conn, gateau), 5.0);
}

#[test]
fn advance_order_deposit_follows_a_corrected_customer() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let gateau = product(&mut conn, &admin, "Gâteau vanille", 4000, 10_000, 5.0);
    let awa = order_customer(&conn, &admin, "Awa");
    let binta = order_customer(&conn, &admin, "Binta");
    cash::open(&conn, &caisse, 0).unwrap();
    let items = || vec![orders::OrderItemInput { product_id: Some(gateau), quantity: 1.0, ..Default::default() }];
    let o = orders::save(&mut conn, &caisse, None, order_input(awa, items(), 4000, None), None, None).unwrap();
    // Mauvais client choisi : on le corrige, et l'acompte déjà reçu suit la commande.
    let o = orders::save(&mut conn, &caisse, Some(o.id), order_input(binta, items(), 0, None), None, None).unwrap();
    assert_eq!((o.customer_id, o.deposit), (Some(binta), 4000));
    let owner: i64 = conn.query_row("SELECT customer_id FROM customer_payments WHERE order_id = ?1", [o.id], |r| r.get(0)).unwrap();
    assert_eq!(owner, binta);
    assert!(partners::statement(&conn, binta).unwrap().iter().any(|l| l.kind == "deposit" && l.reference == o.number));
    assert!(!partners::statement(&conn, awa).unwrap().iter().any(|l| l.kind == "deposit"));
    // Commande annulée, acompte laissé en fonds : sur le compte de Binta, pas sur celui d'Awa.
    let cancel = orders::CancelInput {
        reason: "Le client a changé d'avis".into(),
        outcome: Some("funds".into()),
        method: None,
        reference: None,
        phone: None,
    };
    orders::cancel(&mut conn, &caisse, None, o.id, cancel).unwrap();
    assert_eq!(partners::get_customer(&conn, binta).unwrap().balance, -4000);
    assert_eq!(partners::get_customer(&conn, awa).unwrap().balance, 0);
}

#[test]
fn cancelled_order_deposit_goes_to_funds_back_to_the_customer_or_to_the_shop() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let pain = product(&mut conn, &admin, "Pain de mie", 500, 2000, 50.0);
    let ali = order_customer(&conn, &admin, "Ali");
    cash::open(&conn, &caisse, 10_000).unwrap();
    let items = || vec![orders::OrderItemInput { product_id: Some(pain), quantity: 5.0, ..Default::default() }];
    let new_order = |conn: &mut Connection, deposit: i64| orders::save(conn, &caisse, None, order_input(ali, items(), deposit, None), None, None).unwrap();
    let cancel = |outcome: &str| orders::CancelInput {
        reason: "Fête reportée".into(), outcome: Some(outcome.into()), method: Some("cash".into()), reference: None, phone: None,
    };

    // Date passée ou commande sans ligne : refusées.
    let mut past = order_input(ali, items(), 0, None);
    past.due_at = "2020-01-01 10:00".into();
    assert!(orders::save(&mut conn, &caisse, None, past, None, None).is_err());
    assert!(orders::save(&mut conn, &caisse, None, order_input(ali, vec![], 0, None), None, None).is_err());

    // 1. Laissé en fonds sur le compte du client.
    let a = new_order(&mut conn, 3000);
    let a = orders::cancel(&mut conn, &caisse, None, a.id, cancel("funds")).unwrap();
    assert_eq!((a.status.as_str(), a.deposit_outcome.as_deref(), a.deposit_outcome_amount), ("cancelled", Some("funds"), 3000));
    assert_eq!(partners::get_customer(&conn, ali).unwrap().balance, -3000);
    assert!(partners::statement(&conn, ali).unwrap().iter().any(|l| l.kind == "deposit_funds" && l.debt_change == -3000));

    // 2. Rendu : validation d'un responsable, espèces sorties du tiroir.
    let b = new_order(&mut conn, 2000);
    let before = expected_cash(&conn, &caisse);
    assert!(orders::cancel(&mut conn, &caisse, None, b.id, cancel("refund")).is_err(), "sans validation");
    let b = orders::cancel(&mut conn, &caisse, Some(&admin), b.id, cancel("refund")).unwrap();
    assert_eq!((b.deposit, b.deposit_outcome.as_deref()), (0, Some("refund")));
    assert_eq!(expected_cash(&conn, &caisse), before - 2000);
    assert_eq!(partners::get_customer(&conn, ali).unwrap().balance, -3000);

    // 3. Gardé par la boutique : vente « Acompte conservé », qui ne s'annule pas.
    let c = new_order(&mut conn, 1000);
    let c = orders::cancel(&mut conn, &caisse, Some(&admin), c.id, cancel("kept")).unwrap();
    assert_eq!(c.deposit_outcome.as_deref(), Some("kept"));
    let kept = sales::get_sale(&conn, c.sale_id.unwrap()).unwrap();
    assert_eq!((kept.total, kept.cost_total, kept.payment_method.as_str()), (1000, 0, "deposit"));
    assert!(sales::cancel_sale(&mut conn, &admin, kept.id, "Erreur").is_err());
    assert!(orders::cancel(&mut conn, &caisse, None, c.id, cancel("funds")).is_err(), "déjà annulée");

    // Sans acompte : annulée sans autre choix ; un client avec une commande en cours ne s'archive pas.
    let d = new_order(&mut conn, 0);
    assert!(partners::archive_customer(&conn, &admin, ali).is_err());
    let d = orders::cancel(&mut conn, &caisse, None, d.id, orders::CancelInput {
        reason: "Erreur".into(), outcome: None, method: None, reference: None, phone: None,
    }).unwrap();
    assert_eq!((d.status.as_str(), d.deposit_outcome), ("cancelled", None));
}

/// Assistant IA (0.41) : les lectures donnent les bons chiffres, sans téléphone ni adresse des clients,
/// et ne changent rien (stock, ventes).
#[test]
fn assistant_ia_lit_sans_rien_changer() {
    let (mut conn, admin) = setup();
    let caisse = cashier(&conn, &admin);
    let lait = product(&mut conn, &admin, "Lait Bonnet Rouge", 400, 600, 50.0);
    product(&mut conn, &admin, "Riz 5 kg", 2500, 3000, 1.0); // sous le minimum (2)
    product(&mut conn, &admin, "Sucre", 500, 700, 0.0); // rupture
    cash::open(&conn, &caisse, 0).unwrap();
    let awa = partners::save_customer(
        &conn,
        &admin,
        None,
        partners::CustomerInput {
            name: "Awa Traoré".into(), phone: Some("+22370000000".into()), email: None, address: Some("Hamdallaye ACI".into()),
            notes: None, credit_limit: Some(50000), wholesale: None,
        },
    )
    .unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(lait, 5.0)], "cash", 1000, Some(awa.id))).unwrap();
    sales::create_sale(&mut conn, &caisse, sale_input(vec![(lait, 2.0)], "cash", 1200, None)).unwrap();
    let stock_before = stock_of(&conn, lait);
    let run = |tool: &str, a: serde_json::Value| crate::assistant::run(&conn, tool, &a);

    let sales = run("get_sales_summary", serde_json::json!({})).unwrap();
    assert_eq!(sales["revenue"], 4200);
    assert_eq!(sales["sales_count"], 2);
    assert_eq!(sales["credit_total"], 2000);
    assert_eq!(sales["currency"], "XOF");
    assert!(!sales["by_payment_method"].as_array().unwrap().is_empty());

    let top = run("get_top_products", serde_json::json!({ "period": "last_7_days" })).unwrap();
    assert_eq!(top["products"][0]["name"], "Lait Bonnet Rouge");
    assert_eq!(top["products"][0]["quantity"], 7.0);

    let alerts = run("get_stock_alerts", serde_json::json!({})).unwrap();
    assert_eq!(alerts["out_of_stock"][0]["name"], "Sucre");
    assert_eq!(alerts["low_stock"][0]["name"], "Riz 5 kg");

    let found = run("search_products", serde_json::json!({ "query": "lait" })).unwrap();
    assert_eq!(found["products"][0]["sale_price"], 600);
    assert_eq!(found["products"][0]["stock"], 43.0);

    let debts = run("list_customer_debts", serde_json::json!({})).unwrap();
    assert_eq!(debts["total_debt"], 2000);
    assert_eq!(debts["customers"][0]["name"], "Awa Traoré");
    let statement = run("get_customer_statement", serde_json::json!({ "name": "awa" })).unwrap();
    assert_eq!(statement["found"], true);
    assert_eq!(statement["balance"], 2000);
    for v in [&debts, &statement] {
        let text = v.to_string();
        assert!(!text.contains("22370000000") && !text.contains("Hamdallaye"), "{text}");
    }

    assert_eq!(run("list_pickup_orders", serde_json::json!({})).unwrap()["counts"]["open"], 0);
    assert_eq!(run("get_cash_status", serde_json::json!({})).unwrap()["open_sessions"], 1);

    assert!(run("search_products", serde_json::json!({ "query": "l" })).is_err());
    assert!(run("get_sales_summary", serde_json::json!({ "period": "demain" })).is_err());
    assert!(run("list_pickup_orders", serde_json::json!({ "view": "toutes" })).is_err());
    assert!(run("delete_product", serde_json::json!({})).is_err());
    assert_eq!(stock_of(&conn, lait), stock_before);

    // Réglages : catégories connues seulement ; activation réservée aux formules avec l'accès Internet.
    let mut values = std::collections::BTreeMap::new();
    values.insert("assistant_scopes".to_string(), "sales,mots_de_passe".to_string());
    assert!(settings::update(&mut conn, &admin, values).is_err());
}

/// Assistant boutique (0.44) : l'IA consulte avec les droits de la personne, propose un panier, et n'enregistre rien.
#[test]
fn assistant_boutique_propose_sans_rien_enregistrer() {
    use crate::shop_ai::{self, AskInput};
    use crate::state::{AppState, Origin};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    let (mut conn, admin) = setup();
    let sucre = product(&mut conn, &admin, "Sucre 1 kg", 500, 700, 20.0);
    cashier(&conn, &admin);
    let state = AppState::new(conn, std::path::PathBuf::from(":memory:"));
    let login = |name: &str, pin: &str| {
        let r = crate::rpc::dispatch(&state, &Origin::Remote(None), "login", json!({ "username": name, "pin": pin })).unwrap();
        Origin::Remote(Some(r["token"].as_str().unwrap().to_string()))
    };
    let boss = login("admin", ADMIN_PIN);
    let caisse = login("caisse", "4826");
    let ask = |origin: &Origin, text: &str, conversation: &str| {
        shop_ai::prepare(&state, origin, AskInput { text: text.into(), conversation: conversation.into(), page: "Caisse".into(), ..Default::default() })
    };
    let sent: RefCell<Vec<Value>> = RefCell::new(Vec::new());
    let raw = |blocks: Value| blocks.to_string();

    // 1. L'IA cherche le sucre, puis propose le panier.
    let send = |body: &Value| -> Result<Value, String> {
        sent.borrow_mut().push(body.clone());
        Ok(if sent.borrow().len() == 1 {
            let search = json!({ "type": "tool_use", "id": "t1", "name": "search_products", "input": { "queries": ["sucre"] } });
            json!({ "status": "ok", "state": "tools", "request": "r1", "raw": raw(json!([search])),
                    "calls": [{ "id": "t1", "name": "search_products", "input": { "queries": ["sucre"] } }] })
        } else {
            let input = json!({ "message": "Voici le panier.", "missing": [], "lines": [{ "product_id": sucre, "name": "Sucre", "quantity": 3, "packaging_id": 0, "doubt": "" }] });
            json!({ "status": "ok", "state": "done", "request": "r1", "text": "Voici le panier.", "charged": 1, "left": 99,
                    "raw": raw(json!([{ "type": "tool_use", "id": "t2", "name": "propose_cart", "input": input }])),
                    "proposal": { "id": "t2", "name": "propose_cart", "input": input } })
        })
    };
    let job = ask(&caisse, "3 sucres", "").unwrap();
    shop_ai::work(&state, &job, &send);
    let done = shop_ai::poll(&state, &caisse, job.task()).unwrap();
    assert_eq!((done["state"].as_str(), done["result"]["proposal"]["name"].as_str()), (Some("done"), Some("propose_cart")), "{done}");
    assert_eq!(done["result"]["kept"], true);
    let conversation = done["result"]["conversation"].as_str().unwrap().to_string();
    {
        let s = sent.borrow();
        assert_eq!(s.len(), 2);
        assert_eq!(s[1]["request"], "r1");
        let messages = s[1]["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 3);
        // L'historique déjà envoyé ne change pas.
        assert_eq!(messages[0], s[0]["messages"][0]);
        let result: Value = serde_json::from_str(messages[2]["raw"].as_str().unwrap()).unwrap();
        let found: Value = serde_json::from_str(result[0]["content"].as_str().unwrap()).unwrap();
        let p = &found["results"][0]["products"][0];
        assert_eq!((p["id"].as_i64(), p["price"].as_i64(), p["stock"].as_f64()), (Some(sucre), Some(700), Some(20.0)));
        assert!(p.get("purchase_price").is_none(), "prix d'achat montré à une caissière");
    }
    assert_eq!(stock_of(&state.conn(), sucre), 20.0);

    // 2. Suite : le résultat de la proposition ouvre le message suivant.
    shop_ai::decision(&state, &caisse, &conversation, true, "propose_cart", 1).unwrap();
    let job = ask(&caisse, "Merci. Et comment faire une remise ?", &conversation).unwrap();
    assert!(ask(&caisse, "encore", &conversation).is_err(), "une demande à la fois");
    let last = RefCell::new(Value::Null);
    shop_ai::work(&state, &job, &|b: &Value| {
        *last.borrow_mut() = b.clone();
        Err("L'assistant est très demandé.".into())
    });
    let messages = last.borrow()["messages"].as_array().unwrap().clone();
    let blocks: Value = serde_json::from_str(messages.last().unwrap()["raw"].as_str().unwrap()).unwrap();
    assert_eq!((blocks[0]["type"].as_str(), blocks[0]["tool_use_id"].as_str()), (Some("tool_result"), Some("t2")));
    assert!(blocks[0]["content"].as_str().unwrap().contains("a validé"));
    assert_eq!(shop_ai::poll(&state, &caisse, job.task()).unwrap()["state"], "error");
    // La demande ratée est retirée : la même conversation reprend au même endroit.
    let job = ask(&caisse, "Comment faire une remise ?", &conversation).unwrap();
    shop_ai::work(&state, &job, &|b: &Value| {
        *last.borrow_mut() = b.clone();
        Ok(json!({ "status": "ok", "state": "done", "text": "Touchez Remise.", "charged": 1, "left": 98, "raw": raw(json!([{ "type": "text", "text": "Touchez Remise." }])) }))
    });
    assert_eq!(last.borrow()["messages"].as_array().unwrap().len(), messages.len());

    // 3. Une autre personne ne lit ni la demande ni la conversation ; les chiffres sont refusés à une caissière.
    assert!(shop_ai::poll(&state, &boss, job.task()).is_err());
    assert!(ask(&boss, "suite", &conversation).is_err());
    // Conversation oubliée : une autre s'ouvre, sous un autre numéro ; un « oui » sans suite est refusé.
    let job = ask(&caisse, "bonjour", "disparue").unwrap();
    shop_ai::work(&state, &job, &|_: &Value| Ok(json!({ "status": "ok", "state": "done", "text": "Bonjour.", "charged": 1, "raw": raw(json!([{ "type": "text", "text": "Bonjour." }])) })));
    assert_ne!(shop_ai::poll(&state, &caisse, job.task()).unwrap()["result"]["conversation"], "disparue");
    let yes = AskInput { accept: true, conversation: "disparue".into(), ..Default::default() };
    assert!(shop_ai::prepare(&state, &caisse, yes).is_err());
    let turn = RefCell::new(0);
    let job = ask(&caisse, "ventes du mois ?", "").unwrap();
    shop_ai::work(&state, &job, &|b: &Value| {
        *turn.borrow_mut() += 1;
        *last.borrow_mut() = b.clone();
        let call = json!({ "id": "t9", "name": "sales_report", "input": { "report": "summary", "from": "2026-01-01", "to": "2026-01-31" } });
        Ok(if *turn.borrow() == 1 {
            json!({ "status": "ok", "state": "tools", "request": "r9", "raw": raw(json!([{ "type": "tool_use", "id": "t9", "name": "sales_report", "input": {} }])), "calls": [call] })
        } else {
            json!({ "status": "ok", "state": "free", "text": "Demandez au propriétaire.", "charged": 0, "raw": "[]" })
        })
    });
    let blocks: Value = serde_json::from_str(last.borrow()["messages"][2]["raw"].as_str().unwrap()).unwrap();
    assert_eq!(blocks[0]["is_error"], true);
    // Réponse vide (refus) : la demande et ses photos sortent de la conversation, la carte le sait.
    assert_eq!(shop_ai::poll(&state, &caisse, job.task()).unwrap()["result"]["kept"], false);
    let mut plan = AskInput { text: "dessine".into(), ..Default::default() };
    plan.kind = "plan".into();
    assert!(shop_ai::prepare(&state, &caisse, plan).is_err());
    assert!(shop_ai::configure(&state, &caisse, Some(true), true, None).is_err());

    // 4. Étagère en photo (0.45) : payée comme une photo, son sujet est écrit par le logiciel ; une caissière n'y a pas droit.
    let shelf = || AskInput {
        kind: "photo".into(),
        subject: "shelf".into(),
        images: vec![shop_ai::ImageInput { mime: "image/jpeg".into(), data: "AAAA".into() }],
        ..Default::default()
    };
    assert!(shop_ai::prepare(&state, &caisse, shelf()).is_err());
    let job = shop_ai::prepare(&state, &boss, shelf()).unwrap();
    shop_ai::work(&state, &job, &|b: &Value| {
        *last.borrow_mut() = b.clone();
        let input = json!({ "message": "Voici.", "model": "etagere_murale", "levels": 5, "sections": 3, "products": [{}, {}] });
        Ok(json!({ "status": "ok", "state": "done", "text": "Voici.", "charged": 4, "raw": raw(json!([{ "type": "tool_use", "id": "t5", "name": "propose_shelf", "input": input }])),
                   "proposal": { "id": "t5", "name": "propose_shelf", "input": input } }))
    });
    assert_eq!((last.borrow()["kind"].as_str(), &last.borrow()["can"]), (Some("photo"), &json!(["shelf", "parts"])));
    let blocks: Value = serde_json::from_str(last.borrow()["messages"][0]["raw"].as_str().unwrap()).unwrap();
    assert!(blocks[2]["text"].as_str().unwrap().starts_with("[mode photo-shelf · rôle propriétaire"), "{blocks}");
    assert_eq!(shop_ai::poll(&state, &boss, job.task()).unwrap()["result"]["proposal"]["input"]["levels"], 5);
    let noted: i64 = state
        .conn()
        .query_row("SELECT COUNT(*) FROM audit_log WHERE entity = 'assistant' AND details LIKE '%1 meuble(s) d''après une photo proposé'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(noted, 1);

    // 5. Activation : par le propriétaire, conditions acceptées ; le propriétaire choisit les rôles.
    assert!(shop_ai::configure(&state, &boss, Some(true), false, None).is_err());
    shop_ai::configure(&state, &boss, Some(true), true, Some(vec!["manager".into()])).unwrap();
    let s = shop_ai::status(&state, &boss, false).unwrap();
    assert_eq!((s["enabled"].as_bool(), s["accepted_by"].as_str().map(str::is_empty)), (Some(true), Some(false)));
    assert_eq!(shop_ai::status(&state, &caisse, false).unwrap()["allowed"], false);
    assert!(ask(&caisse, "x", "").is_err());
    let journal: i64 = state.conn().query_row("SELECT COUNT(*) FROM audit_log WHERE entity = 'assistant'", [], |r| r.get(0)).unwrap();
    assert_eq!(journal, 3, "panier proposé puis validé, étagère proposée");
}

/// Aide gratuite : la bonne fiche arrive en premier, en français et en anglais, sans Internet.
#[test]
fn aide_gratuite_trouve_la_bonne_fiche() {
    let first = |q: &str, lang: &str| crate::shop_ai::guide(q, lang, 3).first().map(|s| s["title"].as_str().unwrap().to_string()).unwrap_or_default();
    for (q, title) in [
        ("mettre un ticket en attente", "attente"),
        ("l'imprimante ne marche pas", "imprimante"),
        ("mot de passe oublié", "PIN"),
        ("annuler une vente", "Annuler"),
        ("fermer la caisse", "fermer"),
        ("dessiner le plan", "Dessiner"),
        ("rendre un article", "rapporte"),
        ("Paiement Orange Money", "Paiements mobiles"),
        ("comment enregistrer le loyer", "dépense"),
        ("payer un fournisseur", "Payer un fournisseur"),
        ("quel est mon bénéfice ce mois-ci", "bénéfice"),
    ] {
        let t = first(q, "fr");
        assert!(t.contains(title), "{q} → {t}");
    }
    assert!(first("printer does not work", "en").contains("printer"));
    assert!(first("cancel a sale", "en").contains("Cancel"));
    assert!(first("how much profit did I make", "en").contains("profit"));
    assert!(crate::shop_ai::guide("xyzxyz", "fr", 3).is_empty());
}

// ───────────────────────────── L'argent de la boutique (0.48) ─────────────────────────────

fn gerant(conn: &Connection, admin: &SessionUser) -> SessionUser {
    let id = users::create(conn, admin, users::UserInput {
        username: Some("gerant".into()), full_name: "Gérant Test".into(), role: "manager".into(), active: Some(true), pin: Some("5937".into()), internet_access: None,
    }).unwrap();
    SessionUser { id, username: "gerant".into(), full_name: "Gérant Test".into(), role: "manager".into(), has_pin: true, lang: None }
}

fn expense_type(conn: &Connection, code: &str) -> i64 {
    conn.query_row("SELECT id FROM expense_types WHERE code = ?1", [code], |r| r.get(0)).unwrap()
}

fn expense(type_id: i64, amount: i64, source: &str) -> expenses::ExpenseInput {
    expenses::ExpenseInput {
        type_id, amount, spent_on: None, first_month: None, months: None, source: source.into(), note: None, photo: None, model_id: None, remind: false,
    }
}

fn till_out(purpose: &str, amount: i64) -> cash::CashMovementInput {
    cash::CashMovementInput { kind: "out".into(), amount, purpose: Some(purpose.into()), ..Default::default() }
}

fn supplier_named(conn: &Connection, admin: &SessionUser, name: &str) -> i64 {
    partners::save_supplier(conn, admin, None, partners::SupplierInput { name: name.into(), contact: None, phone: None, email: None, address: None, notes: None }).unwrap()
}

fn reception(supplier_id: Option<i64>, product_id: i64, quantity: f64, unit_cost: i64, paid: Option<i64>) -> purchases::PurchaseInput {
    purchases::PurchaseInput {
        supplier_id,
        items: vec![purchases::PurchaseItemInput { product_id, quantity, unit_cost, expiry_date: None, variant_id: None }],
        note: None,
        update_costs: Some(false),
        new_sale_prices: None,
        payment: paid.map(|amount| purchases::PaidInput { amount, source: Some("safe".into()) }),
        invoice_number: None,
        due_on: None,
    }
}

/// Un mois calculé à la main : seules les vraies charges diminuent le bénéfice, et l'argent du tiroir ne sort qu'une fois.
#[test]
fn monthly_profit_computed_by_hand() {
    let (mut conn, admin) = setup();
    let awa = cashier(&conn, &admin);
    let boss = gerant(&conn, &admin);
    let month = expenses::this_month();
    // 5 900 F dont 900 de TVA, acheté 4 000 : 1 000 F de marge hors TVA.
    let riz = product(&mut conn, &admin, "Riz 5kg", 4000, 5900, 10.0);
    let grossiste = supplier_named(&conn, &admin, "Grossiste Badala");
    let session = cash::open(&conn, &awa, 10_000).unwrap().id;
    sales::create_sale(&mut conn, &awa, sale_input(vec![(riz, 3.0)], "cash", 17_700, None)).unwrap();
    stock::adjust(&mut conn, &admin, stock::AdjustInput { product_id: riz, mode: "remove".into(), quantity: 1.0, kind: "loss".into(), note: None, variant_id: None }).unwrap();
    // Le prix d'achat change ensuite : la perte garde sa valeur du jour.
    conn.execute("UPDATE products SET purchase_price = 9000 WHERE id = ?1", [riz]).unwrap();

    // Sorties du tiroir : une dépense, un fournisseur, un versement et un retrait.
    let mut transport = till_out("expense", 500);
    transport.type_id = Some(expense_type(&conn, "transport"));
    transport.reason = "Taxi moto".into();
    cash::add_movement(&conn, &awa, transport).unwrap();
    let mut paid = till_out("supplier", 700);
    paid.supplier_id = Some(grossiste);
    cash::add_movement(&conn, &awa, paid).unwrap();
    cash::add_movement(&conn, &awa, till_out("bank", 1000)).unwrap();
    cash::add_movement(&conn, &awa, till_out("owner", 2000)).unwrap();
    assert!(cash::add_movement(&conn, &awa, till_out("expense", 100)).is_err(), "type obligatoire");
    assert!(cash::add_movement(&conn, &awa, till_out("supplier", 100)).is_err(), "fournisseur obligatoire");
    assert!(cash::add_movement(&conn, &awa, till_out("cadeau", 100)).is_err());
    let reasons: Vec<String> = cash::list_movements(&conn, session).unwrap().into_iter().map(|m| m.reason).collect();
    assert!(reasons.contains(&"Transport et carburant : Taxi moto".to_string()) && reasons.contains(&"Grossiste Badala".to_string()), "{reasons:?}");

    // Loyer de 3 mois payé d'avance, salaire (privé), TVA reversée (hors bénéfice).
    let mut rent = expense(expense_type(&conn, "rent"), 120_000, "bank");
    rent.months = Some(3);
    let rent = expenses::create(&mut conn, &boss, rent).unwrap();
    assert_eq!((rent.number.as_str().starts_with('D'), rent.first_month.as_str(), rent.months), (true, month.as_str(), 3));
    let salaries = expense(expense_type(&conn, "salaries"), 30_000, "mobile_money");
    expenses::create(&mut conn, &admin, salaries).unwrap();
    let vat = expense(expense_type(&conn, "vat"), 2700, "bank");
    expenses::create(&mut conn, &admin, vat).unwrap();

    // Rapport X : tout est sorti du tiroir une seule fois ; clôture avec 100 F de moins.
    let x = zreport::build(&conn, session).unwrap();
    assert_eq!((x["cash"]["cash_out"].as_i64(), x["cash"]["expected"].as_i64()), (Some(4200), Some(23_500)));
    let detail: i64 = x["cash"]["cash_out_detail"].as_array().unwrap().iter().map(|d| d["amount"].as_i64().unwrap()).sum();
    assert_eq!(detail, 4200);
    cash::close(&conn, &awa, cash::CloseInput { counted_amount: 23_400, note: None }).unwrap();

    let r = profit::report(&conn, &admin, &month).unwrap();
    let f = &r.figures;
    assert_eq!((f.revenue, f.tax_total, f.cost_total, f.gross_margin), (17_700, 2700, 12_000, 3000));
    assert_eq!((f.losses, f.inventory, f.cash_difference, f.loyalty_used), (4000, 0, -100, 0));
    assert_eq!((f.expenses_total, f.net), (500 + 40_000 + 30_000, 3000 - 4000 - 100 - 70_500));
    assert_eq!(r.outside.iter().map(|t| (t.code.as_deref(), t.amount)).collect::<Vec<_>>(), vec![(Some("vat"), 2700)]);
    assert_eq!(r.expenses.iter().map(|t| t.amount).collect::<Vec<_>>(), vec![40_000, 30_000, 500]);
    assert_eq!((r.finished, r.unclassified_count, r.no_cost_count, r.free_total), (false, 0, 0, 0));
    assert_eq!((r.suppliers_owed, r.suppliers_advance), (0, 700), "payé sans réception : une avance");
    // La marge brute est celle des rapports, et l'année est la somme de ses mois.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    assert_eq!(reports::sales_report(&conn, &format!("{month}-01"), &today).unwrap().margin, f.gross_margin);
    let year = profit::report(&conn, &admin, &month[..4]).unwrap();
    assert_eq!(year.months.iter().map(|m| m.figures.net).sum::<i64>(), year.figures.net);
    assert_eq!(year.months.last().map(|m| m.month.clone()), Some(month.clone()));
    assert!(profit::report(&conn, &admin, "2026-13").is_err() && profit::report(&conn, &admin, "tout").is_err());

    // Le mois des dépenses : le gestionnaire ne voit pas le salaire, et il le sait.
    let all = expenses::month(&conn, &admin, &month).unwrap();
    assert_eq!((all.items.len(), all.paid_total, all.counted_total, all.private_hidden), (4, 153_200, 70_500, false));
    let part = expenses::month(&conn, &boss, &month).unwrap();
    assert_eq!((part.items.len(), part.paid_total, part.counted_total, part.private_hidden), (3, 123_200, 40_500, true));
    assert!(part.by_type.iter().all(|t| t.code.as_deref() != Some("salaries")));
    // Le mois prochain porte sa part du loyer, sans nouvelle sortie d'argent.
    let next = expenses::month_name(expenses::month_index(&month).unwrap() + 1);
    let after = expenses::month(&conn, &boss, &next).unwrap();
    assert_eq!((after.items.len(), after.paid_total, after.counted_total), (1, 0, 40_000));
    let day = reports::day_summary(&conn, &today).unwrap();
    assert_eq!((day.expenses_count, day.expenses_total), (4, 153_200));
}

#[test]
fn expense_rights_reminders_and_cancellation() {
    let (mut conn, admin) = setup();
    let awa = cashier(&conn, &admin);
    let boss = gerant(&conn, &admin);
    let (rent, salaries, transport) = (expense_type(&conn, "rent"), expense_type(&conn, "salaries"), expense_type(&conn, "transport"));
    let this = expenses::month_index(&expenses::this_month()).unwrap();
    let month = |k: i64| expenses::month_name(this + k);
    assert_eq!((0..3).map(|k| expenses::share(100, 3, k)).sum::<i64>(), 100);
    assert_eq!((expenses::share(100, 3, 3), expenses::share(100, 3, -1)), (0, 0));

    // Types : privés montrés au seul administrateur ; tous proposés pour une sortie de son propre tiroir.
    let codes = |u: &SessionUser| expenses::list_types(&conn, u, false).unwrap().into_iter().filter_map(|t| t.code).collect::<Vec<_>>();
    assert!(codes(&admin).contains(&"salaries".to_string()));
    assert!([&boss, &awa].iter().all(|u| !codes(u).contains(&"salaries".to_string())));
    assert!(cash::out_options(&conn).unwrap().types.iter().any(|t| t.code.as_deref() == Some("salaries")));
    let mine = expenses::save_type(&conn, &admin, None, expenses::TypeInput { name: "Gardien".into(), private: true, active: None }).unwrap();
    assert!(expenses::save_type(&conn, &admin, None, expenses::TypeInput { name: "gardien".into(), private: false, active: None }).is_err(), "nom déjà pris");
    expenses::save_type(&conn, &admin, Some(mine), expenses::TypeInput { name: "Gardien".into(), private: true, active: Some(false) }).unwrap();
    assert!(expenses::create(&mut conn, &admin, expense(mine, 100, "safe")).is_err(), "type désactivé");

    // Refus : type privé pour un gestionnaire, argent du tiroir, date future, montant nul, trop de mois.
    assert!(expenses::create(&mut conn, &boss, expense(salaries, 100, "safe")).is_err());
    assert!(expenses::create(&mut conn, &admin, expense(rent, 100, "till")).is_err());
    assert!(expenses::create(&mut conn, &admin, expense(rent, 0, "safe")).is_err());
    let tomorrow = (chrono::Local::now().date_naive() + chrono::Duration::days(1)).to_string();
    assert!(expenses::create(&mut conn, &admin, expenses::ExpenseInput { spent_on: Some(tomorrow), ..expense(rent, 100, "safe") }).is_err());
    assert!(expenses::create(&mut conn, &admin, expenses::ExpenseInput { months: Some(61), ..expense(rent, 100, "safe") }).is_err());

    // Rappel : rien ce mois-ci, à enregistrer le mois suivant, au dernier montant payé.
    expenses::create(&mut conn, &boss, expenses::ExpenseInput { remind: true, ..expense(rent, 50_000, "safe") }).unwrap();
    assert!(expenses::reminders(&conn, &boss, &month(0)).unwrap().is_empty());
    let todo = expenses::reminders(&conn, &boss, &month(1)).unwrap();
    assert_eq!(todo.iter().map(|r| (r.type_id, r.amount)).collect::<Vec<_>>(), vec![(rent, 50_000)]);
    let answer = expenses::ExpenseInput { model_id: Some(todo[0].model_id), first_month: Some(month(1)), months: Some(2), ..expense(rent, 110_000, "bank") };
    expenses::create(&mut conn, &boss, answer).unwrap();
    assert!(expenses::reminders(&conn, &boss, &month(2)).unwrap().is_empty(), "deux mois couverts");
    let later = expenses::reminders(&conn, &boss, &month(3)).unwrap();
    assert_eq!((later[0].amount, later[0].months), (110_000, 2));
    expenses::stop_reminder(&conn, &boss, later[0].model_id).unwrap();
    assert!(expenses::reminders(&conn, &boss, &month(3)).unwrap().is_empty());
    let salary = expenses::create(&mut conn, &admin, expenses::ExpenseInput { remind: true, ..expense(salaries, 30_000, "safe") }).unwrap();
    assert!(expenses::reminders(&conn, &boss, &month(1)).unwrap().is_empty(), "salaire caché au gestionnaire");
    assert_eq!(expenses::reminders(&conn, &admin, &month(1)).unwrap().len(), 1);

    // Une dépense cachée ne se lit, ne se change et ne s'annule pas en devinant son numéro.
    let edit = |type_id: i64| expenses::ExpenseUpdate { type_id, first_month: None, months: Some(2), note: Some("Août et septembre".into()) };
    assert!(expenses::photo(&conn, &boss, salary.id).is_err());
    assert!(expenses::update(&conn, &boss, salary.id, edit(rent)).is_err());
    assert!(expenses::cancel(&mut conn, &boss, salary.id, "Erreur").is_err());
    assert_eq!(expenses::update(&conn, &admin, salary.id, edit(salaries)).unwrap().months, 2);

    // Le reçu en photo n'est jamais servi comme une photo de produit, et n'est pas nettoyé.
    let photo = expenses::PhotoInput { mime: "image/png".into(), data: "iVBORw0KGgo=".into() };
    let e = expenses::create(&mut conn, &boss, expenses::ExpenseInput { photo: Some(photo), ..expense(transport, 1500, "safe") }).unwrap();
    let id: i64 = conn.query_row("SELECT photo_id FROM expenses WHERE id = ?1", [e.id], |r| r.get(0)).unwrap();
    assert!(e.has_photo && media::get(&conn, id).unwrap().is_none());
    media::cleanup(&conn, Some(id)).unwrap();
    assert_eq!(expenses::photo(&conn, &boss, e.id).unwrap().as_deref(), Some("data:image/png;base64,iVBORw0KGgo="));

    // Un gestionnaire paie un salaire avec son propre tiroir : enregistré, mais pas montré dans ses dépenses.
    let hidden = |conn: &Connection| expenses::month(conn, &boss, &month(0)).unwrap().items.iter().filter(|e| e.type_id == salaries).count();
    cash::open(&conn, &boss, 2000).unwrap();
    cash::add_movement(&conn, &boss, cash::CashMovementInput { type_id: Some(salaries), ..till_out("expense", 700) }).unwrap();
    assert_eq!(cash::current_session(&conn, &boss).unwrap().unwrap().expected_now, 1300);
    assert_eq!(hidden(&conn), 0);
    assert!(expenses::month(&conn, &admin, &month(0)).unwrap().items.iter().any(|e| e.type_id == salaries && e.amount == 700));

    // Payée avec le tiroir : l'argent revient si la caisse est ouverte ; clôturée, elle ne s'annule plus.
    cash::open(&conn, &awa, 5000).unwrap();
    let from_till = |amount: i64| cash::CashMovementInput { type_id: Some(transport), ..till_out("expense", amount) };
    let expected = |conn: &Connection| cash::current_session(conn, &awa).unwrap().unwrap().expected_now;
    cash::add_movement(&conn, &awa, from_till(400)).unwrap();
    assert_eq!(expected(&conn), 4600);
    let last = |conn: &Connection| -> i64 { conn.query_row("SELECT MAX(id) FROM expenses", [], |r| r.get(0)).unwrap() };
    let first = last(&conn);
    assert!(expenses::cancel(&mut conn, &boss, first, " ").is_err(), "motif obligatoire");
    let done = expenses::cancel(&mut conn, &boss, first, "Tapée deux fois").unwrap();
    assert!(done.cancelled_at.is_some() && !done.can_cancel);
    assert_eq!(expected(&conn), 5000);
    assert!(expenses::cancel(&mut conn, &boss, first, "Encore").is_err());
    cash::add_movement(&conn, &awa, from_till(300)).unwrap();
    let second = last(&conn);
    cash::close(&conn, &awa, cash::CloseInput { counted_amount: 4700, note: None }).unwrap();
    assert!(expenses::cancel(&mut conn, &boss, second, "Trop tard").is_err());

    // Anciennes sorties sans usage : classées par l'administrateur, une seule fois.
    cash::open(&conn, &awa, 5000).unwrap();
    for (amount, reason) in [(250, "Sachets"), (900, "Grossiste")] {
        cash::add_movement(&conn, &awa, cash::CashMovementInput { kind: "out".into(), amount, reason: reason.into(), ..Default::default() }).unwrap();
    }
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let outs = expenses::unclassified(&conn, &today, &today).unwrap();
    assert_eq!(outs.iter().map(|o| o.amount).collect::<Vec<_>>(), vec![900, 250]);
    let classify = |i: usize, purpose: &str, type_id: Option<i64>| expenses::ClassifyInput { movement_id: outs[i].id, purpose: purpose.into(), type_id, months: None };
    assert!(expenses::classify(&mut conn, &admin, classify(1, "expense", None)).is_err());
    expenses::classify(&mut conn, &admin, classify(1, "expense", Some(transport))).unwrap();
    expenses::classify(&mut conn, &admin, classify(0, "supplier", None)).unwrap();
    assert!(expenses::classify(&mut conn, &admin, classify(0, "bank", None)).is_err());
    assert!(expenses::unclassified(&conn, &today, &today).unwrap().is_empty());
    let noted: (i64, String) = conn.query_row("SELECT amount, note FROM expenses ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(noted, (250, "Sachets".to_string()));
}

#[test]
fn supplier_debts_payments_and_returns() {
    let (mut conn, admin) = setup();
    let awa = cashier(&conn, &admin);
    let boss = gerant(&conn, &admin);
    let riz = product(&mut conn, &admin, "Riz 5kg", 1000, 1500, 5.0);
    let g = supplier_named(&conn, &admin, "Grossiste Badala");
    let day = |n: i64| (chrono::Local::now().date_naive() + chrono::Duration::days(n)).to_string();
    let entry = |kind: &str, amount: i64, source: Option<&str>| suppliers::EntryInput {
        supplier_id: g, kind: kind.into(), amount, source: source.map(String::from), due_on: None, note: None,
    };
    let solde = |conn: &Connection| { let a = suppliers::account(conn, g).unwrap(); (a.owed, a.advance) };
    let net = |conn: &Connection| profit::report(conn, &admin, &expenses::this_month()).unwrap().figures.net;

    // Ancien appareil : la réception reste considérée comme payée. Sans fournisseur : tout payer.
    let old = purchases::create_purchase(&mut conn, &boss, reception(Some(g), riz, 1.0, 1000, None)).unwrap();
    assert_eq!((old.on_account, old.left, solde(&conn)), (false, 0, (0, 0)));
    assert!(purchases::create_purchase(&mut conn, &boss, reception(None, riz, 1.0, 1000, Some(500))).is_err());
    assert!(!purchases::create_purchase(&mut conn, &boss, reception(None, riz, 1.0, 1000, Some(1000))).unwrap().on_account);
    assert!(purchases::create_purchase(&mut conn, &boss, reception(Some(g), riz, 1.0, 1000, Some(1001))).is_err());

    // Dette de départ en retard, puis réception de 10 000 F payée en partie.
    let opening = suppliers::EntryInput { due_on: Some(day(-1)), ..entry("opening", 50_000, None) };
    suppliers::add_entry(&mut conn, &boss, opening).unwrap();
    assert!(suppliers::add_entry(&mut conn, &boss, entry("opening", 1, None)).is_err(), "une seule dette de départ");
    let mut first = reception(Some(g), riz, 10.0, 1000, Some(4000));
    first.due_on = Some(day(5));
    first.invoice_number = Some("F-118".into());
    let first = purchases::create_purchase(&mut conn, &boss, first).unwrap();
    assert_eq!((first.left, first.invoice_number.as_deref(), solde(&conn)), (6000, Some("F-118"), (56_000, 0)));
    let due = suppliers::due(&conn).unwrap();
    assert_eq!((due.owed, due.late_count, due.late_total, due.soon_count, due.soon_total), (56_000, 1, 50_000, 1, 6000));
    assert!(due.items[0].late && due.items[0].purchase_id.is_none() && due.items[1].purchase_id == Some(first.id));
    assert!(partners::archive_supplier(&conn, &admin, g).is_err());

    // Payer : la plus vieille dette d'abord ; le bénéfice ne bouge pas.
    let before = net(&conn);
    assert!(suppliers::add_entry(&mut conn, &boss, entry("payment", 100, Some("till"))).is_err());
    suppliers::add_entry(&mut conn, &boss, entry("payment", 52_000, Some("bank"))).unwrap();
    assert_eq!((purchases::get_purchase(&conn, first.id).unwrap().left, solde(&conn)), (4000, (4000, 0)));
    cash::open(&conn, &awa, 20_000).unwrap();
    cash::add_movement(&conn, &awa, cash::CashMovementInput { supplier_id: Some(g), ..till_out("supplier", 5000) }).unwrap();
    assert_eq!((solde(&conn), net(&conn)), ((0, 1000), before));

    // L'avance paie la réception suivante ; deux sacs rendus diminuent la dette et le stock.
    let second = purchases::create_purchase(&mut conn, &boss, reception(Some(g), riz, 3.0, 1000, Some(0))).unwrap();
    assert_eq!((second.left, solde(&conn), stock_of(&conn, riz)), (2000, (2000, 0), 20.0));
    let back = |quantity: f64| suppliers::ReturnInput {
        purchase_id: second.id, items: vec![suppliers::ReturnLine { purchase_item_id: second.items[0].id, quantity }], reason: "Sacs percés".into(),
    };
    assert!(suppliers::return_goods(&mut conn, &boss, back(4.0)).is_err(), "plus que reçu");
    let p = suppliers::return_goods(&mut conn, &boss, back(1.0)).unwrap();
    assert_eq!((p.left, p.returned_total, p.items[0].returned_quantity, stock_of(&conn, riz)), (1000, 1000, 1.0, 19.0));
    suppliers::return_goods(&mut conn, &boss, back(2.0)).unwrap();
    assert_eq!((solde(&conn), net(&conn)), ((0, 1000), before));
    assert!(suppliers::return_goods(&mut conn, &boss, back(1.0)).is_err());

    // Remboursement de l'avance, jamais plus ; paiement du tiroir annulé : l'argent revient et la dette aussi.
    assert!(suppliers::add_entry(&mut conn, &boss, entry("refund", 1001, Some("safe"))).is_err());
    let st = suppliers::add_entry(&mut conn, &boss, entry("refund", 1000, Some("safe"))).unwrap();
    assert_eq!((st.owed, st.advance, st.entries[0].balance), (0, 0, 0));
    let from_till = st.entries.iter().find(|e| e.source.as_deref() == Some("till")).unwrap();
    assert!(from_till.can_cancel);
    let st = suppliers::cancel_entry(&mut conn, &boss, from_till.id, "Erreur").unwrap();
    assert_eq!((st.owed, st.advance, st.entries[0].balance), (5000, 0, 5000));
    assert_eq!(cash::current_session(&conn, &awa).unwrap().unwrap().expected_now, 20_000);
    assert!(suppliers::cancel_entry(&mut conn, &boss, from_till.id, "Encore").is_err());
    let listed = partners::list_suppliers(&conn, None).unwrap();
    assert_eq!((listed[0].owed, listed[0].purchases_total), (5000, 1000 + 10_000));
    suppliers::add_entry(&mut conn, &boss, entry("payment", 5000, Some("mobile_money"))).unwrap();
    partners::archive_supplier(&conn, &admin, g).unwrap();
}

/// Inventaire de départ : mettre le stock à jour pour la première fois n'est ni une perte ni un gain.
#[test]
fn starting_inventory_stays_out_of_the_profit() {
    let (mut conn, admin) = setup();
    let riz = product(&mut conn, &admin, "Riz 5kg", 3000, 3500, 10.0);
    let inv = inventory::create(&mut conn, &admin, inventory::CreateInput { scope: "all".into(), scope_id: None }).unwrap();
    inventory::count(&mut conn, &admin, inventory::CountInput { inventory_id: inv.id, product_id: riz, variant_id: None, location_id: None, quantity: 8.0, add: false }).unwrap();
    assert!(inventory::set_in_profit(&conn, &admin, inv.id, true).is_err(), "pas encore validé");
    let done = inventory::apply(&mut conn, &admin, admin.id, inv.id, true).unwrap();
    assert!(!done.inventory.in_profit);
    let gap = |conn: &Connection| profit::report(conn, &admin, &expenses::this_month()).unwrap().figures.inventory;
    assert_eq!(gap(&conn), 0);
    assert!(inventory::set_in_profit(&conn, &admin, inv.id, true).unwrap().inventory.in_profit);
    assert_eq!(gap(&conn), -6000);
}

/// Mise à jour d'une boutique en 0.46 : aucune dette inventée, et les articles libres gardent une marge nulle hors TVA.
#[test]
fn migration_23_invents_no_debt() {
    let conn = Connection::open_in_memory().unwrap();
    for i in 0..22 {
        conn.execute_batch(db::migration_sql(i)).unwrap();
    }
    conn.execute_batch("PRAGMA user_version = 22; PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(
        "INSERT INTO users (id, username, full_name, password_hash, role) VALUES (1, 'admin', 'Admin', 'x', 'admin');
         INSERT INTO suppliers (id, name) VALUES (1, 'Grossiste');
         INSERT INTO products (name, unit, track_stock, active, is_system) VALUES ('Articles libres', 'pce', 0, 0, 1);
         INSERT INTO purchases (id, number, supplier_id, user_id, total) VALUES (1, 'A1', 1, 1, 75000);
         INSERT INTO sales (id, number, user_id, subtotal, tax_total, total, cost_total, amount_paid, change_due, payment_method) VALUES (1, 'V1', 1, 1180, 180, 1180, 1180, 1180, 0, 'cash');
         INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost, tax_rate, total, price_kind)
              SELECT 1, id, 'Bassine', 1, 1180, 1180, 18, 1180, 'free' FROM products WHERE is_system = 1;",
    )
    .unwrap();
    db::migrate_for_test(&conn).unwrap();
    assert_eq!(suppliers::due(&conn).unwrap().owed, 0);
    let p = purchases::get_purchase(&conn, 1).unwrap();
    assert_eq!((p.on_account, p.left, p.returned_total), (false, 0, 0));
    let sale = sales::get_sale(&conn, 1).unwrap();
    assert_eq!(sale.total - sale.tax_total - sale.cost_total, 0);
    let broken: i64 = conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0)).unwrap();
    assert_eq!(broken, 0);
}
