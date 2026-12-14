import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Check,
  Trash2,
  Clock,
  X,
  Pencil,
  RotateCcw,
  Flame,
} from "lucide-react";
import { DATE_LOCALES, TRANSLATIONS, type LangCode } from "../i18n";
import type { StreakDto, TagDto, TaskDto } from "../types";
import { getTagColor } from "../utils/tags";
import {
  formatTimeHHmm,
  getContrastTextColor,
  isStreakPendingOnDay,
  toIsoDate,
} from "../utils/schedule";
import { useUndoToast } from "../hooks/useUndoToast";

function getMonday(d: Date): Date {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  return date;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export default function WeekView({
  tags = [],
  lang,
  syncVersion = 0,
}: {
  tags?: TagDto[];
  lang: LangCode;
  syncVersion?: number;
}) {
  const t = TRANSLATIONS[lang];
  const [weekStart, setWeekStart] = useState<Date>(() => getMonday(new Date()));
  const [activities, setActivities] = useState<TaskDto[]>([]);
  const [streaks, setStreaks] = useState<StreakDto[]>([]);
  const [pendingModalDayIdx, setPendingModalDayIdx] = useState<number | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<TaskDto | null>(null);

  const [selectedDayIdx, setSelectedDayIdx] = useState(0);
  const [name, setName] = useState("");
  const [hasTime, setHasTime] = useState(true);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [priority, setPriority] = useState(3);
  const [tag, setTag] = useState("");
  const [notes, setNotes] = useState("");
  const [reminderMins, setReminderMins] = useState(15);
  const [repeatDays, setRepeatDays] = useState<number[]>([]);
  const [repeatWeeks, setRepeatWeeks] = useState<number>(1);
  const [error, setError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<TaskDto | null>(null);
  const { undoItem, showUndo, clearUndo } = useUndoToast();

  const days = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekStart);
      d.setDate(weekStart.getDate() + i);
      return d;
    });
  }, [weekStart]);

  const loadActivities = async () => {
    const startMs = new Date(
      weekStart.getFullYear(),
      weekStart.getMonth(),
      weekStart.getDate(),
      0,
      0,
      0,
      0
    ).getTime();
    const endDay = new Date(weekStart);
    endDay.setDate(weekStart.getDate() + 6);
    const endMs = new Date(
      endDay.getFullYear(),
      endDay.getMonth(),
      endDay.getDate(),
      23,
      59,
      59,
      999
    ).getTime();

    const [data, activeStreaks] = await Promise.all([
      invoke<TaskDto[]>("get_tasks_in_range", {
        startMs,
        endMs,
      }),
      invoke<StreakDto[]>("get_streaks", { includeArchived: false }),
    ]);
    setActivities(data);
    setStreaks(activeStreaks);
  };

  useEffect(() => {
    loadActivities();
  }, [weekStart, syncVersion]);

  const activitiesByDayKey = useMemo(() => {
    const map = new Map<string, TaskDto[]>();
    for (const a of activities) {
      const targetMs = a.end_date ?? a.due_date;
      if (!targetMs) continue;
      const d = new Date(targetMs);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const list = map.get(key) ?? [];
      list.push(a);
      map.set(key, list);
    }
    return map;
  }, [activities]);

  const openAddModal = (dayIdx: number) => {
    setEditingItem(null);
    setSelectedDayIdx(dayIdx);
    setRepeatDays([dayIdx]);
    setRepeatWeeks(1);
    setName("");
    setHasTime(true);
    setStartTime("09:00");
    setEndTime("10:00");
    setPriority(3);
    setTag("");
    setNotes("");
    setReminderMins(15);
    setError(null);
    setShowModal(true);
  };

  const openEditModal = (item: TaskDto, forceTimed = false) => {
    setEditingItem(item);
    setName(item.name);
    const shouldUseTime = forceTimed || !item.is_all_day;
    setHasTime(shouldUseTime);
    setStartTime(
      !item.is_all_day && item.due_date ? formatTimeHHmm(item.due_date) : "09:00"
    );
    setEndTime(
      !item.is_all_day && item.end_date
        ? formatTimeHHmm(item.end_date)
        : forceTimed
        ? "10:00"
        : ""
    );
    setPriority(Math.min(5, Math.max(1, item.priority || 3)));
    setTag(item.tag ?? "");
    setNotes(item.notes ?? "");
    setReminderMins(item.reminder_minutes_before ?? 15);
    setError(null);
    setShowModal(true);
  };

  const handleToggleStreakToday = async (streak: StreakDto, day: Date) => {
    try {
      await invoke("toggle_streak_date", {
        syncId: streak.sync_id,
        dateIso: toIsoDate(day),
      });
      await loadActivities();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (hasTime && endTime.trim() && endTime < startTime) {
      setError("A hora de fim não pode ser anterior à hora de início.");
      return;
    }

    const [sh, sm] = (startTime || "09:00").split(":").map(Number);
    const hasEnd = hasTime && endTime.trim().length > 0;
    const [eh, em] = (hasEnd ? endTime : "00:00").split(":").map(Number);

    if (editingItem) {
      const targetMs = editingItem.end_date ?? editingItem.due_date;
      const baseDay = targetMs ? new Date(targetMs) : new Date();
      const due = hasTime
        ? new Date(
            baseDay.getFullYear(),
            baseDay.getMonth(),
            baseDay.getDate(),
            sh,
            sm,
            0,
            0
          ).getTime()
        : new Date(
            baseDay.getFullYear(),
            baseDay.getMonth(),
            baseDay.getDate(),
            23,
            59,
            59,
            999
          ).getTime();
      const end = hasEnd
        ? new Date(
            baseDay.getFullYear(),
            baseDay.getMonth(),
            baseDay.getDate(),
            eh,
            em,
            0,
            0
          ).getTime()
        : null;
      await invoke("update_task", {
        input: {
          sync_id: editingItem.sync_id,
          name: name.trim(),
          priority,
          tag: tag.trim() || null,
          notes: notes.trim() || null,
          due_date: due,
          end_date: end,
          reminder_minutes_before: hasTime ? reminderMins : null,
          is_all_day: !hasTime,
          subtasks: editingItem.subtasks.map((s) => ({
            sync_id: s.sync_id,
            name: s.name,
            is_completed: s.is_completed,
          })),
        },
      });
    } else {
      const targetDays = repeatDays.length > 0 ? repeatDays : [selectedDayIdx];
      const totalOccurrences = targetDays.length * repeatWeeks;
      const recurrenceId = totalOccurrences > 1 ? crypto.randomUUID() : null;

      const items = [];
      for (let w = 0; w < repeatWeeks; w++) {
        for (const idx of targetDays) {
          const day = new Date(days[idx]);
          day.setDate(day.getDate() + w * 7);
          const due = hasTime
            ? new Date(
                day.getFullYear(),
                day.getMonth(),
                day.getDate(),
                sh,
                sm,
                0,
                0
              ).getTime()
            : new Date(
                day.getFullYear(),
                day.getMonth(),
                day.getDate(),
                23,
                59,
                59,
                999
              ).getTime();
          const end = hasEnd
            ? new Date(
                day.getFullYear(),
                day.getMonth(),
                day.getDate(),
                eh,
                em,
                0,
                0
              ).getTime()
            : null;
          items.push({
            name: name.trim(),
            due_date: due,
            end_date: end,
            reminder_minutes_before: hasTime ? reminderMins : null,
            notes: notes.trim() || null,
            recurrence_id: recurrenceId,
            priority,
            tag: tag.trim() || null,
            is_all_day: !hasTime,
          });
        }
      }

      await invoke("create_week_activities", { items });
    }

    setShowModal(false);
    await loadActivities();
  };

  const handleToggle = async (task: TaskDto) => {
    const prev = activities;
    setActivities((list) =>
      list.map((tk) =>
        tk.sync_id === task.sync_id ? { ...tk, is_completed: !tk.is_completed } : tk
      )
    );
    try {
      await invoke("toggle_task", {
        syncId: task.sync_id,
        isCompleted: !task.is_completed,
        completionNote: null,
      });
      await loadActivities();
    } catch (err) {
      setActivities(prev);
      setError(String(err));
    }
  };

  const handleDeleteRequest = async (task: TaskDto) => {
    if (task.recurrence_id) {
      setDeleteTarget(task);
      return;
    }
    await deleteSingle(task);
  };

  const deleteSingle = async (task: TaskDto) => {
    try {
      await invoke("delete_task", { syncId: task.sync_id });
      setDeleteTarget(null);
      showUndo({ syncId: task.sync_id, label: task.name });
      await loadActivities();
    } catch (err) {
      setError(String(err));
    }
  };

  const deleteSeries = async (recurrenceId: string) => {
    try {
      await invoke("delete_week_series", { recurrenceId });
      setDeleteTarget(null);
      await loadActivities();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleUndoDelete = async () => {
    if (!undoItem) return;
    try {
      await invoke("restore_deleted", {
        entityType: "task",
        syncId: undoItem.syncId,
      });
      clearUndo();
      await loadActivities();
    } catch (err) {
      setError(String(err));
    }
  };

  const today = new Date();
  const locale = DATE_LOCALES[lang];
  const weekLabel = `${days[0].toLocaleDateString(locale, {
    day: "2-digit",
    month: "short",
  })} – ${days[6].toLocaleDateString(locale, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">{t.week}</h2>
          <p className="text-sm text-slate-400">{weekLabel}</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              const prev = new Date(weekStart);
              prev.setDate(prev.getDate() - 7);
              setWeekStart(prev);
            }}
            className="p-2 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => setWeekStart(getMonday(new Date()))}
            className="px-3 py-2 rounded-xl border border-slate-800 bg-slate-900 text-xs font-medium text-slate-300 hover:text-white"
          >
            {t.today}
          </button>
          <button
            onClick={() => {
              const next = new Date(weekStart);
              next.setDate(next.getDate() + 7);
              setWeekStart(next);
            }}
            className="p-2 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            onClick={() => openAddModal(0)}
            className="ml-2 flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            {t.add}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-7 gap-3">
        {days.map((day, idx) => {
          const isToday = isSameDay(day, today);
          const dayKey = `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
          const dayItems = activitiesByDayKey.get(dayKey) ?? [];
          const pendingUntimedItems = dayItems.filter(
            (a) => a.is_all_day && !a.is_completed
          );
          const completedUntimedItems = dayItems.filter(
            (a) => a.is_all_day && a.is_completed
          );
          const timedItems = dayItems.filter((a) => !a.is_all_day);
          const pendingStreaks = streaks.filter((s) => isStreakPendingOnDay(s, day, today));
          const pendingHeaderCount = pendingUntimedItems.length + pendingStreaks.length;

          return (
            <div
              key={idx}
              className={`rounded-2xl border p-3 min-h-[340px] flex flex-col gap-2.5 ${
                isToday
                  ? "border-indigo-500/60 bg-indigo-950/15"
                  : "border-slate-800 bg-slate-900/50"
              }`}
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
                <div>
                  <div className="text-xs font-semibold text-slate-400">
                    {t.weekdayShort[idx]}
                  </div>
                  <div
                    className={`text-sm font-bold ${
                      isToday ? "text-indigo-400" : "text-white"
                    }`}
                  >
                    {day.getDate()}/{day.getMonth() + 1}
                  </div>
                </div>
                <button
                  onClick={() => openAddModal(idx)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  title="Adicionar atividade"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>

              {/* Clickable Trigger Above Day -> Opens Full Pop-up Over Week */}
              {pendingHeaderCount > 0 && (
                <button
                  type="button"
                  onClick={() => setPendingModalDayIdx(idx)}
                  className="w-full rounded-xl border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/20 px-2.5 py-2 flex items-center justify-between gap-1 text-[11px] font-semibold text-amber-300 transition text-left"
                >
                  <span className="inline-flex items-center gap-1 truncate">
                    <Flame className="w-3.5 h-3.5 shrink-0 text-orange-400" />
                    Por fazer ({pendingHeaderCount})
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}

              <div className="space-y-2 flex-1">
                {completedUntimedItems.map((item) => (
                  <div
                    key={item.sync_id}
                    className="rounded-xl border border-slate-800 bg-slate-900/40 p-2 text-xs opacity-65 flex items-center justify-between gap-1"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggle(item)}
                      className="w-4 h-4 rounded bg-emerald-600 border border-emerald-500 text-white flex items-center justify-center shrink-0"
                    >
                      <Check className="w-2.5 h-2.5" />
                    </button>
                    <span className="flex-1 truncate line-through text-slate-400">
                      {item.name}
                    </span>
                  </div>
                ))}
                {timedItems.map((item) => (
                  <div
                    key={item.sync_id}
                    className={`rounded-xl border p-2.5 text-xs space-y-1.5 transition ${
                      item.is_completed
                        ? "border-slate-800 bg-slate-900/40 opacity-60"
                        : "border-indigo-500/30 bg-indigo-950/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px] text-indigo-300">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {item.due_date ? formatTime(item.due_date) : ""}
                        {item.end_date ? `–${formatTime(item.end_date)}` : ""}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          onClick={() => handleToggle(item)}
                          className={`p-0.5 rounded ${
                            item.is_completed
                              ? "text-emerald-400"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => openEditModal(item)}
                          title={t.edit}
                          className="p-0.5 rounded text-slate-400 hover:text-white"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleDeleteRequest(item)}
                          title={t.delete}
                          className="p-0.5 rounded text-slate-400 hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div
                      className={`font-medium ${
                        item.is_completed
                          ? "line-through text-slate-400"
                          : "text-white"
                      }`}
                    >
                      {item.name}
                    </div>
                    {(item.tag || item.priority >= 4) && (
                      <div className="flex flex-wrap items-center gap-1">
                        {item.tag && (() => {
                          const bg = getTagColor(tags, item.tag, "T");
                          return (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                              style={{ backgroundColor: bg, color: getContrastTextColor(bg) }}
                            >
                              {item.tag}
                            </span>
                          );
                        })()}
                        {item.priority >= 4 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                            P{item.priority}
                          </span>
                        )}
                      </div>
                    )}
                    {item.notes && (
                      <div className="text-[11px] text-slate-400 line-clamp-2">
                        {item.notes}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {undoItem && (
        <div className="fixed bottom-6 right-6 z-40 flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-xs text-white shadow-xl">
          <span>
            "{undoItem.label}" — {t.deletedNotice}
          </span>
          <button
            onClick={handleUndoDelete}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1 font-medium text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t.undo}
          </button>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <h3 className="text-base font-semibold text-white">
              Eliminar atividade recorrente
            </h3>
            <p className="text-xs text-slate-400">
              "{deleteTarget.name}" faz parte de uma série semanal. Pretendes apagar apenas este dia ou toda a série?
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => deleteSingle(deleteTarget)}
                className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
              >
                Apagar só este dia
              </button>
              <button
                onClick={() => deleteSeries(deleteTarget.recurrence_id!)}
                className="w-full py-2 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-medium text-white"
              >
                Apagar toda a série
              </button>
              <button
                onClick={() => setDeleteTarget(null)}
                className="w-full py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingModalDayIdx !== null && (() => {
        const modalDay = days[pendingModalDayIdx];
        const modalIsToday = isSameDay(modalDay, today);
        const modalDayKey = `${modalDay.getFullYear()}-${modalDay.getMonth()}-${modalDay.getDate()}`;
        const modalDayItems = activitiesByDayKey.get(modalDayKey) ?? [];
        const modalPendingUntimed = modalDayItems.filter((a) => a.is_all_day && !a.is_completed);
        const modalPendingStreaks = streaks.filter((s) => isStreakPendingOnDay(s, modalDay, today));
        const modalTotal = modalPendingStreaks.length + modalPendingUntimed.length;

        return (
          <div
            className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50"
            onClick={() => setPendingModalDayIdx(null)}
          >
            <div
              className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-white capitalize">
                    Por fazer —{" "}
                    {modalDay.toLocaleDateString(DATE_LOCALES[lang], {
                      weekday: "long",
                      day: "2-digit",
                      month: "long",
                    })}
                  </h3>
                  <p className="text-xs text-slate-400">
                    {modalTotal} item(ns) pendente(s) neste dia
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingModalDayIdx(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {modalTotal === 0 ? (
                <p className="text-sm text-slate-400 py-6 text-center">
                  Tudo concluído para este dia!
                </p>
              ) : (
                <>
                  {modalPendingStreaks.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-orange-300">
                        <Flame className="w-4 h-4" />
                        Streaks por fazer ({modalPendingStreaks.length})
                      </div>
                      <div className="space-y-2">
                        {modalPendingStreaks.map((s) => {
                          const periodLabel =
                            s.type === "S"
                              ? "Semanal"
                              : s.type === "M"
                              ? "Mensal"
                              : "Diária";
                          return (
                            <div
                              key={s.sync_id}
                              className="flex items-center justify-between gap-3 rounded-xl border border-orange-500/30 bg-slate-950/60 px-4 py-3"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="text-sm font-medium text-white break-words">
                                  {s.name}
                                </div>
                                <div className="text-xs text-slate-400">
                                  {periodLabel} • 🔥 {s.count}
                                  {s.tag ? ` • ${s.tag}` : ""}
                                </div>
                              </div>
                              {modalIsToday ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleStreakToday(s, modalDay)}
                                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white transition"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  Concluir
                                </button>
                              ) : (
                                <span className="shrink-0 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-400">
                                  {periodLabel}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {modalPendingUntimed.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-amber-300">
                        <Clock className="w-4 h-4" />
                        Tarefas sem hora marcada ({modalPendingUntimed.length})
                      </div>
                      <div className="space-y-2">
                        {modalPendingUntimed.map((item) => (
                          <div
                            key={item.sync_id}
                            className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 space-y-2"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <button
                                type="button"
                                onClick={() => handleToggle(item)}
                                className="mt-0.5 w-5 h-5 rounded-md border border-slate-500 hover:border-emerald-500 flex items-center justify-center shrink-0"
                                title="Concluir tarefa"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="text-sm font-medium text-white break-words">
                                  {item.name}
                                </div>
                                {item.notes && (
                                  <p className="text-xs text-slate-400 break-words">
                                    {item.notes}
                                  </p>
                                )}
                                {item.tag && (() => {
                                  const bg = getTagColor(tags, item.tag, "T");
                                  return (
                                    <span
                                      className="inline-block px-2 py-0.5 rounded text-[11px] font-medium"
                                      style={{ backgroundColor: bg, color: getContrastTextColor(bg) }}
                                    >
                                      {item.tag}
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingModalDayIdx(null);
                                  openEditModal(item, true);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition"
                              >
                                <Clock className="w-3.5 h-3.5" />
                                Associar hora
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingModalDayIdx(null);
                                  openEditModal(item, false);
                                }}
                                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                              >
                                {t.edit}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRequest(item)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-400"
                                title={t.delete}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })()}

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSave}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">
                {editingItem ? "Editar Atividade" : "Nova Atividade Semanal"}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-300 mb-1">Nome</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Ginásio / Aula"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                required
                autoFocus
              />
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hasTime}
                  onChange={(e) => setHasTime(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900"
                />
                Definir horário (opcional — desmarca para deixar em "Sem hora")
              </label>

              {hasTime && (
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Início</label>
                    <input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Fim (opc.)</label>
                    <input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Aviso (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={reminderMins}
                      onChange={(e) => setReminderMins(Number(e.target.value))}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t.priorityLabel}
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                >
                  <option value={5}>5 - Urgente ★★★★★</option>
                  <option value={4}>4 - Alta ★★★★</option>
                  <option value={3}>3 - Normal ★★★</option>
                  <option value={2}>2 - Baixa ★★</option>
                  <option value={1}>1 - Mínima ★</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t.tagOptional}
                </label>
                <input
                  list="week-tags-list"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Ex: Pessoal"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
                <datalist id="week-tags-list">
                  {tags
                    .filter((tg) => tg.type === "T")
                    .map((tg) => (
                      <option key={tg.sync_id} value={tg.name} />
                    ))}
                </datalist>
              </div>
            </div>

            {!editingItem && (
              <>
                <div>
                  <label className="block text-xs text-slate-300 mb-1.5">
                    Dias da semana
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {t.weekdayShort.map((label, idx) => {
                      const active = repeatDays.includes(idx);
                      return (
                        <button
                          type="button"
                          key={idx}
                          onClick={() =>
                            setRepeatDays((prev) =>
                              prev.includes(idx)
                                ? prev.filter((d) => d !== idx)
                                : [...prev, idx]
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-950 border border-slate-800 text-slate-400"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Repetir por
                  </label>
                  <select
                    value={repeatWeeks}
                    onChange={(e) => setRepeatWeeks(Number(e.target.value))}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  >
                    <option value={1}>Apenas esta semana (1x)</option>
                    <option value={4}>4 semanas (1 mês)</option>
                    <option value={12}>12 semanas (3 meses)</option>
                  </select>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs text-slate-300 mb-1">Notas</label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl text-sm text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white"
              >
                {t.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
