//! Assistant boutique (0.44) : la carte flottante qui aide la caissière, le gestionnaire et le propriétaire.
//!
//! La personne décrit ce qu'elle veut faire. L'appareil serveur garde la conversation en mémoire (une heure au plus,
//! jamais dans la base), la confie au service d'Eden Dev (fonction gm-ai, seule à détenir la clé de l'IA) et exécute
//! ici les lectures demandées par l'IA, avec les droits de la personne connectée. L'IA ne peut rien enregistrer :
//! elle rend une proposition (panier, produits, réception, plan) que la personne valide à l'écran.
//!
//! Réglé par le propriétaire (« shop_ai_enabled », date d'accord, rôles). L'aide gratuite (« guide ») cherche dans le
//! mode d'emploi, sans Internet et sans crédit. Aucun verrou de la base n'est gardé pendant un appel à Internet.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::services::{audit, catalog, settings};
use crate::state::{Access, AppState, Origin, SessionUser};

/// Demandes traitées en même temps (plusieurs caisses).
const WORKERS: usize = 3;
/// Allers-retours avec l'IA pour une demande (Eden Dev applique la même limite).
const MAX_TURNS: usize = 8;
const CONVERSATION_TTL: Duration = Duration::from_secs(3600);
const TASK_TTL: Duration = Duration::from_secs(600);
const MAX_TEXT: usize = 2000;
const MAX_IMAGES: usize = 6;
/// Photo reçue, en base64 (l'écran la réduit avant l'envoi).
const MAX_IMAGE: usize = 1_400_000;
/// Réponse d'une lecture envoyée à l'IA.
const MAX_RESULT: usize = 14_000;
const KINDS: [&str; 4] = ["question", "photo", "invoice", "plan"];

