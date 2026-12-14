import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, X, GitMerge } from "lucide-react";
import { TRANSLATIONS, type LangCode } from "../i18n";
import type { SyncConflictDto } from "../types";

type ResolutionMode = "remote" | "local" | "merge";

function parseEntityObj(raw: string | null, isRemote: boolean): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (isRemote && obj && typeof obj === "object" && "entity" in obj) {
      return obj.entity as Record<string, unknown>;
    }
    return obj as Record<string, unknown>;
  } catch {
    return null;
  }
}

function summarizeFields(entityType: string, obj: Record<string, unknown> | null): string[] {
  if (!obj) return ["—"];
  const lines: string[] = [];
  if (entityType === "streak") {
    if (obj.name) lines.push(`Nome: ${String(obj.name)}`);
    if (obj.type) lines.push(`Tipo: ${String(obj.type)}`);
    if (typeof obj.completed_dates_json === "string") {
      try {
        const arr = JSON.parse(obj.completed_dates_json);
        lines.push(`Conclusões: ${Array.isArray(arr) ? arr.length : 0} dias`);
      } catch {
        lines.push("Conclusões: 0 dias");
      }
    }
    if (obj.tag) lines.push(`Tag: ${String(obj.tag)}`);
    if (obj.is_archived) lines.push("Arquivada: Sim");
  } else if (entityType === "task") {
    if (obj.name) lines.push(`Nome: ${String(obj.name)}`);
    lines.push(`Concluída: ${obj.is_completed ? "Sim" : "Não"}`);
    if (obj.priority !== undefined) lines.push(`Prioridade: ${String(obj.priority)}/5`);
    if (obj.tag) lines.push(`Tag: ${String(obj.tag)}`);
    if (Array.isArray(obj.subtasks)) lines.push(`Subtarefas: ${obj.subtasks.length}`);
    if (obj.due_date) {
      lines.push(
        obj.is_all_day
          ? `Dia: ${new Date(Number(obj.due_date)).toLocaleDateString()}`
          : `Prazo: ${new Date(Number(obj.due_date)).toLocaleString()}`
      );
    }
    if (obj.end_date) lines.push(`Fim: ${new Date(Number(obj.end_date)).toLocaleString()}`);
    if (obj.reminder_minutes_before !== undefined && obj.reminder_minutes_before !== null) {
      lines.push(`Aviso: ${String(obj.reminder_minutes_before)} min`);
    }
    if (obj.notes) lines.push(`Notas: ${String(obj.notes).slice(0, 60)}`);
    if (obj.is_archived) lines.push("Arquivada: Sim");
  } else if (entityType === "list") {
    if (obj.name) lines.push(`Título: ${String(obj.name)}`);
    if (typeof obj.content === "string") {
      const text = obj.content.replace(/<[^>]+>/g, " ").trim();
      lines.push(`Conteúdo: ${text.slice(0, 80) || "(vazio)"}`);
    }
    if (typeof obj.checklist_json === "string") {
      try {
        const arr = JSON.parse(obj.checklist_json);
        if (Array.isArray(arr) && arr.length > 0) {
          lines.push(`Checklist: ${arr.length} item(ns)`);
        }
      } catch {
        // ignore
      }
    }
    if (obj.tag) lines.push(`Tag: ${String(obj.tag)}`);
    if (obj.background_color) lines.push(`Cor: ${String(obj.background_color)}`);
    if (obj.is_pinned) lines.push("Fixada: Sim");
    if (obj.is_archived) lines.push("Arquivada: Sim");
  } else if (entityType === "diary") {
    if (obj.date_iso) lines.push(`Data: ${String(obj.date_iso)}`);
    if (obj.mood) lines.push(`Humor: ${String(obj.mood)}`);
    if (obj.content) lines.push(`Texto: ${String(obj.content).slice(0, 80)}`);
  } else if (entityType === "tag") {
    if (obj.name) lines.push(`Tag: ${String(obj.name)}`);
    if (obj.color) lines.push(`Cor: ${String(obj.color)}`);
    if (obj.type) lines.push(`Área: ${String(obj.type)}`);
  }
  return lines.length > 0 ? lines : [JSON.stringify(obj)];
}

