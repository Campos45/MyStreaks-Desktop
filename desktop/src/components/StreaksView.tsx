import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Flame, Plus, Check, Archive, Trash2, X } from "lucide-react";
import type { StreakDto, TagDto } from "../types";

const TYPE_LABELS: Record<string, string> = {
  D: "Diária",
  S: "Semanal",
  M: "Mensal",
};

export default function StreaksView({ tags }: { tags: TagDto[] }) {
  const [streaks, setStreaks] = useState<StreakDto[]>([]);
  const [filterType, setFilterType] = useState<"ALL" | "D" | "S" | "M">("ALL");
  const [showArchived, setShowArchived] = useState(false);
  const [showModal, setShowModal] = useState(false);

  const [name, setName] = useState("");
  const [streakType, setStreakType] = useState<"D" | "S" | "M">("D");
  const [tag, setTag] = useState("");

  const loadStreaks = async () => {
    const data = await invoke<StreakDto[]>("get_streaks", {
      includeArchived: showArchived,
    });
    setStreaks(data);
  };

  useEffect(() => {
    loadStreaks();
  }, [showArchived]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await invoke("create_streak", {
      input: {
        name: name.trim(),
        type: streakType,
        tag: tag.trim() || null,
        remind_hour: null,
        remind_minute: null,
      },
    });
    setName("");
    setTag("");
    setShowModal(false);
    await loadStreaks();
  };

  const handleToggle = async (syncId: string) => {
    await invoke("toggle_streak_today", { syncId });
    await loadStreaks();
  };

  const handleArchive = async (s: StreakDto) => {
    await invoke("archive_streak", { syncId: s.sync_id, archived: !s.is_archived });
    await loadStreaks();
  };

  const handleDelete = async (syncId: string) => {
    await invoke("delete_streak", { syncId });
    await loadStreaks();
  };

  const getTagColor = (tagName: string | null) => {
    if (!tagName) return "#64748b";
    const found = tags.find(
      (t) => t.name.toLowerCase() === tagName.toLowerCase() && t.type === "S"
    );
    return found?.color || "#6366f1";
  };

  const filtered = streaks.filter(
    (s) => filterType === "ALL" || s.type === filterType
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">Streaks</h2>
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
            Mostrar arquivadas
          </label>
          <button
            onClick={() => setShowModal(true)}
            className="flex items-center gap-2 rounded-xl bg-orange-600 hover:bg-orange-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            Nova Streak
          </button>
        </div>
      </div>

      <div className="flex gap-2">
        {(["ALL", "D", "S", "M"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setFilterType(t)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
              filterType === t
                ? "bg-indigo-600 text-white"
                : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
            }`}
          >
            {t === "ALL" ? "Todas" : TYPE_LABELS[t]}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma streak encontrada. Cria uma nova ou importa o teu backup JSON nas Definições.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((s) => (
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
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] uppercase tracking-wider px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                      {TYPE_LABELS[s.type] ?? s.type}
                    </span>
                    {s.tag && (
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-md text-white font-medium"
                        style={{ backgroundColor: getTagColor(s.tag) }}
                      >
                        {s.tag}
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
                  <button
                    onClick={() => handleArchive(s)}
                    title={s.is_archived ? "Desarquivar" : "Arquivar"}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDelete(s.sync_id)}
                    title="Eliminar"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleCreate}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">Nova Streak</h3>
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
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Ex: Saúde"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
                />
              </div>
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
                className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-sm font-medium text-white"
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
