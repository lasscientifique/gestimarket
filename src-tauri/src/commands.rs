//! Commandes Tauri. Presque toutes les opérations passent par la commande unique `rpc`
//! (voir `rpc.rs`), partagée avec le serveur réseau. Les autres commandes concernent
//! uniquement ce PC : fichiers locaux, configuration réseau, fenêtre de l'écran client.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindowBuilder};

use crate::error::{invalid, AppError, AppResult};
use crate::network::{self, NetworkConfig, NetworkState};
use crate::state::{AppState, Origin};

fn internal(e: impl std::fmt::Display) -> AppError {
    AppError::Internal(e.to_string())
}

/// Toutes les opérations métier (connexion, ventes, stock…).
#[tauri::command]
pub async fn rpc(state: State<'_, AppState>, cmd: String, args: Option<Value>) -> AppResult<Value> {
    crate::rpc::dispatch(&state, &Origin::Local, &cmd, args.unwrap_or(Value::Null))
}

// ───────────────────────────── Fichiers locaux ─────────────────────────────
// Les chemins proviennent toujours des boîtes de dialogue du système (choix de l'utilisateur).

/// Contact Eden Dev (Paramètres → Développeur Eden Dev) : ouvre la messagerie, WhatsApp ou l'appel
/// avec le programme par défaut de ce PC. Seules ces adresses fixes peuvent être ouvertes
/// (« releases » : page de téléchargement de la dernière version de GestiMarket ; « whatsapp_gm » : conversation
/// WhatsApp avec le numéro d'envoi des codes donné par Eden Dev, message « GestiMarket » prêt à envoyer).
#[tauri::command]
pub async fn open_contact(app: AppHandle, kind: String, number: Option<String>) -> AppResult<()> {
    let url: String = match kind.as_str() {
        "email" => "mailto:edendev.gestimarket@gmail.com".into(),
        "whatsapp" => "https://wa.me/22397126202".into(),
        "phone" => "tel:+22397126202".into(),
        "releases" => "https://github.com/lasscientifique/gestimarket/releases/latest".into(),
        // Site d'Eden Dev et sa page de téléchargement (version Windows, liens de l'application mobile).
        "site" => "https://gestimarket.shop".into(),
        "windows" => "https://gestimarket.shop/telecharger/".into(),
        // Chaîne YouTube d'Eden Dev : présentation, démonstrations et vidéos d'aide.
        "youtube" => "https://www.youtube.com/@Gestimarket".into(),
        // Mode d'emploi de l'assistant IA (Paramètres → Réseau & mobile).
        "assistant_help" => "https://gestimarket.shop/assistant-ia/".into(),
        // Téléphone Android (Paramètres → Mise à jour) : l'APK de la version annoncée, ouvert dans le navigateur
        // (nom fixe dans chaque version depuis la 0.37).
        "apk" => {
            let version = number.unwrap_or_default();
            if !apk_version_ok(&version) {
                return invalid("Version inconnue : vérifiez d'abord les mises à jour.");
            }
            crate::appmobile::internet_url(&version)
        }
        // Partager un message sur WhatsApp (lien de l'application Android, vidéo de présentation) : la boutique
        // choisit elle-même le contact. Texte court, sans caractère de contrôle.
        "whatsapp_share" => {
            let text = number.unwrap_or_default();
            whatsapp_text_ok(&text)?;
            format!("https://wa.me/?text={}", percent_encode(&text))
        }
        // Le même APK servi par le poste serveur, sur le Wi-Fi de la boutique (sans données mobiles).
        "apk_lan" => {
            let url = number.unwrap_or_default();
            if !apk_lan_url_ok(&url) {
                return invalid("Adresse du poste serveur inattendue.");
            }
            url
        }
        // Commande prête (0.40), ticket, rappel de dette et bilan du soir (0.46) : message prérempli au client, « numéro|texte » ; la boutique l'envoie elle-même.
        "whatsapp_to" => {
            let raw = number.unwrap_or_default();
            let (to, text) = raw.split_once('|').unwrap_or(("", ""));
            let digits: String = to.chars().filter(char::is_ascii_digit).collect();
            if !(8..=15).contains(&digits.len()) {
                return invalid("Numéro WhatsApp du client invalide.");
            }
            whatsapp_text_ok(text)?;
            format!("https://wa.me/{digits}?text={}", percent_encode(text))
        }
        "whatsapp_gm" => {
            let digits: String = number.unwrap_or_default().chars().filter(char::is_ascii_digit).collect();
            if !(8..=15).contains(&digits.len()) {
                return invalid("Numéro WhatsApp de GestiMarket inconnu : réessayez avec Internet.");
            }
            format!("https://wa.me/{digits}?text=GestiMarket")
        }
        // Paiement direct (0.34) : page sécurisée de CinetPay rendue par Eden Dev (domaine de CinetPay seulement).
        "cinetpay" => {
            let url = number.unwrap_or_default();
            if !crate::account::cinetpay_url_ok(&url) {
                return invalid("Adresse de paiement inattendue : paiement annulé.");
            }
            url
        }
        // Sugu Eden : la page de la boutique, remise par Eden Dev à la publication (https://…/#/b/<boutique>).
        "sugu" => {
            let url = number.unwrap_or_default();
            if !sugu_url_ok(&url) {
                return invalid("La boutique n'est pas encore sur Sugu Eden.");
            }
            url
        }
        _ => return invalid("Contact inconnu."),
    };
    open_url(&app, &url)
}

