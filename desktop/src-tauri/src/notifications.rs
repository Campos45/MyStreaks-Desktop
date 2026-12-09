use crate::commands::AppState;
use chrono::{Local, Timelike};
use std::collections::HashSet;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

pub fn start_notification_scheduler(app: AppHandle) {
    thread::spawn(move || {
        let mut sent_keys: HashSet<String> = HashSet::new();

        loop {
            thread::sleep(Duration::from_secs(30));

            let state = app.state::<AppState>();
            let now = Local::now();
            let now_ms = now.timestamp_millis();
            let cur_hour = now.hour() as i32;
            let cur_min = now.minute() as i32;
            let minute_bucket = now.format("%Y-%m-%d %H:%M").to_string();

            let mut to_notify: Vec<(String, String, String)> = Vec::new();

            if let Ok(guard) = state.db.lock() {
                if let Some(conn) = guard.as_ref() {
                    // 1. Check Streak daily reminders matching current hour:minute
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT sync_id, name FROM streaks
                         WHERE deleted_at IS NULL AND is_archived = 0
                           AND remind_hour = ?1 AND remind_minute = ?2",
                    ) {
                        if let Ok(rows) = stmt.query_map([cur_hour, cur_min], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                        }) {
                            for row in rows.flatten() {
                                let key = format!("streak:{}:{}", row.0, minute_bucket);
                                if !sent_keys.contains(&key) {
                                    sent_keys.insert(key);
                                    to_notify.push((
                                        "Lembrete de Streak 🔥".to_string(),
                                        row.1,
                                        row.0,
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
                           AND due_date IS NOT NULL",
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
                                if now_ms >= trigger_ms && now_ms < trigger_ms + 60_000 {
                                    let key = format!("task:{}:{}", sync_id, minute_bucket);
                                    if !sent_keys.contains(&key) {
                                        sent_keys.insert(key);
                                        let title = if mins_before > 0 {
                                            format!("Começa em {} min ⏰", mins_before)
                                        } else {
                                            "Prazo de Tarefa ⏳".to_string()
                                        };
                                        to_notify.push((title, name, sync_id));
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Keep cache bounded
            if sent_keys.len() > 500 {
                sent_keys.clear();
            }

            for (title, body, _) in to_notify {
                let _ = app.notification().builder().title(title).body(body).show();
            }
        }
    });
}
