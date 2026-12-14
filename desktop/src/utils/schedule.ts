import type { StreakDto, TaskDto } from "../types";

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatTimeHHmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function getTaskDeadlineDayIso(
  task: Pick<TaskDto, "due_date" | "end_date">
): string | null {
  const targetMs = task.end_date ?? task.due_date;
  if (!targetMs) return null;
  return toIsoDate(new Date(targetMs));
}

export function buildTaskTimestamps(
  dateIso: string,
  hasTime: boolean,
  startTime: string,
  endTime: string
): { dueMs: number | null; endMs: number | null; isAllDay: boolean; error?: string } {
  const trimmedDate = dateIso.trim();
  if (!trimmedDate) {
    return { dueMs: null, endMs: null, isAllDay: false };
  }
  const parts = trimmedDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return { dueMs: null, endMs: null, isAllDay: false, error: "Data inválida." };
  }
  const [y, m, d] = parts;
  if (!hasTime) {
    return {
      dueMs: new Date(y, m - 1, d, 23, 59, 59, 999).getTime(),
      endMs: null,
      isAllDay: true,
    };
  }
  const cleanStart = startTime.trim() || "09:00";
  const [sh, sm] = cleanStart.split(":").map(Number);
  if (Number.isNaN(sh) || Number.isNaN(sm)) {
    return { dueMs: null, endMs: null, isAllDay: false, error: "Hora de início inválida." };
  }
  const dueMs = new Date(y, m - 1, d, sh, sm, 0, 0).getTime();

  let endMs: number | null = null;
  const cleanEnd = endTime.trim();
  if (cleanEnd) {
    const [eh, em] = cleanEnd.split(":").map(Number);
    if (Number.isNaN(eh) || Number.isNaN(em)) {
      return { dueMs: null, endMs: null, isAllDay: false, error: "Hora de fim inválida." };
    }
    endMs = new Date(y, m - 1, d, eh, em, 0, 0).getTime();
    if (endMs < dueMs) {
      return {
        dueMs: null,
        endMs: null,
        isAllDay: false,
        error: "A hora de fim não pode ser anterior à hora de início.",
      };
    }
  }
  return { dueMs, endMs, isAllDay: false };
}

export function isStreakCompletedOnIso(streak: Pick<StreakDto, "completed_dates">, iso: string): boolean {
  return streak.completed_dates.some((ms) => toIsoDate(new Date(ms)) === iso);
}

function startOfWeekMonday(day: Date): Date {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d;
}

export function isStreakCompletedInWeek(
  streak: Pick<StreakDto, "completed_dates">,
  day: Date
): boolean {
  const mon = startOfWeekMonday(day);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  const monIso = toIsoDate(mon);
  const sunIso = toIsoDate(sun);
  return streak.completed_dates.some((ms) => {
    const iso = toIsoDate(new Date(ms));
    return iso >= monIso && iso <= sunIso;
  });
}

export function isStreakCompletedInMonth(
  streak: Pick<StreakDto, "completed_dates">,
  day: Date
): boolean {
  const ym = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}`;
  return streak.completed_dates.some((ms) => toIsoDate(new Date(ms)).startsWith(ym));
}

/**
 * Returns true if the streak is still pending ("por fazer") on `day`.
 * Past days (`day < today`) return false; completed periods also return false.
 */
export function isStreakPendingOnDay(
  streak: Pick<StreakDto, "type" | "is_archived" | "completed_dates" | "notify_days">,
  day: Date,
  today: Date = new Date()
): boolean {
  if (streak.is_archived) return false;
  const iso = toIsoDate(day);
  const todayIso = toIsoDate(today);
  if (iso < todayIso) return false;

  if (streak.type === "D") {
    return !isStreakCompletedOnIso(streak, iso);
  }
  if (streak.type === "S") {
    if (isStreakCompletedInWeek(streak, day)) return false;
    if (streak.notify_days.length > 0) {
      const isoDow = day.getDay() === 0 ? 7 : day.getDay();
      return streak.notify_days.includes(isoDow);
    }
    return iso === todayIso;
  }
  if (streak.type === "M") {
    if (isStreakCompletedInMonth(streak, day)) return false;
    if (streak.notify_days.length > 0) {
      return streak.notify_days.includes(day.getDate());
    }
    return iso === todayIso;
  }
  return false;
}

export function getContrastTextColor(hex: string | null | undefined): "#111827" | "#FFFFFF" {
  if (!hex || !hex.startsWith("#") || (hex.length !== 7 && hex.length !== 4)) {
    return "#FFFFFF";
  }
  const full =
    hex.length === 4
      ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
      : hex;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return "#FFFFFF";
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#111827" : "#FFFFFF";
}