/// Adresse d'une page de boutique Sugu Eden : https, sans espace ni guillemet, avec « /#/b/ ».
fn sugu_url_ok(url: &str) -> bool {
    url.starts_with("https://")
        && url.len() < 300
        && url.contains("/#/b/")
        && url.chars().all(|c| c.is_ascii_alphanumeric() || "-._~:/#?=&%".contains(c))
}

/// Numéro de version « 0.28.0 » (chiffres et points seulement) : l'adresse de l'APK ne peut rien contenir d'autre.
fn apk_version_ok(v: &str) -> bool {
    crate::appmobile::version_ok(v)
}

/// Texte d'adresse (paramètre « text » de wa.me) : tout sauf lettres, chiffres et « -._~ » est encodé.
/// Message WhatsApp : ni vide ni caractère de contrôle, et assez court pour que le système ouvre l'adresse entière
/// (Windows refuse une adresse de plus de 2 083 caractères ; l'écran raccourcit déjà un long ticket).
fn whatsapp_text_ok(text: &str) -> AppResult<()> {
    if text.trim().is_empty() || text.chars().count() > 3000 || text.chars().any(|c| c.is_control() && c != '\n') {
        return invalid("Message à partager invalide.");
    }
    if cfg!(windows) && percent_encode(text).len() > 2000 {
        return invalid("Message trop long pour être ouvert dans WhatsApp depuis ce PC : raccourcissez-le.");
    }
    Ok(())
}

fn percent_encode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// APK du poste serveur : http://<adresse privée>:<port>/app/android, rien d'autre.
fn apk_lan_url_ok(url: &str) -> bool {
    let Some(host_port) = url.strip_prefix("http://").and_then(|r| r.strip_suffix("/app/android")) else { return false };
    let Some((host, port)) = host_port.rsplit_once(':') else { return false };
    let private = host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_private());
    private && !port.is_empty() && port.len() <= 5 && port.chars().all(|c| c.is_ascii_digit())
}

/// Téléphone et tablette : WhatsApp, la messagerie ou le téléphone, ouverts par le système.
#[cfg(mobile)]
fn open_url(app: &AppHandle, url: &str) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| AppError::Validation(format!("Impossible d'ouvrir le lien : {e}")))
}

