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
} from "lucide-react";
import type { TaskDto } from "../types";

const DAY_NAMES = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function getMonday(d: Date): Date {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  return date;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export default function WeekView() {
  const [weekStart, setWeekStart] = useState<Date>(() => getMonday(new Date()));
  const [activities, setActivities] = useState<TaskDto[]>([]);
  const [showModal, setShowModal] = useState(false);

  const [selectedDayIdx, setSelectedDayIdx] = useState(0);
  const [name, setName] = useState("");
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [notes, setNotes] = useState("");
  const [reminderMins, setReminderMins] = useState(15);
  const [repeatDays, setRepeatDays] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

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

    const data = await invoke<TaskDto[]>("get_tasks_in_range", {
      startMs,
      endMs,
    });
    setActivities(data);
  };

  useEffect(() => {
    loadActivities();
  }, [weekStart]);

  const openAddModal = (dayIdx: number) => {
    setSelectedDayIdx(dayIdx);
    setRepeatDays([dayIdx]);
    setName("");
    setStartTime("09:00");
    setEndTime("10:00");
    setNotes("");
    setReminderMins(15);
    setError(null);
    setShowModal(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (endTime < startTime) {
      setError("A hora de fim não pode ser anterior à hora de início.");
      return;
    }

    const [sh, sm] = startTime.split(":").map(Number);
    const [eh, em] = endTime.split(":").map(Number);
    const targetDays = repeatDays.length > 0 ? repeatDays : [selectedDayIdx];
    const recurrenceId =
      targetDays.length > 1 ? crypto.randomUUID() : null;

    const items = targetDays.map((idx) => {
      const day = days[idx];
      const due = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        sh,
        sm,
        0,
        0
      ).getTime();
      const end = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        eh,
        em,
        0,
        0
      ).getTime();
      return {
        name: name.trim(),
        due_date: due,
        end_date: end,
        notes: notes.trim() || null,
        reminder_minutes_before: reminderMins,
        recurrence_id: recurrenceId,
      };
    });

    await invoke("create_week_activities", { items });
    setShowModal(false);
    await loadActivities();
  };

  const handleToggle = async (task: TaskDto) => {
    await invoke("toggle_task", {
      syncId: task.sync_id,
      isCompleted: !task.is_completed,
      completionNote: null,
    });
    await loadActivities();
  };

  const handleDelete = async (task: TaskDto) => {
    await invoke("delete_task", { syncId: task.sync_id });
    await loadActivities();
  };

  const today = new Date();
  const weekLabel = `${days[0].toLocaleDateString("pt-PT", {
    day: "2-digit",
    month: "short",
  })} – ${days[6].toLocaleDateString("pt-PT", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">Semana</h2>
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
            Hoje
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
            Adicionar
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-7 gap-3">
        {days.map((day, idx) => {
          const isToday = isSameDay(day, today);
          const dayItems = activities.filter(
            (a) => a.due_date && isSameDay(new Date(a.due_date), day)
          );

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
                    {DAY_NAMES[idx]}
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

              <div className="space-y-2 flex-1">
                {dayItems.map((item) => (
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
                          onClick={() => handleDelete(item)}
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

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleCreate}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">
                Nova Atividade Semanal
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
                <label className="block text-xs text-slate-300 mb-1">Fim</label>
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

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">
                Dias da semana
              </label>
              <div className="flex flex-wrap gap-1.5">
                {DAY_NAMES.map((label, idx) => {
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
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white"
              >
                Guardar
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