fn refuse<T>(message: impl Into<String>) -> AppResult<T> {
    Err(AppError::Validation(message.into()))
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ───────────────────────────── Conversations et demandes (en mémoire) ─────────────────────────────

struct Conversation {
    user: i64,
    /// Messages envoyés à l'IA : `{role, raw}`, « raw » gardé tel quel (l'historique ne doit jamais changer).
    messages: Vec<Value>,
    /// Appels d'outils de la dernière réponse, sans résultat pour l'instant.
    pending: Vec<String>,
    /// Ce que la personne a fait de la dernière proposition.
    outcome: Option<String>,
    images: usize,
    busy: bool,
    seen: Instant,
}

struct Task {
    user: i64,
    step: &'static str,
    result: Option<Result<Value, String>>,
    seen: Instant,
}

/// Demande confiée à un fil de travail.
pub struct Job {
    task: u64,
    conversation: String,
    origin: Origin,
    user: SessionUser,
    kind: String,
    images: usize,
    /// État de la conversation avant la demande, repris si elle échoue.
    base_len: usize,
    base_pending: Vec<String>,
    base_outcome: Option<String>,
}

#[derive(Default)]
struct Store {
    conversations: HashMap<String, Conversation>,
    tasks: HashMap<u64, Task>,
}

static STORE: Mutex<Option<Store>> = Mutex::new(None);
static NEXT_TASK: AtomicU64 = AtomicU64::new(1);
static STARTED: AtomicBool = AtomicBool::new(false);
static QUEUE: (Mutex<VecDeque<Job>>, Condvar) = (Mutex::new(VecDeque::new()), Condvar::new());
/// Dernier état reçu d'Eden Dev : solde, tarif, recharges.
static REMOTE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

fn store<T>(f: impl FnOnce(&mut Store) -> T) -> T {
    let mut guard = lock(&STORE);
    let s = guard.get_or_insert_with(Store::default);
    s.conversations.retain(|_, c| c.busy || c.seen.elapsed() < CONVERSATION_TTL);
    s.tasks.retain(|_, t| t.seen.elapsed() < TASK_TTL);
    f(s)
}

// ───────────────────────────── Réglages et état ─────────────────────────────

fn roles(conn: &Connection) -> Vec<String> {
    settings::get(conn, "shop_ai_roles").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

fn allowed(conn: &Connection, user: &SessionUser) -> bool {
    user.is_admin() || roles(conn).contains(&user.role)
}

fn device_token(conn: &Connection) -> String {
    settings::get(conn, "device_token").unwrap_or_default().trim().to_string()
}

fn linked(token: &str) -> bool {
    token.len() >= 40 && !crate::license::account().store_code.is_empty()
}

/// État pour la carte et les Paramètres. `refresh` : relit le solde chez Eden Dev (au plus toutes les 20 secondes).
pub fn status(state: &AppState, origin: &Origin, refresh: bool) -> AppResult<Value> {
    let user = state.require(origin, Access::Any)?;
    let (mut v, token) = {
        let conn = state.conn();
        let token = device_token(&conn);
        (
            json!({
                "enabled": settings::get(&conn, "shop_ai_enabled")? == "1",
                "allowed": allowed(&conn, &user),
                "roles": roles(&conn),
                "linked": linked(&token),
                "accepted_at": settings::get(&conn, "shop_ai_accepted_at")?,
                "accepted_by": settings::get(&conn, "shop_ai_accepted_by")?,
            }),
            token,
        )
    };
    let wanted = v["linked"] == true && v["allowed"] == true && (v["enabled"] == true || user.is_admin());
    if refresh && wanted {
        let fresh = lock(&REMOTE).as_ref().is_some_and(|(t, _)| t.elapsed() < Duration::from_secs(20));
        if !fresh {
            match call(&base(&token, "status")) {
                Ok(r) => *lock(&REMOTE) = Some((Instant::now(), r)),
                Err(e) => v["error"] = json!(e),
            }
        }
    }
    if let Some((_, r)) = lock(&REMOTE).as_ref() {
        let mut r = r.clone();
        if !user.is_admin() {
            // Moyens de paiement et recharges : l'affaire du propriétaire.
            if let Some(o) = r.as_object_mut() {
                for k in ["payment", "topups", "packs"] {
                    o.remove(k);
                }
            }
        }
        v["remote"] = r;
    }
    Ok(v)
}

/// Le propriétaire active l'assistant (en acceptant ses conditions), le coupe, ou choisit qui s'en sert.
pub fn configure(state: &AppState, origin: &Origin, enabled: Option<bool>, accept: bool, chosen: Option<Vec<String>>) -> AppResult<()> {
    let user = state.require(origin, Access::Admin)?;
    let conn = state.conn();
    if let Some(list) = chosen {
        if list.iter().any(|r| r != "cashier" && r != "manager") {
            return refuse("Rôle inconnu.");
        }
        settings::set(&conn, "shop_ai_roles", &list.join(","))?;
    }
    if let Some(on) = enabled {
        let before = settings::get(&conn, "shop_ai_enabled")? == "1";
        if on && !before {
            if !accept {
                return refuse("Acceptez d'abord les conditions de l'assistant.");
            }
            settings::set(&conn, "shop_ai_accepted_at", &crate::db::now())?;
            settings::set(&conn, "shop_ai_accepted_by", &user.full_name)?;
        }
        settings::set(&conn, "shop_ai_enabled", if on { "1" } else { "0" })?;
        if on != before {
            let what = if on { "Assistant boutique activé" } else { "Assistant boutique coupé" };
            audit::log(&conn, &user, what, "settings", None, "")?;
        }
    }
    Ok(())
}

/// Recharge de crédits : carte à code (`redeem`) ou paiement déclaré (`topup`), par le propriétaire.
pub fn recharge(state: &AppState, origin: &Origin, action: &str, fields: Value) -> AppResult<Value> {
    let user = state.require(origin, Access::Admin)?;
    let token = device_token(&state.conn());
    if !linked(&token) {
        return refuse(NOT_LINKED);
    }
    let mut body = base(&token, action);
    if let (Some(o), Value::Object(f)) = (body.as_object_mut(), fields) {
        o.extend(f);
    }
    let r = call(&body).map_err(AppError::Validation)?;
    *lock(&REMOTE) = None;
    let what = if action == "redeem" { "Crédits de l'assistant : carte utilisée" } else { "Crédits de l'assistant : recharge déclarée" };
    audit::log(&state.conn(), &user, what, "settings", None, format!("{} crédits", r["credits"].as_i64().unwrap_or(0)))?;
    Ok(r)
}

// ───────────────────────────── Demande ─────────────────────────────

const NOT_LINKED: &str = "Reliez d'abord la boutique à son compte (Abonnement & licence, sur l'appareil serveur).";
const NOT_ALLOWED: &str = "Le propriétaire n'a pas ouvert l'assistant à votre rôle. L'aide gratuite reste disponible.";

#[derive(Debug, Deserialize)]
pub struct ImageInput {
    pub mime: String,
    pub data: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct AskInput {
    /// Conversation à poursuivre ; vide : nouvelle conversation.
    #[serde(default)]
    pub conversation: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub text: String,
    /// Ce que montre la photo : « shelf » pour un meuble à créer (0.45), vide sinon.
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub images: Vec<ImageInput>,
    /// Écran ouvert (« Produits »).
    #[serde(default)]
    pub page: String,
    /// La personne accepte de passer au mode proposé par l'assistant.
    #[serde(default)]
    pub accept: bool,
}

pub fn ask(state: &AppState, origin: &Origin, input: AskInput) -> AppResult<Value> {
    if !STARTED.load(Ordering::Relaxed) {
        return refuse("L'assistant marche sur l'appareil serveur de la boutique.");
    }
    {
        let conn = state.conn();
        if settings::get(&conn, "shop_ai_enabled")? != "1" {
            return refuse("L'assistant n'est pas activé : le propriétaire peut l'activer dans Paramètres.");
        }
        if !linked(&device_token(&conn)) {
            return refuse(NOT_LINKED);
        }
    }
    let job = prepare(state, origin, input)?;
    let r = json!({ "task": job.task, "conversation": job.conversation });
    lock(&QUEUE.0).push_back(job);
    QUEUE.1.notify_one();
    Ok(r)
}

/// Contrôle la demande et l'ajoute à la conversation.
pub fn prepare(state: &AppState, origin: &Origin, input: AskInput) -> AppResult<Job> {
    let user = state.require(origin, Access::Any)?;
    let context = {
        let conn = state.conn();
        if !allowed(&conn, &user) {
            return refuse(NOT_ALLOWED);
        }
        context_line(&conn, &user, &input)?
    };
    let kind = if KINDS.contains(&input.kind.as_str()) { input.kind.clone() } else { "question".to_string() };
    if user.role == "cashier" && kind != "question" {
        return Err(AppError::Forbidden);
    }
    let text = input.text.trim();
    if text.is_empty() && input.images.is_empty() && !input.accept {
        return refuse("Écrivez votre demande.");
    }
    if text.chars().count() > MAX_TEXT {
        return refuse("Demande trop longue : 2 000 caractères au plus.");
    }
    if kind == "question" && !input.images.is_empty() {
        return refuse("Choisissez ce que montre la photo : des produits, une facture ou un plan.");
    }
    for i in &input.images {
        if !matches!(i.mime.as_str(), "image/jpeg" | "image/png" | "image/webp") || i.data.is_empty() || i.data.len() > MAX_IMAGE {
            return refuse("Photo refusée : JPEG, PNG ou WebP, plus légère.");
        }
    }

    store(|s| {
        // Conversation oubliée (une heure sans nouvelles, redémarrage) : une autre commence, sous un autre numéro. La carte
        // le voit et recommence à numéroter ses photos.
        let known = s.conversations.contains_key(&input.conversation);
        if input.accept && !known {
            return refuse("Cette conversation est terminée : reposez votre demande.");
        }
        let id = if known { input.conversation.clone() } else { crate::state::new_token() };
        let c = s.conversations.entry(id.clone()).or_insert_with(|| Conversation {
            user: user.id,
            messages: Vec::new(),
            pending: Vec::new(),
            outcome: None,
            images: 0,
            busy: false,
            seen: Instant::now(),
        });
        if c.user != user.id {
            return Err(AppError::Forbidden);
        }
        if c.busy {
            return refuse("L'assistant répond déjà à votre demande.");
        }
        if c.images + input.images.len() > MAX_IMAGES {
            return refuse("Six photos au plus par conversation : commencez-en une nouvelle.");
        }
        let (base_len, base_pending, base_outcome) = (c.messages.len(), c.pending.clone(), c.outcome.clone());

        // Résultats attendus par la réponse précédente, puis photos numérotées, puis la demande.
        let mut blocks: Vec<Value> = Vec::new();
        let outcome = if input.accept {
            "La personne accepte ce mode : traitez sa demande maintenant.".to_string()
        } else {
            c.outcome.take().unwrap_or_else(|| "Proposition affichée ; la personne ne l'a pas encore validée.".into())
        };
        for tool in std::mem::take(&mut c.pending) {
            blocks.push(json!({ "type": "tool_result", "tool_use_id": tool, "content": outcome.as_str() }));
        }
        for (n, i) in input.images.iter().enumerate() {
            blocks.push(json!({ "type": "text", "text": format!("Photo {} :", c.images + n + 1) }));
            blocks.push(json!({ "type": "image", "source": { "type": "base64", "media_type": i.mime, "data": i.data } }));
        }
        blocks.push(json!({ "type": "text", "text": format!("{context}\n{text}").trim() }));
        c.images += input.images.len();
        c.messages.push(json!({ "role": "user", "raw": Value::Array(blocks).to_string() }));
        c.busy = true;
        c.seen = Instant::now();

        let task = NEXT_TASK.fetch_add(1, Ordering::Relaxed);
        s.tasks.insert(task, Task { user: user.id, step: "thinking", result: None, seen: Instant::now() });
        Ok(Job {
            task,
            conversation: id,
            origin: origin.clone(),
            images: input.images.len(),
            user,
            kind,
            base_len,
            base_pending,
            base_outcome,
        })
    })
}

/// Ligne écrite par le logiciel en tête de chaque message : ni nom de boutique, ni nom de personne.
fn context_line(conn: &Connection, user: &SessionUser, input: &AskInput) -> AppResult<String> {
    let role = match user.role.as_str() {
        "admin" => "propriétaire",
        "manager" => "gestionnaire",
        _ => "caissière",
    };
    let mode = match input.kind.as_str() {
        "photo" if input.subject == "shelf" => "photo-shelf",
        "photo" => "photo",
        "invoice" => "invoice",
        "plan" => "plan",
        _ => "question",
    };
    let page: String = input.page.chars().filter(|c| !c.is_control() && *c != ']').take(40).collect();
    let lang = user.lang.clone().filter(|l| !l.is_empty()).map_or_else(|| settings::get(conn, "shop_lang"), Ok)?;
    Ok(format!(
        "[mode {mode} · rôle {role} · écran {page} · {} · boutique {} · monnaie {} · langue {}]",
        chrono::Local::now().format("%Y-%m-%d %H:%M"),
        settings::get(conn, "business_type")?,
        settings::get(conn, "currency_symbol")?,
        if lang == "en" { "en" } else { "fr" },
    ))
}

/// Où en est la demande : `working` (étape), `done` (réponse) ou `error` (message).
pub fn poll(state: &AppState, origin: &Origin, task: u64) -> AppResult<Value> {
    let user = state.require(origin, Access::Any)?;
    store(|s| match s.tasks.get(&task) {
        Some(t) if t.user == user.id => Ok(match &t.result {
            None => json!({ "state": "working", "step": t.step }),
            Some(Ok(v)) => json!({ "state": "done", "result": v }),
            Some(Err(e)) => json!({ "state": "error", "message": e }),
        }),
        _ => refuse("Demande introuvable : posez-la de nouveau."),
    })
}

/// Nouvelle conversation : l'ancienne est oubliée tout de suite.
pub fn reset(state: &AppState, origin: &Origin, conversation: &str) -> AppResult<()> {
    let user = state.require(origin, Access::Any)?;
    store(|s| {
        if s.conversations.get(conversation).is_some_and(|c| c.user == user.id && !c.busy) {
            s.conversations.remove(conversation);
        }
    });
    Ok(())
}

/// La personne a validé, ou pas gardé, la proposition : noté pour la suite de la conversation et dans le journal.
pub fn decision(state: &AppState, origin: &Origin, conversation: &str, accepted: bool, tool: &str, count: i64) -> AppResult<()> {
    let user = state.require(origin, Access::Any)?;
    let what = describe(tool, count);
    let known = store(|s| match s.conversations.get_mut(conversation) {
        Some(c) if c.user == user.id => {
            c.outcome = Some(if accepted { format!("La personne a validé : {what}.") } else { "La personne n'a pas gardé cette proposition.".into() });
            true
        }
        _ => false,
    });
    if known && accepted {
        audit::log(&state.conn(), &user, "Assistant boutique", "assistant", None, format!("Assistant ({}) : {what} validé", user.full_name))?;
    }
    Ok(())
}

/// « panier de 3 articles » : pour le journal d'activité.
fn describe(tool: &str, n: i64) -> String {
    match tool {
        "propose_cart" => format!("panier de {n} article(s)"),
        "propose_products" => format!("ajout de {n} produit(s)"),
        "propose_purchase" => format!("réception de {n} ligne(s)"),
        "propose_plan" => "plan de la boutique".into(),
        "propose_shapes" => format!("forme 3D de {n} produit(s)"),
        "propose_shelf" => format!("{n} meuble(s) d'après une photo"),
        _ => "réponse".into(),
    }
}

// ───────────────────────────── Travail de fond ─────────────────────────────

/// Démarré avec l'application sur l'appareil qui garde la base. Une copie d'AppHandle par fil, faite ici, au démarrage.
pub fn start(app: AppHandle) {
    STARTED.store(true, Ordering::Relaxed);
    for _ in 0..WORKERS {
        let app = app.clone();
        std::thread::spawn(move || loop {
            let job = next_job();
            let state = app.state::<AppState>();
            let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&state, &job, &call)));
            if done.is_err() {
                crate::journal::error("Assistant boutique : arrêt inattendu d'une demande");
                finish(&job, Err("L'assistant s'est arrêté : posez de nouveau votre demande.".into()), false);
            }
        });
    }
}

