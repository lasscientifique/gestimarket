//! Configuration multi-postes et serveur réseau local (Wi-Fi / Ethernet).
//!
//! Trois modes :
//!  - `local`  : poste unique, base de données sur ce PC ;
//!  - `server` : ce PC garde la base et la partage aux autres postes du réseau (port HTTP, 7878 par défaut) ;
//!  - `client` : ce PC travaille sur la base du poste serveur.
//!
//! Le serveur sert aussi l'application aux navigateurs du réseau (tablette, téléphone, TV de l'écran client).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::state::{AppState, Origin};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct NetworkConfig {
    /// `local`, `server` ou `client`
    pub mode: String,
    /// Nom de ce poste (sert à associer l'écran client à la bonne caisse).
    pub poste_name: String,
    /// Port d'écoute du serveur.
    pub port: u16,
    /// Adresse du serveur pour un poste client, ex. `http://192.168.1.10:7878`.
    pub server_url: String,
    /// Poste client relié par le code du commerce (ex. `GM-7KQ2PX`) : à chaque démarrage, l'adresse du poste
    /// serveur est retrouvée, par le réseau de la boutique d'abord, sinon par Internet. Vide : adresse fixe.
    pub shop_code: String,
}

impl Default for NetworkConfig {
    fn default() -> Self {
        Self { mode: "local".into(), poste_name: "Caisse 1".into(), port: 7878, server_url: String::new(), shop_code: String::new() }
    }
}

pub struct NetworkState {
    path: PathBuf,
    pub config: Mutex<NetworkConfig>,
}

impl NetworkState {
    /// `default_port` : port proposé tant que ce poste n'a pas de configuration (dépend de la boutique).
    pub fn load(path: PathBuf, default_port: u16) -> Self {
        let config = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| NetworkConfig { port: default_port, ..NetworkConfig::default() });
        Self { path, config: Mutex::new(config) }
    }

    pub fn get(&self) -> NetworkConfig {
        self.config.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn save(&self, mut c: NetworkConfig) -> std::io::Result<()> {
        if !["local", "server", "client"].contains(&c.mode.as_str()) {
            c.mode = "local".into();
        }
        c.server_url = c.server_url.trim().trim_end_matches('/').to_string();
        if !c.server_url.is_empty() && !c.server_url.starts_with("http") {
            c.server_url = format!("http://{}", c.server_url);
        }
        if c.port == 0 {
            c.port = 7878;
        }
        if c.poste_name.trim().is_empty() {
            c.poste_name = "Caisse 1".into();
        }
        c.shop_code = if c.mode == "client" { c.shop_code.trim().to_uppercase() } else { String::new() };
        std::fs::write(&self.path, serde_json::to_string_pretty(&c).unwrap_or_default())?;
        *self.config.lock().unwrap_or_else(|e| e.into_inner()) = c;
        Ok(())
    }
}

/// Adresse IPv4 privée du réseau local (Wi-Fi, câble, point d'accès d'un téléphone).
fn private_v4(ip: &std::net::Ipv4Addr) -> bool {
    ip.is_private() && !ip.is_loopback()
}

/// Carte que les autres appareils ne joignent pas : données mobiles d'un téléphone, machines virtuelles,
/// VPN, Bluetooth (noms Android, Linux et Windows).
fn unreachable_card(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    const PREFIXES: [&str; 12] = ["rmnet", "ccmni", "v4-", "dummy", "tun", "ppp", "docker", "veth", "br-", "virbr", "vboxnet", "vmnet"];
    const PARTS: [&str; 10] = ["vethernet", "virtualbox", "vmware", "hyper-v", "zerotier", "tailscale", "hamachi", "loopback", "bluetooth", "wsl"];
    PREFIXES.iter().any(|p| n.starts_with(p)) || PARTS.iter().any(|p| n.contains(p))
}

/// Ordre des adresses : celle que les téléphones et les autres caisses joignent d'abord.
/// 0 = carte de la route vers Internet ou le routeur (Wi-Fi, câble, point d'accès) ; 1 = autre carte ;
/// 2 = carte injoignable (données mobiles, VirtualBox, Hyper-V, VPN…).
fn card_rank(name: &str, ip: &str, route: &[String]) -> u8 {
    if unreachable_card(name) {
        2
    } else if route.iter().any(|r| r == ip) {
        0
    } else {
        1
    }
}

