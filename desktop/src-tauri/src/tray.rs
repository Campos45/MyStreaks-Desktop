use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent, Wry,
};

pub struct TrayMenuState {
    pub show_item: MenuItem<Wry>,
    pub quit_item: MenuItem<Wry>,
}

fn tray_labels(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "en" => ("Open MyStreaks", "Quit"),
        "es" => ("Abrir MyStreaks", "Salir"),
        "it" => ("Apri MyStreaks", "Esci"),
        "de" => ("MyStreaks öffnen", "Beenden"),
        "tr" => ("MyStreaks'i Aç", "Çıkış"),
        _ => ("Abrir MyStreaks", "Sair"),
    }
}

pub fn update_tray_language(app: &AppHandle, lang: &str) {
    if let Some(tray_state) = app.try_state::<TrayMenuState>() {
        let (show_label, quit_label) = tray_labels(lang);
        let _ = tray_state.show_item.set_text(show_label);
        let _ = tray_state.quit_item.set_text(quit_label);
    }
}

pub fn setup_tray(app: &AppHandle, lang: &str) -> tauri::Result<()> {
    let (show_label, quit_label) = tray_labels(lang);
    let show_item = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    app.manage(TrayMenuState {
        show_item,
        quit_item,
    });

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

pub fn handle_window_close_to_tray(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        let _ = window.hide();
        api.prevent_close();
    }
}
