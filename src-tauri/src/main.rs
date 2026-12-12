#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod lexicon;
mod recovery;
mod source;
mod storage;

use lexicon::{build_xml, diff_lexicons, new_lexicon, parse_xml, DiffOptions};
use source::{resolve_source, Source};
use std::fs;
use std::sync::Mutex;
use tauri::State;

// State to track modified status (used for close confirmation)
struct AppState {
    modified: Mutex<bool>,
}

#[tauri::command]
async fn open_file() -> Result<Option<serde_json::Value>, String> {
    println!("Backend: open_file command received");
    let task = rfd::AsyncFileDialog::new()
        .add_filter("XML files", &["xml"])
        .add_filter("All files", &["*"])
        .pick_file();

    let file = task.await;

    if let Some(file_handle) = file {
        let path = file_handle.path().to_owned();
        let (content, version) = storage::read(&path).map_err(|e| e.to_string())?;

        let path_str = path.to_string_lossy().to_string();
        let res = serde_json::json!({
            "filePath": path_str,
            "version": version,
            "content": content
        });
        Ok(Some(res))
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn parse_xml_command(content: String) -> Result<serde_json::Value, String> {
    lexicon::validate::parse_document(&content)?;
    parse_xml(&content).map_err(|e| e.to_string())
}

#[tauri::command]
fn build_xml_command(data: serde_json::Value) -> Result<String, String> {
    build_xml(&data).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_lexicon_command(name: String, language: String) -> Result<serde_json::Value, String> {
    Ok(new_lexicon(&name, &language))
}

#[tauri::command]
async fn save_file_dialog_command() -> Result<Option<String>, String> {
    let task = rfd::AsyncFileDialog::new()
        .add_filter("XML files", &["xml"])
        .add_filter("All files", &["*"])
        .save_file();

    let file = task.await;

    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn save_file_command(
    file_path: String,
    content: String,
    expected_version: Option<String>,
    allow_incomplete: bool,
) -> Result<storage::SaveResult, String> {
    storage::save(
        std::path::Path::new(&file_path),
        &content,
        expected_version.as_deref(),
        allow_incomplete,
    )
}

#[tauri::command]
fn save_table_preferences(file_path: String, table: serde_json::Value) -> Result<(), String> {
    use std::io::{ErrorKind, Write};

    let path = std::path::Path::new(&file_path).with_file_name(".lexicon-view.json");
    let mut config = match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(content.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("Invalid .lexicon-view.json: {e}"))?,
        Err(e) if e.kind() == ErrorKind::NotFound => serde_json::json!({}),
        Err(e) => return Err(e.to_string()),
    };
    let object = config
        .as_object_mut()
        .ok_or("Expected a JSON object in .lexicon-view.json")?;
    object.insert("table".into(), table);
    let mut output =
        tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut output, &config).map_err(|e| e.to_string())?;
    output.write_all(b"\n").map_err(|e| e.to_string())?;
    output.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn read_text_file(file_path: String) -> Result<String, String> {
    fs::read_to_string(&file_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_modified(modified: bool, state: State<AppState>) -> Result<bool, String> {
    if let Ok(mut m) = state.modified.lock() {
        *m = modified;
        Ok(modified)
    } else {
        Err("Failed to lock state".into())
    }
}

#[tauri::command]
async fn diff(
    left: Source,
    right: Source,
    options: DiffOptions,
) -> Result<serde_json::Value, String> {
    diff_lexicons(
        resolve_source(&left).map_err(|e| e.to_string())?,
        resolve_source(&right).map_err(|e| e.to_string())?,
        options,
    )
}

#[tauri::command]
async fn get_lexicon_from_source(source: Source) -> Result<serde_json::Value, String> {
    let lex = resolve_source(&source).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "lexicon": lex }))
}

// macOS's predefined Quit invokes terminate: directly, bypassing the
// CloseRequested handler. Route the menu and Cmd+Q through the main window.
#[cfg(target_os = "macos")]
fn application_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    if let Some(application) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        for (index, item) in application.items()?.iter().enumerate() {
            if let Some(default) = item.as_predefined_menuitem() {
                let title = default.text()?;
                if title == "Quit" || title.starts_with("Quit ") {
                    let quit = MenuItem::with_id(app, "quit-editor", title, true, Some("Cmd+Q"))?;
                    application.remove_at(index)?;
                    application.insert(&quit, index)?;
                    break;
                }
            }
        }
    }
    Ok(menu)
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(application_menu).on_menu_event(|app, event| {
        use tauri::Manager;
        if event.id() == "quit-editor" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        }
    });

    builder
        .manage(Mutex::new(None::<recovery::Slot>))
        .manage(AppState {
            modified: Mutex::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            open_file,
            recovery::start_recovery,
            recovery::write_recovery,
            parse_xml_command,
            build_xml_command,
            create_lexicon_command,
            save_file_dialog_command,
            save_file_command,
            read_text_file,
            save_table_preferences,
            set_modified,
            diff,
            get_lexicon_from_source
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod preference_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_table_preferences_without_changing_xml_or_overwriting_invalid_json() {
        let directory = tempfile::tempdir().unwrap();
        let xml = directory.path().join("lexicon.xml");
        let sidecar = directory.path().join(".lexicon-view.json");
        fs::write(&xml, "<lexicon/>").unwrap();
        let path = xml.to_str().unwrap();
        let table = json!({"columns": ["variants"], "expandMultiValue": true});
        save_table_preferences(path.into(), table.clone()).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&sidecar).unwrap()).unwrap(),
            json!({"table": table})
        );
        fs::write(&sidecar, r#"{"parsers":{"example":{}},"other":17}"#).unwrap();
        save_table_preferences(path.into(), table.clone()).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&sidecar).unwrap()).unwrap(),
            json!({"parsers":{"example":{}}, "other":17, "table":table})
        );
        fs::write(&sidecar, "{invalid").unwrap();
        assert!(save_table_preferences(path.into(), table).is_err());
        assert_eq!(fs::read_to_string(sidecar).unwrap(), "{invalid");
        assert_eq!(fs::read_to_string(xml).unwrap(), "<lexicon/>");
    }
}
