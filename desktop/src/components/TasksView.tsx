import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Plus,
  Check,
  Archive,
  Trash2,
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  X,
  Pencil,
  Search,
  RotateCcw,
} from "lucide-react";
import { DATE_LOCALES, TRANSLATIONS, type LangCode } from "../i18n";
import type { TagDto, TaskDto } from "../types";
import { getTagColor } from "../utils/tags";
import { swapSyncIdOrder } from "../utils/reorder";
import { buildTaskTimestamps, formatTimeHHmm, getContrastTextColor, toIsoDate } from "../utils/schedule";
import { useUndoToast } from "../hooks/useUndoToast";

const PRIORITY_BADGE: Record<number, { label: string; cls: string }> = {
  5: { label: "★★★★★ Urgente", cls: "bg-red-500/20 text-red-300 border-red-500/30" },
  4: { label: "★★★★ Alta", cls: "bg-orange-500/20 text-orange-300 border-orange-500/30" },
  3: { label: "★★★ Normal", cls: "bg-amber-500/20 text-amber-300 border-amber-500/30" },
  2: { label: "★★ Baixa", cls: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30" },
  1: { label: "★ Mínima", cls: "bg-slate-800 text-slate-300 border-slate-700" },
};

export default function TasksView({
  tags,
  lang,
  syncVersion = 0,
}: {
  tags: TagDto[];
  lang: LangCode;
  syncVersion?: number;
}) {
  const t = TRANSLATIONS[lang];
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [includeRecurring, setIncludeRecurring] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterTag, setFilterTag] = useState("");
  const [filterPriority, setFilterPriority] = useState<number>(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskDto | null>(null);
  const [name, setName] = useState("");
  const [priority, setPriority] = useState(3);
  const [tag, setTag] = useState("");
  const [notes, setNotes] = useState("");
  const [dueDayStr, setDueDayStr] = useState("");
  const [hasTime, setHasTime] = useState(false);
  const [startTimeStr, setStartTimeStr] = useState("09:00");
  const [endTimeStr, setEndTimeStr] = useState("");
  const [reminderMinsStr, setReminderMinsStr] = useState("");
  const [subtasksText, setSubtasksText] = useState("");
  const [editSubtasks, setEditSubtasks] = useState<
    { sync_id: string | null; name: string; is_completed: boolean }[]
  >([]);
  const [newSubtaskName, setNewSubtaskName] = useState("");

  const [completingTask, setCompletingTask] = useState<TaskDto | null>(null);
  const [completionNoteInput, setCompletionNoteInput] = useState("");

  const { undoItem, showUndo, clearUndo } = useUndoToast();

  const loadTasks = async () => {
    try {
      const data = await invoke<TaskDto[]>("get_tasks", {
        includeArchived: showArchived,
        includeRecurring,
      });
      setTasks(data);
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  useEffect(() => {
    loadTasks();
  }, [showArchived, includeRecurring, syncVersion]);

  const openCreateModal = () => {
    setEditingTask(null);
    setName("");
    setPriority(3);
    setTag("");
    setNotes("");
    setDueDayStr("");
    setHasTime(false);
    setStartTimeStr("09:00");
    setEndTimeStr("");
    setReminderMinsStr("");
    setSubtasksText("");
    setEditSubtasks([]);
    setShowModal(true);
  };

  const openEditModal = (task: TaskDto) => {
    setEditingTask(task);
    setName(task.name);
    setPriority(Math.min(5, Math.max(1, task.priority || 3)));
    setTag(task.tag ?? "");
    setNotes(task.notes ?? "");
    if (task.due_date) {
      const targetDayMs = task.end_date ?? task.due_date;
      setDueDayStr(toIsoDate(new Date(targetDayMs)));
      if (task.is_all_day) {
        setHasTime(false);
        setStartTimeStr("09:00");
        setEndTimeStr("");
      } else {
        setHasTime(true);
        setStartTimeStr(formatTimeHHmm(task.due_date));
        setEndTimeStr(task.end_date ? formatTimeHHmm(task.end_date) : "");
      }
    } else {
      setDueDayStr("");
      setHasTime(false);
      setStartTimeStr("09:00");
      setEndTimeStr("");
    }
    setReminderMinsStr(
      task.reminder_minutes_before !== null && task.reminder_minutes_before !== undefined
        ? String(task.reminder_minutes_before)
        : ""
    );
    setEditSubtasks(
      task.subtasks.map((s) => ({
        sync_id: s.sync_id,
        name: s.name,
        is_completed: s.is_completed,
      }))
    );
    setNewSubtaskName("");
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const built = buildTaskTimestamps(dueDayStr, hasTime, startTimeStr, endTimeStr);
    if (built.error) {
      setErrorMsg(built.error);
      return;
    }
    const parsedReminder =
      built.isAllDay || reminderMinsStr.trim() === ""
        ? null
        : Math.max(0, Number(reminderMinsStr));

    if (editingTask) {
      await invoke("update_task", {
        input: {
          sync_id: editingTask.sync_id,
          name: name.trim(),
          priority,
          tag: tag.trim() || null,
          notes: notes.trim() || null,
          due_date: built.dueMs,
          end_date: built.endMs,
          reminder_minutes_before: parsedReminder,
          is_all_day: built.isAllDay,
          subtasks: editSubtasks.filter((s) => s.name.trim().length > 0),
        },
      });
    } else {
      const subtasks = subtasksText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      await invoke("create_task", {
        input: {
          name: name.trim(),
          priority,
          tag: tag.trim() || null,
          notes: notes.trim() || null,
          due_date: built.dueMs,
          end_date: built.endMs,
          reminder_minutes_before: parsedReminder,
          is_all_day: built.isAllDay,
          subtasks,
        },
      });
    }

    setShowModal(false);
    await loadTasks();
  };

  const handleToggleTask = async (task: TaskDto) => {
    if (!task.is_completed) {
      setCompletionNoteInput("");
      setCompletingTask(task);
      return;
    }
    const prev = tasks;
    setTasks((list) =>
      list.map((tk) => (tk.sync_id === task.sync_id ? { ...tk, is_completed: false } : tk))
    );
    try {
      await invoke("toggle_task", {
        syncId: task.sync_id,
        isCompleted: false,
        completionNote: null,
      });
      await loadTasks();
    } catch (err) {
      setTasks(prev);
      setErrorMsg(String(err));
    }
  };

  const confirmCompleteTask = async (withNote: boolean) => {
    if (!completingTask) return;
    const target = completingTask;
    const note = withNote && completionNoteInput.trim() ? completionNoteInput.trim() : null;
    setCompletingTask(null);
    const prev = tasks;
    setTasks((list) =>
      list.map((tk) =>
        tk.sync_id === target.sync_id ? { ...tk, is_completed: true, completion_note: note } : tk
      )
    );
    try {
      await invoke("toggle_task", {
        syncId: target.sync_id,
        isCompleted: true,
        completionNote: note,
      });
      await loadTasks();
    } catch (err) {
      setTasks(prev);
      setErrorMsg(String(err));
    }
  };

  const handleToggleSubtask = async (subSyncId: string, current: boolean) => {
    const prev = tasks;
    setTasks((list) =>
      list.map((tk) => ({
        ...tk,
        subtasks: tk.subtasks.map((s) =>
          s.sync_id === subSyncId ? { ...s, is_completed: !current } : s
        ),
      }))
    );
    try {
      await invoke("toggle_subtask", {
        syncId: subSyncId,
        isCompleted: !current,
      });
      await loadTasks();
    } catch (err) {
      setTasks(prev);
      setErrorMsg(String(err));
    }
  };

  const handleArchive = async (task: TaskDto) => {
    try {
      await invoke("archive_task", {
        syncId: task.sync_id,
        archived: !task.is_archived,
      });
      await loadTasks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleDelete = async (task: TaskDto) => {
    try {
      await invoke("delete_task", { syncId: task.sync_id });
      showUndo({ syncId: task.sync_id, label: task.name });
      await loadTasks();
    } catch (err) {
      setErrorMsg(String(err));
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
      await loadTasks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const taskTags = tags.filter((tg) => tg.type === "T");

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = task.name.toLowerCase().includes(q);
        const matchNotes = (task.notes || "").toLowerCase().includes(q);
        if (!matchName && !matchNotes) return false;
      }
      if (filterTag && (task.tag || "").toLowerCase() !== filterTag.toLowerCase()) {
        return false;
      }
      if (filterPriority > 0 && task.priority !== filterPriority) {
        return false;
      }
      return true;
    });
  }, [tasks, searchQuery, filterTag, filterPriority]);

  const pending = useMemo(
    () => filteredTasks.filter((tk) => !tk.is_completed),
    [filteredTasks]
  );
  const completed = useMemo(
    () => filteredTasks.filter((tk) => tk.is_completed),
    [filteredTasks]
  );

  const isUnfiltered = !searchQuery.trim() && !filterTag && filterPriority === 0;

  const handleMoveTask = async (
    group: TaskDto[],
    index: number,
    direction: -1 | 1
  ) => {
    const nextOrder = swapSyncIdOrder(
      group.map((tk) => tk.sync_id),
      index,
      direction
    );
    if (!nextOrder) return;
    try {
      await invoke("reorder_entities", {
        entityType: "task",
        orderedSyncIds: nextOrder,
      });
      await loadTasks();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const renderTask = (task: TaskDto, idx: number, group: TaskDto[]) => {
    const isExpanded = !!expanded[task.sync_id];
    const badge = PRIORITY_BADGE[task.priority] || PRIORITY_BADGE[3];
    const canMoveUp = isUnfiltered && idx > 0 && group[idx - 1].priority === task.priority;
    const canMoveDown =
      isUnfiltered && idx < group.length - 1 && group[idx + 1].priority === task.priority;
    const hasDetails = Boolean(
      task.notes || task.subtasks.length > 0 || task.completion_note
    );

    return (
      <div
        key={task.sync_id}
        className={`rounded-2xl border p-4 transition ${
          task.is_completed
            ? "border-slate-800/70 bg-slate-900/40 opacity-75"
            : "border-slate-800 bg-slate-900/80"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <button
              onClick={() => handleToggleTask(task)}
              className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                task.is_completed
                  ? "bg-emerald-600 border-emerald-500 text-white"
                  : "border-slate-600 hover:border-indigo-400"
              }`}
            >
              {task.is_completed && <Check className="w-3.5 h-3.5" />}
            </button>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`font-medium text-sm ${
                    task.is_completed ? "line-through text-slate-400" : "text-white"
                  }`}
                >
                  {task.name}
                </span>
                <span className={`text-[11px] px-2 py-0.5 rounded-md border ${badge.cls}`}>
                  {badge.label}
                </span>
                {task.tag && (() => {
                  const tagBg = getTagColor(tags, task.tag, "T");
                  return (
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                      style={{ backgroundColor: tagBg, color: getContrastTextColor(tagBg) }}
                    >
                      {task.tag}
                    </span>
                  );
                })()}
                {task.due_date && (
                  <span className="text-[11px] text-slate-400">
                    📅{" "}
                    {task.is_all_day
                      ? new Date(task.due_date).toLocaleDateString(DATE_LOCALES[lang], {
                          day: "2-digit",
                          month: "short",
                        }) + " (Dia todo)"
                      : `${new Date(task.due_date).toLocaleString(DATE_LOCALES[lang], {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}${task.end_date ? ` – ${formatTimeHHmm(task.end_date)}` : ""}`}
                  </span>
                )}
              </div>

              {task.subtasks.length > 0 && (
                <p className="text-xs text-slate-400">
                  {task.subtasks.filter((s) => s.is_completed).length}/
                  {task.subtasks.length} subtarefas
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            {canMoveUp && (
              <button
                onClick={() => handleMoveTask(group, idx, -1)}
                title={t.moveUp}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            )}
            {canMoveDown && (
              <button
                onClick={() => handleMoveTask(group, idx, 1)}
                title={t.moveDown}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            )}
            {hasDetails && (
              <button
                onClick={() =>
                  setExpanded((prev) => ({
                    ...prev,
                    [task.sync_id]: !prev[task.sync_id],
                  }))
                }
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                {isExpanded ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
              </button>
            )}
            <button
              onClick={() => openEditModal(task)}
              title={t.edit}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <Pencil className="w-4 h-4" />
            </button>
            <button
              onClick={() => handleArchive(task)}
              title={task.is_archived ? "Desarquivar" : "Arquivar"}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <Archive className="w-4 h-4" />
            </button>
            <button
              onClick={() => handleDelete(task)}
              title={t.delete}
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isExpanded && hasDetails && (
          <div className="mt-3 pt-3 border-t border-slate-800/80 pl-8 space-y-2">
            {task.notes && (
              <p className="text-xs text-slate-300 whitespace-pre-wrap">{task.notes}</p>
            )}
            {task.completion_note && (
              <p className="text-xs text-emerald-400">
                Nota de conclusão: {task.completion_note}
              </p>
            )}
            {task.subtasks.map((sub) => (
              <label
                key={sub.sync_id}
                className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={sub.is_completed}
                  onChange={() => handleToggleSubtask(sub.sync_id, sub.is_completed)}
                  className="rounded border-slate-700 bg-slate-950"
                />
                <span className={sub.is_completed ? "line-through text-slate-500" : ""}>
                  {sub.name}
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">{t.tasks}</h2>
          <p className="text-sm text-slate-400">
            {pending.length} pendentes • {completed.length} concluídas
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={includeRecurring}
              onChange={(e) => setIncludeRecurring(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900"
            />
            {t.includeRecurring}
          </label>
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
            className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            {t.newTask}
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

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.search}
            className="w-full rounded-xl bg-slate-900 border border-slate-800 pl-9 pr-3 py-2 text-xs text-white"
          />
        </div>
        <select
          value={filterTag}
          onChange={(e) => setFilterTag(e.target.value)}
          className="rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-white"
        >
          <option value="">{t.allTags}</option>
          {taskTags.map((tg) => (
            <option key={tg.sync_id} value={tg.name}>
              {tg.name}
            </option>
          ))}
        </select>
        <select
          value={filterPriority}
          onChange={(e) => setFilterPriority(Number(e.target.value))}
          className="rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-white"
        >
          <option value={0}>{t.allPriorities}</option>
          <option value={5}>★★★★★ Urgente</option>
          <option value={4}>★★★★ Alta</option>
          <option value={3}>★★★ Normal</option>
          <option value={2}>★★ Baixa</option>
          <option value={1}>★ Mínima</option>
        </select>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma tarefa encontrada.
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-2.5">
            {pending.map((tk, idx) => renderTask(tk, idx, pending))}
          </div>
          {completed.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Concluídas ({completed.length})
              </h3>
              {completed.map((tk, idx) => renderTask(tk, idx, completed))}
            </div>
          )}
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

      {completingTask && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <div className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <h3 className="text-base font-semibold text-white">
              Concluir "{completingTask.name}"
            </h3>
            <textarea
              value={completionNoteInput}
              onChange={(e) => setCompletionNoteInput(e.target.value)}
              rows={3}
              placeholder="Nota de conclusão opcional..."
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCompletingTask(null)}
                className="px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
              <button
                onClick={() => confirmCompleteTask(true)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
              >
                Concluir
              </button>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSave}
            className="max-w-md w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">
                {editingTask ? "Editar Tarefa" : "Nova Tarefa"}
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
                placeholder="Ex: Preparar apresentação"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                required
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">Prioridade</label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                >
                  <option value={5}>5 - Urgente ★★★★★</option>
                  <option value={4}>4 - Alta ★★★★</option>
                  <option value={3}>3 - Normal ★★★</option>
                  <option value={2}>2 - Baixa ★★</option>
                  <option value={1}>1 - Mínima ★</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Tag (opcional)</label>
                <input
                  list="task-tags-list"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Ex: Trabalho"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
                <datalist id="task-tags-list">
                  {taskTags.map((tg) => (
                    <option key={tg.sync_id} value={tg.name} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-medium text-slate-300">
                  Associar a um dia (opcional)
                </label>
                {dueDayStr && (
                  <button
                    type="button"
                    onClick={() => {
                      setDueDayStr("");
                      setHasTime(false);
                      setEndTimeStr("");
                    }}
                    className="text-[11px] text-slate-400 hover:text-indigo-400"
                  >
                    Limpar dia
                  </button>
                )}
              </div>
              <input
                type="date"
                value={dueDayStr}
                onChange={(e) => {
                  setDueDayStr(e.target.value);
                  if (!e.target.value) {
                    setHasTime(false);
                    setEndTimeStr("");
                  }
                }}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              />

              {dueDayStr && (
                <div className="space-y-2.5 pt-1 border-t border-slate-800/80">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasTime}
                      onChange={(e) => {
                        setHasTime(e.target.checked);
                        if (e.target.checked && !startTimeStr) setStartTimeStr("09:00");
                      }}
                      className="rounded border-slate-700 bg-slate-900"
                    />
                    Associar hora de início e fim (opcional — mostra também na Semana)
                  </label>

                  {hasTime && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Hora de início
                        </label>
                        <input
                          type="time"
                          value={startTimeStr}
                          onChange={(e) => setStartTimeStr(e.target.value)}
                          className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Hora de fim (opc.)
                        </label>
                        <input
                          type="time"
                          value={endTimeStr}
                          onChange={(e) => setEndTimeStr(e.target.value)}
                          className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          {t.reminderMinutes}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={reminderMinsStr}
                          onChange={(e) => setReminderMinsStr(e.target.value)}
                          placeholder="15"
                          className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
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

            {editingTask ? (
              <div className="space-y-2">
                <label className="block text-xs text-slate-300">Subtarefas</label>
                {editSubtasks.map((sub, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={sub.is_completed}
                      onChange={(e) =>
                        setEditSubtasks((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, is_completed: e.target.checked } : x
                          )
                        )
                      }
                      className="rounded border-slate-700 bg-slate-950"
                    />
                    <input
                      value={sub.name}
                      onChange={(e) =>
                        setEditSubtasks((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, name: e.target.value } : x
                          )
                        )
                      }
                      className="flex-1 rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditSubtasks((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-slate-400 hover:text-red-400"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <div className="flex gap-2">
                  <input
                    value={newSubtaskName}
                    onChange={(e) => setNewSubtaskName(e.target.value)}
                    placeholder="Nova subtarefa..."
                    className="flex-1 rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newSubtaskName.trim()) return;
                      setEditSubtasks((prev) => [
                        ...prev,
                        { sync_id: null, name: newSubtaskName.trim(), is_completed: false },
                      ]);
                      setNewSubtaskName("");
                    }}
                    className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-white"
                  >
                    +
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  Subtarefas (1 por linha)
                </label>
                <textarea
                  value={subtasksText}
                  onChange={(e) => setSubtasksText(e.target.value)}
                  rows={3}
                  placeholder={"Criar slides\nRever notas"}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
              </div>
            )}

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