fn next_job() -> Job {
    let mut q = lock(&QUEUE.0);
    loop {
        if let Some(j) = q.pop_front() {
            return j;
        }
        q = QUEUE.1.wait(q).unwrap_or_else(|e| e.into_inner());
    }
}

/// Traite une demande et range sa réponse.
pub fn work(state: &AppState, job: &Job, send: &dyn Fn(&Value) -> Result<Value, String>) {
    match process(state, job, send) {
        Ok((v, keep)) => finish(job, Ok(v), keep),
        Err(e) => finish(job, Err(e), false),
    }
}

/// `keep` : la réponse fait partie de la conversation ; sinon, la demande en est retirée (elle pourra être reposée).
fn finish(job: &Job, result: Result<Value, String>, keep: bool) {
    store(|s| {
        if let Some(c) = s.conversations.get_mut(&job.conversation) {
            c.busy = false;
            c.seen = Instant::now();
            if !keep {
                c.messages.truncate(job.base_len);
                c.pending = job.base_pending.clone();
                c.outcome = job.base_outcome.clone();
                c.images = c.images.saturating_sub(job.images);
            }
        }
        if let Some(t) = s.tasks.get_mut(&job.task) {
            t.result = Some(result);
            t.seen = Instant::now();
        }
    });
}

fn step(job: &Job, step: &'static str) {
    store(|s| {
        if let Some(t) = s.tasks.get_mut(&job.task) {
            t.step = step;
        }
    });
}

