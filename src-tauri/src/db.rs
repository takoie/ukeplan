use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn get_app_data_dir() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(appdata).join("UkeplanLager");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    dir
}

pub fn get_config_file() -> PathBuf {
    get_app_data_dir().join("config.json")
}

pub fn get_default_db_path() -> PathBuf {
    get_app_data_dir().join("ukeplaner_database.db")
}

enum Konfig {
    /// Ingen database er valgt (ny installasjon, eller eldre brukere med standardplasseringen).
    Ingen,
    Sti(PathBuf),
    /// Filen finnes, men kan ikke leses. Da vet vi ikke hvor planene ligger.
    Ugyldig,
}

fn les_konfig() -> Konfig {
    let fil = get_config_file();
    if !fil.exists() {
        return Konfig::Ingen;
    }
    let json = std::fs::read_to_string(&fil)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(t.trim_start_matches('\u{feff}')).ok());
    match json {
        Some(j) => match j.get("db_path").and_then(|v| v.as_str()) {
            Some(sti) if !sti.is_empty() => Konfig::Sti(PathBuf::from(sti)),
            _ => Konfig::Ingen,
        },
        None => Konfig::Ugyldig,
    }
}

/// Databasen som er i bruk, også når filen ikke er tilgjengelig akkurat nå. Bytt aldri til en annen
/// database her: da ser det ut som om alle planene er borte, og nye planer havner feil sted.
pub fn get_active_db_path() -> Option<PathBuf> {
    match les_konfig() {
        Konfig::Sti(sti) => Some(sti),
        Konfig::Ingen => Some(get_default_db_path()),
        Konfig::Ugyldig => None,
    }
}

#[derive(Debug, Serialize)]
pub struct OneDriveForslag {
    pub navn: String,
    pub sti: String,
    /// Det ligger allerede en database der, for eksempel fra en annen PC.
    pub finnes: bool,
}

/// OneDrive-mappene på PC-en, jobb/skole først.
fn onedrive_forslag() -> Vec<OneDriveForslag> {
    let mut mapper: Vec<PathBuf> = Vec::new();
    for variabel in ["OneDriveCommercial", "OneDrive", "OneDriveConsumer"] {
        if let Some(mappe) = std::env::var_os(variabel).map(PathBuf::from) {
            if mappe.is_dir() && !mapper.contains(&mappe) {
                mapper.push(mappe);
            }
        }
    }
    mapper
        .into_iter()
        .map(|mappe| {
            let standard = mappe.join("UkeplanLager").join("ukeplaner_database.db");
            let i_rota = mappe.join("ukeplaner_database.db");
            let sti = if !standard.exists() && i_rota.exists() { i_rota } else { standard };
            OneDriveForslag {
                navn: mappe.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                finnes: sti.exists(),
                sti: sti.to_string_lossy().to_string(),
            }
        })
        .collect()
}

#[derive(Debug, Serialize)]
pub struct DbStatus {
    /// "klar", "ny" (ingen database ennå), "mangler" (filen er ikke der) eller "feil" (kan ikke åpnes).
    pub tilstand: &'static str,
    pub sti: String,
    pub feil: String,
    pub onedrive: Vec<OneDriveForslag>,
    #[serde(rename = "lokalSti")]
    pub lokal_sti: String,
    /// Det ligger en database på standardplasseringen, som ikke er den som er valgt.
    #[serde(rename = "lokalFinnes")]
    pub lokal_finnes: bool,
}

/// Sjekker databasen før programmet bruker den, og oppgraderer tabellene i eldre databaser.
pub fn status() -> DbStatus {
    let konfig = les_konfig();
    let aktiv = get_active_db_path();
    let lokal = get_default_db_path();
    let (tilstand, feil) = match &aktiv {
        None => ("mangler", String::new()),
        Some(sti) if !sti.exists() => match konfig {
            Konfig::Ingen => ("ny", String::new()),
            _ => ("mangler", String::new()),
        },
        Some(_) => match get_connection().and_then(|conn| ensure_schema(&conn)) {
            Ok(()) => ("klar", String::new()),
            Err(e) => ("feil", e.to_string()),
        },
    };
    DbStatus {
        tilstand,
        feil,
        sti: aktiv.as_ref().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        onedrive: onedrive_forslag(),
        lokal_finnes: lokal.exists() && aktiv.as_ref() != Some(&lokal),
        lokal_sti: lokal.to_string_lossy().to_string(),
    }
}

pub fn get_export_dir() -> PathBuf {
    let dir = get_app_data_dir().join("eksport");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    dir
}

pub fn write_config(path: &Path) -> std::io::Result<()> {
    let json = serde_json::json!({ "db_path": path.to_string_lossy() });
    // Skriv ved siden av og bytt navn, så en krasj midt i ikke etterlater en halv fil.
    let midlertidig = get_app_data_dir().join("config.json.tmp");
    std::fs::write(&midlertidig, serde_json::to_string(&json)?)?;
    std::fs::rename(midlertidig, get_config_file())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let mut cols = stmt.query_map([], |row| row.get::<_, String>(1))?;
    Ok(cols.any(|c| c.map(|c| c == column).unwrap_or(false)))
}

