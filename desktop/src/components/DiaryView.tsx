import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, Save, CheckCircle2, Check } from "lucide-react";
import { DATE_LOCALES, TRANSLATIONS, type LangCode } from "../i18n";
import type { DiaryEntryDto, TaskDto } from "../types";

const MOODS = ["😄", "🙂", "😐", "😔", "😤", "😴"];

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function DiaryView({
  lang,
  syncVersion = 0,
}: {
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
  const [content, setContent] = useState("");
  const [mood, setMood] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dayTasks, setDayTasks] = useState<TaskDto[]>([]);
  const [savedBanner, setSavedBanner] = useState(false);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedIso = toIsoDate(selectedDate);
  const yearMonth = `${currentMonth.getFullYear()}-${String(
    currentMonth.getMonth() + 1
  ).padStart(2, "0")}`;

  // Refs allow auto-save on unmount / date change without stale closures
  const latestRef = useRef({ iso: selectedIso, content, mood, dirty });
  latestRef.current = { iso: selectedIso, content, mood, dirty };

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

    const [dates, monthTasks] = await Promise.all([
      invoke<string[]>("get_diary_month_dates", { yearMonth }),
      invoke<TaskDto[]>("get_tasks_in_range", { startMs, endMs }),
    ]);
    setMonthEntryDates(new Set(dates));
    const taskDays = new Set<string>();
    for (const tk of monthTasks) {
      if (tk.due_date) taskDays.add(toIsoDate(new Date(tk.due_date)));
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
    // Only reload editor fields from disk when not dirty, or on date switch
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
        0, 0, 0, 0
      ).getTime();
      const endMs = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        23, 59, 59, 999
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

  // Debounced auto-save when user edits
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => {
      persistEntry(selectedIso, content, mood);
    }, 800);
    return () => clearTimeout(timer);
  }, [dirty, content, mood, selectedIso]);

  // Save on unmount if dirty + clear banner timer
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
          Notas diárias (gravação automática), estado de espírito e tarefas do dia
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
                  {(hasEntry || hasTask) && (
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
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Diary Editor + Day Tasks */}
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

            <textarea
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setDirty(true);
              }}
              rows={9}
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

          {dayTasks.length > 0 && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h4 className="text-sm font-semibold text-white">
                {t.dayTasksLabel} ({dayTasks.length})
              </h4>
              <div className="space-y-2">
                {dayTasks.map((tk) => (
                  <div
                    key={tk.sync_id}
                    className="flex items-center gap-3 text-sm"
                  >
                    <button
                      onClick={() => handleToggleTask(tk)}
                      className={`w-5 h-5 rounded-md border flex items-center justify-center ${
                        tk.is_completed
                          ? "bg-emerald-600 border-emerald-500 text-white"
                          : "border-slate-600"
                      }`}
                    >
                      {tk.is_completed && <Check className="w-3.5 h-3.5" />}
                    </button>
                    <span
                      className={
                        tk.is_completed
                          ? "line-through text-slate-500"
                          : "text-slate-200"
                      }
                    >
                      {tk.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
