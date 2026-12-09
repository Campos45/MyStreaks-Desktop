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
