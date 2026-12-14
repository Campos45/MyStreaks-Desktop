use crate::commands::{self, AppState};
use chrono::{Datelike, Local, Timelike};
use std::collections::HashSet;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

fn streak_reminder_title(lang: &str) -> &'static str {
    match lang {
        "en" => "Streak Reminder 🔥",
        "es" => "Recordatorio de Racha 🔥",
        "it" => "Promemoria Serie 🔥",
        "de" => "Streak-Erinnerung 🔥",
        "tr" => "Seri Hatırlatıcısı 🔥",
        _ => "Lembrete de Streak 🔥",
    }
}

fn task_reminder_title(lang: &str, mins_before: i32) -> String {
    if mins_before > 0 {
        match lang {
            "en" => format!("Starts in {mins_before} min ⏰"),
            "es" => format!("Empieza en {mins_before} min ⏰"),
            "it" => format!("Inizia tra {mins_before} min ⏰"),
            "de" => format!("Startet in {mins_before} Min. ⏰"),
            "tr" => format!("{mins_before} dk içinde başlıyor ⏰"),
            _ => format!("Começa em {mins_before} min ⏰"),
        }
    } else {
        match lang {
            "en" => "Task Due ⏳".to_string(),
            "es" => "Vencimiento de Tarea ⏳".to_string(),
            "it" => "Scadenza Attività ⏳".to_string(),
            "de" => "Aufgabe fällig ⏳".to_string(),
            "tr" => "Görev Zamanı ⏳".to_string(),
            _ => "Prazo de Tarefa ⏳".to_string(),
        }
    }
}

pub fn start_notification_scheduler(app: AppHandle) {
    thread::spawn(move || {
        let mut sent_keys: HashSet<String> = HashSet::new();

        loop {
            thread::sleep(Duration::from_secs(30));

            let state = app.state::<AppState>();
            let lang = state
                .language
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "pt".to_string());
            let now = Local::now();
            let now_ms = now.timestamp_millis();
            let cur_hour = now.hour() as i32;
            let cur_min = now.minute() as i32;
            let weekday_num = now.weekday().number_from_monday() as i32;
            let day_of_month = now.day() as i32;
            let minute_bucket = now.format("%Y-%m-%d %H:%M").to_string();

            let mut to_notify: Vec<(String, String, String)> = Vec::new();

            if let Ok(guard) = state.db.lock() {
                if let Some(conn) = guard.as_ref() {
                    // 1. Check Streak reminders matching current hour:minute, notify_days, and not yet completed
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT sync_id, name, type, completed_dates_json, notify_days_json FROM streaks
                         WHERE deleted_at IS NULL AND is_archived = 0
                           AND remind_hour = ?1 AND remind_minute = ?2",
                    ) {
                        if let Ok(rows) = stmt.query_map([cur_hour, cur_min], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, String>(3)?,
                                r.get::<_, String>(4)?,
                            ))
                        }) {
                            for (sync_id, name, stype, completed_json, notify_json) in rows.flatten() {
                                let notify_days: Vec<i32> =
                                    serde_json::from_str(&notify_json).unwrap_or_default();
                                if !notify_days.is_empty() {
                                    let target_day = if stype == "M" {
                                        day_of_month
                                    } else {
                                        weekday_num
                                    };
                                    if !notify_days.contains(&target_day) {
                                        continue;
                                    }
                                }

                                let completed_dates: Vec<i64> =
                                    serde_json::from_str(&completed_json).unwrap_or_default();
                                let (_, is_done) =
                                    commands::compute_streak_metrics(&completed_dates, &stype);
                                if is_done {
                                    continue;
                                }

                                let key = format!("streak:{}:{}", sync_id, minute_bucket);
                                if !sent_keys.contains(&key) {
                                    sent_keys.insert(key);
                                    to_notify.push((
                                        streak_reminder_title(&lang).to_string(),
                                        name,
                                        sync_id,
                                    ));
                                }
                            }
                        }
                    }

                    // 2. Check Task / Week reminders within the current 60s window
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT sync_id, name, due_date, COALESCE(reminder_minutes_before, 0)
                         FROM tasks
                         WHERE deleted_at IS NULL AND is_archived = 0 AND is_completed = 0
                           AND due_date IS NOT NULL AND is_all_day = 0",
                    ) {
                        if let Ok(rows) = stmt.query_map([], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, i64>(2)?,
                                r.get::<_, i32>(3)?,
                            ))
                        }) {
                            for (sync_id, name, due_ms, mins_before) in rows.flatten() {
                                let trigger_ms = due_ms - (mins_before as i64) * 60_000;
                                if now_ms >= trigger_ms && now_ms < trigger_ms + 30_000 {
                                    let key = format!("task:{}:{}:{}", sync_id, trigger_ms, minute_bucket);
                                    if !sent_keys.contains(&key) {
                                        sent_keys.insert(key);
                                        let title = task_reminder_title(&lang, mins_before);
                                        to_notify.push((title, name, sync_id));
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Retain only keys matching the current minute bucket so expired alerts never re-fire within the same minute
            if sent_keys.len() > 100 {
                sent_keys.retain(|k| k.ends_with(&minute_bucket));
            }

            for (title, body, _) in to_notify {
                let _ = app.notification().builder().title(title).body(body).show();
            }
        }
    });
}