/// PC : programme par défaut du système.
#[cfg(desktop)]
fn open_url(_app: &AppHandle, url: &str) -> AppResult<()> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // « start » de cmd couperait l'adresse au « & » (page de paiement avec des paramètres) : le programme du
        // système pour les adresses Internet la reçoit alors entière.
        let mut c = if url.contains('&') {
            let mut c = std::process::Command::new("rundll32.exe");
            c.args(["url.dll,FileProtocolHandler", url]);
            c
        } else {
            let mut c = std::process::Command::new("cmd");
            c.args(["/C", "start", "", url]);
            c
        };
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    cmd.spawn().map_err(|e| AppError::Validation(format!("Impossible d'ouvrir le lien : {e}")))?;
    Ok(())
}

/// Journal de ce PC (Paramètres → Développeur Eden Dev) : dernières lignes, à copier dans un message.
#[tauri::command]
pub async fn journal_text() -> AppResult<String> {
    Ok(crate::journal::tail(300))
}

/// Enregistre le journal (14 derniers jours et description du poste) dans Documents\GestiMarket,
/// puis montre le fichier dans l'explorateur, prêt à être glissé dans WhatsApp ou un e-mail.
#[tauri::command]
pub async fn journal_export(app: AppHandle) -> AppResult<String> {
    if cfg!(mobile) {
        return invalid("Sur téléphone ou tablette, copiez le journal et collez-le dans WhatsApp.");
    }
    let docs = app.path().document_dir().or_else(|_| app.path().home_dir().map(|h| h.join("Documents"))).map_err(internal)?;
    let dir = docs.join("GestiMarket");
    std::fs::create_dir_all(&dir)?;
    let now = chrono::Local::now();
    let path = dir.join(format!("journal-gestimarket-{}.txt", now.format("%Y-%m-%d-%Hh%M")));
    let config = app.try_state::<NetworkState>().map(|n| n.get()).unwrap_or_default();
    let text = format!(
        "GestiMarket {}\nPC : {} ({} {})\nPoste : {} — mode {} (port {})\nJournal enregistré le {}\n\n{}\n",
        env!("CARGO_PKG_VERSION"),
        network::hostname(),
        std::env::consts::OS,
        std::env::consts::ARCH,
        config.poste_name,
        config.mode,
        config.port,
        now.format("%d/%m/%Y à %H:%M"),
        crate::journal::tail(5000),
    );
    std::fs::write(&path, text)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
    }
    Ok(path.display().to_string())
}

// ───────────────────────────── Imprimante à tickets de ce poste ─────────────────────────────

fn printer_path(app: &AppHandle) -> AppResult<std::path::PathBuf> {
    let dir = app.path().app_data_dir().map_err(internal)?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join("imprimante.json"))
}

#[tauri::command]
pub async fn printer_list() -> AppResult<Vec<String>> {
    Ok(tauri::async_runtime::spawn_blocking(crate::printer::list).await.unwrap_or_default())
}

#[tauri::command]
pub async fn printer_get_config(app: AppHandle) -> AppResult<crate::printer::PrinterConfig> {
    Ok(crate::printer::load(&printer_path(&app)?))
}

#[tauri::command]
pub async fn printer_save_config(app: AppHandle, config: crate::printer::PrinterConfig) -> AppResult<()> {
    crate::printer::save(&printer_path(&app)?, &config)?;
    Ok(())
}

/// Envoie un ticket déjà préparé (ESC/POS, en base64) à l'imprimante de ce poste.
#[tauri::command]
pub async fn printer_send(app: AppHandle, data: String) -> AppResult<()> {
    use base64::Engine;
    let config = crate::printer::load(&printer_path(&app)?);
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| AppError::Validation("Ticket à imprimer invalide.".into()))?;
    tauri::async_runtime::spawn_blocking(move || crate::printer::send(&config.printer, &bytes))
        .await
        .map_err(internal)?
        .map_err(AppError::Validation)
}