/// Ajoute la réponse de l'IA, telle quelle ; rend les appels d'outils qui attendent un résultat.
fn push_answer(job: &Job, raw: &str) -> bool {
    let blocks: Vec<Value> = serde_json::from_str(raw).unwrap_or_default();
    if blocks.is_empty() {
        return false;
    }
    let ids: Vec<String> = blocks.iter().filter(|b| b["type"] == "tool_use").filter_map(|b| b["id"].as_str().map(String::from)).collect();
    store(|s| {
        if let Some(c) = s.conversations.get_mut(&job.conversation) {
            c.messages.push(json!({ "role": "assistant", "raw": raw }));
            c.pending = ids;
        }
    });
    true
}

fn process(state: &AppState, job: &Job, send: &dyn Fn(&Value) -> Result<Value, String>) -> Result<(Value, bool), String> {
    let mut request: Option<String> = None;
    for _ in 0..MAX_TURNS {
        // La personne est toujours connectée, avec les mêmes droits ?
        let user = state.user(&job.origin).filter(|u| u.id == job.user.id && u.role == job.user.role);
        let Some(user) = user else {
            return Err("Vous n'êtes plus connecté : reconnectez-vous et reposez votre demande.".into());
        };
        let token = device_token(&state.conn());
        let messages = store(|s| s.conversations.get(&job.conversation).map(|c| c.messages.clone())).unwrap_or_default();
        let mut body = base(&token, "ask");
        body["can"] = json!(["shelf", "parts"]);
        body["role"] = json!(user.role);
        body["conversation"] = json!(job.conversation);
        body["messages"] = Value::Array(messages);
        match &request {
            Some(id) => body["request"] = json!(id),
            None => {
                body["kind"] = json!(job.kind);
                body["images"] = json!(job.images);
            }
        }
        let v = send(&body)?;
        if let (Some(left), Some((_, r))) = (v["left"].as_i64(), lock(&REMOTE).as_mut()) {
            r["left"] = json!(left);
        }
        let raw = v["raw"].as_str().unwrap_or_default();
        match v["state"].as_str().unwrap_or_default() {
            "refused" => {
                let out = json!({ "state": "refused", "code": v["code"], "text": v["message"], "left": v["left"], "charged": 0 });
                return Ok((out, false));
            }
            "tools" => {
                request = v["request"].as_str().map(String::from);
                if request.is_none() || !push_answer(job, raw) {
                    return Err(UNEXPECTED.into());
                }
                let mut results = Vec::new();
                for c in v["calls"].as_array().cloned().unwrap_or_default() {
                    let name = c["name"].as_str().unwrap_or_default();
                    step(job, match name {
                        "read_guide" => "guide",
                        "sales_report" => "numbers",
                        _ => "search",
                    });
                    let (content, failed) = match tool(state, &job.origin, &user, name, &c["input"]) {
                        Ok(r) => (cut(&r.to_string(), MAX_RESULT), false),
                        Err(e) => (e, true),
                    };
                    results.push(json!({ "type": "tool_result", "tool_use_id": c["id"], "content": content, "is_error": failed }));
                }
                store(|s| {
                    if let Some(c) = s.conversations.get_mut(&job.conversation) {
                        c.pending.clear();
                        c.messages.push(json!({ "role": "user", "raw": Value::Array(results).to_string() }));
                    }
                });
                step(job, "thinking");
            }
            end @ ("done" | "free") => {
                let keep = push_answer(job, raw);
                let p = &v["proposal"];
                if let Some(name) = p["name"].as_str() {
                    let count = |k: &str| p["input"][k].as_array().map(|a| a.len());
                    let items = if name == "propose_shelf" { 1 } else { count("lines").or_else(|| count("products")).unwrap_or(0) };
                    let what = describe(name, items as i64);
                    audit::log(&state.conn(), &user, "Assistant boutique", "assistant", None, format!("Assistant ({}) : {what} proposé", user.full_name))
                        .map_err(|e| e.to_string())?;
                }
                let out = json!({
                    "state": end, "kind": job.kind, "conversation": job.conversation, "text": v["text"], "proposal": v["proposal"],
                    "mode": v["mode"], "charged": v["charged"], "left": v["left"], "kept": keep,
                });
                return Ok((out, keep));
            }
            _ => return Err(UNEXPECTED.into()),
        }
    }
    Err("Demande trop longue pour l'assistant : posez-la en plusieurs fois.".into())
}

