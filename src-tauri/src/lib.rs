mod commands;
mod db;
mod dialog;
mod pdf_export;

use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
fn app_minimize(window: Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn app_maximize(window: Window) {
    if let Ok(is_max) = window.is_maximized() {
        if is_max {
            let _ = window.unmaximize();
        } else {
            let _ = window.maximize();
        }
    }
}

#[tauri::command]
fn app_close(app: AppHandle) {
    app.exit(0);
}

// async: eiervinduet må svare mens Windows-dialogen er åpen, så den kan ikke kjøre på hovedtråden.
#[tauri::command(async)]
fn open_db_dialog(app: AppHandle, window: Window) -> Option<String> {
    dialog::sentrer_neste(&window);
    let file = app.dialog().file().set_parent(&window).add_filter("Database", &["db"]).blocking_pick_file();
    file.and_then(|p| match p {
        tauri_plugin_dialog::FilePath::Path(path) => Some(path.to_string_lossy().to_string()),
        _ => None,
    })
}

#[tauri::command(async)]
fn save_db_dialog(app: AppHandle, window: Window, tittel: String) -> Option<String> {
    dialog::sentrer_neste(&window);
    let file = app.dialog()
        .file()
        .set_parent(&window)
        .set_title(tittel)
        .set_file_name("ukeplaner_database.db")
        .add_filter("Database", &["db"])
        .blocking_save_file();
    file.and_then(|p| match p {
        tauri_plugin_dialog::FilePath::Path(path) => Some(path.to_string_lossy().to_string()),
        _ => None,
    })
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    tauri::process::restart(&app.env());
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            app_minimize,
            app_maximize,
            app_close,
            open_db_dialog,
            save_db_dialog,
            restart_app,
            commands::get_db_path,
            commands::er_dev,
            commands::db_status,
            commands::set_db_path,
            commands::move_db,
            commands::open_export_folder,
            commands::hent_fag,
            commands::lagre_nytt_fag,
            commands::la_fag_folge_programmet,
            commands::endre_navn_fag,
            commands::slett_fag,
            commands::eksporter_fag,
            commands::importer_fag,
            commands::hent_plan,
            commands::hent_forrige_plan,
            commands::hent_planer_stabel,
            commands::hent_planer_for_fag,
            commands::lagre_plan,
            commands::hent_innstillinger,
            commands::lagre_innstilling,
            commands::slett_innstilling,
            commands::hent_periode_for_uke,
            commands::sjekk_periode_kollisjon,
            commands::opprett_periode,
            commands::endre_periode,
            commands::koble_fra_periode,
            commands::los_uke_fra_periode,
            commands::propager_til_periode,
            pdf_export::lagre_forhandsvisning_som_pdf,
            pdf_export::vis_pdf_i_utforsker,
            pdf_export::apne_pdf_fil,
        ])
        .run(tauri::generate_context!())
        .expect("Feil under kjøring av Tauri-applikasjon");
}