/// Écrit un fichier texte (export CSV) sur ce PC.
#[tauri::command]
pub async fn save_text_file(path: String, contents: String) -> AppResult<()> {
    if path.trim().is_empty() {
        return invalid("Chemin invalide.");
    }
    std::fs::write(&path, contents)?;
    Ok(())
}

/// Écrit un fichier binaire (photo PNG ou PDF du plan), reçu en base64.
#[tauri::command]
pub async fn save_binary_file(path: String, base64: String) -> AppResult<()> {
    use base64::Engine;
    if path.trim().is_empty() {
        return invalid("Chemin invalide.");
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64.trim()).map_err(internal)?;
    std::fs::write(&path, bytes)?;
    Ok(())
}

/// Lit un fichier texte choisi par l'utilisateur (import CSV).
#[tauri::command]
pub async fn read_text_file(path: String) -> AppResult<String> {
    let bytes = std::fs::read(&path)?;
    if bytes.len() > 20 * 1024 * 1024 {
        return invalid("Fichier trop volumineux (20 Mo maximum).");
    }
    // Excel enregistre souvent en Windows-1252 : conversion si ce n'est pas de l'UTF-8 valide.
    Ok(match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => e.into_bytes().iter().map(|&b| cp1252(b)).collect(),
    })
}

fn cp1252(b: u8) -> char {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’',
        '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
    ];
    match b {
        0x80..=0x9f => HIGH[(b - 0x80) as usize],
        _ => b as char,
    }
}

// ───────────────────────────── Multi-postes ─────────────────────────────

#[derive(Serialize)]
pub struct NetworkInfo {
    pub config: NetworkConfig,
    pub local_ips: Vec<String>,
    /// Nom de ce PC (affiché dans la liste des postes connectés).
    pub hostname: String,
    pub os: String,
}

#[tauri::command]
pub async fn get_network_config(net: State<'_, NetworkState>) -> AppResult<NetworkInfo> {
    Ok(NetworkInfo { config: net.get(), local_ips: network::local_ips(), hostname: network::hostname(), os: std::env::consts::OS.into() })
}

/// Modifie le mode réseau de ce poste (serveur, client, poste unique), depuis n'importe quel poste.
/// Sur un poste qui détient la base (serveur ou poste unique) : administrateur connecté,
/// ou confirmation par le code PIN d'un gestionnaire / de l'administrateur.
/// Libre pour un poste client (aucune donnée locale) ou une installation pas encore configurée.
#[tauri::command]
pub async fn save_network_config(
    app: AppHandle,
    state: State<'_, AppState>,
    net: State<'_, NetworkState>,
    config: NetworkConfig,
    pin: Option<String>,
) -> AppResult<()> {
    let current = net.get();
    // iPhone et iPad : jamais serveur (iOS arrête les applications en arrière-plan). Android : oui, avec un
    // service permanent (notification « serveur de la boutique actif »), voir scripts/mobile/android-init.sh.
    if config.mode == "server" && cfg!(target_os = "ios") {
        return invalid("Un iPhone ou un iPad ne peut pas être poste serveur : choisissez « Poste client » ou « Poste unique ».");
    }
    if config.mode == "server" && current.mode != "server" && !crate::license::allows("server") {
        return invalid("Le mode serveur (autres PC, téléphones, tablettes) est inclus à partir de la formule PRO : voir « Abonnement & licence ».");
    }
    let fresh = crate::services::auth::needs_setup(&state.conn())?;
    if current.mode != "client" && !fresh {
        let is_admin = state.user(&Origin::Local).map(|u| u.is_admin()).unwrap_or(false);
        if !is_admin {
            let Some(pin) = pin.filter(|p| !p.trim().is_empty()) else {
                return invalid("Code PIN d'un gestionnaire ou de l'administrateur requis pour modifier le réseau de ce poste.");
            };
            crate::rpc::dispatch(
                &state,
                &Origin::Local,
                "verify_pin",
                serde_json::json!({ "pin": pin, "level": "manager", "action": "Configuration réseau du poste" }),
            )?;
        }
    }
    let port = config.port;
    let server = config.mode == "server";
    net.save(config)?;
    // Téléphone Android : le serveur démarre ou s'arrête tout de suite (l'application n'est pas relancée).
    if cfg!(target_os = "android") {
        if server {
            network::start_server(app, port);
        } else {
            network::stop_server();
        }
    }
    Ok(())
}

