import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
  Save,
  CheckCircle2,
  Check,
  Plus,
  Flame,
  Clock,
  X,
} from "lucide-react";
import { DATE_LOCALES, TRANSLATIONS, type LangCode } from "../i18n";
import type { DiaryEntryDto, StreakDto, TagDto, TaskDto } from "../types";
import { getTagColor } from "../utils/tags";
import {
  buildTaskTimestamps,
  formatTimeHHmm,
  getContrastTextColor,
  getTaskDeadlineDayIso,
  isStreakCompletedOnIso,
  toIsoDate,
} from "../utils/schedule";

const MOODS = ["😄", "🙂", "😐", "😔", "😤", "😴"];

export default function DiaryView({
  tags = [],
  lang,
  syncVersion = 0,
}: {
  tags?: TagDto[];
  lang: LangCode;
  syncVersion?: number;
}) {
  const t = TRANSLATIONS[lang];
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [monthEntryDates, setMonthEntryDates] = useState<Set<string>>(new Set());
  const [monthTaskDates, setMonthTaskDates] = useState<Set<string>>(new Set());
  const [streaks, setStreaks] = useState<StreakDto[]>([]);
  const [content, setContent] = useState("");
  const [mood, setMood] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dayTasks, setDayTasks] = useState<TaskDto[]>([]);
  const [savedBanner, setSavedBanner] = useState(false);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Create task for day modal
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [taskName, setTaskName] = useState("");
  const [taskPriority, setTaskPriority] = useState(3);
  const [taskTag, setTaskTag] = useState("");
  const [taskNotes, setTaskNotes] = useState("");
  const [taskHasTime, setTaskHasTime] = useState(false);
  const [taskStartTime, setTaskStartTime] = useState("09:00");
  const [taskEndTime, setTaskEndTime] = useState("");
  const [taskReminder, setTaskReminder] = useState("15");
  const [taskSubtasks, setTaskSubtasks] = useState("");
  const [taskError, setTaskError] = useState<string | null>(null);

  const selectedIso = toIsoDate(selectedDate);
  const yearMonth = `${currentMonth.getFullYear()}-${String(
    currentMonth.getMonth() + 1
  ).padStart(2, "0")}`;

  const latestRef = useRef({ iso: selectedIso, content, mood, dirty });
  latestRef.current = { iso: selectedIso, content, mood, dirty };

  const taskTags = useMemo(() => tags.filter((tg) => tg.type === "T"), [tags]);

  const monthStreakDates = useMemo(() => {
    const out = new Set<string>();
    for (const s of streaks) {
      for (const ms of s.completed_dates) {
        const iso = toIsoDate(new Date(ms));
        if (iso.startsWith(yearMonth)) out.add(iso);
      }
    }
    return out;
  }, [streaks, yearMonth]);

  const completedDayStreaks = useMemo(() => {
    return streaks.filter((s) => isStreakCompletedOnIso(s, selectedIso));
  }, [streaks, selectedIso]);

  const loadMonthIndicators = async () => {
    const startMs = new Date(
      currentMonth.getFullYear(),
      currentMonth.getMonth(),
      1,
      0,
      0,
      0,
      0
    ).getTime();
    const endMs = new Date(
      currentMonth.getFullYear(),
      currentMonth.getMonth() + 1,
      0,
      23,
      59,
      59,
      999
    ).getTime();

    const [dates, monthTasks, activeStreaks] = await Promise.all([
      invoke<string[]>("get_diary_month_dates", { yearMonth }),
      invoke<TaskDto[]>("get_tasks_in_range", { startMs, endMs }),
      invoke<StreakDto[]>("get_streaks", { includeArchived: false }),
    ]);
    setMonthEntryDates(new Set(dates));
    setStreaks(activeStreaks);
    const taskDays = new Set<string>();
    for (const tk of monthTasks) {
      const iso = getTaskDeadlineDayIso(tk);
      if (iso) taskDays.add(iso);
    }
    setMonthTaskDates(taskDays);
  };

  const loadSelectedDay = async () => {
    const entry = await invoke<DiaryEntryDto | null>("get_diary_entry", {
      dateIso: selectedIso,
    });
    setContent(entry?.content ?? "");
    setMood(entry?.mood ?? null);
    setDirty(false);

    const startMs = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate(),
      0,
      0,
      0,
      0
    ).getTime();
    const endMs = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate(),
      23,
      59,
      59,
      999
    ).getTime();
    const tasks = await invoke<TaskDto[]>("get_tasks_in_range", { startMs, endMs });
    setDayTasks(tasks);
  };

  useEffect(() => {
    loadMonthIndicators();
  }, [yearMonth, syncVersion]);

  useEffect(() => {
    loadSelectedDay();
  }, [selectedIso]);

  useEffect(() => {
    if (syncVersion === 0) return;
    if (!latestRef.current.dirty) {
      loadSelectedDay();
    } else {
      const startMs = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        0,
        0,
        0,
        0
      ).getTime();
      const endMs = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        23,
        59,
        59,
        999
      ).getTime();
      invoke<TaskDto[]>("get_tasks_in_range", { startMs, endMs })
        .then(setDayTasks)
        .catch(() => {});
    }
  }, [syncVersion]);

  const persistEntry = async (iso: string, text: string, m: string | null) => {
    await invoke("upsert_diary_entry", {
      dateIso: iso,
      content: text,
      mood: m,
    });
    setDirty(false);
    setSavedBanner(true);
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => setSavedBanner(false), 1800);
    setMonthEntryDates((prev) => {
      const next = new Set(prev);
      if (text.trim() || m) next.add(iso);
      else next.delete(iso);
      return next;
    });
  };

  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => {
      persistEntry(selectedIso, content, mood);
    }, 800);
    return () => clearTimeout(timer);
  }, [dirty, content, mood, selectedIso]);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      const snap = latestRef.current;
      if (snap.dirty) {
        invoke("upsert_diary_entry", {
          dateIso: snap.iso,
          content: snap.content,
          mood: snap.mood,
        }).catch(() => {});
      }
    };
  }, []);

  const handleSelectDate = async (cell: Date) => {
    if (dirty) {
      await persistEntry(selectedIso, content, mood);
    }
    setSelectedDate(cell);
  };

  const handleToggleTask = async (task: TaskDto) => {
    await invoke("toggle_task", {
      syncId: task.sync_id,
      isCompleted: !task.is_completed,
      completionNote: task.is_completed ? null : task.completion_note ?? null,
    });
    await loadSelectedDay();
  };

  const openCreateTaskModal = () => {
    setTaskName("");
    setTaskPriority(3);
    setTaskTag("");
    setTaskNotes("");
    setTaskHasTime(false);
    setTaskStartTime("09:00");
    setTaskEndTime("");
    setTaskReminder("15");
    setTaskSubtasks("");
    setTaskError(null);
    setShowTaskModal(true);
  };

  const handleCreateDayTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskName.trim()) {
      setTaskError("O nome da tarefa não pode estar vazio.");
      return;
    }
    const built = buildTaskTimestamps(
      selectedIso,
      taskHasTime,
      taskStartTime,
      taskEndTime
    );
    if (built.error) {
      setTaskError(built.error);
      return;
    }
    const parsedReminder =
      built.isAllDay || taskReminder.trim() === ""
        ? null
        : Math.max(0, Number(taskReminder));
    const subtasks = taskSubtasks
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      setTaskError(null);
      await invoke("create_task", {
        input: {
          name: taskName.trim(),
          priority: taskPriority,
          tag: taskTag.trim() || null,
          notes: taskNotes.trim() || null,
          due_date: built.dueMs,
          end_date: built.endMs,
          reminder_minutes_before: parsedReminder,
          is_all_day: built.isAllDay,
          subtasks,
        },
      });
      setShowTaskModal(false);
      await Promise.all([loadSelectedDay(), loadMonthIndicators()]);
    } catch (err) {
      setTaskError(String(err));
    }
  };

  const calendarCells = useMemo(() => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7;
    const cells: (Date | null)[] = Array(startOffset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(new Date(year, month, d));
    }
    return cells;
  }, [currentMonth]);

  const todayIso = toIsoDate(new Date());
  const locale = DATE_LOCALES[lang];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white">{t.diary}</h2>
        <p className="text-sm text-slate-400">
          Notas diárias, streaks concluídas e tarefas cujo prazo termina neste dia
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Monthly Calendar */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-4 h-fit">
          <div className="flex items-center justify-between">
            <button
              onClick={() =>
                setCurrentMonth(
                  new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1)
                )
              }
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-semibold text-white capitalize">
              {currentMonth.toLocaleDateString(locale, {
                month: "long",
                year: "numeric",
              })}
            </span>
            <button
              onClick={() =>
                setCurrentMonth(
                  new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1)
                )
              }
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500 font-medium">
            {t.weekdayInitials.map((d, i) => (
              <div key={i}>{d}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {calendarCells.map((cell, idx) => {
              if (!cell) return <div key={idx} />;
              const iso = toIsoDate(cell);
              const isSelected = iso === selectedIso;
              const isToday = iso === todayIso;
              const hasEntry = monthEntryDates.has(iso);
              const hasTask = monthTaskDates.has(iso);
              const hasStreak = monthStreakDates.has(iso);

              return (
                <button
                  key={iso}
                  onClick={() => handleSelectDate(cell)}
                  className={`relative h-9 rounded-xl text-xs font-medium flex flex-col items-center justify-center transition ${
                    isSelected
                      ? "bg-indigo-600 text-white"
                      : isToday
                      ? "border border-indigo-500/60 text-indigo-300"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span>{cell.getDate()}</span>
                  {(hasEntry || hasTask || hasStreak) && (
                    <span className="flex items-center gap-0.5 mt-0.5">
                      {hasEntry && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isSelected ? "bg-white" : "bg-emerald-400"
                          }`}
                        />
                      )}
                      {hasTask && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isSelected ? "bg-amber-200" : "bg-amber-400"
                          }`}
                        />
                      )}
                      {hasStreak && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isSelected ? "bg-orange-200" : "bg-orange-400"
                          }`}
                        />
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Diary Editor + Completed Streaks + Day Tasks */}
        <div className="lg:col-span-2 space-y-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white capitalize">
                  {selectedDate.toLocaleDateString(locale, {
                    weekday: "long",
                    day: "2-digit",
                    month: "long",
                    year: "numeric",
                  })}
                </h3>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={openCreateTaskModal}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-xs font-medium text-white transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t.newTask}
                </button>
                <div className="flex items-center gap-1.5">
                {MOODS.map((m) => (
                  <button
                    key={m}
                    onClick={() => {
                      setMood(mood === m ? null : m);
                      setDirty(true);
                    }}
                    className={`w-8 h-8 rounded-lg text-base flex items-center justify-center transition ${
                      mood === m
                        ? "bg-indigo-600/40 border border-indigo-400"
                        : "hover:bg-slate-800"
                    }`}
                  >
                    {m}
                  </button>
                ))}
                </div>
              </div>
            </div>

            <textarea
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setDirty(true);
              }}
              rows={8}
              placeholder="Escreve sobre o teu dia..."
              className="w-full rounded-xl bg-slate-950 border border-slate-800 p-4 text-sm text-slate-100 focus:outline-none focus:border-indigo-500"
            />

            <div className="flex items-center justify-between">
              {savedBanner ? (
                <span className="flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" /> {t.savedEncrypted}
                </span>
              ) : dirty ? (
                <span className="text-xs text-slate-400">{t.unsavedChanges}</span>
              ) : (
                <span />
              )}
              <button
                onClick={() => persistEntry(selectedIso, content, mood)}
                className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
              >
                <Save className="w-4 h-4" />
                {t.save}
              </button>
            </div>
          </div>

          {/* Completed Streaks on this Day */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-orange-400" />
              <h4 className="text-sm font-semibold text-white">
                Streaks concluídas neste dia ({completedDayStreaks.length})
              </h4>
            </div>
            {completedDayStreaks.length === 0 ? (
              <p className="text-xs text-slate-400">
                Nenhuma streak concluída nesta data.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {completedDayStreaks.map((s) => (
                  <span
                    key={s.sync_id}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300"
                  >
                    <Flame className="w-3.5 h-3.5 text-orange-400" />
                    {s.name}
                    {s.tag && (
                      <span className="text-[10px] opacity-80">• {s.tag}</span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Day Tasks Card (always visible + create task button) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-white">
                {t.dayTasksLabel} ({dayTasks.length})
              </h4>
              <button
                type="button"
                onClick={openCreateTaskModal}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.newTask}
              </button>
            </div>

            {dayTasks.length === 0 ? (
              <p className="text-xs text-slate-400">
                Sem tarefas agendadas para este dia.
              </p>
            ) : (
              <div className="space-y-2">
                {dayTasks.map((tk) => (
                  <div
                    key={tk.sync_id}
                    className="flex items-center justify-between gap-3 text-sm rounded-xl border border-slate-800/80 bg-slate-950/40 px-3 py-2"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        onClick={() => handleToggleTask(tk)}
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          tk.is_completed
                            ? "bg-emerald-600 border-emerald-500 text-white"
                            : "border-slate-600"
                        }`}
                      >
                        {tk.is_completed && <Check className="w-3.5 h-3.5" />}
                      </button>
                      <div className="min-w-0">
                        <div
                          className={`truncate ${
                            tk.is_completed
                              ? "line-through text-slate-500"
                              : "text-slate-200"
                          }`}
                        >
                          {tk.name}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          {tk.is_all_day ? (
                            <span>Dia todo</span>
                          ) : tk.due_date ? (
                            <span className="inline-flex items-center gap-1 text-indigo-300">
                              <Clock className="w-3 h-3" />
                              {formatTimeHHmm(tk.due_date)}
                              {tk.end_date ? `–${formatTimeHHmm(tk.end_date)}` : ""}
                            </span>
                          ) : null}
                          {tk.tag && (() => {
                            const bg = getTagColor(tags, tk.tag, "T");
                            return (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                style={{ backgroundColor: bg, color: getContrastTextColor(bg) }}
                              >
                                {tk.tag}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showTaskModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleCreateDayTask}
            className="max-w-md w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-semibold text-white">
                  Nova Tarefa — {selectedDate.toLocaleDateString(locale)}
                </h3>
                <p className="text-xs text-slate-400">Associada diretamente a este dia</p>
              </div>
              <button
                type="button"
                onClick={() => setShowTaskModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {taskError && (
              <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-300">
                {taskError}
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-300 mb-1">Nome</label>
              <input
                value={taskName}
                onChange={(e) => setTaskName(e.target.value)}
                placeholder="Ex: Estudar capítulo 4"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                required
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t.priorityLabel}
                </label>
                <select
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(Number(e.target.value))}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                >
                  <option value={5}>5 - Urgente</option>
                  <option value={4}>4 - Alta</option>
                  <option value={3}>3 - Normal</option>
                  <option value={2}>2 - Baixa</option>
                  <option value={1}>1 - Mínima</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t.tagOptional}
                </label>
                <input
                  list="diary-task-tags"
                  value={taskTag}
                  onChange={(e) => setTaskTag(e.target.value)}
                  placeholder="Ex: Trabalho"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
                <datalist id="diary-task-tags">
                  {taskTags.map((tg) => (
                    <option key={tg.sync_id} value={tg.name} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={taskHasTime}
                  onChange={(e) => setTaskHasTime(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900"
                />
                Associar hora de início e fim (opcional)
              </label>
              {taskHasTime && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Início</label>
                    <input
                      type="time"
                      value={taskStartTime}
                      onChange={(e) => setTaskStartTime(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Fim (opc.)</label>
                    <input
                      type="time"
                      value={taskEndTime}
                      onChange={(e) => setTaskEndTime(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Aviso (m)</label>
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={taskReminder}
                      onChange={(e) => setTaskReminder(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Notas</label>
              <textarea
                value={taskNotes}
                onChange={(e) => setTaskNotes(e.target.value)}
                rows={2}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Subtarefas (1 por linha)
              </label>
              <textarea
                value={taskSubtasks}
                onChange={(e) => setTaskSubtasks(e.target.value)}
                rows={2}
                placeholder="Passo 1&#10;Passo 2"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowTaskModal(false)}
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