export default function ConflictsModal({
  conflicts,
  lang,
  onClose,
  onResolved,
}: {
  conflicts: SyncConflictDto[];
  lang: LangCode;
  onClose: () => void;
  onResolved: () => Promise<void>;
}) {
  const t = TRANSLATIONS[lang];
  const [modes, setModes] = useState<Record<number, ResolutionMode>>(() => {
    const initial: Record<number, ResolutionMode> = {};
    for (const c of conflicts) {
      initial[c.id] = c.entity_type === "streak" ? "merge" : "remote";
    }
    return initial;
  });
  const [saving, setSaving] = useState(false);

  const setAllMode = (mode: "remote" | "local") => {
    const next: Record<number, ResolutionMode> = {};
    for (const c of conflicts) {
      next[c.id] = mode;
    }
    setModes(next);
  };

  const handleApply = async () => {
    setSaving(true);
    try {
      const acceptedIds: number[] = [];
      const rejectedIds: number[] = [];
      const mergedStreakIds: number[] = [];

      for (const c of conflicts) {
        const m = modes[c.id] ?? "remote";
        if (m === "merge" && c.entity_type === "streak") {
          mergedStreakIds.push(c.id);
        } else if (m === "remote") {
          acceptedIds.push(c.id);
        } else {
          rejectedIds.push(c.id);
        }
      }

      await invoke("resolve_sync_conflicts", {
        acceptedIds,
        rejectedIds,
        mergedStreakIds,
      });
      await onResolved();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
      <div className="max-w-3xl w-full max-h-[85vh] flex flex-col rounded-2xl border border-amber-500/40 bg-slate-900 shadow-2xl">
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-lg font-semibold text-white">
                {t.conflicts} ({conflicts.length})
              </h3>
              <p className="text-xs text-slate-400">
                Escolhe manter a versão local, aplicar a remota ou fundir datas nas Streaks.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-slate-800 bg-slate-950/50 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAllMode("remote")}
            className="px-3 py-1 rounded-lg text-xs font-medium bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-600/30"
          >
            Todos: {t.keepRemote}
          </button>
          <button
            type="button"
            onClick={() => setAllMode("local")}
            className="px-3 py-1 rounded-lg text-xs font-medium bg-slate-800 text-slate-300 hover:bg-slate-700"
          >
            Todos: {t.keepLocal}
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 flex-1">
          {conflicts.map((c) => {
            const mode = modes[c.id] ?? "remote";
            const localLines = summarizeFields(
              c.entity_type,
              parseEntityObj(c.local_value, false)
            );
            const remoteLines = summarizeFields(
              c.entity_type,
              parseEntityObj(c.remote_value, true)
            );
            return (
              <div
                key={c.id}
                className="rounded-xl border border-slate-800 bg-slate-950/40 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {c.description}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {c.entity_type.toUpperCase()}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setModes((p) => ({ ...p, [c.id]: "local" }))}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                        mode === "local"
                          ? "bg-slate-700 text-white border border-slate-500"
                          : "bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {t.keepLocal}
                    </button>
                    {c.entity_type === "streak" && (
                      <button
                        type="button"
                        onClick={() => setModes((p) => ({ ...p, [c.id]: "merge" }))}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                          mode === "merge"
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-900 text-slate-400 hover:text-white"
                        }`}
                      >
                        <GitMerge className="w-3.5 h-3.5" />
                        {t.mergeDates}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setModes((p) => ({ ...p, [c.id]: "remote" }))}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                        mode === "remote"
                          ? "bg-indigo-600 text-white"
                          : "bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {t.keepRemote}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div
                    className={`rounded-lg border p-3 space-y-1 ${
                      mode === "local"
                        ? "border-slate-500 bg-slate-900/70"
                        : "border-slate-800 bg-slate-950"
                    }`}
                  >
                    <div className="font-semibold text-slate-400 mb-1">
                      {t.localVersion}
                    </div>
                    {localLines.map((ln, idx) => (
                      <div key={idx} className="text-slate-200 truncate">
                        {ln}
                      </div>
                    ))}
                  </div>
                  <div
                    className={`rounded-lg border p-3 space-y-1 ${
                      mode === "remote"
                        ? "border-indigo-500/60 bg-indigo-950/20"
                        : "border-slate-800 bg-slate-950"
                    }`}
                  >
                    <div className="font-semibold text-indigo-400 mb-1">
                      {t.remoteVersion}
                    </div>
                    {remoteLines.map((ln, idx) => (
                      <div key={idx} className="text-slate-200 truncate">
                        {ln}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="p-4 border-t border-slate-800 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-sm text-slate-300 hover:bg-slate-800"
          >
            {t.cancel}
          </button>
          <button
            onClick={handleApply}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-medium text-white"
          >
            {saving ? "..." : t.applyResolution}
          </button>
        </div>
      </div>
    </div>
  );
}
