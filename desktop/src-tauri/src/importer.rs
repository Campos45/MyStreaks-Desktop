use crate::crypto::deterministic_sync_id;
use chrono::{Local, TimeZone};
use rusqlite::{params, Connection};
use serde::{Deserialize, Deserializer, Serialize};
use std::fs;
use std::path::Path;

fn de_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    let opt = Option::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidBackup {
    pub tags: Option<Vec<AndroidTag>>,
    pub tasks: Option<Vec<AndroidTask>>,
    pub streaks: Option<Vec<AndroidStreak>>,
    pub lists: Option<Vec<AndroidList>>,
    pub diary_entries: Option<Vec<AndroidDiaryEntry>>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidTag {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub name: String,
    #[serde(deserialize_with = "de_null_default")]
    pub color: String,
    #[serde(rename = "type")]
    pub tag_type: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidSubTask {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub name: String,
    #[serde(deserialize_with = "de_null_default")]
    pub is_completed: bool,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidTask {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub name: String,
    #[serde(deserialize_with = "de_null_default")]
    pub is_completed: bool,
    pub completion_date: Option<i64>,
    #[serde(deserialize_with = "de_null_default")]
    pub sub_tasks: Vec<AndroidSubTask>,
    #[serde(deserialize_with = "de_null_default")]
    pub priority: i32,
    pub tag: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub order_index: i32,
    pub notes: Option<String>,
    pub due_date: Option<i64>,
    pub end_date: Option<i64>,
    pub reminder_minutes_before: Option<i32>,
    pub recurrence_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub is_archived: bool,
    pub completion_note: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub is_all_day: bool,
}

#[derive(Debug, Deserialize, Serialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidStreakRecord {
    #[serde(deserialize_with = "de_null_default")]
    pub count: i32,
    #[serde(deserialize_with = "de_null_default")]
    pub start_date: i64,
    #[serde(deserialize_with = "de_null_default")]
    pub end_date: i64,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidStreak {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub name: String,
    #[serde(rename = "type", deserialize_with = "de_null_default")]
    pub streak_type: String,
    #[serde(deserialize_with = "de_null_default")]
    pub is_archived: bool,
    #[serde(deserialize_with = "de_null_default")]
    pub order_index: i32,
    pub remind_hour: Option<i32>,
    pub remind_minute: Option<i32>,
    pub tag: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub completed_dates: Vec<i64>,
    #[serde(deserialize_with = "de_null_default")]
    pub notify_days: Vec<i32>,
    #[serde(deserialize_with = "de_null_default")]
    pub history: Vec<AndroidStreakRecord>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidList {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub name: String,
    #[serde(deserialize_with = "de_null_default")]
    pub content: String,
    pub tag: Option<String>,
    pub background_color: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub is_pinned: bool,
    #[serde(deserialize_with = "de_null_default")]
    pub order_index: i32,
    #[serde(deserialize_with = "de_null_default")]
    pub is_archived: bool,
    pub checklist_json: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AndroidDiaryEntry {
    pub sync_id: Option<String>,
    #[serde(deserialize_with = "de_null_default")]
    pub date_millis: i64,
    #[serde(deserialize_with = "de_null_default")]
    pub content: String,
    pub mood: Option<String>,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct ImportSummary {
    pub tags: usize,
    pub streaks: usize,
    pub tasks: usize,
    pub lists: usize,
    pub diary_entries: usize,
}

fn millis_to_iso_date(millis: i64) -> String {
    match Local.timestamp_millis_opt(millis).single() {
        Some(dt) => dt.format("%Y-%m-%d").to_string(),
        None => "1970-01-01".to_string(),
    }
}

pub fn import_backup_file(conn: &mut Connection, path: &Path) -> Result<ImportSummary, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("Erro ao ler ficheiro JSON: {e}"))?;
    import_backup_json(conn, &raw)
}

pub fn import_backup_json(conn: &mut Connection, raw: &str) -> Result<ImportSummary, String> {
    let backup: AndroidBackup =
        serde_json::from_str(raw).map_err(|e| format!("JSON inválido: {e}"))?;

    let now = chrono::Utc::now().timestamp_millis();
    let tx = conn
        .transaction()
        .map_err(|e| format!("Erro ao iniciar transação: {e}"))?;

    let mut summary = ImportSummary {
        tags: 0,
        streaks: 0,
        tasks: 0,
        lists: 0,
        diary_entries: 0,
    };

    if let Some(tags) = backup.tags {
        for tag in tags {
            if tag.name.trim().is_empty() {
                continue;
            }
            let color = if tag.color.trim().is_empty() {
                "#757575"
            } else {
                tag.color.trim()
            };
            let types: Vec<&str> = match tag.tag_type.as_deref() {
                Some(t) if !t.trim().is_empty() => vec![t],
                _ => vec!["S", "T", "L"],
            };
            let types_len = types.len();
            for t in types {
                let sync_id = tag
                    .sync_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && types_len == 1)
                    .map(String::from)
                    .unwrap_or_else(|| deterministic_sync_id("tag", &format!("{}:{}", t, tag.name)));
                tx.execute(
                    "INSERT INTO tags (sync_id, name, color, type, updated_at, is_dirty)
                     VALUES (?1, ?2, ?3, ?4, ?5, 1)
                     ON CONFLICT(sync_id) DO UPDATE SET
                        name = excluded.name,
                        color = excluded.color,
                        type = excluded.type,
                        updated_at = excluded.updated_at,
                        deleted_at = NULL,
                        is_dirty = 1",
                    params![sync_id, tag.name.trim(), color, t, now],
                )
                .map_err(|e| format!("Erro ao importar tag: {e}"))?;
                summary.tags += 1;
            }
        }
    }

    if let Some(streaks) = backup.streaks {
        for s in streaks {
            if s.name.trim().is_empty() {
                continue;
            }
            let stype = if s.streak_type.is_empty() { "D" } else { &s.streak_type };
            let sync_id = s
                .sync_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(String::from)
                .unwrap_or_else(|| deterministic_sync_id("streak", &format!("{}:{}", stype, s.name)));
            let completed_json = serde_json::to_string(&s.completed_dates).unwrap_or("[]".into());
            let notify_json = serde_json::to_string(&s.notify_days).unwrap_or("[]".into());
            let history_json = serde_json::to_string(&s.history).unwrap_or("[]".into());

            tx.execute(
                "INSERT INTO streaks (
                    sync_id, name, type, is_archived, order_index,
                    remind_hour, remind_minute, tag,
                    completed_dates_json, notify_days_json, history_json,
                    updated_at, is_dirty
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name,
                    type = excluded.type,
                    is_archived = excluded.is_archived,
                    order_index = excluded.order_index,
                    remind_hour = excluded.remind_hour,
                    remind_minute = excluded.remind_minute,
                    tag = excluded.tag,
                    completed_dates_json = excluded.completed_dates_json,
                    notify_days_json = excluded.notify_days_json,
                    history_json = excluded.history_json,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    is_dirty = 1",
                params![
                    sync_id,
                    s.name.trim(),
                    stype,
                    s.is_archived as i32,
                    s.order_index,
                    s.remind_hour,
                    s.remind_minute,
                    s.tag,
                    completed_json,
                    notify_json,
                    history_json,
                    now
                ],
            )
            .map_err(|e| format!("Erro ao importar streak: {e}"))?;
            summary.streaks += 1;
        }
    }

    if let Some(tasks) = backup.tasks {
        for t in tasks {
            if t.name.trim().is_empty() {
                continue;
            }
            let natural_key = format!(
                "{}:{}:{}",
                t.name,
                t.due_date.unwrap_or(0),
                t.order_index
            );
            let task_sync_id = t
                .sync_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(String::from)
                .unwrap_or_else(|| deterministic_sync_id("task", &natural_key));
            let priority = if t.priority <= 0 { 3 } else { t.priority.clamp(1, 5) };

            tx.execute(
                "INSERT INTO tasks (
                    sync_id, name, is_completed, completion_date, priority,
                    tag, order_index, notes, due_date, end_date,
                    reminder_minutes_before, recurrence_id, is_archived,
                    completion_note, is_all_day, updated_at, is_dirty
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 1)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name,
                    is_completed = excluded.is_completed,
                    completion_date = excluded.completion_date,
                    priority = excluded.priority,
                    tag = excluded.tag,
                    order_index = excluded.order_index,
                    notes = excluded.notes,
                    due_date = excluded.due_date,
                    end_date = excluded.end_date,
                    reminder_minutes_before = excluded.reminder_minutes_before,
                    recurrence_id = excluded.recurrence_id,
                    is_archived = excluded.is_archived,
                    completion_note = excluded.completion_note,
                    is_all_day = excluded.is_all_day,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    is_dirty = 1",
                params![
                    task_sync_id,
                    t.name.trim(),
                    t.is_completed as i32,
                    t.completion_date,
                    priority,
                    t.tag,
                    t.order_index,
                    t.notes,
                    t.due_date,
                    t.end_date,
                    t.reminder_minutes_before,
                    t.recurrence_id,
                    t.is_archived as i32,
                    t.completion_note,
                    t.is_all_day as i32,
                    now
                ],
            )
            .map_err(|e| format!("Erro ao importar tarefa: {e}"))?;

            for (idx, sub) in t.sub_tasks.into_iter().enumerate() {
                if sub.name.trim().is_empty() {
                    continue;
                }
                let sub_sync_id = sub
                    .sync_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| {
                        deterministic_sync_id("subtask", &format!("{task_sync_id}:{idx}:{}", sub.name))
                    });
                tx.execute(
                    "INSERT INTO subtasks (sync_id, task_sync_id, name, is_completed, order_index, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(sync_id) DO UPDATE SET
                        name = excluded.name,
                        is_completed = excluded.is_completed,
                        order_index = excluded.order_index,
                        updated_at = excluded.updated_at,
                        deleted_at = NULL",
                    params![
                        sub_sync_id,
                        task_sync_id,
                        sub.name.trim(),
                        sub.is_completed as i32,
                        idx as i32,
                        now
                    ],
                )
                .map_err(|e| format!("Erro ao importar subtarefa: {e}"))?;
            }
            summary.tasks += 1;
        }
    }

    if let Some(lists) = backup.lists {
        for l in lists {
            let title = if l.name.trim().is_empty() {
                "Sem título"
            } else {
                l.name.trim()
            };
            let sync_id = l
                .sync_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(String::from)
                .unwrap_or_else(|| deterministic_sync_id("list", &format!("{}:{}", title, l.order_index)));
            let checklist_json = l
                .checklist_json
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("[]");
            tx.execute(
                "INSERT INTO lists (
                    sync_id, name, content, tag, background_color,
                    is_pinned, order_index, is_archived, checklist_json, updated_at, is_dirty
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name,
                    content = excluded.content,
                    tag = excluded.tag,
                    background_color = excluded.background_color,
                    is_pinned = excluded.is_pinned,
                    order_index = excluded.order_index,
                    is_archived = excluded.is_archived,
                    checklist_json = excluded.checklist_json,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    is_dirty = 1",
                params![
                    sync_id,
                    title,
                    l.content,
                    l.tag,
                    l.background_color,
                    l.is_pinned as i32,
                    l.order_index,
                    l.is_archived as i32,
                    checklist_json,
                    now
                ],
            )
            .map_err(|e| format!("Erro ao importar lista: {e}"))?;
            summary.lists += 1;
        }
    }

    if let Some(entries) = backup.diary_entries {
        for d in entries {
            let date_iso = millis_to_iso_date(d.date_millis);
            let mut sync_id = d
                .sync_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(String::from)
                .unwrap_or_else(|| deterministic_sync_id("diary", &date_iso));
            let conflict_date: Option<String> = tx
                .query_row(
                    "SELECT date_iso FROM diary_entries WHERE sync_id = ?1 LIMIT 1",
                    params![sync_id],
                    |r| r.get(0),
                )
                .ok();
            if let Some(existing_date) = conflict_date {
                if existing_date != date_iso {
                    sync_id = uuid::Uuid::new_v4().to_string();
                }
            }
            let updated_at = d.updated_at.unwrap_or(now);
            tx.execute(
                "INSERT INTO diary_entries (sync_id, date_iso, content, mood, updated_at, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1)
                 ON CONFLICT(date_iso) DO UPDATE SET
                    content = excluded.content,
                    mood = COALESCE(excluded.mood, diary_entries.mood),
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    is_dirty = 1",
                params![sync_id, date_iso, d.content, d.mood, updated_at],
            )
            .map_err(|e| format!("Erro ao importar diário: {e}"))?;
            summary.diary_entries += 1;
        }
    }

    tx.commit()
        .map_err(|e| format!("Erro ao gravar importação: {e}"))?;

    Ok(summary)
}

fn iso_date_to_millis(date_iso: &str) -> i64 {
    if let Ok(nd) = chrono::NaiveDate::parse_from_str(date_iso, "%Y-%m-%d") {
        // Use 12:00:00 midday with earliest() fallback to avoid DST midnight gaps returning 0
        if let Some(naive_dt) = nd.and_hms_opt(12, 0, 0) {
            if let Some(local_dt) = Local.from_local_datetime(&naive_dt).earliest() {
                return local_dt.timestamp_millis();
            }
        }
    }
    0
}

pub fn export_backup_file(conn: &Connection, path: &Path) -> Result<(), String> {
    let json = export_backup_json(conn)?;
    fs::write(path, json).map_err(|e| format!("Erro ao gravar ficheiro JSON: {e}"))?;
    Ok(())
}

pub fn export_backup_json(conn: &Connection) -> Result<String, String> {
    let mut tags = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT sync_id, name, color, type FROM tags WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AndroidTag {
                    sync_id: Some(r.get(0)?),
                    name: r.get(1)?,
                    color: r.get(2)?,
                    tag_type: Some(r.get(3)?),
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            tags.push(row);
        }
    }

    let mut streaks = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT sync_id, name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json, history_json
                 FROM streaks WHERE deleted_at IS NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let completed_json: String = r.get(8)?;
                let notify_json: String = r.get(9)?;
                let history_json: String = r.get(10)?;
                Ok(AndroidStreak {
                    sync_id: Some(r.get(0)?),
                    name: r.get(1)?,
                    streak_type: r.get(2)?,
                    is_archived: r.get::<_, i32>(3)? != 0,
                    order_index: r.get(4)?,
                    remind_hour: r.get(5)?,
                    remind_minute: r.get(6)?,
                    tag: r.get(7)?,
                    completed_dates: serde_json::from_str(&completed_json).unwrap_or_default(),
                    notify_days: serde_json::from_str(&notify_json).unwrap_or_default(),
                    history: serde_json::from_str(&history_json).unwrap_or_default(),
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            streaks.push(row);
        }
    }

    let mut tasks = Vec::new();
    {
        let mut sub_map: std::collections::HashMap<String, Vec<AndroidSubTask>> =
            std::collections::HashMap::new();
        {
            let mut sub_stmt = conn
                .prepare("SELECT task_sync_id, sync_id, name, is_completed FROM subtasks WHERE deleted_at IS NULL ORDER BY order_index ASC")
                .map_err(|e| e.to_string())?;
            let sub_rows = sub_stmt
                .query_map([], |sr| {
                    Ok((
                        sr.get::<_, String>(0)?,
                        AndroidSubTask {
                            sync_id: Some(sr.get(1)?),
                            name: sr.get(2)?,
                            is_completed: sr.get::<_, i32>(3)? != 0,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (task_sid, sub) in sub_rows.flatten() {
                sub_map.entry(task_sid).or_default().push(sub);
            }
        }

        let mut stmt = conn
            .prepare(
                "SELECT sync_id, name, is_completed, completion_date, priority, tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
                 FROM tasks WHERE deleted_at IS NULL",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                let sync_id: String = r.get(0)?;
                Ok(AndroidTask {
                    sync_id: Some(sync_id),
                    name: r.get(1)?,
                    is_completed: r.get::<_, i32>(2)? != 0,
                    completion_date: r.get(3)?,
                    sub_tasks: Vec::new(),
                    priority: r.get(4)?,
                    tag: r.get(5)?,
                    order_index: r.get(6)?,
                    notes: r.get(7)?,
                    due_date: r.get(8)?,
                    end_date: r.get(9)?,
                    reminder_minutes_before: r.get(10)?,
                    recurrence_id: r.get(11)?,
                    is_archived: r.get::<_, i32>(12)? != 0,
                    completion_note: r.get(13)?,
                    is_all_day: r.get::<_, i32>(14)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;

        for mut task in rows.flatten() {
            if let Some(ref sid) = task.sync_id {
                task.sub_tasks = sub_map.remove(sid).unwrap_or_default();
            }
            tasks.push(task);
        }
    }

    let mut lists = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived, checklist_json FROM lists WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AndroidList {
                    sync_id: Some(r.get(0)?),
                    name: r.get(1)?,
                    content: r.get(2)?,
                    tag: r.get(3)?,
                    background_color: r.get(4)?,
                    is_pinned: r.get::<_, i32>(5)? != 0,
                    order_index: r.get(6)?,
                    is_archived: r.get::<_, i32>(7)? != 0,
                    checklist_json: Some(r.get::<_, String>(8)?),
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            lists.push(row);
        }
    }

    let mut diary_entries = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT sync_id, date_iso, content, mood, updated_at FROM diary_entries WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let date_iso: String = r.get(1)?;
                Ok(AndroidDiaryEntry {
                    sync_id: Some(r.get(0)?),
                    date_millis: iso_date_to_millis(&date_iso),
                    content: r.get(2)?,
                    mood: r.get(3)?,
                    updated_at: Some(r.get(4)?),
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            diary_entries.push(row);
        }
    }

    let backup = AndroidBackup {
        tags: Some(tags),
        tasks: Some(tasks),
        streaks: Some(streaks),
        lists: Some(lists),
        diary_entries: Some(diary_entries),
    };
    let json = serde_json::to_string_pretty(&backup).map_err(|e| e.to_string())?;
    Ok(json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_bytes;
    use crate::db::open_encrypted_db;
    use uuid::Uuid;

    #[test]
    fn import_handles_nulls_and_is_idempotent_with_roundtrip_export() {
        let dir = std::env::temp_dir().join(format!("mystreaks_imp_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("test.db");
        let import_path = dir.join("backup.json");
        let export_path = dir.join("export.json");

        let dek = random_bytes::<32>();
        let mut conn = open_encrypted_db(&db_path, &dek).unwrap();

        let sample_json = r##"{
            "tags": [{"name": "Saúde", "color": "#4CAF50", "type": "S"}],
            "streaks": [{
                "name": "Água 2L",
                "type": "D",
                "completedDates": null,
                "notifyDays": null,
                "history": null
            }],
            "tasks": [{
                "name": "Comprar café",
                "priority": 1,
                "subTasks": null,
                "notes": "Moído"
            }, {
                "name": "Projeto",
                "priority": 2,
                "subTasks": [{"name": "Passo 1", "isCompleted": true}]
            }],
            "lists": [{
                "name": "Ideias",
                "content": "<b>Texto</b>",
                "isPinned": true
            }],
            "diaryEntries": [{
                "dateMillis": 1733702400000,
                "content": "Bom dia!"
            }]
        }"##;
        fs::write(&import_path, sample_json).unwrap();

        let s1 = import_backup_file(&mut conn, &import_path).unwrap();
        assert_eq!(s1.tags, 1);
        assert_eq!(s1.streaks, 1);
        assert_eq!(s1.tasks, 2);
        assert_eq!(s1.lists, 1);
        assert_eq!(s1.diary_entries, 1);

        // Re-importing same backup must update in place without duplicating rows
        import_backup_file(&mut conn, &import_path).unwrap();
        let task_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(task_count, 2);

        // Export and verify valid JSON roundtrip
        export_backup_file(&conn, &export_path).unwrap();
        let exported_raw = fs::read_to_string(&export_path).unwrap();
        let parsed: AndroidBackup = serde_json::from_str(&exported_raw).unwrap();
        assert_eq!(parsed.tasks.unwrap().len(), 2);
        assert_eq!(parsed.streaks.unwrap().len(), 1);

        let _ = fs::remove_dir_all(dir);
    }
}
