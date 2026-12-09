import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, Save, CheckCircle2, Check } from "lucide-react";
import type { DiaryEntryDto, TaskDto } from "../types";

const MOODS = ["😄", "🙂", "😐", "😔", "😤", "😴"];

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function DiaryView() {
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [monthEntryDates, setMonthEntryDates] = useState<Set<string>>(new Set());
  const [content, setContent] = useState("");
  const [mood, setMood] = useState<string | null>(null);
  const [dayTasks, setDayTasks] = useState<TaskDto[]>([]);
  const [savedBanner, setSavedBanner] = useState(false);

  const selectedIso = toIsoDate(selectedDate);
  const yearMonth = `${currentMonth.getFullYear()}-${String(
    currentMonth.getMonth() + 1
  ).padStart(2, "0")}`;

  const loadMonthDates = async () => {
    const dates = await invoke<string[]>("get_diary_month_dates", { yearMonth });
    setMonthEntryDates(new Set(dates));
  };

  const loadSelectedDay = async () => {
    const entry = await invoke<DiaryEntryDto | null>("get_diary_entry", {
      dateIso: selectedIso,
    });
    setContent(entry?.content ?? "");
    setMood(entry?.mood ?? null);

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
    loadMonthDates();
  }, [yearMonth]);

  useEffect(() => {
    loadSelectedDay();
  }, [selectedIso]);

  const handleSave = async () => {
    await invoke("upsert_diary_entry", {
      dateIso: selectedIso,
      content,
      mood,
    });
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2000);
    await loadMonthDates();
  };

  const handleToggleTask = async (task: TaskDto) => {
    await invoke("toggle_task", {
      syncId: task.sync_id,
      isCompleted: !task.is_completed,
      completionNote: null,
    });
    await loadSelectedDay();
  };

  const calendarCells = useMemo(() => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    const cells: (Date | null)[] = Array(startOffset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(new Date(year, month, d));
    }
    return cells;
  }, [currentMonth]);

  const todayIso = toIsoDate(new Date());

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white">Diário</h2>
        <p className="text-sm text-slate-400">
          Notas diárias, estado de espírito e tarefas do dia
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
              {currentMonth.toLocaleDateString("pt-PT", {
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
            {["S", "T", "Q", "Q", "S", "S", "D"].map((d, i) => (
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

              return (
                <button
                  key={iso}
                  onClick={() => setSelectedDate(cell)}
                  className={`relative h-9 rounded-xl text-xs font-medium flex flex-col items-center justify-center transition ${
                    isSelected
                      ? "bg-indigo-600 text-white"
                      : isToday
                      ? "border border-indigo-500/60 text-indigo-300"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span>{cell.getDate()}</span>
                  {hasEntry && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full mt-0.5 ${
                        isSelected ? "bg-white" : "bg-emerald-400"
                      }`}
                    />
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
                  {selectedDate.toLocaleDateString("pt-PT", {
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
                    onClick={() => setMood(mood === m ? null : m)}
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
              onChange={(e) => setContent(e.target.value)}
              rows={9}
              placeholder="Escreve sobre o teu dia..."
              className="w-full rounded-xl bg-slate-950 border border-slate-800 p-4 text-sm text-slate-100 focus:outline-none focus:border-indigo-500"
            />

            <div className="flex items-center justify-between">
              {savedBanner ? (
                <span className="flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" /> Guardado na BD encriptada
                </span>
              ) : (
                <span />
              )}
              <button
                onClick={handleSave}
                className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
              >
                <Save className="w-4 h-4" />
                Guardar Entrada
              </button>
            </div>
          </div>

          {dayTasks.length > 0 && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h4 className="text-sm font-semibold text-white">
                Tarefas deste dia ({dayTasks.length})
              </h4>
              <div className="space-y-2">
                {dayTasks.map((t) => (
                  <div
                    key={t.sync_id}
                    className="flex items-center gap-3 text-sm"
                  >
                    <button
                      onClick={() => handleToggleTask(t)}
                      className={`w-5 h-5 rounded-md border flex items-center justify-center ${
                        t.is_completed
                          ? "bg-emerald-600 border-emerald-500 text-white"
                          : "border-slate-600"
                      }`}
                    >
                      {t.is_completed && <Check className="w-3.5 h-3.5" />}
                    </button>
                    <span
                      className={
                        t.is_completed
                          ? "line-through text-slate-500"
                          : "text-slate-200"
                      }
                    >
                      {t.name}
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