/// Adresses IP locales de cet appareil (à saisir sur les postes clients, QR codes des téléphones).
///
/// La première est celle que les autres appareils joignent. Sur un PC avec plusieurs cartes (VirtualBox,
/// Hyper-V, prise débranchée…), les adresses virtuelles passaient avant le Wi-Fi : le premier QR code
/// affiché ne marchait pas. La carte de la route est trouvée sans envoi de paquet : « connecter » un socket
/// UDP révèle celle que choisit la table de routage. Sur un téléphone serveur, cette route passe souvent
/// par les données mobiles : leur carte (rmnet…) est mise après le point d'accès.
pub fn local_ips() -> Vec<String> {
    let mut route = Vec::new();
    for target in ["8.8.8.8:80", "192.168.1.1:80", "10.0.0.1:80"] {
        if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(target).is_ok() {
                if let Ok(std::net::SocketAddr::V4(addr)) = sock.local_addr() {
                    let ip = addr.ip().to_string();
                    if !addr.ip().is_loopback() && !addr.ip().is_unspecified() && !route.contains(&ip) {
                        route.push(ip);
                    }
                }
            }
        }
    }
    let mut cards: Vec<(u8, String)> = Vec::new();
    if let Ok(list) = if_addrs::get_if_addrs() {
        for i in list {
            if let std::net::IpAddr::V4(v4) = i.ip() {
                let ip = v4.to_string();
                if private_v4(&v4) && !cards.iter().any(|(_, c)| c == &ip) {
                    cards.push((card_rank(&i.name, &ip, &route), ip));
                }
            }
        }
    }
    // Adresse de la route qui n'est pas une adresse privée de carte (données mobiles en 100.x, adresse
    // publique) : gardée, mais en dernier.
    for ip in &route {
        if !cards.iter().any(|(_, c)| c == ip) {
            cards.push((2, ip.clone()));
        }
    }
    cards.sort_by_key(|(rank, _)| *rank); // tri stable : l'ordre des cartes est gardé dans chaque groupe
    cards.into_iter().map(|(_, ip)| ip).collect()
}

/// Adresses à essayer pour trouver un serveur GestiMarket : tout le réseau /24 de chaque adresse locale.
pub fn scan_candidates(local: &[String]) -> Vec<std::net::Ipv4Addr> {
    let mut out = Vec::new();
    for ip in local {
        let Ok(v4) = ip.parse::<std::net::Ipv4Addr>() else { continue };
        if !private_v4(&v4) {
            continue;
        }
        let [a, b, c, _] = v4.octets();
        for d in 1..=254u8 {
            let cand = std::net::Ipv4Addr::new(a, b, c, d);
            if !out.contains(&cand) {
                out.push(cand);
            }
        }
    }
    out
}

/// Boutiques GestiMarket sur le Wi-Fi ou le partage de connexion de cet appareil : chaque adresse du
/// réseau local est essayée sur les ports des boutiques (7878, 7888, 7898), 64 à la fois. Sans
/// diffusion ni autorisation spéciale : marche sur les téléphones, les TV et tous les réseaux, même sans Internet.
pub fn discover() -> Vec<Value> {
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let candidates: Vec<SocketAddr> = scan_candidates(&local_ips())
        .into_iter()
        .flat_map(|ip| [7878u16, 7888, 7898].into_iter().map(move |p| SocketAddr::from((ip, p))))
        .collect();
    let found = Arc::new(Mutex::new(Vec::<Value>::new()));
    let size = candidates.len().div_ceil(64).max(1);
    let workers: Vec<_> = candidates
        .chunks(size)
        .map(|chunk| {
            let chunk = chunk.to_vec();
            let found = found.clone();
            std::thread::spawn(move || {
                for addr in chunk {
                    if TcpStream::connect_timeout(&addr, Duration::from_millis(350)).is_err() {
                        continue;
                    }
                    let url = format!("http://{addr}");
                    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(2)).build();
                    let Ok(resp) = agent.get(&format!("{url}/api/ping")).call() else { continue };
                    let Ok(v) = resp.into_json::<Value>() else { continue };
                    if v["app"].as_str() == Some("GestiMarket") {
                        found.lock().unwrap_or_else(|e| e.into_inner()).push(json!({
                            "url": url, "shop_name": v["shop_name"], "version": v["version"],
                            "poste": v["poste"], "device": v["device"],
                        }));
                    }
                }
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    let mut list = found.lock().unwrap_or_else(|e| e.into_inner()).clone();
    list.sort_by(|a, b| a["shop_name"].as_str().unwrap_or_default().cmp(b["shop_name"].as_str().unwrap_or_default()));
    list
}

/// Nom de ce PC.
pub fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "PC".into())
}

/// Poignée de l'application partagée par les requêtes du serveur.
///
/// Une `AppHandle` ne se clone pas sur les fils du serveur : elle contient un compteur `Rc` non atomique
/// (fenêtres de tao, sous Windows comme sous Linux). Clonée puis relâchée à chaque requête, en parallèle,
/// elle corrompait la mémoire et arrêtait net le poste serveur (test d'interface, visite téléphone).
/// Une seule `AppHandle`, créée sur le fil principal, est gardée dans un `Arc`, qui se clone sans risque.
type App = Arc<AppHandle>;

/// Serveur en marche : port, signal d'arrêt (http) et poignée (https).
static RUNNING: Mutex<Option<(u16, tokio::sync::watch::Sender<bool>, axum_server::Handle)>> = Mutex::new(None);

/// Port du serveur de la boutique, s'il tourne sur cet appareil.
pub fn running_port() -> Option<u16> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|(port, _, _)| *port)
}

/// Adresse de l'application Android sur le Wi-Fi de la boutique (ce poste serveur, adresse privée).
pub fn apk_lan_url() -> Option<String> {
    let port = running_port()?;
    let ip = local_ips().into_iter().find(|ip| ip.parse::<std::net::Ipv4Addr>().is_ok_and(|v4| private_v4(&v4)))?;
    Some(format!("http://{ip}:{port}/app/android"))
}

/// Arrête le serveur (téléphone qui quitte le mode serveur sans redémarrer l'application).
pub fn stop_server() {
    if let Some((port, stop, https)) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = stop.send(true);
        https.graceful_shutdown(Some(std::time::Duration::from_secs(2)));
        crate::journal::info(format!("Serveur de la boutique arrêté (port {port})"));
    }
}