/// Aide hors ligne de ce poste : fichiers présents et téléchargement en cours.
#[tauri::command]
pub async fn help_offline_status(state: State<'_, AppState>) -> AppResult<serde_json::Value> {
    Ok(crate::aide::status(&crate::aide::dir_of(&state.db_path)))
}

/// Télécharge les vidéos d'aide et le manuel (en arrière-plan) pour les lire sans Internet.
#[tauri::command]
pub async fn help_offline_download(state: State<'_, AppState>, names: Vec<String>) -> AppResult<()> {
    crate::aide::start_download(crate::aide::dir_of(&state.db_path), names).map_err(AppError::Validation)
}

/// Ouvre un fichier d'aide (manuel PDF) : celui de ce poste s'il est téléchargé, sinon l'adresse en ligne.
#[tauri::command]
pub async fn open_help(app: AppHandle, state: State<'_, AppState>, name: String) -> AppResult<()> {
    if !crate::aide::valid_name(&name) {
        return invalid("Fichier d'aide inconnu.");
    }
    let path = crate::aide::dir_of(&state.db_path).join(&name);
    if path.exists() {
        #[cfg(mobile)]
        {
            use tauri_plugin_opener::OpenerExt;
            return app
                .opener()
                .open_path(path.to_string_lossy(), None::<&str>)
                .map_err(|e| AppError::Validation(format!("Impossible d'ouvrir le lien : {e}")));
        }
        #[cfg(desktop)]
        return open_url(&app, &path.to_string_lossy());
    }
    open_url(&app, &format!("{}/{name}", crate::aide::HELP_RELEASE))
}

/// Poste client relié par le code du commerce : trouve le poste serveur (réseau de la boutique d'abord, sinon
/// son adresse Internet), sans rien enregistrer.
#[tauri::command]
pub async fn find_shop(code: String) -> AppResult<serde_json::Value> {
    let found = tauri::async_runtime::spawn_blocking(move || network::locate(&code, "")).await.map_err(internal)?.map_err(AppError::Validation)?;
    Ok(serde_json::json!({ "url": found.url, "shop_name": found.shop_name, "internet": found.internet }))
}

/// Démarrage d'un poste client relié par le code du commerce : le chemin vers le poste serveur (réseau de la
/// boutique, sinon Internet), enregistré s'il a changé. Sans code : l'adresse enregistrée, telle quelle.
#[tauri::command]
pub async fn locate_server(net: State<'_, NetworkState>) -> AppResult<serde_json::Value> {
    let config = net.get();
    if config.mode != "client" || config.shop_code.trim().is_empty() {
        return Ok(serde_json::json!({ "url": config.server_url, "internet": false, "changed": false }));
    }
    let (code, current) = (config.shop_code.clone(), config.server_url.clone());
    let found = tauri::async_runtime::spawn_blocking(move || network::locate(&code, &current)).await.map_err(internal)?.map_err(AppError::Validation)?;
    let changed = found.url != config.server_url;
    if changed {
        net.save(NetworkConfig { server_url: found.url.clone(), ..config })?;
    }
    Ok(serde_json::json!({ "url": found.url, "internet": found.internet, "changed": changed }))
}

/// Boutiques GestiMarket trouvées sur le Wi-Fi ou le partage de connexion de cet appareil.
#[tauri::command]
pub async fn discover_servers() -> AppResult<Vec<serde_json::Value>> {
    tauri::async_runtime::spawn_blocking(network::discover).await.map_err(internal)
}