const UNEXPECTED: &str = "Réponse inattendue d'Eden Dev.";

fn cut(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{} … (suite coupée)", &s[..end])
}

fn base(device: &str, action: &str) -> Value {
    json!({ "pc_id": crate::license::pc_id(), "device_token": device, "action": action })
}

fn call(body: &Value) -> Result<Value, String> {
    let url = format!("{}/functions/v1/gm-ai", crate::license::supabase_url().trim_end_matches('/'));
    let wait = if body["action"] == "ask" { 150 } else { 20 };
    let res = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(wait))
        .build()
        .post(&url)
        .set("apikey", crate::license::SUPABASE_KEY)
        .set("Content-Type", "application/json")
        .send_json(body);
    let v: Value = match res {
        Ok(r) => r.into_json().map_err(|_| UNEXPECTED.to_string())?,
        Err(ureq::Error::Status(..)) => return Err("L'assistant est momentanément indisponible : réessayez plus tard. L'aide gratuite reste disponible.".into()),
        Err(_) => return Err("L'assistant a besoin d'Internet sur l'appareil serveur. L'aide gratuite marche sans Internet.".into()),
    };
    match v["status"].as_str() {
        Some("ok") => Ok(v),
        _ => Err(v["message"].as_str().unwrap_or(UNEXPECTED).to_string()),
    }
}

