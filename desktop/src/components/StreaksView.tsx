import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Flame,
  Plus,
  Check,
  Archive,
  Trash2,
  X,
  Pencil,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  RotateCcw,
} from "lucide-react";
import { DATE_LOCALES, TRANSLATIONS, type LangCode } from "../i18n";
import type { StreakDto, TagDto } from "../types";
import { getTagColor } from "../utils/tags";
import { swapSyncIdOrder } from "../utils/reorder";
import { getContrastTextColor } from "../utils/schedule";
import { useUndoToast } from "../hooks/useUndoToast";

const TYPE_LABELS: Record<string, string> = {
  D: "Diária",
  S: "Semanal",
  M: "Mensal",
};

const WEEKDAYS = [
  { id: 1, label: "Seg" },
  { id: 2, label: "Ter" },
  { id: 3, label: "Qua" },
  { id: 4, label: "Qui" },
  { id: 5, label: "Sex" },
  { id: 6, label: "Sáb" },
  { id: 7, label: "Dom" },
];

function toDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export default function StreaksView({
  tags,
  lang,
  syncVersion = 0,
}: {
  tags: TagDto[];
  lang: LangCode;
  syncVersion?: number;
}) {
  const t = TRANSLATIONS[lang];
  const [streaks, setStreaks] = useState<StreakDto[]>([]);
  const [filterType, setFilterType] = useState<"ALL" | "D" | "S" | "M">("ALL");
  const [showArchived, setShowArchived] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [editingSyncId, setEditingSyncId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [streakType, setStreakType] = useState<"D" | "S" | "M">("D");
  const [tag, setTag] = useState("");
  const [remindTime, setRemindTime] = useState("");
  const [notifyDays, setNotifyDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);

  const [calendarStreak, setCalendarStreak] = useState<StreakDto | null>(null);
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const { undoItem, showUndo, clearUndo } = useUndoToast();

  const loadStreaks = async () => {
    try {
      const data = await invoke<StreakDto[]>("get_streaks", {
        includeArchived: showArchived,
      });
      setStreaks(data);
      setCalendarStreak((cur) =>
        cur ? data.find((x) => x.sync_id === cur.sync_id) || null : null
      );
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  useEffect(() => {
    loadStreaks();
  }, [showArchived, syncVersion]);

  const openCreateModal = () => {
    setEditingSyncId(null);
    setName("");
    setStreakType("D");
    setTag("");
    setRemindTime("");
    setNotifyDays([1, 2, 3, 4, 5, 6, 7]);
    setShowModal(true);
  };

  const openEditModal = (s: StreakDto) => {
    setEditingSyncId(s.sync_id);
    setName(s.name);
    setStreakType(s.type);
    setTag(s.tag ?? "");
    setRemindTime(
      s.remind_hour !== null && s.remind_minute !== null
        ? `${String(s.remind_hour).padStart(2, "0")}:${String(
            s.remind_minute
          ).padStart(2, "0")}`
        : ""
    );
    setNotifyDays(
      s.notify_days && s.notify_days.length > 0
        ? s.notify_days
        : [1, 2, 3, 4, 5, 6, 7]
    );
    setShowModal(true);
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    let remind_hour: number | null = null;
    let remind_minute: number | null = null;
    if (remindTime.includes(":")) {
      const [h, m] = remindTime.split(":").map(Number);
      if (!Number.isNaN(h) && !Number.isNaN(m)) {
        remind_hour = h;
        remind_minute = m;
      }
    }

    if (editingSyncId) {
      await invoke("update_streak", {
        input: {
          sync_id: editingSyncId,
          name: name.trim(),
          type: streakType,
          tag: tag.trim() || null,
          remind_hour,
          remind_minute,
          notify_days: notifyDays,
        },
      });
    } else {
      await invoke("create_streak", {
        input: {
          name: name.trim(),
          type: streakType,
          tag: tag.trim() || null,
          remind_hour,
          remind_minute,
          notify_days: notifyDays,
        },
      });
    }

    setShowModal(false);
    await loadStreaks();
  };

  const handleToggle = async (syncId: string) => {
    const prev = streaks;
    setStreaks((list) =>
      list.map((s) =>
        s.sync_id === syncId
          ? {
              ...s,
              is_completed: !s.is_completed,
              count: s.is_completed ? Math.max(0, s.count - 1) : s.count + 1,
            }
          : s
      )
    );
    try {
      await invoke("toggle_streak_today", { syncId });
      await loadStreaks();
    } catch (err) {
      setStreaks(prev);
      setErrorMsg(String(err));
    }
  };

  const handleTogglePastDate = async (syncId: string, cell: Date) => {
    const dateIso = toDayKey(cell.getTime());
    try {
      await invoke("toggle_streak_date", { syncId, dateIso });
      await loadStreaks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleArchive = async (s: StreakDto) => {
    try {
      await invoke("archive_streak", {
        syncId: s.sync_id,
        archived: !s.is_archived,
      });
      await loadStreaks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleDelete = async (s: StreakDto) => {
    try {
      await invoke("delete_streak", { syncId: s.sync_id });
      showUndo({ syncId: s.sync_id, label: s.name });
      await loadStreaks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleUndoDelete = async () => {
    if (!undoItem) return;
    try {
      await invoke("restore_deleted", {
        entityType: "streak",
        syncId: undoItem.syncId,
      });
      clearUndo();
      await loadStreaks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const streakTags = tags.filter((tg) => tg.type === "S");
  const filtered = streaks.filter(
    (s) => filterType === "ALL" || s.type === filterType
  );

  const handleMoveStreak = async (index: number, direction: -1 | 1) => {
    const nextOrder = swapSyncIdOrder(
      filtered.map((s) => s.sync_id),
      index,
      direction
    );
    if (!nextOrder) return;
    try {
      await invoke("reorder_entities", {
        entityType: "streak",
        orderedSyncIds: nextOrder,
      });
      await loadStreaks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const calCells = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const first = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const offset = (first.getDay() + 6) % 7;
    const cells: (Date | null)[] = Array(offset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(new Date(year, month, d));
    }
    return cells;
  }, [calMonth]);

  const calendarCompletedKeys = useMemo(() => {
    if (!calendarStreak) return new Set<string>();
    return new Set(calendarStreak.completed_dates.map(toDayKey));
  }, [calendarStreak]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">{t.streaks}</h2>
          <p className="text-sm text-slate-400">
            Mantém a consistência diária, semanal e mensal
          </p>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900"
            />
            {t.showArchived}
          </label>
          <button
            onClick={openCreateModal}
            className="flex items-center gap-2 rounded-xl bg-orange-600 hover:bg-orange-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            {t.newStreak}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="text-red-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex gap-2">
        {(["ALL", "D", "S", "M"] as const).map((tp) => (
          <button
            key={tp}
            onClick={() => setFilterType(tp)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
              filterType === tp
                ? "bg-indigo-600 text-white"
                : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
            }`}
          >
            {tp === "ALL" ? t.allLabel : TYPE_LABELS[tp]}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma streak encontrada. Cria uma nova ou importa o teu backup JSON nas Definições.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((s, idx) => {
            const canMoveUp =
              filterType === "ALL" &&
              idx > 0 &&
              filtered[idx - 1].is_archived === s.is_archived;
            const canMoveDown =
              filterType === "ALL" &&
              idx < filtered.length - 1 &&
              filtered[idx + 1].is_archived === s.is_archived;
            return (
            <div
              key={s.sync_id}
              className={`rounded-2xl border p-4 flex flex-col justify-between gap-4 transition ${
                s.is_completed
                  ? "border-emerald-500/40 bg-emerald-950/20"
                  : "border-slate-800 bg-slate-900/70"
              } ${s.is_archived ? "opacity-60" : ""}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] uppercase tracking-wider px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                      {TYPE_LABELS[s.type] ?? s.type}
                    </span>
                    {s.tag && (() => {
                      const tagBg = getTagColor(tags, s.tag, "S");
                      return (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                          style={{ backgroundColor: tagBg, color: getContrastTextColor(tagBg) }}
                        >
                          {s.tag}
                        </span>
                      );
                    })()}
                    {s.remind_hour !== null && s.remind_minute !== null && (
                      <span className="text-[11px] text-slate-400">
                        ⏰ {String(s.remind_hour).padStart(2, "0")}:
                        {String(s.remind_minute).padStart(2, "0")}
                      </span>
                    )}
                  </div>
                  <h3 className="font-semibold text-white text-base">{s.name}</h3>
                </div>

                <button
                  onClick={() => handleToggle(s.sync_id)}
                  title={s.is_completed ? "Desmarcar" : "Concluir período atual"}
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition ${
                    s.is_completed
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white"
                  }`}
                >
                  <Check className="w-5 h-5" />
                </button>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                <div className="flex items-center gap-1.5 text-orange-400 font-bold text-sm">
                  <Flame className="w-4 h-4 fill-orange-500/30" />
                  <span>{s.count}</span>
                </div>
                <div className="flex items-center gap-1">
                  {canMoveUp && (
                    <button
                      onClick={() => handleMoveStreak(idx, -1)}
                      title={t.moveUp}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {canMoveDown && (
                    <button
                      onClick={() => handleMoveStreak(idx, 1)}
                      title={t.moveDown}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    onClick={() => {
                      const now = new Date();
                      setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                      setCalendarStreak(s);
                    }}
                    title="Calendário de histórico"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  >
                    <Calendar className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => openEditModal(s)}
                    title={t.edit}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleArchive(s)}
                    title={s.is_archived ? "Desarquivar" : "Arquivar"}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDelete(s)}
                    title={t.delete}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}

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

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSaveModal}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">
                {editingSyncId ? "Editar Streak" : "Nova Streak"}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Nome</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Ler 20 páginas"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                required
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">Frequência</label>
                <select
                  value={streakType}
                  onChange={(e) => setStreakType(e.target.value as "D" | "S" | "M")}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                >
                  <option value="D">Diária</option>
                  <option value="S">Semanal</option>
                  <option value="M">Mensal</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Tag (opcional)</label>
                <input
                  list="streak-tags-list"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Ex: Saúde"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
                <datalist id="streak-tags-list">
                  {streakTags.map((tg) => (
                    <option key={tg.sync_id} value={tg.name} />
                  ))}
                </datalist>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Lembrete diário (opcional)
              </label>
              <input
                type="time"
                value={remindTime}
                onChange={(e) => setRemindTime(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">
                {streakType === "M" ? "Dias do mês para notificação (1–31)" : "Dias para notificação"}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {streakType === "M"
                  ? Array.from({ length: 31 }, (_, i) => i + 1).map((dayNum) => {
                      const active = notifyDays.includes(dayNum);
                      return (
                        <button
                          type="button"
                          key={dayNum}
                          onClick={() =>
                            setNotifyDays((prev) =>
                              prev.includes(dayNum)
                                ? prev.filter((x) => x !== dayNum)
                                : [...prev, dayNum]
                            )
                          }
                          className={`w-8 py-1 rounded-lg text-xs font-medium transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-950 border border-slate-800 text-slate-400"
                          }`}
                        >
                          {dayNum}
                        </button>
                      );
                    })
                  : WEEKDAYS.map((wd) => {
                      const active = notifyDays.includes(wd.id);
                      return (
                        <button
                          type="button"
                          key={wd.id}
                          onClick={() =>
                            setNotifyDays((prev) =>
                              prev.includes(wd.id)
                                ? prev.filter((x) => x !== wd.id)
                                : [...prev, wd.id]
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-950 border border-slate-800 text-slate-400"
                          }`}
                        >
                          {t.weekdayShort[wd.id - 1] ?? wd.label}
                        </button>
                      );
                    })}
              </div>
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
                className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-sm font-medium text-white"
              >
                {t.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {calendarStreak && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-white">{calendarStreak.name}</h3>
                <p className="text-xs text-slate-400">
                  Clica num dia para marcar/desmarcar histórico
                </p>
              </div>
              <button
                onClick={() => setCalendarStreak(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex items-center justify-between">
              <button
                onClick={() =>
                  setCalMonth(
                    new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1)
                  )
                }
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold text-white capitalize">
                {calMonth.toLocaleDateString(DATE_LOCALES[lang], {
                  month: "long",
                  year: "numeric",
                })}
              </span>
              <button
                onClick={() =>
                  setCalMonth(
                    new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1)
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
              {calCells.map((cell, idx) => {
                if (!cell) return <div key={idx} />;
                const key = toDayKey(cell.getTime());
                const todayKey = toDayKey(Date.now());
                const isFuture = key > todayKey;
                const done = calendarCompletedKeys.has(key);
                return (
                  <button
                    key={key}
                    disabled={isFuture}
                    onClick={() => handleTogglePastDate(calendarStreak.sync_id, cell)}
                    className={`h-9 rounded-xl text-xs font-medium transition ${
                      isFuture
                        ? "bg-slate-950/40 text-slate-600 border border-slate-800/40 cursor-not-allowed opacity-50"
                        : done
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-950 text-slate-300 hover:bg-slate-800 border border-slate-800"
                    }`}
                  >
                    {cell.getDate()}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
