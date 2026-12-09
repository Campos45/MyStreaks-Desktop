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
  subtasks: SubTaskDto[];
}

export interface DiaryEntryDto {
  sync_id: string;
  date_iso: string;
  content: string;
  mood: string | null;
  updated_at: number;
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
  updated_at: number;
}

export interface ImportSummary {
  tags: number;
  streaks: number;
  tasks: number;
  lists: number;
  diary_entries: number;
}

export interface SyncConfigDto {
  server_url: string;
  google_client_id: string;
  email: string | null;
  last_revision: number;
  is_authenticated: boolean;
  key_bundle_conflict: boolean;
}

export interface DeviceDto {
  id: string;
  deviceName: string;
  createdAt: number;
  expiresAt: number;
}

export interface TrashItemDto {
  entity_type: string;
  sync_id: string;
  label: string;
  deleted_at: number;
}

export interface SyncStatusEvent {
  state: "ok" | "offline" | "error";
  message: string;
  timestamp: number;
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