// ───────────────────────────── Lectures demandées par l'IA ─────────────────────────────

/// Exécute une lecture avec les droits de la personne (revérifiés ici : l'IA n'est pas crue sur parole).
fn tool(state: &AppState, origin: &Origin, user: &SessionUser, name: &str, a: &Value) -> Result<Value, String> {
    let access = match name {
        "search_products" | "read_guide" => Access::Any,
        "list_categories" | "stock_alerts" => Access::Manager,
        "sales_report" => Access::Admin,
        _ => return Err("Outil inconnu.".into()),
    };
    state.require(origin, access).map_err(|e| e.to_string())?;
    if name == "read_guide" {
        let conn = state.conn();
        let lang = user.lang.clone().filter(|l| !l.is_empty()).unwrap_or_else(|| settings::get(&conn, "shop_lang").unwrap_or_default());
        return Ok(json!({ "sections": guide(a["topic"].as_str().unwrap_or_default(), &lang, 3) }));
    }
    let conn = state.conn();
    match name {
        "search_products" => search_products(&conn, user, a),
        "list_categories" => {
            let list = catalog::list_categories(&conn).map_err(|e| e.to_string())?;
            Ok(json!({ "categories": list.iter().filter(|c| c.active).take(300).map(|c| c.path.as_str()).collect::<Vec<_>>() }))
        }
        "stock_alerts" => crate::assistant::run(&conn, "get_stock_alerts", &json!({})),
        _ => {
            let args = json!({ "period": "custom", "from": a["from"], "to": a["to"] });
            let report = match a["report"].as_str() {
                Some("top_products") => "get_top_products",
                Some("cash") => "get_cash_status",
                _ => "get_sales_summary",
            };
            crate::assistant::run(&conn, report, &args)
        }
    }
}