/// Oppretter tabellene hvis de mangler, og legger til kolonner som mangler i eldre databaser.
/// Kan kjøres flere ganger.
pub fn ensure_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS planer (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uke INTEGER NOT NULL,
            år INTEGER NOT NULL,
            fag TEXT NOT NULL,
            tema TEXT,
            aktivitet TEXT,
            arbeidskrav TEXT
        );
        CREATE TABLE IF NOT EXISTS fag (
            navn TEXT PRIMARY KEY,
            dager TEXT,
            leksedager TEXT
        );
        -- Små brukervalg som må overleve at appen lukkes (f.eks. periodeplanens uker og
        -- sist brukte fag). Ligger i databasen fordi localStorage i webviewen skrives
        -- forsinket til disk og kan gå tapt når appen avsluttes rett etterpå.
        CREATE TABLE IF NOT EXISTS innstillinger (
            nokkel TEXT PRIMARY KEY,
            verdi TEXT NOT NULL
        );",
    )?;

    if !column_exists(conn, "fag", "skoleaar")? {
        conn.execute("ALTER TABLE fag ADD COLUMN skoleaar TEXT", [])?;
        conn.execute(
            "UPDATE fag SET skoleaar = '2025/2026' WHERE skoleaar IS NULL",
            [],
        )?;
    }
    if !column_exists(conn, "fag", "sprak")? {
        conn.execute("ALTER TABLE fag ADD COLUMN sprak TEXT DEFAULT 'Bokmål'", [])?;
        conn.execute("UPDATE fag SET sprak = 'Bokmål' WHERE sprak IS NULL", [])?;
    }
    // Grupperer flere ukesrader i samme «periodeplan». Alle uker med samme
    // periode_id (for samme fag/år) deler innhold: redigering av én uke
    // propageres til de andre. Innholdet ligger fortsatt i hver planer-rad.
    if !column_exists(conn, "planer", "periode_id")? {
        conn.execute("ALTER TABLE planer ADD COLUMN periode_id INTEGER", [])?;
    }
    Ok(())
}

/// Åpner databasen, og oppretter filen hvis den ikke finnes.
pub fn init_db(path: &Path) -> rusqlite::Result<()> {
    let conn = Connection::open(path)?;
    ensure_schema(&conn)
}

/// Oppretter aldri filen: er databasen borte (OneDrive ikke startet, disk koblet fra), skal det gi en feil
/// og ikke en ny, tom database.
pub fn get_connection() -> rusqlite::Result<Connection> {
    let sti = get_active_db_path().ok_or_else(|| rusqlite::Error::InvalidPath(get_config_file()))?;
    let conn = Connection::open_with_flags(sti, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    Ok(conn)
}

pub fn safe_json_load(value: Option<String>) -> Vec<String> {
    match value {
        Some(s) if !s.is_empty() && s != "null" => serde_json::from_str(&s).unwrap_or_default(),
        _ => Vec::new(),
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Fag {
    pub navn: String,
    pub dager: Vec<String>,
    pub leksedager: Vec<String>,
    pub skoleaar: String,
    pub sprak: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Plan {
    pub id: i64,
    pub uke: i64,
    #[serde(rename = "år")]
    pub ar: i64,
    pub fag: String,
    pub tema: Option<String>,
    pub aktivitet: Option<String>,
    pub arbeidskrav: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PlanForrige {
    pub id: i64,
    pub uke: i64,
    #[serde(rename = "år")]
    pub ar: i64,
    pub fag: String,
    pub tema: Option<String>,
    pub aktivitet: Option<String>,
    pub arbeidskrav: Option<String>,
    #[serde(rename = "visningsUke")]
    pub visnings_uke: i64,
}

/// Plan med periodetilhørighet, brukt av stabelvisningen (flere uker under hverandre).
#[derive(Debug, Serialize)]
pub struct PlanStabel {
    pub id: i64,
    pub uke: i64,
    #[serde(rename = "år")]
    pub ar: i64,
    pub fag: String,
    pub tema: Option<String>,
    pub aktivitet: Option<String>,
    pub arbeidskrav: Option<String>,
    #[serde(rename = "periodeId")]
    pub periode_id: Option<i64>,
    #[serde(rename = "periodeStart")]
    pub periode_start: Option<i64>,
    #[serde(rename = "periodeSlutt")]
    pub periode_slutt: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PeriodeInfo {
    #[serde(rename = "periodeId")]
    pub periode_id: i64,
    #[serde(rename = "startUke")]
    pub start_uke: i64,
    #[serde(rename = "sluttUke")]
    pub slutt_uke: i64,
}

#[derive(Debug, Serialize)]
pub struct TidslinjeItem {
    pub uke: i64,
    #[serde(rename = "år")]
    pub ar: i64,
    pub tema: Option<String>,
}
