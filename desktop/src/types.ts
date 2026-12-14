export interface TagDto {
  sync_id: string;
  name: string;
  color: string;
  type: string;
}

export interface StreakDto {
  sync_id: string;
  name: string;
  type: "D" | "S" | "M";
  count: number;
  is_completed: boolean;
  is_archived: boolean;
  order_index: number;
  remind_hour: number | null;
  remind_minute: number | null;
  notify_days: number[];
  tag: string | null;
  completed_dates: number[];
}

export interface SubTaskDto {
  sync_id: string;
  name: string;
  is_completed: boolean;
}

export interface TaskDto {
  sync_id: string;
  name: string;
  is_completed: boolean;
  completion_date: number | null;
  priority: number;
  tag: string | null;
  notes: string | null;
  due_date: number | null;
  end_date: number | null;
  reminder_minutes_before: number | null;
  recurrence_id: string | null;
  is_archived: boolean;
  completion_note: string | null;
  is_all_day: boolean;
  subtasks: SubTaskDto[];
}

export interface DiaryEntryDto {
  sync_id: string;
  date_iso: string;
  content: string;
  mood: string | null;
  updated_at: number;
}

export interface ListChecklistItemDto {
  sync_id: string;
  text: string;
  is_checked: boolean;
  order_index: number;
}

export interface ListDto {
  sync_id: string;
  name: string;
  content: string;
  tag: string | null;
  background_color: string | null;
  is_pinned: boolean;
  order_index: number;
  is_archived: boolean;
  checklist_json: string;
  updated_at: number;
}

export interface ImportSummary {
  tags: number;
  streaks: number;
  tasks: number;
  lists: number;
  diary_entries: number;
}

export interface VaultStatus {
  is_initialized: boolean;
  is_unlocked: boolean;
  needs_welcome: boolean;
  is_authenticated: boolean;
  auth_email: string | null;
  server_url: string | null;
}

export interface BootstrapAuthDto {
  server_url: string;
  google_client_id: string;
  email: string;
  auth_type: "google" | "local";
  has_remote_bundle: boolean;
}

export interface PublicAuthConfig {
  googleClientId: string;
  desktopClientId: string;
  localRegistrationEnabled: boolean;
}

export interface SyncConfigDto {
  server_url: string;
  google_client_id: string;
  email: string | null;
  last_revision: number;
  is_authenticated: boolean;
  key_bundle_conflict: boolean;
  auth_type?: string;
}

export interface DeviceDto {
  id: string;
  deviceName: string;
  createdAt: number;
  expiresAt: number;
  isCurrent?: boolean;
}

export interface TrashItemDto {
  entity_type: string;
  sync_id: string;
  label: string;
  deleted_at: number;
}

export interface SyncStatusEvent {
  state: "ok" | "offline" | "error" | "warning";
  message: string;
  timestamp: number;
}

export interface SyncPreviewItemDto {
  entity_type: string;
  sync_id: string;
  label: string;
  action: "pull_new" | "pull_update" | "pull_delete" | "conflict" | "older_remote" | "push_local" | string;
  updated_at: number;
  local_updated_at: number | null;
  deleted_at: number | null;
  is_older_than_local: boolean;
  summary: string;
}

export interface SyncPreviewDto {
  server_latest_revision: number;
  local_revision: number;
  last_sync_at: number | null;
  last_sync_device: string | null;
  server_active_records: number;
  server_deleted_records: number;
  local_active_records: number;
  push_count: number;
  pull_new_count: number;
  pull_update_count: number;
  pull_delete_count: number;
  conflict_count: number;
  remote_older_count: number;
  risk_warnings: string[];
  items: SyncPreviewItemDto[];
}

export interface LocalCheckpointDto {
  id: string;
  created_at: number;
  reason: string;
  size_bytes: number;
}

export interface SyncResultDto {
  pushed: number;
  pulled: number;
  conflicts_created: number;
  latest_revision: number;
}

export interface SyncConflictDto {
  id: number;
  entity_type: string;
  entity_sync_id: string;
  field_name: string;
  description: string;
  local_value: string | null;
  remote_value: string | null;
  created_at: number;
}

export interface BackupSlotDto {
  slot: number;
  exists: boolean;
  sizeBytes: number;
  sha256Valid: boolean;
  modifiedAt: string | null;
}

export interface AppLogDto {
  sync_id: string;
  type: string;
  message: string;
  created_at: number;
}

export interface MedalDto {
  title: string;
  description: string;
  icon: string;
  unlocked: boolean;
  detail: string | null;
}