/// Plusieurs recherches à la fois. Le prix d'achat n'est donné qu'à un gestionnaire ou au propriétaire.
fn search_products(conn: &Connection, user: &SessionUser, a: &Value) -> Result<Value, String> {
    let money = crate::assistant::Money::of(conn);
    let mut out = Vec::new();
    for q in a["queries"].as_array().cloned().unwrap_or_default().iter().filter_map(Value::as_str).take(15) {
        let text: String = q.trim().chars().take(80).collect();
        if text.is_empty() {
            continue;
        }
        let f = catalog::ProductFilter { search: Some(text.clone()), limit: Some(7), ..Default::default() };
        let found = catalog::list_products(conn, &f).map_err(|e| e.to_string())?;
        let more = found.len() > 6;
        let products: Vec<Value> = found
            .iter()
            .take(6)
            .map(|p| {
                let mut o = json!({ "id": p.id, "name": p.name, "unit": p.unit, "price": money.v(&json!(p.sale_price)) });
                if p.track_stock {
                    o["stock"] = json!(p.stock);
                }
                if user.is_manager() && p.purchase_price > 0 {
                    o["purchase_price"] = money.v(&json!(p.purchase_price));
                }
                for (k, v) in [("category", &p.category_name), ("place", &p.location_label), ("brand", &p.brand)] {
                    if let Some(v) = v.as_deref().filter(|v| !v.is_empty()) {
                        o[k] = json!(v);
                    }
                }
                if !p.packagings.is_empty() {
                    o["packagings"] = json!(p
                        .packagings
                        .iter()
                        .map(|k| json!({ "id": k.id, "name": k.name, "contains": k.quantity, "price": money.v(&json!(k.sale_price)) }))
                        .collect::<Vec<_>>());
                }
                if !p.variants.is_empty() {
                    o["note"] = json!("couleur ou taille à choisir à la caisse");
                }
                o
            })
            .collect();
        out.push(json!({ "query": text, "products": products, "more": more }));
    }
    Ok(json!({ "results": out }))
}

// ───────────────────────────── Aide gratuite : recherche dans le mode d'emploi ─────────────────────────────

const GUIDE_FR: [&str; 12] = [
    include_str!("../../docs/assistant/fr.md"),
    include_str!("../../docs/manuel/fr/01-bienvenue.md"),
    include_str!("../../docs/manuel/fr/02-installer.md"),
    include_str!("../../docs/manuel/fr/03-demarrage.md"),
    include_str!("../../docs/manuel/fr/04-installation-boutique.md"),
    include_str!("../../docs/manuel/fr/05-telephone-serveur-tv.md"),
    include_str!("../../docs/manuel/fr/06-vendre.md"),
    include_str!("../../docs/manuel/fr/07-produits-stock.md"),
    include_str!("../../docs/manuel/fr/08-clients.md"),
    include_str!("../../docs/manuel/fr/08-depenses-fournisseurs-benefice.md"),
    include_str!("../../docs/manuel/fr/09-proprietaire-abonnement.md"),
    include_str!("../../docs/manuel/fr/10-securite-aide.md"),
];
const GUIDE_EN: [&str; 12] = [
    include_str!("../../docs/assistant/en.md"),
    include_str!("../../docs/manuel/en/01-welcome.md"),
    include_str!("../../docs/manuel/en/02-install.md"),
    include_str!("../../docs/manuel/en/03-first-start.md"),
    include_str!("../../docs/manuel/en/04-shop-setup.md"),
    include_str!("../../docs/manuel/en/05-phone-server-tv.md"),
    include_str!("../../docs/manuel/en/06-selling.md"),
    include_str!("../../docs/manuel/en/07-products-stock.md"),
    include_str!("../../docs/manuel/en/08-customers.md"),
    include_str!("../../docs/manuel/en/08-expenses-suppliers-profit.md"),
    include_str!("../../docs/manuel/en/09-owner-subscription.md"),
    include_str!("../../docs/manuel/en/10-security-help.md"),
];
/// Mots sans intérêt pour la recherche (français et anglais).
const STOP: &str = " comment faire fait pour dans avec sans une des les que qui quoi est sont mon mes ton ses son sur par pas plus veux veut peux peut puis quand cette aide how the and for with can what you your this that where from does ";
/// Mots courants des boutiques, ramenés à ceux du mode d'emploi (5 premières lettres).
const SAME: [(&str, &str); 12] = [
    ("rabai", "remis"), ("reduc", "remis"), ("recu", "ticke"), ("rembo", "retou"), ("rendr", "retou"), ("passe", "pin"),
    ("mdp", "pin"), ("perim", "perem"), ("vendr", "vente"), ("scann", "scan"), ("doudo", "douch"), ("empla", "local"),
];