/// Démarre le serveur HTTP du poste serveur (appelé sur le fil principal). Sans effet s'il tourne déjà.
pub fn start_server(app: AppHandle, port: u16) {
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
    let https_handle = axum_server::Handle::new();
    {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.is_some() {
            return;
        }
        *running = Some((port, stop_tx, https_handle.clone()));
    }
    let app: App = Arc::new(app);
    tauri::async_runtime::spawn(async move {
        let router = Router::new()
            .route("/rpc/{cmd}", post(rpc_handler))
            .route("/rpc-batch", post(rpc_batch_handler))
            .route("/media/{id}", get(media_handler))
            .route("/aide/{file}", get(aide_handler))
            .route("/app/android", get(apk_handler))
            .route("/api/ping", get(ping_handler))
            // Assistant IA (0.41) : lectures demandées par Claude, ChatGPT… via la passerelle d'Eden Dev.
            .route("/assistant/{tool}", post(assistant_handler));
        // Tests d'interface : commandes propres à l'appareil (restauration, Espace propriétaire).
        // Absent des compilations publiées.
        #[cfg(debug_assertions)]
        let router = router.route("/__test/local/{cmd}", post(test_local_handler));
        let router = router
            .fallback(get(asset_handler))
            .layer(cors())
            // gzip / brotli selon le navigateur. Photos, vidéos et application Android, déjà compressées, ne
            // le sont pas : le téléphone voit la taille et l'avancement du téléchargement.
            .layer(CompressionLayer::new().compress_when(
                DefaultPredicate::new()
                    .and(NotForContentType::const_new("video/"))
                    .and(NotForContentType::const_new("application/vnd.android.package-archive")),
            ))
            .with_state(app.clone());
        // HTTPS (port + 1) : indispensable pour utiliser la caméra des téléphones et tablettes (scanner).
        if let Some(tls) = tls_config(&app).await {
            let https = router.clone();
            tauri::async_runtime::spawn(async move {
                let addr = std::net::SocketAddr::from(([0, 0, 0, 0], port.saturating_add(1)));
                if let Err(e) = axum_server::bind_rustls(addr, tls)
                    .handle(https_handle)
                    .serve(https.into_make_service_with_connect_info::<std::net::SocketAddr>())
                    .await
                {
                    crate::journal::error(format!("Serveur HTTPS arrêté : {e}"));
                }
            });
        }
        match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
            Ok(listener) => {
                if let Err(e) = axum::serve(listener, router.into_make_service_with_connect_info::<std::net::SocketAddr>())
                    .with_graceful_shutdown(async move {
                        let _ = stop_rx.changed().await;
                    })
                    .await
                {
                    crate::journal::error(format!("Serveur réseau arrêté : {e}"));
                }
            }
            Err(e) => {
                crate::journal::error(format!("Impossible d'ouvrir le port {port} : {e}"));
                RUNNING.lock().unwrap_or_else(|e| e.into_inner()).take();
            }
        }
    });
}

/// Certificat auto-signé du poste serveur (régénéré si l'adresse IP du PC change).
/// Les navigateurs affichent un avertissement la première fois : il suffit de l'accepter.
async fn tls_config(app: &AppHandle) -> Option<axum_server::tls_rustls::RustlsConfig> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = app.path().app_data_dir().ok()?;
    let (cert_path, key_path, ips_path) = (dir.join("https-cert.pem"), dir.join("https-key.pem"), dir.join("https-ips.txt"));
    let ips = local_ips();
    let mut names: Vec<String> = vec!["localhost".into(), "127.0.0.1".into(), "gestimarket.local".into()];
    names.extend(ips.iter().cloned());
    let wanted = names.join(",");
    let current = std::fs::read_to_string(&ips_path).unwrap_or_default();
    let have_all = names.iter().all(|n| current.split(',').any(|c| c == n));
    if !(cert_path.exists() && key_path.exists() && have_all) {
        // On garde aussi les anciennes adresses (point d'accès du téléphone, Wi-Fi du magasin…).
        let mut all: Vec<String> = current.split(',').filter(|c| !c.is_empty()).map(String::from).collect();
        for n in wanted.split(',') {
            if !all.iter().any(|x| x == n) {
                all.push(n.to_string());
            }
        }
        let mut params = rcgen::CertificateParams::new(all.clone()).ok()?;
        params.distinguished_name.push(rcgen::DnType::CommonName, "GestiMarket (poste serveur)");
        params.not_after = rcgen::date_time_ymd(2045, 1, 1);
        let key = rcgen::KeyPair::generate().ok()?;
        let cert = params.self_signed(&key).ok()?;
        std::fs::create_dir_all(&dir).ok()?;
        std::fs::write(&cert_path, cert.pem()).ok()?;
        std::fs::write(&key_path, key.serialize_pem()).ok()?;
        std::fs::write(&ips_path, all.join(",")).ok()?;
    }
    match axum_server::tls_rustls::RustlsConfig::from_pem_file(&cert_path, &key_path).await {
        Ok(c) => Some(c),
        Err(e) => {
            crate::journal::error(format!("HTTPS indisponible : {e}"));
            None
        }
    }
}