/// Espace propriétaire (compte Eden Dev sur ce téléphone) : boutiques, état de leur PC serveur, paiements.
/// Commande locale seulement : jamais accessible depuis le réseau (la session reste sur cet appareil).
#[tauri::command]
pub async fn owner(state: State<'_, AppState>, action: String, args: Option<serde_json::Value>) -> AppResult<serde_json::Value> {
    let dir = state.db_path.parent().map(std::path::Path::to_path_buf).unwrap_or_default();
    let a = args.unwrap_or(serde_json::Value::Null);
    let name = action.clone();
    let result = tauri::async_runtime::spawn_blocking(move || crate::account::owner_action(&dir, &action, &a)).await.map_err(internal)?;
    if let Ok(v) = &result {
        crate::account::after_owner_action(&state.conn(), &name, v);
    }
    result.map_err(AppError::Validation)
}

// ───────────────────────────── Restauration des sauvegardes ─────────────────────────────
// Commandes de cet appareil seulement (jamais servies au réseau), voir local.rs. Commandes asynchrones :
// elles tournent hors du fil de l'interface (pas de copie de l'AppHandle vers un autre fil, voir network.rs).

/// Ce que contient une sauvegarde (avant de la restaurer), ou le mot de passe qu'il faut.
#[tauri::command]
pub async fn backup_inspect(state: State<'_, AppState>, path: String, password: Option<String>) -> AppResult<Value> {
    crate::local::call(&state, &Origin::Local, "backup_inspect", serde_json::json!({ "path": path, "password": password }))
}

/// Remplace la base de cette boutique par une sauvegarde (appareil neuf, ou administrateur et son code PIN).
#[tauri::command]
pub async fn backup_restore(state: State<'_, AppState>, path: String, password: Option<String>, pin: Option<String>) -> AppResult<Value> {
    crate::local::call(&state, &Origin::Local, "backup_restore", serde_json::json!({ "path": path, "password": password, "pin": pin }))
}

/// Copies de sauvegarde gardées sur cet appareil.
#[tauri::command]
pub async fn backup_list(state: State<'_, AppState>) -> AppResult<Value> {
    crate::local::call(&state, &Origin::Local, "backup_list", Value::Null)
}

/// Relance l'application (nouveau mode réseau). Sur téléphone et tablette, l'interface se recharge elle-même :
/// rien à relancer côté Rust (pas de serveur sur mobile).
#[tauri::command]
pub async fn restart_app(app: AppHandle) {
    #[cfg(desktop)]
    app.restart();
    #[cfg(mobile)]
    let _ = app;
}

// ───────────────────────────── Écran client ─────────────────────────────

#[derive(Serialize)]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

#[cfg(desktop)]
#[tauri::command]
pub async fn list_monitors(app: AppHandle) -> AppResult<Vec<MonitorInfo>> {
    let primary = app.primary_monitor().map_err(internal)?.and_then(|m| m.name().cloned());
    Ok(app
        .available_monitors()
        .map_err(internal)?
        .iter()
        .enumerate()
        .map(|(index, m)| MonitorInfo {
            index,
            name: m.name().cloned().unwrap_or_else(|| format!("Écran {}", index + 1)),
            width: m.size().width,
            height: m.size().height,
            primary: m.name().cloned() == primary,
        })
        .collect())
}

