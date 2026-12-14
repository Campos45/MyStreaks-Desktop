use rusqlite::Connection;
use std::path::Path;

pub fn open_encrypted_db(db_path: &Path, dek: &[u8; 32]) -> Result<Connection, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("SQLCipher open error: {e}"))?;
    let hex_key = hex::encode(dek);
    conn.execute_batch(&format!("PRAGMA key = \"x'{hex_key}'\";"))
        .map_err(|e| format!("SQLCipher key error: {e}"))?;

    // Verify key works and initialize sync-ready schema
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;

        CREATE TABLE IF NOT EXISTS streaks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'D',
            is_archived INTEGER NOT NULL DEFAULT 0,
            order_index INTEGER NOT NULL DEFAULT 0,
            remind_hour INTEGER,
            remind_minute INTEGER,
            tag TEXT,
            completed_dates_json TEXT NOT NULL DEFAULT '[]',
            notify_days_json TEXT NOT NULL DEFAULT '[]',
            history_json TEXT NOT NULL DEFAULT '[]',
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            base_revision INTEGER NOT NULL DEFAULT 0,
            is_dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            is_completed INTEGER NOT NULL DEFAULT 0,
            completion_date INTEGER,
            priority INTEGER NOT NULL DEFAULT 3,
            tag TEXT,
            order_index INTEGER NOT NULL DEFAULT 0,
            notes TEXT,
            due_date INTEGER,
            end_date INTEGER,
            reminder_minutes_before INTEGER,
            recurrence_id TEXT,
            is_archived INTEGER NOT NULL DEFAULT 0,
            completion_note TEXT,
            is_all_day INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            base_revision INTEGER NOT NULL DEFAULT 0,
            is_dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS subtasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            task_sync_id TEXT NOT NULL,
            name TEXT NOT NULL,
            is_completed INTEGER NOT NULL DEFAULT 0,
            order_index INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            FOREIGN KEY (task_sync_id) REFERENCES tasks(sync_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS lists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            tag TEXT,
            background_color TEXT,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            order_index INTEGER NOT NULL DEFAULT 0,
            is_archived INTEGER NOT NULL DEFAULT 0,
            checklist_json TEXT NOT NULL DEFAULT '[]',
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            base_revision INTEGER NOT NULL DEFAULT 0,
            is_dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            color TEXT NOT NULL DEFAULT '#757575',
            type TEXT NOT NULL DEFAULT 'S',
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            base_revision INTEGER NOT NULL DEFAULT 0,
            is_dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS diary_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            date_iso TEXT NOT NULL UNIQUE,
            content TEXT NOT NULL DEFAULT '',
            mood TEXT,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            base_revision INTEGER NOT NULL DEFAULT 0,
            is_dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS app_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            type TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_conflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL,
            entity_sync_id TEXT NOT NULL,
            field_name TEXT NOT NULL,
            description TEXT NOT NULL,
            local_value TEXT,
            remote_value TEXT,
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_subtasks_task
            ON subtasks (task_sync_id, deleted_at, order_index);
        CREATE INDEX IF NOT EXISTS idx_tasks_active
            ON tasks (deleted_at, is_archived, due_date);
        CREATE INDEX IF NOT EXISTS idx_tasks_dirty
            ON tasks (is_dirty);
        CREATE INDEX IF NOT EXISTS idx_streaks_active
            ON streaks (deleted_at, is_archived);
        CREATE INDEX IF NOT EXISTS idx_streaks_dirty
            ON streaks (is_dirty);
        CREATE INDEX IF NOT EXISTS idx_lists_active
            ON lists (deleted_at, is_archived);
        CREATE INDEX IF NOT EXISTS idx_lists_dirty
            ON lists (is_dirty);
        CREATE INDEX IF NOT EXISTS idx_tags_deleted
            ON tags (deleted_at);
        CREATE INDEX IF NOT EXISTS idx_tags_dirty
            ON tags (is_dirty);
        CREATE INDEX IF NOT EXISTS idx_diary_deleted
            ON diary_entries (deleted_at);
        CREATE INDEX IF NOT EXISTS idx_diary_dirty
            ON diary_entries (is_dirty);
        CREATE INDEX IF NOT EXISTS idx_conflicts_resolved
            ON sync_conflicts (resolved, entity_type, entity_sync_id);
        ",
    )
    .map_err(|e| format!("Schema initialization failed: {e}"))?;

    ensure_column(&conn, "tasks", "completion_note", "TEXT")?;
    ensure_column(&conn, "tasks", "is_all_day", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(&conn, "lists", "checklist_json", "TEXT NOT NULL DEFAULT '[]'")?;

    Ok(conn)
}

fn ensure_column(conn: &Connection, table: &str, col_name: &str, col_def: &str) -> Result<(), String> {
    let exists: bool = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .any(|col| col == col_name);

    if !exists {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col_name} {col_def};"), [])
            .map_err(|e| format!("Migration {table}.{col_name} failed: {e}"))?;
    }
    Ok(())
}