/// Adresse et route d'un appareil. Le tunnel (cloudflared) tourne sur ce PC : ses requêtes arrivent
/// depuis 127.0.0.1 avec les en-têtes Cloudflare. Ces en-têtes ne sont crus que depuis cette boucle locale.
/// Toute autre adresse qui n'est pas celle d'un réseau privé (port de la box ouvert vers ce PC, adresse
/// fixe…) vient d'Internet : appareil autorisé, droit « Internet » et formule exigés, comme par le tunnel.
fn client_route(addr: &std::net::SocketAddr, headers: &HeaderMap) -> (String, &'static str) {
    let peer = addr.ip().to_canonical();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if peer.is_loopback() {
        if let Some(real) = header("cf-connecting-ip").or_else(|| header("x-forwarded-for").map(|s| s.split(',').next().unwrap_or("").trim().to_string())) {
            return (real.chars().take(64).collect(), "internet");
        }
        if headers.contains_key("cf-ray") {
            return (peer.to_string(), "internet");
        }
        return (peer.to_string(), "local");
    }
    (peer.to_string(), if private_network(peer) { "local" } else { "internet" })
}

/// Poste serveur trouvé avec le code du commerce.
#[derive(Debug, Clone, PartialEq)]
pub struct Located {
    pub url: String,
    pub shop_name: String,
    /// Par l'adresse Internet de la boutique (ce PC n'est pas sur son réseau).
    pub internet: bool,
}

/// Réponse de /api/ping : est-ce bien le poste serveur de ce commerce ? Les postes serveurs antérieurs à la
/// 0.29 ne donnent pas leur code : le nom de la boutique publié doit alors être le même.
fn same_shop(v: &Value, code: &str, name: Option<&str>) -> bool {
    if v["app"].as_str() != Some("GestiMarket") {
        return false;
    }
    match v["shop_code"].as_str().map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => c.eq_ignore_ascii_case(code),
        None => name.map(str::trim).is_some_and(|n| !n.is_empty() && v["shop_name"].as_str().map(str::trim) == Some(n)),
    }
}

fn ping_shop(url: &str, code: &str, name: Option<&str>, timeout: std::time::Duration) -> bool {
    let agent = ureq::AgentBuilder::new().timeout_connect(timeout).timeout(timeout + std::time::Duration::from_secs(3)).build();
    let Ok(resp) = agent.get(&format!("{url}/api/ping")).call() else { return false };
    resp.into_json::<Value>().is_ok_and(|v| same_shop(&v, code, name))
}

/// Adresse d'un poste serveur sur un réseau privé (celui de la boutique) : http://192.168.1.10:7878…
fn lan_url(url: &str) -> bool {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = host.rsplit_once(':').map_or(host, |(h, _)| h).trim_start_matches('[').trim_end_matches(']');
    host.parse::<std::net::IpAddr>().is_ok_and(|ip| private_network(ip.to_canonical()))
}

/// Poste client relié par le code du commerce : l'adresse actuelle si c'est celle du réseau de la boutique et
/// qu'elle répond ; sinon les adresses publiées par le poste serveur, celles du réseau de la boutique d'abord,
/// puis son adresse Internet (formule PRO ou BUSINESS ; ce PC est alors autorisé comme un téléphone).
pub fn locate(code: &str, current: &str) -> Result<Located, String> {
    use std::time::Duration;
    let code = code.trim().to_uppercase();
    if code.len() < 4 {
        return Err("Tapez le code du commerce (affiché sur le poste serveur : Paramètres → Réseau & mobile).".into());
    }
    let current = current.trim().trim_end_matches('/');
    if !current.is_empty() && lan_url(current) && ping_shop(current, &code, None, Duration::from_millis(1500)) {
        return Ok(Located { url: current.to_string(), shop_name: String::new(), internet: false });
    }
    let v = crate::cloud::find_server(&code)?;
    if v["found"].as_bool() != Some(true) {
        return Err("Code du commerce inconnu : vérifiez-le sur le poste serveur (Paramètres → Réseau & mobile).".into());
    }
    let name = v["shop_name"].as_str().unwrap_or_default().to_string();
    let mut lan: Vec<String> = v["urls"].as_array().map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
    if lan.is_empty() {
        lan.extend(v["url"].as_str().map(String::from));
    }
    for url in lan.iter().map(|u| u.trim_end_matches('/')).filter(|u| lan_url(u)) {
        if ping_shop(url, &code, Some(&name), Duration::from_millis(1200)) {
            return Ok(Located { url: url.to_string(), shop_name: name, internet: false });
        }
    }
    let public = v["public_url"].as_str().map(|u| u.trim().trim_end_matches('/')).filter(|u| u.starts_with("https://")).map(String::from);
    if let Some(public) = &public {
        if ping_shop(public, &code, Some(&name), Duration::from_secs(8)) {
            return Ok(Located { url: public.clone(), shop_name: name, internet: true });
        }
    }
    Err(if v["active"].as_bool() != Some(true) {
        "Le poste serveur de la boutique est éteint, ou n'a pas Internet : allumez-le, puis réessayez.".into()
    } else if public.is_none() {
        "Ce PC n'est pas sur le réseau de la boutique, et la boutique n'a pas d'accès depuis Internet (formule PRO ou BUSINESS, Paramètres → Réseau & mobile sur le poste serveur).".into()
    } else {
        "Poste serveur injoignable depuis ce PC : vérifiez la connexion à Internet, puis réessayez.".into()
    })
}