/// Lettres et chiffres sans accent, en minuscules ; les 5 premières lettres suffisent (« encaisser », « encaissement »).
fn stems(text: &str) -> Vec<String> {
    let plain: String = text
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' => 'i',
            'ô' | 'ö' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c if c.is_ascii_alphanumeric() => c,
            _ => ' ',
        })
        .collect();
    plain
        .split_whitespace()
        .filter(|w| w.len() > 2 || (w.len() == 2 && w.starts_with('f') && w.ends_with(|c: char| c.is_ascii_digit())))
        .filter(|w| !STOP.contains(&format!(" {w} ")))
        .map(|w| {
            let s: String = w.chars().take(5).collect();
            SAME.iter().find(|(a, _)| *a == s).map(|(_, b)| b.to_string()).unwrap_or(s)
        })
        .collect()
}

/// Sections du mode d'emploi les plus proches de la question : `{chapter, title, text}`.
pub fn guide(query: &str, lang: &str, n: usize) -> Vec<Value> {
    struct Section {
        chapter: &'static str,
        title: &'static str,
        text: String,
        in_title: Vec<String>,
        in_text: Vec<String>,
    }
    let mut list: Vec<Section> = Vec::new();
    for doc in if lang == "en" { GUIDE_EN } else { GUIDE_FR } {
        let mut chapter = "";
        for line in doc.lines() {
            if let Some(t) = line.strip_prefix("# ") {
                chapter = t.trim();
                list.push(Section { chapter, title: chapter, text: String::new(), in_title: vec![], in_text: vec![] });
            } else if let Some(t) = line.strip_prefix("## ") {
                list.push(Section { chapter, title: t.trim(), text: String::new(), in_title: vec![], in_text: vec![] });
            } else if let Some(s) = list.last_mut() {
                let t = line.trim_start();
                if !t.starts_with("![") && !t.starts_with('<') {
                    s.text.push_str(line);
                    s.text.push('\n');
                }
            }
        }
    }
    list.retain(|s| !s.text.trim().is_empty());
    for s in &mut list {
        s.in_title = stems(s.title);
        s.in_text = stems(&s.text);
    }
    let mut words = stems(query);
    words.sort();
    words.dedup();
    let total = list.len() as f64;
    let mut scores = vec![0.0f64; list.len()];
    for w in &words {
        let found = list.iter().filter(|s| s.in_title.contains(w) || s.in_text.contains(w)).count();
        if found == 0 {
            continue;
        }
        // Un mot rare compte plus qu'un mot présent partout ; un mot du titre, bien plus qu'un mot du texte.
        let weight = 1.0 + (total / found as f64).ln();
        for (score, s) in scores.iter_mut().zip(&list) {
            let times = s.in_text.iter().filter(|x| *x == w).count().min(3) as f64;
            *score += weight * (if s.in_title.contains(w) { 4.0 } else { 0.0 } + times / 1.5);
        }
    }
    let mut best: Vec<(f64, &Section)> = scores
        .iter()
        .zip(&list)
        .filter(|(s, _)| **s > 0.0)
        .map(|(s, x)| (s / (1.0 + x.text.len() as f64 / 6000.0), x))
        .collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0));
    let top = best.first().map_or(0.0, |b| b.0);
    best.iter()
        .take(n)
        .filter(|(s, _)| *s >= top * 0.35)
        .map(|(_, s)| json!({ "chapter": s.chapter, "title": s.title, "text": cut(s.text.trim(), 3500) }))
        .collect()
}

// En fin de fichier : scripts/i18n_messages.py s'arrête au premier « cfg(test) ».
#[cfg(test)]
impl Job {
    pub fn task(&self) -> u64 {
        self.task
    }
}