/// Ouvre (ou ferme) la fenêtre « écran client » sur le 2ᵉ moniteur, en plein écran.
#[cfg(desktop)]
#[tauri::command]
pub async fn toggle_customer_display(app: AppHandle, monitor: Option<usize>, poste: String) -> AppResult<bool> {
    if let Some(w) = app.get_webview_window("display") {
        w.close().map_err(internal)?;
        return Ok(false);
    }
    if !crate::license::allows("customer_display") {
        return invalid("L'écran client est inclus à partir de la formule PRO : voir « Abonnement & licence ».");
    }
    let monitors = app.available_monitors().map_err(internal)?;
    let primary = app.primary_monitor().map_err(internal)?.and_then(|m| m.name().cloned());
    let target = match monitor {
        Some(i) => monitors.get(i).cloned(),
        None => monitors.iter().find(|m| m.name().cloned() != primary).cloned(),
    };
    let script = format!(
        "window.__GM_DISPLAY_POSTE__ = {}; if (!location.hash.startsWith('#/display')) location.hash = '#/display';",
        serde_json::to_string(&poste).unwrap_or_else(|_| "\"\"".into())
    );
    let mut builder = WebviewWindowBuilder::new(&app, "display", WebviewUrl::App("index.html".into()))
        .title("Écran client")
        .initialization_script(&script)
        .inner_size(1024.0, 640.0);
    if let Some(d) = webview_dir(&app) {
        builder = builder.data_directory(d);
    }
    if let Some(m) = &target {
        let scale = m.scale_factor();
        builder = builder.position(m.position().x as f64 / scale, m.position().y as f64 / scale).fullscreen(true);
    }
    builder.build().map_err(internal)?;
    Ok(true)
}

/// Téléphone et tablette : pas de 2ᵉ écran. L'écran client s'ouvre sur un autre appareil, par son lien.
#[cfg(mobile)]
#[tauri::command]
pub async fn list_monitors() -> AppResult<Vec<MonitorInfo>> {
    Ok(Vec::new())
}

#[cfg(mobile)]
#[tauri::command]
pub async fn toggle_customer_display(monitor: Option<usize>, poste: String) -> AppResult<bool> {
    let _ = (monitor, poste);
    invalid("Sur téléphone ou tablette, ouvrez l'écran client sur un autre appareil avec le lien affiché.")
}

// ───────────────────────────── Plusieurs boutiques ─────────────────────────────

/// Données de navigateur propres à la boutique (stockage local, session). `None` pour la boutique 1,
/// qui garde le dossier par défaut (installations existantes inchangées).
pub fn webview_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    let slot = app.try_state::<crate::boutique::Current>().map(|c| c.slot).unwrap_or(1);
    if slot <= 1 {
        return None;
    }
    app.path().app_local_data_dir().ok().map(|d| d.join("boutiques").join(slot.to_string()).join("webview"))
}

#[derive(Serialize)]
pub struct BoutiquesInfo {
    pub current: u8,
    pub max: u8,
    pub boutiques: Vec<crate::boutique::BoutiqueInfo>,
    /// Encore possible d'en créer une ?
    pub can_create: bool,
}

fn boutiques_root(app: &AppHandle) -> AppResult<std::path::PathBuf> {
    app.path().app_data_dir().map_err(internal)
}

#[tauri::command]
pub async fn list_boutiques(app: AppHandle, current: State<'_, crate::boutique::Current>) -> AppResult<BoutiquesInfo> {
    let root = boutiques_root(&app)?;
    Ok(BoutiquesInfo {
        current: current.slot,
        max: crate::boutique::MAX,
        boutiques: crate::boutique::list(&root, current.slot),
        can_create: crate::boutique::next_free(&root).is_some(),
    })
}

/// Ouvre une autre boutique de ce PC dans sa propre fenêtre (elle demande sa propre connexion).
#[tauri::command]
pub async fn open_boutique(app: AppHandle, current: State<'_, crate::boutique::Current>, slot: u8) -> AppResult<String> {
    if cfg!(mobile) {
        return invalid("Plusieurs boutiques : sur PC seulement.");
    }
    let root = boutiques_root(&app)?;
    if !(1..=crate::boutique::MAX).contains(&slot) || (slot > 1 && !crate::boutique::data_dir(&root, slot).exists()) {
        return invalid("Cette boutique n'existe pas sur ce PC.");
    }
    if slot == current.slot {
        return Ok("Vous êtes déjà dans cette boutique.".into());
    }
    if crate::boutique::is_open(slot) {
        return Ok("Cette boutique est déjà ouverte dans une autre fenêtre (barre des tâches).".into());
    }
    crate::boutique::launch(slot).map_err(internal)?;
    Ok("Ouverture de la boutique…".into())
}