/// Adresse d'un réseau du magasin : 10.x, 172.16–31.x, 192.168.x, 169.254.x ; en IPv6 fc00::/7 et fe80::/10.
/// 100.64.0.0/10 (réseau partagé des opérateurs) n'en fait pas partie : d'autres abonnés peuvent s'y trouver.
fn private_network(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        std::net::IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

/// Origines autorisées à appeler ce serveur depuis une autre adresse : les postes clients (application de
/// bureau) et le développement. Tablettes, téléphones et écran client chargent l'interface depuis ce serveur
/// lui-même (même origine) : un site web quelconque ouvert sur un appareil du magasin ne peut pas l'appeler.
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| allowed_origin(origin.as_bytes())))
        .allow_methods([axum::http::Method::GET, axum::http::Method::POST])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
}

fn allowed_origin(origin: &[u8]) -> bool {
    matches!(origin, b"tauri://localhost" | b"http://tauri.localhost" | b"https://tauri.localhost" | b"http://localhost:1420")
}

/// Paramètres d'un appel venu du réseau : toujours un objet JSON (sinon refusé), auquel le serveur ajoute
/// l'adresse et la route de l'appareil. Celles qu'un appareil enverrait lui-même sont remplacées.
/// Sans ce contrôle, une liste (`[]`) passait sans route et l'appel venu d'Internet semblait venir du magasin.
fn remote_args(body: &[u8], ip: String, route: &str) -> Result<Value, &'static str> {
    let parsed: Value = if body.iter().all(|b| b.is_ascii_whitespace()) {
        Value::Null
    } else {
        serde_json::from_slice(body).map_err(|_| "Requête invalide : paramètres JSON illisibles.")?
    };
    remote_value_args(parsed, ip, route)
}

/// Comme `remote_args`, pour des paramètres déjà lus (appels groupés).
fn remote_value_args(parsed: Value, ip: String, route: &str) -> Result<Value, &'static str> {
    let mut map = match parsed {
        Value::Object(m) => m,
        Value::Null => serde_json::Map::new(),
        _ => return Err("Requête invalide : les paramètres doivent être un objet JSON."),
    };
    map.insert("__ip".into(), Value::String(ip));
    map.insert("__route".into(), Value::String(route.into()));
    Ok(Value::Object(map))
}

