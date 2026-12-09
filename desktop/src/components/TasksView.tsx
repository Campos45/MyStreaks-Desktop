import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Plus,
  Check,
  Archive,
  Trash2,
  ChevronDown,
  ChevronRight,
  X,
} from "lucide-react";
import type { TagDto, TaskDto } from "../types";

const PRIORITY_BADGE: Record<number, { label: string; cls: string }> = {
  1: { label: "Alta", cls: "bg-red-500/20 text-red-300 border-red-500/30" },
  2: { label: "Média", cls: "bg-amber-500/20 text-amber-300 border-amber-500/30" },
  3: { label: "Normal", cls: "bg-slate-800 text-slate-300 border-slate-700" },
};

export default function TasksView({ tags }: { tags: TagDto[] }) {
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showModal, setShowModal] = useState(false);

  const [name, setName] = useState("");
  const [priority, setPriority] = useState(3);
  const [tag, setTag] = useState("");
  const [notes, setNotes] = useState("");
  const [subtasksText, setSubtasksText] = useState("");

  const loadTasks = async () => {
    const data = await invoke<TaskDto[]>("get_tasks", {
      includeArchived: showArchived,
    });
    setTasks(data);
  };

  useEffect(() => {
    loadTasks();
  }, [showArchived]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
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
        due_date: null,
        subtasks,
      },
    });
    setName("");
    setPriority(3);
    setTag("");
    setNotes("");
    setSubtasksText("");
    setShowModal(false);
    await loadTasks();
  };

  const handleToggleTask = async (task: TaskDto) => {
    await invoke("toggle_task", {
      syncId: task.sync_id,
      isCompleted: !task.is_completed,
      completionNote: null,
    });
    await loadTasks();
  };

  const handleToggleSubtask = async (subSyncId: string, current: boolean) => {
    await invoke("toggle_subtask", {
      syncId: subSyncId,
      isCompleted: !current,
    });
    await loadTasks();
  };

  const handleArchive = async (task: TaskDto) => {
    await invoke("archive_task", {
      syncId: task.sync_id,
      archived: !task.is_archived,
    });
    await loadTasks();
  };

  const handleDelete = async (syncId: string) => {
    await invoke("delete_task", { syncId });
    await loadTasks();
  };

  const getTagColor = (tagName: string | null) => {
    if (!tagName) return "#64748b";
    const found = tags.find(
      (t) => t.name.toLowerCase() === tagName.toLowerCase() && t.type === "T"
    );
    return found?.color || "#6366f1";
  };

  const pending = tasks.filter((t) => !t.is_completed);
  const completed = tasks.filter((t) => t.is_completed);

  const renderTask = (task: TaskDto) => {
    const isExpanded = !!expanded[task.sync_id];
    const badge = PRIORITY_BADGE[task.priority] || PRIORITY_BADGE[3];
    const hasDetails = Boolean(task.notes || task.subtasks.length > 0 || task.completion_note);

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
                {task.tag && (
                  <span
                    className="text-[11px] px-2 py-0.5 rounded-md text-white font-medium"
                    style={{ backgroundColor: getTagColor(task.tag) }}
                  >
                    {task.tag}
                  </span>
                )}
              </div>

              {task.subtasks.length > 0 && (
                <p className="text-xs text-slate-400">
                  {task.subtasks.filter((s) => s.is_completed).length}/{task.subtasks.length} subtarefas
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            {hasDetails && (
              <button
                onClick={() =>
                  setExpanded((prev) => ({ ...prev, [task.sync_id]: !prev[task.sync_id] }))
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
              onClick={() => handleArchive(task)}
              title={task.is_archived ? "Desarquivar" : "Arquivar"}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <Archive className="w-4 h-4" />
            </button>
            <button
              onClick={() => handleDelete(task.sync_id)}
              title="Eliminar"
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isExpanded && hasDetails && (
          <div className="mt-3 pt-3 border-t border-slate-800/80 pl-8 space-y-2">
            {task.notes && <p className="text-xs text-slate-300 whitespace-pre-wrap">{task.notes}</p>}
            {task.completion_note && (
              <p className="text-xs text-emerald-400">Nota de conclusão: {task.completion_note}</p>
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
          <h2 className="text-2xl font-bold text-white">Tarefas</h2>
          <p className="text-sm text-slate-400">
            {pending.length} pendentes • {completed.length} concluídas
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
            Mostrar arquivadas
          </label>
          <button
            onClick={() => setShowModal(true)}
            className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            Nova Tarefa
          </button>
        </div>
      </div>

      {tasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma tarefa encontrada.
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-2.5">{pending.map(renderTask)}</div>
          {completed.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Concluídas ({completed.length})
              </h3>
              {completed.map(renderTask)}
            </div>
          )}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleCreate}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">Nova Tarefa</h3>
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
                  <option value={1}>1 - Alta</option>
                  <option value={2}>2 - Média</option>
                  <option value={3}>3 - Normal</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Tag (opcional)</label>
                <input
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Ex: Trabalho"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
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