/// Crée une nouvelle boutique (5 au maximum) et l'ouvre : sa première configuration démarre.
/// Réservé à l'administrateur connecté sur ce PC.
#[tauri::command]
pub async fn create_boutique(app: AppHandle, state: State<'_, AppState>) -> AppResult<u8> {
    if cfg!(mobile) {
        return invalid("Plusieurs boutiques : sur PC seulement.");
    }
    let Some(admin) = state.user(&Origin::Local).filter(|u| u.is_admin()) else {
        return invalid("Seul l'administrateur peut créer une nouvelle boutique.");
    };
    let root = boutiques_root(&app)?;
    let Some(slot) = crate::boutique::next_free(&root) else {
        return invalid(format!("{} boutiques au maximum sur un même PC.", crate::boutique::MAX));
    };
    std::fs::create_dir_all(crate::boutique::data_dir(&root, slot))?;
    let _ = crate::services::audit::log(&state.conn(), &admin, "Création d'une boutique", "settings", None, format!("Boutique {slot} créée sur ce PC"));
    crate::boutique::launch(slot).map_err(internal)?;
    Ok(slot)
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_de_l_apk() {
        assert!(super::apk_version_ok("0.28.0") && super::apk_version_ok("1.2.10"));
        assert!(!super::apk_version_ok("0.28") && !super::apk_version_ok("0.28.0/../x") && !super::apk_version_ok("0.28.0?a=1"));
        assert!(!super::apk_version_ok("") && !super::apk_version_ok("a.b.c"));
        assert_eq!(super::percent_encode("Évé 1&2 https://x.y/a?b=c"), "%C3%89v%C3%A9%201%262%20https%3A%2F%2Fx.y%2Fa%3Fb%3Dc");
        assert!(super::apk_lan_url_ok("http://192.168.1.10:7878/app/android") && super::apk_lan_url_ok("http://10.0.0.2:7878/app/android"));
        assert!(!super::apk_lan_url_ok("http://41.73.10.20:7878/app/android") && !super::apk_lan_url_ok("https://192.168.1.10:7879/app/android"));
        assert!(!super::apk_lan_url_ok("http://192.168.1.10:7878/app/android?x=1") && !super::apk_lan_url_ok("http://192.168.1.10/app/android"));
    }

    #[test]
    fn message_whatsapp_long_mais_ouvrable() {
        let ok = |t: &str| super::whatsapp_text_ok(t).is_ok();
        // 25 articles : plus de 1 000 caractères une fois le total et les remerciements ajoutés (ancienne limite).
        assert!(ok(&"2 x Lait en poudre 400 g : 3 500\n".repeat(32)));
        assert!(!ok("  \n ") && !ok("a\u{7}b") && !ok(&"a".repeat(3001)));
        // Windows n'ouvre pas une adresse de plus de 2 083 caractères : refus clair plutôt qu'un message coupé.
        assert_eq!(ok(&"é".repeat(400)), !cfg!(windows));
    }

    #[test]
    fn page_de_la_boutique_sur_sugu_eden() {
        assert!(super::sugu_url_ok("https://lasscientifique.github.io/gestimarket/#/b/eden-superette-1"));
        assert!(!super::sugu_url_ok("http://exemple.com/#/b/x") && !super::sugu_url_ok("https://exemple.com/"));
        assert!(!super::sugu_url_ok("https://exemple.com/#/b/x\" onclick") && !super::sugu_url_ok("file:///#/b/x"));
    }
}