async fn rpc_handler(
    State(app): State<App>,
    Path(cmd): Path<String>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(String::from);
    let (ip, route) = client_route(&addr, &headers);
    // Autres appareils et accès par Internet : selon la formule. Ce PC lui-même (127.0.0.1 hors tunnel)
    // n'est pas un poste client.
    let this_pc = route == "local" && addr.ip().to_canonical().is_loopback();
    if !this_pc {
        if let Err(msg) = crate::license::remote_allowed(route) {
            return Json(json!({ "error": msg })).into_response();
        }
    }
    // Adresse IP et route de l'appareil (postes connectés, anti force brute, restrictions Internet).
    let args = match remote_args(&body, ip, route) {
        Ok(a) => a,
        Err(msg) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
    };
    let result = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::rpc::dispatch(&state, &Origin::Remote(token), &cmd, args)
    })
    .await;
    match result {
        Ok(Ok(v)) => Json(json!({ "ok": v })).into_response(),
        Ok(Err(e)) => Json(json!({ "error": e.to_string() })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// Assistant IA (0.41) : une lecture demandée par Claude, ChatGPT… au nom de la propriétaire, par la
/// passerelle d'Eden Dev. Tous les contrôles (jeton, compte, formule, activation, catégories) sont dans
/// assistant.rs : la passerelle n'est pas crue sur parole.
async fn assistant_handler(State(app): State<App>, Path(tool): Path<String>, headers: HeaderMap, body: Bytes) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(String::from);
    let args: Value = if body.iter().all(|b| b.is_ascii_whitespace()) {
        json!({})
    } else {
        match serde_json::from_slice::<Value>(&body) {
            Ok(v @ Value::Object(_)) => v,
            _ => return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Requête invalide : paramètres JSON attendus." }))).into_response(),
        }
    };
    let result = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::assistant::handle(&state, token.as_deref(), &tool, &args)
    })
    .await;
    match result {
        Ok(Ok(v)) => Json(json!({ "ok": v })).into_response(),
        Ok(Err(r)) => (StatusCode::from_u16(r.status).unwrap_or(StatusCode::FORBIDDEN), Json(json!({ "error": r.message }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// Tests d'interface (compilations de développement seulement, depuis ce PC) : les commandes que
/// l'application appelle sur l'appareil lui-même (local.rs), avec la session du jeton du test.
#[cfg(debug_assertions)]
async fn test_local_handler(
    State(app): State<App>,
    Path(cmd): Path<String>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !addr.ip().to_canonical().is_loopback() || headers.contains_key("cf-ray") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(String::from);
    let args: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let result = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::local::call(&state, &Origin::Remote(token), &cmd, args)
    })
    .await;
    match result {
        Ok(Ok(v)) => Json(json!({ "ok": v })).into_response(),
        Ok(Err(e)) => Json(json!({ "error": e.to_string() })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// Nombre maximum d'appels dans un envoi groupé.
const MAX_BATCH: usize = 20;

/// Appels groupés : `{"calls": [{"cmd": "…", "args": {…}}, …]}` → `{"results": [{"ok": …} | {"error": "…"}, …]}`.
///
/// Un écran qui demande plusieurs choses à son ouverture (produits, catégories, emplacements…) les envoie
/// en un seul aller-retour : par Internet ou en 4G, chaque aller-retour coûte 0,2 à 0,5 s. Les appels sont
/// faits dans l'ordre, chacun avec les mêmes contrôles qu'un appel seul (session, formule, droits).
async fn rpc_batch_handler(
    State(app): State<App>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(String::from);
    let (ip, route) = client_route(&addr, &headers);
    let this_pc = route == "local" && addr.ip().to_canonical().is_loopback();
    if !this_pc {
        if let Err(msg) = crate::license::remote_allowed(route) {
            return Json(json!({ "error": msg })).into_response();
        }
    }
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Requête invalide : paramètres JSON illisibles." }))).into_response(),
    };
    let Some(calls) = parsed.get("calls").and_then(Value::as_array).cloned() else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Requête invalide : liste d'appels absente." }))).into_response();
    };
    if calls.is_empty() || calls.len() > MAX_BATCH {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Requête invalide : nombre d'appels groupés." }))).into_response();
    }
    let route = route.to_string();
    let result = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let origin = Origin::Remote(token);
        calls
            .into_iter()
            .map(|call| {
                let Some(cmd) = call.get("cmd").and_then(Value::as_str).map(String::from) else {
                    return json!({ "error": "Requête invalide : commande absente." });
                };
                let args = match remote_value_args(call.get("args").cloned().unwrap_or(Value::Null), ip.clone(), &route) {
                    Ok(a) => a,
                    Err(msg) => return json!({ "error": msg }),
                };
                match crate::rpc::dispatch(&state, &origin, &cmd, args) {
                    Ok(v) => json!({ "ok": v }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            })
            .collect::<Vec<Value>>()
    })
    .await;
    match result {
        Ok(results) => Json(json!({ "results": results })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// Photos (produits, logo, QR code). Depuis Internet, une session est exigée (`?t=<jeton>`).
async fn media_handler(
    State(app): State<App>,
    Path(id): Path<String>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Response {
    let id: i64 = id.split('.').next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let (_, route) = client_route(&addr, &headers);
    let token = query.get("t").cloned();
    let size = crate::services::media::thumb_size(query.get("s").map(String::as_str));
    let found = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if route == "internet" && state.user(&Origin::Remote(token)).is_none() {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let found = crate::services::media::get_sized(&state, id, size).ok().flatten();
        found.ok_or(StatusCode::NOT_FOUND)
    })
    .await
    .unwrap_or(Err(StatusCode::INTERNAL_SERVER_ERROR));
    match found {
        // « private » : ne pas laisser un cache partagé (tunnel) servir l'image sans contrôle.
        Ok((mime, data)) => ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into())], data).into_response(),
        Err(code) => code.into_response(),
    }
}

/// Aide hors ligne servie aux téléphones et tablettes de la boutique (vidéos, manuel), sans Internet.
async fn aide_handler(State(app): State<App>, Path(file): Path<String>) -> Response {
    let found = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::aide::read(&crate::aide::dir_of(&state.db_path), &file)
    })
    .await
    .ok()
    .flatten();
    match found {
        Some((mime, data)) => ([(header::CONTENT_TYPE, mime.to_string()), (header::CACHE_CONTROL, "public, max-age=86400".to_string())], data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Application Android (0.37), servie aux téléphones sur le Wi-Fi de la boutique seulement : 60 Mo ne passent
/// pas par l'adresse Internet de la boutique.
async fn apk_handler(
    State(app): State<App>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let (_, route) = client_route(&addr, &headers);
    if route != "local" {
        return (StatusCode::FORBIDDEN, "GestiMarket : l'application se télécharge sur le Wi-Fi de la boutique.").into_response();
    }
    let found = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::appmobile::read(&crate::appmobile::dir_of(&state.db_path))
    })
    .await
    .ok()
    .flatten();
    match found {
        Some(data) => (
            [
                (header::CONTENT_TYPE, "application/vnd.android.package-archive".to_string()),
                (header::CONTENT_DISPOSITION, crate::appmobile::content_disposition()),
                (header::CACHE_CONTROL, "no-cache".to_string()),
            ],
            data,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, "GestiMarket : l'application Android n'est pas encore prête sur ce poste serveur.").into_response(),
    }
}

async fn ping_handler(State(app): State<App>) -> Response {
    let state = app.state::<AppState>();
    let name = { let conn = state.conn(); crate::services::settings::get(&conn, "shop_name").unwrap_or_default() };
    // Nom du poste serveur et type d'appareil : la TV et les téléphones les montrent dans la liste des boutiques.
    let poste = app.try_state::<NetworkState>().map(|n| n.get().poste_name).unwrap_or_default();
    // Code du commerce : un poste client relié par ce code vérifie qu'il a trouvé la bonne boutique.
    let code = { let conn = state.conn(); crate::services::settings::get(&conn, "shop_code").unwrap_or_default() };
    Json(json!({
        "app": "GestiMarket", "shop_name": name, "version": env!("CARGO_PKG_VERSION"),
        "poste": poste, "device": if cfg!(mobile) { "phone" } else { "pc" }, "shop_code": code.trim().to_uppercase(),
    }))
    .into_response()
}

/// Sert l'interface (fichiers intégrés à l'application) aux navigateurs du réseau.
async fn asset_handler(State(app): State<App>, uri: Uri) -> Response {
    let path = match uri.path() {
        "/" | "" => "index.html".to_string(),
        p => p.trim_start_matches('/').to_string(),
    };
    // Tauri renvoie de lui-même la page d'accueil pour une adresse inconnue (pages de l'application).
    let asset = app.asset_resolver().get(path.clone()).or_else(|| app.asset_resolver().get("index.html".into()));
    match asset.and_then(|a| served(&path, &a.mime_type).map(|cache| (a, cache))) {
        Some((a, cache)) => ([(header::CONTENT_TYPE, a.mime_type), (header::CACHE_CONTROL, cache.to_string())], a.bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Règle de cache d'un fichier servi, ou `None` pour un 404 : un script ou un style d'une ancienne version
/// (téléphone resté ouvert pendant une mise à jour) ne doit pas recevoir la page d'accueil à sa place.
fn served(path: &str, mime: &str) -> Option<&'static str> {
    let html = mime.starts_with("text/html");
    if html && path.starts_with("assets/") {
        return None;
    }
    Some(if html { "no-cache" } else { cache_policy(path) })
}

/// Fichiers de l'interface : les scripts et styles portent une empreinte dans leur nom (gardés un an sur
/// l'appareil) ; la page d'accueil est toujours revérifiée, pour qu'une nouvelle version arrive aussitôt.
fn cache_policy(path: &str) -> &'static str {
    if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else if path == "index.html" || path.ends_with(".html") {
        "no-cache"
    } else {
        "public, max-age=86400"
    }
}

#[cfg(test)]
mod tests {
    use super::{allowed_origin, cache_policy, client_route, remote_args, served};
    use serde_json::json;
    use axum::http::{HeaderMap, HeaderValue};
    use std::net::SocketAddr;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_static(v));
        }
        h
    }

    #[test]
    fn recherche_des_boutiques_sur_le_reseau_local() {
        let c = super::scan_candidates(&["192.168.43.1".into(), "10.0.2.15".into(), "8.8.8.8".into(), "abc".into()]);
        assert_eq!(c.len(), 2 * 254);
        assert!(c.contains(&"192.168.43.254".parse().unwrap()));
        assert!(c.contains(&"10.0.2.15".parse().unwrap()));
        assert!(!c.iter().any(|ip| ip.octets()[0] == 8));
        // Deux adresses du même réseau : chaque appareil n'est essayé qu'une fois.
        assert_eq!(super::scan_candidates(&["192.168.1.10".into(), "192.168.1.20".into()]).len(), 254);
    }

    #[test]
    fn adresse_joignable_en_premier() {
        let route = vec!["192.168.100.20".to_string()];
        // PC de l'essai du 13 novembre : 8 cartes VirtualBox (« Ethernet 3 »…), Hyper-V, Wi-Fi.
        assert_eq!(super::card_rank("Wi-Fi", "192.168.100.20", &route), 0);
        assert_eq!(super::card_rank("Ethernet 10", "192.168.208.2", &route), 1);
        assert_eq!(super::card_rank("vEthernet (Default Switch)", "172.18.112.1", &route), 2);
        assert_eq!(super::card_rank("VirtualBox Host-Only Network", "192.168.56.1", &route), 2);
        // Téléphone serveur avec données mobiles : la route passe par rmnet, le point d'accès reste devant.
        let phone = vec!["10.161.4.7".to_string()];
        assert_eq!(super::card_rank("rmnet_data0", "10.161.4.7", &phone), 2);
        assert_eq!(super::card_rank("ap0", "192.168.43.1", &phone), 1);
        assert_eq!(super::card_rank("wlan0", "192.168.1.15", &["192.168.1.15".to_string()]), 0);
        assert!(super::unreachable_card("ccmni1") && super::unreachable_card("tun0") && !super::unreachable_card("swlan0"));
    }

    #[test]
    fn route_tunnel_cloudflare() {
        let lo: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        assert_eq!(client_route(&lo, &headers(&[("cf-connecting-ip", "41.73.10.20"), ("cf-ray", "abc")])), ("41.73.10.20".to_string(), "internet"));
        assert_eq!(client_route(&lo, &headers(&[("cf-ray", "abc")])), ("127.0.0.1".to_string(), "internet"));
        assert_eq!(client_route(&lo, &headers(&[("x-forwarded-for", "41.73.10.21, 10.0.0.1")])), ("41.73.10.21".to_string(), "internet"));
    }

    #[test]
    fn route_reseau_local() {
        let lo: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        assert_eq!(client_route(&lo, &HeaderMap::new()), ("127.0.0.1".to_string(), "local"));
        let lan: SocketAddr = "192.168.1.30:50000".parse().unwrap();
        assert_eq!(client_route(&lan, &HeaderMap::new()), ("192.168.1.30".to_string(), "local"));
        // En-têtes Cloudflare forgés depuis le réseau local : ignorés.
        assert_eq!(client_route(&lan, &headers(&[("cf-connecting-ip", "8.8.8.8"), ("cf-ray", "x")])), ("192.168.1.30".to_string(), "local"));
        // IPv4 vue en IPv6 (::ffff:192.168.1.30) : même adresse.
        let mapped: SocketAddr = "[::ffff:192.168.1.30]:50000".parse().unwrap();
        assert_eq!(client_route(&mapped, &HeaderMap::new()), ("192.168.1.30".to_string(), "local"));
        for local in ["10.161.4.7:1", "172.16.5.4:1", "172.31.255.1:1", "169.254.3.9:1", "[fe80::1]:1", "[fd12::5]:1"] {
            let a: SocketAddr = local.parse().unwrap();
            assert_eq!(client_route(&a, &HeaderMap::new()).1, "local", "{local}");
        }
    }

    #[test]
    fn poste_client_relie_par_le_code_du_commerce() {
        assert!(super::lan_url("http://192.168.1.10:7878") && super::lan_url("http://10.0.0.5:7878/") && super::lan_url("192.168.43.1:7878"));
        assert!(!super::lan_url("https://boutique-k7.gestimarket.shop") && !super::lan_url("http://41.73.10.20:7878") && !super::lan_url(""));
        let ping = |code: &str, name: &str| json!({ "app": "GestiMarket", "shop_code": code, "shop_name": name });
        assert!(super::same_shop(&ping("GM-7KQ2PX", "Eden"), "gm-7kq2px", None));
        // Même adresse sur un autre réseau : une autre boutique répond, elle est écartée.
        assert!(!super::same_shop(&ping("GM-AAAAAA", "Eden"), "GM-7KQ2PX", Some("Eden")));
        // Poste serveur 0.28 (sans code) : seulement si le nom publié est le même.
        let old = json!({ "app": "GestiMarket", "shop_name": "Eden" });
        assert!(super::same_shop(&old, "GM-7KQ2PX", Some("Eden")) && !super::same_shop(&old, "GM-7KQ2PX", None));
        assert!(!super::same_shop(&json!({ "app": "Autre", "shop_code": "GM-7KQ2PX" }), "GM-7KQ2PX", None));
        assert!(super::locate("ab", "").is_err());
    }

    #[test]
    fn route_internet_sans_tunnel() {
        // Port de la box ouvert vers ce PC : l'appareil vient d'Internet, même sans Cloudflare.
        let public: SocketAddr = "41.73.10.20:50000".parse().unwrap();
        assert_eq!(client_route(&public, &HeaderMap::new()), ("41.73.10.20".to_string(), "internet"));
        // En-têtes forgés depuis Internet : ignorés, l'adresse réelle reste.
        assert_eq!(client_route(&public, &headers(&[("cf-connecting-ip", "192.168.1.2"), ("cf-ray", "x")])), ("41.73.10.20".to_string(), "internet"));
        for far in ["172.32.0.1:1", "100.64.1.2:1", "8.8.8.8:1", "[2001:db8::1]:1", "[::ffff:41.73.10.20]:1"] {
            let a: SocketAddr = far.parse().unwrap();
            assert_eq!(client_route(&a, &HeaderMap::new()).1, "internet", "{far}");
        }
    }

    #[test]
    fn parametres_toujours_un_objet_avec_la_route_du_serveur() {
        // Liste, texte, nombre : refusés (avant, la route manquait et Internet passait pour le magasin).
        for body in [&b"[]"[..], &b"\"x\""[..], &b"1"[..], &b"true"[..], &b"{"[..]] {
            assert!(remote_args(body, "41.73.10.20".into(), "internet").is_err(), "{:?}", std::str::from_utf8(body));
        }
        // Corps vide : objet vide avec la route.
        let a = remote_args(b"", "41.73.10.20".into(), "internet").unwrap();
        assert_eq!(a, json!({"__ip": "41.73.10.20", "__route": "internet"}));
        // Route et adresse envoyées par l'appareil : remplacées.
        let a = remote_args(br#"{"pin":"1234","__route":"local","__ip":"192.168.1.2"}"#, "41.73.10.20".into(), "internet").unwrap();
        assert_eq!(a["__route"], "internet");
        assert_eq!(a["__ip"], "41.73.10.20");
        assert_eq!(a["pin"], "1234");
    }

    #[test]
    fn cors_postes_clients_seulement() {
        assert!(allowed_origin(b"http://tauri.localhost"));
        assert!(allowed_origin(b"tauri://localhost"));
        assert!(!allowed_origin(b"https://site-piege.example"));
        assert!(!allowed_origin(b"http://192.168.1.10:7878"));
    }

    #[test]
    fn cache_des_fichiers_de_l_interface() {
        assert_eq!(cache_policy("assets/index-4f2a9c.js"), "public, max-age=31536000, immutable");
        assert_eq!(cache_policy("index.html"), "no-cache");
        assert_eq!(cache_policy("icon.png"), "public, max-age=86400");
        // Page d'accueil renvoyée par Tauri à la place d'un script disparu : 404 ; pages de l'application : jamais en cache.
        assert_eq!(served("assets/index-ancien.js", "text/html"), None);
        assert_eq!(served("assets/index-4f2a9c.js", "text/javascript"), Some("public, max-age=31536000, immutable"));
        assert_eq!(served("settings", "text/html"), Some("no-cache"));
    }
}
