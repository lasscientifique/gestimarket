//! Application Android servie par le Wi-Fi de la boutique (0.37).
//!
//! Le poste serveur télécharge une fois l'APK de sa propre version (release de la version sur GitHub, nom
//! fixe « GestiMarket_android.apk »), vérifie la signature d'Eden Dev (la même clé que la mise à jour en un
//! clic), puis le sert aux téléphones de la boutique sur `http://<adresse>:<port>/app/android` : ils
//! installent GestiMarket sans données mobiles. Une fois préparé, il suit tout seul chaque nouvelle version.
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

pub const RELEASES: &str = "https://github.com/lasscientifique/gestimarket/releases/download";
pub const APK_NAME: &str = "GestiMarket_android.apk";
/// Clé publique d'Eden Dev (79E4975DEE1E4EB0) : celle de `plugins.updater.pubkey` (tauri.conf.json).
const EDEN_DEV_KEY: &str = "RWSwTh7uXZfkeaYNmcNT6ba+5lhlbhXd1tbMaBZARE9qmA69FVaSsmud";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Au-delà, ce n'est pas l'APK de GestiMarket (environ 60 Mo).
const MAX_SIZE: u64 = 200 * 1024 * 1024;

pub fn dir_of(db_path: &Path) -> PathBuf {
    db_path.parent().map(|d| d.join("Application Android")).unwrap_or_else(|| PathBuf::from("Application Android"))
}

/// Adresse de l'APK d'une version sur GitHub (nom fixe dans chaque version, depuis la 0.37).
pub fn internet_url(version: &str) -> String {
    format!("{RELEASES}/v{version}/{APK_NAME}")
}

/// Numéro de version « 0.37.0 » (chiffres et points seulement).
pub fn version_ok(v: &str) -> bool {
    let parts: Vec<&str> = v.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.len() <= 4 && p.chars().all(|c| c.is_ascii_digit()))
}

fn stored_version(dir: &Path) -> Option<String> {
    let v = std::fs::read_to_string(dir.join("version.txt")).ok()?.trim().to_string();
    version_ok(&v).then_some(v)
}

/// L'APK de la version de ce poste est prêt à être servi.
pub fn ready(dir: &Path) -> bool {
    stored_version(dir).as_deref() == Some(VERSION) && dir.join(APK_NAME).is_file()
}

#[derive(Default, Clone)]
struct Progress {
    running: bool,
    bytes: u64,
    total: u64,
    error: Option<String>,
}

static PROGRESS: Mutex<Option<Progress>> = Mutex::new(None);

fn progress() -> Progress {
    PROGRESS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

fn update(f: impl FnOnce(&mut Progress)) {
    let mut g = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(Progress::default));
}

/// État : prêt pour cette version, déjà préparé une fois (suivi automatique), téléchargement en cours.
pub fn status(dir: &Path) -> Value {
    let p = progress();
    let ready = ready(dir);
    let size = if ready { std::fs::metadata(dir.join(APK_NAME)).map(|m| m.len()).unwrap_or(0) } else { 0 };
    json!({
        "version": VERSION, "ready": ready, "prepared": stored_version(dir).is_some(), "size": size,
        "running": p.running, "bytes": p.bytes, "total": p.total, "error": p.error,
        "internet_url": internet_url(VERSION),
    })
}

/// Vérifie la signature Eden Dev d'un fichier : `.sig` de Tauri (texte minisign encodé en base64).
fn verify_with(data: &[u8], sig_file: &str, key: &str) -> Result<(), String> {
    let text = base64::engine::general_purpose::STANDARD
        .decode(sig_file.trim())
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .ok_or_else(|| "Signature d'Eden Dev illisible.".to_string())?;
    let sig = minisign_verify::Signature::decode(&text).map_err(|_| "Signature d'Eden Dev illisible.".to_string())?;
    let pk = minisign_verify::PublicKey::from_base64(key).map_err(|_| "Clé d'Eden Dev illisible.".to_string())?;
    pk.verify(data, &sig, true).map_err(|_| "Signature d'Eden Dev invalide : fichier refusé.".to_string())
}

pub fn verify(data: &[u8], sig_file: &str) -> Result<(), String> {
    verify_with(data, sig_file, EDEN_DEV_KEY)
}

fn http_error(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(404, _) => format!("L'application Android {VERSION} n'est pas encore publiée. Réessayez plus tard."),
        ureq::Error::Status(code, _) => format!("Téléchargement refusé (code {code}). Réessayez plus tard."),
        ureq::Error::Transport(_) => "Pas d'Internet sur ce poste : réessayez quand il est connecté.".into(),
    }
}

fn download(dir: &Path) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout(Duration::from_secs(1800)).build();
    let url = internet_url(VERSION);
    let sig = agent.get(&format!("{url}.sig")).call().map_err(http_error)?.into_string().map_err(|e| e.to_string())?;
    let resp = agent.get(&url).call().map_err(http_error)?;
    let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if total > MAX_SIZE {
        return Err("Fichier inattendu : téléchargement annulé.".into());
    }
    update(|p| p.total = total);
    let mut data: Vec<u8> = Vec::with_capacity(total as usize);
    let mut reader = resp.into_reader().take(MAX_SIZE + 1);
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|_| "Téléchargement interrompu : vérifiez Internet, puis recommencez.".to_string())?;
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);
        let len = data.len() as u64;
        update(|p| p.bytes = len);
    }
    if data.len() as u64 > MAX_SIZE || (total > 0 && data.len() as u64 != total) {
        return Err("Téléchargement incomplet : recommencez.".into());
    }
    verify(&data, &sig)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = dir.join(format!("{APK_NAME}.part"));
    std::fs::write(&part, &data).map_err(|e| e.to_string())?;
    std::fs::rename(&part, dir.join(APK_NAME)).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("version.txt"), VERSION).map_err(|e| e.to_string())?;
    Ok(())
}

/// Télécharge en arrière-plan l'APK de la version de ce poste (sans effet s'il est prêt ou en cours).
pub fn start_download(dir: PathBuf) -> Result<(), String> {
    if ready(&dir) {
        return Ok(());
    }
    {
        let mut g = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
        if g.as_ref().map(|p| p.running).unwrap_or(false) {
            return Ok(());
        }
        *g = Some(Progress { running: true, ..Default::default() });
    }
    std::thread::spawn(move || {
        let result = download(&dir);
        let _ = std::fs::remove_file(dir.join(format!("{APK_NAME}.part")));
        match &result {
            Ok(()) => crate::journal::info(format!("Application Android {VERSION} prête pour le Wi-Fi de la boutique")),
            Err(e) => crate::journal::error(format!("Application Android {VERSION} non téléchargée : {e}")),
        }
        update(|p| {
            p.running = false;
            p.error = result.err();
        });
    });
    Ok(())
}

/// Au démarrage : la boutique a déjà préparé l'application, mais pour une autre version (ce poste vient
/// d'être mis à jour) : la nouvelle est téléchargée toute seule.
pub fn auto_refresh(dir: &Path) {
    if stored_version(dir).is_some() && !ready(dir) {
        let _ = start_download(dir.to_path_buf());
    }
}

/// Nom du fichier enregistré par le téléphone : GestiMarket_0.37.0.apk.
pub fn content_disposition() -> String {
    format!("attachment;filename=GestiMarket_{VERSION}.apk")
}

/// L'APK à servir aux téléphones, seulement s'il est celui de la version de ce poste.
pub fn read(dir: &Path) -> Option<Vec<u8>> {
    if !ready(dir) {
        return None;
    }
    std::fs::read(dir.join(APK_NAME)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Paire de clés jetable (créée pour ce test) : même format que les fichiers .sig publiés par GitHub.
    const TEST_KEY: &str = "RWR4PT5V/RUnLMzffe6gCyK5k1a8rt4+AMKY8u1It+cGBNNDu786yHah";
    const TEST_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSNFBUNVYvUlVuTEFTaWpJckt3aVlNdnN2allJT0ZhblE2QU94OHpKcjE2ZE1ESGZRczZTVG05b01kZWpNeDVmMjc4ZE91azdwY25KR1Vhcjl4aXVIOVU1Y3Y1d1FGencwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzY0ODA2NDAwCWZpbGU6R2VzdGlNYXJrZXRfYW5kcm9pZC5hcGsKV3B4QUhHaGoveVZySy9aN1h4TitLRTdHbHErbWJKdnFzeHhmdktYdmVFcWMvQjRBOUMxTUx3dGoxdEVRVzRQWTJza05IUklMQklMNzl1YkRZeTlTQUE9PQo=";
    const TEST_DATA: &[u8] = b"GestiMarket : APK de test pour la verification de signature.";

    #[test]
    fn signature_eden_dev_verifiee() {
        assert!(verify_with(TEST_DATA, TEST_SIG, TEST_KEY).is_ok());
        // Un octet changé, une autre clé, une signature abîmée : refusé.
        let mut changed = TEST_DATA.to_vec();
        changed[0] ^= 1;
        assert!(verify_with(&changed, TEST_SIG, TEST_KEY).is_err());
        assert!(verify_with(TEST_DATA, TEST_SIG, EDEN_DEV_KEY).is_err());
        assert!(verify_with(TEST_DATA, "pas une signature", TEST_KEY).is_err());
    }

    #[test]
    fn cle_identique_a_celle_des_mises_a_jour() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let b64 = conf["plugins"]["updater"]["pubkey"].as_str().unwrap();
        let text = String::from_utf8(base64::engine::general_purpose::STANDARD.decode(b64).unwrap()).unwrap();
        assert_eq!(text.lines().nth(1).map(str::trim), Some(EDEN_DEV_KEY));
    }

    #[test]
    fn adresses_et_versions() {
        assert_eq!(
            internet_url("0.37.0"),
            "https://github.com/lasscientifique/gestimarket/releases/download/v0.37.0/GestiMarket_android.apk"
        );
        assert!(version_ok("0.37.0") && !version_ok("0.37") && !version_ok("0.37.0/../x") && !version_ok(""));
        let dir = std::env::temp_dir().join(format!("gm-apk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!ready(&dir) && read(&dir).is_none());
        std::fs::write(dir.join(APK_NAME), b"apk").unwrap();
        std::fs::write(dir.join("version.txt"), "0.0.1").unwrap();
        // Ancienne version : pas servie, mais la boutique l'a déjà préparée (suivi automatique).
        assert!(!ready(&dir) && status(&dir)["prepared"] == json!(true));
        std::fs::write(dir.join("version.txt"), VERSION).unwrap();
        assert!(ready(&dir) && read(&dir).as_deref() == Some(&b"apk"[..]));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
